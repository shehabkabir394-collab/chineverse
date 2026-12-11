import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

const DEFAULT_FFMPEG_CANDIDATES = [
  "/usr/bin/ffmpeg",
  "/usr/local/bin/ffmpeg",
  "/opt/homebrew/bin/ffmpeg",
  "/opt/ffmpeg/bin/ffmpeg",
  "/snap/bin/ffmpeg",
  path.join(os.homedir(), "bin", "ffmpeg"),
  path.join(os.homedir(), "ffmpeg", "ffmpeg")
];
const MAX_REQUESTS = 100;
const MAX_BROADCASTS = 25;
const REQUEST_TYPES = new Set(["MOVIE", "SERIES", "ANIME", "BROKEN_LINK"]);
const ALLOWED_HLS_FILE_RE = /^(?:index\.m3u8|seg_\d{1,6}\.ts)$/;
const HLS_MAX_CONCURRENT_SESSIONS = 6;
const HLS_HARD_MAX_SESSIONS = 10;
const HLS_SESSION_IDLE_MS = 120_000;
const SUB_EXTRACT_CACHE_MAX = 60;
const SUB_EXTRACT_TTL_MS = 30 * 60 * 1000;

function isExecutableFile(filePath) {
  const clean = String(filePath || "").trim();
  if (!clean) return false;
  try {
    const st = fs.statSync(clean);
    if (!st.isFile()) return false;
    fs.accessSync(clean, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function discoverFfmpegBinary() {
  const envCandidates = [process.env.FFMPEG_PATH, process.env.FFMPEG_BIN].filter(Boolean);
  const pathDirs = String(process.env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean)
    .map(dir => path.join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"));
  const seen = new Set();
  for (const cand of [...envCandidates, ...DEFAULT_FFMPEG_CANDIDATES, ...pathDirs]) {
    const clean = String(cand || "").trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    if (isExecutableFile(clean)) return clean;
  }
  return "";
}

function sanitizeText(val, maxLen = 200) {
  return String(val ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function convertSrtToVttText(rawText) {
  const clean = String(rawText || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!clean) return "WEBVTT\n\n";
  if (/^WEBVTT(?:\s|$)/i.test(clean)) return clean;

  const normalizeTs = ts => {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})$/.exec(ts.trim());
    if (!m) return ts.trim();
    const h = String(Number(m[1] || 0)).padStart(2, "0");
    const min = String(Number(m[2])).padStart(2, "0");
    const sec = String(Number(m[3])).padStart(2, "0");
    const ms = String(m[4]).padEnd(3, "0").slice(0, 3);
    return `${h}:${min}:${sec}.${ms}`;
  };

  const cues = [];
  for (const block of clean.split(/\n{2,}/)) {
    const lines = block.split("\n").map(l => l.trimEnd()).filter(Boolean);
    if (!lines.length) continue;
    const tIdx = lines.findIndex(l => l.includes("-->"));
    if (tIdx < 0) continue;
    const parts = lines[tIdx].split("-->");
    if (parts.length < 2) continue;
    const start = normalizeTs(parts[0]);
    const rest = parts[1].trim().split(/\s+/);
    const end = normalizeTs(rest[0] || "");
    const settings = rest.slice(1).join(" ");
    const payload = lines.slice(tIdx + 1).map(l => l.replace(/\{\\an\d+\}/gi, "").trim()).filter(Boolean);
    if (!payload.length) continue;
    cues.push(`${start} --> ${end}${settings ? ` ${settings}` : ""}\n${payload.join("\n")}`);
  }
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

export function decodeBase64UrlToString(token) {
  const raw = String(token || "").trim();
  if (!raw || raw.length > 4096) return "";
  try {
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((raw.length + 3) % 4);
    return Buffer.from(b64, "base64").toString("utf8");
  } catch {
    return "";
  }
}

export function createLiveFeaturesService({
  storeFilePath,
  validateExternalHttpUrl,
  resolveSafeMlbdToken,
  verifyMediaToken,
  getActiveMlbdReferer,
  movieboxPlayerReferer,
  movieboxUa,
  cinepulseUpstream,
  getCinepulseApiKey,
  openUpstreamResponse = null,
  ffmpegBin
}) {
  let cachedFfmpegBin = ffmpegBin !== undefined ? String(ffmpegBin || "") : null;
  function getFfmpegBinary() {
    if (ffmpegBin !== undefined) return cachedFfmpegBin;
    if (cachedFfmpegBin && isExecutableFile(cachedFfmpegBin)) return cachedFfmpegBin;
    cachedFfmpegBin = discoverFfmpegBinary();
    return cachedFfmpegBin;
  }
  // === 1. User Movie Requests & Broken Link Reports ===
  let requestsList = [];
  let loadedRequestsFromDisk = false;

  function loadRequestsOnce() {
    if (loadedRequestsFromDisk) return;
    loadedRequestsFromDisk = true;
    if (!storeFilePath) return;
    try {
      if (fs.existsSync(storeFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(storeFilePath, "utf8"));
        if (Array.isArray(parsed)) {
          requestsList = parsed
            .filter(x => x && typeof x === "object" && x.title)
            .slice(0, MAX_REQUESTS);
        }
      }
    } catch {
      requestsList = [];
    }
  }

  function persistRequestsSoon() {
    if (!storeFilePath) return;
    try {
      fs.promises.writeFile(storeFilePath, JSON.stringify(requestsList, null, 2), "utf8").catch(() => {});
    } catch {}
  }

  function listRequests(limit = 50) {
    loadRequestsOnce();
    const safeLimit = Math.max(1, Math.min(MAX_REQUESTS, Number(limit) || 50));
    return requestsList.slice(0, safeLimit);
  }

  function createRequest(body = {}) {
    loadRequestsOnce();
    const title = sanitizeText(body?.title, 160);
    if (title.length < 2) {
      return { ok: false, status: 400, error: "Title must be at least 2 characters." };
    }
    const rawType = String(body?.type || "MOVIE").trim().toUpperCase();
    const type = REQUEST_TYPES.has(rawType) ? rawType : "MOVIE";
    const language = sanitizeText(body?.language, 40) || "Any";
    const notes = sanitizeText(body?.notes || body?.note || body?.reason, 500);
    const itemPath = sanitizeText(body?.path || body?.detailUrl, 300);
    const episode = sanitizeText(body?.episode, 40);

    const entry = {
      id: randomUUID(),
      title,
      type,
      language,
      notes,
      path: itemPath,
      episode,
      status: "PENDING",
      createdAt: new Date().toISOString()
    };
    requestsList.unshift(entry);
    if (requestsList.length > MAX_REQUESTS) requestsList.length = MAX_REQUESTS;
    persistRequestsSoon();
    return { ok: true, status: 201, request: entry };
  }

  // === 2. Live Notifications & SSE Real-Time Auto-Sync ===
  const sseClients = new Set();
  const knownHomePaths = new Set();
  const recentSyncedDelta = [];
  const broadcastNotifications = [];
  const syncState = {
    startedAt: new Date().toISOString(),
    lastSyncAt: null,
    lastChangeAt: null,
    syncCount: 0,
    totalNewDetected: 0,
    lastNewCount: 0,
    syncing: false,
    intervalMs: 60_000
  };

  function collectHomeItemsForTracking(homePayload) {
    if (!homePayload || typeof homePayload !== "object") return [];
    const pools = [
      ...(Array.isArray(homePayload.recentlyUploaded) ? homePayload.recentlyUploaded : []),
      ...(Array.isArray(homePayload.mlbdLatest) ? homePayload.mlbdLatest : []),
      ...(Array.isArray(homePayload.mlbdBangla) ? homePayload.mlbdBangla : []),
      ...(Array.isArray(homePayload.mlbdTrending) ? homePayload.mlbdTrending : []),
      ...(Array.isArray(homePayload.trending) ? homePayload.trending : []),
      ...(Array.isArray(homePayload.curated?.recentlyAdded) ? homePayload.curated.recentlyAdded : [])
    ];
    const seen = new Set();
    const out = [];
    for (const item of pools) {
      if (!item || typeof item !== "object") continue;
      const key = String(item.path || item.subjectId || item.title || "").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  function compactNotifCard(item) {
    return {
      title: String(item?.title || "Untitled").trim(),
      path: String(item?.path || "").trim(),
      poster: String(item?.poster || item?.previewImage || item?.rawPoster || "").trim(),
      year: String(item?.year || "").trim(),
      rating: item?.rating ? String(item.rating) : "",
      quality: String(item?.quality || item?.typeBadge || "HD").trim(),
      language: String(item?.language || "").trim()
    };
  }

  function broadcastSseEvent(eventName, data) {
    if (!sseClients.size) return;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of [...sseClients]) {
      try {
        if (client.res.writableEnded || client.res.destroyed) {
          sseClients.delete(client);
          continue;
        }
        client.res.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function registerSseClient(req, res) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const client = { id: randomUUID(), res, connectedAt: Date.now() };
    sseClients.add(client);

    try {
      res.write(
        `event: connected\ndata: ${JSON.stringify({
          ok: true,
          clientId: client.id,
          serverTime: new Date().toISOString(),
          syncStatus: getSyncStatus()
        })}\n\n`
      );
    } catch {}

    const pingTimer = setInterval(() => {
      try {
        if (res.writableEnded || res.destroyed) {
          clearInterval(pingTimer);
          sseClients.delete(client);
          return;
        }
        res.write(": ping\n\n");
      } catch {
        clearInterval(pingTimer);
        sseClients.delete(client);
      }
    }, 25_000);

    req.on("close", () => {
      clearInterval(pingTimer);
      sseClients.delete(client);
    });
  }

  function recordHomeSnapshotForSync(homePayload, { broadcastIfNew = true } = {}) {
    const nowIso = new Date().toISOString();
    syncState.lastSyncAt = nowIso;
    syncState.syncCount += 1;

    const items = collectHomeItemsForTracking(homePayload);
    if (!items.length) {
      syncState.lastNewCount = 0;
      return { newItems: [] };
    }

    const isInitialSeed = knownHomePaths.size === 0;
    const newItems = [];
    for (const item of items) {
      const k = String(item.path || item.subjectId || item.title || "").trim();
      if (!k) continue;
      if (!knownHomePaths.has(k)) {
        knownHomePaths.add(k);
        if (!isInitialSeed) {
          newItems.push(compactNotifCard(item));
        }
      }
    }

    if (knownHomePaths.size > 4000) {
      const iter = knownHomePaths.values();
      while (knownHomePaths.size > 3000) {
        const oldest = iter.next().value;
        if (!oldest) break;
        knownHomePaths.delete(oldest);
      }
    }

    syncState.lastNewCount = newItems.length;
    if (newItems.length > 0) {
      syncState.lastChangeAt = nowIso;
      syncState.totalNewDetected += newItems.length;
      for (const nItem of [...newItems].reverse()) {
        recentSyncedDelta.unshift({ ...nItem, detectedAt: nowIso });
      }
      if (recentSyncedDelta.length > 30) recentSyncedDelta.length = 30;
      if (broadcastIfNew) {
        broadcastSseEvent("catalog_update", {
          syncedAt: nowIso,
          totalAdded: newItems.length,
          newItems: newItems.slice(0, 10)
        });
      }
    }
    return { newItems };
  }

  function getSyncStatus() {
    return {
      ...syncState,
      knownItemsCount: knownHomePaths.size,
      connectedClients: sseClients.size,
      recentNewCount: recentSyncedDelta.length
    };
  }

  function addBroadcastNotification(body = {}) {
    const title = sanitizeText(body?.title, 120);
    const message = sanitizeText(body?.message, 280);
    if (!title && !message) {
      return { ok: false, status: 400, error: "Title or message is required." };
    }
    const entry = {
      id: `bcast-${randomUUID()}`,
      type: "ANNOUNCEMENT",
      title: title || "নতুন আপডেট",
      message: message || title,
      path: sanitizeText(body?.path, 300),
      poster: sanitizeText(body?.poster, 400),
      createdAt: new Date().toISOString()
    };
    broadcastNotifications.unshift(entry);
    if (broadcastNotifications.length > MAX_BROADCASTS) broadcastNotifications.length = MAX_BROADCASTS;
    broadcastSseEvent("notification", entry);
    return { ok: true, status: 201, notification: entry };
  }

  function buildNotifications(homePayload) {
    const items = [];
    const seen = new Set();

    for (const b of broadcastNotifications) {
      items.push(b);
    }

    for (const delta of recentSyncedDelta.slice(0, 8)) {
      const k = delta.path || delta.title;
      if (!k || seen.has(k)) continue;
      seen.add(k);
      items.push({
        id: `sync-${Buffer.from(k).toString("base64url").slice(0, 16)}`,
        type: "NEW_UPLOAD",
        title: delta.title,
        message: `লাইভ সিঙ্ক: নতুন যুক্ত হয়েছে "${delta.title}"${delta.year ? ` (${delta.year})` : ""}`,
        path: delta.path,
        poster: delta.poster,
        year: delta.year,
        quality: delta.quality,
        rating: delta.rating,
        createdAt: delta.detectedAt || new Date().toISOString()
      });
    }

    const recentPool = [
      ...(Array.isArray(homePayload?.mlbdLatest) ? homePayload.mlbdLatest : []),
      ...(Array.isArray(homePayload?.recentlyUploaded) ? homePayload.recentlyUploaded : []),
      ...(Array.isArray(homePayload?.mlbdBangla) ? homePayload.mlbdBangla : [])
    ];
    for (const raw of recentPool.slice(0, 18)) {
      if (!raw || !raw.title) continue;
      const card = compactNotifCard(raw);
      const k = card.path || card.title;
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const isBangla = /bangla|bengali/i.test(`${card.language} ${card.title}`);
      items.push({
        id: `new-${Buffer.from(k).toString("base64url").slice(0, 16)}`,
        type: "NEW_UPLOAD",
        title: card.title,
        message: isBangla
          ? `নতুন বাংলা কনটেন্ট: ${card.title}${card.year ? ` (${card.year})` : ""}`
          : `নতুন আপলোড: ${card.title}${card.year ? ` (${card.year})` : ""}`,
        path: card.path,
        poster: card.poster,
        year: card.year,
        quality: card.quality,
        rating: card.rating,
        createdAt: syncState.lastSyncAt || syncState.startedAt
      });
      if (items.length >= 16) break;
    }

    const topPool = [
      ...(Array.isArray(homePayload?.curated?.top10) ? homePayload.curated.top10 : []),
      ...(Array.isArray(homePayload?.mlbdTrending) ? homePayload.mlbdTrending : []),
      ...(Array.isArray(homePayload?.trending) ? homePayload.trending : [])
    ];
    for (const raw of topPool.slice(0, 12)) {
      if (!raw || !raw.title) continue;
      const card = compactNotifCard(raw);
      const k = card.path || card.title;
      if (!k || seen.has(k)) continue;
      seen.add(k);
      items.push({
        id: `top-${Buffer.from(k).toString("base64url").slice(0, 16)}`,
        type: "TOP_RATED",
        title: card.title,
        message: `ট্রেন্ডিং ও দর্শকপ্রিয়: ${card.title}${card.rating ? ` ★ ${card.rating}` : ""}`,
        path: card.path,
        poster: card.poster,
        year: card.year,
        quality: card.quality,
        rating: card.rating,
        createdAt: syncState.lastSyncAt || syncState.startedAt
      });
      if (items.length >= 24) break;
    }

    return items.slice(0, 24);
  }

  // === 3. Shared Safe Media Resolver for FFmpeg (No SSRF) ===
  function resolveSafeMediaTarget(rawInput) {
    const raw = String(rawInput || "").trim();
    if (!raw) return null;

    // Decode if base64url JSON or URL
    let candidate = raw;
    if (!/^https?:\/\//i.test(candidate) && !candidate.startsWith("/")) {
      const decoded = decodeBase64UrlToString(candidate);
      if (decoded) {
        if (decoded.trim().startsWith("{")) {
          try {
            const parsed = JSON.parse(decoded);
            if (parsed?.u) candidate = String(parsed.u).trim();
          } catch {}
        } else {
          candidate = decoded.trim();
        }
      }
    }

    if (candidate.startsWith("/api/mlbd-stream.mp4")) {
      try {
        const u = new URL(candidate, "http://127.0.0.1");
        const token = u.searchParams.get("t") || "";
        const resolved = resolveSafeMlbdToken(token);
        if (!resolved) return null;
        return {
          targetUrl: resolved,
          rawSourcePath: candidate,
          headers: {
            "User-Agent": movieboxUa,
            Referer: getActiveMlbdReferer()
          }
        };
      } catch {
        return null;
      }
    }

    if (candidate.startsWith("/api/cinepulse-media")) {
      try {
        const u = new URL(candidate, "http://127.0.0.1");
        const mbToken = u.searchParams.get("mb") || "";
        if (mbToken) {
          const verified = validateExternalHttpUrl(verifyMediaToken(mbToken));
          if (!verified) return null;
          return {
            targetUrl: verified,
            rawSourcePath: candidate,
            headers: {
              "User-Agent": movieboxUa,
              Referer: movieboxPlayerReferer
            }
          };
        }
        const cpToken = u.searchParams.get("t") || "";
        const apiKey = typeof getCinepulseApiKey === "function" ? getCinepulseApiKey() : "";
        const resolvedUpstream = typeof cinepulseUpstream === "function" ? cinepulseUpstream() : cinepulseUpstream;
        if (cpToken && apiKey && resolvedUpstream && /^cp1[A-Za-z0-9._~-]{8,2048}$/.test(cpToken)) {
          return {
            targetUrl: `${resolvedUpstream}/api/mb-stream.mp4?t=${encodeURIComponent(cpToken)}`,
            rawSourcePath: candidate,
            headers: {
              "User-Agent": movieboxUa,
              "x-api-key": apiKey
            }
          };
        }
      } catch {
        return null;
      }
      return null;
    }

    const safeExternal = validateExternalHttpUrl(candidate);
    if (!safeExternal) return null;
    const isMbHost = /aoneroom\.com|moviebox/i.test(safeExternal);
    return {
      targetUrl: safeExternal,
      headers: {
        "User-Agent": movieboxUa,
        Referer: isMbHost ? movieboxPlayerReferer : getActiveMlbdReferer()
      }
    };
  }

  function formatFfmpegHeaders(hdrMap = {}) {
    return (
      Object.entries(hdrMap)
        .filter(([k, v]) => k && v && !/[\r\n]/.test(String(k)) && !/[\r\n]/.test(String(v)))
        .map(([k, v]) => `${k}: ${v}`)
        .join("\r\n") + "\r\n"
    );
  }

  // === 4. iOS Safari MKV-to-HLS Transcoder ===
  const hlsSessions = new Map();

  function closeHlsBridge(sess) {
    if (!sess) return;
    if (sess.bridgeServer) {
      const srv = sess.bridgeServer;
      sess.bridgeServer = null;
      try { srv.closeAllConnections?.(); } catch {}
      try { srv.close(); } catch {}
    }
  }

  function cleanupHlsSession(sessionId) {
    const sess = hlsSessions.get(sessionId);
    if (!sess) return;
    hlsSessions.delete(sessionId);
    if (sess.idleTimer) clearTimeout(sess.idleTimer);
    try {
      if (sess.proc && !sess.proc.killed) {
        sess.proc.kill("SIGKILL");
      }
    } catch {}
    closeHlsBridge(sess);
    try {
      fs.rmSync(sess.dir, { recursive: true, force: true });
    } catch {}
  }

  function touchHlsSession(sess) {
    sess.lastAccessAt = Date.now();
    if (sess.idleTimer) clearTimeout(sess.idleTimer);
    sess.idleTimer = setTimeout(() => cleanupHlsSession(sess.id), HLS_SESSION_IDLE_MS);
    sess.idleTimer.unref?.();
  }

  function startLoopbackBridge(resolved, sess) {
    return new Promise((resolve, reject) => {
      const nonce = randomUUID().replace(/-/g, "");
      const bridgePath = `/media/${nonce}`;
      const server = http.createServer(async (bReq, bRes) => {
        if (bReq.url !== bridgePath || (bReq.method !== "GET" && bReq.method !== "HEAD")) {
          bRes.statusCode = 403;
          return bRes.end("Forbidden");
        }
        const ac = new AbortController();
        const abortBridge = () => {
          if (!bRes.writableFinished) ac.abort();
        };
        bReq.on("aborted", abortBridge);
        bRes.on("close", abortBridge);
        let upstream = null;
        try {
          upstream = await openUpstreamResponse({
            targetUrl: resolved.targetUrl,
            headers: resolved.headers,
            rawSourcePath: resolved.rawSourcePath || "",
            method: bReq.method,
            range: bReq.headers.range || "",
            signal: ac.signal
          });
          if (!upstream || (!upstream.ok && upstream.status !== 206)) {
            if (!bRes.headersSent) {
              bRes.statusCode = upstream?.status >= 400 ? upstream.status : 502;
              bRes.end("Upstream media unavailable");
            }
            try { await upstream?.body?.cancel(); } catch {}
            return;
          }
          const outHeaders = {};
          for (const hName of ["content-type", "content-length", "content-range", "accept-ranges"]) {
            const val = upstream.headers?.get?.(hName);
            if (val) outHeaders[hName] = val;
          }
          if (!outHeaders["accept-ranges"]) outHeaders["accept-ranges"] = "bytes";
          bRes.writeHead(upstream.status, outHeaders);
          if (bReq.method === "HEAD" || !upstream.body) {
            try { await upstream.body?.cancel(); } catch {}
            return bRes.end();
          }
          const nodeStream = Readable.fromWeb(upstream.body);
          bRes.on("close", () => {
            if (!bRes.writableFinished) {
              try { nodeStream.destroy(); } catch {}
            }
          });
          nodeStream.on("error", () => {
            try { bRes.destroy(); } catch {}
          });
          nodeStream.pipe(bRes);
        } catch {
          try { await upstream?.body?.cancel(); } catch {}
          if (!bRes.headersSent) {
            bRes.statusCode = 502;
            bRes.end("Upstream bridge error");
          } else if (!bRes.writableEnded) {
            try { bRes.destroy(); } catch {}
          }
        }
      });
      server.on("error", err => reject(err));
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr !== "object" || !addr.port) {
          try { server.close(); } catch {}
          return reject(new Error("Loopback bridge failed to bind"));
        }
        sess.bridgeServer = server;
        resolve(`http://127.0.0.1:${addr.port}${bridgePath}`);
      });
    });
  }

  function isDeadHlsSession(sess, requestedFile = "index.m3u8") {
    if (!sess || !sess.exited) return false;
    if (sess.startError) return true;
    const hasPlaylist = fs.existsSync(sess.playlistPath);
    if (!hasPlaylist) return true;
    if (sess.exitCode !== 0 && requestedFile && !fs.existsSync(path.join(sess.dir, requestedFile))) {
      return true;
    }
    return false;
  }

  function startOrGetHlsSession(resolved, ffmpegBinary, requestedFile = "index.m3u8") {
    const sessionId = createHash("sha1").update(resolved.targetUrl).digest("hex").slice(0, 16);
    const existing = hlsSessions.get(sessionId);
    if (existing) {
      if (isDeadHlsSession(existing, requestedFile)) {
        cleanupHlsSession(sessionId);
      } else {
        touchHlsSession(existing);
        return existing;
      }
    }

    while (hlsSessions.size >= HLS_MAX_CONCURRENT_SESSIONS) {
      let oldestId = null;
      let oldestAt = Infinity;
      const forceEvict = hlsSessions.size >= HLS_HARD_MAX_SESSIONS;
      for (const [id, s] of hlsSessions.entries()) {
        if (!forceEvict && s.activeRequests > 0) continue;
        if (s.lastAccessAt < oldestAt) {
          oldestAt = s.lastAccessAt;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      cleanupHlsSession(oldestId);
    }

    const baseTmp = os.tmpdir() || "/tmp";
    const dir = path.join(baseTmp, `cp-hls-${sessionId}`);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
    fs.mkdirSync(dir, { recursive: true });
    const playlistPath = path.join(dir, "index.m3u8");
    const segPattern = path.join(dir, "seg_%04d.ts");

    const sess = {
      id: sessionId,
      dir,
      playlistPath,
      proc: null,
      bridgeServer: null,
      exited: false,
      exitCode: null,
      startError: "",
      activeRequests: 0,
      readyPromise: null,
      stderrTail: "",
      getStderr: () => sess.stderrTail,
      lastAccessAt: Date.now(),
      idleTimer: null
    };

    const spawnFfmpeg = (inputUrl, includeRemoteFlags) => {
      const args = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-fflags",
        "+genpts+discardcorrupt",
        "-analyzeduration",
        "3000000",
        "-probesize",
        "3000000"
      ];
      if (includeRemoteFlags) {
        args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5");
        const hdrStr = formatFfmpegHeaders(resolved.headers);
        if (hdrStr.trim()) args.push("-headers", hdrStr);
      }
      args.push(
        "-i",
        inputUrl,
        "-map",
        "0:v:0?",
        "-map",
        "0:a:0?",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-b:a",
        "128k",
        "-f",
        "hls",
        "-hls_time",
        "4",
        "-hls_list_size",
        "0",
        "-hls_flags",
        "append_list+temp_file",
        "-hls_segment_filename",
        segPattern,
        playlistPath
      );

      let proc;
      try {
        proc = spawn(ffmpegBinary, args, { stdio: ["ignore", "ignore", "pipe"] });
      } catch (spawnErr) {
        sess.exited = true;
        sess.exitCode = -1;
        sess.startError = spawnErr?.message || "Failed to spawn ffmpeg";
        closeHlsBridge(sess);
        return;
      }
      sess.proc = proc;
      proc.stderr?.on("data", chunk => {
        sess.stderrTail = (sess.stderrTail + chunk.toString("utf8")).slice(-1200);
      });
      proc.on("exit", code => {
        sess.exited = true;
        sess.exitCode = code;
        closeHlsBridge(sess);
      });
      proc.on("error", err => {
        sess.exited = true;
        sess.exitCode = -1;
        sess.startError = err?.message || "ffmpeg process error";
        closeHlsBridge(sess);
      });
    };

    if (typeof openUpstreamResponse === "function") {
      sess.readyPromise = startLoopbackBridge(resolved, sess)
        .then(localUrl => {
          if (!hlsSessions.has(sessionId)) {
            closeHlsBridge(sess);
            return;
          }
          spawnFfmpeg(localUrl, false);
        })
        .catch(() => {
          if (hlsSessions.has(sessionId)) {
            spawnFfmpeg(resolved.targetUrl, true);
          }
        });
    } else {
      sess.readyPromise = Promise.resolve().then(() => {
        spawnFfmpeg(resolved.targetUrl, true);
      });
    }

    hlsSessions.set(sessionId, sess);
    touchHlsSession(sess);
    return sess;
  }

  async function waitForFile(filePath, sess, timeoutMs = 28_000) {
    if (sess?.readyPromise) {
      try { await sess.readyPromise; } catch {}
    }
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const st = fs.statSync(filePath);
        if (st.isFile() && st.size > 0) return true;
      } catch {}
      if (sess.exited && !fs.existsSync(filePath)) return false;
      await new Promise(r => setTimeout(r, 120));
    }
    try {
      const st = fs.statSync(filePath);
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  }

  async function handleIosHlsRequest(req, res) {
    let sess = null;
    try {
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
        return res.status(204).end();
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        return res.status(405).type("text/plain").send("Method not allowed");
      }

      const token = String(req.params.token || "").trim();
      const file = String(req.params.file || "").trim();
      if (!ALLOWED_HLS_FILE_RE.test(file)) {
        return res.status(400).type("text/plain").send("Invalid HLS file");
      }
      const resolved = resolveSafeMediaTarget(token);
      if (!resolved) {
        return res.status(400).type("text/plain").send("Invalid or unsafe stream token");
      }

      const ffmpegBinary = getFfmpegBinary();
      if (!ffmpegBinary) {
        console.warn("[ios-hls unavailable] ffmpeg binary not found on server");
        return res.status(503).type("text/plain").send("HLS transcoder unavailable on this server");
      }

      sess = startOrGetHlsSession(resolved, ffmpegBinary, file);
      sess.activeRequests++;
      const targetFile = path.join(sess.dir, file);
      if (!targetFile.startsWith(sess.dir + path.sep)) {
        return res.status(403).type("text/plain").send("Forbidden");
      }

      const ready = await waitForFile(targetFile, sess, file === "index.m3u8" ? 28_000 : 20_000);
      if (!ready) {
        console.warn("[ios-hls failed]", {
          file,
          exitCode: sess.exitCode,
          startError: sess.startError,
          stderr: sess.getStderr().slice(-400)
        });
        return res.status(502).type("text/plain").send("HLS transcode failed or timed out");
      }

      if (file === "index.m3u8") {
        let playlistText = fs.readFileSync(targetFile, "utf8");
        const firstSegMatch = /^(seg_\d{1,6}\.ts)$/m.exec(playlistText);
        const firstSegName = firstSegMatch ? firstSegMatch[1] : "seg_0000.ts";
        const firstSeg = path.join(sess.dir, firstSegName);
        await waitForFile(firstSeg, sess, 8000);
        try {
          playlistText = fs.readFileSync(targetFile, "utf8");
        } catch {
          return res.status(502).type("text/plain").send("HLS playlist unavailable");
        }
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.send(req.method === "HEAD" ? undefined : playlistText);
      }

      const stat = fs.statSync(targetFile);
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Content-Type", "video/mp2t");
      res.setHeader("Content-Length", String(stat.size));
      res.setHeader("Cache-Control", "public, max-age=300");
      if (req.method === "HEAD") return res.end();
      await new Promise(resolvePipe => {
        const rs = fs.createReadStream(targetFile);
        const done = () => {
          req.off?.("close", onClose);
          resolvePipe();
        };
        const onClose = () => {
          try { rs.destroy(); } catch {}
          done();
        };
        req.on?.("close", onClose);
        rs.on("error", () => {
          if (!res.headersSent) res.status(502).type("text/plain").send("HLS segment read error");
          else if (!res.writableEnded) res.end();
          done();
        });
        rs.on("end", done);
        rs.pipe(res);
      });
    } catch (err) {
      console.error("[ios-hls error]", err?.message || err);
      if (!res.headersSent) {
        return res.status(502).type("text/plain").send("HLS proxy error");
      }
      if (!res.writableEnded) {
        try { res.end(); } catch {}
      }
    } finally {
      if (sess) {
        sess.activeRequests = Math.max(0, (sess.activeRequests || 1) - 1);
        touchHlsSession(sess);
      }
    }
  }

  function cleanupAllHlsSessions() {
    for (const id of [...hlsSessions.keys()]) {
      cleanupHlsSession(id);
    }
  }

  // === 5. Embedded MKV Subtitle Extractor ===
  const subExtractCache = new Map();

  async function extractMkvSubtitles({ url, mode = "probe", start = 0 }) {
    const resolved = resolveSafeMediaTarget(url);
    if (!resolved) {
      return { ok: false, status: 400, error: "Invalid or unsafe media URL" };
    }
    const safeMode = mode === "window" ? "window" : "probe";
    const startSec = Math.max(0, Math.min(36000, Math.floor(Number(start) || 0)));
    const cacheKey = `${resolved.targetUrl}|${safeMode}|${startSec}`;
    const cached = subExtractCache.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < SUB_EXTRACT_TTL_MS) {
      return cached.result;
    }

    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-headers",
      formatFfmpegHeaders(resolved.headers)
    ];
    if (safeMode === "window" && startSec > 0) {
      args.push("-ss", String(startSec));
    }
    args.push(
      "-analyzeduration",
      "8000000",
      "-probesize",
      "6000000",
      "-i",
      resolved.targetUrl,
      "-t",
      safeMode === "window" ? "720" : "240",
      "-vn",
      "-an",
      "-map",
      "0:s:0",
      "-c:s",
      "srt",
      "-f",
      "srt",
      "pipe:1"
    );

    const ffmpegBinary = getFfmpegBinary();
    if (!ffmpegBinary) {
      return { ok: false, status: 503, error: "FFmpeg unavailable on server", srt: "", vtt: "" };
    }
    const result = await new Promise(resolve => {
      const proc = spawn(ffmpegBinary, args, { stdio: ["ignore", "pipe", "pipe"] });
      const chunks = [];
      let totalBytes = 0;
      let errStr = "";
      let settled = false;
      const finish = payload => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(payload);
      };

      const timer = setTimeout(() => {
        try { proc.kill("SIGKILL"); } catch {}
        const partialSrt = Buffer.concat(chunks).toString("utf8").trim();
        if (partialSrt && partialSrt.includes("-->")) {
          finish({
            ok: true,
            status: 200,
            mode: safeMode,
            partial: true,
            srt: partialSrt,
            vtt: convertSrtToVttText(partialSrt)
          });
        } else {
          finish({ ok: false, status: 504, error: "Subtitle extraction timed out", srt: "", vtt: "" });
        }
      }, 18_000);

      proc.stdout?.on("data", chunk => {
        totalBytes += chunk.length;
        if (totalBytes <= 1024 * 1024) {
          chunks.push(chunk);
        }
      });
      proc.stderr?.on("data", chunk => {
        errStr = (errStr + chunk.toString("utf8")).slice(-1000);
      });
      proc.on("error", err => {
        finish({ ok: false, status: 502, error: err?.message || "FFmpeg failed", srt: "", vtt: "" });
      });
      proc.on("close", code => {
        const srt = Buffer.concat(chunks).toString("utf8").trim();
        if (srt && srt.includes("-->")) {
          finish({
            ok: true,
            status: 200,
            mode: safeMode,
            partial: false,
            srt,
            vtt: convertSrtToVttText(srt)
          });
        } else {
          finish({
            ok: false,
            status: 404,
            error: code === 0 ? "No embedded subtitle track found" : (errStr || "No embedded subtitle track found"),
            srt: "",
            vtt: ""
          });
        }
      });
    });

    if (result.ok) {
      if (subExtractCache.size >= SUB_EXTRACT_CACHE_MAX) {
        const oldestKey = subExtractCache.keys().next().value;
        if (oldestKey) subExtractCache.delete(oldestKey);
      }
      subExtractCache.set(cacheKey, { createdAt: Date.now(), result });
    }
    return result;
  }

  return {
    listRequests,
    createRequest,
    registerSseClient,
    broadcastSseEvent,
    recordHomeSnapshotForSync,
    getSyncStatus,
    syncState,
    addBroadcastNotification,
    buildNotifications,
    resolveSafeMediaTarget,
    handleIosHlsRequest,
    cleanupAllHlsSessions,
    extractMkvSubtitles
  };
}

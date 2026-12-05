/* MovieStream BD Background Download Service Worker */
"use strict";

const DB_NAME = "moviestreambd_offline_v1";
const DB_VERSION = 1;
const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB IndexedDB chunk granularity
const RANGE_FETCH_SIZE = 8 * 1024 * 1024; // 8 MiB HTTP Range spans: fewer requests & less CDN rate-limiting
const READ_IDLE_TIMEOUT_MS = 28000;
const MAX_RETRIES = 24;
const MAX_SOURCE_REFRESHES = 16;
const MAX_CONCURRENT_DOWNLOADS = 1;
const INTER_CHUNK_YIELD_MS = 160;
const CLIENT_BUSY_YIELD_MS = 450;
const CHANNEL_NAME = "cv-downloads-v1";

const activeJobs = new Map(); // id -> { abortController, promise, startedAt }
const queuedJobs = new Map(); // id -> jobPayload
const liveProgress = new Map(); // id -> { id, status, downloadedBytes, totalBytes, speedBps, updatedAt, mode }
let queueRunning = false;
let dbPromise = null;
let bc = null;
let bootReconcilePromise = null;
let queueIdleResolve = null;
let queueIdlePromise = null;
let clientBusyUntil = 0;

function sleepWithAbort(ms, signal) {
  const wait = Math.max(0, Number(ms) || 0);
  if (!wait) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new DOMException("Download aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, wait);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Download aborted", "AbortError"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function getQueueDrainPromise() {
  if (activeJobs.size === 0 && queuedJobs.size === 0) {
    return Promise.resolve();
  }
  if (!queueIdlePromise) {
    queueIdlePromise = new Promise(resolve => {
      queueIdleResolve = resolve;
    });
  }
  return queueIdlePromise;
}

function resolveQueueDrainIfIdle() {
  if (activeJobs.size === 0 && queuedJobs.size === 0 && queueIdleResolve) {
    const resFn = queueIdleResolve;
    queueIdleResolve = null;
    queueIdlePromise = null;
    resFn();
  }
}

function ensureBootReconciled() {
  if (!bootReconcilePromise) {
    bootReconcilePromise = reconcileOrphanedRecords().catch(() => {});
  }
  return bootReconcilePromise;
}

try {
  if (typeof BroadcastChannel !== "undefined") {
    bc = new BroadcastChannel(CHANNEL_NAME);
  }
} catch {}

const APP_SHELL_CACHE = "moviestreambd-shell-v20261205-5";
const API_CACHE = "moviestreambd-api-v20261205-2";
const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/sports.html",
  "/watch.html",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/css/cineverse-app-redesign.css?v=20261128-speed-1",
  "/css/live-sports.css?v=20261205-fix-1",
  "/css/movie-api-account.css?v=20261125-ui-3",
  "/css/liquid-glass-theme.css?v=20261201-app-1",
  "/js/movie-api-home.js?v=20261205-speed-2",
  "/js/live-sports.js?v=20261205-fix-1",
  "/js/movie-api-watch.js?v=20261205-speed-1",
  "/js/movie-api-discovery.js?v=20261130-cp-2",
  "/js/movie-api-account.js?v=20261201-app-2"
];

async function precacheAppShell() {
  try {
    await new Promise(resolve => setTimeout(resolve, 1200));
    const cache = await caches.open(APP_SHELL_CACHE);
    for (let i = 0; i < PRECACHE_URLS.length; i += 2) {
      const batch = PRECACHE_URLS.slice(i, i + 2);
      await Promise.allSettled(
        batch.map(async url => {
          try {
            const res = await fetch(url, { cache: "default" });
            if (res && res.ok && !res.redirected && new URL(res.url).origin === self.location.origin) {
              await cache.put(url, res);
            }
          } catch {}
        })
      );
    }
  } catch {}
}

async function cleanupOldAppCaches() {
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(k => (k.startsWith("moviestreambd-shell-") || k.startsWith("moviestreambd-api-")) && k !== APP_SHELL_CACHE && k !== API_CACHE)
        .map(k => caches.delete(k))
    );
  } catch {}
}

self.addEventListener("install", event => {
  event.waitUntil(
    Promise.all([
      precacheAppShell(),
      self.skipWaiting()
    ])
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    (async () => {
      await cleanupOldAppCaches();
      await self.clients.claim();
      await ensureBootReconciled();
    })()
  );
});

function broadcastEvent(payload) {
  try {
    bc?.postMessage(payload);
  } catch {}
  self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then(clients => {
      for (const client of clients) {
        try {
          client.postMessage(payload);
        } catch {}
      }
    })
    .catch(() => {});
}

function emitProgressChange(detail) {
  if (detail?.id) {
    if (detail.deleted) {
      liveProgress.delete(detail.id);
    } else if (detail.status === "complete" || detail.status === "paused" || detail.status === "error") {
      liveProgress.set(detail.id, {
        ...detail,
        updatedAt: Date.now()
      });
    } else {
      liveProgress.set(detail.id, {
        ...detail,
        updatedAt: Date.now()
      });
    }
  }
  broadcastEvent({ type: "CV_DL_EVENT", detail });
}

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable in Service Worker"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("videos")) {
        const vs = db.createObjectStore("videos", { keyPath: "id" });
        vs.createIndex("updatedAt", "updatedAt", { unique: false });
        vs.createIndex("path", "path", { unique: false });
      }
      if (!db.objectStoreNames.contains("chunks")) {
        const cs = db.createObjectStore("chunks", { keyPath: "key" });
        cs.createIndex("videoId", "videoId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
  });
}

function formatBytes(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return "0 MB";
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

async function getVideoRecord(id) {
  if (!id) return null;
  try {
    const db = await openDb();
    const tx = db.transaction("videos", "readonly");
    return (await reqToPromise(tx.objectStore("videos").get(id))) || null;
  } catch {
    return null;
  }
}

async function listVideoRecords() {
  try {
    const db = await openDb();
    const tx = db.transaction("videos", "readonly");
    const all = await reqToPromise(tx.objectStore("videos").getAll());
    return Array.isArray(all) ? all : [];
  } catch {
    return [];
  }
}

async function putVideoRecord(rec) {
  const db = await openDb();
  const tx = db.transaction("videos", "readwrite");
  tx.objectStore("videos").put(rec);
  await txDone(tx);
}

async function putChunkAndUpdateRecord(videoId, index, uint8, record) {
  const db = await openDb();
  const tx = db.transaction(["chunks", "videos"], "readwrite");
  tx.objectStore("chunks").put({
    key: `${videoId}::${index}`,
    videoId,
    index,
    size: uint8.byteLength,
    data: uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength)
  });
  if (record) {
    tx.objectStore("videos").put(record);
  }
  await txDone(tx);
}

async function putChunkRecord(videoId, index, uint8) {
  return await putChunkAndUpdateRecord(videoId, index, uint8, null);
}

async function deleteDownloadRecord(id) {
  const active = activeJobs.get(id);
  if (active) {
    try { active.abortController.abort(); } catch {}
    activeJobs.delete(id);
  }
  queuedJobs.delete(id);
  liveProgress.delete(id);
  resolveQueueDrainIfIdle();

  try {
    if (self.registration?.backgroundFetch) {
      const bgReg = await self.registration.backgroundFetch.get(id).catch(() => null);
      if (bgReg) await bgReg.abort().catch(() => {});
    }
  } catch {}

  const db = await openDb();
  const tx = db.transaction(["videos", "chunks"], "readwrite");
  tx.objectStore("videos").delete(id);
  const idx = tx.objectStore("chunks").index("videoId");
  const keys = await reqToPromise(idx.getAllKeys(id));
  for (const k of Array.isArray(keys) ? keys : []) {
    tx.objectStore("chunks").delete(k);
  }
  await txDone(tx);
  emitProgressChange({ id, deleted: true });
}

async function loadExistingChunksTail(db, id, existingRecord = null) {
  const tx = db.transaction("chunks", "readonly");
  const idx = tx.objectStore("chunks").index("videoId");
  const count = Number(await reqToPromise(idx.count(id))) || 0;
  if (count === 0) {
    return { count: 0, bytes: 0 };
  }
  if (
    existingRecord &&
    Number(existingRecord.chunkCount) === count &&
    Number(existingRecord.committedBytes) > 0 &&
    Number(existingRecord.committedBytes) === Number(existingRecord.downloadedBytes)
  ) {
    return { count, bytes: Number(existingRecord.committedBytes) };
  }

  // Recovery fallback: verify contiguous chunk sequence 0..k-1 one cursor record at a time
  const sizeByIndex = new Map();
  await new Promise((resolve, reject) => {
    const req = idx.openCursor(id);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve();
        return;
      }
      const val = cursor.value;
      const chunkIndex = Number(val?.index);
      const chunkSize = Number(val?.size || val?.data?.byteLength || 0);
      if (Number.isInteger(chunkIndex) && chunkIndex >= 0 && chunkSize > 0) {
        sizeByIndex.set(chunkIndex, chunkSize);
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error("Chunk cursor failed"));
  });

  let contiguousCount = 0;
  let contiguousBytes = 0;
  while (sizeByIndex.has(contiguousCount)) {
    contiguousBytes += sizeByIndex.get(contiguousCount);
    contiguousCount++;
  }
  return { count: contiguousCount, bytes: contiguousBytes };
}

async function reconcileOrphanedRecords() {
  try {
    const items = await listVideoRecords();
    const bgIds = new Set();
    try {
      if (self.registration?.backgroundFetch?.getIds) {
        const ids = await self.registration.backgroundFetch.getIds();
        for (const bid of Array.isArray(ids) ? ids : []) bgIds.add(bid);
      }
    } catch {}

    for (const item of items) {
      if (!item?.id) continue;
      if ((item.status === "downloading" || item.status === "queued") && !activeJobs.has(item.id) && !queuedJobs.has(item.id) && !bgIds.has(item.id)) {
        item.status = "paused";
        item.updatedAt = Date.now();
        await putVideoRecord(item).catch(() => {});
      }
    }
  } catch {}
}

function resolveWorkerUrl(targetUrl) {
  const raw = String(targetUrl || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw, self.location.origin).href;
  } catch {
    return raw;
  }
}

function fetchInitForUrl(targetUrl, extra = {}) {
  const resolved = resolveWorkerUrl(targetUrl);
  const isSameOrigin = resolved.startsWith(self.location.origin);
  return {
    resolvedUrl: resolved,
    init: {
      priority: extra.priority ?? "low",
      ...extra,
      credentials: isSameOrigin ? "same-origin" : "omit",
      referrerPolicy: "no-referrer"
    }
  };
}

function parseTotalFromContentRange(headerVal) {
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(headerVal || "").trim());
  if (!m) return null;
  return {
    start: Number(m[1]),
    end: Number(m[2]),
    total: m[3] === "*" ? 0 : Number(m[3])
  };
}

async function readWithIdleTimeout(reader, timeoutMs, signal) {
  if (signal?.aborted) throw new DOMException("Download aborted", "AbortError");
  let timer = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new DOMException("Stream stalled", "TimeoutError"));
        }, timeoutMs);
      }),
      ...(signal
        ? [
            new Promise((_, reject) => {
              signal.addEventListener(
                "abort",
                () => reject(new DOMException("Download aborted", "AbortError")),
                { once: true }
              );
            })
          ]
        : [])
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isNonVideoContentType(ctRaw) {
  const ct = String(ctRaw || "").toLowerCase();
  return ct.includes("json") || ct.includes("text/html") || ct.includes("text/plain") || ct.includes("xml");
}

function looksLikeErrorBytes(chunk) {
  try {
    const len = Math.min(256, chunk?.byteLength || 0);
    if (!len) return false;
    const head = new TextDecoder("utf-8", { fatal: false })
      .decode(chunk.subarray(0, len))
      .replace(/^\uFEFF/, "")
      .trimStart()
      .toLowerCase();
    if (!head) return false;
    if (/^(?:<!doctype|<html\b|<head\b|<body\b|<script\b|<\?xml\b)/.test(head)) return true;
    if (/^\{[\s\S]*"(?:ok"\s*:\s*false|error"\s*:)/.test(head)) return true;
    if (head.includes("security shield") || (head.includes("access denied") && head.startsWith("{"))) return true;
  } catch {}
  return false;
}

async function probeTotalLength(url, signal) {
  try {
    const { resolvedUrl, init } = fetchInitForUrl(url, { method: "HEAD", cache: "no-store", signal });
    const headRes = await fetch(resolvedUrl, init);
    const ct = headRes.headers.get("content-type") || "";
    const cl = Number(headRes.headers.get("content-length") || 0);
    if (headRes.ok && !isNonVideoContentType(ct) && cl >= 32768) return cl;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }
  try {
    const { resolvedUrl, init } = fetchInitForUrl(url, {
      method: "GET",
      headers: { Range: "bytes=0-0" },
      cache: "no-store",
      signal
    });
    const rangeRes = await fetch(resolvedUrl, init);
    const ct = rangeRes.headers.get("content-type") || "";
    const cr = parseTotalFromContentRange(rangeRes.headers.get("content-range"));
    try { await rangeRes.body?.cancel(); } catch {}
    if (isNonVideoContentType(ct) || !rangeRes.ok) return 0;
    if (cr?.total > 0) return cr.total >= 32768 ? cr.total : 0;
    const cl = Number(rangeRes.headers.get("content-length") || 0);
    if (rangeRes.status === 200 && cl >= 32768) return cl;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }
  return 0;
}

function linkAbortSignals(outerSignal, innerCtrl) {
  if (!outerSignal) return () => {};
  if (outerSignal.aborted) {
    try { innerCtrl.abort(outerSignal.reason || new DOMException("Download aborted", "AbortError")); } catch {}
    return () => {};
  }
  const onAbort = () => {
    try { innerCtrl.abort(outerSignal.reason || new DOMException("Download aborted", "AbortError")); } catch {}
  };
  outerSignal.addEventListener("abort", onAbort, { once: true });
  return () => outerSignal.removeEventListener("abort", onAbort);
}

async function verifyStreamEofAtOffset(url, offset, signal) {
  try {
    const { resolvedUrl, init } = fetchInitForUrl(url, {
      method: "GET",
      headers: { Range: `bytes=${offset}-${offset}` },
      cache: "no-store",
      signal
    });
    const probeRes = await fetch(resolvedUrl, init);
    const cr = parseTotalFromContentRange(probeRes.headers.get("content-range"));
    const cl = Number(probeRes.headers.get("content-length") || 0);
    try { await probeRes.body?.cancel(); } catch {}
    if (probeRes.status === 416) {
      if (cr?.total >= 32768) {
        return { eof: offset === cr.total, total: cr.total };
      }
      return { eof: false, total: 0 };
    }
    if (probeRes.status === 206) {
      return { eof: false, total: cr?.total >= 32768 ? cr.total : 0 };
    }
    if (probeRes.status === 200 && cl >= 32768) {
      return { eof: offset === cl, total: cl };
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }
  return { eof: false, total: 0 };
}

async function resumableRangeDownload({
  url,
  fallbackUrl = "",
  startOffset = 0,
  knownTotal = 0,
  signal,
  onBytes,
  onProgress,
  onUrlSwitch = null,
  onRefreshSource = null
}) {
  let activeUrl = url;
  let activeFallback = fallbackUrl;
  let switchedToFallback = false;
  let sourceRefreshCount = 0;
  let offset = Math.max(0, Number(startOffset) || 0);
  let totalBytes = Math.max(0, Number(knownTotal) || 0);
  if (!totalBytes) {
    totalBytes = await probeTotalLength(activeUrl, signal);
    if (!totalBytes && activeFallback && activeFallback !== activeUrl) {
      const fbTotal = await probeTotalLength(activeFallback, signal);
      if (fbTotal > 0) totalBytes = fbTotal;
    }
  }

  const startedAt = Date.now();
  const initialOffset = offset;
  let consecutiveErrors = 0;

  while (totalBytes === 0 || offset < totalBytes) {
    if (signal?.aborted) throw new DOMException("Download aborted", "AbortError");
    if (offset > initialOffset) {
      const pauseMs = Date.now() < clientBusyUntil ? CLIENT_BUSY_YIELD_MS : INTER_CHUNK_YIELD_MS;
      await sleepWithAbort(pauseMs, signal);
    }
    const reqEnd = totalBytes > 0 ? Math.min(totalBytes - 1, offset + RANGE_FETCH_SIZE - 1) : offset + RANGE_FETCH_SIZE - 1;
    const connectCtrl = new AbortController();
    const unlinkSignal = linkAbortSignals(signal, connectCtrl);
    const connectTimer = setTimeout(() => {
      connectCtrl.abort(new DOMException("Connection timed out", "TimeoutError"));
    }, 30000);
    const reqSignal = connectCtrl.signal;

    let res = null;
    let reader = null;
    let progressInAttempt = 0;
    let serverIgnoredRange = false;

    try {
      const { resolvedUrl, init } = fetchInitForUrl(activeUrl, {
        headers: { Range: `bytes=${offset}-${reqEnd}` },
        cache: "no-store",
        signal: reqSignal
      });
      res = await fetch(resolvedUrl, init);
      clearTimeout(connectTimer);
      unlinkSignal();

      if (res.status === 416) {
        const cr = parseTotalFromContentRange(res.headers.get("content-range"));
        try { await res.body?.cancel(); } catch {}
        if (cr?.total >= 32768 && offset === cr.total && (totalBytes === 0 || cr.total === totalBytes)) {
          totalBytes = cr.total;
          break;
        }
        if (cr?.total > 0 && totalBytes > 0 && cr.total !== totalBytes) {
          throw Object.assign(new Error(`Source file size mismatch on resume (${formatBytes(cr.total)} vs ${formatBytes(totalBytes)})`), { httpStatus: 409 });
        }
        throw Object.assign(new Error("HTTP 416 Range not satisfiable"), { httpStatus: 416 });
      }

      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get("retry-after") || 0);
        try { await res.body?.cancel(); } catch {}
        throw Object.assign(new Error(`Server busy (HTTP ${res.status})`), { retryAfterMs: retryAfter * 1000, httpStatus: res.status });
      }

      if (!res.ok && res.status !== 206) {
        try { await res.body?.cancel(); } catch {}
        throw Object.assign(new Error(`HTTP ${res.status}`), { httpStatus: res.status });
      }

      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (isNonVideoContentType(ct)) {
        try { await res.body?.cancel(); } catch {}
        throw Object.assign(new Error("Server returned an error page instead of video"), { httpStatus: 502 });
      }

      const cr = parseTotalFromContentRange(res.headers.get("content-range"));
      if (cr?.total > 0) {
        if (offset > 0 && totalBytes > 0 && Math.abs(cr.total - totalBytes) > 4096) {
          try { await res.body?.cancel(); } catch {}
          throw Object.assign(new Error(`Source size mismatch (${formatBytes(cr.total)} vs ${formatBytes(totalBytes)})`), { httpStatus: 409 });
        }
        if (totalBytes === 0 || (offset === 0 && cr.total >= 32768) || cr.total > totalBytes) {
          totalBytes = cr.total;
        }
      } else if (res.status === 200) {
        serverIgnoredRange = true;
        const cl = Number(res.headers.get("content-length") || 0);
        if (cl > 0 && cl < 32768) {
          try { await res.body?.cancel(); } catch {}
          throw Object.assign(new Error("Download response was too small to be a video"), { httpStatus: 502 });
        }
        if (cl >= 32768) {
          if (offset > 0 && totalBytes > 0 && Math.abs(cl - totalBytes) > 4096) {
            try { await res.body?.cancel(); } catch {}
            throw Object.assign(new Error(`Source size mismatch (${formatBytes(cl)} vs ${formatBytes(totalBytes)})`), { httpStatus: 409 });
          }
          if (totalBytes === 0 || offset === 0) totalBytes = cl;
        }
      }

      if (res.status === 206 && cr && cr.start > offset) {
        try { await res.body?.cancel(); } catch {}
        throw Object.assign(new Error(`Upstream range gap (${cr.start} > ${offset})`), { httpStatus: 502 });
      }

      let skipBytes = 0;
      if (res.status === 200 && offset > 0) {
        skipBytes = offset;
      } else if (res.status === 206 && cr && cr.start < offset) {
        skipBytes = offset - cr.start;
      }

      let streamReachedEof = false;
      if (!res.body) {
        const ab = await res.arrayBuffer();
        streamReachedEof = true;
        let view = new Uint8Array(ab);
        if (offset === 0 && skipBytes === 0 && looksLikeErrorBytes(view)) {
          throw Object.assign(new Error("Server returned an error page instead of video"), { httpStatus: 502 });
        }
        if (skipBytes > 0) {
          view = skipBytes < view.byteLength ? view.subarray(skipBytes) : new Uint8Array(0);
        }
        if (view.byteLength > 0) {
          await onBytes(view, totalBytes);
          offset += view.byteLength;
          progressInAttempt += view.byteLength;
        }
      } else {
        reader = res.body.getReader();
        while (true) {
          const { done, value } = await readWithIdleTimeout(reader, READ_IDLE_TIMEOUT_MS, signal);
          if (done) {
            streamReachedEof = true;
            break;
          }
          if (!value || !value.byteLength) continue;
          let chunk = value;
          if (skipBytes > 0) {
            if (skipBytes >= chunk.byteLength) {
              skipBytes -= chunk.byteLength;
              continue;
            }
            chunk = chunk.subarray(skipBytes);
            skipBytes = 0;
          }
          if (offset === 0 && progressInAttempt === 0 && looksLikeErrorBytes(chunk)) {
            try { await reader.cancel(); } catch {}
            throw Object.assign(new Error("Server returned an error page instead of video"), { httpStatus: 502 });
          }
          if (totalBytes > 0 && offset + chunk.byteLength > totalBytes) {
            chunk = chunk.subarray(0, totalBytes - offset);
          }
          if (chunk.byteLength > 0) {
            await onBytes(chunk, totalBytes);
            offset += chunk.byteLength;
            progressInAttempt += chunk.byteLength;
            consecutiveErrors = 0;
            const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
            const speedBps = (offset - initialOffset) / elapsedSec;
            onProgress?.(offset, totalBytes, speedBps);
          }
          if (totalBytes > 0 && offset >= totalBytes) break;
        }
      }

      if (progressInAttempt > 0) {
        const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
        const speedBps = (offset - initialOffset) / elapsedSec;
        onProgress?.(offset, totalBytes, speedBps);
      }

      if (totalBytes > 0 && offset >= totalBytes) break;
      if (totalBytes === 0 && streamReachedEof && offset >= 32768) {
        const eofCheck = await verifyStreamEofAtOffset(activeUrl, offset, signal);
        if (eofCheck.total >= 32768 && eofCheck.total > totalBytes) {
          totalBytes = eofCheck.total;
        }
        if (eofCheck.eof) {
          totalBytes = offset;
          break;
        }
        if (eofCheck.total > offset) {
          throw Object.assign(new Error(`Stream ended early at ${formatBytes(offset)} / ${formatBytes(eofCheck.total)}`), { httpStatus: 502 });
        }
      }
      if (streamReachedEof && totalBytes > 0 && offset < totalBytes) {
        throw Object.assign(new Error(`Stream dropped early at ${formatBytes(offset)} / ${formatBytes(totalBytes)}`), { httpStatus: 502 });
      }
      if (progressInAttempt === 0) {
        throw Object.assign(new Error("Server returned an empty or truncated stream"), { httpStatus: 502 });
      }
    } catch (err) {
      clearTimeout(connectTimer);
      unlinkSignal();
      try { await reader?.cancel(); } catch {}
      if (signal?.aborted || err?.name === "AbortError") {
        throw new DOMException("Download aborted", "AbortError");
      }
      if (err?.name === "QuotaExceededError") {
        throw new Error("Device browser storage full — delete old offline videos or use Direct Browser Save.");
      }
      consecutiveErrors++;
      const st = Number(err?.httpStatus || 0);
      const immediateSwitch =
        err instanceof TypeError || err?.name === "TimeoutError" || st === 400 || st === 401 || st === 403 || st === 404 || st === 409 || st === 410 || st === 416;
      const tol = totalBytes > 10 * 1024 * 1024 ? Math.max(4096, Math.round(totalBytes * 0.0005)) : 4096;
      if (activeFallback && !switchedToFallback && activeFallback !== activeUrl && (immediateSwitch || consecutiveErrors >= 2)) {
        switchedToFallback = true;
        let canSwitch = true;
        if (offset > 0 && totalBytes > 0) {
          const fbTotal = await probeTotalLength(activeFallback, signal).catch(() => 0);
          if (!fbTotal || Math.abs(fbTotal - totalBytes) > tol) {
            canSwitch = false;
          }
        }
        if (canSwitch) {
          activeUrl = activeFallback;
          consecutiveErrors = 0;
          onUrlSwitch?.(activeUrl);
          continue;
        }
      }
      const shouldRefresh =
        st === 400 || st === 401 || st === 403 || st === 404 || st === 409 || st === 410 || st === 416 ||
        st === 502 || st === 503 || st === 504 || err instanceof TypeError || err?.name === "TimeoutError" ||
        consecutiveErrors >= 3;
      if (shouldRefresh && sourceRefreshCount < MAX_SOURCE_REFRESHES && typeof onRefreshSource === "function") {
        sourceRefreshCount++;
        try {
          const fresh = await onRefreshSource(totalBytes);
          if (fresh?.url) {
            let canUseFresh = true;
            if (offset > 0 && totalBytes > 0) {
              const freshTotal = await probeTotalLength(fresh.url, signal).catch(() => 0);
              const isInternalProxy = /^\/api\/(?:movie-api\/download-file|cinepulse-media|mlbd-stream\.mp4)/i.test(fresh.url);
              if (freshTotal > 0 ? Math.abs(freshTotal - totalBytes) > tol : !isInternalProxy) {
                canUseFresh = false;
              }
            }
            if (canUseFresh) {
              activeUrl = fresh.url;
              activeFallback = fresh.fallbackUrl || "";
              switchedToFallback = false;
              consecutiveErrors = 0;
              onUrlSwitch?.(activeUrl);
              continue;
            }
          }
        } catch {}
      }
      if (consecutiveErrors > MAX_RETRIES) throw err;
      const waitMs = Math.min(12000, Math.max(Number(err?.retryAfterMs) || 0, 750 * consecutiveErrors));
      await sleepWithAbort(waitMs, signal);
    } finally {
      clearTimeout(connectTimer);
      unlinkSignal();
      try { reader?.releaseLock(); } catch {}
    }
  }

  if (totalBytes < 32768 || offset !== totalBytes) {
    throw new Error(`Incomplete download (${formatBytes(offset)} / ${formatBytes(totalBytes) || "?"})`);
  }

  return { downloadedBytes: offset, totalBytes };
}

async function fetchPosterDataUrlInSw(posterUrl, posterFallbackUrl = "") {
  const candidates = [posterUrl, posterFallbackUrl].filter((u, i, a) => u && a.indexOf(u) === i);
  for (const candidate of candidates) {
    try {
      const { resolvedUrl, init } = fetchInitForUrl(candidate, {
        cache: "force-cache",
        signal: AbortSignal.timeout(8000)
      });
      const res = await fetch(resolvedUrl, init);
      if (!res.ok) continue;
      const mime = (res.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
      if (!mime.startsWith("image/")) continue;
      const ab = await res.arrayBuffer();
      if (!ab || ab.byteLength > 512 * 1024) continue;
      const bytes = new Uint8Array(ab);
      let bin = "";
      const step = 8192;
      for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
      }
      return `data:${mime};base64,${btoa(bin)}`;
    } catch {}
  }
  return "";
}

async function fetchOfflineSubtitlesInSw(subtitles = []) {
  const out = [];
  const list = (Array.isArray(subtitles) ? subtitles : []).slice(0, 6);
  await Promise.allSettled(
    list.map(async s => {
      if (!s?.url) return;
      try {
        const { resolvedUrl, init } = fetchInitForUrl(s.url, {
          cache: "force-cache",
          signal: AbortSignal.timeout(8000)
        });
        const r = await fetch(resolvedUrl, init);
        if (!r.ok) return;
        const vttText = await r.text();
        if (vttText) {
          out.push({
            label: s.label || s.language || "Subtitle",
            language: s.language || "und",
            vttText
          });
        }
      } catch {}
    })
  );
  return out;
}

function buildExportUrl(record) {
  const cleanTitle = String(record?.title || "MovieStreamBD").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "MovieStreamBD";
  const ep = record?.episodeLabel ? ` - ${String(record.episodeLabel).replace(/[\\/:*?"<>|]+/g, " ").trim()}` : "";
  const fname = record?.exportFilename || `${cleanTitle}${ep} - ${record?.quality || "HD"}.mp4`;
  return `/sw-download-export/${encodeURIComponent(record.id)}?filename=${encodeURIComponent(fname)}`;
}

async function refreshExpiredSourceInSw(record, knownExpectedBytes = 0, signal = undefined) {
  if (!record?.path) return null;
  try {
    const qs = new URLSearchParams({
      path: String(record.path),
      title: String(record.title || ""),
      se: String(record.se || 0),
      ep: String(record.ep || 1)
    });
    const r = await fetch(`/api/movie-api/stream?${qs.toString()}`, { cache: "no-store", signal });
    if (!r.ok) return null;
    const data = await r.json().catch(() => null);
    const list = Array.isArray(data?.sources) ? data.sources : [];
    const mp4s = list.filter(s => s?.url && !/\.m3u8(?:$|[?#])/i.test(s.url) && !/\/api\/mlbd-hls\.m3u8/i.test(s.url));
    if (!mp4s.length) return null;
    const expectedBytes = Number(knownExpectedBytes || record.totalBytes || 0);
    const decorate = raw => {
      const u = new URL(raw, self.location.origin);
      if (u.origin === self.location.origin && (u.pathname === "/api/cinepulse-media" || u.pathname === "/api/mlbd-stream.mp4" || u.pathname === "/api/movie-api/download-file")) {
        u.searchParams.set("download", "1");
        return u.pathname + u.search;
      }
      return u.href;
    };

    const swTol = expectedBytes > 10 * 1024 * 1024 ? Math.max(4096, Math.round(expectedBytes * 0.0005)) : 4096;
    let match =
      (expectedBytes > 0 && mp4s.find(s => Number(s.size) > 0 && Math.abs(Number(s.size) - expectedBytes) <= swTol)) ||
      null;

    if (!match && expectedBytes > 0) {
      const ordered = [
        ...mp4s.filter(s => record.quality && s.quality === record.quality),
        ...mp4s.filter(s => !record.quality || s.quality !== record.quality)
      ].slice(0, 4);
      for (const cand of ordered) {
        const candUrl = decorate(cand.url);
        const sz = await probeTotalLength(candUrl, signal).catch(() => 0);
        if (sz > 0 && Math.abs(sz - expectedBytes) <= swTol) {
          match = cand;
          break;
        }
      }
    }

    if (!match) {
      match = (record.quality && mp4s.find(s => s.quality === record.quality)) || mp4s[0];
    }
    const nextUrl = decorate(match.url);
    const nextFb = match.proxyUrl && match.proxyUrl !== match.url ? decorate(match.proxyUrl) : "";
    return { url: nextUrl, fallbackUrl: nextFb };
  } catch {
    return null;
  }
}

async function showCompletionNotification(record) {
  const titleLabel = record?.episodeLabel ? `${record.title} (${record.episodeLabel})` : record?.title || "MovieStream BD";
  const sizeText = formatBytes(record?.downloadedBytes || record?.totalBytes || 0);
  const body = record?.saveToDevice
    ? `Saved to Device (${record?.quality || "HD"}${sizeText ? ` · ${sizeText}` : ""}). Ready in Downloads & Offline Library.`
    : `Download complete (${record?.quality || "HD"}${sizeText ? ` · ${sizeText}` : ""}). Tap to watch offline.`;

  broadcastEvent({
    type: "CV_DL_COMPLETE_NOTICE",
    detail: {
      id: record.id,
      title: record.title,
      episodeLabel: record.episodeLabel || "",
      quality: record.quality || "HD",
      totalBytes: record.downloadedBytes || record.totalBytes || 0,
      posterDataUrl: record.posterDataUrl || "",
      posterFallbackUrl: record.posterFallbackUrl || "",
      saveToDevice: Boolean(record.saveToDevice),
      exportFilename: record.exportFilename || "",
      exportUrl: buildExportUrl(record)
    }
  });

  try {
    if (typeof self.Notification !== "undefined" && self.Notification.permission === "granted" && self.registration?.showNotification) {
      await self.registration.showNotification(record?.saveToDevice ? `Download Complete: ${titleLabel}` : `Ready Offline: ${titleLabel}`, {
        body,
        icon: "/favicon.svg",
        badge: "/favicon.svg",
        tag: `cv-dl-${record.id}`,
        data: {
          id: record.id,
          url: `/watch.html?offline=${encodeURIComponent(record.id)}`
        }
      });
    }
  } catch {}
}

async function runSingleSwDownload(opts) {
  const id = opts.id;
  const abortController = new AbortController();
  const startedAt = Date.now();

  const promise = (async () => {
    const db = await openDb();
    const existing = await getVideoRecord(id);
    const { count: existingCount, bytes: existingBytes } = await loadExistingChunksTail(db, id, existing);

    if (existing && existing.status === "complete" && existing.totalBytes > 0 && existingBytes >= existing.totalBytes) {
      if (opts.saveToDevice && !existing.pendingDeviceExport) {
        existing.saveToDevice = true;
        existing.pendingDeviceExport = true;
        if (opts.exportFilename) existing.exportFilename = String(opts.exportFilename);
        await putVideoRecord(existing).catch(() => {});
        await showCompletionNotification(existing);
      }
      emitProgressChange({ id, status: "complete", downloadedBytes: existingBytes, totalBytes: existing.totalBytes, speedBps: 0, saveToDevice: Boolean(existing.saveToDevice) });
      return existing;
    }

    const now = Date.now();
    const record = {
      id,
      path: String(opts.path || existing?.path || ""),
      title: String(opts.title || existing?.title || "MovieStream BD Video"),
      episodeLabel: String(opts.episodeLabel || existing?.episodeLabel || ""),
      se: Number(opts.se ?? existing?.se ?? 0) || 0,
      ep: Number(opts.ep ?? existing?.ep ?? 1) || 1,
      quality: String(opts.quality || existing?.quality || "HD"),
      sourceUrl: String(opts.url || existing?.sourceUrl || ""),
      fallbackUrl: String(opts.fallbackUrl || existing?.fallbackUrl || ""),
      mimeType: "video/mp4",
      totalBytes: Number(existing?.totalBytes || opts.totalBytes || 0),
      downloadedBytes: existingBytes,
      committedBytes: existingBytes,
      chunkCount: existingCount,
      chunkSize: CHUNK_SIZE,
      posterDataUrl: existing?.posterDataUrl || opts.posterDataUrl || "",
      posterFallbackUrl: String(opts.posterFallbackUrl || existing?.posterFallbackUrl || ""),
      subtitles: Array.isArray(existing?.subtitles) ? existing.subtitles : [],
      saveToDevice: Boolean(opts.saveToDevice ?? existing?.saveToDevice),
      exportFilename: String(opts.exportFilename || existing?.exportFilename || ""),
      pendingDeviceExport: false,
      status: "downloading",
      error: "",
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    await putVideoRecord(record);
    emitProgressChange({ id, status: "downloading", downloadedBytes: existingBytes, totalBytes: record.totalBytes, speedBps: 0, mode: "sw", saveToDevice: record.saveToDevice });

    // Non-blocking poster & subtitle fetch — patch latest DB row safely without clobbering chunk offsets
    Promise.all([
      !record.posterDataUrl && (opts.posterUrl || record.posterFallbackUrl)
        ? fetchPosterDataUrlInSw(opts.posterUrl || record.posterFallbackUrl, record.posterFallbackUrl)
        : Promise.resolve(""),
      (!record.subtitles || !record.subtitles.length) && Array.isArray(opts.subtitles)
        ? fetchOfflineSubtitlesInSw(opts.subtitles)
        : Promise.resolve([])
    ]).then(async ([pData, subData]) => {
      if (!pData && !subData.length) return;
      if (pData) record.posterDataUrl = pData;
      if (subData.length) record.subtitles = subData;
      const latest = (await getVideoRecord(id)) || record;
      if (pData) latest.posterDataUrl = pData;
      if (subData.length) latest.subtitles = subData;
      latest.updatedAt = Date.now();
      await putVideoRecord(latest).catch(() => {});
    });

    let nextChunkIndex = existingCount;
    let committedBytes = existingBytes;
    let pendingParts = [];
    let pendingBytes = 0;
    let lastUiTick = 0;

    const flushPending = async () => {
      if (!pendingBytes) return;
      const merged = new Uint8Array(pendingBytes);
      let pos = 0;
      for (const p of pendingParts) {
        merged.set(p, pos);
        pos += p.byteLength;
      }
      pendingParts = [];
      pendingBytes = 0;
      const idxToWrite = nextChunkIndex;
      const nextCommittedBytes = committedBytes + merged.byteLength;
      const nextRecord = {
        ...record,
        chunkCount: idxToWrite + 1,
        downloadedBytes: nextCommittedBytes,
        committedBytes: nextCommittedBytes,
        updatedAt: Date.now()
      };
      await putChunkAndUpdateRecord(id, idxToWrite, merged, nextRecord);
      nextChunkIndex = idxToWrite + 1;
      committedBytes = nextCommittedBytes;
      record.chunkCount = nextRecord.chunkCount;
      record.downloadedBytes = nextCommittedBytes;
      record.committedBytes = nextCommittedBytes;
      record.updatedAt = nextRecord.updatedAt;
    };

    try {
      const res = await resumableRangeDownload({
        url: record.sourceUrl,
        fallbackUrl: record.fallbackUrl,
        startOffset: existingBytes,
        knownTotal: record.totalBytes,
        signal: abortController.signal,
        onUrlSwitch: nextUrl => {
          record.sourceUrl = nextUrl;
        },
        onRefreshSource: expectedTotal => refreshExpiredSourceInSw(record, expectedTotal, abortController.signal),
        onBytes: async (chunk, detectedTotal) => {
          if (detectedTotal > 0 && detectedTotal !== record.totalBytes) {
            record.totalBytes = detectedTotal;
          }
          pendingParts.push(chunk.slice());
          pendingBytes += chunk.byteLength;
          if (pendingBytes >= CHUNK_SIZE) {
            await flushPending();
          }
        },
        onProgress: (done, total, speedBps) => {
          if (total > 0) record.totalBytes = total;
          const nowMs = Date.now();
          if (nowMs - lastUiTick >= 800) {
            lastUiTick = nowMs;
            emitProgressChange({ id, status: "downloading", downloadedBytes: done, totalBytes: total, speedBps, mode: "sw", saveToDevice: record.saveToDevice });
          }
        }
      });

      await flushPending();
      if (res.totalBytes < 32768 || committedBytes !== res.totalBytes) {
        throw new Error(`Incomplete download (${formatBytes(committedBytes)} / ${formatBytes(res.totalBytes) || "?"})`);
      }
      record.totalBytes = res.totalBytes;
      record.downloadedBytes = committedBytes;
      record.committedBytes = committedBytes;
      record.status = "complete";
      record.pendingDeviceExport = Boolean(record.saveToDevice);
      record.error = "";
      record.updatedAt = Date.now();
      await putVideoRecord(record);
      emitProgressChange({
        id,
        status: "complete",
        downloadedBytes: record.downloadedBytes,
        totalBytes: record.totalBytes,
        speedBps: 0,
        mode: "sw",
        saveToDevice: record.saveToDevice,
        pendingDeviceExport: record.pendingDeviceExport
      });
      await showCompletionNotification(record);
      return record;
    } catch (err) {
      try { await flushPending(); } catch {}
      record.downloadedBytes = committedBytes;
      record.committedBytes = committedBytes;
      if (err?.name === "AbortError") {
        record.status = "paused";
        record.error = "";
        record.updatedAt = Date.now();
        await putVideoRecord(record).catch(() => {});
        emitProgressChange({ id, status: "paused", downloadedBytes: committedBytes, totalBytes: record.totalBytes, speedBps: 0, mode: "sw", saveToDevice: record.saveToDevice });
        return record;
      }
      record.status = "error";
      record.error = err?.message || "Download interrupted";
      record.updatedAt = Date.now();
      await putVideoRecord(record).catch(() => {});
      emitProgressChange({
        id,
        status: "error",
        downloadedBytes: committedBytes,
        totalBytes: record.totalBytes,
        speedBps: 0,
        error: record.error,
        mode: "sw",
        saveToDevice: record.saveToDevice
      });
      return record;
    } finally {
      activeJobs.delete(id);
      processQueue();
      resolveQueueDrainIfIdle();
    }
  })();

  activeJobs.set(id, { abortController, promise, startedAt });
  return promise;
}

async function processQueue() {
  if (queueRunning) return;
  queueRunning = true;
  try {
    while (activeJobs.size < MAX_CONCURRENT_DOWNLOADS && queuedJobs.size > 0) {
      const nextEntry = queuedJobs.entries().next().value;
      if (!nextEntry) break;
      const [id, jobOpts] = nextEntry;
      queuedJobs.delete(id);
      runSingleSwDownload(jobOpts).catch(() => {});
    }
  } finally {
    queueRunning = false;
    resolveQueueDrainIfIdle();
  }
}

async function enqueueSwDownload(opts) {
  const id = opts?.id;
  if (!id || !opts?.url) return;
  if (activeJobs.has(id) || queuedJobs.has(id)) return;

  const existing = await getVideoRecord(id);
  const db = await openDb();
  const { count: existingCount, bytes: existingBytes } = await loadExistingChunksTail(db, id, existing);
  if (existing && existing.status === "complete" && existing.totalBytes > 0 && existingBytes >= existing.totalBytes) {
    if (opts.saveToDevice) {
      existing.saveToDevice = true;
      existing.pendingDeviceExport = true;
      if (opts.exportFilename) existing.exportFilename = String(opts.exportFilename);
      await putVideoRecord(existing).catch(() => {});
      await showCompletionNotification(existing);
    }
    emitProgressChange({ id, status: "complete", downloadedBytes: existingBytes, totalBytes: existing.totalBytes, speedBps: 0, saveToDevice: Boolean(existing.saveToDevice) });
    return;
  }

  const now = Date.now();
  const record = {
    id,
    path: String(opts.path || existing?.path || ""),
    title: String(opts.title || existing?.title || "MovieStream BD Video"),
    episodeLabel: String(opts.episodeLabel || existing?.episodeLabel || ""),
    se: Number(opts.se ?? existing?.se ?? 0) || 0,
    ep: Number(opts.ep ?? existing?.ep ?? 1) || 1,
    quality: String(opts.quality || existing?.quality || "HD"),
    sourceUrl: String(opts.url || existing?.sourceUrl || ""),
    fallbackUrl: String(opts.fallbackUrl || existing?.fallbackUrl || ""),
    mimeType: "video/mp4",
    totalBytes: Number(existing?.totalBytes || opts.totalBytes || 0),
    downloadedBytes: existingBytes,
    committedBytes: existingBytes,
    chunkCount: existingCount,
    chunkSize: CHUNK_SIZE,
    posterDataUrl: existing?.posterDataUrl || opts.posterDataUrl || "",
    posterFallbackUrl: String(opts.posterFallbackUrl || existing?.posterFallbackUrl || ""),
    subtitles: Array.isArray(existing?.subtitles) ? existing.subtitles : [],
    saveToDevice: Boolean(opts.saveToDevice ?? existing?.saveToDevice),
    exportFilename: String(opts.exportFilename || existing?.exportFilename || ""),
    pendingDeviceExport: false,
    status: activeJobs.size >= MAX_CONCURRENT_DOWNLOADS ? "queued" : "downloading",
    error: "",
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
  await putVideoRecord(record);

  queuedJobs.set(id, opts);
  if (record.status === "queued") {
    emitProgressChange({ id, status: "queued", downloadedBytes: existingBytes, totalBytes: record.totalBytes, speedBps: 0, mode: "sw", saveToDevice: record.saveToDevice });
  }
  await processQueue();
}

async function pauseSwDownload(id) {
  if (!id) return;
  if (queuedJobs.has(id)) {
    queuedJobs.delete(id);
    const rec = await getVideoRecord(id);
    if (rec) {
      rec.status = "paused";
      rec.error = "";
      rec.updatedAt = Date.now();
      await putVideoRecord(rec).catch(() => {});
      emitProgressChange({ id, status: "paused", downloadedBytes: rec.downloadedBytes || 0, totalBytes: rec.totalBytes || 0, speedBps: 0, mode: "sw", saveToDevice: Boolean(rec.saveToDevice) });
    }
    resolveQueueDrainIfIdle();
    return;
  }
  const active = activeJobs.get(id);
  if (active) {
    active.abortController.abort();
  }
  try {
    if (self.registration?.backgroundFetch) {
      const bgReg = await self.registration.backgroundFetch.get(id).catch(() => null);
      if (bgReg) await bgReg.abort().catch(() => {});
    }
  } catch {}
}

async function pauseAllSwDownloads() {
  for (const id of [...queuedJobs.keys()]) {
    await pauseSwDownload(id);
  }
  for (const [id, active] of activeJobs.entries()) {
    try { active.abortController.abort(); } catch {}
    activeJobs.delete(id);
  }
  resolveQueueDrainIfIdle();
}

async function resumeAllSwDownloads() {
  const items = await listVideoRecords();
  for (const rec of items) {
    if ((rec.status === "paused" || rec.status === "error") && rec.sourceUrl) {
      await enqueueSwDownload({ ...rec, url: rec.sourceUrl });
    }
  }
}

// Native Background Fetch API Handlers (when supported by browser)
self.addEventListener("backgroundfetchsuccess", event => {
  const bgReg = event.registration;
  const id = bgReg.id;
  event.waitUntil(
    (async () => {
      try {
        const records = await bgReg.matchAll();
        const first = records?.[0];
        if (!first) throw new Error("Empty background fetch payload");
        const response = await first.responseReady;
        if (!response || !response.ok) throw new Error(`HTTP ${response?.status || 502}`);

        const db = await openDb();
        // Replace partial chunks cleanly with full verified BackgroundFetch stream in 4 MiB chunks
        const clearTx = db.transaction("chunks", "readwrite");
        const idx = clearTx.objectStore("chunks").index("videoId");
        const oldKeys = await reqToPromise(idx.getAllKeys(id));
        for (const k of Array.isArray(oldKeys) ? oldKeys : []) {
          clearTx.objectStore("chunks").delete(k);
        }
        await txDone(clearTx);

        let chunkIdx = 0;
        let totalWritten = 0;
        let pendingParts = [];
        let pendingBytes = 0;

        const flushBuf = async () => {
          if (!pendingBytes) return;
          const merged = new Uint8Array(pendingBytes);
          let pos = 0;
          for (const p of pendingParts) {
            merged.set(p, pos);
            pos += p.byteLength;
          }
          pendingParts = [];
          pendingBytes = 0;
          await putChunkRecord(id, chunkIdx, merged);
          chunkIdx++;
        };

        if (response.body) {
          const reader = response.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            pendingParts.push(value);
            pendingBytes += value.byteLength;
            totalWritten += value.byteLength;
            if (pendingBytes >= CHUNK_SIZE) await flushBuf();
          }
          await flushBuf();
        } else {
          const ab = await response.arrayBuffer();
          const bytes = new Uint8Array(ab);
          for (let off = 0; off < bytes.byteLength; off += CHUNK_SIZE) {
            await putChunkRecord(id, chunkIdx++, bytes.subarray(off, Math.min(bytes.byteLength, off + CHUNK_SIZE)));
          }
          totalWritten = bytes.byteLength;
        }

        const existing = await getVideoRecord(id);
        const updated = {
          ...(existing || { id, title: "MovieStream BD Video", quality: "HD", se: 0, ep: 1 }),
          totalBytes: totalWritten,
          downloadedBytes: totalWritten,
          committedBytes: totalWritten,
          chunkCount: chunkIdx,
          chunkSize: CHUNK_SIZE,
          status: "complete",
          error: "",
          updatedAt: Date.now()
        };
        await putVideoRecord(updated);
        emitProgressChange({ id, status: "complete", downloadedBytes: totalWritten, totalBytes: totalWritten, speedBps: 0, mode: "bgfetch" });
        await event.updateUI({ title: `Saved Offline: ${updated.title}` }).catch(() => {});
        await showCompletionNotification(updated);
      } catch (err) {
        const existing = await getVideoRecord(id);
        if (existing) {
          existing.status = "error";
          existing.error = err?.message || "Background fetch store failed";
          existing.updatedAt = Date.now();
          await putVideoRecord(existing).catch(() => {});
        }
        emitProgressChange({ id, status: "error", error: err?.message || "Background fetch failed", mode: "bgfetch" });
      }
    })()
  );
});

self.addEventListener("backgroundfetchfail", event => {
  const id = event.registration.id;
  event.waitUntil(
    (async () => {
      const existing = await getVideoRecord(id);
      if (existing) {
        existing.status = "error";
        existing.error = "Background download failed — tap Resume to continue";
        existing.updatedAt = Date.now();
        await putVideoRecord(existing).catch(() => {});
      }
      emitProgressChange({ id, status: "error", error: "Background download interrupted", mode: "bgfetch" });
      await event.updateUI({ title: "Download interrupted — tap to resume" }).catch(() => {});
    })()
  );
});

self.addEventListener("backgroundfetchabort", event => {
  const id = event.registration.id;
  event.waitUntil(
    (async () => {
      const existing = await getVideoRecord(id);
      if (existing && existing.status !== "complete") {
        existing.status = "paused";
        existing.updatedAt = Date.now();
        await putVideoRecord(existing).catch(() => {});
      }
      emitProgressChange({ id, status: "paused", mode: "bgfetch" });
    })()
  );
});

self.addEventListener("backgroundfetchclick", event => {
  event.waitUntil(
    self.clients.openWindow("/saved.html?tab=offline").catch(() => {})
  );
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || "/saved.html?tab=offline";
  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windowClients) {
        if ("focus" in client) {
          await client.focus().catch(() => {});
          if ("navigate" in client) {
            return client.navigate(targetUrl).catch(() => {});
          }
          return client;
        }
      }
      return self.clients.openWindow(targetUrl);
    })()
  );
});

// Zero-RAM Range-aware streaming export from IndexedDB chunks straight to Device Downloads folder
async function buildSwExportResponse(request, requestUrl) {
  const rawId = requestUrl.pathname.slice("/sw-download-export/".length);
  let id = "";
  try { id = decodeURIComponent(rawId); } catch { id = rawId; }
  if (!id) return new Response("Invalid download ID", { status: 400 });

  const db = await openDb();
  const meta = await getVideoRecord(id);
  if (!meta) return new Response("Offline video not found", { status: 404 });

  const keysTx = db.transaction("chunks", "readonly");
  const idx = keysTx.objectStore("chunks").index("videoId");
  const rawKeys = await reqToPromise(idx.getAllKeys(id));
  const sortedKeys = (Array.isArray(rawKeys) ? rawKeys : []).sort((a, b) => {
    const na = Number(String(a).split("::").pop()) || 0;
    const nb = Number(String(b).split("::").pop()) || 0;
    return na - nb;
  });
  if (!sortedKeys.length) return new Response("No video data saved", { status: 404 });

  const qFilename = requestUrl.searchParams.get("filename") || meta.exportFilename || "";
  const cleanTitle = String(qFilename || `${meta.title || "MovieStreamBD"}${meta.episodeLabel ? ` - ${meta.episodeLabel}` : ""} - ${meta.quality || "HD"}.mp4`)
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140) || "MovieStreamBD-Video.mp4";
  const finalName = cleanTitle.toLowerCase().endsWith(".mp4") ? cleanTitle : `${cleanTitle}.mp4`;
  const asciiFallback = finalName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "");

  const rangeHeader = request?.headers?.get("range") || "";
  const chunkSpans = [];
  let totalBytes = 0;

  if (rangeHeader || !Number(meta.committedBytes || meta.downloadedBytes)) {
    let cursorOffset = 0;
    for (const key of sortedKeys) {
      const tx = db.transaction("chunks", "readonly");
      const rec = await reqToPromise(tx.objectStore("chunks").get(key));
      const sz = Number(rec?.size || rec?.data?.byteLength || 0);
      if (sz > 0) {
        chunkSpans.push({ key, start: cursorOffset, end: cursorOffset + sz - 1, size: sz });
        cursorOffset += sz;
      }
    }
    totalBytes = cursorOffset;
  } else {
    totalBytes = Number(meta.committedBytes || meta.downloadedBytes || meta.totalBytes || 0);
  }

  let status = 200;
  let startByte = 0;
  let endByte = Math.max(0, totalBytes - 1);
  let sliceKeys = sortedKeys;
  let startKeyOffset = 0;

  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!m || (m[1] === "" && m[2] === "")) {
      return new Response("Invalid Range", { status: 416, headers: { "Content-Range": `bytes */${totalBytes}` } });
    }
    if (m[1] === "") {
      const suffixLen = Number(m[2]);
      startByte = Math.max(0, totalBytes - suffixLen);
      endByte = Math.max(0, totalBytes - 1);
    } else {
      startByte = Number(m[1]);
      endByte = m[2] !== "" ? Math.min(totalBytes - 1, Number(m[2])) : Math.max(0, totalBytes - 1);
    }
    if (!Number.isFinite(startByte) || !Number.isFinite(endByte) || startByte >= totalBytes || startByte > endByte) {
      return new Response("Range Not Satisfiable", { status: 416, headers: { "Content-Range": `bytes */${totalBytes}` } });
    }
    status = 206;
    const filtered = [];
    for (const sp of chunkSpans) {
      if (sp.end < startByte) continue;
      if (sp.start > endByte) break;
      filtered.push(sp);
    }
    sliceKeys = filtered;
    startKeyOffset = filtered.length ? Math.max(0, startByte - filtered[0].start) : 0;
  }

  const contentLength = totalBytes > 0 ? (endByte - startByte + 1) : 0;
  let cursorPos = 0;
  let remaining = contentLength;

  const stream = new ReadableStream({
    async pull(controller) {
      while (cursorPos < sliceKeys.length && remaining > 0) {
        const entry = sliceKeys[cursorPos];
        const isFirst = cursorPos === 0;
        cursorPos++;
        const key = typeof entry === "string" ? entry : entry.key;
        try {
          const tx = db.transaction("chunks", "readonly");
          const rec = await reqToPromise(tx.objectStore("chunks").get(key));
          if (!rec?.data) continue;
          let view = new Uint8Array(rec.data);
          if (status === 206 && isFirst && startKeyOffset > 0) {
            view = view.subarray(startKeyOffset);
          }
          if (view.byteLength > remaining) {
            view = view.subarray(0, remaining);
          }
          if (view.byteLength > 0) {
            remaining -= view.byteLength;
            controller.enqueue(view);
            return;
          }
        } catch (err) {
          controller.error(err);
          return;
        }
      }
      controller.close();
    }
  });

  const headers = {
    "Content-Type": meta.mimeType || "video/mp4",
    "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(finalName)}`,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store"
  };
  if (contentLength > 0) headers["Content-Length"] = String(contentLength);
  if (status === 206) headers["Content-Range"] = `bytes ${startByte}-${endByte}/${totalBytes}`;
  return new Response(stream, { status, headers });
}

function unwrapRedirectedResponse(res) {
  if (!res || !res.redirected) return res;
  try {
    return new Response(res.body, {
      status: res.status || 200,
      statusText: res.statusText || "OK",
      headers: new Headers(res.headers)
    });
  } catch {
    return res;
  }
}

async function fetchWithTimeout(request, ms = 5000) {
  if (request && typeof request === "object" && request.mode === "navigate") {
    let timer = null;
    try {
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Navigation fetch timeout")), ms);
      });
      return await Promise.race([fetch(request), timeoutPromise]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(request, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function handleAppShellNavigation(event, request, reqUrl) {
  const cache = await caches.open(APP_SHELL_CACHE);
  const pathKey = reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname;
  const storeHtml = netRes => {
    if (!netRes || !netRes.ok || netRes.redirected) return;
    const ct = String(netRes.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("text/html")) return;
    cache.put(pathKey, netRes.clone()).catch(() => {});
    if (reqUrl.pathname === "/") {
      cache.put("/", netRes.clone()).catch(() => {});
    }
  };
  const refreshInBg = () =>
    fetchWithTimeout(request, 6000)
      .then(netRes => {
        storeHtml(netRes);
        return netRes;
      })
      .catch(() => null);

  if (request.cache !== "reload") {
    const cached =
      (await cache.match(request, { ignoreSearch: true })) ||
      (await cache.match(pathKey, { ignoreSearch: true }));
    if (cached) {
      if (event && typeof event.waitUntil === "function") {
        event.waitUntil(refreshInBg());
      } else {
        refreshInBg();
      }
      return unwrapRedirectedResponse(cached);
    }
  }

  try {
    const netRes = await fetchWithTimeout(request, 3500);
    if (netRes) {
      if (netRes.type === "opaqueredirect" || (netRes.status >= 300 && netRes.status < 400)) {
        return netRes;
      }
      if (netRes.ok) {
        storeHtml(netRes);
        return netRes;
      }
    }
  } catch {}
  const fallback =
    (await cache.match(request, { ignoreSearch: true })) ||
    (await cache.match(pathKey, { ignoreSearch: true })) ||
    (await cache.match("/index.html")) ||
    (await cache.match("/saved.html"));
  if (fallback) return unwrapRedirectedResponse(fallback);
  return new Response("Offline — open Downloads to watch saved videos.", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8" }
  });
}

async function handleLiveSyncedAsset(event, request, reqUrl) {
  const cache = await caches.open(APP_SHELL_CACHE);
  const isVersioned = reqUrl.searchParams.has("v");
  const storeAsset = netRes => {
    if (!netRes || !netRes.ok || netRes.redirected) return false;
    const ct = String(netRes.headers.get("content-type") || "").toLowerCase();
    let sameOrigin = false;
    try {
      sameOrigin = !netRes.url || new URL(netRes.url).origin === self.location.origin;
    } catch {}
    if (sameOrigin && !ct.includes("text/html")) {
      cache.put(request, netRes.clone()).catch(() => {});
      cache.put(reqUrl.pathname, netRes.clone()).catch(() => {});
      return true;
    }
    return false;
  };
  const fetchAndStore = () =>
    fetchWithTimeout(request, 5000)
      .then(netRes => {
        storeAsset(netRes);
        return netRes;
      })
      .catch(() => null);

  if (isVersioned) {
    const exactHit = await cache.match(request);
    if (exactHit) return exactHit;
    const netRes = await fetchAndStore();
    if (netRes) return netRes;
    return (
      (await cache.match(reqUrl.pathname, { ignoreSearch: true })) ||
      (await cache.match(request, { ignoreSearch: true })) ||
      new Response("", { status: 504 })
    );
  }

  const cached =
    (await cache.match(request)) ||
    (await cache.match(reqUrl.pathname, { ignoreSearch: true }));
  if (cached) {
    if (event && typeof event.waitUntil === "function") {
      event.waitUntil(fetchAndStore());
    } else {
      fetchAndStore();
    }
    return cached;
  }

  const netRes = await fetchAndStore();
  if (netRes) return netRes;
  return (await cache.match(request, { ignoreSearch: true })) || new Response("", { status: 504 });
}

async function handleStaleWhileRevalidateAsset(request, reqUrl) {
  const cache = await caches.open(APP_SHELL_CACHE);
  const cached = (await cache.match(request)) || (await cache.match(reqUrl.pathname, { ignoreSearch: true }));
  const netPromise = fetch(request)
    .then(netRes => {
      if (netRes && netRes.ok && !netRes.redirected) {
        const ct = String(netRes.headers.get("content-type") || "").toLowerCase();
        if (!ct.includes("text/html")) {
          cache.put(request, netRes.clone()).catch(() => {});
        }
      }
      return netRes;
    })
    .catch(() => null);
  return cached || (await netPromise) || new Response("", { status: 504 });
}

async function handleSwrApi(event, request) {
  const cache = await caches.open(API_CACHE);
  const cached = await cache.match(request);
  const netPromise = fetchWithTimeout(request, 4500)
    .then(netRes => {
      if (netRes && netRes.ok) {
        cache.put(request, netRes.clone()).catch(() => {});
      }
      return netRes;
    })
    .catch(() => null);
  if (cached) {
    if (event && typeof event.waitUntil === "function") {
      event.waitUntil(netPromise);
    }
    return cached;
  }
  const netRes = await netPromise;
  if (netRes) return netRes;
  return new Response(JSON.stringify({ ok: false, offline: true, error: "Offline" }), {
    status: 503,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

async function handleNetworkFirstApi(event, request) {
  const cache = await caches.open(API_CACHE);
  const netPromise = fetchWithTimeout(request, 2200)
    .then(netRes => {
      if (netRes && netRes.ok) {
        cache.put(request, netRes.clone()).catch(() => {});
      }
      return netRes;
    })
    .catch(() => null);
  const netRes = await netPromise;
  if (netRes && netRes.ok) return netRes;
  const cached = await cache.match(request);
  if (cached) {
    if (event && typeof event.waitUntil === "function") {
      event.waitUntil(
        fetch(request)
          .then(r => {
            if (r && r.ok) cache.put(request, r.clone()).catch(() => {});
          })
          .catch(() => {})
      );
    }
    return cached;
  }
  return new Response(JSON.stringify({ ok: false, offline: true, error: "Offline" }), {
    status: 503,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

self.addEventListener("fetch", event => {
  try {
    const req = event.request;
    if (req.method !== "GET") return;
    const reqUrl = new URL(req.url);
    if (reqUrl.origin !== self.location.origin) return;

    if (reqUrl.pathname.startsWith("/sw-download-export/")) {
      event.respondWith(
        buildSwExportResponse(req, reqUrl).catch(err => new Response(err?.message || "Export failed", { status: 500 }))
      );
      return;
    }

    if (req.headers.has("range")) return;

    if (
      reqUrl.pathname.startsWith("/api/cinepulse-media") ||
      reqUrl.pathname.startsWith("/api/mlbd-stream") ||
      reqUrl.pathname.startsWith("/api/mlbd-hls") ||
      reqUrl.pathname.startsWith("/api/sports-hls") ||
      reqUrl.pathname.startsWith("/api/v1/events") ||
      reqUrl.pathname.startsWith("/api/ios-hls") ||
      reqUrl.pathname.startsWith("/api/movie-api/download-file")
    ) {
      return;
    }

    if (reqUrl.pathname === "/api/movie-api/categories") {
      event.respondWith(handleSwrApi(event, req));
      return;
    }

    if (
      reqUrl.pathname === "/api/movie-api/home" ||
      reqUrl.pathname === "/api/movie-api/sports"
    ) {
      event.respondWith(handleNetworkFirstApi(event, req));
      return;
    }

    if (reqUrl.pathname.startsWith("/api/")) return;

    if (req.mode === "navigate" || req.destination === "document" || /\.html?$/i.test(reqUrl.pathname) || reqUrl.pathname === "/") {
      event.respondWith(handleAppShellNavigation(event, req, reqUrl));
      return;
    }

    if (/\.(?:css|js|webmanifest)$/i.test(reqUrl.pathname)) {
      event.respondWith(handleLiveSyncedAsset(event, req, reqUrl));
      return;
    }

    if (reqUrl.pathname.startsWith("/images/") || reqUrl.pathname === "/favicon.svg") {
      event.respondWith(handleStaleWhileRevalidateAsset(req, reqUrl));
    }
  } catch {}
});

self.addEventListener("message", event => {
  const msg = event.data || {};
  const port = event.ports?.[0] || null;
  const reply = data => {
    try { port?.postMessage(data); } catch {}
  };

  if (msg.type === "SKIP_WAITING") {
    self.skipWaiting();
    reply({ ok: true });
    return;
  }

  if (msg.type === "SW_DL_START") {
    event.waitUntil(
      (async () => {
        try {
          await enqueueSwDownload(msg.job);
          reply({ ok: true });
        } catch (err) {
          reply({ ok: false, error: err?.message || "Failed to enqueue" });
          return;
        }
        await getQueueDrainPromise();
      })()
    );
  } else if (msg.type === "SW_DL_PAUSE") {
    event.waitUntil(pauseSwDownload(msg.id).then(() => reply({ ok: true })));
  } else if (msg.type === "SW_DL_RESUME") {
    event.waitUntil(
      (async () => {
        const existing = await getVideoRecord(msg.id);
        if (!existing || !existing.sourceUrl) {
          reply({ ok: false, error: "Download record cannot be resumed" });
          return;
        }
        await enqueueSwDownload({ ...existing, url: existing.sourceUrl });
        reply({ ok: true });
        await getQueueDrainPromise();
      })()
    );
  } else if (msg.type === "SW_DL_PAUSE_ALL") {
    event.waitUntil(pauseAllSwDownloads().then(() => reply({ ok: true })));
  } else if (msg.type === "SW_DL_RESUME_ALL") {
    event.waitUntil(
      (async () => {
        await resumeAllSwDownloads();
        reply({ ok: true });
        await getQueueDrainPromise();
      })()
    );
  } else if (msg.type === "SW_DL_CLEAR_EXPORT_FLAG") {
    event.waitUntil(
      (async () => {
        const existing = await getVideoRecord(msg.id);
        if (existing && existing.pendingDeviceExport) {
          existing.pendingDeviceExport = false;
          existing.updatedAt = Date.now();
          await putVideoRecord(existing).catch(() => {});
        }
        reply({ ok: true });
      })()
    );
  } else if (msg.type === "SW_DL_DELETE") {
    event.waitUntil(deleteDownloadRecord(msg.id).then(() => reply({ ok: true })));
  } else if (msg.type === "SW_DL_CLIENT_YIELD") {
    const until = Number(msg.until) || Date.now() + 1800;
    if (until > clientBusyUntil) clientBusyUntil = until;
    reply({ ok: true });
  } else if (msg.type === "SW_DL_GET_SNAPSHOT") {
    event.waitUntil(
      (async () => {
        await ensureBootReconciled();
        const snapshot = {
          ok: true,
          activeIds: [...activeJobs.keys()],
          queuedIds: [...queuedJobs.keys()],
          progress: Object.fromEntries(liveProgress.entries())
        };
        reply(snapshot);
        event.source?.postMessage?.({ type: "CV_DL_SNAPSHOT", snapshot });
      })()
    );
  }
});

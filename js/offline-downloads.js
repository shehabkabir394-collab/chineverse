(() => {
  "use strict";

  const DB_NAME = "moviestreambd_offline_v1";
  const DB_VERSION = 1;
  const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB IndexedDB block granularity
  const RANGE_FETCH_SIZE = 10 * 1024 * 1024; // 10 MiB HTTP Range spans: 2.5x fewer requests, prevents CDN 429 bursts
  const READ_IDLE_TIMEOUT_MS = 28000;
  const MAX_RETRIES = 20;
  const MAX_SOURCE_REFRESHES = 14;

  const activeJobs = new Map(); // id -> { abortController, promise }
  const swActiveIds = new Set();
  const swQueuedIds = new Set();
  const swWaiters = new Map(); // id -> Set<{ resolve, reject, onProgress }>
  const CHANNEL_NAME = "cv-downloads-v1";
  let bc = null;
  let dbPromise = null;

  try {
    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel(CHANNEL_NAME);
    }
  } catch {}

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is unavailable in this browser"));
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
      req.onerror = () => reject(req.error || new Error("Failed to open offline storage"));
    });
    return dbPromise;
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB operation failed"));
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
      tx.onerror = () => reject(tx.error || new Error("Transaction failed"));
    });
  }

  function emitChange(detail = {}) {
    try {
      window.dispatchEvent(new CustomEvent("cv:offline-change", { detail }));
    } catch {}
  }

  function handleSwEventDetail(detail) {
    if (!detail || typeof detail !== "object") return;
    const id = detail.id;
    if (id) {
      if (detail.deleted || detail.clearedAll) {
        swActiveIds.delete(id);
        swQueuedIds.delete(id);
      } else if (detail.status === "queued") {
        swQueuedIds.add(id);
        swActiveIds.delete(id);
      } else if (detail.status === "downloading") {
        swActiveIds.add(id);
        swQueuedIds.delete(id);
      } else if (detail.status === "complete" || detail.status === "paused" || detail.status === "error") {
        swActiveIds.delete(id);
        swQueuedIds.delete(id);
      }
      const waiters = swWaiters.get(id);
      if (waiters && waiters.size) {
        for (const w of [...waiters]) {
          try { w.onProgress?.(detail); } catch {}
          if (detail.status === "complete" || detail.status === "paused") {
            waiters.delete(w);
            getDownload(id).then(rec => w.resolve(rec || detail)).catch(() => w.resolve(detail));
          } else if (detail.status === "error") {
            waiters.delete(w);
            w.reject(new Error(detail.error || "Download interrupted"));
          } else if (detail.deleted) {
            waiters.delete(w);
            w.reject(new DOMException("Download aborted", "AbortError"));
          }
        }
        if (!waiters.size) swWaiters.delete(id);
      }
    } else if (detail.clearedAll) {
      swActiveIds.clear();
      swQueuedIds.clear();
    }
    emitChange(detail);
  }

  function applySwSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return;
    swActiveIds.clear();
    swQueuedIds.clear();
    for (const id of Array.isArray(snapshot.activeIds) ? snapshot.activeIds : []) swActiveIds.add(id);
    for (const id of Array.isArray(snapshot.queuedIds) ? snapshot.queuedIds : []) swQueuedIds.add(id);
  }

  function sendSwCommand(msg, timeoutMs = 1400) {
    return new Promise(resolve => {
      const ctrl = typeof navigator !== "undefined" ? navigator.serviceWorker?.controller : null;
      if (!ctrl || typeof MessageChannel === "undefined") {
        resolve({ ok: false, noSw: true });
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, timeout: true });
      }, timeoutMs);
      try {
        const mc = new MessageChannel();
        mc.port1.onmessage = ev => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ev?.data || { ok: true });
        };
        ctrl.postMessage(msg, [mc.port2]);
      } catch {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false });
        }
      }
    });
  }

  const ready = (async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
        const snap = await sendSwCommand({ type: "SW_DL_GET_SNAPSHOT" }, 1200);
        if (snap?.ok) applySwSnapshot(snap);
      }
    } catch {}
  })();

  if (bc) {
    bc.addEventListener("message", ev => {
      const data = ev?.data;
      if (data?.type === "CV_DL_EVENT") handleSwEventDetail(data.detail);
      else if (data?.type === "CV_DL_SNAPSHOT") applySwSnapshot(data.snapshot);
      else if (data?.type === "CV_DL_COMPLETE_NOTICE") emitChange({ ...data.detail, notice: true });
    });
  }
  if (typeof navigator !== "undefined" && navigator.serviceWorker?.addEventListener) {
    navigator.serviceWorker.addEventListener("message", ev => {
      const data = ev?.data;
      if (data?.type === "CV_DL_EVENT") handleSwEventDetail(data.detail);
      else if (data?.type === "CV_DL_SNAPSHOT") applySwSnapshot(data.snapshot);
      else if (data?.type === "CV_DL_COMPLETE_NOTICE") emitChange({ ...data.detail, notice: true });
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

  function buildId(path, se = 0, ep = 1) {
    const cleanPath = String(path || "video").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 90);
    return `off_${cleanPath}_s${Number(se) || 0}_e${Number(ep) || 0}`;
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

  async function waitOnlineIfNeeded(signal) {
    if (typeof navigator === "undefined" || navigator.onLine !== false) return;
    await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Download aborted", "AbortError"));
        return;
      }
      const onOnline = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException("Download aborted", "AbortError"));
      };
      const timer = setInterval(() => {
        if (navigator.onLine !== false) {
          cleanup();
          resolve();
        }
      }, 2000);
      const cleanup = () => {
        clearInterval(timer);
        window.removeEventListener("online", onOnline);
        signal?.removeEventListener("abort", onAbort);
      };
      window.addEventListener("online", onOnline, { once: true });
      signal?.addEventListener("abort", onAbort, { once: true });
    });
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

  function fetchInitForUrl(targetUrl, extra = {}) {
    const isSameOrigin = String(targetUrl || "").startsWith("/");
    return {
      ...extra,
      credentials: isSameOrigin ? "same-origin" : "omit",
      referrerPolicy: "no-referrer"
    };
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

  function isNonVideoContentType(ctRaw) {
    const ct = String(ctRaw || "").toLowerCase();
    return ct.includes("json") || ct.includes("text/html") || ct.includes("text/plain") || ct.includes("xml");
  }

  async function probeTotalLength(url, signal) {
    try {
      const headRes = await fetch(
        url,
        fetchInitForUrl(url, {
          method: "HEAD",
          cache: "no-store",
          signal
        })
      );
      const hCt = headRes.headers.get("content-type") || "";
      const hCl = Number(headRes.headers.get("content-length") || 0);
      if (headRes.ok && !isNonVideoContentType(hCt) && hCl >= 32768) return hCl;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
    }
    try {
      const rangeRes = await fetch(
        url,
        fetchInitForUrl(url, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          cache: "no-store",
          signal
        })
      );
      const ct = rangeRes.headers.get("content-type") || "";
      const cr = parseTotalFromContentRange(rangeRes.headers.get("content-range"));
      try {
        await rangeRes.body?.cancel();
      } catch {}
      if (isNonVideoContentType(ct) || (!rangeRes.ok && rangeRes.status !== 206)) return 0;
      if (cr?.total > 0) return cr.total >= 32768 ? cr.total : 0;
      const cl = Number(rangeRes.headers.get("content-length") || 0);
      if (rangeRes.status === 200 && cl >= 32768) return cl;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
    }
    return 0;
  }

  async function verifyStreamEofAtOffset(url, offset, signal) {
    try {
      const probeRes = await fetch(
        url,
        fetchInitForUrl(url, {
          method: "GET",
          headers: { Range: `bytes=${offset}-${offset}` },
          cache: "no-store",
          signal
        })
      );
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

  async function refreshExpiredSourceInPage(meta, knownExpectedBytes = 0, signal = undefined) {
    if (!meta?.path) return null;
    try {
      const qs = new URLSearchParams({
        path: String(meta.path),
        title: String(meta.title || ""),
        se: String(meta.se || 0),
        ep: String(meta.ep || 1)
      });
      const r = await fetch(`/api/movie-api/stream?${qs.toString()}`, { cache: "no-store", signal });
      if (!r.ok) return null;
      const data = await r.json().catch(() => null);
      const list = Array.isArray(data?.sources) ? data.sources : [];
      const mp4s = list.filter(s => s?.url && !/\.m3u8(?:$|[?#])/i.test(s.url) && !/\/api\/mlbd-hls\.m3u8/i.test(s.url));
      if (!mp4s.length) return null;
      const expectedBytes = Number(knownExpectedBytes || meta.totalBytes || 0);
      const decorate = raw => {
        const u = new URL(raw, location.origin);
        if (
          u.origin === location.origin &&
          (u.pathname === "/api/cinepulse-media" || u.pathname === "/api/mlbd-stream.mp4" || u.pathname === "/api/movie-api/download-file")
        ) {
          u.searchParams.set("download", "1");
          return u.pathname + u.search;
        }
        return u.href;
      };

      let match =
        (expectedBytes > 0 && mp4s.find(s => Number(s.size) > 0 && Math.abs(Number(s.size) - expectedBytes) <= 4096)) ||
        null;

      if (!match && expectedBytes > 0) {
        const ordered = [
          ...mp4s.filter(s => meta.quality && s.quality === meta.quality),
          ...mp4s.filter(s => !meta.quality || s.quality !== meta.quality)
        ].slice(0, 4);
        for (const cand of ordered) {
          const candUrl = decorate(cand.url);
          const sz = await probeTotalLength(candUrl, signal).catch(() => 0);
          if (sz > 0 && Math.abs(sz - expectedBytes) <= 4096) {
            match = cand;
            break;
          }
        }
      }

      if (!match) {
        match = (meta.quality && mp4s.find(s => s.quality === meta.quality)) || mp4s[0];
      }
      const nextUrl = decorate(match.url);
      const nextFb = match.proxyUrl && match.proxyUrl !== match.url ? decorate(match.proxyUrl) : "";
      return { url: nextUrl, fallbackUrl: nextFb };
    } catch {
      return null;
    }
  }

  /**
   * Streams URL from `startOffset` in bounded Range steps with exact-byte continuation and token refresh.
   * Calls `onBytes(Uint8Array, totalBytes)` sequentially as bytes arrive, so nothing is wasted on drops.
   */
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
        if (fbTotal > 0) {
          totalBytes = fbTotal;
        }
      }
    }

    const startedAt = Date.now();
    const initialOffset = offset;
    let consecutiveErrors = 0;

    while (totalBytes === 0 || offset < totalBytes) {
      if (signal?.aborted) throw new DOMException("Download aborted", "AbortError");
      await waitOnlineIfNeeded(signal);

      const reqEnd = totalBytes > 0 ? Math.min(totalBytes - 1, offset + RANGE_FETCH_SIZE - 1) : offset + RANGE_FETCH_SIZE - 1;
      const connectCtrl = new AbortController();
      const connectTimer = setTimeout(() => {
        connectCtrl.abort(new DOMException("Connection timed out", "TimeoutError"));
      }, 30000);
      const reqSignal =
        signal && typeof AbortSignal.any === "function"
          ? AbortSignal.any([signal, connectCtrl.signal])
          : connectCtrl.signal;

      let res = null;
      let reader = null;
      let progressInAttempt = 0;

      try {
        res = await fetch(
          activeUrl,
          fetchInitForUrl(activeUrl, {
            headers: { Range: `bytes=${offset}-${reqEnd}` },
            cache: "no-store",
            signal: reqSignal
          })
        );
        clearTimeout(connectTimer);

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

        // If upstream sent full file (200) or earlier offset (206), skip bytes up to `offset`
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

        if (totalBytes > 0 && offset >= totalBytes) {
          break;
        }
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
        try { await reader?.cancel(); } catch {}
        if (signal?.aborted || err?.name === "AbortError") {
          throw new DOMException("Download aborted", "AbortError");
        }
        consecutiveErrors++;
        const st = Number(err?.httpStatus || 0);
        const immediateSwitch =
          err instanceof TypeError || err?.name === "TimeoutError" || st === 400 || st === 401 || st === 403 || st === 404 || st === 409 || st === 410 || st === 416;
        const tol = totalBytes > 10 * 1024 * 1024 ? Math.max(4096, Math.round(totalBytes * 0.0005)) : 4096;
        if (
          activeFallback &&
          !switchedToFallback &&
          activeFallback !== activeUrl &&
          (immediateSwitch || consecutiveErrors >= 2)
        ) {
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
        if (consecutiveErrors > MAX_RETRIES) {
          throw err;
        }
        const waitMs = Math.min(12000, Math.max(Number(err?.retryAfterMs) || 0, 750 * consecutiveErrors));
        await new Promise(r => setTimeout(r, waitMs));
      } finally {
        clearTimeout(connectTimer);
        try { reader?.releaseLock(); } catch {}
      }
    }

    if (totalBytes < 32768 || offset !== totalBytes) {
      throw new Error(`Incomplete download (${formatBytes(offset)} / ${formatBytes(totalBytes) || "?"})`);
    }

    return { downloadedBytes: offset, totalBytes };
  }

  async function tryOpenDirectDiskWriter(filename) {
    if (window.self !== window.top || typeof window.showSaveFilePicker !== "function") {
      return null;
    }
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: "MP4 Video", accept: { "video/mp4": [".mp4"] } }]
      });
      return await handle.createWritable();
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      return null;
    }
  }

  async function cleanupStaleOpfsFiles(maxAgeMs = 5 * 60 * 1000) {
    try {
      if (!navigator.storage?.getDirectory) return;
      const root = await navigator.storage.getDirectory();
      const now = Date.now();
      for await (const [name, handle] of root.entries()) {
        if (name.startsWith("cv-dl-") && handle.kind === "file") {
          const tsMatch = name.match(/^cv-dl-(\d+)-/);
          if (tsMatch && now - Number(tsMatch[1]) > maxAgeMs) {
            await root.removeEntry(name).catch(() => {});
          }
        }
      }
    } catch {}
  }

  function triggerBlobSave(blob, filename, revokeAfterMs = 180000) {
    const a = document.createElement("a");
    const u = URL.createObjectURL(blob);
    a.href = u;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      try { a.remove(); } catch {}
    }, 100);
    setTimeout(() => {
      try { URL.revokeObjectURL(u); } catch {}
    }, Math.max(45000, Number(revokeAfterMs) || 180000));
  }

  function triggerDirectStreamSave(url, filename) {
    const a = document.createElement("a");
    a.href = url;
    if (filename) a.download = filename;
    a.referrerPolicy = "no-referrer";
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function hasFreeBrowserStorage(minBytes = 64 * 1024 * 1024) {
    try {
      if (!navigator.storage?.estimate) return true;
      const est = await navigator.storage.estimate();
      const quota = Number(est.quota || 0);
      const usage = Number(est.usage || 0);
      if (quota > 0 && quota - usage < minBytes) return false;
    } catch {}
    return true;
  }

  async function downloadToDevice({ url, fallbackUrl = "", filename, onProgress, signal, path = "", title = "", se = 0, ep = 1, quality = "", expectedSize = 0, onRefreshSource = null }) {
    let directWriter = await tryOpenDirectDiskWriter(filename);
    let opfsRoot = null;
    let opfsName = "";
    let opfsWriter = null;
    let memChunks = null;

    if (!directWriter) {
      await cleanupStaleOpfsFiles(5 * 60 * 1000);
      const enoughForOpfs = await hasFreeBrowserStorage(96 * 1024 * 1024);
      if (enoughForOpfs) {
        try {
          if (navigator.storage?.getDirectory) {
            opfsRoot = await navigator.storage.getDirectory();
            opfsName = `cv-dl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`;
            const fh = await opfsRoot.getFileHandle(opfsName, { create: true });
            if (typeof fh.createWritable === "function") {
              opfsWriter = await fh.createWritable();
            } else {
              await opfsRoot.removeEntry(opfsName).catch(() => {});
              opfsRoot = null;
              opfsName = "";
            }
          }
        } catch {
          opfsRoot = null;
          opfsWriter = null;
          opfsName = "";
        }
      }
    }

    if (!directWriter && !opfsWriter) {
      const probedSize = await probeTotalLength(url, signal).catch(() => 0);
      if (!probedSize || probedSize > 250 * 1024 * 1024) {
        const isSameOrig = u => {
          try { return new URL(String(u || ""), location.origin).origin === location.origin; } catch { return false; }
        };
        const directSaveTarget = !isSameOrig(url) && fallbackUrl && isSameOrig(fallbackUrl) ? fallbackUrl : url;
        triggerDirectStreamSave(directSaveTarget, filename);
        return { size: probedSize, streamedToDisk: false, delegatedToBrowser: true };
      }
      memChunks = [];
    }

    const activeWriter = directWriter || opfsWriter;
    const cleanupOpfsNow = () => {
      if (opfsRoot && opfsName) {
        opfsRoot.removeEntry(opfsName).catch(() => {});
      }
    };
    window.addEventListener("pagehide", cleanupOpfsNow, { once: true });

    const refreshFn =
      typeof onRefreshSource === "function"
        ? onRefreshSource
        : path
          ? expected => refreshExpiredSourceInPage({ path, title, se, ep, quality, totalBytes: expectedSize }, expected, signal)
          : null;

    try {
      const result = await resumableRangeDownload({
        url,
        fallbackUrl,
        knownTotal: Number(expectedSize || 0) || 0,
        signal,
        onProgress,
        onRefreshSource: refreshFn,
        onBytes: async chunk => {
          if (activeWriter) {
            await activeWriter.write(chunk);
          } else if (memChunks) {
            memChunks.push(chunk.slice().buffer);
          }
        }
      });

      if (directWriter) {
        await directWriter.close();
        return { size: result.downloadedBytes, streamedToDisk: true };
      }

      if (opfsWriter && opfsRoot) {
        await opfsWriter.close();
        const fh = await opfsRoot.getFileHandle(opfsName);
        const file = await fh.getFile();
        triggerBlobSave(file, filename);
        setTimeout(() => {
          opfsRoot.removeEntry(opfsName).catch(() => {});
        }, 600000);
        return { size: file.size || result.downloadedBytes, streamedToDisk: false };
      }

      const blob = new Blob(memChunks, { type: "video/mp4" });
      memChunks.length = 0;
      triggerBlobSave(blob, filename);
      return { size: blob.size, streamedToDisk: false };
    } catch (err) {
      window.removeEventListener("pagehide", cleanupOpfsNow);
      if (directWriter) await directWriter.abort().catch(() => {});
      if (opfsWriter) await opfsWriter.abort().catch(() => {});
      cleanupOpfsNow();
      throw err;
    }
  }

  async function fetchPosterDataUrl(posterUrl, posterFallbackUrl = "") {
    const candidates = [posterUrl, posterFallbackUrl].filter((u, i, a) => u && a.indexOf(u) === i);
    for (const candidate of candidates) {
      try {
        const res = await fetch(
          candidate,
          fetchInitForUrl(candidate, { cache: "force-cache", signal: AbortSignal.timeout(8000) })
        );
        if (!res.ok) continue;
        const blob = await res.blob();
        if (!blob || blob.size > 512 * 1024) continue;
        const dataUrl = await new Promise(resolve => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => resolve("");
          reader.readAsDataURL(blob);
        });
        if (dataUrl) return dataUrl;
      } catch {}
    }
    return "";
  }

  async function fetchOfflineSubtitles(subtitles = []) {
    const out = [];
    const list = (Array.isArray(subtitles) ? subtitles : []).slice(0, 6);
    await Promise.allSettled(
      list.map(async s => {
        if (!s?.url) return;
        try {
          const r = await fetch(s.url, { cache: "force-cache", signal: AbortSignal.timeout(8000) });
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

  async function getDownload(id) {
    if (!id) return null;
    try {
      const db = await openDb();
      const tx = db.transaction("videos", "readonly");
      const rec = await reqToPromise(tx.objectStore("videos").get(id));
      return rec || null;
    } catch {
      return null;
    }
  }

  async function listDownloads() {
    try {
      const db = await openDb();
      const tx = db.transaction("videos", "readonly");
      const all = await reqToPromise(tx.objectStore("videos").getAll());
      return (Array.isArray(all) ? all : []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch {
      return [];
    }
  }

  async function findDownloadForEpisode(path, se = 0, ep = 1) {
    const id = buildId(path, se, ep);
    return await getDownload(id);
  }

  async function deleteDownload(id) {
    const active = activeJobs.get(id);
    if (active) {
      active.abortController.abort();
      activeJobs.delete(id);
    }
    swActiveIds.delete(id);
    swQueuedIds.delete(id);
    const waiters = swWaiters.get(id);
    if (waiters) {
      for (const w of waiters) {
        try { w.reject(new DOMException("Download aborted", "AbortError")); } catch {}
      }
      swWaiters.delete(id);
    }
    await sendSwCommand({ type: "SW_DL_DELETE", id }, 1200).catch(() => {});
    const db = await openDb();
    const tx = db.transaction(["videos", "chunks"], "readwrite");
    tx.objectStore("videos").delete(id);
    const idx = tx.objectStore("chunks").index("videoId");
    const keys = await reqToPromise(idx.getAllKeys(id));
    for (const k of Array.isArray(keys) ? keys : []) {
      tx.objectStore("chunks").delete(k);
    }
    await txDone(tx);
    emitChange({ id, deleted: true });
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

  function ensureOfflineShellCached(force = false) {
    try {
      if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
        sendSwCommand({ type: "SW_CACHE_OFFLINE_SHELL", force: Boolean(force) }, 2500).catch(() => {});
      }
    } catch {}
  }

  function startDownload(opts, onProgress) {
    const id = opts.id || buildId(opts.path, opts.se, opts.ep);
    if (activeJobs.has(id)) {
      return activeJobs.get(id).promise;
    }
    ensureOfflineShellCached(false);

    if (
      !opts.forceInPage &&
      typeof navigator !== "undefined" &&
      navigator.serviceWorker?.controller &&
      (swActiveIds.has(id) || swQueuedIds.has(id) || !opts.inPageOnly)
    ) {
      const swPromise = (async () => {
        const res = await sendSwCommand({
          type: "SW_DL_START",
          job: {
            id,
            path: opts.path || "",
            title: opts.title || "MovieStream BD Video",
            episodeLabel: opts.episodeLabel || "",
            se: opts.se ?? 0,
            ep: opts.ep ?? 1,
            quality: opts.quality || "HD",
            totalBytes: Number(opts.totalBytes || 0) || 0,
            url: opts.url || "",
            fallbackUrl: opts.fallbackUrl || "",
            posterUrl: opts.posterUrl || "",
            posterFallbackUrl: opts.posterFallbackUrl || "",
            subtitles: Array.isArray(opts.subtitles) ? opts.subtitles : []
          }
        }, 1500);
        if (!res?.ok) {
          return await startDownload({ ...opts, id, forceInPage: true }, onProgress);
        }
        swQueuedIds.add(id);
        emitChange({ id, status: "queued" });
        return await new Promise((resolve, reject) => {
          let set = swWaiters.get(id);
          if (!set) {
            set = new Set();
            swWaiters.set(id, set);
          }
          set.add({ resolve, reject, onProgress });
        });
      })();
      return swPromise;
    }

    const abortController = new AbortController();
    const promise = (async () => {
      const db = await openDb();
      const existing = await getDownload(id);
      const { count: existingCount, bytes: existingBytes } = await loadExistingChunksTail(db, id, existing);

      if (existing && existing.status === "complete" && existing.totalBytes > 0 && existingBytes >= existing.totalBytes) {
        emitChange({ id, status: "complete", downloadedBytes: existingBytes, totalBytes: existing.totalBytes });
        return existing;
      }

      const enoughSpace = await hasFreeBrowserStorage(48 * 1024 * 1024);
      if (!enoughSpace) {
        throw new Error("Browser storage nearly full — delete old offline videos or use regular Download.");
      }

      const now = Date.now();
      let record = {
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
        posterDataUrl: existing?.posterDataUrl || "",
        posterFallbackUrl: String(opts.posterFallbackUrl || existing?.posterFallbackUrl || ""),
        subtitles: Array.isArray(existing?.subtitles) ? existing.subtitles : [],
        status: "downloading",
        error: "",
        createdAt: existing?.createdAt || now,
        updatedAt: now
      };
      await putVideoRecord(record);
      emitChange({ id, status: "downloading", downloadedBytes: existingBytes, totalBytes: record.totalBytes });

      // Cache poster & VTT subtitles in parallel (merge safely into latest DB record)
      Promise.all([
        !record.posterDataUrl && (opts.posterUrl || record.posterFallbackUrl)
          ? fetchPosterDataUrl(opts.posterUrl || record.posterFallbackUrl, record.posterFallbackUrl)
          : Promise.resolve(""),
        (!record.subtitles || !record.subtitles.length) && Array.isArray(opts.subtitles)
          ? fetchOfflineSubtitles(opts.subtitles)
          : Promise.resolve([])
      ]).then(async ([pData, subData]) => {
        if (!pData && !subData.length) return;
        if (pData) record.posterDataUrl = pData;
        if (subData.length) record.subtitles = subData;
        const latest = (await getDownload(id)) || record;
        if (pData) latest.posterDataUrl = pData;
        if (subData.length) latest.subtitles = subData;
        latest.updatedAt = Date.now();
        await putVideoRecord(latest).catch(() => {});
      });

      let nextChunkIndex = existingCount;
      let committedBytes = existingBytes;
      let pendingParts = [];
      let pendingBytes = 0;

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

      let lastUiTick = 0;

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
          onRefreshSource: expectedTotal => refreshExpiredSourceInPage(record, expectedTotal, abortController.signal),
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
            if (nowMs - lastUiTick > 220) {
              lastUiTick = nowMs;
              onProgress?.({ id, downloadedBytes: done, totalBytes: total, speedBps, status: "downloading" });
              emitChange({ id, status: "downloading", downloadedBytes: done, totalBytes: total, speedBps });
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
        record.error = "";
        record.updatedAt = Date.now();
        await putVideoRecord(record);
        ensureOfflineShellCached(false);
        onProgress?.({ id, downloadedBytes: record.downloadedBytes, totalBytes: record.totalBytes, speedBps: 0, status: "complete" });
        emitChange({ id, status: "complete", downloadedBytes: record.downloadedBytes, totalBytes: record.totalBytes });
        return record;
      } catch (err) {
        // Flush any full bytes received before pause/error so resume loses 0 bytes
        try {
          await flushPending();
        } catch {}
        record.downloadedBytes = committedBytes;
        record.committedBytes = committedBytes;
        if (err?.name === "AbortError") {
          record.status = "paused";
          record.error = "";
          record.updatedAt = Date.now();
          await putVideoRecord(record).catch(() => {});
          onProgress?.({ id, downloadedBytes: committedBytes, totalBytes: record.totalBytes, speedBps: 0, status: "paused" });
          emitChange({ id, status: "paused", downloadedBytes: committedBytes, totalBytes: record.totalBytes });
          return record;
        }
        record.status = "error";
        record.error = err?.message || "Download interrupted";
        record.updatedAt = Date.now();
        await putVideoRecord(record).catch(() => {});
        onProgress?.({ id, downloadedBytes: committedBytes, totalBytes: record.totalBytes, speedBps: 0, status: "error", error: record.error });
        emitChange({ id, status: "error", downloadedBytes: committedBytes, totalBytes: record.totalBytes, error: record.error });
        throw err;
      } finally {
        activeJobs.delete(id);
      }
    })();

    activeJobs.set(id, { abortController, promise });
    return promise;
  }

  function pauseDownload(id) {
    const active = activeJobs.get(id);
    if (active) {
      active.abortController.abort();
    }
    swActiveIds.delete(id);
    swQueuedIds.delete(id);
    sendSwCommand({ type: "SW_DL_PAUSE", id }, 1200).catch(() => {});
  }

  async function resumeDownload(id, onProgress) {
    const existing = await getDownload(id);
    if (!existing || !existing.sourceUrl) throw new Error("Download record cannot be resumed");
    return await startDownload({ ...existing, url: existing.sourceUrl }, onProgress);
  }

  async function pauseAll() {
    for (const active of activeJobs.values()) {
      try { active.abortController.abort(); } catch {}
    }
    swActiveIds.clear();
    swQueuedIds.clear();
    await sendSwCommand({ type: "SW_DL_PAUSE_ALL" }, 1400).catch(() => {});
    emitChange({ pausedAll: true });
  }

  async function resumeAll() {
    if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
      const res = await sendSwCommand({ type: "SW_DL_RESUME_ALL" }, 1400);
      if (res?.ok) {
        emitChange({ resumedAll: true });
        return;
      }
    }
    const items = await listDownloads();
    for (const rec of items) {
      if ((rec.status === "paused" || rec.status === "error") && rec.sourceUrl) {
        resumeDownload(rec.id).catch(() => {});
      }
    }
  }

  async function clearCompleted() {
    const items = await listDownloads();
    for (const rec of items) {
      if (rec?.status === "complete") {
        await deleteDownload(rec.id).catch(() => {});
      }
    }
  }

  function getNotificationPermission() {
    try {
      return typeof Notification !== "undefined" ? Notification.permission : "unsupported";
    } catch {
      return "unsupported";
    }
  }

  async function requestNotificationPermission() {
    try {
      if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") {
        return "unsupported";
      }
      return await Notification.requestPermission();
    } catch {
      return "denied";
    }
  }

  async function getSortedChunkKeys(db, id) {
    const tx = db.transaction("chunks", "readonly");
    const idx = tx.objectStore("chunks").index("videoId");
    const rawKeys = await reqToPromise(idx.getAllKeys(id));
    return (Array.isArray(rawKeys) ? rawKeys : []).sort((a, b) => {
      const na = Number(String(a).split("::").pop()) || 0;
      const nb = Number(String(b).split("::").pop()) || 0;
      return na - nb;
    });
  }

  async function streamChunksToWriter(id, writer) {
    const db = await openDb();
    const keys = await getSortedChunkKeys(db, id);
    if (!keys.length) throw new Error("No video data saved yet");
    let written = 0;
    for (const key of keys) {
      const tx = db.transaction("chunks", "readonly");
      const rec = await reqToPromise(tx.objectStore("chunks").get(key));
      if (!rec?.data) continue;
      const bytes = new Uint8Array(rec.data);
      if (bytes.byteLength > 0) {
        await writer.write(bytes);
        written += bytes.byteLength;
      }
    }
    if (written <= 0) throw new Error("No video data saved yet");
    return written;
  }

  async function materializeOpfsFile(id, mimeType = "video/mp4") {
    if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return null;
    let root = null;
    let tempName = "";
    let writable = null;
    try {
      root = await navigator.storage.getDirectory();
      tempName = `cv-dl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`;
      const handle = await root.getFileHandle(tempName, { create: true });
      if (typeof handle?.createWritable !== "function") {
        await root.removeEntry(tempName).catch(() => {});
        return null;
      }
      writable = await handle.createWritable();
      await streamChunksToWriter(id, writable);
      await writable.close();
      writable = null;
      const rawFile = await handle.getFile();
      const typedFile = rawFile.type === mimeType ? rawFile : rawFile.slice(0, rawFile.size, mimeType);
      const cleanup = () => {
        if (root && tempName) {
          root.removeEntry(tempName).catch(() => {});
        }
      };
      return { file: typedFile, size: rawFile.size, cleanup };
    } catch {
      if (writable) {
        try { await writable.abort(); } catch {}
      }
      if (root && tempName) {
        await root.removeEntry(tempName).catch(() => {});
      }
      return null;
    }
  }

  async function probeSwMediaRoute(routeUrl, timeoutMs = 1600) {
    if (typeof navigator === "undefined" || !navigator.serviceWorker?.controller) return false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(routeUrl, { method: "HEAD", cache: "no-store", signal: ctrl.signal });
      const cl = Number(res.headers.get("content-length") || 0);
      const acceptRanges = String(res.headers.get("accept-ranges") || "").toLowerCase();
      return Boolean(res.ok && cl > 0 && acceptRanges.includes("bytes"));
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function getVideoBlob(id) {
    const db = await openDb();
    const meta = await getDownload(id);
    if (!meta) throw new Error("Offline video not found");
    const keys = await getSortedChunkKeys(db, id);
    if (!keys.length) throw new Error("No video data saved yet");
    const parts = [];
    for (const key of keys) {
      const tx = db.transaction("chunks", "readonly");
      const rec = await reqToPromise(tx.objectStore("chunks").get(key));
      if (rec?.data && rec.data.byteLength > 0) {
        parts.push(new Blob([rec.data], { type: meta.mimeType || "video/mp4" }));
      }
    }
    if (!parts.length) throw new Error("No video data saved yet");
    const blob = new Blob(parts, { type: meta.mimeType || "video/mp4" });
    return { meta, blob };
  }

  async function getPlayableMedia(id) {
    const db = await openDb();
    const meta = await getDownload(id);
    if (!meta) throw new Error("Offline video not found");
    const keys = await getSortedChunkKeys(db, id);
    if (!keys.length) throw new Error("No video data saved yet");

    const mime = meta.mimeType || "video/mp4";
    const createdBlobUrls = [];
    const opfsCleanups = [];
    const subUrls = [];
    const subtitles = (Array.isArray(meta.subtitles) ? meta.subtitles : []).map(s => {
      const subUrl = URL.createObjectURL(new Blob([String(s.vttText || "WEBVTT\n\n")], { type: "text/vtt" }));
      subUrls.push(subUrl);
      return {
        label: s.label || "Subtitle",
        language: s.language || "und",
        url: subUrl
      };
    });

    const createBlobFallback = async () => {
      const estimatedBytes = Number(meta.committedBytes || meta.downloadedBytes || meta.totalBytes || 0);
      if (estimatedBytes >= 96 * 1024 * 1024) {
        const opfs = await materializeOpfsFile(id, mime);
        if (opfs?.file) {
          const u = URL.createObjectURL(opfs.file);
          createdBlobUrls.push(u);
          opfsCleanups.push(opfs.cleanup);
          return u;
        }
      }
      const { blob } = await getVideoBlob(id);
      const u = URL.createObjectURL(blob);
      createdBlobUrls.push(u);
      return u;
    };

    const swStreamUrl = `/sw-offline-stream/${encodeURIComponent(id)}`;
    let videoUrl = "";
    let mode = "blob";

    // Prefer zero-RAM Service Worker Range stream when active & verified (prevents OOM on mobile)
    if (await probeSwMediaRoute(swStreamUrl)) {
      videoUrl = swStreamUrl;
      mode = "sw-stream";
    } else {
      videoUrl = await createBlobFallback();
      mode = opfsCleanups.length ? "opfs-file" : "blob";
    }

    return {
      meta,
      videoUrl,
      mode,
      posterUrl: meta.posterDataUrl || "",
      subtitles,
      createBlobFallback,
      revoke: () => {
        for (const u of createdBlobUrls) {
          try { URL.revokeObjectURL(u); } catch {}
        }
        createdBlobUrls.length = 0;
        for (const fn of opfsCleanups) {
          try { fn(); } catch {}
        }
        opfsCleanups.length = 0;
        for (const u of subUrls) {
          try { URL.revokeObjectURL(u); } catch {}
        }
        subUrls.length = 0;
      }
    };
  }

  async function clearPendingExportFlag(id, meta) {
    try {
      if (meta && meta.pendingDeviceExport) {
        await putVideoRecord({ ...meta, pendingDeviceExport: false, updatedAt: Date.now() }).catch(() => {});
      }
      if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
        sendSwCommand({ type: "SW_DL_CLEAR_EXPORT_FLAG", id }, 800).catch(() => {});
      }
    } catch {}
  }

  async function exportToDevice(id) {
    const meta = await getDownload(id);
    if (!meta) throw new Error("Offline video not found");
    const db = await openDb();
    const keys = await getSortedChunkKeys(db, id);
    if (!keys.length) throw new Error("No video data saved yet");

    const clean = String(meta.title || "MovieStreamBD")
      .replace(/[\\/:*?"<>|\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "MovieStreamBD-Video";
    const ep = meta.episodeLabel ? ` - ${String(meta.episodeLabel).replace(/[\\/:*?"<>|\r\n]+/g, " ").trim()}` : "";
    const filename = `${clean}${ep} - ${meta.quality || "HD"}.mp4`;
    const mime = meta.mimeType || "video/mp4";
    const estBytes = Number(meta.committedBytes || meta.downloadedBytes || meta.totalBytes || 0);

    // 1. Desktop File System Access picker (zero RAM, 100% offline, any size)
    const pickerWriter = await tryOpenDirectDiskWriter(filename);
    if (pickerWriter) {
      try {
        await streamChunksToWriter(id, pickerWriter);
        await pickerWriter.close();
        await clearPendingExportFlag(id, meta);
        return filename;
      } catch (err) {
        try { await pickerWriter.abort(); } catch {}
        throw err;
      }
    }

    // 2. OPFS disk-backed File + blob: download (zero RAM, works 100% offline even when Android DownloadManager bypasses SW!)
    const opfs = await materializeOpfsFile(id, mime);
    if (opfs?.file && opfs.size > 0) {
      triggerBlobSave(opfs.file, filename, 300000);
      setTimeout(() => opfs.cleanup(), 10 * 60 * 1000);
      await clearPendingExportFlag(id, meta);
      return filename;
    }

    // 3. Direct Blob save for small/medium files when OPFS createWritable is unavailable (e.g. iOS Safari)
    if (estBytes > 0 && estBytes <= 380 * 1024 * 1024) {
      const { blob } = await getVideoBlob(id);
      triggerBlobSave(blob, filename, 240000);
      await clearPendingExportFlag(id, meta);
      return filename;
    }

    // 4. Verified SW attachment stream fallback for very large files when OPFS is unavailable
    const exportUrl = `/sw-download-export/${encodeURIComponent(id)}?filename=${encodeURIComponent(filename)}`;
    if (await probeSwMediaRoute(exportUrl)) {
      triggerDirectStreamSave(exportUrl, filename);
      await clearPendingExportFlag(id, meta);
      return filename;
    }

    // 5. Final fallback: Blob assembly from IDB chunks
    const { blob } = await getVideoBlob(id);
    triggerBlobSave(blob, filename, 240000);
    await clearPendingExportFlag(id, meta);
    return filename;
  }

  async function getStorageEstimate() {
    const items = await listDownloads();
    const offlineBytes = items.reduce((sum, x) => sum + (Number(x?.downloadedBytes) || 0), 0);
    let quota = 0;
    let usage = 0;
    try {
      if (navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        quota = Number(est.quota || 0);
        usage = Number(est.usage || 0);
      }
    } catch {}
    return {
      count: items.length,
      completeCount: items.filter(x => x.status === "complete").length,
      offlineBytes,
      quota,
      usage
    };
  }

  async function clearAllDownloads() {
    for (const [id, active] of activeJobs.entries()) {
      try { active.abortController.abort(); } catch {}
      activeJobs.delete(id);
    }
    swActiveIds.clear();
    swQueuedIds.clear();
    await sendSwCommand({ type: "SW_DL_CLEAR_ALL" }, 1200).catch(() => {});
    try {
      const db = await openDb();
      const tx = db.transaction(["videos", "chunks"], "readwrite");
      tx.objectStore("videos").clear();
      tx.objectStore("chunks").clear();
      await txDone(tx);
    } catch {}
    await cleanupStaleOpfsFiles(0);
    emitChange({ clearedAll: true });
  }

  cleanupStaleOpfsFiles();

  window.CineVerseOffline = {
    ready,
    buildId,
    formatBytes,
    resumableRangeDownload,
    downloadToDevice,
    startDownload,
    pauseDownload,
    resumeDownload,
    pauseAll,
    resumeAll,
    deleteDownload,
    clearCompleted,
    clearAllDownloads,
    getDownload,
    listDownloads,
    findDownloadForEpisode,
    getPlayableMedia,
    exportToDevice,
    getStorageEstimate,
    getNotificationPermission,
    requestNotificationPermission,
    isActive: id => activeJobs.has(id) || swActiveIds.has(id),
    isQueued: id => swQueuedIds.has(id)
  };
})();

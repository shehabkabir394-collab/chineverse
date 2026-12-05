(() => {
  "use strict";
  const $ = s => document.querySelector(s);
  const params = new URLSearchParams(location.search);
  function normalizeNavPath(raw) {
    let val = String(raw || "").trim();
    if (/^%2f/i.test(val)) {
      try { val = decodeURIComponent(val); } catch {}
    }
    return val;
  }
  function normalizeDownloadQuality(raw) {
    const s = String(raw || "").trim();
    const numMatch = s.match(/\d{3,4}/)?.[0];
    if (numMatch) return { label: `${numMatch}p`, num: Number(numMatch) };
    if (/\b(?:4k|uhd)\b/i.test(s)) return { label: "2160p", num: 2160 };
    if (/\b(?:fhd|full\s*hd)\b/i.test(s)) return { label: "1080p", num: 1080 };
    if (/\bhd\b/i.test(s)) return { label: "720p", num: 720 };
    if (/\bsd\b/i.test(s)) return { label: "480p", num: 480 };
    return { label: s || "MP4 HD", num: 720 };
  }
  const initialSubjectId = String(params.get("subjectId") || params.get("id") || "").trim();
  let path = normalizeNavPath(params.get("path") || "");
  if (!path && initialSubjectId) {
    path = `/mb/title-${initialSubjectId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  }
  const requestedTitle = params.get("title") || "";
  const requested = Math.max(0, Number(params.get("episode")) || 0);
  const requestedQualityRaw = String(params.get("quality") || "").trim();
  const requestedQuality = requestedQualityRaw ? String(normalizeDownloadQuality(requestedQualityRaw).num || "") : "";

  const esc = s =>
    String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const stripBrandText = s =>
    String(s || "")
      .replace(/\bmovie\s*link\s*bd\b(?:\s*\.\s*(?:com|de|tv|app|one|shop|at))?/gi, "MovieStreamBD")
      .replace(/\s+/g, " ")
      .trim();
  const safeName = s =>
    stripBrandText(s).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "MovieStreamBD";

  const CHUNK_SIZE = 10 * 1024 * 1024; // 10 MiB verified fallback chunks: avoids rate-limit storms while staying well below proxy limits
  const CHUNK_TIMEOUT_MS = 35000;
  const CHUNK_MAX_RETRIES = 10;

  let activePath = path;
  let episodes = [];
  let selected = requested;
  let detail = null;
  let downloadable = [];
  let busy = false;
  let activeDownloadAbort = null;
  let currentSelectedSource = null;

  const subjectIdOf = () =>
    detail?.subjectId || detail?.subject_id || detail?.subject?.subjectId || detail?.subject?.subject_id || detail?.subject?.id || detail?.id || "";

  function formatBytes(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    if (n >= 1024) return Math.round(n / 1024) + " KB";
    return n + " B";
  }

  function buildFilename(ep, src) {
    const titlePart = safeName(detail?.title || requestedTitle || "MovieStreamBD");
    const isSeries = episodes.length > 1 || (Number(ep?.seasonNumber ?? ep?.se ?? 0) || 0) > 0;
    const epTag = isSeries ? safeName(ep?.label || `Episode ${selected + 1}`) : "";
    const qPart = src?.quality || "HD";
    const base = [titlePart, epTag, qPart].filter(Boolean).join(" - ");
    return `${base}.mp4`;
  }

  const UNSAFE_DIRECT_MEDIA_RE =
    /(?:^|\.)(?:okay-891h\.onrender\.com|hakunaymatata\.com|movielinkbd\.[a-z]+)$|\/api\/mb-stream\.mp4(?:$|[?#])|\.m3u8(?:$|[?#])|\.mpd(?:$|[?#])|[?&](?:api_key|apikey|x-api-key|x_api_key)=/i;

  function isUnsafeDirectMediaHost(raw) {
    const s = String(raw || "").trim();
    if (!s) return true;
    if (UNSAFE_DIRECT_MEDIA_RE.test(s)) return true;
    try {
      const u = new URL(s, location.origin);
      if (UNSAFE_DIRECT_MEDIA_RE.test(u.hostname) || UNSAFE_DIRECT_MEDIA_RE.test(u.pathname + u.search)) {
        return true;
      }
      if (u.protocol !== "https:" && u.origin !== location.origin) return true;
    } catch {
      return !s.startsWith("/api/");
    }
    return false;
  }

  function sanitizeCandidateUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    try {
      const u = new URL(s, location.origin);
      if (!/^https?:$/i.test(u.protocol)) return "";
      const isCpStream =
        (u.hostname === "okay-891h.onrender.com" && u.pathname === "/api/mb-stream.mp4") ||
        u.pathname === "/api/mb-stream.mp4";
      for (const k of ["api_key", "apikey", "x-api-key", "x_api_key", "key", "auth", "authorization"]) {
        u.searchParams.delete(k);
      }
      if (isCpStream) {
        const t = u.searchParams.get("t") || "";
        return t ? `/api/cinepulse-media?t=${encodeURIComponent(t)}` : "";
      }
      return u.origin === location.origin ? u.pathname + u.search : u.href;
    } catch {
      return s.startsWith("/api/") ? s.replace(/([?&])(api_key|apikey|x-api-key)=[^&#]*/gi, "$1").replace(/[?&]+$/, "") : "";
    }
  }

  function extractCpTokenFromUrl(raw) {
    try {
      const u = new URL(String(raw || ""), location.origin);
      if (u.pathname !== "/api/cinepulse-media") return "";
      if (u.searchParams.get("mb")) return "";
      const t = String(u.searchParams.get("t") || "").trim();
      return /^cp1[A-Za-z0-9._~-]{8,2048}$/.test(t) ? t : "";
    } catch {
      return "";
    }
  }

  function extractMbTokenFromUrl(raw) {
    try {
      const u = new URL(String(raw || ""), location.origin);
      if (u.pathname !== "/api/cinepulse-media") return "";
      const mb = String(u.searchParams.get("mb") || "").trim();
      return mb.length >= 8 ? mb : "";
    } catch {
      return "";
    }
  }

  function extractMlbdTokenFromUrl(raw) {
    try {
      const u = new URL(String(raw || ""), location.origin);
      if (u.pathname !== "/api/mlbd-stream.mp4") return "";
      const t = String(u.searchParams.get("t") || "").trim();
      return t.length >= 8 ? t : "";
    } catch {
      return "";
    }
  }

  function looksLikeErrorTextBytes(buf) {
    try {
      const slice = new Uint8Array(buf instanceof ArrayBuffer ? buf.slice(0, 256) : buf.buffer.slice(buf.byteOffset, buf.byteOffset + Math.min(256, buf.byteLength)));
      const head = new TextDecoder("utf-8", { fatal: false }).decode(slice).replace(/^\uFEFF/, "").trimStart().toLowerCase();
      if (!head) return false;
      if (/^(?:<!doctype|<html\b|<head\b|<body\b|<script\b|<\?xml\b)/.test(head)) return true;
      if (/^\{[\s\S]*"(?:ok"\s*:\s*false|error"\s*:)/.test(head)) return true;
      if (head.includes("security shield") || (head.includes("access denied") && head.startsWith("{"))) return true;
    } catch {}
    return false;
  }

  function decorateMediaUrl(rawUrl, filename) {
    try {
      const sanitized = sanitizeCandidateUrl(rawUrl) || String(rawUrl || "");
      const u = new URL(sanitized, location.origin);
      if (
        u.origin === location.origin &&
        (u.pathname === "/api/cinepulse-media" ||
          u.pathname === "/api/mlbd-stream.mp4" ||
          u.pathname === "/api/movie-api/download-file")
      ) {
        u.searchParams.set("download", "1");
        if (filename) u.searchParams.set("filename", filename);
        return u.pathname + u.search;
      }
      return u.origin === location.origin ? u.pathname + u.search : u.href;
    } catch {
      return String(rawUrl || "");
    }
  }

  function sourceDedupeKey(s) {
    try {
      const candidate = sanitizeCandidateUrl(s.proxyUrl || s.url || s.downloadUrl || "");
      const u = new URL(String(candidate), location.origin);
      if (u.pathname === "/api/cinepulse-media") {
        const tok = u.searchParams.get("mb") || u.searchParams.get("t") || u.pathname;
        const res = u.searchParams.get("res") || s.quality || "";
        return `cp:${tok}:${res}`;
      }
      if (u.pathname === "/api/mlbd-stream.mp4") {
        const tok = u.searchParams.get("t") || u.pathname;
        return `mlbd:${tok}`;
      }
      if (u.pathname === "/api/movie-api/download-file") {
        const tok = u.searchParams.get("mb") || u.searchParams.get("mlbd") || u.searchParams.get("cp") || "";
        const q = u.searchParams.get("quality") || s.quality || "";
        if (tok) return `df:${tok}:${q}`;
      }
      u.searchParams.delete("download");
      u.searchParams.delete("filename");
      return u.origin + u.pathname + u.search;
    } catch {
      return `${s.quality}:${s.url}`;
    }
  }

  function episodeCoords(item, index) {
    const primarySe = Number(item?.seasonNumber ?? item?.se ?? 0) || 0;
    const primaryEp =
      item?.ep != null
        ? Math.max(0, Number(item.ep) || 0)
        : Math.max(0, Number(item?.episodeNumber ?? item?.number ?? (index + 1)) || 1);
    const out = [{ se: primarySe, ep: primaryEp }];
    const label = String(item?.label || item?.name || item?.title || "");
    const match =
      label.match(/S(?:eason)?\s*0*(\d+)\s*[-._ ]*E(?:pisode)?\s*0*(\d+)/i) ||
      label.match(/Season\s*0*(\d+).*?Episode\s*0*(\d+)/i);
    if (match) {
      out.push({ se: Math.max(0, Number(match[1])), ep: Math.max(0, Number(match[2])) });
    }
    if (item?.se != null && item?.ep != null) {
      out.push({ se: Math.max(0, Number(item.se) || 0), ep: Math.max(0, Number(item.ep) || 0) });
    }
    return out.filter((v, i, a) => a.findIndex(x => x.se === v.se && x.ep === v.ep) === i);
  }

  function formatSpeedBadge(s) {
    if (!s || s.serverOk === false) return "Slow/Unavailable";
    const lat = Number(s.serverLatencyMs || 0);
    if (lat > 0 && lat <= 300) return `Fast Server (${lat}ms)`;
    if (lat > 0 && lat <= 700) return `Fast Server (${lat}ms)`;
    if (s.autoFast) return "Fast Server";
    return lat > 0 ? `Server (${lat}ms)` : "Direct Server";
  }

  function scoreSourceForDownload(s) {
    const isHealthy = s.serverOk !== false;
    const isTrailer = Boolean(s.isTrailer);
    const lat = Number(s.serverLatencyMs);
    const hasLat = Number.isFinite(lat) && lat > 0;
    const effLat = hasLat ? lat : (s.autoFast ? 250 : 500);
    const speedTier = !isHealthy ? 0 : effLat <= 220 ? 4 : effLat <= 450 ? 3 : effLat <= 900 ? 2 : 1;
    let score = 0;
    if (isHealthy) score += 1_000_000;
    if (!isTrailer) score += 200_000;
    if (isHealthy) {
      score += speedTier * 20_000;
      score += Math.max(0, 3000 - effLat) * 4;
      score += Math.min(3000, Math.round((Number(s.serverBps) || 0) / 10000));
      if (s.autoFast) score += 1500;
      if (s.directAttachment) score += 1200;
    }
    score += (Number(s.qualityNum) || 0) * 8;
    return score;
  }

  function getSources(ep, filenameBase = "") {
    const raw = [...(Array.isArray(ep?.sources) ? ep.sources : [])];
    for (const b of Array.isArray(ep?.downloadButtons) ? ep.downloadButtons : []) {
      raw.push({ ...b, url: b.downloadUrl || b.download_url || b.url || b.link || b.fileUrl });
    }
    const rows = raw.map(s => {
      const rawDirect = sanitizeCandidateUrl(s.directUrl || "");
      const rawUrl = sanitizeCandidateUrl(s.downloadUrl || s.download_url || s.url || s.link || s.fileUrl || s.file_url || s.proxyUrl || s.proxy_url || "");
      const rawProxy = sanitizeCandidateUrl(s.proxyUrl || s.proxy_url || (rawUrl.startsWith("/api/") ? rawUrl : ""));
      const qInfo = normalizeDownloadQuality(s.quality || s.resolution || s.resolutions || s.label || s.name || s.title || "");
      const quality = qInfo.label;
      const isTrailer = Boolean(s.isTrailer);
      const sizeBytes = Number(s.size) || 0;
      const language = String(s.audioLanguage || s.audio_language || s.dubLanguage || s.language || s.lang || "");
      const type = String(s.type || s.format || s.mimeType || "");
      const fnameHint = filenameBase ? `${filenameBase}-${quality || "HD"}.mp4` : "";

      const cpToken = extractCpTokenFromUrl(rawProxy || rawUrl);
      const mbToken = extractMbTokenFromUrl(rawProxy || rawUrl);
      const mlbdToken = extractMlbdTokenFromUrl(rawProxy || rawUrl);
      const coords = episodeCoords(ep, selected)[0] || { se: 0, ep: 1 };
      const sizeParam = sizeBytes > 0 ? `&size=${encodeURIComponent(String(sizeBytes))}` : "";
      const tokenParams =
        (mbToken ? `&mb=${encodeURIComponent(mbToken)}` : "") +
        (mlbdToken ? `&mlbd=${encodeURIComponent(mlbdToken)}` : "") +
        (cpToken ? `&cp=${encodeURIComponent(cpToken)}` : "");
      const downloadApiFallback = (activePath || detail?.path || path)
        ? `/api/movie-api/download-file?path=${encodeURIComponent(activePath || detail?.path || path)}&title=${encodeURIComponent(detail?.title || requestedTitle || "")}&se=${encodeURIComponent(String(coords.se))}&ep=${encodeURIComponent(String(coords.ep))}&quality=${encodeURIComponent(String(qInfo.num || ""))}&filename=${encodeURIComponent(fnameHint || "MovieStreamBD-Video.mp4")}${sizeParam}${tokenParams}`
        : "";

      // Never allow unsafe/protected direct hosts (e.g. okay-891h.onrender.com, hakunaymatata, api_key links) directly in client URLs
      const directCandidate = rawDirect && !isUnsafeDirectMediaHost(rawDirect)
        ? rawDirect
        : (!isUnsafeDirectMediaHost(rawUrl) && /^https:\/\//i.test(rawUrl) ? rawUrl : "");
      const useDirectAttachment = Boolean(s.directAttachment && directCandidate && /^https:\/\//i.test(directCandidate));

      // Route non-attachment sources through /api/movie-api/download-file so inline tokens start fast AND auto-refresh/size-lock on browser Resume
      const primaryTarget = useDirectAttachment
        ? directCandidate
        : downloadApiFallback
          ? downloadApiFallback
          : (rawProxy || rawUrl);
      const url = decorateMediaUrl(primaryTarget, fnameHint);
      const backupCandidate = useDirectAttachment
        ? (downloadApiFallback || rawProxy)
        : (rawProxy && rawProxy !== primaryTarget ? rawProxy : (s.directCors && directCandidate ? directCandidate : rawUrl));
      const proxyUrl = backupCandidate ? decorateMediaUrl(backupCandidate, fnameHint) : "";

      return {
        url,
        proxyUrl: proxyUrl && proxyUrl !== url ? proxyUrl : "",
        directUrl: directCandidate,
        directPlayback: Boolean(s.directPlayback && directCandidate),
        directCors: Boolean(s.directCors && directCandidate),
        directAttachment: useDirectAttachment,
        serverOk: s.serverOk !== false,
        serverLatencyMs: Number(s.serverLatencyMs) || 0,
        serverBps: Number(s.serverBps) || 0,
        autoFast: Boolean(s.autoFast),
        autoSelected: Boolean(s.autoSelected),
        provider: String(s.provider || ""),
        _probed: typeof s.serverOk === "boolean" || Number(s.serverLatencyMs) > 0,
        quality,
        qualityNum: qInfo.num,
        size: sizeBytes,
        sizeText: formatBytes(sizeBytes),
        isTrailer,
        language,
        type
      };
    });

    const filtered = rows.filter(s => {
      try {
        const u = new URL(s.url, location.origin);
        const sameOriginSafe =
          u.origin === location.origin &&
          (u.pathname === "/api/cinepulse-media" ||
            u.pathname === "/api/mlbd-stream.mp4" ||
            u.pathname === "/api/movie-api/download-file");
        const allowed =
          sameOriginSafe || (u.protocol === "https:" && !isUnsafeDirectMediaHost(u.href));
        return (
          Boolean(s.quality) &&
          allowed &&
          !/m3u8|hls|dash|embed|gateway/i.test(s.type) &&
          !/\.(?:m3u8|mpd)(?:$|[?#])/i.test(s.url) &&
          !/\/api\/(?:mlbd-hls\.m3u8|mb-stream\.mp4)/i.test(s.url)
        );
      } catch {
        return false;
      }
    });

    const uniq = [...new Map(filtered.map(s => [sourceDedupeKey(s), s])).values()];
    return uniq.sort((a, b) => scoreSourceForDownload(b) - scoreSourceForDownload(a));
  }

  function currentOfflineId() {
    if (!window.CineVerseOffline) return "";
    const ep = episodes[selected];
    const coords = episodeCoords(ep, selected)[0] || { se: 0, ep: 1 };
    return window.CineVerseOffline.buildId(activePath || detail?.path || path, coords.se, coords.ep);
  }

  async function syncOfflineUiState(src = currentSelectedSource) {
    const offBtn = $("#downloadOfflineBtn");
    const offPlay = $("#downloadOfflinePlay");
    if (!offBtn || !window.CineVerseOffline) return;

    const id = currentOfflineId();
    const rec = id ? await window.CineVerseOffline.getDownload(id) : null;

    if (!src && !rec) {
      offBtn.hidden = true;
      if (offPlay) offPlay.hidden = true;
      return;
    }

    if (rec && rec.status === "complete") {
      offBtn.hidden = true;
      if (offPlay) {
        offPlay.hidden = false;
        offPlay.href = `watch.html?offline=${encodeURIComponent(rec.id)}`;
        const sizeTxt = formatBytes(rec.downloadedBytes || rec.totalBytes);
        offPlay.innerHTML = `<span>▶ PLAY OFFLINE NOW (NO INTERNET)<small>Saved in App (${esc(rec.quality || "HD")}${sizeTxt ? ` · ${sizeTxt}` : ""}) · Tap to watch</small></span><b class="icon">▶</b>`;
      }
      return;
    }

    if (offPlay) offPlay.hidden = true;
    offBtn.hidden = false;

    if (rec && (rec.status === "downloading" || window.CineVerseOffline.isActive(id))) {
      const pct = rec.totalBytes > 0 ? Math.min(100, Math.round((rec.downloadedBytes / rec.totalBytes) * 100)) : 0;
      const doneTxt = formatBytes(rec.downloadedBytes) || "0 MB";
      const totTxt = formatBytes(rec.totalBytes) || "?";
      offBtn.innerHTML = `<span>⏳ SAVING OFFLINE (${pct}%) · TAP TO PAUSE<small>${doneTxt} / ${totTxt} · Saved inside app</small></span><b class="icon">⏸</b>`;
    } else if (rec && Number(rec.downloadedBytes || 0) > 0) {
      const pct = rec.totalBytes > 0 ? Math.min(100, Math.round((rec.downloadedBytes / rec.totalBytes) * 100)) : 0;
      const doneTxt = formatBytes(rec.downloadedBytes) || "0 MB";
      const totTxt = formatBytes(rec.totalBytes) || "?";
      offBtn.innerHTML = `<span>▶ RESUME OFFLINE SAVE (${pct}%)<small>${doneTxt} / ${totTxt} saved · Continues without restarting</small></span><b class="icon">▶</b>`;
    } else {
      const meta = [src?.quality, src?.sizeText].filter(Boolean).join(" · ");
      offBtn.innerHTML = `<span>📥 SAVE OFFLINE IN APP<small>YouTube-style Offline Playback${meta ? ` · ${esc(meta)}` : ""}</small></span><b class="icon">▶</b>`;
    }
  }

  function applySelectedSource(src) {
    currentSelectedSource = src || null;
    const ep = episodes[selected];
    const action = $("#downloadAction");
    const safeBtn = $("#downloadSafeChunked");
    const rawLink = $("#downloadDirectRaw");
    const status = $("#downloadStatus");
    if (!src) {
      action.href = "#";
      action.removeAttribute("download");
      action.setAttribute("aria-disabled", "true");
      action.innerHTML = '<span>Download source unavailable<small>Try another episode or audio dub</small></span><b class="icon">↓</b>';
      if (safeBtn) safeBtn.hidden = true;
      if (rawLink) rawLink.hidden = true;
      status.textContent = "এই Episode-এর সরাসরি MP4 source পাওয়া যায়নি। অন্য Episode নির্বাচন করে দেখুন।";
      syncOfflineUiState(null);
      return;
    }

    const filename = buildFilename(ep, src);
    const finalUrl = decorateMediaUrl(src.url, filename);
    const backupList = downloadable
      .filter(s => s !== src && s.serverOk !== false && s.url)
      .map(s => decorateMediaUrl(s.url, filename));
    const rawFallback = src.proxyUrl ? decorateMediaUrl(src.proxyUrl, filename) : (backupList[0] || "");
    const fallbackUrl = rawFallback && rawFallback !== finalUrl ? rawFallback : "";
    const isExternalDirect = /^https?:\/\//i.test(finalUrl);
    const speedTag = formatSpeedBadge(src);
    const metaLabel = [speedTag, src.sizeText, src.language || detail?.language || "", src.isTrailer ? "Trailer Only" : "Direct to Device Storage"].filter(Boolean).join(" · ");

    action.href = finalUrl;
    action.setAttribute("download", filename);
    action.dataset.dlUrl = finalUrl;
    action.dataset.dlFallbackUrl = fallbackUrl;
    action.dataset.dlFilename = filename;
    if (isExternalDirect) {
      action.setAttribute("referrerpolicy", "no-referrer");
      action.setAttribute("rel", "noopener noreferrer");
    } else {
      action.removeAttribute("referrerpolicy");
      action.removeAttribute("rel");
    }
    action.setAttribute("aria-disabled", "false");
    action.innerHTML = `<span>⚡ ONE CLICK DOWNLOAD · ${esc(src.quality)}<small>${esc(metaLabel)}</small></span><b class="icon">↓</b>`;

    if (safeBtn) {
      safeBtn.hidden = false;
      safeBtn.dataset.dlUrl = finalUrl;
      safeBtn.dataset.dlFallbackUrl = fallbackUrl;
      safeBtn.dataset.dlFilename = filename;
    }
    if (rawLink) {
      rawLink.hidden = false;
      rawLink.href = finalUrl;
      rawLink.dataset.dlUrl = finalUrl;
      rawLink.dataset.dlFallbackUrl = fallbackUrl;
      if (isExternalDirect) {
        rawLink.setAttribute("referrerpolicy", "no-referrer");
        rawLink.setAttribute("rel", "noopener noreferrer");
      } else {
        rawLink.removeAttribute("referrerpolicy");
        rawLink.removeAttribute("rel");
      }
      rawLink.removeAttribute("download");
    }
    syncOfflineUiState(src);
  }

  function updateSources() {
    const ep = episodes[selected];
    const titleStem = safeName(detail?.title || requestedTitle || "MovieStreamBD");
    downloadable = getSources(ep, titleStem);
    const quality = $("#downloadQuality");
    const status = $("#downloadStatus");

    quality.innerHTML = downloadable.length
      ? downloadable
          .map((s, i) => {
            const parts = [s.quality, s._probed ? formatSpeedBadge(s) : "", s.sizeText, s.language, s.isTrailer ? "Trailer" : ""].filter(Boolean);
            return `<option value="${i}">${esc(parts.join(" · "))}</option>`;
          })
          .join("")
      : '<option value="">No direct MP4 quality</option>';
    quality.disabled = !downloadable.length;

    let defaultIdx = 0;
    if (requestedQuality && downloadable.length) {
      const matchIdx = downloadable.findIndex(s => s.serverOk !== false && (String(s.qualityNum) === requestedQuality || s.quality === `${requestedQuality}p`));
      if (matchIdx >= 0) defaultIdx = matchIdx;
    }
    quality.value = downloadable.length ? String(defaultIdx) : "";

    const gatewayButtons = (Array.isArray(ep?.downloadButtons) ? ep.downloadButtons : [])
      .filter(b => b?.url && b.type === "gateway" && !isUnsafeDirectMediaHost(b.url) && /^(?:https?:\/\/|\/)/i.test(String(b.url)));

    const mp4LinksHtml = downloadable
      .map(s => {
        const fname = buildFilename(ep, s);
        const href = decorateMediaUrl(s.url, fname);
        const rawFb = s.proxyUrl ? decorateMediaUrl(s.proxyUrl, fname) : "";
        const fb = rawFb && rawFb !== href ? rawFb : "";
        const extAttrs = /^https?:\/\//i.test(href) ? ' referrerpolicy="no-referrer" rel="noopener noreferrer"' : "";
        const speedTag = s._probed ? formatSpeedBadge(s) : "";
        const sub = [speedTag, s.sizeText || "Direct MP4", s.language || "", s.isTrailer ? "Trailer" : ""].filter(Boolean).join(" · ");
        return `<a class="ms-download-link" href="${esc(href)}" download="${esc(fname)}" data-dl-url="${esc(href)}" data-dl-fallback-url="${esc(fb)}" data-dl-filename="${esc(fname)}" data-dl-quality="${esc(s.quality)}" data-dl-speed="${esc(speedTag)}"${extAttrs}><span>Download ${esc(s.quality)}<small>${esc(sub)}</small></span><b>⬇</b></a>`;
      })
      .join("");

    const gatewayLinksHtml = gatewayButtons
      .map(b => {
        const safeGatewayUrl = sanitizeCandidateUrl(b.url) || String(b.url);
        const cleanLabel = stripBrandText(b.label || `Download ${b.quality || "HD"}`).replace(/^(?:MovieStreamBD\s*[-:|]\s*)+/i, "") || `Download ${b.quality || "HD"}`;
        const cleanProvider = stripBrandText(b.provider || "MovieStreamBD Mirror") || "MovieStreamBD Mirror";
        const sub = [b.sizeText, cleanProvider].filter(Boolean).join(" · ");
        return `<a class="ms-download-link" href="${esc(safeGatewayUrl)}" data-mlbd-gateway="1"><span>${esc(cleanLabel)}<small>${esc(sub)}</small></span><b>↗</b></a>`;
      })
      .join("");

    $("#downloadLinks").innerHTML = mp4LinksHtml + gatewayLinksHtml;

    if (downloadable.length) {
      const picked = downloadable[defaultIdx] || downloadable[0];
      applySelectedSource(picked);
      const trailerOnly = downloadable.every(s => s.isTrailer);
      const speedSummary = picked._probed ? ` · ${formatSpeedBadge(picked)}` : "";
      status.textContent = trailerOnly
        ? `এই টাইটেলটির শুধু Trailer পাওয়া গেছে (${downloadable.length}টি quality)।`
        : `${downloadable.length}টি MP4 লিংক প্রস্তুত (${picked.quality}${speedSummary}${picked.sizeText ? ` · ${picked.sizeText}` : ""}) — ডাউনলোডে চাপলেই সরাসরি ডিভাইস স্টোরেজে সেভ হবে।`;
    } else {
      applySelectedSource(null);
    }

    $("#downloadZip").hidden = episodes.length < 2 || !subjectIdOf();
    renderEpisodeList();
  }

  async function loadStreamSources(index) {
    const ep = episodes[index];
    const subjectId = subjectIdOf();
    if (!subjectId && !detail?.title && !path) return;
    if (ep?._streamProbed && Array.isArray(ep.sources) && ep.sources.some(s => typeof s.serverOk === "boolean")) {
      return;
    }
    for (const c of episodeCoords(ep, index)) {
      try {
        const qs = new URLSearchParams({
          path: String(activePath || detail?.path || ""),
          ...(subjectId ? { subjectId: String(subjectId) } : {}),
          title: String(detail?.title || requestedTitle || ""),
          detailPath: String(detail?.detailPath || ""),
          source: String(detail?.source || ""),
          se: String(c.se),
          ep: String(c.ep)
        });
        const r = await fetch(`/api/movie-api/stream?${qs.toString()}`, { cache: "no-store" });
        const data = await r.json();
        if (!r.ok || data?.ok === false) continue;
        const incomingSubs = Array.isArray(data?.subtitles) ? data.subtitles : Array.isArray(data?.stream?.subtitles) ? data.stream.subtitles : [];
        if (incomingSubs.length && (!Array.isArray(ep.subtitles) || !ep.subtitles.length)) {
          ep.subtitles = incomingSubs;
        }
        const incomingRaw = Array.isArray(data?.sources) ? data.sources : (Array.isArray(data?.stream?.sources) ? data.stream.sources : []);
        const incomingValid = getSources({ sources: incomingRaw });
        if (incomingValid.length) {
          // Put freshly probed /api/movie-api/stream sources FIRST so live server speed & attachment flags win dedupe
          const merged = [...incomingRaw, ...(ep.sources || [])];
          ep.sources = [...new Map(merged.map(item => [sourceDedupeKey(item), item])).values()];
          ep._streamProbed = true;
          ep.downloadButtons = Array.isArray(ep.downloadButtons)
            ? ep.downloadButtons.filter(b => b && b.type === "gateway" && b.url && !isUnsafeDirectMediaHost(b.url))
            : [];
          return;
        }
      } catch (e) {
        console.warn("Stream source lookup", e);
      }
    }
  }

  $("#downloadQuality").addEventListener("change", () => {
    const s = downloadable[Number($("#downloadQuality").value)];
    if (s) applySelectedSource(s);
  });

  function renderEpisodeList() {
    const section = $("#downloadEpisodeSection");
    const list = $("#downloadEpisodeList");
    if (episodes.length < 2) {
      section.hidden = true;
      return;
    }
    const groups = new Map();
    episodes.forEach((ep, i) => {
      const key = String(
        ep.seasonName ||
          ep.seasonTitle ||
          (ep.seasonNumber != null
            ? `Season ${ep.seasonNumber}`
            : ep.season != null
              ? typeof ep.season === "number"
                ? `Season ${ep.season}`
                : String(ep.season)
              : "Season 1")
      );
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ep, i });
    });
    $("#downloadEpisodeCount").textContent = `(${episodes.length})`;
    list.innerHTML = [...groups.entries()]
      .map(
        ([season, items], si) =>
          `<section class="ms-season-card"><button class="ms-season-heading" type="button" aria-expanded="${si === 0 ? "true" : "false"}"><span class="ms-season-name">${esc(season)}</span><small>${items.length} Episodes</small><b class="ms-season-chevron">⌄</b></button><div class="ms-season-episodes" ${si === 0 ? "" : "hidden"}>${items
            .map(
              ({ ep, i }) =>
                `<button class="movie-api-episode ms-episode-button ${i === selected ? "active" : ""}" type="button" data-download-episode="${i}"><span class="ms-episode-number">EP ${String(ep.number || i + 1).padStart(2, "0")}</span><span class="ms-episode-info"><b>${esc(ep.label || `Episode ${ep.number || i + 1}`)}</b><small>${esc(ep.kind || "Episode")}</small></span><span class="ms-episode-action">${i === selected ? "● SELECTED" : "⬇ DOWNLOAD"}</span></button>`
            )
            .join("")}</div></section>`
      )
      .join("");
    section.hidden = false;
  }

  async function selectEpisode(index) {
    selected = index;
    const ep = episodes[selected];
    $("#downloadSubtitle").textContent = ep?.label || `Episode ${selected + 1}`;
    $("#downloadStatus").textContent = "Checking this Episode's download servers…";
    renderEpisodeList();
    await loadStreamSources(selected);
    updateSources();
    renderEpisodeList();
  }

  $("#downloadEpisodeList").addEventListener("click", async e => {
    const heading = e.target.closest(".ms-season-heading");
    if (heading) {
      const panel = heading.nextElementSibling;
      const open = heading.getAttribute("aria-expanded") === "true";
      heading.setAttribute("aria-expanded", String(!open));
      panel.hidden = open;
      return;
    }
    const button = e.target.closest("[data-download-episode]");
    if (button) await selectEpisode(Number(button.dataset.downloadEpisode));
  });

  function parseTotalFromContentRange(headerVal) {
    const m = String(headerVal || "").match(/\/(\d+)\s*$/);
    return m ? Number(m[1]) : 0;
  }

  function parseContentRangeSpan(headerVal) {
    const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(headerVal || "").trim());
    if (!m) return null;
    return {
      start: Number(m[1]),
      end: Number(m[2]),
      total: m[3] === "*" ? 0 : Number(m[3])
    };
  }

  async function fetchChunkWithRetry(url, start, end, outerSignal, retries = CHUNK_MAX_RETRIES) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (outerSignal?.aborted) throw new DOMException("Download cancelled", "AbortError");
      const timeoutCtrl = new AbortController();
      const timer = setTimeout(() => timeoutCtrl.abort(new DOMException("Chunk timed out", "TimeoutError")), CHUNK_TIMEOUT_MS);
      const signal = outerSignal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([outerSignal, timeoutCtrl.signal])
        : timeoutCtrl.signal;
      try {
        const isSameOrigin = String(url || "").startsWith("/");
        const res = await fetch(url, {
          headers: { Range: `bytes=${start}-${end}` },
          cache: "no-store",
          credentials: isSameOrigin ? "same-origin" : "omit",
          referrerPolicy: "no-referrer",
          signal
        });
        clearTimeout(timer);
        if ((res.status === 429 || res.status >= 500) && attempt < retries) {
          const retryAfterSec = Number(res.headers.get("retry-after") || 0);
          const backoffMs = res.status === 429
            ? Math.max(retryAfterSec * 1000, 2000 * (attempt + 1))
            : 900 * (attempt + 1);
          await new Promise(r => setTimeout(r, Math.min(backoffMs, 15000)));
          continue;
        }
        if (!res.ok && res.status !== 206) {
          throw new Error(`HTTP ${res.status}`);
        }
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("json") || ct.includes("text/html") || ct.includes("text/plain") || ct.includes("xml")) {
          throw new Error("Server returned an error page instead of video");
        }
        let buf = await res.arrayBuffer();
        if (start === 0 && looksLikeErrorTextBytes(buf)) {
          throw new Error("Server returned an error page instead of video");
        }
        const span = parseContentRangeSpan(res.headers.get("content-range"));
        if (res.status === 200 && start > 0) {
          buf = buf.slice(start, end + 1);
        } else if (res.status === 206 && span && span.start < start) {
          const offset = start - span.start;
          buf = buf.slice(offset, offset + (end - start + 1));
        }
        const total = span?.total || parseTotalFromContentRange(res.headers.get("content-range")) || Number(res.headers.get("content-length") || 0);
        if (res.status === 200 && total > 0 && total < 32768) {
          throw new Error("Download response was too small to be a video");
        }
        return { buf, status: res.status, total };
      } catch (err) {
        clearTimeout(timer);
        if (outerSignal?.aborted) throw new DOMException("Download cancelled", "AbortError");
        lastErr = err;
        if (attempt >= retries) throw err;
        await new Promise(r => setTimeout(r, Math.min(10000, 900 * (attempt + 1))));
      }
    }
    throw lastErr || new Error("Chunk download failed");
  }

  async function tryOpenDirectDiskWriter(filename) {
    // Only works in top-level browsing context (not cross-origin iframes) on desktop Chromium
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
      if (err?.name === "AbortError") throw err; // User cancelled Save dialog
      return null; // SecurityError or unsupported -> silently fall back to Blob download
    }
  }

  async function downloadVerifiedFullFile(url, filename, onProgress, outerSignal, fallbackUrl = "") {
    if (window.CineVerseOffline?.downloadToDevice) {
      const ep = episodes[selected];
      const coords = episodeCoords(ep, selected)[0] || { se: 0, ep: 1 };
      return await window.CineVerseOffline.downloadToDevice({
        url,
        fallbackUrl,
        filename,
        onProgress,
        signal: outerSignal,
        path: activePath || detail?.path || path,
        title: detail?.title || requestedTitle || "",
        se: coords.se,
        ep: coords.ep,
        quality: currentSelectedSource?.quality || "",
        expectedSize: Number(currentSelectedSource?.size || 0) || 0
      });
    }

    const candidates = [url, fallbackUrl].filter((u, i, a) => u && a.indexOf(u) === i);
    let lastDownloadErr = null;

    for (const activeUrl of candidates) {
      let writable = null;
      try {
        writable = await tryOpenDirectDiskWriter(filename);
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        writable = null;
      }

      let totalBytes = 0;
      const probeUrlSize = async target => {
        const isSameOrigin = String(target || "").startsWith("/");
        try {
          const headRes = await fetch(target, {
            method: "HEAD",
            cache: "no-store",
            credentials: isSameOrigin ? "same-origin" : "omit",
            referrerPolicy: "no-referrer",
            signal: outerSignal
          });
          const headCt = (headRes.headers.get("content-type") || "").toLowerCase();
          const headCl = Number(headRes.headers.get("content-length") || 0);
          if (
            headRes.ok &&
            !headCt.includes("json") &&
            !headCt.includes("text/html") &&
            !headCt.includes("text/plain") &&
            !headCt.includes("xml") &&
            headCl >= 32768
          ) {
            return headCl;
          }
        } catch (err) {
          if (err?.name === "AbortError") throw err;
        }
        try {
          const rRes = await fetch(target, {
            method: "GET",
            headers: { Range: "bytes=0-0" },
            cache: "no-store",
            credentials: isSameOrigin ? "same-origin" : "omit",
            referrerPolicy: "no-referrer",
            signal: outerSignal
          });
          const rCt = (rRes.headers.get("content-type") || "").toLowerCase();
          const cr = parseContentRangeSpan(rRes.headers.get("content-range"));
          try { await rRes.body?.cancel(); } catch {}
          if (
            (rRes.ok || rRes.status === 206) &&
            !rCt.includes("json") &&
            !rCt.includes("text/html") &&
            !rCt.includes("text/plain") &&
            !rCt.includes("xml")
          ) {
            if (cr?.total >= 32768) return cr.total;
            const rCl = Number(rRes.headers.get("content-length") || 0);
            if (rRes.status === 200 && rCl >= 32768) return rCl;
          }
        } catch (err) {
          if (err?.name === "AbortError") throw err;
        }
        return 0;
      };
      try {
        totalBytes = await probeUrlSize(activeUrl);
      } catch (err) {
        if (err?.name === "AbortError") {
          await writable?.abort().catch(() => {});
          throw err;
        }
      }

      const chunks = writable ? null : [];
      let downloaded = 0;
      let detectedTotal = totalBytes;
      const startedAt = Date.now();
      let emptyRetries = 0;

      try {
        while (detectedTotal === 0 || downloaded < detectedTotal) {
          if (outerSignal?.aborted) throw new DOMException("Download cancelled", "AbortError");
          const nextEnd = detectedTotal > 0 ? Math.min(detectedTotal - 1, downloaded + CHUNK_SIZE - 1) : downloaded + CHUNK_SIZE - 1;
          const part = await fetchChunkWithRetry(activeUrl, downloaded, nextEnd, outerSignal);
          if (part.total > 0 && (detectedTotal === 0 || part.total > detectedTotal)) {
            detectedTotal = part.total;
          }
          if (!part.buf.byteLength) {
            emptyRetries++;
            if (emptyRetries > 3) break;
            await new Promise(r => setTimeout(r, 700));
            continue;
          }
          emptyRetries = 0;
          const prevDownloaded = downloaded;
          if (writable) {
            await writable.write(new Uint8Array(part.buf));
          } else {
            chunks.push(part.buf);
          }
          downloaded += part.buf.byteLength;
          const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
          const speedBps = downloaded / elapsedSec;
          onProgress?.(downloaded, detectedTotal, speedBps);
          if (part.status === 200 && detectedTotal >= 32768 && downloaded >= detectedTotal) break;
        }

        if (downloaded < 32768 || detectedTotal < 32768 || downloaded < detectedTotal || emptyRetries > 3) {
          throw new Error(`Incomplete download (${formatBytes(downloaded)}${detectedTotal > 0 ? ` / ${formatBytes(detectedTotal)}` : ""})`);
        }

        if (writable) {
          await writable.close();
          return { size: downloaded, streamedToDisk: true };
        }

        const blob = new Blob(chunks, { type: "video/mp4" });
        chunks.length = 0;
        triggerBlobSave(blob, filename);
        return { size: blob.size, streamedToDisk: false };
      } catch (err) {
        if (writable) await writable.abort().catch(() => {});
        if (err?.name === "AbortError") throw err;
        lastDownloadErr = err;
      }
    }
    throw lastDownloadErr || new Error("Download failed");
  }

  function triggerBlobSave(blob, filename) {
    const a = document.createElement("a");
    const u = URL.createObjectURL(blob);
    a.href = u;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 180000);
  }

  async function startVerifiedSingleDownload(url, filename, fallbackUrl = "") {
    if (busy || !url) return;
    busy = true;
    activeDownloadAbort = new AbortController();

    const action = $("#downloadAction");
    const cancelBtn = $("#downloadCancelBtn");
    const progress = $("#zipProgress");
    const bar = $("#zipProgressBar");
    const label = $("#zipProgressText");
    const status = $("#downloadStatus");
    const origHtml = action.innerHTML;

    action.setAttribute("aria-disabled", "true");
    action.innerHTML = '<span>⏳ পূর্ণাঙ্গ ডাউনলোড চলছে…<small>মাঝপথে কাটবে না — ৪ MB রিজিউম ইঞ্জিন চালু আছে</small></span><b class="icon">⟳</b>';
    if (cancelBtn) cancelBtn.hidden = false;
    progress.hidden = false;
    bar.style.width = "0%";
    label.textContent = "Connecting to download server…";
    status.textContent = "Resumable Verified Download চলছে — ৪ MB chunk যাচাই করে ১০০% ফাইল নামানো হচ্ছে…";

    try {
      const res = await downloadVerifiedFullFile(
        url,
        filename,
        (done, total, speedBps) => {
          const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
          const speedText = speedBps > 0 ? ` · ${formatBytes(speedBps)}/s` : "";
          bar.style.width = `${pct}%`;
          label.textContent = `Downloaded ${formatBytes(done)} / ${formatBytes(total) || "?"} (${pct}%)${speedText}`;
        },
        activeDownloadAbort.signal,
        fallbackUrl
      );
      bar.style.width = "100%";
      if (res.delegatedToBrowser) {
        label.textContent = `Sent to Browser Download${res.size ? ` (${formatBytes(res.size)})` : ""}`;
        status.textContent = "ব্রাউজার Direct Download-এ পাঠানো হয়েছে — নোটিফিকেশন বার বা Downloads-এ ডাউনলোড প্রগ্রেস দেখুন।";
      } else {
        label.textContent = `Complete: ${formatBytes(res.size)} (${filename})`;
        status.textContent = res.streamedToDisk
          ? `১০০% সম্পূর্ণ ফাইল সেভ হয়েছে (${formatBytes(res.size)})।`
          : `১০০% সম্পূর্ণ ফাইল যাচাই হয়ে সেভ শুরু হয়েছে (${formatBytes(res.size)})।`;
      }
    } catch (e) {
      if (e?.name === "AbortError") {
        label.textContent = "Download cancelled.";
        status.textContent = "ডাউনলোড বাতিল করা হয়েছে।";
      } else {
        label.textContent = e?.message || "Download ব্যর্থ হয়েছে।";
        status.textContent = `ডাউনলোড ব্যর্থ: ${e?.message || "অন্য Quality চেষ্টা করুন"}`;
      }
    } finally {
      busy = false;
      activeDownloadAbort = null;
      if (cancelBtn) cancelBtn.hidden = true;
      action.setAttribute("aria-disabled", "false");
      action.innerHTML = origHtml;
    }
  }

  $("#downloadCancelBtn")?.addEventListener("click", () => {
    activeDownloadAbort?.abort();
  });

  $("#downloadAction").addEventListener("click", e => {
    const action = $("#downloadAction");
    const url = action?.dataset.dlUrl || action?.getAttribute("href");
    if (action.getAttribute("aria-disabled") === "true" || !url || url === "#") {
      e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
    // Allow native browser download straight into Device Storage (/Downloads/) inside the user tap gesture.
    const status = $("#downloadStatus");
    if (status) {
      const speedTxt = currentSelectedSource?._probed ? ` · ${formatSpeedBadge(currentSelectedSource)}` : "";
      const qualTxt = currentSelectedSource?.quality || "";
      status.textContent = `Direct Download শুরু হয়েছে (${[qualTxt, speedTxt.replace(/^\s*·\s*/, "")].filter(Boolean).join(" · ")}) — সরাসরি আপনার ডিভাইসের Downloads ফোল্ডারে সেভ হচ্ছে।`;
    }
  });

  $("#downloadOfflineBtn")?.addEventListener("click", () => {
    if (!window.CineVerseOffline) {
      $("#downloadStatus").textContent = "এই ব্রাউজারে Offline storage পাওয়া যায়নি।";
      return;
    }
    const id = currentOfflineId();
    if (!id) return;
    if (window.CineVerseOffline.isActive(id)) {
      window.CineVerseOffline.pauseDownload(id);
      $("#downloadStatus").textContent = "Offline save পজ করা হয়েছে — চাইলে পরে যেকোনো সময় Resume করতে পারবেন।";
      syncOfflineUiState();
      return;
    }

    const progress = $("#zipProgress");
    const bar = $("#zipProgressBar");
    const label = $("#zipProgressText");
    const status = $("#downloadStatus");

    const ep = episodes[selected];
    const coords = episodeCoords(ep, selected)[0] || { se: 0, ep: 1 };
    const isSeries = episodes.length > 1 || coords.se > 0;
    const episodeLabel = isSeries ? ep?.label || `Episode ${selected + 1}` : "";

    const handleProgress = info => {
      if (progress) progress.hidden = false;
      const pct = info.totalBytes > 0 ? Math.min(100, Math.round((info.downloadedBytes / info.totalBytes) * 100)) : 0;
      const speedText = info.speedBps > 0 ? ` · ${formatBytes(info.speedBps)}/s` : "";
      if (bar) bar.style.width = `${pct}%`;
      if (label) {
        label.textContent = info.status === "complete"
          ? `Offline Ready: ${formatBytes(info.downloadedBytes)}`
          : `Saving Offline: ${formatBytes(info.downloadedBytes)} / ${formatBytes(info.totalBytes) || "?"} (${pct}%)${speedText}`;
      }
      syncOfflineUiState();
    };

    window.CineVerseOffline.getDownload(id).then(existing => {
      if (existing && existing.sourceUrl && existing.status !== "complete") {
        if (status) status.textContent = "Offline save পুনরায় চালু হয়েছে…";
        window.CineVerseOffline.resumeDownload(id, handleProgress).then(() => {
          if (status) status.textContent = "অফলাইন প্লেব্যাকের জন্য সম্পূর্ণ ভিডিও সেভ হয়েছে! এখন ইন্টারনেট ছাড়াই Play করতে পারবেন।";
          syncOfflineUiState();
        }).catch(err => {
          if (err?.name !== "AbortError" && status) status.textContent = `Offline save error: ${err?.message || "Try resuming"}`;
          syncOfflineUiState();
        });
        syncOfflineUiState();
        return;
      }

      if (!currentSelectedSource) return;
      const filename = buildFilename(ep, currentSelectedSource);
      const finalUrl = decorateMediaUrl(currentSelectedSource.url, filename);
      const rawFallback = currentSelectedSource.proxyUrl ? decorateMediaUrl(currentSelectedSource.proxyUrl, filename) : "";
      const fallbackUrl = rawFallback && rawFallback !== finalUrl ? rawFallback : "";
      if (status) status.textContent = "ইন-অ্যাপ অফলাইন সেভ শুরু হয়েছে (YouTube Style) — শেষ হলে নেট ছাড়াই প্লে হবে।";
      window.CineVerseOffline
        .startDownload(
          {
            id,
            path: activePath || detail?.path || path,
            title: detail?.title || requestedTitle || "MovieStream BD",
            episodeLabel,
            se: coords.se,
            ep: coords.ep,
            quality: currentSelectedSource.quality || "HD",
            totalBytes: Number(currentSelectedSource.size || 0) || 0,
            url: finalUrl,
            fallbackUrl,
            posterUrl: detail?.poster || "",
            posterFallbackUrl: detail?.rawPoster || "",
            subtitles: Array.isArray(ep?.subtitles) ? ep.subtitles : []
          },
          handleProgress
        )
        .then(() => {
          if (status) status.textContent = "অফলাইন প্লেব্যাকের জন্য সম্পূর্ণ ভিডিও সেভ হয়েছে! এখন Play Offline বা Downloads পেজ থেকে দেখুন।";
          syncOfflineUiState();
        })
        .catch(err => {
          if (err?.name !== "AbortError" && status) status.textContent = `Offline save error: ${err?.message || "Try resuming"}`;
          syncOfflineUiState();
        });
      syncOfflineUiState();
    });
  });

  window.addEventListener("cv:offline-change", ev => {
    if (!ev?.detail?.id || ev.detail.id === currentOfflineId()) {
      syncOfflineUiState();
    }
  });

  $("#downloadSafeChunked")?.addEventListener("click", () => {
    const safeBtn = $("#downloadSafeChunked");
    const action = $("#downloadAction");
    const url = safeBtn?.dataset.dlUrl || action?.dataset.dlUrl || action?.getAttribute("href");
    const fallbackUrl = safeBtn?.dataset.dlFallbackUrl || action?.dataset.dlFallbackUrl || "";
    const filename = safeBtn?.dataset.dlFilename || action?.dataset.dlFilename || action?.getAttribute("download") || "MovieStreamBD-Video.mp4";
    if (!url || url === "#") return;
    startVerifiedSingleDownload(url, filename, fallbackUrl);
  });

  $("#downloadDirectRaw")?.addEventListener("click", async e => {
    const rawLink = $("#downloadDirectRaw");
    const rawHref = rawLink?.dataset.dlUrl || rawLink?.getAttribute("href");
    if (!rawHref || rawHref === "#") return;
    e.preventDefault();
    const absUrl = new URL(rawHref, location.origin).href;
    const status = $("#downloadStatus");
    try {
      await navigator.clipboard.writeText(absUrl);
      if (status) status.textContent = "Direct Server Link (IDM / ADM) কপি করা হয়েছে — এখন IDM/ADM-এ paste করুন।";
    } catch {
      const ta = document.createElement("textarea");
      ta.value = absUrl;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        if (status) status.textContent = "Direct Server Link (IDM / ADM) কপি করা হয়েছে।";
      } catch {
        if (status) status.textContent = `Direct Link: ${absUrl}`;
      }
      ta.remove();
    }
  });

  $("#downloadLinks").addEventListener("click", e => {
    const link = e.target.closest(".ms-download-link");
    if (!link) return;
    const href = link.getAttribute("href");
    if (!href || href === "#") {
      e.preventDefault();
      return;
    }
    if (link.dataset.mlbdGateway === "1") return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
    // Native direct-to-device-storage download straight from fast server attachment URL
    const status = $("#downloadStatus");
    if (status) {
      const q = link.dataset.dlQuality || "";
      const sp = link.dataset.dlSpeed || "";
      status.textContent = `Direct Download শুরু হয়েছে (${[q, sp].filter(Boolean).join(" · ") || "MP4"}) — সরাসরি ডিভাইসের Downloads ফোল্ডারে সেভ হচ্ছে।`;
    }
  });

  async function fetchEpisodeBlobOnly(item, index) {
    let last = "No downloadable MP4 source";
    await loadStreamSources(index);
    const coords = episodeCoords(item, index)[0] || { se: 0, ep: index + 1 };
    const candidates = getSources(item).filter(s => s.url);
    for (const source of candidates) {
      try {
        const chunks = [];
        if (window.CineVerseOffline?.resumableRangeDownload) {
          await window.CineVerseOffline.resumableRangeDownload({
            url: source.url,
            fallbackUrl: source.proxyUrl || "",
            onBytes: async chunk => {
              chunks.push(chunk.slice().buffer);
            }
          });
        } else {
          const urlsToTry = [source.url, source.proxyUrl].filter((u, i, a) => u && a.indexOf(u) === i);
          let completedSource = false;
          for (const tryUrl of urlsToTry) {
            chunks.length = 0;
            let downloaded = 0;
            let detectedTotal = 0;
            let emptyRetries = 0;
            try {
              while (detectedTotal === 0 || downloaded < detectedTotal) {
                const nextEnd = detectedTotal > 0 ? Math.min(detectedTotal - 1, downloaded + CHUNK_SIZE - 1) : downloaded + CHUNK_SIZE - 1;
                const part = await fetchChunkWithRetry(tryUrl, downloaded, nextEnd, null);
                if (part.total > 0 && (detectedTotal === 0 || part.total > detectedTotal)) detectedTotal = part.total;
                if (!part.buf.byteLength) {
                  emptyRetries++;
                  if (emptyRetries > 3) break;
                  continue;
                }
                emptyRetries = 0;
                chunks.push(part.buf);
                downloaded += part.buf.byteLength;
                if (part.status === 200 && detectedTotal >= 32768 && downloaded >= detectedTotal) break;
              }
              if (detectedTotal < 32768 || downloaded < detectedTotal) {
                last = `Incomplete episode (${formatBytes(downloaded)} / ${formatBytes(detectedTotal) || "?"})`;
                continue;
              }
              completedSource = true;
              break;
            } catch (err) {
              last = err?.message || "Network error";
            }
          }
          if (!completedSource) continue;
        }
        const blob = new Blob(chunks, { type: "video/mp4" });
        if (!blob.size) {
          last = "Empty video file";
          continue;
        }
        return { blob, coords };
      } catch (e) {
        last = e.message || "Network error";
      }
    }
    throw new Error(last);
  }

  $("#downloadZip").addEventListener("click", async () => {
    if (busy) return;
    const subjectId = subjectIdOf();
    if (!subjectId) return;
    if (!window.JSZip) {
      $("#downloadStatus").textContent = "ZIP library load হয়নি। ইন্টারনেট চালু রেখে refresh করুন।";
      return;
    }
    busy = true;
    const btn = $("#downloadZip");
    const progress = $("#zipProgress");
    const bar = $("#zipProgressBar");
    const label = $("#zipProgressText");
    btn.disabled = true;
    btn.textContent = "⏳ ZIP তৈরি হচ্ছে…";
    progress.hidden = false;
    bar.style.width = "0%";

    const zip = new JSZip();
    const root = zip.folder(safeName(detail?.title || "Drama"));
    const failed = [];
    try {
      for (let i = 0; i < episodes.length; i++) {
        const item = episodes[i];
        label.textContent = `Episode ${i + 1} / ${episodes.length} সংগ্রহ হচ্ছে…`;
        try {
          const result = await fetchEpisodeBlobOnly(item, i);
          const seasonNum = Number(item.seasonNumber ?? result.coords.se ?? 1) || 1;
          const season = `Season ${String(seasonNum).padStart(2, "0")}`;
          const epNo = String(item.episodeNumber || item.number || i + 1).padStart(2, "0");
          const filename = `${safeName(item.label || `Episode ${epNo}`)}.mp4`;
          root.folder(season).file(filename, result.blob);
        } catch (e) {
          failed.push(`${item.label || `Episode ${i + 1}`}: ${e.message}`);
        }
        bar.style.width = `${Math.round(((i + 1) / episodes.length) * 75)}%`;
      }
      const successes = episodes.length - failed.length;
      if (!successes) throw new Error(`কোনো Episode ডাউনলোড করা যায়নি। ${failed[0] || ""}`);
      if (failed.length) root.file("DOWNLOAD-REPORT.txt", `Download failed for these episodes:\n${failed.join("\n")}`);
      label.textContent = "ZIP archive তৈরি হচ্ছে…";
      const blob = await zip.generateAsync({ type: "blob", compression: "STORE", streamFiles: true }, m => {
        bar.style.width = `${75 + Math.round(m.percent * 0.25)}%`;
      });
      triggerBlobSave(blob, `${safeName(detail?.title || "Drama")}-Full-Drama.zip`);
      label.textContent = `Complete: ${successes} / ${episodes.length} episodes${failed.length ? ` · ${failed.length} failed` : ""}`;
      $("#downloadStatus").textContent = failed.length
        ? "ZIP তৈরি হয়েছে, তবে কিছু Episode পাওয়া যায়নি। ZIP-এর DOWNLOAD-REPORT.txt দেখুন।"
        : "Full Drama ZIP download শুরু হয়েছে।";
    } catch (e) {
      label.textContent = e.message || "ZIP তৈরি করা যায়নি।";
      $("#downloadStatus").textContent = `ZIP ব্যর্থ: ${e.message || "Unknown error"}`;
    } finally {
      busy = false;
      btn.disabled = false;
      btn.textContent = "📦 DOWNLOAD FULL DRAMA ZIP";
    }
  });

  function readCachedDownloadDetail(targetPath) {
    try {
      const m = JSON.parse(sessionStorage.getItem("cv_watch_detail_v1") || "{}");
      const hit = m[targetPath];
      if (hit && hit.ts && Date.now() - hit.ts < 3 * 60 * 1000 && hit.detail && hit.detail.hasResource !== false && Array.isArray(hit.detail.episodes) && hit.detail.episodes.length > 0) {
        return hit.detail;
      }
    } catch {}
    return null;
  }

  function isValidTitlePath(p) {
    return /^\/(?:mb|mlbd|movie|series|drama|anime|download18plus)\/[^\s?#]{1,500}$/i.test(String(p || ""));
  }

  async function resolveTitlePathBySearch(queryTitle) {
    const clean = String(queryTitle || "").trim();
    if (!clean) return "";
    try {
      const r = await fetch(`/api/movie-api/search?q=${encodeURIComponent(clean)}`, { cache: "no-store" });
      if (!r.ok) return "";
      const d = await r.json();
      const first = (Array.isArray(d?.items) ? d.items : []).find(x => x?.path && isValidTitlePath(x.path));
      return first?.path || "";
    } catch {
      return "";
    }
  }

  async function load() {
    if (!isValidTitlePath(path) && requestedTitle) {
      const recovered = await resolveTitlePathBySearch(requestedTitle);
      if (recovered) {
        path = recovered;
        activePath = recovered;
      }
    }
    if (!isValidTitlePath(path)) {
      $("#downloadTitle").textContent = "কোনো মুভি সিলেক্ট করা হয়নি";
      $("#downloadStatus").innerHTML = 'প্রথমে পছন্দের মুভি বা সিরিজ নির্বাচন করুন — <a href="catalog.html" style="color:#fda4af;text-decoration:underline;font-weight:700">Browse Movies &amp; Series →</a>';
      return;
    }
    try {
      const fetchDetailForPath = async targetPath => {
        const reqUrl = `/api/movie-api/details?path=${encodeURIComponent(targetPath)}&title=${encodeURIComponent(requestedTitle)}`;
        let loaded = readCachedDownloadDetail(targetPath);
        if (!loaded) {
          const pre = window.__cvDownloadDetailPreload;
          let data = null;
          if (pre && pre.url === reqUrl && pre.promise) {
            window.__cvDownloadDetailPreload = null;
            data = await pre.promise;
          } else {
            const r = await fetch(reqUrl, { cache: "default" });
            data = await r.json();
            if (!r.ok && !data?.detail) throw new Error(data?.error || "Title details unavailable.");
          }
          if (!data?.detail) throw new Error(data?.error || "Title details unavailable.");
          loaded = data.detail;
        }
        return loaded;
      };

      let loadedDetail = null;
      try {
        loadedDetail = await fetchDetailForPath(path);
      } catch (firstErr) {
        if (requestedTitle) {
          const recovered = await resolveTitlePathBySearch(requestedTitle);
          if (recovered && recovered !== path) {
            path = recovered;
            activePath = recovered;
            loadedDetail = await fetchDetailForPath(recovered);
          } else {
            throw firstErr;
          }
        } else {
          throw firstErr;
        }
      }
      detail = loadedDetail;
      if (detail.path && detail.path !== activePath) {
        activePath = detail.path;
      }
      episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
      if (!episodes.length) throw new Error("No versions or episodes were returned.");
      selected = Math.min(requested, episodes.length - 1);
      $("#downloadTitle").textContent = detail.title || "Download";
      $("#downloadSubtitle").textContent = episodes[selected].label || `Episode ${selected + 1}`;
      $("#downloadCount").textContent = `${episodes.length} Episodes / Versions`;
      $("#downloadType").textContent = episodes.length > 1 ? "Full Drama" : "Single Video";
      if (detail.poster && /^(?:https?:\/\/|\/api\/)/i.test(detail.poster)) {
        const p = $("#downloadPoster");
        p.src = detail.poster;
        p.hidden = false;
      }
      $("#downloadBack").href = `watch.html?path=${encodeURIComponent(activePath)}&title=${encodeURIComponent(detail.title || requestedTitle)}`;
      renderEpisodeList();
      await loadStreamSources(selected);
      updateSources();
      renderEpisodeList();
      syncOfflineUiState();
    } catch (e) {
      $("#downloadTitle").textContent = "Download unavailable";
      $("#downloadStatus").textContent = e.message || "Could not load download options.";
    }
  }
  load();
})();
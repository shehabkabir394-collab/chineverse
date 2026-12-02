const DIRECT_PUBLIC_IMAGE_HOST_RE =
  /(?:^|\.)(?:image\.tmdb\.org|media-amazon\.com|r2\.dev|ibb\.co(?:\.com)?|postimg\.cc|ytimg\.com|mzstatic\.com|tvmaze\.com|wikimedia\.org|wikipedia\.org|img\.movielinkapp\.com|pbcdnw\.aoneroom\.com)$/i;

const PROTECTED_MEDIA_HOST_RE =
  /(?:^|\.)(?:hakunaymatata\.com|okay-891h\.onrender\.com|movielinkbd\.[a-z]+)$/i;

const PROTECTED_MEDIA_SUBDOMAIN_OR_PATH_RE =
  /(?:^|\.)mlbd-hls\.|\.m3u8(?:$|[?#])|\.mpd(?:$|[?#])|\/(?:m|hls|s|vseg|vsub)\/|\/api\/mb-stream\.mp4(?:$|[?#])|[?&](?:api_key|apikey)=/i;

const DIRECT_SAFE_MP4_HOST_RE =
  /(?:^|\.)(?:fsl-cdn\.fsldownload-worker\.workers\.dev|r2\.dev)$/i;

export function isNonVideoPayloadHeaders({
  contentType = "",
  status = 200,
  contentLength = 0,
  totalBytes = 0,
  isHlsSegment = false,
  isPlaylist = false,
  isSubtitle = false
} = {}) {
  if (isSubtitle || isPlaylist) return false;
  const ct = String(contentType || "").toLowerCase();
  if (
    ct.includes("text/html") ||
    ct.includes("application/xhtml") ||
    ct.includes("application/json") ||
    ct.includes("text/xml") ||
    ct.includes("application/xml") ||
    ct.includes("javascript") ||
    ct.includes("text/plain")
  ) {
    return true;
  }
  const effectiveTotal = Number(totalBytes || contentLength || 0);
  if (!isHlsSegment && status === 200 && effectiveTotal > 0 && effectiveTotal < 65536) {
    // Error/HTML/JSON pages masquerading as octet-stream/video are typically 1KB-25KB
    if (!ct.startsWith("video/") || effectiveTotal < 32768) {
      return true;
    }
  }
  return false;
}

export function looksLikeErrorBodyBytes(bytes) {
  if (!bytes) return false;
  let text = "";
  if (typeof bytes === "string") {
    text = bytes.slice(0, 512);
  } else {
    const view = bytes instanceof Uint8Array ? bytes.subarray(0, 512) : new Uint8Array(bytes, 0, Math.min(512, bytes.byteLength || 0));
    try {
      text = new TextDecoder("utf-8", { fatal: false }).decode(view);
    } catch {
      return false;
    }
  }
  const trimmed = text.replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("<!doctype") ||
    trimmed.startsWith("<html") ||
    trimmed.startsWith("<head") ||
    trimmed.startsWith("<body") ||
    trimmed.startsWith("<script") ||
    trimmed.startsWith("<?xml")
  ) {
    return true;
  }
  if (
    trimmed.startsWith("{") &&
    (/^\{\s*"ok"\s*:\s*false\b/i.test(trimmed) || /^\{\s*"error"\s*:/i.test(trimmed) || /security shield|access denied|unauthorized/i.test(trimmed))
  ) {
    return true;
  }
  return false;
}

export function isDirectPublicImageCdn(rawUrl = "") {
  const s = String(rawUrl || "").trim();
  if (!/^https?:\/\//i.test(s)) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    return DIRECT_PUBLIC_IMAGE_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

export function isKnownProtectedMediaHost(rawUrl = "") {
  const s = String(rawUrl || "").trim();
  if (!s) return true;
  if (PROTECTED_MEDIA_SUBDOMAIN_OR_PATH_RE.test(s)) return true;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return true;
    return PROTECTED_MEDIA_HOST_RE.test(u.hostname);
  } catch {
    return true;
  }
}

export function isKnownDirectSafeMp4Host(rawUrl = "") {
  const s = String(rawUrl || "").trim();
  if (!/^https:\/\//i.test(s)) return false;
  if (isKnownProtectedMediaHost(s)) return false;
  try {
    const u = new URL(s);
    return DIRECT_SAFE_MP4_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

export function isHlsMediaSource(src = {}) {
  const u = String(src?.url || src?.proxyUrl || "");
  const fmt = `${src?.format || ""} ${src?.mime || ""} ${src?.type || ""}`;
  return (
    /\.m3u8(?:$|[?#])/i.test(u) ||
    /\/api\/(?:sports-hls|mlbd-hls)\//i.test(u) ||
    /hls|mpegurl|m3u8/i.test(fmt)
  );
}

export function isDirectMediaResponseSafe({ ok = false, status = 0, headers = null } = {}) {
  const isOk = Boolean(ok || status === 206);
  if (!isOk) return { directOk: false, directCors: false, directAttachment: false, contentLength: 0 };

  const getHeader = name => {
    if (!headers) return "";
    if (typeof headers.get === "function") return String(headers.get(name) || "");
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (String(k).toLowerCase() === lower) return String(v || "");
    }
    return "";
  };

  const ct = getHeader("content-type").toLowerCase();
  if (
    ct.includes("text/html") ||
    ct.includes("application/json") ||
    ct.includes("text/plain") ||
    ct.startsWith("image/") ||
    ct.includes("mpegurl") ||
    ct.includes("m3u8")
  ) {
    return { directOk: false, directCors: false, directAttachment: false, contentLength: 0 };
  }

  const acceptRanges = getHeader("accept-ranges").toLowerCase();
  const hasRangeSupport = status === 206 || acceptRanges.includes("bytes");
  if (!hasRangeSupport) {
    return { directOk: false, directCors: false, directAttachment: false, contentLength: 0 };
  }

  const acao = getHeader("access-control-allow-origin").trim();
  const directCors = acao === "*" || /^https?:\/\//i.test(acao);
  const cd = getHeader("content-disposition").toLowerCase();
  const directAttachment = /\battachment\b/i.test(cd);

  const crMatch = /\/(\d+)\s*$/.exec(getHeader("content-range").trim());
  const contentLength = crMatch ? Number(crMatch[1]) : Number(getHeader("content-length") || 0) || 0;

  return { directOk: true, directCors, directAttachment, contentLength };
}

export function buildBoundedRangeHeader(
  rawRange,
  preserveUnbounded = false,
  dataSaver = false,
  {
    initialChunk = 3 * 1024 * 1024,
    maxChunk = 12 * 1024 * 1024,
    initialSaverChunk = 1.5 * 1024 * 1024,
    maxSaverChunk = 6 * 1024 * 1024
  } = {}
) {
  if (preserveUnbounded) {
    return rawRange ? String(rawRange).trim() : null;
  }
  const initialSpan = dataSaver ? initialSaverChunk : initialChunk;
  const maxChunkSpan = dataSaver ? maxSaverChunk : maxChunk;
  if (!rawRange) {
    return `bytes=0-${initialSpan - 1}`;
  }
  const match = /^bytes=(\d+)-(\d*)$/i.exec(String(rawRange).trim());
  if (!match) return rawRange;
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : null;
  const maxSpan = start === 0 ? initialSpan : maxChunkSpan;
  if (!Number.isFinite(start) || start < 0) return rawRange;
  if (requestedEnd == null || !Number.isFinite(requestedEnd)) {
    return `bytes=${start}-${start + maxSpan - 1}`;
  }
  if (requestedEnd - start + 1 > maxSpan) {
    return `bytes=${start}-${start + maxSpan - 1}`;
  }
  return `bytes=${start}-${requestedEnd}`;
}

export function scoreDownloadSource(src = {}) {
  if (!src || typeof src !== "object") return -1e9;
  const url = String(src.url || src.downloadUrl || src.proxyUrl || "");
  if (!url || isHlsMediaSource(src) || /\.(?:m3u8|mpd)(?:$|[?#])/i.test(url)) return -1e9;
  if (src.type === "embed" || src.format === "embed") return -1e9;

  const isHealthy = src.serverOk !== false;
  const isTrailer = Boolean(src.isTrailer);
  const latency = Number(src.serverLatencyMs);
  const hasLatency = Number.isFinite(latency) && latency > 0;
  const bps = Number(src.serverBps) || 0;
  const qualityNum = Number(String(src.quality || src.resolution || "").match(/\d{3,4}/)?.[0] || 0);

  let score = 0;
  if (isHealthy) score += 1_000_000;
  if (!isTrailer) score += 200_000;

  if (isHealthy) {
    // Fastest healthy server tier takes top priority
    const effLat = hasLatency ? latency : 500;
    const speedTier =
      effLat <= 220 ? 4 :
      effLat <= 450 ? 3 :
      effLat <= 900 ? 2 :
      effLat <= 1800 ? 1 : 0;
    score += speedTier * 20_000;
    score += Math.max(0, 3000 - effLat) * 4;
    score += Math.min(3000, Math.round(bps / 10000));
    if (src.autoFast) score += 1500;
    if (src.directAttachment) score += 1200;
  }

  score += qualityNum * 8;
  return score;
}

export function rankDownloadSources(sources = []) {
  if (!Array.isArray(sources)) return [];
  return [...sources]
    .map((s, idx) => ({ s, idx, score: scoreDownloadSource(s) }))
    .filter(x => x.score > -1e8)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map(x => x.s);
}

export function applyDirectSourceMetadata(src, targetUrl = "", directStats = null) {
  if (!src || typeof src !== "object") return src;
  const cleanTarget = String(targetUrl || src.directUrl || "").trim();
  const proxyBackup =
    String(src.proxyUrl || "").trim() ||
    (String(src.url || "").startsWith("/api/") ? String(src.url) : "");

  const stripProtectedFields = base => {
    const out = { ...base };
    if (out.directUrl && isKnownProtectedMediaHost(out.directUrl)) delete out.directUrl;
    if (out.downloadUrl && isKnownProtectedMediaHost(out.downloadUrl)) delete out.downloadUrl;
    if (out.download_url && isKnownProtectedMediaHost(out.download_url)) delete out.download_url;
    return out;
  };

  if (isHlsMediaSource(src) || !cleanTarget || isKnownProtectedMediaHost(cleanTarget)) {
    const cleaned = stripProtectedFields(src);
    return {
      ...cleaned,
      ...(proxyBackup && cleaned.url !== proxyBackup ? { url: proxyBackup } : {}),
      ...(proxyBackup ? { proxyUrl: proxyBackup } : {}),
      directPlayback: false,
      directCors: false,
      directAttachment: false
    };
  }

  if (directStats && directStats.directOk === false) {
    const cleaned = stripProtectedFields(src);
    return {
      ...cleaned,
      ...(proxyBackup ? { url: proxyBackup, proxyUrl: proxyBackup } : {}),
      directPlayback: false,
      directCors: false,
      directAttachment: false
    };
  }

  const directAllowed = Boolean(
    (directStats && directStats.directOk === true) ||
    (!directStats && isKnownDirectSafeMp4Host(cleanTarget))
  );
  if (!directAllowed) {
    return stripProtectedFields(src);
  }

  const knownSize = Number(directStats?.contentLength || 0) || Number(src.size || 0) || 0;
  return {
    ...src,
    url: cleanTarget,
    directUrl: cleanTarget,
    ...(proxyBackup ? { proxyUrl: proxyBackup } : {}),
    ...(knownSize > 0 && !Number(src.size) ? { size: knownSize } : {}),
    directPlayback: true,
    directCors: Boolean(directStats ? directStats.directCors : isKnownDirectSafeMp4Host(cleanTarget)),
    directAttachment: Boolean(directStats?.directAttachment)
  };
}

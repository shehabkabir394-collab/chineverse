const DIRECT_PUBLIC_IMAGE_HOST_RE =
  /(?:^|\.)(?:image\.tmdb\.org|media-amazon\.com|r2\.dev|ibb\.co(?:\.com)?|postimg\.cc|ytimg\.com|mzstatic\.com|tvmaze\.com|wikimedia\.org|wikipedia\.org|img\.movielinkapp\.com|pbcdn\w*\.aoneroom\.com)$/i;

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

export function parseClientRangeHeader(rawRange = "") {
  const s = String(rawRange || "").trim();
  if (!s) return null;
  const std = /^bytes=(\d+)-(\d*)$/i.exec(s);
  if (std) {
    const start = Number(std[1]);
    const end = std[2] ? Number(std[2]) : null;
    if (!Number.isFinite(start) || start < 0) return null;
    if (end != null && (!Number.isFinite(end) || end < start)) return null;
    return { start, end, isOpenEnded: end == null, isSuffix: false };
  }
  const suffix = /^bytes=-(\d+)$/i.exec(s);
  if (suffix) {
    const suffixLength = Number(suffix[1]);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    return { start: null, end: null, suffixLength, isOpenEnded: false, isSuffix: true };
  }
  return null;
}

export function computeDownloadStreamPlan({
  clientRange = "",
  upstreamStatus = 200,
  upstreamContentRange = null,
  upstreamContentLength = 0,
  probedTotalBytes = 0,
  expectedSize = 0,
  sizeTolerance = 4096
} = {}) {
  const parsedRange = parseClientRangeHeader(clientRange);
  const crTotal = Number(upstreamContentRange?.total || 0);
  const upCl = Number(upstreamContentLength || 0);
  const probed = Number(probedTotalBytes || 0);
  const expected = Number(expectedSize || 0);

  let totalSize = 0;
  if (crTotal > 0) totalSize = crTotal;
  else if (probed > 0) totalSize = probed;
  else if (upstreamStatus === 200 && upCl > 0) totalSize = upCl;

  if (expected > 0 && totalSize > 0 && Math.abs(totalSize - expected) > sizeTolerance) {
    return {
      ok: false,
      conflictStatus: 409,
      reason: `Source file size mismatch (${totalSize} vs expected ${expected})`,
      totalSize
    };
  }

  if (parsedRange && !parsedRange.isSuffix) {
    const startOffset = parsedRange.start;
    if (totalSize > 0 && startOffset >= totalSize) {
      return {
        ok: false,
        conflictStatus: 416,
        reason: `Requested range start ${startOffset} exceeds total ${totalSize}`,
        totalSize
      };
    }

    // If upstream ignored Range and returned byte-0 200 OK while client asked for startOffset > 0:
    // never emit 206 partial headers over a byte-0 200 stream.
    if (upstreamStatus === 200 && startOffset > 0) {
      return {
        ok: true,
        responseStatus: 200,
        startOffset: 0,
        targetEndByte: totalSize > 0 ? totalSize - 1 : null,
        expectedClientBytes: totalSize > 0 ? totalSize : 0,
        totalSize,
        contentRangeHeader: null,
        contentLengthHeader: totalSize > 0 ? String(totalSize) : null,
        upstreamResetToZero: true,
        skipInitialBytes: 0
      };
    }

    let skipInitialBytes = 0;
    if (upstreamStatus === 206 && upstreamContentRange && Number.isFinite(upstreamContentRange.start)) {
      if (upstreamContentRange.start > startOffset) {
        return {
          ok: false,
          conflictStatus: 502,
          reason: `Upstream partial range starts past requested offset (${upstreamContentRange.start} > ${startOffset})`,
          totalSize
        };
      }
      if (upstreamContentRange.start < startOffset) {
        if (Number.isFinite(upstreamContentRange.end) && upstreamContentRange.end < startOffset) {
          return {
            ok: false,
            conflictStatus: 502,
            reason: `Upstream partial range ended before requested offset (${upstreamContentRange.end} < ${startOffset})`,
            totalSize
          };
        }
        skipInitialBytes = startOffset - upstreamContentRange.start;
      }
    }

    const targetEndByte =
      parsedRange.end != null
        ? (totalSize > 0 ? Math.min(totalSize - 1, parsedRange.end) : parsedRange.end)
        : (totalSize > 0 ? totalSize - 1 : (upstreamContentRange?.end ?? null));
    const expectedClientBytes = targetEndByte != null && targetEndByte >= startOffset ? targetEndByte - startOffset + 1 : 0;

    return {
      ok: true,
      responseStatus: 206,
      startOffset,
      targetEndByte,
      expectedClientBytes,
      totalSize,
      contentRangeHeader:
        targetEndByte != null
          ? `bytes ${startOffset}-${targetEndByte}/${totalSize > 0 ? totalSize : "*"}`
          : null,
      contentLengthHeader: expectedClientBytes > 0 ? String(expectedClientBytes) : null,
      upstreamResetToZero: false,
      skipInitialBytes
    };
  }

  // Client sent no Range header (initial full-file download): always respond 200 OK for full length
  const targetEndByte = totalSize > 0 ? totalSize - 1 : null;
  return {
    ok: true,
    responseStatus: 200,
    startOffset: 0,
    targetEndByte,
    expectedClientBytes: totalSize > 0 ? totalSize : 0,
    totalSize,
    contentRangeHeader: null,
    contentLengthHeader: totalSize > 0 ? String(totalSize) : null,
    upstreamResetToZero: false,
    skipInitialBytes: 0
  };
}

export function selectDownloadCandidatesWithResumeLock({
  candidates = [],
  requestedQuality = "",
  expectedSize = 0,
  resumeOffset = 0,
  sizeTolerance = 4096
} = {}) {
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
  const reqQ = String(requestedQuality || "").match(/\d{3,4}/)?.[0] || "";
  const expSize = Number(expectedSize || 0);
  const isResume = Number(resumeOffset || 0) > 0;

  const sizeMatches = src => {
    const sSize = Number(src?.size || 0);
    if (!expSize || !sSize) return true;
    return Math.abs(sSize - expSize) <= sizeTolerance;
  };
  const exactSizeMatches = src => {
    const sSize = Number(src?.size || 0);
    return expSize > 0 && sSize > 0 && Math.abs(sSize - expSize) <= sizeTolerance;
  };
  const qualityMatches = src => {
    if (!reqQ) return true;
    return String(src?.quality || "").includes(reqQ);
  };

  let pool = list;
  if (isResume) {
    // On mid-file browser resume, NEVER splice a different-size or wrong-quality file
    pool = list.filter(s => {
      if (!sizeMatches(s)) return false;
      if (reqQ && !qualityMatches(s) && !exactSizeMatches(s)) return false;
      return true;
    });
  }

  return [...pool].sort((a, b) => {
    const aExact = exactSizeMatches(a) ? 1 : 0;
    const bExact = exactSizeMatches(b) ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;

    const aQual = qualityMatches(a) && a.serverOk !== false ? 1 : 0;
    const bQual = qualityMatches(b) && b.serverOk !== false ? 1 : 0;
    if (aQual !== bQual) return bQual - aQual;

    const aQualAny = qualityMatches(a) ? 1 : 0;
    const bQualAny = qualityMatches(b) ? 1 : 0;
    if (aQualAny !== bQualAny) return bQualAny - aQualAny;

    return 0;
  });
}

export async function readProbeBandwidthSample(
  reader,
  startMs = performance.now(),
  { minTargetBytes = 16384, deadlineMs = 1100, nowFn = () => performance.now() } = {}
) {
  let bytes = 0;
  let firstBytes = null;
  let downloadStartMs = 0;
  if (reader && typeof reader.read === "function") {
    try {
      while (bytes < minTargetBytes) {
        if (nowFn() - startMs >= deadlineMs && bytes > 0) break;
        const { done, value } = await reader.read();
        if (!downloadStartMs) downloadStartMs = nowFn();
        if (value?.byteLength) {
          if (!firstBytes) firstBytes = value;
          bytes += value.byteLength;
        }
        if (done) break;
      }
    } catch {}
    try { await reader.cancel(); } catch {}
  }
  const endMs = nowFn();
  const totalMs = Math.max(1, Math.round(endMs - startMs));
  const downloadMs = downloadStartMs > 0 ? Math.max(1, Math.round(endMs - downloadStartMs)) : totalMs;
  const elapsedForBps = bytes >= 8192 ? totalMs : Math.max(totalMs, 1);
  const bps = bytes > 0 ? Math.round((bytes * 1000) / elapsedForBps) : 0;
  return { bytes, firstBytes, totalMs, downloadMs, bps };
}

export function isProbeBandwidthSeverelyThrottled({
  isPlaylist = false,
  serverOk = false,
  bytes = 0,
  totalMs = 0,
  bps = 0
} = {}) {
  if (isPlaylist || !serverOk) return false;
  if (!(bps > 0 && bps < 12000)) return false;
  // A tiny initial TCP packet (e.g. 42-512 bytes) arriving in <850ms is NOT proof of bandwidth throttling.
  return bytes >= 8192 || totalMs >= 850;
}


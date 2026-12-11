import { createHash } from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import express from "express";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip, gzipSync } from "node:zlib";
import {
  CHROME_SEC_HEADERS,
  combineAbortSignals,
  curlFetchMediaResponse,
  curlHttpRequest,
  getConfiguredMlbdProxyUrl,
  isMlbdUpstreamUrl
} from "./lib/http-transport.js";
import {
  applyDirectSourceMetadata,
  buildBoundedRangeHeader as buildMediaRangeHeader,
  computeDownloadStreamPlan,
  isDirectMediaResponseSafe,
  isDirectPublicImageCdn,
  isKnownProtectedMediaHost,
  isNonVideoPayloadHeaders,
  isProbeBandwidthSeverelyThrottled,
  looksLikeErrorBodyBytes,
  parseClientRangeHeader,
  rankDownloadSources,
  readProbeBandwidthSample,
  selectDownloadCandidatesWithResumeLock
} from "./lib/media-delivery.js";
import {
  MOVIEBOX_PLAYER_REFERER,
  MOVIEBOX_REFERER,
  MOVIEBOX_UA,
  buildSportsHlsHeaderCandidates,
  handleMovieBoxRoute,
  signMediaToken,
  sortByReleaseNewest,
  verifyMediaToken
} from "./moviebox-api.js";
import {
  buildImdbEmbedBackupSources,
  discoverLiveMirrorOrigin,
  findExactTitleMlbdBackup,
  getActiveMlbdReferer,
  getMlbdCatalog,
  getMlbdCategories,
  getMlbdComHomeFeed,
  getMlbdDetails,
  getMlbdFilteredCatalog,
  getMlbdHomeFeed,
  getMlbdServerHealth,
  getMlbdStream,
  getMlbdSuggest,
  isMlbdDirectPlaybackAvailable,
  isMlbdPath,
  matchesMlbdCategoryItem,
  mlbdFetchPage,
  resolveMlbdUnhealthyStreamBackup,
  resolveSafeMlbdToken,
  rewriteMlbdHlsPlaylist,
  validateAndRewriteMlbdHlsPlaylist,
  validateExternalHttpUrl
} from "./movielinkbd-api.js";
import { buildPosterSvg, handleMockMovieApi } from "./mock-catalog.js";
import {
  CATALOG_PAGE_SIZE,
  HERO_ROTATION_INTERVAL_MS,
  getHeroRotationSlot,
  interleaveHeroPools,
  selectHeroBannersForSlot,
  isNigerianContent,
  isBdOrIndiaContent,
  isFilipinoOrPinoyContent,
  isUpcomingUnreleased,
  isMusicOrClipSubject,
  normalizeCatalogTitleKey,
  normalizeMatchText,
  strictTitleMatchScore,
  expandSearchQueryVariants,
  scoreSearchMatch,
  collectTitleSuggestions,
  paginateCatalogItems,
  isGlobalChartRankingList,
  isPlaceholderTotalCount,
  resolveRankingCategoryPath,
  countBatchUnseenItems
} from "./lib/catalog-rules.js";
import {
  cleanPlatformLookupTitle,
  mapExternalPlatformLabel,
  resolvePlatformSpec,
  verifyPlatformItemsBatch
} from "./lib/platform-rules.js";
import {
  fetchCinePulseApi,
  getCinePulseUpstream,
  isCinePulseConfigured,
  loadDotEnvIfPresent,
  normalizeCinePulsePayload,
  normalizeCinePulseRoute
} from "./lib/cinepulse-api.js";
import { createLiveFeaturesService } from "./lib/live-features.js";
import {
  fetchJsonFromCloudflareRelay,
  fetchResponseFromCloudflareRelay,
  getCloudflareRelayConfig,
  getEligibleRelayBases,
  isCloudflareStrictOnly,
  isUsableRelayJson,
  markCloudflareAutoPreferred,
  shouldPreferCloudflareRelay
} from "./lib/cloudflare-relay.js";
import {
  resolveAndRenderMlbdGateway,
  sanitizeMovieStreamFilename
} from "./lib/mlbd-gateway.js";
import {
  DEFAULT_APK_FILENAME,
  getCachedApkSummary,
  getLatestGithubApkMeta,
  getResolvedGithubApkBinary,
  normalizeCustomApkUrl
} from "./lib/github-apk.js";

const hasConfiguredCfRelay = () => Boolean(getCloudflareRelayConfig().configured || isCloudflareStrictOnly());
const shouldUseCfRelay = req => hasConfiguredCfRelay() && shouldPreferCloudflareRelay(req);
const markCfAutoPreferredIfConfigured = () => {
  if (getCloudflareRelayConfig().configured) markCloudflareAutoPreferred();
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadDotEnvIfPresent(path.join(__dirname, ".env"));
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {}

process.on("unhandledRejection", err => {
  console.warn("[unhandledRejection]", err?.code || err?.name || "", err?.message || err);
});
process.on("uncaughtException", err => {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  if (
    code === "ERR_INVALID_STATE" ||
    code === "ERR_STREAM_PREMATURE_CLOSE" ||
    code === "ERR_STREAM_DESTROYED" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    /Controller is already closed/i.test(msg)
  ) {
    console.warn("[uncaughtException:recovered]", code, msg);
    return;
  }
  console.error("[uncaughtException]", err);
});

const app = express();
const gzipAsync = promisify(gzip);
const brotliAsync = (buf, quality = 5) =>
  new Promise((resolve, reject) => {
    brotliCompress(
      buf,
      { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: quality } },
      (err, out) => (err ? reject(err) : resolve(out))
    );
  });
const RAW_PORT = process.env.PORT;
const IS_PORT_NUMBER = !RAW_PORT || /^\d+$/.test(String(RAW_PORT).trim());
const PORT = IS_PORT_NUMBER ? Number(RAW_PORT || 3000) : String(RAW_PORT).trim();
const HOST = "0.0.0.0";
const SERVER_STARTED_AT = new Date().toISOString();
const BUILD_VERSION = "20261127-fast-5";
const recentStreamEvents = [];

function recordStreamEvent(evt) {
  recentStreamEvents.unshift({ ts: new Date().toISOString(), ...evt });
  if (recentStreamEvents.length > 30) recentStreamEvents.length = 30;
}

const liveFeatures = createLiveFeaturesService({
  storeFilePath: path.join(__dirname, ".moviestream-requests.json"),
  validateExternalHttpUrl,
  resolveSafeMlbdToken,
  verifyMediaToken,
  getActiveMlbdReferer,
  movieboxPlayerReferer: MOVIEBOX_PLAYER_REFERER,
  movieboxUa: MOVIEBOX_UA,
  cinepulseUpstream: () => getCinePulseUpstream(),
  getCinepulseApiKey: () => process.env.CINEPULSE_API_KEY,
  openUpstreamResponse: (...args) => openMediaUpstreamForHls(...args)
});

app.set("trust proxy", true);

// Force HTTPS on production domain when accessed over plain HTTP (helps social/FB links)
app.use((req, res, next) => {
  const host = String(req.get("host") || "").split(":")[0].toLowerCase();
  const proto = String(req.get("x-forwarded-proto") || req.protocol || "").split(",")[0].trim().toLowerCase();
  if ((host === "moviestreambd.fun" || host === "www.moviestreambd.fun") && proto === "http") {
    return res.redirect(301, `https://${host}${req.originalUrl || "/"}`);
  }
  next();
});

// Fast Brotli / gzip compression for API JSON (>= 1 KB)
app.use((req, res, next) => {
  const acceptEnc = String(req.headers["accept-encoding"] || "");
  const useBr = /\bbr\b/i.test(acceptEnc);
  const useGz = /\bgzip\b/i.test(acceptEnc);
  if (
    (!useBr && !useGz) ||
    req.path.includes("-stream") ||
    req.path.includes("cinepulse-media") ||
    req.path.startsWith("/api/v1/events") ||
    req.path.startsWith("/api/ios-hls")
  ) {
    return next();
  }
  const origJson = res.json.bind(res);
  res.json = data => {
    const body = JSON.stringify(data) ?? "null";
    if (body.length < 1024 || res.headersSent) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.send(body);
    }
    const rawBuf = Buffer.from(body, "utf8");
    const compressPromise = useBr ? brotliAsync(rawBuf, 4) : gzipAsync(rawBuf, { level: 4 });
    const encoding = useBr ? "br" : "gzip";
    compressPromise
      .then(compressed => {
        if (res.headersSent) return;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Encoding", encoding);
        res.setHeader("Vary", "Accept-Encoding");
        res.setHeader("Content-Length", String(compressed.length));
        res.end(compressed);
      })
      .catch(() => {
        if (!res.headersSent) origJson(data);
      });
    return res;
  };
  next();
});

function getBaseUrl(req) {
  const proto = req.get("x-forwarded-proto") || req.protocol || "http";
  const host = (req.get("x-forwarded-host") || req.get("host") || (IS_PORT_NUMBER ? `localhost:${PORT}` : "localhost")).split(",")[0].trim();
  return `${proto.split(",")[0].trim()}://${host}`;
}

async function relayJsonToExpress(req, res, apiPathAndQuery, cacheMaxAge = 30, timeoutMs = 14000, validateFn = null) {
  const relayed = await fetchJsonFromCloudflareRelay(apiPathAndQuery, {
    req,
    timeoutMs,
    ...(typeof validateFn === "function" ? { validate: validateFn } : {})
  });
  if (!relayed?.ok || !relayed.data) return false;
  res.setHeader("X-Content-Relay", "cloudflare-pages");
  setApiNoEdgeCache(res, cacheMaxAge);
  res.status(200).json(relayed.data);
  return true;
}

async function relayStreamToExpress(req, res, pathAndQuery, opts = {}) {
  const abortController = new AbortController();
  const onAbort = () => {
    if (!res.writableFinished) abortController.abort();
  };
  res.on("close", onAbort);
  req.on("aborted", onAbort);

  const forwardHeaders = {};
  for (const name of ["range", "if-range", "accept", "if-none-match"]) {
    const val = req.get(name);
    if (val) forwardHeaders[name] = val;
  }

  try {
    const relayed = await fetchResponseFromCloudflareRelay(pathAndQuery, {
      req,
      method: req.method,
      headers: forwardHeaders,
      redirect: opts.redirect || "follow",
      timeoutMs: opts.timeoutMs || 30000,
      signal: abortController.signal
    });
    if (!relayed?.ok || !relayed.response) return false;

    const upstream = relayed.response;
    const loc = upstream.headers.get("location");
    const relayCt = upstream.headers.get("content-type") || "";
    const relayCl = Number(upstream.headers.get("content-length") || 0);
    const relayInvalidBody =
      opts.onlySuccess &&
      !opts.allowNonVideo &&
      isNonVideoPayloadHeaders({
        contentType: relayCt,
        status: upstream.status,
        contentLength: relayCl,
        isHlsSegment: Boolean(opts.isHlsSegment),
        isSubtitle: Boolean(opts.isSubtitle)
      });
    if (
      opts.onlySuccess &&
      (relayInvalidBody || (!upstream.ok && upstream.status !== 206 && !(upstream.status >= 300 && upstream.status < 400 && loc)))
    ) {
      try { await upstream.body?.cancel(); } catch {}
      return false;
    }
    if (upstream.status >= 300 && upstream.status < 400 && loc) {
      try { await upstream.body?.cancel(); } catch {}
      res.setHeader("X-Content-Relay", "cloudflare-pages");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Cache-Control", "no-store");
      res.redirect(upstream.status, loc);
      return true;
    }

    for (const hName of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "content-disposition",
      "etag",
      "last-modified",
      "cache-control",
      "access-control-allow-origin",
      "access-control-expose-headers",
      "x-content-type-options"
    ]) {
      const val = upstream.headers.get(hName);
      if (val) res.setHeader(hName, val);
    }
    res.setHeader("X-Content-Relay", "cloudflare-pages");
    res.status(upstream.status);
    if (req.method === "HEAD" || !upstream.body) {
      try { await upstream.body?.cancel(); } catch {}
      res.end();
      return true;
    }

    const nodeStream = Readable.fromWeb(upstream.body);
    res.on("close", () => {
      if (!res.writableFinished) {
        try { nodeStream.destroy(); } catch {}
      }
    });
    nodeStream.on("error", () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    nodeStream.pipe(res);
    return true;
  } catch {
    return false;
  } finally {
    res.off("close", onAbort);
    req.off("aborted", onAbort);
  }
}

// Block access to server-side / config directories and files
app.use((req, res, next) => {
  const p = req.path.toLowerCase();
  if (
    p.startsWith("/functions/") ||
    p === "/functions" ||
    p.startsWith("/supabase/") ||
    p === "/supabase" ||
    p.startsWith("/lib/") ||
    p === "/lib" ||
    p.startsWith("/data/") ||
    p === "/data" ||
    p === "/.cinepulse-catalog-archive.json" ||
    p === "/.moviestream-requests.json" ||
    p.startsWith("/node_modules/") ||
    p.startsWith("/.git") ||
    p.startsWith("/.env") ||
    p === "/capacitor.config.json" ||
    p === "/server.js" ||
    p === "/moviebox-api.js" ||
    p === "/movielinkbd-api.js" ||
    p === "/mock-catalog.js" ||
    p === "/package.json" ||
    p === "/package-lock.json" ||
    p === "/metadata.json" ||
    p === "/dockerfile" ||
    p === "/render.yaml"
  ) {
    return res.status(404).send("Not found");
  }
  next();
});

// Dynamic SVG poster fallback
app.get("/api/poster/:id.svg", (req, res) => {
  const svg = buildPosterSvg(req.params.id);
  res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.send(svg);
});

// Sitemap
app.get("/sitemap.xml", (req, res) => {
  const baseUrl = getBaseUrl(req);
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${baseUrl}/</loc></url>
  <url><loc>${baseUrl}/catalog.html</loc></url>
  <url><loc>${baseUrl}/sports.html</loc></url>
  <url><loc>${baseUrl}/privacy.html</loc></url>
</urlset>`;
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.send(sitemap);
});

function convertSrtToVtt(rawText) {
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

  const blocks = clean.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map(l => l.trimEnd()).filter(Boolean);
    if (!lines.length) continue;
    let timeIdx = lines.findIndex(l => l.includes("-->"));
    if (timeIdx < 0) continue;
    const timingLine = lines[timeIdx];
    const parts = timingLine.split("-->");
    if (parts.length < 2) continue;
    const start = normalizeTs(parts[0]);
    const restParts = parts[1].trim().split(/\s+/);
    const end = normalizeTs(restParts[0] || "");
    const settings = restParts.slice(1).join(" ");
    const payloadLines = lines.slice(timeIdx + 1).map(l => l.replace(/\{\\an\d+\}/gi, "").trim());
    if (!payloadLines.length) continue;
    cues.push(`${start} --> ${end}${settings ? ` ${settings}` : ""}\n${payloadLines.join("\n")}`);
  }
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

const IMAGE_CACHE_MAX_ENTRIES = 900;
const IMAGE_CACHE_MAX_BYTES = 1024 * 1024;
const IMAGE_CACHE_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const IMAGE_CACHE_TTL_MS = 12 * 3600 * 1000;
const IMAGE_ERR_TTL_MS = 45 * 1000;
const IMAGE_CACHE_CONTROL = "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400";
const imageCache = new Map();
const imageErrorCache = new Map();
const imageInFlight = new Map();
let imageCacheTotalBytes = 0;

function deleteCachedImageEntry(key) {
  const existing = imageCache.get(key);
  if (!existing) return;
  imageCacheTotalBytes = Math.max(0, imageCacheTotalBytes - (existing.body?.length || 0));
  imageCache.delete(key);
}

function getCachedImageEntry(url) {
  const entry = imageCache.get(url);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    deleteCachedImageEntry(url);
    return null;
  }
  imageCache.delete(url);
  imageCache.set(url, entry);
  return entry;
}

function setCachedImageEntry(url, contentType, bodyBuffer) {
  if (!bodyBuffer || !bodyBuffer.length || bodyBuffer.length > IMAGE_CACHE_MAX_BYTES) return null;
  deleteCachedImageEntry(url);
  while (
    imageCache.size >= IMAGE_CACHE_MAX_ENTRIES ||
    (imageCacheTotalBytes + bodyBuffer.length > IMAGE_CACHE_MAX_TOTAL_BYTES && imageCache.size > 0)
  ) {
    const oldestKey = imageCache.keys().next().value;
    if (!oldestKey) break;
    deleteCachedImageEntry(oldestKey);
  }
  const etag = `"${createHash("sha1").update(bodyBuffer).digest("hex").slice(0, 20)}"`;
  const entry = {
    contentType,
    body: bodyBuffer,
    etag,
    expiresAt: Date.now() + IMAGE_CACHE_TTL_MS
  };
  imageCache.set(url, entry);
  imageCacheTotalBytes += bodyBuffer.length;
  return entry;
}

function isPublicImageCdn(url) {
  return isDirectPublicImageCdn(url) || /\b(?:image\.tmdb\.org|media-amazon\.com|r2\.dev|ibb\.co(?:\.com)?|postimg\.cc|ytimg\.com|mzstatic\.com|tvmaze\.com|wikimedia\.org|wikipedia\.org|imageflix\.cam|img\.movielinkapp\.com|pbcdn\w*\.aoneroom\.com)\b/i.test(String(url || ""));
}

// Image proxy for MovieBox/MLBD posters, avatars & sports logos (RAM cached, coalesced & hotlink-safe)
app.get("/api/moviebox-image/:file", async (req, res) => {
  const rawToken = String(req.query.t || "");
  const targetUrl = verifyMediaToken(rawToken);
  const cacheKey = targetUrl || `cf-img:${rawToken}`;

  if (targetUrl) {
    const cached = getCachedImageEntry(targetUrl);
    if (cached) {
      res.setHeader("Content-Type", cached.contentType);
      res.setHeader("Cache-Control", IMAGE_CACHE_CONTROL);
      res.setHeader("ETag", cached.etag);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Image-Cache", "HIT");
      if (req.get("if-none-match") === cached.etag) {
        return res.status(304).end();
      }
      return res.end(req.method === "HEAD" ? undefined : cached.body);
    }
  } else if (rawToken) {
    const cached = getCachedImageEntry(cacheKey);
    if (cached) {
      res.setHeader("Content-Type", cached.contentType);
      res.setHeader("Cache-Control", IMAGE_CACHE_CONTROL);
      res.setHeader("ETag", cached.etag);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Image-Cache", "HIT");
      if (req.get("if-none-match") === cached.etag) {
        return res.status(304).end();
      }
      return res.end(req.method === "HEAD" ? undefined : cached.body);
    }
  } else {
    return res.status(400).send("Invalid or missing image token");
  }

  const fetchImageViaCloudflare = async () => {
    const relayed = await fetchResponseFromCloudflareRelay(req.originalUrl, {
      req,
      method: "GET",
      headers: { Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
      timeoutMs: 12000
    });
    if (!relayed?.ok || !relayed.response?.ok) return null;
    const rawCt = String(relayed.response.headers.get("content-type") || "").toLowerCase();
    if (rawCt && !rawCt.startsWith("image/") && !rawCt.includes("octet-stream")) {
      try { await relayed.response.body?.cancel(); } catch {}
      return null;
    }
    const ct = rawCt.startsWith("image/") ? rawCt : "image/jpeg";
    const buf = Buffer.from(await relayed.response.arrayBuffer());
    if (!buf.length) return null;
    const saved = setCachedImageEntry(cacheKey, ct, buf);
    const etag = saved?.etag || `"${createHash("sha1").update(buf).digest("hex").slice(0, 20)}"`;
    return { ok: true, contentType: ct, body: buf, etag, relayed: true };
  };

  if (!targetUrl || shouldUseCfRelay(req)) {
    const cfImg = await fetchImageViaCloudflare().catch(() => null);
    if (cfImg?.ok) {
      res.setHeader("Content-Type", cfImg.contentType);
      res.setHeader("Cache-Control", IMAGE_CACHE_CONTROL);
      if (cfImg.etag) res.setHeader("ETag", cfImg.etag);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Content-Relay", "cloudflare-pages");
      if (cfImg.etag && req.get("if-none-match") === cfImg.etag) {
        return res.status(304).end();
      }
      return res.end(req.method === "HEAD" ? undefined : cfImg.body);
    }
    if (!targetUrl || isCloudflareStrictOnly()) {
      return res.status(targetUrl ? 502 : 400).send(targetUrl ? "Image upstream unavailable" : "Invalid or missing image token");
    }
  }

  const negHit = imageErrorCache.get(targetUrl);
  if (negHit && negHit.expiresAt > Date.now()) {
    res.setHeader("Cache-Control", "public, max-age=30");
    return res.status(negHit.status || 502).send("Image unavailable");
  }
  if (negHit) imageErrorCache.delete(targetUrl);

  const referer = /aisports/i.test(targetUrl)
    ? "https://aisports.mobi/"
    : /movielinkbd\.com/i.test(targetUrl)
      ? "https://movielinkbd.com/"
      : /movielink/i.test(targetUrl)
        ? getActiveMlbdReferer()
        : MOVIEBOX_REFERER;

  try {
    let job = imageInFlight.get(targetUrl);
    if (!job) {
      job = (async () => {
        const baseHeaders = {
          "User-Agent": MOVIEBOX_UA,
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
        };
        const useReferer = !isPublicImageCdn(targetUrl);
        let upstream = await fetchMediaWithRetry(
          targetUrl,
          "GET",
          useReferer ? { ...baseHeaders, Referer: referer } : baseHeaders,
          null,
          1,
          4500
        );
        if ((upstream.status === 403 || upstream.status === 401) && useReferer) {
          try { await upstream.body?.cancel(); } catch {}
          upstream = await fetchMediaWithRetry(targetUrl, "GET", baseHeaders, null, 0, 3500);
        }
        if (upstream.status === 403) {
          try { await upstream.body?.cancel(); } catch {}
          const secHeaders = {
            ...CHROME_SEC_HEADERS,
            ...baseHeaders,
            ...(useReferer ? { Referer: referer } : {}),
            "Sec-Fetch-Dest": "image",
            "Sec-Fetch-Mode": "no-cors"
          };
          upstream = await fetchMediaWithRetry(targetUrl, "GET", secHeaders, null, 0, 3500);
        }
        if (!upstream.ok && getConfiguredMlbdProxyUrl() && (isMlbdUpstreamUrl(targetUrl) || /movielink/i.test(referer) || upstream.status === 403)) {
          try { await upstream.body?.cancel(); } catch {}
          const cImg = await curlHttpRequest(targetUrl, {
            method: "GET",
            headers: useReferer ? { ...baseHeaders, Referer: referer } : baseHeaders,
            timeoutMs: 8000,
            responseType: "buffer",
            useMlbdProxy: true
          });
          if (cImg?.ok && Buffer.isBuffer(cImg.buffer) && cImg.buffer.length > 0) {
            const rawCt = String(cImg.contentType || "").toLowerCase();
            if (!rawCt || rawCt.startsWith("image/") || rawCt.includes("octet-stream")) {
              const ct = rawCt.startsWith("image/") ? rawCt : "image/jpeg";
              const saved = setCachedImageEntry(targetUrl, ct, cImg.buffer);
              const etag = saved?.etag || `"${createHash("sha1").update(cImg.buffer).digest("hex").slice(0, 20)}"`;
              return { ok: true, contentType: ct, body: cImg.buffer, etag };
            }
          }
        }
        if (!upstream.ok) {
          try { await upstream.body?.cancel(); } catch {}
          const cfFallback = await fetchImageViaCloudflare().catch(() => null);
          if (cfFallback?.ok) return cfFallback;
          return { ok: false, status: upstream.status };
        }
        const rawCt = String(upstream.headers.get("content-type") || "").toLowerCase();
        if (rawCt && !rawCt.startsWith("image/") && !rawCt.includes("octet-stream")) {
          try { await upstream.body?.cancel(); } catch {}
          return { ok: false, status: 415 };
        }
        const ct = rawCt.startsWith("image/") ? rawCt : "image/jpeg";
        const buf = Buffer.from(await upstream.arrayBuffer());
        if (!buf.length) {
          return { ok: false, status: 502 };
        }
        const saved = setCachedImageEntry(targetUrl, ct, buf);
        const etag = saved?.etag || `"${createHash("sha1").update(buf).digest("hex").slice(0, 20)}"`;
        return { ok: true, contentType: ct, body: buf, etag };
      })().finally(() => {
        imageInFlight.delete(targetUrl);
      });
      imageInFlight.set(targetUrl, job);
    }

    const result = await job;
    if (!result?.ok) {
      const cfFallback = await fetchImageViaCloudflare().catch(() => null);
      if (cfFallback?.ok) {
        res.setHeader("Content-Type", cfFallback.contentType);
        res.setHeader("Cache-Control", IMAGE_CACHE_CONTROL);
        if (cfFallback.etag) res.setHeader("ETag", cfFallback.etag);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Content-Relay", "cloudflare-pages");
        if (cfFallback.etag && req.get("if-none-match") === cfFallback.etag) {
          return res.status(304).end();
        }
        return res.end(req.method === "HEAD" ? undefined : cfFallback.body);
      }
      if (imageErrorCache.size > 300) {
        const oldest = imageErrorCache.keys().next().value;
        if (oldest) imageErrorCache.delete(oldest);
      }
      imageErrorCache.set(targetUrl, { status: result?.status || 502, expiresAt: Date.now() + IMAGE_ERR_TTL_MS });
      return res.status(result?.status || 502).send("Image unavailable");
    }
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Cache-Control", IMAGE_CACHE_CONTROL);
    if (result.etag) res.setHeader("ETag", result.etag);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (result.relayed) res.setHeader("X-Content-Relay", "cloudflare-pages");
    if (result.etag && req.get("if-none-match") === result.etag) {
      return res.status(304).end();
    }
    return res.end(req.method === "HEAD" ? undefined : result.body);
  } catch {
    const cfFallback = await fetchImageViaCloudflare().catch(() => null);
    if (cfFallback?.ok) {
      res.setHeader("Content-Type", cfFallback.contentType);
      res.setHeader("Cache-Control", IMAGE_CACHE_CONTROL);
      if (cfFallback.etag) res.setHeader("ETag", cfFallback.etag);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Content-Relay", "cloudflare-pages");
      return res.end(req.method === "HEAD" ? undefined : cfFallback.body);
    }
    if (imageErrorCache.size > 300) {
      const oldest = imageErrorCache.keys().next().value;
      if (oldest) imageErrorCache.delete(oldest);
    }
    imageErrorCache.set(targetUrl, { status: 502, expiresAt: Date.now() + IMAGE_ERR_TTL_MS });
    return res.status(502).send("Image upstream unavailable");
  }
});

// Subtitle proxy for MovieBox captions (converts .srt cleanly to WebVTT + bypasses CORS)
app.get("/api/moviebox-subtitle/:file", async (req, res) => {
  const targetUrl = verifyMediaToken(req.query.t);
  if (!targetUrl || shouldUseCfRelay(req)) {
    if (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: 18000 })) return;
    if (!targetUrl || isCloudflareStrictOnly()) {
      return res.status(targetUrl ? 502 : 400).send(targetUrl ? "Subtitle upstream unavailable" : "Invalid or missing subtitle token");
    }
  }
  try {
    const subReferer = /movielink/i.test(targetUrl) ? getActiveMlbdReferer() : MOVIEBOX_PLAYER_REFERER;
    let rawText = "";
    let lastStatus = 502;
    if (getConfiguredMlbdProxyUrl() && (isMlbdUpstreamUrl(targetUrl) || /movielink/i.test(targetUrl))) {
      const cSub = await curlHttpRequest(targetUrl, {
        headers: { "User-Agent": MOVIEBOX_UA, Referer: subReferer },
        timeoutMs: 20000,
        useMlbdProxy: true
      });
      if (cSub?.ok && cSub.text) {
        rawText = cSub.text;
      } else if (cSub?.status) {
        lastStatus = cSub.status;
      }
    }
    if (!rawText) {
      const upstream = await fetch(targetUrl, {
        headers: {
          "User-Agent": MOVIEBOX_UA,
          Referer: subReferer
        },
        signal: AbortSignal.timeout(20000)
      });
      if (!upstream.ok) {
        if (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: 18000 })) return;
        return res.status(upstream.status || lastStatus).send("Subtitle unavailable");
      }
      rawText = await upstream.text();
    }
    const wantVtt = req.query.vtt === "1" || /\.vtt$/i.test(req.params.file);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (wantVtt) {
      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      return res.send(convertSrtToVtt(rawText));
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.send(rawText);
  } catch {
    if (!res.headersSent && (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: 18000 }))) return;
    if (!res.headersSent) return res.status(502).send("Subtitle upstream unavailable");
  }
});

function resolveSafeDirectSportsUrl(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 2048) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return "";
    if (!/(?:^|\.)aisports\.mobi$/i.test(u.hostname)) return "";
    if (!/\.m3u8$/i.test(u.pathname)) return "";
    return u.href;
  } catch {
    return "";
  }
}

// Live Sports HLS (.m3u8 + .ts) proxy with required aisports.mobi Referer
app.get("/api/sports-hls/:file", async (req, res) => {
  const targetUrl = verifyMediaToken(req.query.t) || resolveSafeDirectSportsUrl(req.query.u);
  if (!targetUrl || shouldUseCfRelay(req)) {
    if (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: 20000, onlySuccess: Boolean(targetUrl) })) return;
    if (!targetUrl || isCloudflareStrictOnly()) {
      return res.status(targetUrl ? 502 : 400).send(targetUrl ? "Live sports stream unavailable" : "Invalid or missing sports stream token");
    }
  }
  try {
    const range = req.get("range") || "";
    const candidates = buildSportsHlsHeaderCandidates(targetUrl, range);
    let upstream = null;
    for (const reqHeaders of candidates) {
      upstream = await fetch(targetUrl, {
        headers: reqHeaders,
        redirect: "follow",
        signal: AbortSignal.timeout(20000)
      });
      if (upstream.ok || upstream.status === 206) break;
      if (upstream.status !== 401 && upstream.status !== 403) break;
      try { await upstream.body?.cancel?.(); } catch {}
    }
    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      if (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: 20000, onlySuccess: true })) return;
      const st = upstream?.status || 502;
      res.setHeader("Cache-Control", "no-store");
      return res.status(st).send(st === 404 ? "Live sports stream is offline (match not started or ended)" : "Live sports stream unavailable");
    }
    const ct = (upstream.headers.get("content-type") || "").toLowerCase();
    const cl = Number(upstream.headers.get("content-length") || 0);
    const maybePlaylist =
      ct.includes("mpegurl") ||
      ct.includes("text/plain") ||
      /\.m3u8(?:$|[?#])/i.test(targetUrl) ||
      req.params.file.endsWith(".m3u8") ||
      (cl > 0 && cl < 524288 && !ct.includes("mp2t") && !ct.includes("video/"));

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (maybePlaylist) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      const raw = buf.toString("utf8");
      if (raw.trimStart().startsWith("#EXTM3U")) {
        let nextIsVariant = false;
        const rewritten = raw
          .split(/\r?\n/)
          .map(line => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith("#")) {
              if (/^#EXT-X-(?:STREAM-INF|I-FRAME-STREAM-INF)/i.test(trimmed)) {
                nextIsVariant = true;
              }
              return line.replace(/URI="([^"]+)"/gi, (_, uri) => {
                try {
                  const abs = new URL(uri, upstream.url || targetUrl).href;
                  const isSubM3u8 = /\.m3u8(?:$|[?#])/i.test(abs) || /#EXT-X-MEDIA/i.test(trimmed);
                  const ext = isSubM3u8 ? "sub.m3u8" : "key.bin";
                  return `URI="/api/sports-hls/${ext}?t=${encodeURIComponent(signMediaToken(abs))}"`;
                } catch {
                  return `URI="${uri}"`;
                }
              });
            }
            try {
              const abs = new URL(trimmed, upstream.url || targetUrl).href;
              const isSubM3u8 = nextIsVariant || /\.m3u8(?:$|[?#])/i.test(abs);
              nextIsVariant = false;
              const ext = isSubM3u8 ? "sub.m3u8" : "seg.ts";
              return `/api/sports-hls/${ext}?t=${encodeURIComponent(signMediaToken(abs))}`;
            } catch {
              nextIsVariant = false;
              return line;
            }
          })
          .join("\n");
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        return res.send(rewritten);
      }
      res.setHeader("Content-Type", ct || "video/mp2t");
      return res.status(upstream.status).send(buf);
    }

    res.setHeader("Content-Type", ct || "video/mp2t");
    if (upstream.headers.get("content-range")) {
      res.setHeader("Content-Range", upstream.headers.get("content-range"));
    }
    if (upstream.headers.get("content-length")) {
      res.setHeader("Content-Length", upstream.headers.get("content-length"));
    }
    res.status(upstream.status);
    if (!upstream.body) return res.end();
    const nodeStream = Readable.fromWeb(upstream.body);
    res.on("close", () => {
      if (!res.writableFinished) {
        try {
          nodeStream.destroy();
        } catch {}
      }
    });
    nodeStream.on("error", () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    nodeStream.pipe(res);
  } catch (error) {
    if (!res.headersSent && (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: 20000, onlySuccess: Boolean(targetUrl) }))) return;
    if (!res.headersSent) return res.status(502).send(error?.message || "Sports stream proxy error");
  }
});

const MAX_STREAM_CHUNK = 4 * 1024 * 1024;
const INITIAL_STREAM_CHUNK = 2 * 1024 * 1024;
const MAX_STREAM_CHUNK_SAVER = 1536 * 1024;
const INITIAL_STREAM_CHUNK_SAVER = 1 * 1024 * 1024;

function buildBoundedRangeHeader(rawRange, preserveUnbounded = false, dataSaver = false) {
  return buildMediaRangeHeader(rawRange, preserveUnbounded, dataSaver, {
    initialChunk: INITIAL_STREAM_CHUNK,
    maxChunk: MAX_STREAM_CHUNK,
    initialSaverChunk: INITIAL_STREAM_CHUNK_SAVER,
    maxSaverChunk: MAX_STREAM_CHUNK_SAVER
  });
}

function buildDownloadDisposition(rawName) {
  const withExt = sanitizeMovieStreamFilename(rawName, "MovieStreamBD-Video.mp4");
  const ascii = withExt.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "") || "MovieStreamBD-Video.mp4";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(withExt)}`;
}

function parseRetryAfterMs(headers, fallbackMs = 1200) {
  const raw = String(headers?.get?.("retry-after") || "").trim();
  if (!raw) return fallbackMs;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) return Math.min(12000, Math.max(400, sec * 1000));
  const dt = Date.parse(raw);
  if (Number.isFinite(dt)) return Math.min(12000, Math.max(400, dt - Date.now()));
  return fallbackMs;
}

async function fetchMediaWithRetry(targetUrl, method, headers, clientAbortSignal, retries = 4, connectTimeoutMs = 15000) {
  if (getConfiguredMlbdProxyUrl() && isMlbdUpstreamUrl(targetUrl)) {
    try {
      return await curlFetchMediaResponse(targetUrl, method, headers, clientAbortSignal, {
        connectTimeoutMs,
        useMlbdProxy: true
      });
    } catch (err) {
      if (clientAbortSignal?.aborted) throw err;
    }
  }
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (clientAbortSignal?.aborted) {
      throw new DOMException("Client aborted request", "AbortError");
    }
    const connectController = new AbortController();
    const timer = setTimeout(() => {
      connectController.abort(new DOMException("Connect timeout", "TimeoutError"));
    }, connectTimeoutMs);
    const signal = clientAbortSignal
      ? combineAbortSignals(clientAbortSignal, connectController.signal)
      : connectController.signal;
    try {
      const upstream = await fetch(targetUrl, {
        method,
        headers,
        redirect: "follow",
        signal
      });
      clearTimeout(timer);
      if ((upstream.status >= 500 || upstream.status === 429) && attempt < retries) {
        const retryWait = upstream.status === 429
          ? parseRetryAfterMs(upstream.headers, 1200 * (attempt + 1))
          : Math.min(5000, 450 * (attempt + 1));
        try {
          await upstream.body?.cancel();
        } catch {}
        await new Promise(r => setTimeout(r, retryWait));
        continue;
      }
      return upstream;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (clientAbortSignal?.aborted || attempt >= retries) throw err;
      await new Promise(r => setTimeout(r, Math.min(5000, 450 * (attempt + 1))));
    }
  }
  throw lastError || new Error("Media upstream unavailable");
}

async function fetchUpstreamMedia(targetUrl, method, headers, clientAbortSignal, retries = 4, connectTimeoutMs = 30000) {
  const movieboxReferers = [MOVIEBOX_PLAYER_REFERER, "https://moviebox.ph/", "https://movie-box.co/", MOVIEBOX_REFERER, "https://aoneroom.com/"];
  const initialRef = String(headers.get("Referer") || "");
  const isMovieboxReq = movieboxReferers.includes(initialRef) || /aoneroom\.com|hakunaymatata\.com|moviebox|movie-box/i.test(targetUrl);

  let upstream = null;
  let fetchErr = null;
  try {
    upstream = await fetchMediaWithRetry(targetUrl, method, headers, clientAbortSignal, retries, connectTimeoutMs);
  } catch (err) {
    if (clientAbortSignal?.aborted) throw err;
    fetchErr = err;
  }

  if (upstream && (upstream.status === 403 || upstream.status === 429) && isMovieboxReq) {
    try { await upstream.body?.cancel(); } catch {}
    for (const altRef of movieboxReferers) {
      if (altRef === initialRef) continue;
      const altHeaders = new Headers(headers);
      altHeaders.set("Referer", altRef);
      try {
        const altUp = await fetchMediaWithRetry(targetUrl, method, altHeaders, clientAbortSignal, 0, connectTimeoutMs);
        if (altUp.ok || altUp.status === 206) {
          return { upstream: altUp, usedHeaders: altHeaders };
        }
        try { await altUp.body?.cancel(); } catch {}
        upstream = altUp;
      } catch (err) {
        if (clientAbortSignal?.aborted) throw err;
      }
    }
  }

  let isHardDeletedHtml403 = false;
  if (upstream && upstream.status === 403 && !isMovieboxReq && /workers\.dev/i.test(targetUrl)) {
    const ct403 = String(upstream.headers.get("content-type") || "").toLowerCase();
    if (ct403.includes("text/html")) {
      try {
        const peekTxt = (await upstream.clone().text()).slice(0, 1024);
        if (/file\s+deleted|not\s+found|expired\s+link/i.test(peekTxt)) {
          isHardDeletedHtml403 = true;
        }
      } catch {}
    }
  }

  const shouldTryCurlFallback =
    !isHardDeletedHtml403 &&
    Boolean(isMovieboxReq || /movielink/i.test(initialRef) || isMlbdUpstreamUrl(targetUrl)) &&
    (!upstream || upstream.status === 403 || upstream.status === 429);
  if (shouldTryCurlFallback) {
    try { await upstream?.body?.cancel(); } catch {}
    const useMlbdProxy = Boolean(getConfiguredMlbdProxyUrl() && (/movielink/i.test(initialRef) || isMlbdUpstreamUrl(targetUrl)));
    const curlRefs = isMovieboxReq ? [initialRef || MOVIEBOX_PLAYER_REFERER, "https://moviebox01.com/", "https://movie-box.co/"] : [initialRef];
    for (const cRef of [...new Set(curlRefs)]) {
      const curlHeaders = new Headers(headers);
      if (cRef) curlHeaders.set("Referer", cRef);
      try {
        const proxied = await curlFetchMediaResponse(targetUrl, method, curlHeaders, clientAbortSignal, {
          connectTimeoutMs,
          useMlbdProxy
        });
        if (proxied && (proxied.ok || proxied.status === 206)) {
          return { upstream: proxied, usedHeaders: curlHeaders };
        }
        try { await proxied?.body?.cancel(); } catch {}
      } catch (err) {
        if (clientAbortSignal?.aborted) throw err;
      }
    }
  }

  if (!upstream) {
    throw fetchErr || new Error("Media upstream unavailable");
  }
  return { upstream, usedHeaders: headers };
}

async function openMediaUpstreamForHls({ targetUrl, headers = {}, method = "GET", range = "", rawSourcePath = "", signal = null } = {}) {
  const reqHeaders = new Headers({
    "User-Agent": MOVIEBOX_UA,
    Accept: "*/*",
    ...headers
  });
  if (range) reqHeaders.set("Range", range);
  try {
    const { upstream } = await fetchUpstreamMedia(targetUrl, method, reqHeaders, signal, 2, 15000);
    const ct = upstream.headers.get("content-type") || "";
    const cl = Number(upstream.headers.get("content-length") || 0);
    const cr = parseContentRangeInfo(upstream.headers.get("content-range"));
    if (
      (upstream.ok || upstream.status === 206) &&
      !isNonVideoPayloadHeaders({
        contentType: ct,
        status: upstream.status,
        contentLength: cl,
        totalBytes: cr?.total || 0
      })
    ) {
      return upstream;
    }
    try { await upstream.body?.cancel(); } catch {}
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  if (rawSourcePath && (rawSourcePath.startsWith("/api/cinepulse-media") || rawSourcePath.startsWith("/api/mlbd-stream.mp4"))) {
    const relayHeaders = { Accept: "*/*" };
    if (range) relayHeaders.Range = range;
    const relayed = await fetchResponseFromCloudflareRelay(rawSourcePath, {
      method,
      headers: relayHeaders,
      redirect: "follow",
      timeoutMs: 25000,
      signal
    });
    if (relayed?.ok && relayed.response) {
      const rUp = relayed.response;
      const rCt = rUp.headers.get("content-type") || "";
      const rCl = Number(rUp.headers.get("content-length") || 0);
      const rCr = parseContentRangeInfo(rUp.headers.get("content-range"));
      if (
        (rUp.ok || rUp.status === 206) &&
        !isNonVideoPayloadHeaders({
          contentType: rCt,
          status: rUp.status,
          contentLength: rCl,
          totalBytes: rCr?.total || 0
        })
      ) {
        return rUp;
      }
      try { await rUp.body?.cancel(); } catch {}
    }
  }
  return null;
}

function parseContentRangeInfo(headerVal) {
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(headerVal || "").trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = m[3] === "*" ? 0 : Number(m[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { start, end, total, length: end - start + 1 };
}

function writeChunkWithBackpressure(res, chunk, abortSignal) {
  return new Promise((resolve, reject) => {
    if (abortSignal?.aborted || res.destroyed || res.writableEnded) {
      return reject(new DOMException("Client aborted request", "AbortError"));
    }
    const ok = res.write(chunk);
    if (ok) return resolve();
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new DOMException("Client closed connection", "AbortError"));
    };
    const onError = err => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onClose);
      res.off("error", onError);
    };
    res.once("drain", onDrain);
    res.once("close", onClose);
    res.once("error", onError);
  });
}

async function readChunkWithTimeout(reader, timeoutMs, abortSignal) {
  if (abortSignal?.aborted) {
    throw new DOMException("Client aborted request", "AbortError");
  }
  let timer = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new DOMException("Upstream stream stalled", "TimeoutError"));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const DOWNLOAD_WINDOW_BYTES = 24 * 1024 * 1024; // 24 MiB sequential windows prevent CDN/proxy mid-file cutoffs

// Direct MP4 media proxy with Range support, Referer header & mid-stream auto-resume
async function proxyMediaStream(req, res, targetUrl, extraHeaders = {}, forceDownload = false, customFilename = "", streamOpts = {}) {
  const isHlsSegment = Boolean(streamOpts?.isHlsSegment);
  const dataSaver = Boolean(streamOpts?.dataSaver);
  const throwOnInvalid = Boolean(streamOpts?.throwOnInvalid);
  const expectedSize = Number(streamOpts?.expectedSize || req.query?.size || 0) || 0;
  const strictResumeRange = Boolean(streamOpts?.strictResumeRange);
  const isSubtitlePath = /\/v(?:sub|seg)\//i.test(targetUrl);
  if (forceDownload) {
    try {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
    } catch {}
  }

  const headers = new Headers({
    "User-Agent": MOVIEBOX_UA,
    Accept: req.get("accept") || "*/*",
    ...extraHeaders
  });
  const clientRange = req.get("range") || "";
  const parsedClientRange = parseClientRangeHeader(clientRange);
  const isResumeRange = Boolean(parsedClientRange && !parsedClientRange.isSuffix && parsedClientRange.start > 0);
  let initialUpstreamReqEnd = null;

  if (req.method === "GET") {
    if (isHlsSegment) {
      if (clientRange) headers.set("range", clientRange);
    } else if (forceDownload) {
      if (parsedClientRange && !parsedClientRange.isSuffix) {
        initialUpstreamReqEnd =
          parsedClientRange.end != null
            ? Math.min(parsedClientRange.end, parsedClientRange.start + DOWNLOAD_WINDOW_BYTES - 1)
            : parsedClientRange.start + DOWNLOAD_WINDOW_BYTES - 1;
        headers.set("range", `bytes=${parsedClientRange.start}-${initialUpstreamReqEnd}`);
      } else if (parsedClientRange?.isSuffix) {
        headers.set("range", clientRange);
      } else {
        initialUpstreamReqEnd = DOWNLOAD_WINDOW_BYTES - 1;
        headers.set("range", `bytes=0-${initialUpstreamReqEnd}`);
      }
    } else if (clientRange) {
      headers.set("range", buildBoundedRangeHeader(clientRange, false, dataSaver));
    } else {
      headers.set("range", buildBoundedRangeHeader(null, false, dataSaver));
    }
  } else if (clientRange) {
    headers.set("range", clientRange);
  }
  const clientIfRange = req.get("if-range");
  if (clientIfRange && !forceDownload) headers.set("if-range", clientIfRange);

  const abortController = new AbortController();
  const abortStream = () => {
    if (!res.writableFinished) {
      abortController.abort();
    }
  };
  res.on("close", abortStream);
  req.on("aborted", abortStream);

  let upstream;
  let activeHeaders;
  try {
    ({ upstream, usedHeaders: activeHeaders } = await fetchUpstreamMedia(
      targetUrl,
      req.method,
      headers,
      abortController.signal,
      3,
      15000
    ));
  } catch (err) {
    if (abortController.signal.aborted) {
      if (!res.headersSent) res.status(499).end();
      return;
    }
    throw err;
  }

  // If browser sent stale If-Range on resume and CDN responded 200 (byte 0) or 412 instead of 206, retry without If-Range
  if (
    req.method === "GET" &&
    isResumeRange &&
    (upstream.status === 200 || upstream.status === 412) &&
    clientIfRange &&
    headers.get("range")
  ) {
    const upCt = (upstream.headers.get("content-type") || "").toLowerCase();
    const upCl = Number(upstream.headers.get("content-length") || 0);
    if (upstream.status === 412 || (!upCt.includes("html") && !upCt.includes("json") && (!expectedSize || !upCl || Math.abs(upCl - expectedSize) <= 4096))) {
      try { await upstream.body?.cancel(); } catch {}
      const retryHeaders = new Headers(activeHeaders);
      retryHeaders.delete("if-range");
      try {
        ({ upstream, usedHeaders: activeHeaders } = await fetchUpstreamMedia(
          targetUrl,
          "GET",
          retryHeaders,
          abortController.signal,
          2,
          15000
        ));
      } catch (err) {
        if (abortController.signal.aborted) {
          if (!res.headersSent) res.status(499).end();
          return;
        }
        throw err;
      }
    }
  }

  // Some CDNs block HEAD or omit Content-Length on HEAD; probe with GET Range: bytes=0-0
  if (
    req.method === "HEAD" &&
    (!upstream.ok || !Number(upstream.headers.get("content-length") || 0))
  ) {
    try {
      await upstream.body?.cancel();
    } catch {}
    const probeHeaders = new Headers(headers);
    probeHeaders.delete("if-range");
    probeHeaders.set("range", "bytes=0-0");
    try {
      const probed = await fetchUpstreamMedia(
        targetUrl,
        "GET",
        probeHeaders,
        abortController.signal,
        2,
        20000
      );
      const crInfo = parseContentRangeInfo(probed.upstream.headers.get("content-range"));
      const probeCt = probed.upstream.headers.get("content-type") || "video/mp4";
      let headInvalid = false;
      let firstSample = null;
      if (probed.upstream.ok || probed.upstream.status === 206) {
        const probeReader = probed.upstream.body?.getReader?.();
        if (probeReader) {
          try {
            const first = await probeReader.read();
            firstSample = first?.value || null;
          } catch {}
          try { await probeReader.cancel(); } catch {}
        }
      } else {
        try { await probed.upstream.body?.cancel(); } catch {}
      }
      const totalBytes = crInfo?.total || Number(probed.upstream.headers.get("content-length") || 0);
      headInvalid =
        isNonVideoPayloadHeaders({
          contentType: probeCt,
          status: probed.upstream.status,
          contentLength: Number(probed.upstream.headers.get("content-length") || 0),
          totalBytes,
          isHlsSegment,
          isSubtitle: isSubtitlePath
        }) ||
        (!isHlsSegment && !isSubtitlePath && firstSample && looksLikeErrorBodyBytes(firstSample));
      if (!headInvalid && (probed.upstream.ok || probed.upstream.status === 206)) {
        res.setHeader("content-type", probeCt.includes("octet-stream") ? "video/mp4" : probeCt);
        if (totalBytes > 0) res.setHeader("content-length", String(totalBytes));
        res.setHeader("accept-ranges", "bytes");
        res.setHeader("access-control-allow-origin", "*");
        res.setHeader("access-control-expose-headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition");
        if (forceDownload) {
          res.setHeader("content-disposition", buildDownloadDisposition(customFilename));
          res.setHeader("cache-control", "private, no-store");
        }
        res.setHeader("x-content-type-options", "nosniff");
        return res.status(200).end();
      }
      if (headInvalid && throwOnInvalid) {
        throw new Error("Upstream returned non-video response on HEAD probe");
      }
    } catch (probeErr) {
      if (throwOnInvalid) throw probeErr;
    }
  }

  if (!upstream.ok && upstream.status !== 206) {
    try { await upstream.body?.cancel(); } catch {}
    if (throwOnInvalid) {
      throw new Error(`Media upstream returned HTTP ${upstream.status}`);
    }
    const errContentRange = upstream.headers.get("content-range");
    if (errContentRange) res.setHeader("content-range", errContentRange);
    return res.status(upstream.status).type("text/plain").send("Media upstream unavailable");
  }

  const upstreamCt = upstream.headers.get("content-type") || "";
  const rangeInfo = parseContentRangeInfo(upstream.headers.get("content-range"));
  const initialContentLength = Number(upstream.headers.get("content-length") || 0);
  if (
    isNonVideoPayloadHeaders({
      contentType: upstreamCt,
      status: upstream.status,
      contentLength: initialContentLength,
      totalBytes: rangeInfo?.total || 0,
      isHlsSegment,
      isSubtitle: isSubtitlePath
    })
  ) {
    try { await upstream.body?.cancel(); } catch {}
    if (throwOnInvalid) {
      throw new Error("Upstream returned HTML or non-video error response");
    }
    return res.status(502).type("text/plain").send("Upstream returned non-video response");
  }

  let prefetched = null;
  if (req.method === "GET" && upstream.body && !isHlsSegment && !isSubtitlePath) {
    const firstReader = upstream.body.getReader();
    try {
      const { done, value } = await readChunkWithTimeout(firstReader, 20000, abortController.signal);
      if (value && value.byteLength > 0 && looksLikeErrorBodyBytes(value)) {
        try { await firstReader.cancel(); } catch {}
        try { firstReader.releaseLock(); } catch {}
        if (throwOnInvalid) {
          throw new Error("Upstream returned HTML/JSON error payload instead of video");
        }
        return res.status(502).type("text/plain").send("Upstream returned invalid media payload");
      }
      prefetched = { reader: firstReader, firstChunk: value || null, done: Boolean(done) };
    } catch (peekErr) {
      try { await firstReader.cancel(); } catch {}
      try { firstReader.releaseLock(); } catch {}
      if (abortController.signal.aborted) {
        if (!res.headersSent) res.status(499).end();
        return;
      }
      throw peekErr;
    }
  }

  let probedTotalBytes = 0;
  if (forceDownload && req.method === "GET" && !rangeInfo?.total && !(upstream.status === 200 && initialContentLength > 0)) {
    try {
      const probeHeaders = new Headers(activeHeaders);
      probeHeaders.delete("if-range");
      probeHeaders.delete("range");
      const headProbe = await fetchUpstreamMedia(targetUrl, "HEAD", probeHeaders, abortController.signal, 1, 10000);
      const hCl = Number(headProbe.upstream.headers.get("content-length") || 0);
      try { await headProbe.upstream.body?.cancel(); } catch {}
      if (headProbe.upstream.ok && hCl >= 32768) {
        probedTotalBytes = hCl;
      }
    } catch {}
  }

  const downloadPlan =
    forceDownload && req.method === "GET" && (!parsedClientRange || !parsedClientRange.isSuffix)
      ? computeDownloadStreamPlan({
          clientRange,
          upstreamStatus: upstream.status,
          upstreamContentRange: rangeInfo,
          upstreamContentLength: initialContentLength,
          probedTotalBytes,
          expectedSize
        })
      : null;

  if (downloadPlan && !downloadPlan.ok) {
    try { await prefetched?.reader?.cancel(); } catch {}
    try { await upstream.body?.cancel(); } catch {}
    if (throwOnInvalid) {
      throw Object.assign(new Error(downloadPlan.reason), { httpStatus: downloadPlan.conflictStatus });
    }
    if (downloadPlan.conflictStatus === 416 && downloadPlan.totalSize > 0) {
      res.setHeader("content-range", `bytes */${downloadPlan.totalSize}`);
    }
    return res.status(downloadPlan.conflictStatus || 409).type("text/plain").send(downloadPlan.reason);
  }

  if (downloadPlan?.upstreamResetToZero && strictResumeRange && throwOnInvalid) {
    try { await prefetched?.reader?.cancel(); } catch {}
    try { await upstream.body?.cancel(); } catch {}
    throw Object.assign(new Error("Upstream does not support HTTP Range resume"), { httpStatus: 416 });
  }

  for (const name of [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    ...(forceDownload ? [] : ["etag"]),
    "last-modified"
  ]) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }

  if (downloadPlan) {
    res.removeHeader("content-length");
    res.removeHeader("content-range");
    if (downloadPlan.contentLengthHeader) {
      res.setHeader("content-length", downloadPlan.contentLengthHeader);
    }
    if (downloadPlan.contentRangeHeader) {
      res.setHeader("content-range", downloadPlan.contentRangeHeader);
    }
  }

  const ct = upstreamCt.toLowerCase();
  if (
    !ct ||
    ct.includes("octet-stream") ||
    (isSubtitlePath && ct.includes("text/plain")) ||
    (ct.startsWith("image/") && (/movielink/i.test(targetUrl) || isHlsSegment))
  ) {
    res.setHeader(
      "content-type",
      isSubtitlePath
        ? "text/vtt; charset=utf-8"
        : isHlsSegment
          ? (clientRange ? "video/mp4" : "video/mp2t")
          : "video/mp4"
    );
  }
  if (!upstream.headers.get("accept-ranges")) {
    res.setHeader("accept-ranges", "bytes");
  }
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-expose-headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag");
  res.setHeader("x-accel-buffering", "no");
  if (forceDownload) {
    const etagSize = downloadPlan?.totalSize || rangeInfo?.total || expectedSize || 0;
    const etagSeed = String(streamOpts?.stableEtagKey || `${customFilename}|${etagSize}`);
    const syntheticEtag = `"msbd-${createHash("sha1").update(etagSeed).digest("hex").slice(0, 16)}"`;
    res.setHeader("etag", syntheticEtag);
    res.setHeader("content-disposition", buildDownloadDisposition(customFilename));
    res.setHeader("cache-control", "private, no-store");
  } else {
    res.setHeader("vary", "Range");
    res.setHeader(
      "cache-control",
      isHlsSegment
        ? "public, max-age=3600, s-maxage=21600, stale-while-revalidate=3600, no-transform"
        : "private, max-age=300, no-transform"
    );
  }
  res.setHeader("x-content-type-options", "nosniff");
  res.status(downloadPlan ? downloadPlan.responseStatus : upstream.status);

  if (req.method === "HEAD" || !upstream.body) {
    return res.end();
  }

  if (!forceDownload) {
    if (prefetched?.reader) {
      const reader = prefetched.reader;
      try {
        if (prefetched.firstChunk && prefetched.firstChunk.byteLength > 0) {
          await writeChunkWithBackpressure(res, prefetched.firstChunk, abortController.signal);
        }
        if (!prefetched.done) {
          while (!abortController.signal.aborted && !res.destroyed && !res.writableEnded) {
            const { done, value } = await readChunkWithTimeout(reader, 45000, abortController.signal);
            if (done) break;
            if (value && value.byteLength > 0) {
              await writeChunkWithBackpressure(res, value, abortController.signal);
            }
          }
        }
        if (!res.writableEnded && !res.destroyed) res.end();
      } catch {
        try { await reader.cancel(); } catch {}
        if (!res.writableEnded && !res.destroyed) res.end();
      } finally {
        try { reader.releaseLock(); } catch {}
      }
      return;
    }
    const nodeStream = Readable.fromWeb(upstream.body);
    const cleanupStream = () => {
      if (!res.writableFinished) {
        abortController.abort();
        try {
          nodeStream.destroy();
        } catch {}
      }
    };
    res.on("close", cleanupStream);
    res.on("error", cleanupStream);
    nodeStream.on("error", () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    nodeStream.pipe(res);
    return;
  }

  // Full download mode: sequential bounded upstream windows + transparent Range retry so partial/incomplete streams never mark complete
  const startOffset = downloadPlan ? downloadPlan.startOffset : (rangeInfo ? rangeInfo.start : 0);
  const expectedLength = downloadPlan
    ? downloadPlan.expectedClientBytes
    : (rangeInfo ? rangeInfo.length : (Number.isFinite(initialContentLength) && initialContentLength > 0 ? initialContentLength : 0));
  const targetEndByte = downloadPlan
    ? downloadPlan.targetEndByte
    : (rangeInfo ? rangeInfo.end : (expectedLength > 0 ? expectedLength - 1 : null));
  const authoritativeTotalSize = downloadPlan?.totalSize || rangeInfo?.total || 0;

  let bytesSent = 0;
  let currentUpstream = upstream;
  let initialPrefetched = prefetched;
  let skipInitialBytes = downloadPlan?.skipInitialBytes || 0;
  let currentPassWasBounded206 = Boolean(
    upstream.status === 206 &&
    ((rangeInfo && (targetEndByte == null || rangeInfo.end < targetEndByte)) || initialUpstreamReqEnd != null)
  );
  let currentPassRequestedLen = initialUpstreamReqEnd != null
    ? (initialUpstreamReqEnd - startOffset + 1)
    : (rangeInfo?.length || 0);
  let consecutiveFailures = 0;
  let consecutiveZeroReads = 0;
  let totalRetries = 0;
  let refreshAttempts = 0;
  const MAX_CONSECUTIVE_FAILURES = 15;
  const MAX_TOTAL_RETRIES = 240;
  const MAX_REFRESH_ATTEMPTS = 16;
  const refreshTargetUrl = typeof streamOpts?.refreshTargetUrl === "function" ? streamOpts.refreshTargetUrl : null;

  const tryRefreshMidStream = async (offset, reason) => {
    if (!refreshTargetUrl || refreshAttempts >= MAX_REFRESH_ATTEMPTS) return false;
    refreshAttempts++;
    try {
      const refreshed = await refreshTargetUrl({
        expectedSize: authoritativeTotalSize || expectedSize,
        offset,
        reason
      });
      if (refreshed?.targetUrl) {
        targetUrl = refreshed.targetUrl;
        const nextHdrs = new Headers({
          "User-Agent": MOVIEBOX_UA,
          Accept: req.get("accept") || "*/*",
          ...(refreshed.extraHeaders || extraHeaders || {})
        });
        activeHeaders = nextHdrs;
        return true;
      }
    } catch {}
    return false;
  };

  while (!abortController.signal.aborted && !res.destroyed && !res.writableEnded) {
    let streamBroken = false;
    let bytesInPass = 0;
    if (initialPrefetched || (currentUpstream && currentUpstream.body)) {
      let reader = null;
      try {
        reader = initialPrefetched?.reader || currentUpstream.body.getReader();
        const consumeChunk = async chunkBuf => {
          if (!chunkBuf || chunkBuf.byteLength === 0) return false;
          let slice = chunkBuf;
          if (skipInitialBytes > 0) {
            if (skipInitialBytes >= slice.byteLength) {
              skipInitialBytes -= slice.byteLength;
              return false;
            }
            slice = slice.subarray(skipInitialBytes);
            skipInitialBytes = 0;
          }
          if (expectedLength > 0 && bytesSent + slice.byteLength > expectedLength) {
            slice = slice.subarray(0, expectedLength - bytesSent);
          }
          if (slice.byteLength > 0) {
            await writeChunkWithBackpressure(res, slice, abortController.signal);
            bytesSent += slice.byteLength;
            bytesInPass += slice.byteLength;
            consecutiveFailures = 0;
            consecutiveZeroReads = 0;
          }
          return expectedLength > 0 && bytesSent >= expectedLength;
        };

        let stopEarly = false;
        if (initialPrefetched) {
          const fc = initialPrefetched.firstChunk;
          const fDone = initialPrefetched.done;
          initialPrefetched = null;
          if (fc) stopEarly = await consumeChunk(fc);
          if (fDone) stopEarly = true;
        }
        while (!stopEarly && !abortController.signal.aborted) {
          const { done, value } = await readChunkWithTimeout(reader, 45000, abortController.signal);
          if (done) break;
          stopEarly = await consumeChunk(value);
        }
      } catch (err) {
        initialPrefetched = null;
        streamBroken = true;
        try {
          await reader?.cancel();
        } catch {}
        if (abortController.signal.aborted || res.destroyed || res.writableEnded) {
          return;
        }
        console.warn(
          `[cinepulse-media stream interrupted at ${bytesSent}/${expectedLength || "?"}]`,
          err?.name || "",
          err?.message || ""
        );
      } finally {
        try {
          reader?.releaseLock();
        } catch {}
        currentUpstream = null;
      }
    } else {
      streamBroken = true;
    }

    if (abortController.signal.aborted || res.destroyed || res.writableEnded) {
      return;
    }

    if (expectedLength > 0) {
      if (bytesSent >= expectedLength) {
        return res.end();
      }
    } else if (!streamBroken) {
      if (!currentPassWasBounded206) {
        return res.end();
      }
      if (bytesInPass === 0) {
        consecutiveZeroReads++;
        if (consecutiveZeroReads >= 2 && bytesSent > 0) {
          return res.end();
        }
      } else {
        consecutiveZeroReads = 0;
      }
    }

    const isPlannedNextWindow =
      !streamBroken &&
      bytesInPass > 0 &&
      (expectedLength > 0 || currentPassWasBounded206);

    if (isPlannedNextWindow) {
      consecutiveFailures = 0;
    } else {
      consecutiveFailures = bytesInPass === 0 ? consecutiveFailures + 1 : 1;
      totalRetries++;
      if (consecutiveFailures >= 3 && refreshTargetUrl) {
        await tryRefreshMidStream(startOffset + bytesSent, "consecutive-failures");
      }
      if (consecutiveFailures > MAX_CONSECUTIVE_FAILURES || totalRetries > MAX_TOTAL_RETRIES) {
        console.error(`[cinepulse-media gave up after ${totalRetries} retries (${consecutiveFailures} consecutive) at ${bytesSent}/${expectedLength}]`);
        return res.destroy();
      }
      const delayMs = Math.min(8000, 650 * consecutiveFailures);
      await new Promise(r => setTimeout(r, delayMs));
      if (abortController.signal.aborted || res.destroyed || res.writableEnded) {
        return;
      }
    }

    const nextByte = startOffset + bytesSent;
    const winEnd = targetEndByte != null
      ? Math.min(targetEndByte, nextByte + DOWNLOAD_WINDOW_BYTES - 1)
      : (nextByte + DOWNLOAD_WINDOW_BYTES - 1);
    const resumeHeaders = new Headers(activeHeaders);
    resumeHeaders.delete("if-range");
    resumeHeaders.set("range", `bytes=${nextByte}-${winEnd}`);
    currentPassRequestedLen = winEnd - nextByte + 1;

    try {
      const resumed = await fetchUpstreamMedia(
        targetUrl,
        "GET",
        resumeHeaders,
        abortController.signal,
        2,
        30000
      );
      if (resumed.upstream.status === 416 && expectedLength === 0 && currentPassWasBounded206 && bytesSent > 0) {
        try { await resumed.upstream.body?.cancel(); } catch {}
        return res.end();
      }
      if (
        resumed.upstream.status === 401 ||
        resumed.upstream.status === 403 ||
        resumed.upstream.status === 404 ||
        resumed.upstream.status === 410
      ) {
        try { await resumed.upstream.body?.cancel(); } catch {}
        await tryRefreshMidStream(nextByte, `http-${resumed.upstream.status}`);
        continue;
      }
      if (
        (!resumed.upstream.ok && resumed.upstream.status !== 206) ||
        isNonVideoPayloadHeaders({
          contentType: resumed.upstream.headers.get("content-type") || "",
          status: resumed.upstream.status,
          isHlsSegment,
          isSubtitle: isSubtitlePath
        })
      ) {
        if (resumed.upstream.status === 429) {
          const waitMs = parseRetryAfterMs(resumed.upstream.headers, 2000);
          await new Promise(r => setTimeout(r, waitMs));
        }
        try {
          await resumed.upstream.body?.cancel();
        } catch {}
        continue;
      }

      const resumedRange = parseContentRangeInfo(resumed.upstream.headers.get("content-range"));
      if (authoritativeTotalSize > 0 && resumedRange?.total > 0 && Math.abs(resumedRange.total - authoritativeTotalSize) > 4096) {
        try { await resumed.upstream.body?.cancel(); } catch {}
        console.error(`[cinepulse-media aborted mid-stream: upstream total size changed ${authoritativeTotalSize} -> ${resumedRange.total}]`);
        await tryRefreshMidStream(nextByte, "size-mismatch");
        continue;
      }

      if (nextByte > 0) {
        if (resumed.upstream.status === 206 && resumedRange && resumedRange.start <= nextByte && resumedRange.end >= nextByte) {
          skipInitialBytes = nextByte - resumedRange.start;
        } else if (resumed.upstream.status === 200 && nextByte <= 16 * 1024 * 1024) {
          skipInitialBytes = nextByte;
        } else {
          try {
            await resumed.upstream.body?.cancel();
          } catch {}
          if (resumed.upstream.status === 200 && nextByte > 16 * 1024 * 1024) {
            await tryRefreshMidStream(nextByte, "range-ignored-midstream");
          }
          continue;
        }
      } else {
        skipInitialBytes = 0;
      }

      currentPassWasBounded206 = Boolean(
        resumed.upstream.status === 206 &&
        (!resumedRange || targetEndByte == null || resumedRange.end < targetEndByte)
      );
      currentUpstream = resumed.upstream;
      activeHeaders = resumed.usedHeaders;
    } catch (resumeErr) {
      if (abortController.signal.aborted) return;
      console.warn("[cinepulse-media resume fetch error]", resumeErr?.message || resumeErr);
    }
  }
}

app.all("/api/cinepulse-media", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).set("Allow", "GET, HEAD").send("Method not allowed");
  }

  const rawFname = Array.isArray(req.query.filename) ? req.query.filename[0] : req.query.filename;
  const customFilename = String(rawFname || "");
  const forceDownload = req.query.download === "1";
  const dataSaver = req.query.saver === "1";
  const mbToken = String(Array.isArray(req.query.mb) ? req.query.mb[0] : (req.query.mb || ""));
  const canFallbackToCf = hasConfiguredCfRelay() && getEligibleRelayBases(req).length > 0 && !isCloudflareStrictOnly();

  if (isCloudflareStrictOnly() && shouldUseCfRelay(req)) {
    if (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: forceDownload ? 0 : 30000, onlySuccess: !isCloudflareStrictOnly() })) return;
    if (isCloudflareStrictOnly()) {
      return res.status(502).type("text/plain").send("Media upstream unavailable");
    }
  }

  if (mbToken) {
    const targetUrl = verifyMediaToken(mbToken);
    if (!targetUrl) {
      if (canFallbackToCf && (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: forceDownload ? 0 : 30000, onlySuccess: true }))) return;
      return res.status(400).type("text/plain").send("Invalid or expired media token");
    }
    try {
      return await proxyMediaStream(
        req,
        res,
        targetUrl,
        { Referer: MOVIEBOX_PLAYER_REFERER },
        forceDownload,
        customFilename,
        { dataSaver, throwOnInvalid: canFallbackToCf }
      );
    } catch (error) {
      if (!res.headersSent && canFallbackToCf && (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: forceDownload ? 0 : 30000, onlySuccess: true }))) return;
      console.error("[cinepulse-media upstream error]", error?.name, error?.message, error?.cause?.code || "");
      if (!res.headersSent) {
        return res.status(502).type("text/plain").send(
          error?.name === "TimeoutError" ? "Media upstream timed out" : "Media upstream unavailable"
        );
      }
      return;
    }
  }

  const apiKey = process.env.CINEPULSE_API_KEY;
  const cpUpstream = getCinePulseUpstream();
  const rawToken = Array.isArray(req.query.t) ? req.query.t[0] : req.query.t;
  const token = String(rawToken || "").trim();
  if (!apiKey || !cpUpstream || !/^cp1[A-Za-z0-9._~-]{8,2048}$/.test(token)) {
    if (canFallbackToCf && /^cp1[A-Za-z0-9._~-]{8,2048}$/.test(token)) {
      if (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: forceDownload ? 0 : 30000, onlySuccess: true })) return;
    }
    return res.status(400).type("text/plain").send("Invalid or missing media token");
  }
  try {
    return await proxyMediaStream(
      req,
      res,
      `${cpUpstream}/api/mb-stream.mp4?t=${encodeURIComponent(token)}`,
      { "x-api-key": apiKey },
      forceDownload,
      customFilename,
      { dataSaver, throwOnInvalid: canFallbackToCf }
    );
  } catch (error) {
    if (!res.headersSent && canFallbackToCf && (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: forceDownload ? 0 : 30000, onlySuccess: true }))) return;
    console.error("[cinepulse-media fallback error]", error?.name, error?.message);
    if (!res.headersSent) {
      return res.status(502).type("text/plain").send(
        error?.name === "TimeoutError" ? "Media upstream timed out" : "Media upstream unavailable"
      );
    }
  }
});

// === MovieLinkBD & Cineverse API Endpoints ===

app.get("/api/categories", async (req, res) => {
  if (shouldUseCfRelay(req)) {
    if (await relayJsonToExpress(req, res, req.originalUrl, 300)) return;
    if (isCloudflareStrictOnly()) {
      return res.status(502).json({ ok: false, error: "Categories unavailable" });
    }
  }
  try {
    const data = await getMlbdCategories();
    if ((!Array.isArray(data?.categories) || !data.categories.length) && hasConfiguredCfRelay()) {
      if (await relayJsonToExpress(req, res, req.originalUrl, 300)) {
        markCfAutoPreferredIfConfigured();
        return;
      }
    }
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=900, stale-while-revalidate=1800");
    return res.json(data);
  } catch (err) {
    if (hasConfiguredCfRelay() && (await relayJsonToExpress(req, res, req.originalUrl, 300))) {
      markCfAutoPreferredIfConfigured();
      return;
    }
    return res.status(502).json({ ok: false, error: err?.message || "Categories unavailable" });
  }
});

app.get("/api/health", (_req, res) => {
  const cfCfg = getCloudflareRelayConfig();
  res.setHeader("Cache-Control", "no-store");
  return res.json({
    ok: true,
    service: "MovieStream BD",
    provider: "CinePulse",
    buildVersion: BUILD_VERSION,
    startedAt: SERVER_STARTED_AT,
    runtimeMode: IS_PORT_NUMBER ? "port" : "cpanel-socket",
    apiKeyConfigured: isCinePulseConfigured(),
    mlbdProxyConfigured: Boolean(getConfiguredMlbdProxyUrl()),
    cloudflareRelayConfigured: cfCfg.configured,
    cloudflareRelayMode: cfCfg.mode,
    cloudflareRelayAutoPreferred: cfCfg.autoPreferred,
    cloudflareRelayOrigins: cfCfg.bases.map(u => {
      try { return new URL(u).hostname; } catch { return u; }
    }),
    activeMlbdMirror: getActiveMlbdReferer(),
    checkedAt: new Date().toISOString()
  });
});

app.get("/api/app-download-config", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const normalizedCustomUrl = normalizeCustomApkUrl(process.env.ANDROID_APK_URL || "");

  let meta = null;
  try {
    meta = await getLatestGithubApkMeta();
  } catch {}
  const cachedSummary = getCachedApkSummary();
  const hasApk = Boolean(normalizedCustomUrl || meta?.available || cachedSummary?.sizeBytes);
  const apkSource = normalizedCustomUrl ? "custom" : (meta?.source || cachedSummary?.source || "github-actions");
  const matchingCache =
    cachedSummary &&
    cachedSummary.source === apkSource &&
    (!meta?.runId || cachedSummary.runId === meta.runId)
      ? cachedSummary
      : null;
  const apkFileName = meta?.fileName || matchingCache?.fileName || DEFAULT_APK_FILENAME;
  const apkUrl = hasApk ? `/api/download-apk/${encodeURIComponent(apkFileName)}` : "";

  return res.json({
    ok: true,
    appName: "MovieStream BD",
    version: BUILD_VERSION,
    apkUrl,
    apkDirectUrl: normalizedCustomUrl || undefined,
    apkFileName,
    apkSizeBytes: matchingCache?.sizeBytes || meta?.sizeBytes || 0,
    apkBuildNumber: meta?.buildNumber || matchingCache?.buildNumber || "",
    apkUpdatedAt: meta?.updatedAt || matchingCache?.updatedAt || "",
    apkSource,
    apkRunUrl: meta?.htmlUrl || "",
    liveSync: true,
    offlineSupported: true
  });
});

app.get(["/api/download-apk", "/api/download-apk/:file"], async (req, res) => {
  try {
    const normalizedCustomUrl = normalizeCustomApkUrl(process.env.ANDROID_APK_URL || "");
    const apk = await getResolvedGithubApkBinary();
    if (!apk?.buffer?.length) {
      if (normalizedCustomUrl) {
        return res.redirect(302, normalizedCustomUrl);
      }
      return res.status(503).json({ ok: false, error: "Android APK is temporarily unavailable. Please try again shortly." });
    }

    const total = apk.buffer.length;
    const rawName = String(apk.fileName || DEFAULT_APK_FILENAME).split(/[\\/]/).pop() || DEFAULT_APK_FILENAME;
    const cleanedName = rawName.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const safeFileName = /\.apk$/i.test(cleanedName) ? cleanedName : DEFAULT_APK_FILENAME;
    const etag = `"apk-${apk.runId || "latest"}-${total}"`;

    res.setHeader("Content-Type", "application/vnd.android.package-archive");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFileName}"; filename*=UTF-8''${encodeURIComponent(safeFileName)}`);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("ETag", etag);
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (req.get("if-none-match") === etag) {
      return res.status(304).end();
    }

    const rangeHeader = String(req.get("range") || "").trim();
    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
      if (m) {
        let start = m[1] ? Number(m[1]) : 0;
        let end = m[2] ? Number(m[2]) : total - 1;
        if (!m[1] && m[2]) {
          const suffix = Number(m[2]);
          start = Math.max(0, total - suffix);
          end = total - 1;
        }
        if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < total) {
          const chunk = apk.buffer.subarray(start, end + 1);
          res.status(206);
          res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
          res.setHeader("Content-Length", String(chunk.length));
          return res.end(req.method === "HEAD" ? undefined : chunk);
        }
        res.setHeader("Content-Range", `bytes */${total}`);
        return res.status(416).end();
      }
    }

    res.setHeader("Content-Length", String(total));
    return res.end(req.method === "HEAD" ? undefined : apk.buffer);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Failed to fetch Android APK" });
  }
});


app.get("/api/cinepulse-health", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const checkedAt = new Date().toISOString();

  if (!isCinePulseConfigured()) {
    return res.status(503).json({
      ok: false,
      configured: false,
      status: { ok: false, errorCode: "API_KEY_MISSING" },
      movielinkbd: { ok: false, hasData: false, itemCount: 0 },
      checkedAt
    });
  }

  try {
    const [statusCheck, homeCheck] = await Promise.all([
      fetchCinePulseApi("status", {}, { timeoutMs: 9000 }),
      fetchCinePulseApi("home", { source: "movielinkbd", lang: "en" }, { timeoutMs: 12000 })
    ]);

    const homeRoot = homeCheck?.data?.separated?.movielinkbd || homeCheck?.data?.movielinkbd || homeCheck?.data || {};
    const sections = [
      ...(Array.isArray(homeRoot.mlbdSections) ? homeRoot.mlbdSections : []),
      ...(Array.isArray(homeRoot.sections) ? homeRoot.sections : [])
    ];
    const sectionItemCount = sections.reduce(
      (sum, section) => sum + (Array.isArray(section?.items) ? section.items.length : 0),
      0
    );
    const itemCount = Math.max(
      sectionItemCount,
      Array.isArray(homeRoot.items) ? homeRoot.items.length : 0,
      Array.isArray(homeRoot.latestUploads) ? homeRoot.latestUploads.length : 0,
      Array.isArray(homeRoot.mlbdLatest) ? homeRoot.mlbdLatest.length : 0,
      Array.isArray(homeRoot.trending) ? homeRoot.trending.length : 0
    );
    const hasData = Boolean(homeCheck?.ok && itemCount > 0);

    return res.status(200).json({
      ok: Boolean(statusCheck?.ok && homeCheck?.ok && hasData),
      configured: true,
      upstream: getCinePulseUpstream() || null,
      status: {
        ok: Boolean(statusCheck?.ok),
        httpStatus: Number(statusCheck?.status || 0),
        errorCode: statusCheck?.errorCode || null,
        isAuthError: Boolean(statusCheck?.isAuthError),
        isCloudflareBlock: Boolean(statusCheck?.isCloudflareBlock)
      },
      movielinkbd: {
        ok: Boolean(homeCheck?.ok),
        hasData,
        httpStatus: Number(homeCheck?.status || 0),
        errorCode: homeCheck?.errorCode || null,
        isAuthError: Boolean(homeCheck?.isAuthError),
        isCloudflareBlock: Boolean(homeCheck?.isCloudflareBlock),
        sectionCount: sections.length,
        itemCount,
        activeMirror: String(homeRoot.activeMirror || "CinePulse Gateway")
      },
      checkedAt
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      configured: true,
      error: err?.name === "TimeoutError" ? "CinePulse health check timed out" : "CinePulse health check failed",
      checkedAt
    });
  }
});

app.all("/api/cinepulse/v1/*", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const rawRoute = String(req.params[0] || "").replace(/^\/+|\/+$/g, "");
  const route = normalizeCinePulseRoute(rawRoute);
  if (!route) {
    return res.status(404).json({ ok: false, error: `Unknown CinePulse endpoint: /api/v1/${rawRoute}` });
  }
  const incomingUrl = new URL(req.originalUrl, getBaseUrl(req));
  const cpRes = await fetchCinePulseApi(route, incomingUrl.searchParams, {
    accept: req.get("accept") || "application/json",
    timeoutMs: 18000
  });
  const isErrorResp = !cpRes.ok || !cpRes.data;
  res.setHeader("Cache-Control", (route === "stream" || isErrorResp) ? "no-store" : "public, max-age=60");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!cpRes.data) {
    return res.status(cpRes.status || 502).json({
      ok: false,
      errorCode: cpRes.errorCode || "UPSTREAM_ERROR",
      isCloudflareBlock: Boolean(cpRes.isCloudflareBlock),
      isAuthError: Boolean(cpRes.isAuthError),
      error: cpRes.error || "CinePulse upstream error"
    });
  }
  return res.status(cpRes.status || 200).json(normalizeCinePulsePayload(route, cpRes.data));
});

app.get("/api/server-health", async (req, res) => {
  if (shouldUseCfRelay(req)) {
    if (await relayJsonToExpress(req, res, req.originalUrl, 0)) return;
    if (isCloudflareStrictOnly()) {
      return res.status(502).json({ ok: false, error: "Server health check failed" });
    }
  }
  try {
    const bypassCache = req.query?.refresh === "1" || req.query?.nocache === "1";
    const data = await getMlbdServerHealth({ bypassCache });
    res.setHeader("Cache-Control", "no-store");
    return res.json(data);
  } catch (err) {
    if (await relayJsonToExpress(req, res, req.originalUrl, 0)) return;
    return res.status(502).json({ ok: false, error: err?.message || "Server health check failed" });
  }
});

// === 1. User Movie Requests & Broken Link Reports ===
const liveJsonParser = express.json({ limit: "32kb" });

app.get("/api/requests", (req, res) => {
  setApiNoEdgeCache(res, 0);
  return res.json({
    ok: true,
    requests: liveFeatures.listRequests(req.query?.limit || 50)
  });
});

app.post("/api/requests", liveJsonParser, (req, res) => {
  setApiNoEdgeCache(res, 0);
  const out = liveFeatures.createRequest(req.body || {});
  return res.status(out.status || (out.ok ? 201 : 400)).json(out);
});

// === 2. Live Notifications Bell & Feed ===
app.get("/api/notifications", (req, res) => {
  setApiNoEdgeCache(res, 0);
  const notifications = liveFeatures.buildNotifications(mergedHomeCache?.payload);
  return res.json({
    ok: true,
    notifications,
    syncStatus: liveFeatures.getSyncStatus()
  });
});

app.post("/api/notifications/broadcast", liveJsonParser, (req, res) => {
  setApiNoEdgeCache(res, 0);
  const out = liveFeatures.addBroadcastNotification(req.body || {});
  return res.status(out.status || (out.ok ? 201 : 400)).json(out);
});

// === 3. Real-Time Auto-Sync & Live SSE Updates ===
app.get("/api/v1/events", (req, res) => {
  liveFeatures.registerSseClient(req, res);
});

app.get("/api/v1/sync-status", (_req, res) => {
  setApiNoEdgeCache(res, 0);
  return res.json({ ok: true, ...liveFeatures.getSyncStatus() });
});

app.all("/api/v1/sync", async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  setApiNoEdgeCache(res, 0);
  if (liveFeatures.syncState.syncing) {
    return res.json({ ok: true, skipped: true, reason: "Sync already in progress", ...liveFeatures.getSyncStatus() });
  }
  liveFeatures.syncState.syncing = true;
  try {
    const fresh = mergedHomeInFlight
      ? await mergedHomeInFlight
      : await (mergedHomeInFlight = buildMergedHomePayload(new URLSearchParams())
          .then(r => {
            if (homeCompletenessScore(r?.payload) >= homeCompletenessScore(mergedHomeCache?.payload) || !hasCachedHomeContent(mergedHomeCache)) {
              mergedHomeCache = r;
            }
            return r;
          })
          .finally(() => {
            mergedHomeInFlight = null;
          }));
    const delta = liveFeatures.recordHomeSnapshotForSync(fresh?.payload, {
      broadcastIfNew: liveFeatures.syncState.syncCount > 0
    });
    return res.json({
      ok: true,
      addedCount: delta.newItems.length,
      newItems: delta.newItems.slice(0, 10),
      ...liveFeatures.getSyncStatus()
    });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Sync failed", ...liveFeatures.getSyncStatus() });
  } finally {
    liveFeatures.syncState.syncing = false;
  }
});

// === 4. iOS Safari MKV-to-HLS Live Transcoder ===
const handleSafeIosHls = async (req, res) => {
  try {
    await liveFeatures.handleIosHlsRequest(req, res);
  } catch (err) {
    console.error("[ios-hls route error]", err?.message || err);
    if (!res.headersSent) {
      res.status(502).type("text/plain").send("HLS proxy error");
    } else if (!res.writableEnded) {
      try { res.end(); } catch {}
    }
  }
};
app.options("/api/ios-hls/:token/:file", handleSafeIosHls);
app.get("/api/ios-hls/:token/:file", handleSafeIosHls);
app.head("/api/ios-hls/:token/:file", handleSafeIosHls);

// === 5. Embedded MKV Subtitle Extractor ===
app.get("/api/subtitles/extract", async (req, res) => {
  setApiNoEdgeCache(res, 0);
  const rawUrl = String(req.query?.url || req.query?.t || "").trim();
  if (!rawUrl) {
    return res.status(400).json({ ok: false, error: "Missing url parameter" });
  }
  const out = await liveFeatures.extractMkvSubtitles({
    url: rawUrl,
    mode: String(req.query?.mode || "probe"),
    start: req.query?.start || 0
  });
  if (String(req.query?.format || "").toLowerCase() === "vtt" && out.ok) {
    res.setHeader("Content-Type", "text/vtt; charset=utf-8");
    return res.status(200).send(out.vtt);
  }
  return res.status(out.status || (out.ok ? 200 : 400)).json(out);
});

function isAdultCatalogItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.isAdult === true) return true;
  const hay = `${item.title || ""} ${item.genre || ""} ${item.category || ""} ${item.platform || ""}`;
  return /\b(?:adult|erotic|18\+|xxx|porn|softcore|vivamax)\b/i.test(hay) || /^(?:hot|midnight)$/i.test(String(item.genre || "").trim());
}

function matchesSearchType(item, rawTypeParam) {
  const rawTypes = String(rawTypeParam || "0")
    .split(",")
    .map(n => Number(n.trim()))
    .filter(n => Number.isFinite(n) && n > 0);
  if (!rawTypes.length) return true;
  const st = Number(item?.subjectType || (item?.isSeries ? 2 : 1));
  if (rawTypes.includes(st)) return true;
  if (rawTypes.includes(6) && (item?.isAnime === true || /\banime\b|animation/i.test(`${item?.genre || ""} ${item?.typeBadge || ""} ${item?.title || ""}`))) return true;
  if (rawTypes.includes(2) && (item?.isSeries || item?.type === "series" || /series|drama|show/i.test(String(item?.typeBadge || "")))) return true;
  if (rawTypes.includes(1) && !item?.isSeries && item?.type !== "series" && !item?.isAnime) return true;
  if (rawTypes.includes(7) && /short/i.test(`${item?.typeBadge || ""} ${item?.genre || ""}`)) return true;
  return false;
}

async function fetchImdbSuggestTitles(q) {
  const clean = String(q || "").trim();
  const firstMatch = clean.toLowerCase().match(/[a-z0-9]/);
  if (clean.length < 2 || !firstMatch) return [];
  try {
    const res = await fetch(
      `https://v3.sg.media-imdb.com/suggestion/${encodeURIComponent(firstMatch[0])}/${encodeURIComponent(clean.toLowerCase())}.json`,
      {
        headers: { "User-Agent": MOVIEBOX_UA },
        signal: AbortSignal.timeout(2200)
      }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.d) ? data.d : [];
    const validQid = new Set(["movie", "tvSeries", "tvMiniSeries", "tvMovie", "video"]);
    return list
      .filter(e => e?.l && (!e.qid || validQid.has(e.qid)))
      .map(e => String(e.l).trim())
      .slice(0, 10);
  } catch {
    return [];
  }
}

function isCategorySearchQuery(q) {
  return /\b(hindi|dubbed|bollywood|bangla|bengali|natok|dhallywood|korean|k-?drama|kdrama|chinese|c-?drama|cdrama|turkish|japanese|pakistani|urdu|hollywood|english|south\s*indian|tamil|telugu|malayalam|punjabi|anime|cartoon|action|comedy|horror|thriller|romance|fantasy|adventure|crime|mystery|sci-?fi|scifi|netflix|prime\s*video|disney|hoichoi|zee5|adult|erotic|18\+|vivamax)\b/i.test(String(q || ""));
}

const SEARCH_CATEGORY_ALIASES = [
  { re: /\b(?:natok|bangla\s*natok)\b/i, hayRe: /\b(?:natok|bangla|bengali|bangladesh)\b/i, extraTerms: ["bangla", "bengali", "bangladesh"], boost: 55, preferSeries: true },
  { re: /\b(?:bangla|bengali|dhallywood)\b/i, hayRe: /\b(?:bangla|bengali|bangladesh|dhallywood|kolkata)\b/i, extraTerms: ["bengali", "bangla", "bangladesh"], boost: 45 },
  { re: /\bbollywood\b/i, hayRe: /\b(?:bollywood|hindi|india)\b/i, extraTerms: ["hindi", "india"], boost: 40 },
  { re: /\bhollywood\b/i, hayRe: /\b(?:hollywood|english|united\s*states|usa)\b/i, extraTerms: ["english", "united states"], boost: 35 },
  { re: /\b(?:kdrama|k-?drama)\b/i, hayRe: /\b(?:korean|korea|k-?drama|kdrama)\b/i, extraTerms: ["korean", "korea"], boost: 40, preferSeries: true },
  { re: /\b(?:cdrama|c-?drama)\b/i, hayRe: /\b(?:chinese|china|c-?drama|cdrama)\b/i, extraTerms: ["chinese", "china"], boost: 40, preferSeries: true },
  { re: /\b(?:tollywood|kollywood|south\s*indian)\b/i, hayRe: /\b(?:south\s*indian|tamil|telugu|malayalam|kannada|india)\b/i, extraTerms: ["tamil", "telugu", "malayalam", "india"], boost: 45 },
  { re: /\bcartoon\b/i, hayRe: /\b(?:anime|animation|cartoon|kids)\b/i, extraTerms: ["animation", "anime"], boost: 35 }
];

function scoreMergedSearchItem(item, q) {
  if (!item || isNigerianContent(item)) return 0;
  const lower = String(q || "").trim().toLowerCase();
  if (!lower) return 10;
  const hay = `${item?.title || ""} ${item?.genre || ""} ${item?.language || ""} ${item?.country || ""} ${item?.countryName || ""} ${item?.typeBadge || ""} ${item?.platform || ""}`.toLowerCase();
  const qVariants = [...expandSearchQueryVariants(lower)];
  const matchedRules = SEARCH_CATEGORY_ALIASES.filter(r => r.re.test(lower));
  for (const r of matchedRules) {
    for (const term of r.extraTerms) {
      if (!qVariants.includes(term)) qVariants.push(term);
    }
  }
  const allowBroad = isCategorySearchQuery(lower);
  let score = Math.max(...qVariants.map(qv => scoreSearchMatch(item, qv, { allowBroadMatch: allowBroad })));
  if (score <= 0) {
    for (const r of matchedRules) {
      if (r.hayRe.test(hay)) {
        score = 54;
        break;
      }
    }
  }
  if (score <= 0) return 0;

  for (const r of matchedRules) {
    if (r.hayRe.test(hay)) {
      score += r.boost;
      if (r.preferSeries && (item?.isSeries || /drama|series|natok|short/i.test(hay))) {
        score += 18;
      }
    }
  }

  // Regional & format relevance boosts
  if (/\bsouth\b/i.test(lower) && !/south\s*(africa|korea|park)/i.test(lower)) {
    if (/south\s*indian|tamil|telugu|malayalam|kannada|tollywood|kollywood/i.test(hay)) score += 75;
    if (/india/i.test(String(item?.country || ""))) score += 35;
    if (/\bvs\b/i.test(String(item?.title || ""))) score -= 60;
  }
  if (/\bmovie|movies|film\b/i.test(lower) && item?.isMovie) score += 12;
  if (/\bseries|drama\b/i.test(lower) && item?.isSeries) score += 12;

  if (item?.source !== "movielinkbd" || item?.mbSubjectId) score += 10;
  if (item?.poster || item?.previewImage) score += 6;
  const yr = Number(String(item?.year || "").match(/\b(19\d\d|20\d\d)\b/)?.[1] || 0);
  if (yr >= 2024) score += 38;
  else if (yr >= 2018) score += 28;
  else if (yr >= 2005) score += 15;
  return score;
}

app.get("/api/suggest", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const safeMode = req.query.safe === "1";
  const subjectType = String(req.query.subjectType || "0");
  if (!q) return res.json({ ok: true, query: "", items: [], suggestions: [] });
  if (shouldUseCfRelay(req)) {
    if (await relayJsonToExpress(req, res, req.originalUrl, 60)) return;
    if (isCloudflareStrictOnly()) {
      return res.status(502).json({ ok: false, error: "Suggestions unavailable" });
    }
  }
  try {
    const allowMusicSearch = /\b(?:song|songs|music|ost|pop|lyric|lyrical|remix|album|naat|bhajan|track|audio)\b/i.test(q);
    const isBanglaQuery = /\b(?:natok|bangla\s*natok|bangla|bengali|dhallywood)\b/i.test(q);
    const mbParams = new URLSearchParams({ q, page: "1", subjectType });
    if (safeMode) mbParams.set("safe", "1");
    const [mlbdRes, mbRes, imdbRes, banglaCatRes] = await Promise.allSettled([
      getMlbdSuggest(q),
      handleMovieBoxRoute("search", mbParams),
      fetchImdbSuggestTitles(q),
      isBanglaQuery ? getMlbdCatalog({ path: "/language/bangla", page: 1, fastMode: true }) : Promise.resolve(null)
    ]);
    const mlbdItems = mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.items) ? mlbdRes.value.items : [];
    const mbItems = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.items) ? mbRes.value.items : [];
    const banglaItems = banglaCatRes.status === "fulfilled" && Array.isArray(banglaCatRes.value?.items) ? banglaCatRes.value.items : [];
    const mlbdSugg = mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.suggestions) ? mlbdRes.value.suggestions : [];
    const mbSugg = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.suggestions) ? mbRes.value.suggestions : [];
    const imdbSugg = imdbRes.status === "fulfilled" && Array.isArray(imdbRes.value) ? imdbRes.value : [];

    const seen = new Set();
    const candidates = [];
    for (const item of [...mbItems, ...mlbdItems, ...banglaItems]) {
      if (!item || isNigerianContent(item)) continue;
      if (!allowMusicSearch && isMusicOrClipSubject(item)) continue;
      if (safeMode && isAdultCatalogItem(item)) continue;
      if (!matchesSearchType(item, subjectType)) continue;
      if (scoreMergedSearchItem(item, q) <= 0) continue;
      const key = item?.path || String(item?.title || "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      candidates.push(item);
    }
    candidates.sort((a, b) =>
      scoreMergedSearchItem(b, q) - scoreMergedSearchItem(a, q) ||
      (b?.fromArchive ? 0 : 1) - (a?.fromArchive ? 0 : 1) ||
      parseExactUploadMs(b) - parseExactUploadMs(a) ||
      (Number(b.views) || 0) - (Number(a.views) || 0)
    );
    const merged = candidates.slice(0, 40);
    if (!merged.length && q.length >= 2 && hasConfiguredCfRelay()) {
      if (await relayJsonToExpress(req, res, req.originalUrl, 60, 10000, d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0))) {
        markCfAutoPreferredIfConfigured();
        return;
      }
    }
    const suggestions = collectTitleSuggestions(q, {
      suggestWords: mbSugg,
      items: merged,
      extraTitles: [...mlbdSugg, ...imdbSugg],
      limit: 15
    });
    res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
    return res.json({
      ok: true,
      query: q,
      items: merged,
      suggestions
    });
  } catch (err) {
    if (hasConfiguredCfRelay() && (await relayJsonToExpress(req, res, req.originalUrl, 60))) {
      markCfAutoPreferredIfConfigured();
      return;
    }
    return res.status(502).json({ ok: false, error: err?.message || "Suggestions unavailable" });
  }
});

app.get("/api/home-feed", async (req, res) => {
  if (shouldUseCfRelay(req)) {
    if (await relayJsonToExpress(req, res, req.originalUrl, 60)) return;
    if (isCloudflareStrictOnly()) {
      return res.status(503).json({ ok: false, error: "Home feed unavailable" });
    }
  }
  try {
    const data = await getMlbdHomeFeed();
    const isCompleteLive = Boolean(data?.ok && !data?.isArchiveFallback && Array.isArray(data?.sections) && data.sections.length > 0);
    if (!isCompleteLive && hasConfiguredCfRelay()) {
      if (await relayJsonToExpress(req, res, req.originalUrl, 60)) {
        markCfAutoPreferredIfConfigured();
        return;
      }
    }
    res.setHeader("Cache-Control", isCompleteLive ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
    return res.json(data);
  } catch (err) {
    if (hasConfiguredCfRelay() && (await relayJsonToExpress(req, res, req.originalUrl, 60))) {
      markCfAutoPreferredIfConfigured();
      return;
    }
    return res.status(503).json({ ok: false, error: err?.message || "Home feed unavailable" });
  }
});

app.get("/api/catalog", async (req, res) => {
  if (shouldUseCfRelay(req)) {
    if (await relayJsonToExpress(req, res, req.originalUrl, 30)) return;
    if (isCloudflareStrictOnly()) {
      return res.status(503).json({ ok: false, error: "Catalog unavailable" });
    }
  }
  try {
    const pathParam = String(req.query.path || req.query.category || "/");
    const q = String(req.query.q || "").trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    if (q) {
      const data = await getMlbdCatalog({ path: pathParam, q, page });
      const needsLiveRelay = Boolean(
        data?.isArchiveFallback === true ||
        data?.contentSource === "archive" ||
        !Array.isArray(data?.items) ||
        !data.items.length
      );
      if (needsLiveRelay && hasConfiguredCfRelay()) {
        const cfRes = await fetchJsonFromCloudflareRelay(req.originalUrl, {
          req,
          timeoutMs: 12000,
          validate: relayData =>
            isUsableRelayJson(req.originalUrl, relayData) &&
            relayData?.isArchiveFallback !== true &&
            relayData?.contentSource !== "archive"
        });
        if (cfRes?.ok && cfRes.data) {
          markCfAutoPreferredIfConfigured();
          setApiNoEdgeCache(res, 30);
          res.setHeader("X-Content-Relay", "cloudflare-pages");
          return res.json(cfRes.data);
        }
      }
      setApiNoEdgeCache(res, data?.items?.length ? 30 : 0);
      return res.json(data);
    }
    const cacheKey = `mlbd-catalog:${pathParam.toLowerCase()}:${page}`;
    const out = await getSwrJsonCached(
      cacheKey,
      {
        freshMs: 60000,
        staleMs: 300000,
        isCacheable: d => Boolean(d?.ok && d?.isArchiveFallback !== true && d?.contentSource !== "archive" && Array.isArray(d?.items) && d.items.length > 0)
      },
      async () => {
        const data = await getMlbdCatalog({ path: pathParam, q: "", page });
        const normPath = pathParam.toLowerCase().replace(/\/page\/\d+\/?$/i, "").replace(/\/+$/, "") || "/";
        const preserveOrder = normPath === "/mostwatch/7d" || normPath === "/mostwatch" || normPath === "/popular" || normPath === "/top10" || normPath === "/top-rated";
        if (Array.isArray(data?.items)) {
          data.items = (preserveOrder ? data.items : sortCatalogNewestFirst(data.items)).map(compactCatalogCard);
        }
        const needsLiveRelay = Boolean(
          data?.isArchiveFallback === true ||
          data?.contentSource === "archive" ||
          !Array.isArray(data?.items) ||
          !data.items.length
        );
        if (needsLiveRelay && hasConfiguredCfRelay()) {
          const cfRes = await fetchJsonFromCloudflareRelay(req.originalUrl, {
            req,
            timeoutMs: 12000,
            validate: relayData =>
              isUsableRelayJson(req.originalUrl, relayData) &&
              relayData?.isArchiveFallback !== true &&
              relayData?.contentSource !== "archive"
          });
          if (cfRes?.ok && cfRes.data) {
            markCfAutoPreferredIfConfigured();
            return cfRes.data;
          }
        }
        return data;
      }
    );
    return sendPreGzipped(req, res, out, out?.payload?.items?.length ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
  } catch (err) {
    if (hasConfiguredCfRelay() && (await relayJsonToExpress(req, res, req.originalUrl, 30))) {
      markCfAutoPreferredIfConfigured();
      return;
    }
    return res.status(503).json({ ok: false, error: err?.message || "Catalog unavailable" });
  }
});

app.get("/api/details", async (req, res) => {
  const pathParam = String(req.query.path || "").trim();
  if (!pathParam) {
    return res.status(400).json({ ok: false, error: "Missing path parameter" });
  }
  if (shouldUseCfRelay(req)) {
    if (await relayJsonToExpress(req, res, req.originalUrl, 60)) return;
    if (isCloudflareStrictOnly()) {
      return res.status(503).json({ ok: false, error: "Title details unavailable" });
    }
  }
  try {
    if (pathParam.startsWith("/mb/")) {
      const mbPayload = await handleMovieBoxRoute("details", new URLSearchParams({
        path: pathParam,
        title: String(req.query.title || "")
      }));
      if ((!mbPayload?.detail || mbPayload?.detail?.hasResource === false) && hasConfiguredCfRelay()) {
        if (await relayJsonToExpress(req, res, req.originalUrl, 60)) {
          markCfAutoPreferredIfConfigured();
          return;
        }
      }
      res.setHeader("Cache-Control", mbPayload?.detail?.hasResource !== false ? "public, max-age=180, s-maxage=600, stale-while-revalidate=1200" : "no-store");
      return res.json(mbPayload);
    }
    const data = await getMlbdDetails(pathParam, String(req.query.title || ""), {
      dubLock: req.query.dubLock === "1"
    });
    if (!data?.detail?.hasResource && hasConfiguredCfRelay()) {
      if (await relayJsonToExpress(req, res, req.originalUrl, 60)) {
        markCfAutoPreferredIfConfigured();
        return;
      }
    }
    res.setHeader("Cache-Control", data?.detail?.hasResource ? "public, max-age=180, s-maxage=600, stale-while-revalidate=1200" : "no-store");
    return res.json(data);
  } catch (err) {
    if (hasConfiguredCfRelay() && (await relayJsonToExpress(req, res, req.originalUrl, 60))) {
      markCfAutoPreferredIfConfigured();
      return;
    }
    return res.status(503).json({ ok: false, error: err?.message || "Title details unavailable" });
  }
});

app.get("/api/go", async (req, res) => {
  const token = String(req.query.t || "").trim();
  const targetUrl = resolveSafeMlbdToken(token);
  if (!targetUrl || shouldUseCfRelay(req)) {
    if (await relayStreamToExpress(req, res, req.originalUrl, { redirect: "manual", timeoutMs: 12000 })) return;
    if (!targetUrl || isCloudflareStrictOnly()) {
      return res.status(targetUrl ? 502 : 400).type("text/plain").send(targetUrl ? "Download gateway unavailable" : "Invalid or expired download redirect token");
    }
  }

  let backUrl = "/";
  try {
    const ref = String(req.headers.referer || "").trim();
    if (ref) {
      const origin = getBaseUrl(req);
      const u = new URL(ref, origin);
      if (u.origin === origin) backUrl = `${u.pathname}${u.search}` || "/";
    }
  } catch {}

  const fetchHtmlWithCurlFallback = async (url, referer = "") => {
    const hdrs = {
      ...CHROME_SEC_HEADERS,
      "User-Agent": MOVIEBOX_UA,
      ...(referer ? { Referer: referer } : {})
    };
    try {
      const r = await fetch(url, { redirect: "follow", headers: hdrs, signal: AbortSignal.timeout(9000) });
      const ct = (r.headers.get("content-type") || "").toLowerCase();
      if (r.ok) {
        if (ct && !ct.includes("html") && !ct.includes("text")) {
          try { await r.body?.cancel(); } catch {}
          return { ok: true, status: r.status, url: r.url || url, html: "", ct, isMedia: true };
        }
        return { ok: true, status: r.status, url: r.url || url, html: await r.text(), ct };
      }
      try { await r.body?.cancel(); } catch {}
    } catch {}
    try {
      const cRes = await curlHttpRequest(url, { headers: hdrs, timeoutMs: 9000 });
      if (cRes?.ok && cRes.text) {
        return { ok: true, status: cRes.status || 200, url: cRes.finalUrl || url, html: cRes.text, ct: "text/html" };
      }
    } catch {}
    return { ok: false, status: 502, url, html: "", ct: "" };
  };

  const result = await resolveAndRenderMlbdGateway({
    targetUrl,
    fetchHtml: fetchHtmlWithCurlFallback,
    requestUrl: req.originalUrl,
    backUrl,
    asJson: req.query.format === "json"
  });

  res.setHeader("Referrer-Policy", "no-referrer");
  if (result.type === "redirect" && result.location) {
    res.setHeader("Cache-Control", "no-store");
    return res.redirect(result.status || 302, result.location);
  }
  if (result.type === "json") {
    res.setHeader("Cache-Control", "no-store");
    return res.status(result.status || 200).json(result.body);
  }
  if (result.type === "html") {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    return res.status(result.status || 200).type("text/html; charset=utf-8").send(result.body);
  }
  return res.status(result.status || 400).type("text/plain").send(String(result.body || "Download unavailable"));
});

const mlbdHlsPlaylistCache = new Map();
const mlbdHlsNegativeCache = new Map();
const mlbdHlsInFlight = new Map();
const MLBD_HLS_CACHE_FRESH_MS = 60000;
const MLBD_HLS_CACHE_STALE_MS = 180000;
const MLBD_HLS_NEGATIVE_TTL_MS = 25000;
const MLBD_HLS_CACHE_MAX_ENTRIES = 260;

function setMlbdHlsCache(cacheKey, body) {
  if (!cacheKey || !body) return;
  if (mlbdHlsPlaylistCache.has(cacheKey)) mlbdHlsPlaylistCache.delete(cacheKey);
  mlbdHlsPlaylistCache.set(cacheKey, { body, builtAt: Date.now() });
  while (mlbdHlsPlaylistCache.size > MLBD_HLS_CACHE_MAX_ENTRIES) {
    const oldestKey = mlbdHlsPlaylistCache.keys().next().value;
    if (!oldestKey) break;
    mlbdHlsPlaylistCache.delete(oldestKey);
  }
}

function setMlbdHlsNegative(cacheKey, status = 502, error = "HLS playlist unavailable") {
  if (!cacheKey) return;
  if (mlbdHlsNegativeCache.has(cacheKey)) mlbdHlsNegativeCache.delete(cacheKey);
  mlbdHlsNegativeCache.set(cacheKey, { status, error, at: Date.now() });
  while (mlbdHlsNegativeCache.size > 150) {
    const oldestKey = mlbdHlsNegativeCache.keys().next().value;
    if (!oldestKey) break;
    mlbdHlsNegativeCache.delete(oldestKey);
  }
}

async function fetchRawUpstreamMlbdHlsText(targetUrl, { retries = 1, timeoutMs = 15000 } = {}) {
  const hlsHeaders = {
    ...CHROME_SEC_HEADERS,
    "User-Agent": MOVIEBOX_UA,
    Referer: getActiveMlbdReferer(),
    Accept: "*/*"
  };
  let rawText = "";
  let finalUrl = targetUrl;
  let lastStatus = 0;
  let sawTimeout = false;
  let sawExplicitErrorBody = false;

  if (getConfiguredMlbdProxyUrl() && isMlbdUpstreamUrl(targetUrl)) {
    const curlRes = await curlHttpRequest(targetUrl, {
      headers: hlsHeaders,
      timeoutMs,
      useMlbdProxy: true
    });
    if (curlRes?.ok && curlRes.text) {
      return {
        ok: true,
        rawText: curlRes.text,
        finalUrl: curlRes.finalUrl || targetUrl,
        status: curlRes.status || 200
      };
    }
    if (curlRes?.status) lastStatus = curlRes.status;
  }

  for (let attempt = 0; attempt <= retries; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new DOMException("HLS fetch timeout", "TimeoutError")), timeoutMs);
    try {
      const upstream = await fetch(targetUrl, {
        method: "GET",
        headers: hlsHeaders,
        redirect: "follow",
        signal: ac.signal
      });
      clearTimeout(timer);
      lastStatus = upstream.status || 502;
      if (upstream.ok) {
        rawText = await upstream.text();
        finalUrl = upstream.url || targetUrl;
        if (rawText) {
          if (/#EXT-X-ERROR:/i.test(rawText)) {
            sawExplicitErrorBody = true;
            lastStatus = 502;
            break;
          }
          return { ok: true, rawText, finalUrl, status: lastStatus };
        }
      } else {
        if (lastStatus === 404 || lastStatus === 410 || lastStatus === 422 || lastStatus === 502) {
          try {
            const errSample = await upstream.text();
            if (/#EXT-X-ERROR:/i.test(errSample) || lastStatus === 404 || lastStatus === 410 || lastStatus === 422) {
              sawExplicitErrorBody = true;
              break;
            }
          } catch {}
        } else {
          try { await upstream.body?.cancel(); } catch {}
        }
      }
      if (attempt < retries && (lastStatus >= 500 || lastStatus === 429)) {
        await new Promise(r => setTimeout(r, 280 * (attempt + 1)));
        continue;
      }
      break;
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === "AbortError" || err?.name === "TimeoutError") {
        sawTimeout = true;
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
    }
  }

  if (!rawText && !sawExplicitErrorBody && !sawTimeout) {
    try {
      const curlRes = await curlHttpRequest(targetUrl, {
        headers: hlsHeaders,
        timeoutMs,
        useMlbdProxy: Boolean(getConfiguredMlbdProxyUrl())
      });
      if (curlRes?.ok && curlRes.text) {
        if (!/#EXT-X-ERROR:/i.test(curlRes.text)) {
          return {
            ok: true,
            rawText: curlRes.text,
            finalUrl: curlRes.finalUrl || targetUrl,
            status: curlRes.status || 200
          };
        }
        sawExplicitErrorBody = true;
        lastStatus = 502;
      } else if (curlRes?.status) {
        lastStatus = curlRes.status;
      }
    } catch {}
  }

  return {
    ok: false,
    rawText: "",
    finalUrl,
    status: lastStatus || 502,
    isTimeout: sawTimeout && !sawExplicitErrorBody && (lastStatus === 0 || lastStatus >= 500),
    isHardError: Boolean(sawExplicitErrorBody || (lastStatus >= 400 && lastStatus < 500))
  };
}

async function fetchPreparedMlbdHlsPlaylist(targetUrl, { timeoutMs = 15000, subTimeoutMs = 3600, maxRetries = 1 } = {}) {
  if (!targetUrl) return { ok: false, status: 400, isHardError: true, error: "Missing target URL" };
  const now = Date.now();
  const cached = mlbdHlsPlaylistCache.get(targetUrl);
  if (cached && now - cached.builtAt < MLBD_HLS_CACHE_FRESH_MS) {
    mlbdHlsPlaylistCache.delete(targetUrl);
    mlbdHlsPlaylistCache.set(targetUrl, cached);
    return { ok: true, status: 200, body: cached.body, fromCache: true };
  }
  const neg = mlbdHlsNegativeCache.get(targetUrl);
  if (neg && now - neg.at < MLBD_HLS_NEGATIVE_TTL_MS) {
    return { ok: false, status: neg.status, isHardError: true, error: neg.error };
  }
  if (mlbdHlsInFlight.has(targetUrl)) {
    return mlbdHlsInFlight.get(targetUrl);
  }

  const run = (async () => {
    const raw = await fetchRawUpstreamMlbdHlsText(targetUrl, { retries: maxRetries, timeoutMs });
    if (!raw.ok || !raw.rawText) {
      if (raw.isHardError) {
        setMlbdHlsNegative(targetUrl, raw.status || 502, "HLS playlist unavailable");
      }
      return {
        ok: false,
        status: raw.status || 502,
        isTimeout: Boolean(raw.isTimeout),
        isHardError: Boolean(raw.isHardError),
        error: "HLS playlist unavailable"
      };
    }

    let subHardFailures = 0;
    let subTimeouts = 0;
    const validated = await validateAndRewriteMlbdHlsPlaylist(
      raw.rawText,
      raw.finalUrl || targetUrl,
      async subUrl => {
        const subCached = mlbdHlsPlaylistCache.get(subUrl);
        if (subCached && Date.now() - subCached.builtAt < MLBD_HLS_CACHE_FRESH_MS) {
          return { ok: true, rawText: subCached.body, finalUrl: subUrl, alreadyRewritten: true };
        }
        const subRes = await fetchRawUpstreamMlbdHlsText(subUrl, { retries: 1, timeoutMs: subTimeoutMs });
        if (!subRes.ok) {
          if (subRes.isHardError) subHardFailures += 1;
          else if (subRes.isTimeout) subTimeouts += 1;
        }
        return subRes;
      }
    );

    if (!validated.ok || !validated.body) {
      const onlyTimedOut = subHardFailures === 0 && subTimeouts > 0;
      if (!onlyTimedOut) {
        setMlbdHlsNegative(targetUrl, 502, validated.error || "HLS playlist unavailable");
      }
      return {
        ok: false,
        status: 502,
        isTimeout: onlyTimedOut,
        isHardError: !onlyTimedOut,
        error: validated.error || "HLS playlist unavailable"
      };
    }

    if (Array.isArray(validated.cachedSubPlaylists)) {
      for (const item of validated.cachedSubPlaylists) {
        if (item?.cacheKey && item?.body) {
          setMlbdHlsCache(item.cacheKey, item.body);
        }
      }
    }
    mlbdHlsNegativeCache.delete(targetUrl);
    setMlbdHlsCache(targetUrl, validated.body);
    return { ok: true, status: 200, body: validated.body, isMaster: validated.isMaster };
  })().finally(() => {
    mlbdHlsInFlight.delete(targetUrl);
  });

  mlbdHlsInFlight.set(targetUrl, run);
  return run;
}

app.get("/api/mlbd-hls.m3u8", async (req, res) => {
  const token = String(req.query.t || "").trim();
  const targetUrl = resolveSafeMlbdToken(token);
  const cacheKey = targetUrl || `cf-hls:${token}`;

  const cached = mlbdHlsPlaylistCache.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.builtAt < MLBD_HLS_CACHE_FRESH_MS) {
    mlbdHlsPlaylistCache.delete(cacheKey);
    mlbdHlsPlaylistCache.set(cacheKey, cached);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=180, s-maxage=600, stale-while-revalidate=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(req.method === "HEAD" ? undefined : cached.body);
  }

  const relayHlsFromCloudflare = async () => {
    const relayed = await fetchResponseFromCloudflareRelay(req.originalUrl, {
      req,
      method: "GET",
      headers: { Accept: "*/*" },
      timeoutMs: 18000
    });
    if (!relayed?.ok || !relayed.response?.ok) return false;
    const text = await relayed.response.text();
    if (!text || !text.trimStart().startsWith("#EXTM3U")) return false;
    setMlbdHlsCache(cacheKey, text);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=180, s-maxage=600, stale-while-revalidate=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Content-Relay", "cloudflare-pages");
    res.send(req.method === "HEAD" ? undefined : text);
    return true;
  };

  if (!targetUrl || shouldUseCfRelay(req)) {
    if (await relayHlsFromCloudflare()) return;
    if (!targetUrl || isCloudflareStrictOnly()) {
      return res.status(targetUrl ? 502 : 400).type("text/plain").send(targetUrl ? "HLS playlist unavailable" : "Invalid or expired MovieStreamBD HLS token");
    }
  }

  try {
    const prepared = await fetchPreparedMlbdHlsPlaylist(targetUrl, {
      timeoutMs: 18000,
      subTimeoutMs: 2800,
      maxRetries: 1
    });
    if (!prepared.ok || !prepared.body) {
      if (await relayHlsFromCloudflare()) return;
      if (cached && !prepared.isHardError && now - cached.builtAt < MLBD_HLS_CACHE_STALE_MS) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=60, s-maxage=180, stale-while-revalidate=120");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.send(req.method === "HEAD" ? undefined : cached.body);
      }
      return res.status(prepared.status || 502).type("text/plain").send(prepared.error || "HLS playlist unavailable");
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=180, s-maxage=600, stale-while-revalidate=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(req.method === "HEAD" ? undefined : prepared.body);
  } catch (err) {
    if (!res.headersSent && (await relayHlsFromCloudflare())) return;
    return res.status(502).type("text/plain").send(err?.message || "MovieStreamBD HLS proxy failed");
  }
});

app.all("/api/mlbd-stream.mp4", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).set("Allow", "GET, HEAD").send("Method not allowed");
  }
  const token = String(Array.isArray(req.query.t) ? req.query.t[0] : (req.query.t || "")).trim();
  const targetUrl = resolveSafeMlbdToken(token);
  const canFallbackToCf = hasConfiguredCfRelay() && getEligibleRelayBases(req).length > 0 && !isCloudflareStrictOnly();
  const forceDownload = req.query.download === "1";

  if (!targetUrl || (isCloudflareStrictOnly() && shouldUseCfRelay(req))) {
    if (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: forceDownload ? 0 : 30000 })) return;
    if (!targetUrl || isCloudflareStrictOnly()) {
      return res.status(targetUrl ? 502 : 400).type("text/plain").send(targetUrl ? "MovieStreamBD stream unavailable" : "Invalid or expired MovieStreamBD stream token");
    }
  }
  const dataSaver = req.query.saver === "1";
  const rawFname = Array.isArray(req.query.filename) ? req.query.filename[0] : req.query.filename;
  const customFilename = String(rawFname || "");
  const isHlsSegment = /\/(?:s|vseg)\//i.test(targetUrl);
  try {
    return await proxyMediaStream(
      req,
      res,
      targetUrl,
      { Referer: getActiveMlbdReferer() },
      forceDownload,
      customFilename,
      { isHlsSegment, dataSaver, throwOnInvalid: canFallbackToCf }
    );
  } catch (err) {
    if (!res.headersSent && canFallbackToCf && (await relayStreamToExpress(req, res, req.originalUrl, { timeoutMs: forceDownload ? 0 : 30000, onlySuccess: Boolean(targetUrl) }))) return;
    if (!res.headersSent) {
      return res.status(502).type("text/plain").send(
        err?.name === "TimeoutError" ? "MovieStreamBD stream timed out" : "MovieStreamBD stream unavailable"
      );
    }
  }
});

// Download helper for season ZIP, native browser download & resumable episode fetch
app.all("/api/movie-api/download-file", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).set("Allow", "GET, HEAD").send("Method not allowed");
  }
  if (isCloudflareStrictOnly() && shouldUseCfRelay(req)) {
    if (await relayStreamToExpress(req, res, req.originalUrl, { redirect: "manual", timeoutMs: 0 })) return;
    return res.status(502).json({ ok: false, error: "Download upstream unavailable" });
  }
  try {
    const incomingUrl = new URL(req.originalUrl, getBaseUrl(req));
    const query = new URLSearchParams(incomingUrl.search);
    const reqPath = String(query.get("path") || "");
    const reqTitle = String(query.get("title") || "");
    const reqQuality = String(query.get("quality") || query.get("res") || "").match(/\d{3,4}/)?.[0] || "";
    const expectedSize = Number(query.get("size") || 0) || 0;
    const parsedClientRange = parseClientRangeHeader(req.get("range") || "");
    const resumeOffset = parsedClientRange && !parsedClientRange.isSuffix ? parsedClientRange.start : 0;
    const explicitCpToken = String(query.get("cp") || "").trim();
    const explicitMbToken = String(query.get("mb") || "").trim();
    const explicitMlbdToken = String(query.get("mlbd") || "").trim();
    const dubLock = query.get("dubLock") === "1";
    const dataSaver = query.get("saver") === "1";
    const baseUrl = getBaseUrl(req);
    const defaultReferer = isMlbdPath(reqPath) ? getActiveMlbdReferer() : MOVIEBOX_PLAYER_REFERER;

    const isDirectMp4Source = s => {
      if (!s?.url) return false;
      const u = String(s.url);
      const meta = `${s.type || ""} ${s.format || ""} ${s.mime || ""}`;
      return !/\.m3u8(?:$|[?#])/i.test(u) && !/\/api\/mlbd-hls\.m3u8/i.test(u) && !/\b(?:hls|m3u8|dash|embed|gateway)\b/i.test(meta) && s?.type !== "embed" && s?.format !== "embed";
    };
    const extractSources = p =>
      (Array.isArray(p?.sources) ? p.sources : Array.isArray(p?.stream?.sources) ? p.stream.sources : []).filter(isDirectMp4Source);

    const resolveUpstreamFromCandidate = candidate => {
      if (!candidate) return null;
      const parsed = new URL(candidate.proxyUrl || candidate.url, baseUrl);
      const cpToken = parsed.pathname === "/api/cinepulse-media" ? (parsed.searchParams.get("t") || "") : "";
      if (cpToken && /^cp1[A-Za-z0-9._~-]{8,2048}$/.test(cpToken)) {
        const cpUpstream = getCinePulseUpstream();
        if (!process.env.CINEPULSE_API_KEY || !cpUpstream) return null;
        return {
          targetUrl: `${cpUpstream}/api/mb-stream.mp4?t=${encodeURIComponent(cpToken)}`,
          extraHeaders: { "x-api-key": process.env.CINEPULSE_API_KEY }
        };
      }
      let targetUrl = null;
      if (parsed.pathname === "/api/mlbd-stream.mp4") {
        targetUrl = resolveSafeMlbdToken(parsed.searchParams.get("t") || "");
      } else if (parsed.pathname === "/api/cinepulse-media") {
        targetUrl = validateExternalHttpUrl(verifyMediaToken(parsed.searchParams.get("mb") || parsed.searchParams.get("t") || ""));
      } else if (/^https?:$/i.test(parsed.protocol) && parsed.origin !== baseUrl) {
        targetUrl = validateExternalHttpUrl(candidate.directUrl || candidate.url || parsed.href);
      }
      if (!targetUrl) return null;
      const ref = /movielink/i.test(targetUrl) || isMlbdPath(reqPath) ? getActiveMlbdReferer() : MOVIEBOX_PLAYER_REFERER;
      return { targetUrl, extraHeaders: { Referer: ref } };
    };

    const discoverOrderedCandidates = async (overrideExpectedSize = expectedSize, offsetForLock = resumeOffset) => {
      let streamPayload = isMlbdPath(reqPath)
        ? await getMlbdStream({ path: reqPath, title: reqTitle, se: query.get("se") || 0, ep: query.get("ep") || 1, dubLock }).catch(() => null)
        : await handleMovieBoxRoute("stream", query).catch(() => null);
      streamPayload = await probeAndRankStreamPayload(streamPayload);

      const collected = [...extractSources(streamPayload)];

      if (collected.length === 0 && reqTitle) {
        try {
          const wantMovie = (Number(query.get("se") || 0) || 0) === 0;
          const mlbdBackup = await findExactTitleMlbdBackup(reqTitle, wantMovie).catch(() => null);
          if (mlbdBackup?.path) {
            const bStream = await getMlbdStream({
              path: mlbdBackup.path,
              title: reqTitle,
              se: query.get("se") || 0,
              ep: query.get("ep") || 1
            }).catch(() => null);
            const rankedB = await probeAndRankStreamPayload(bStream);
            collected.push(...extractSources(rankedB));
          }
        } catch {}
      }

      if (collected.length === 0 && isCinePulseConfigured()) {
        try {
          const cpStreamRes = await fetchCinePulseApi("stream", query, { timeoutMs: 12000 }).catch(() => null);
          if (cpStreamRes?.ok && cpStreamRes.data) {
            const normCp = normalizeCinePulsePayload("stream", cpStreamRes.data);
            const rankedCp = await probeAndRankStreamPayload(normCp);
            collected.push(...extractSources(rankedCp));
          }
        } catch {}
      }

      const uniqCandidates = [...new Map(collected.map(s => [String(s.proxyUrl || s.url), s])).values()];
      const nonTrailer = uniqCandidates.filter(s => !s?.isTrailer);
      const rankedBase = rankDownloadSources(nonTrailer.length ? nonTrailer : uniqCandidates);
      const ordered = selectDownloadCandidatesWithResumeLock({
        candidates: rankedBase,
        requestedQuality: reqQuality,
        expectedSize: overrideExpectedSize,
        resumeOffset: offsetForLock
      });
      return { streamPayload, ordered };
    };

    let cachedRefreshCandidates = null;
    let cachedRefreshAt = 0;
    let lastAttemptedTargetUrl = "";
    const refreshTargetUrl = async ({ expectedSize: lockSize, offset }) => {
      if (!reqPath && !reqTitle) return null;
      const effectiveSize = Number(lockSize || expectedSize || 0) || 0;
      if (!cachedRefreshCandidates || !cachedRefreshCandidates.length || Date.now() - cachedRefreshAt > 10000) {
        const resDisc = await discoverOrderedCandidates(effectiveSize, Math.max(resumeOffset, Number(offset) || 1));
        cachedRefreshCandidates = [...(resDisc.ordered || [])];
        cachedRefreshAt = Date.now();
      }
      let fallbackResolved = null;
      while (cachedRefreshCandidates.length) {
        const cand = cachedRefreshCandidates.shift();
        const resolved = resolveUpstreamFromCandidate(cand);
        if (!resolved?.targetUrl) continue;
        if (!fallbackResolved) fallbackResolved = resolved;
        if (resolved.targetUrl !== lastAttemptedTargetUrl) {
          lastAttemptedTargetUrl = resolved.targetUrl;
          return resolved;
        }
      }
      if (fallbackResolved?.targetUrl) {
        lastAttemptedTargetUrl = fallbackResolved.targetUrl;
        return fallbackResolved;
      }
      cachedRefreshCandidates = null;
      return null;
    };

    const derivedTitle = String(reqTitle || "").trim();
    const customFilename = String(query.get("filename") || derivedTitle || "MovieStreamBD-Video");
    const streamOpts = {
      dataSaver,
      throwOnInvalid: true,
      expectedSize,
      strictResumeRange: resumeOffset > 0,
      stableEtagKey: `${reqPath}|${reqTitle}|${reqQuality}|${expectedSize || ""}|${query.get("se") || 0}|${query.get("ep") || 1}`,
      refreshTargetUrl: (reqPath || reqTitle) ? refreshTargetUrl : null
    };

    let lastErr = null;
    // Fast-start inline token path (avoids re-scraping /stream unless token fails/expires)
    const inlineCandidates = [];
    if (explicitMbToken) {
      inlineCandidates.push({
        url: `/api/cinepulse-media?mb=${encodeURIComponent(explicitMbToken)}`,
        proxyUrl: `/api/cinepulse-media?mb=${encodeURIComponent(explicitMbToken)}`,
        quality: reqQuality ? `${reqQuality}p` : "HD",
        ...(expectedSize > 0 ? { size: expectedSize } : {}),
        serverOk: true
      });
    }
    if (explicitMlbdToken) {
      inlineCandidates.push({
        url: `/api/mlbd-stream.mp4?t=${encodeURIComponent(explicitMlbdToken)}`,
        proxyUrl: `/api/mlbd-stream.mp4?t=${encodeURIComponent(explicitMlbdToken)}`,
        quality: reqQuality ? `${reqQuality}p` : "HD",
        ...(expectedSize > 0 ? { size: expectedSize } : {}),
        serverOk: true
      });
    }
    if (explicitCpToken && /^cp1[A-Za-z0-9._~-]{8,2048}$/.test(explicitCpToken)) {
      inlineCandidates.push({
        url: `/api/cinepulse-media?t=${encodeURIComponent(explicitCpToken)}`,
        proxyUrl: `/api/cinepulse-media?t=${encodeURIComponent(explicitCpToken)}`,
        quality: reqQuality ? `${reqQuality}p` : "HD",
        ...(expectedSize > 0 ? { size: expectedSize } : {}),
        serverOk: true
      });
    }

    for (const inlineCand of inlineCandidates) {
      if (res.headersSent || res.destroyed || res.writableEnded) return;
      const resolved = resolveUpstreamFromCandidate(inlineCand);
      if (!resolved?.targetUrl) continue;
      try {
        await proxyMediaStream(
          req,
          res,
          resolved.targetUrl,
          resolved.extraHeaders || { Referer: defaultReferer },
          true,
          customFilename,
          streamOpts
        );
        return;
      } catch (inlineErr) {
        lastErr = inlineErr;
        if (res.headersSent || res.destroyed || res.writableEnded) return;
      }
    }

    const { streamPayload, ordered: orderedCandidates } = await discoverOrderedCandidates(expectedSize, resumeOffset);
    if (!orderedCandidates.length) {
      return res.status(resumeOffset > 0 ? 409 : 404).json({
        ok: false,
        error: resumeOffset > 0
          ? "Matching file size for resume is no longer available"
          : "No downloadable MP4 source found"
      });
    }

    const finalFilename = String(query.get("filename") || streamPayload?.title || streamPayload?.stream?.title || reqTitle || "MovieStreamBD-Video").trim();
    for (const candidate of orderedCandidates) {
      if (res.headersSent || res.destroyed || res.writableEnded) return;
      const candSize = Number(candidate.size || 0) || 0;
      const tol = expectedSize > 10 * 1024 * 1024 ? Math.max(4096, Math.round(expectedSize * 0.0005)) : 4096;
      const resumeSizeMatches = !resumeOffset || !expectedSize || !candSize || Math.abs(candSize - expectedSize) <= tol;
      if (!resumeSizeMatches) continue;

      const resolved = resolveUpstreamFromCandidate(candidate);
      if (!resolved?.targetUrl) continue;
      try {
        await proxyMediaStream(
          req,
          res,
          resolved.targetUrl,
          resolved.extraHeaders || { Referer: defaultReferer },
          true,
          finalFilename,
          streamOpts
        );
        return;
      } catch (candidateErr) {
        lastErr = candidateErr;
        if (res.headersSent || res.destroyed || res.writableEnded) return;
      }
    }

    if (!res.headersSent) {
      if (hasConfiguredCfRelay() && (await relayStreamToExpress(req, res, req.originalUrl, { redirect: "manual", timeoutMs: 0 }))) return;
      const errStatus = Number(lastErr?.httpStatus || 0) === 409 || Number(lastErr?.httpStatus || 0) === 416 ? lastErr.httpStatus : 502;
      return res.status(errStatus).json({ ok: false, error: lastErr?.message || "All download sources returned invalid responses" });
    }
  } catch (error) {
    if (!res.headersSent) {
      if (hasConfiguredCfRelay() && (await relayStreamToExpress(req, res, req.originalUrl, { redirect: "manual", timeoutMs: 0 }))) return;
      return res.status(502).json({ ok: false, error: error?.message || "Download failed" });
    }
  }
});

const cdnSpeedCache = new Map();
const urlProbeCache = new Map();
const urlSizeCache = new Map();
const CDN_SPEED_TTL_MS = 120000;
const URL_PROBE_FAIL_TTL_MS = 20000;

function resolveProbeTargetForSource(src) {
  const rawUrl = String(src?.proxyUrl || src?.url || "").trim();
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl, "http://127.0.0.1");
    if (parsed.protocol === "https:" && parsed.origin !== "http://127.0.0.1") {
      return {
        targetUrl: parsed.href,
        hostKey: parsed.hostname,
        headers: { "User-Agent": MOVIEBOX_UA, Referer: getActiveMlbdReferer(), Accept: "*/*" },
        isPlaylist: /\.m3u8(?:$|[?#])/i.test(parsed.pathname)
      };
    }
    if (parsed.pathname === "/api/mlbd-stream.mp4" || parsed.pathname === "/api/mlbd-hls.m3u8") {
      const targetUrl = resolveSafeMlbdToken(parsed.searchParams.get("t") || "");
      if (!targetUrl) return null;
      return {
        targetUrl,
        hostKey: new URL(targetUrl).hostname,
        headers: { "User-Agent": MOVIEBOX_UA, Referer: getActiveMlbdReferer(), Accept: "*/*" },
        isPlaylist: parsed.pathname === "/api/mlbd-hls.m3u8",
        isMlbdHls: parsed.pathname === "/api/mlbd-hls.m3u8"
      };
    }
    if (parsed.pathname === "/api/cinepulse-media") {
      const mbToken = parsed.searchParams.get("mb") || "";
      if (mbToken) {
        const targetUrl = verifyMediaToken(mbToken);
        if (!targetUrl) return null;
        return {
          targetUrl,
          hostKey: new URL(targetUrl).hostname,
          headers: { "User-Agent": MOVIEBOX_UA, Referer: MOVIEBOX_PLAYER_REFERER, Accept: "*/*" },
          isPlaylist: false
        };
      }
      const cpToken = parsed.searchParams.get("t") || "";
      const cpUpstream = getCinePulseUpstream();
      if (cpToken && cpUpstream && process.env.CINEPULSE_API_KEY) {
        const targetUrl = `${cpUpstream}/api/mb-stream.mp4?t=${encodeURIComponent(cpToken)}`;
        return {
          targetUrl,
          hostKey: new URL(targetUrl).hostname,
          headers: { "User-Agent": MOVIEBOX_UA, "x-api-key": process.env.CINEPULSE_API_KEY, Accept: "*/*" },
          isPlaylist: false
        };
      }
    }
    if (/^\/api\/sports-hls\//i.test(parsed.pathname)) {
      const targetUrl = verifyMediaToken(parsed.searchParams.get("t") || "");
      if (!targetUrl) return null;
      return {
        targetUrl,
        hostKey: new URL(targetUrl).hostname,
        headers: { "User-Agent": MOVIEBOX_UA, Referer: MOVIEBOX_PLAYER_REFERER, Accept: "*/*" },
        isPlaylist: true
      };
    }
  } catch {}
  return null;
}

const streamResolutionCache = new Map();
const STREAM_RES_CACHE_TTL_MS = 90000;
const STREAM_RES_CACHE_MAX = 150;

function getCachedStreamResolution(key) {
  const hit = streamResolutionCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > STREAM_RES_CACHE_TTL_MS) {
    streamResolutionCache.delete(key);
    return null;
  }
  return hit.payload;
}

function setCachedStreamResolution(key, payload) {
  if (!key || !payload || !Array.isArray(payload.sources) || !payload.sources.length) return;
  if (payload.isTrailer || payload.stream?.isTrailer) return;
  if (payload.sources.every(s => s?.isTrailer || s?.serverOk === false || s?.type === "embed" || s?.format === "embed")) return;
  if (streamResolutionCache.has(key)) streamResolutionCache.delete(key);
  streamResolutionCache.set(key, { at: Date.now(), payload });
  while (streamResolutionCache.size > STREAM_RES_CACHE_MAX) {
    const oldest = streamResolutionCache.keys().next().value;
    if (!oldest) break;
    streamResolutionCache.delete(oldest);
  }
}

async function probeSingleSourceSpeed(probe) {
  if (!probe?.targetUrl || !probe?.hostKey) return null;
  const hostCacheKey = `${probe.hostKey}:${probe.isPlaylist ? "hls" : "mp4"}`;
  const urlKey = `${probe.isPlaylist ? "hls" : "mp4"}:${probe.targetUrl}`;
  const cachedUrl = urlProbeCache.get(urlKey);
  if (cachedUrl) {
    const ttl = cachedUrl.ok ? CDN_SPEED_TTL_MS : URL_PROBE_FAIL_TTL_MS;
    if (Date.now() - cachedUrl.checkedAt < ttl) {
      const exactSize = urlSizeCache.get(probe.targetUrl);
      return {
        ...cachedUrl,
        contentLength: exactSize && Date.now() - exactSize.checkedAt < CDN_SPEED_TTL_MS ? exactSize.contentLength : (cachedUrl.contentLength || 0)
      };
    }
    urlProbeCache.delete(urlKey);
  }
  if (probe.isPlaylist && (probe.isMlbdHls || isMlbdUpstreamUrl(probe.targetUrl))) {
    const t0 = performance.now();
    try {
      const prepared = await fetchPreparedMlbdHlsPlaylist(probe.targetUrl, {
        timeoutMs: 1800,
        subTimeoutMs: 1600,
        maxRetries: 0
      });
      const totalMs = Math.max(1, Math.round(performance.now() - t0));
      if (prepared.ok && prepared.body) {
        const bytes = Buffer.byteLength(prepared.body, "utf8");
        const result = {
          ok: true,
          status: 200,
          latencyMs: totalMs,
          totalMs,
          downloadMs: totalMs,
          bytes,
          bps: Math.max(2000000, Math.round((bytes * 1000) / Math.max(10, totalMs))),
          directOk: false,
          directCors: false,
          directAttachment: false,
          checkedAt: Date.now(),
          contentLength: bytes
        };
        if (urlProbeCache.size >= 500) {
          const firstUrlKey = urlProbeCache.keys().next().value;
          if (firstUrlKey) urlProbeCache.delete(firstUrlKey);
        }
        urlProbeCache.set(urlKey, result);
        if (cdnSpeedCache.size >= 200) {
          const firstKey = cdnSpeedCache.keys().next().value;
          if (firstKey) cdnSpeedCache.delete(firstKey);
        }
        cdnSpeedCache.set(hostCacheKey, result);
        return result;
      }
      const result = {
        ok: prepared.isTimeout ? true : false,
        timedOut: Boolean(prepared.isTimeout),
        status: prepared.status || (prepared.isTimeout ? 0 : 502),
        latencyMs: totalMs,
        totalMs,
        downloadMs: 1,
        bytes: 0,
        bps: 0,
        directOk: false,
        directCors: false,
        directAttachment: false,
        checkedAt: Date.now(),
        contentLength: 0
      };
      if (!prepared.isTimeout) {
        if (urlProbeCache.size >= 500) {
          const firstUrlKey = urlProbeCache.keys().next().value;
          if (firstUrlKey) urlProbeCache.delete(firstUrlKey);
        }
        urlProbeCache.set(urlKey, result);
      }
      return result;
    } catch {}
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 1800);
  const t0 = performance.now();
  const canTryDirectNoReferer = !probe.isPlaylist && !isKnownProtectedMediaHost(probe.targetUrl);
  try {
    const reqHeaders = new Headers(probe.headers);
    if (!probe.isPlaylist) reqHeaders.set("Range", "bytes=0-32767");

    const mainFetch = fetch(probe.targetUrl, {
      method: "GET",
      headers: reqHeaders,
      redirect: "follow",
      signal: ac.signal
    });
    const directFetch = canTryDirectNoReferer
      ? fetch(probe.targetUrl, {
          method: "GET",
          headers: {
            "User-Agent": MOVIEBOX_UA,
            Accept: "*/*",
            Range: "bytes=0-0"
          },
          redirect: "follow",
          signal: ac.signal
        }).catch(() => null)
      : Promise.resolve(null);

    const [up, directUp] = await Promise.all([mainFetch, directFetch]);
    const downloadT0 = performance.now();
    const ttfbMs = Math.max(1, Math.round(downloadT0 - t0));
    const upCt = (up.headers.get("content-type") || "").toLowerCase();
    const upRange = parseContentRangeInfo(up.headers.get("content-range"));
    const mainLength = upRange?.total || Number(up.headers.get("content-length") || 0) || 0;
    const mainAttachment = /\battachment\b/i.test(String(up.headers.get("content-disposition") || ""));
    let bytes = 0;
    let firstBytes = null;
    let sampleTotalMs = 1;
    let bps = 0;
    if (up.ok || up.status === 206) {
      const sample = await readProbeBandwidthSample(up.body?.getReader?.(), downloadT0, {
        minTargetBytes: probe.isPlaylist ? 1024 : 8192,
        deadlineMs: 260
      });
      bytes = sample.bytes;
      firstBytes = sample.firstBytes;
      sampleTotalMs = sample.totalMs;
      bps = sample.bps;
    } else {
      try { await up.body?.cancel(); } catch {}
    }

    const headerInvalid = isNonVideoPayloadHeaders({
      contentType: upCt,
      status: up.status,
      contentLength: Number(up.headers.get("content-length") || 0),
      totalBytes: mainLength,
      isPlaylist: probe.isPlaylist
    });
    const bodyInvalid = Boolean(
      firstBytes &&
      (probe.isPlaylist
        ? !Buffer.from(firstBytes).toString("utf8").replace(/^\uFEFF/, "").trimStart().startsWith("#EXTM3U")
        : looksLikeErrorBodyBytes(firstBytes))
    );
    const probeOk = Boolean((up.ok || up.status === 206) && !headerInvalid && !bodyInvalid);

    let directCheck = { directOk: false, directCors: false, directAttachment: false, contentLength: mainLength };
    if (canTryDirectNoReferer && directUp && probeOk) {
      directCheck = isDirectMediaResponseSafe({
        ok: directUp.ok,
        status: directUp.status,
        headers: directUp.headers
      });
      if (!directCheck.contentLength && mainLength > 0) {
        directCheck.contentLength = mainLength;
      }
      if (!directCheck.directAttachment && mainAttachment) {
        directCheck.directAttachment = true;
      }
      try { await directUp.body?.cancel(); } catch {}
    } else if (directUp) {
      try { await directUp.body?.cancel(); } catch {}
    }

    const totalMs = Math.max(sampleTotalMs, Math.round(performance.now() - t0));
    const exactBytes = directCheck.contentLength || mainLength || 0;
    if (exactBytes > 0) {
      if (urlSizeCache.size >= 500) {
        const firstUrlKey = urlSizeCache.keys().next().value;
        if (firstUrlKey) urlSizeCache.delete(firstUrlKey);
      }
      urlSizeCache.set(probe.targetUrl, { contentLength: exactBytes, checkedAt: Date.now() });
    }
    const result = {
      ok: probeOk,
      status: up.status,
      latencyMs: ttfbMs,
      totalMs,
      downloadMs: sampleTotalMs,
      bytes,
      bps,
      directOk: directCheck.directOk,
      directCors: directCheck.directCors,
      directAttachment: Boolean(directCheck.directAttachment),
      checkedAt: Date.now(),
      contentLength: exactBytes
    };
    if (urlProbeCache.size >= 500) {
      const firstUrlKey = urlProbeCache.keys().next().value;
      if (firstUrlKey) urlProbeCache.delete(firstUrlKey);
    }
    urlProbeCache.set(urlKey, result);
    if (probeOk) {
      if (cdnSpeedCache.size >= 200) {
        const firstKey = cdnSpeedCache.keys().next().value;
        if (firstKey) cdnSpeedCache.delete(firstKey);
      }
      cdnSpeedCache.set(hostCacheKey, result);
    }
    return { ...result, contentLength: exactBytes };
  } catch (err) {
    const isTimeout = err?.name === "AbortError" || err?.name === "TimeoutError";
    const hostHint = cdnSpeedCache.get(hostCacheKey);
    const softRes = {
      // Do not mark a working CDN hard-dead just because a quick probe timed out
      ok: isTimeout ? true : false,
      timedOut: Boolean(isTimeout),
      status: 0,
      latencyMs: isTimeout ? Math.max(1200, Math.min(2200, Number(hostHint?.latencyMs || 1800))) : 2400,
      totalMs: 2400,
      bytes: 0,
      bps: 0,
      directOk: false,
      directCors: false,
      directAttachment: false,
      checkedAt: Date.now(),
      contentLength: 0
    };
    if (!isTimeout) {
      if (urlProbeCache.size >= 500) {
        const firstUrlKey = urlProbeCache.keys().next().value;
        if (firstUrlKey) urlProbeCache.delete(firstUrlKey);
      }
      urlProbeCache.set(urlKey, softRes);
    }
    return softRes;
  } finally {
    clearTimeout(timer);
  }
}

async function probeAndRankStreamPayload(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const rawSources = Array.isArray(payload.sources)
    ? payload.sources
    : Array.isArray(payload.stream?.sources)
      ? payload.stream.sources
      : [];
  if (!rawSources.length) return payload;

  const probedTargets = rawSources.map(src => ({
    src,
    probe: (src?.type === "embed" || src?.format === "embed") ? null : resolveProbeTargetForSource(src)
  }));
  const uniqueProbeKeys = new Map();
  for (const item of probedTargets) {
    if (!item.probe) continue;
    const pk = `${item.probe.isPlaylist ? "hls" : "mp4"}:${item.probe.targetUrl}`;
    if (!uniqueProbeKeys.has(pk) && uniqueProbeKeys.size < 4) {
      uniqueProbeKeys.set(pk, item.probe);
    }
  }
  const probeResults = new Map();
  if (uniqueProbeKeys.size > 0) {
    await new Promise(resolve => {
      let settled = 0;
      let hasHealthyHit = false;
      let done = false;
      let earlyTimer = null;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(hardTimer);
        if (earlyTimer) clearTimeout(earlyTimer);
        resolve();
      };
      const hardTimer = setTimeout(finish, 2100);
      for (const [pk, p] of uniqueProbeKeys.entries()) {
        probeSingleSourceSpeed(p)
          .then(res => {
            if (res) {
              probeResults.set(pk, res);
              if (res.ok && !res.timedOut && !hasHealthyHit) {
                hasHealthyHit = true;
                if (uniqueProbeKeys.size > 1) {
                  earlyTimer = setTimeout(finish, 1250);
                }
              }
            }
          })
          .catch(() => {})
          .finally(() => {
            settled++;
            if (settled >= uniqueProbeKeys.size) finish();
          });
      }
    });
  }

  const qualityRank = q => Number(String(q || "").match(/\d+/)?.[0] || 0);
  const scored = probedTargets.map(({ src, probe }, idx) => {
    const isEmbed = src?.type === "embed" || src?.format === "embed";
    if (isEmbed) {
      return {
        idx,
        totalScore: -20000 - idx,
        source: {
          ...src,
          serverOk: true,
          serverLatencyMs: 350
        }
      };
    }
    const pk = probe ? `${probe.isPlaylist ? "hls" : "mp4"}:${probe.targetUrl}` : "";
    const stats = pk ? probeResults.get(pk) : null;
    const cachedUrlSize = probe?.targetUrl ? urlSizeCache.get(probe.targetUrl) : null;
    const exactUrlLen =
      cachedUrlSize && Date.now() - cachedUrlSize.checkedAt < CDN_SPEED_TTL_MS
        ? Number(cachedUrlSize.contentLength || 0)
        : 0;
    const directStats = stats && typeof stats.directOk === "boolean"
      ? {
          directOk: stats.directOk,
          directCors: stats.directCors,
          directAttachment: Boolean(stats.directAttachment),
          contentLength: exactUrlLen
        }
      : null;
    const deliveredSrc = applyDirectSourceMetadata(src, probe?.targetUrl || src?.directUrl || "", directStats);
    const verifiedOk = Boolean(stats && stats.ok && !stats.timedOut);
    const serverOk = stats ? Boolean(stats.ok) : true;
    const latencyMs = stats ? stats.latencyMs : 1200;
    const bps = stats ? stats.bps : 0;
    const isHls = /\.m3u8(?:$|[?#])/i.test(String(deliveredSrc?.url || "")) || /hls/i.test(String(deliveredSrc?.format || ""));
    const probeBytes = Number(stats?.bytes || 0);
    const probeTransferMs = Number(stats?.downloadMs ?? stats?.totalMs ?? latencyMs);
    const severelyThrottledMp4 = isProbeBandwidthSeverelyThrottled({
      isPlaylist: isHls,
      serverOk,
      bytes: probeBytes,
      totalMs: probeTransferMs,
      bps
    });
    // Only mark 1080p slow if transfer phase measured sustained low throughput over >=32KB or >=650ms
    const slowFor1080 = !isHls && serverOk && bps > 0 && (
      (probeBytes >= 32768 && bps < 180000) ||
      (probeTransferMs >= 650 && bps < 60000)
    );
    const verifiedBonus = verifiedOk && !severelyThrottledMp4 ? 25000 : 0;
    const fastBonus = serverOk ? Math.max(0, 2000 - latencyMs) + Math.min(800, Math.round(bps / 15000)) : -100000;
    const directBonus = deliveredSrc?.directPlayback && serverOk && !severelyThrottledMp4 ? 250 : 0;
    const qualScore = qualityRank(deliveredSrc?.quality) || (isHls ? 720 : 480);
    // Prefer verified healthy 1080p/720p MP4 (native Range playback on all mobile browsers without heavy 47s HLS segments/hls.js)
    const autoQualScore = isHls
      ? 1120
      : qualScore > 1080
        ? 550
        : (qualScore >= 1080 && slowFor1080)
          ? 640
          : qualScore >= 1080
            ? 1320
            : qualScore >= 720
              ? 1240
              : qualScore;
    const speedTier = (!serverOk || severelyThrottledMp4) ? 0 : latencyMs <= 220 ? 4 : latencyMs <= 450 ? 3 : latencyMs <= 900 ? 2 : 1;
    const totalScore = verifiedBonus + speedTier * 10000 + fastBonus + directBonus + (serverOk ? autoQualScore * 2 : 0);
    return {
      idx,
      totalScore,
      source: {
        ...deliveredSrc,
        serverOk: serverOk && !severelyThrottledMp4,
        serverLatencyMs: latencyMs,
        ...(bps > 0 ? { serverBps: bps } : {}),
        ...(serverOk && !severelyThrottledMp4 && latencyMs <= 450 ? { autoFast: true } : {})
      }
    };
  });

  scored.sort((a, b) => b.totalScore - a.totalScore || a.idx - b.idx);
  const ranked = scored.map(x => x.source);
  if (ranked[0]) ranked[0] = { ...ranked[0], autoSelected: true };

  if (Array.isArray(payload.sources)) payload.sources = ranked;
  if (payload.stream && Array.isArray(payload.stream.sources)) payload.stream.sources = ranked;
  return payload;
}

// Main Upstream API Proxy (MovieBox Direct + MovieLinkBD Unified)
app.all("/api/movie-api/*", async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const legacy = String(req.params[0] || "").replace(/^\/+|\/+$/g, "");
  const incomingUrl = new URL(req.originalUrl, getBaseUrl(req));
  const query = new URLSearchParams(incomingUrl.search);
  const startedAt = Date.now();
  const rawIdParam = String(query.get("id") || "").trim();
  const rawDetailParam = String(query.get("detailPath") || "").trim();
  let reqPath = String(query.get("path") || "").trim();
  if (!isMlbdPath(reqPath)) {
    if (isMlbdPath(rawDetailParam)) {
      reqPath = rawDetailParam;
    } else if (/^(?:_(?:movie|series|anime)_)?mKs_/i.test(rawIdParam)) {
      const mksId = rawIdParam.replace(/^_(?:movie|series|anime)_/i, "");
      reqPath = /^_series_/i.test(rawIdParam) ? `/series/${mksId}` : /^_anime_/i.test(rawIdParam) ? `/anime/${mksId}` : `/movie/${mksId}`;
    }
  }

  try {
    if (legacy !== "home" && legacy !== "status" && shouldUseCfRelay(req)) {
      const relayMaxAge = legacy === "stream" ? 0 : legacy === "details" ? 60 : 30;
      if (await relayJsonToExpress(req, res, incomingUrl.pathname + incomingUrl.search, relayMaxAge)) {
        return;
      }
      if (isCloudflareStrictOnly()) {
        return res.status(502).json({ ok: false, error: "Cloudflare relay unavailable" });
      }
    }

    // Route MovieLinkBD item paths directly (/movie/*, /series/*, /anime/*, /mlbd/*)
    if (legacy === "details" && isMlbdPath(reqPath)) {
      const dubLockKey = query.get("dubLock") === "1" ? "1" : "0";
      const bypassDetails = query.get("fresh") === "1" || query.get("bypassCache") === "1";
      const out = await getSwrJsonCached(
        `api:details:mlbd:${reqPath}:${dubLockKey}`,
        {
          freshMs: 120000,
          staleMs: 600000,
          bypass: bypassDetails,
          isCacheable: d => Boolean(d?.ok !== false && d?.detail?.hasResource)
        },
        () => getMlbdDetails(reqPath, String(query.get("title") || ""), { dubLock: dubLockKey === "1" })
      );
      const payload = out?.payload;
      if (!payload?.detail?.hasResource && hasConfiguredCfRelay()) {
        if (await relayJsonToExpress(req, res, incomingUrl.pathname + incomingUrl.search, 60)) {
          markCfAutoPreferredIfConfigured();
          return;
        }
      }
      return sendPreGzipped(
        req,
        res,
        out,
        payload?.detail?.hasResource ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store"
      );
    }

    if (legacy === "embed-fallback") {
      const reqTitle = String(query.get("title") || "").trim();
      const seNum = Number.parseInt(query.get("se") || "0", 10) || 0;
      const epNum = Number.parseInt(query.get("ep") || "1", 10) || 1;
      const isSeries = query.get("isSeries") === "1" || seNum > 0;
      const sources = reqTitle
        ? await buildImdbEmbedBackupSources({
            title: reqTitle,
            year: String(query.get("year") || ""),
            isSeries,
            se: Math.max(1, seNum),
            ep: Math.max(1, epNum),
            language: String(query.get("language") || "Original")
          }).catch(() => [])
        : [];
      setApiNoEdgeCache(res, 0);
      return res.status(200).json({ ok: true, sources, backupFrom: "imdb-cloud" });
    }

    if (legacy === "stream" && isMlbdPath(reqPath)) {
      const mlCacheKey = `mlbd:${reqPath}:${query.get("se") || 0}:${query.get("ep") || 1}:${query.get("dubLock") === "1" ? 1 : 0}`;
      const bypassStreamCache = query.get("fresh") === "1" || query.get("bypassCache") === "1";
      let payload = bypassStreamCache ? null : getCachedStreamResolution(mlCacheKey);
      if (!payload) {
        payload = await probeAndRankStreamPayload(
          await getMlbdStream({
            path: reqPath,
            se: query.get("se") || 0,
            ep: query.get("ep") || 1,
            title: String(query.get("title") || ""),
            dubLock: query.get("dubLock") === "1"
          })
        );
        const mlSources = Array.isArray(payload?.sources) ? payload.sources : [];
        const hasHealthyMlbd = mlSources.some(s => !s?.isTrailer && s?.serverOk !== false);
        if (!hasHealthyMlbd && !payload?.isUpcoming) {
          const reqSeNum = Number(query.get("se") || 0) || 0;
          const reqEpNum = Number(query.get("ep") || 1) || 1;
          const backupArgs = {
            path: reqPath,
            se: reqSeNum,
            ep: reqEpNum,
            title: String(query.get("title") || payload?.title || ""),
            year: String(query.get("year") || payload?.year || ""),
            language: String(query.get("language") || payload?.language || ""),
            isSeries: Boolean(reqSeNum > 0 || payload?.isSeries || /^\/(?:series|drama|anime)\//i.test(reqPath)),
            dubLock: query.get("dubLock") === "1"
          };
          const mergeAndRankBackup = async (currentPayload, backup) => {
            if (!backup || !Array.isArray(backup.sources) || !backup.sources.length) return currentPayload;
            const prevSources = Array.isArray(currentPayload?.sources) ? currentPayload.sources : [];
            const existingNonTrailer = prevSources.filter(s => s && !s.isTrailer);
            const merged = [...existingNonTrailer, ...backup.sources];
            return probeAndRankStreamPayload({
              ...(currentPayload && typeof currentPayload === "object" ? currentPayload : { ok: true }),
              ok: true,
              isTrailer: false,
              stream: {
                ...(currentPayload?.stream || {}),
                isTrailer: false,
                hasResource: true,
                sources: merged,
                subtitles: Array.isArray(currentPayload?.subtitles) && currentPayload.subtitles.length ? currentPayload.subtitles : (backup.subtitles || []),
                audioTracks: Array.isArray(currentPayload?.audioTracks) && currentPayload.audioTracks.length ? currentPayload.audioTracks : (backup.audioTracks || [])
              },
              sources: merged,
              subtitles: Array.isArray(currentPayload?.subtitles) && currentPayload.subtitles.length ? currentPayload.subtitles : (backup.subtitles || []),
              audioTracks: Array.isArray(currentPayload?.audioTracks) && currentPayload.audioTracks.length ? currentPayload.audioTracks : (backup.audioTracks || []),
              backupFrom: backup.backupFrom
            });
          };
          const withBackupCap = (p, ms = 6000) =>
            Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => setTimeout(() => r(null), ms))]);
          const backup = await withBackupCap(resolveMlbdUnhealthyStreamBackup(backupArgs), 6000);
          if (backup) {
            payload = await mergeAndRankBackup(payload, backup);
          }
          const hasHealthyAfterFirstBackup = (Array.isArray(payload?.sources) ? payload.sources : []).some(
            s => !s?.isTrailer && s?.serverOk !== false
          );
          if (!hasHealthyAfterFirstBackup && backup?.backupFrom === "moviestreambd-alt") {
            const externalBackup = await withBackupCap(
              resolveMlbdUnhealthyStreamBackup({
                ...backupArgs,
                skipMlbdAlt: true
              }),
              5000
            );
            if (externalBackup) {
              payload = await mergeAndRankBackup(payload, externalBackup);
            }
          }
        }
        setCachedStreamResolution(mlCacheKey, payload);
      }
      recordStreamEvent({
        title: query.get("title") || reqPath,
        subjectId: reqPath,
        se: query.get("se") || "0",
        ep: query.get("ep") || "0",
        status: 200,
        sourceCount: payload.sources?.length || 0,
        message: "MovieStreamBD",
        durationMs: Date.now() - startedAt
      });
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json(payload);
    }

    if (legacy === "home") {
      const reqLang = String(query.get("lang") || "").trim().toLowerCase();
      const reqSource = String(query.get("source") || "").trim().toLowerCase();
      if ((reqLang || (reqSource && reqSource !== "all")) && shouldUseCfRelay(req)) {
        if (await relayJsonToExpress(req, res, incomingUrl.pathname + incomingUrl.search, 30)) {
          return;
        }
        if (isCloudflareStrictOnly()) {
          return res.status(502).json({ ok: false, error: "Cloudflare relay unavailable" });
        }
      }
      if ((reqLang && reqLang !== "en") || (reqSource && reqSource !== "all")) {
        let cpPayload = null;
        if (isCinePulseConfigured()) {
          const cpOut = await getSwrJsonCached(
            `api:cp-home:${reqSource || "all"}:${reqLang || "en"}`,
            {
              freshMs: 60000,
              staleMs: 300000,
              isCacheable: d => Boolean(
                d?.ok &&
                (reqSource === "movielinkbd"
                  ? (d.mlbdSections?.length || d.mlbdLatest?.length)
                  : reqSource === "moviebox"
                    ? (d.sections?.length || d.trending?.length)
                    : (d.sections?.length || d.mlbdSections?.length))
              )
            },
            async () => {
              const cpRes = await fetchCinePulseApi("home", query, { timeoutMs: 14000 });
              if (cpRes.ok && cpRes.data) {
                const norm = normalizeCinePulsePayload("home", cpRes.data);
                const mb = norm.moviebox || {};
                const ml = norm.movielinkbd || {};
                const sections = reqSource === "movielinkbd"
                  ? []
                  : [
                      ...(mb.sections || []),
                      ...(mb.shelves || []),
                      ...(norm.sections || [])
                    ].filter(s => Array.isArray(s?.items) && s.items.length > 0 && (reqSource !== "moviebox" || s.source !== "movielinkbd"));
                const mlbdSections = reqSource === "moviebox"
                  ? []
                  : (ml.sections || norm.mlbdSections || []).filter(s => Array.isArray(s?.items) && s.items.length > 0);
                const banners = [...(mb.heroSlideshow || []), ...(norm.banners || [])];
                const mlLatest = reqSource === "moviebox" ? [] : [...(ml.latestUploads || []), ...(ml.items || [])];
                const trending = reqSource === "movielinkbd"
                  ? [...(ml.trending || []), ...(norm.trending || []).filter(x => x?.source === "movielinkbd")]
                  : [...(mb.trending || []), ...(norm.trending || [])];
                return {
                  ...norm,
                  ok: true,
                  banners,
                  sections,
                  mlbdSections,
                  trending,
                  mlbdLatest: mlLatest,
                  mlbdBangla: reqSource === "moviebox" ? [] : (Array.isArray(ml.bangla) ? ml.bangla : []),
                  recentlyUploaded: [...mlLatest, ...trending, ...(sections[0]?.items || []), ...(mlbdSections[0]?.items || [])].slice(0, 20)
                };
              }
              return null;
            }
          ).catch(() => null);
          cpPayload = cpOut?.payload?.ok ? cpOut.payload : null;
        }

        const needsMlbdHydration = reqSource !== "moviebox" && (!cpPayload || (!cpPayload.mlbdSections?.length && !cpPayload.mlbdLatest?.length));
        if (needsMlbdHydration) {
          if (reqSource === "movielinkbd") {
            const [mlFeedRes, mlBanglaRes] = await Promise.allSettled([
              getMlbdHomeFeed(),
              getMlbdCatalog({ path: "/language/bangla", page: 1 })
            ]);
            const mlFeed = mlFeedRes.status === "fulfilled" && mlFeedRes.value?.ok ? mlFeedRes.value : null;
            const mlBangla = mlBanglaRes.status === "fulfilled" && Array.isArray(mlBanglaRes.value?.items) ? mlBanglaRes.value.items : [];
            if (mlFeed) {
              const mlOut = {
                ok: true,
                source: "movielinkbd",
                mlbdDirectAvailable: isMlbdDirectPlaybackAvailable(),
                mlbdContentSource: mlFeed.isArchiveFallback ? "archive" : (mlFeed.contentSource || "live"),
                activeMlbdMirror: mlFeed.activeMirror,
                banners: (mlFeed.banners || []).slice(0, 10).map(compactHomeCard),
                sections: [],
                mlbdSections: (mlFeed.sections || []).map(s => ({ ...s, items: (s.items || []).slice(0, 20).map(compactHomeCard) })),
                mlbdLatest: (mlFeed.latest || []).slice(0, 28).map(compactCatalogCard),
                mlbdTrending: (mlFeed.trending || []).slice(0, 18).map(compactCatalogCard),
                trending: (mlFeed.trending || []).slice(0, 18).map(compactHomeCard),
                mlbdBangla: mlBangla.slice(0, 18).map(compactHomeCard),
                mlbdCategories: mlFeed.categories || [],
                categories: mlFeed.categories || [],
                recentlyUploaded: (mlFeed.latest || mlFeed.trending || []).slice(0, 20).map(compactHomeCard)
              };
              const payloadStr = JSON.stringify(mlOut);
              return sendPreGzipped(req, res, { payload: mlOut, jsonStr: payloadStr, gzipBuf: null }, "public, max-age=30, s-maxage=0, must-revalidate");
            }
          } else {
            const mergedFallback = await getMergedHomePayloadCached(new URLSearchParams()).catch(() => null);
            if (cpPayload && mergedFallback?.payload) {
              const hydrated = {
                ...cpPayload,
                mlbdDirectAvailable: mergedFallback.payload.mlbdDirectAvailable,
                mlbdContentSource: mergedFallback.payload.mlbdContentSource,
                mlbdSections: mergedFallback.payload.mlbdSections || [],
                mlbdLatest: mergedFallback.payload.mlbdLatest || [],
                mlbdTrending: mergedFallback.payload.mlbdTrending || [],
                mlbdBangla: mergedFallback.payload.mlbdBangla || []
              };
              return sendPreGzipped(req, res, { payload: hydrated, jsonStr: JSON.stringify(hydrated), gzipBuf: null }, "public, max-age=30, s-maxage=0, must-revalidate");
            }
          }
        }
        if (cpPayload && hasHomeContentServer(cpPayload)) {
          return sendPreGzipped(req, res, { payload: cpPayload, jsonStr: JSON.stringify(cpPayload), gzipBuf: null }, "public, max-age=30, s-maxage=0, must-revalidate");
        }
      }
      const homeOut = await getMergedHomePayloadCached(query);
      if (homeOut?.payload?.relayedFrom === "cloudflare-pages") {
        res.setHeader("X-Content-Relay", "cloudflare-pages");
      }
      const cachePolicy = isCompleteHomePayload(homeOut?.payload)
        ? "public, max-age=45, s-maxage=180, stale-while-revalidate=900"
        : "no-store";
      return sendPreGzipped(req, res, homeOut, cachePolicy);
    }

    if (legacy === "reels" || legacy === "shorts") {
      const rType = String(query.get("type") || "all").trim().toLowerCase();
      const rPage = Math.max(1, Number(query.get("page")) || 1);
      const rLang = String(query.get("lang") || "en").trim().toLowerCase();
      const out = await getSwrJsonCached(
        `api:reels:${rType}:${rPage}:${rLang}`,
        {
          freshMs: 180000,
          staleMs: 900000,
          isCacheable: d => Boolean(d?.ok && ((Array.isArray(d?.items) && d.items.length > 0) || (Array.isArray(d?.trailers) && d.trailers.length > 0)))
        },
        async () => {
          if (isCinePulseConfigured()) {
            const cpRes = await fetchCinePulseApi("reels", new URLSearchParams({ type: rType, page: String(rPage), lang: rLang }), { timeoutMs: 14000 });
            if (cpRes.ok && cpRes.data) {
              return normalizeCinePulsePayload("reels", cpRes.data);
            }
          }
          return await handleMovieBoxRoute("shorts", query);
        }
      );
      const hasReels = Boolean(out?.payload?.items?.length || out?.payload?.trailers?.length || out?.payload?.shorttv?.length);
      return sendPreGzipped(req, res, out, hasReels ? "public, max-age=60, s-maxage=0, must-revalidate" : "no-store");
    }

    if (legacy === "updates-24h") {
      const uSource = String(query.get("source") || "all").trim().toLowerCase();
      const uLang = String(query.get("lang") || "en").trim().toLowerCase();
      const out = await getSwrJsonCached(
        `api:updates-24h:${uSource}:${uLang}`,
        {
          freshMs: 120000,
          staleMs: 600000,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
        },
        async () => {
          let mbItems = [];
          let mlItems = [];
          if (isCinePulseConfigured()) {
            const cpRes = await fetchCinePulseApi("updates-24h", new URLSearchParams({ source: uSource, lang: uLang }), { timeoutMs: 14000 });
            if (cpRes.ok && cpRes.data) {
              const norm = normalizeCinePulsePayload("updates-24h", cpRes.data);
              mbItems = Array.isArray(norm.moviebox?.items) ? norm.moviebox.items : [];
              mlItems = Array.isArray(norm.movielinkbd?.items) ? norm.movielinkbd.items : [];
            }
          }
          if (!mlItems.length && uSource !== "moviebox") {
            const liveNew = await getMlbdCatalog({ path: "/new", page: 1 }).catch(() => null);
            if (Array.isArray(liveNew?.items) && liveNew.items.length) {
              mlItems = liveNew.items;
            } else if (Array.isArray(mergedHomeCache?.payload?.mlbdLatest)) {
              mlItems = mergedHomeCache.payload.mlbdLatest;
            }
          }
          const combined = dedupeCatalogItems([...mlItems, ...mbItems])
            .filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x))
            .map(compactCatalogCard);
          return {
            ok: true,
            source: uSource,
            lang: uLang,
            total: combined.length,
            movieboxCount: mbItems.length,
            movielinkbdCount: mlItems.length,
            items: combined
          };
        }
      );
      return sendPreGzipped(req, res, out, out?.payload?.items?.length ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
    }

    if (legacy === "ranking") {
      const rList = String(query.get("list") || "top").trim().toLowerCase();
      const rSource = String(query.get("source") || "all").trim().toLowerCase() || "all";
      const rLang = String(query.get("lang") || "en").trim().toLowerCase() || "en";
      const rPage = Math.max(1, Math.min(400, Math.floor(Number(query.get("page")) || 1)));
      const catPath = resolveRankingCategoryPath(rList);
      const out = await getSwrJsonCached(
        `api:ranking:v2:${rList}:${rSource}:${rLang}:${rPage}`,
        {
          freshMs: 60000,
          staleMs: 300000,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
        },
        async () => {
          if (isCinePulseConfigured()) {
            const cpRes = await fetchCinePulseApi(
              "ranking",
              new URLSearchParams({ list: rList, source: rSource, lang: rLang, page: String(rPage) }),
              { timeoutMs: 14000 }
            );
            if (cpRes.ok && cpRes.data) {
              const norm = normalizeCinePulsePayload("ranking", cpRes.data);
              const cpItems = (Array.isArray(norm.items) ? norm.items : [])
                .filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x))
                .map(compactCatalogCard);
              const hasRequestedSource = rSource !== "movielinkbd" || cpItems.some(x => x.source === "movielinkbd");
              let isDuplicateOfPage1 = false;
              if (rPage > 1 && cpItems.length > 0) {
                const p1Cache = swrApiCache.get(`api:ranking:v2:${rList}:${rSource}:${rLang}:1`)?.payload;
                if (Array.isArray(p1Cache?.items) && p1Cache.items.length > 0) {
                  const p1Keys = new Set(p1Cache.items.map(normalizeCatalogDedupeKey).filter(Boolean));
                  const dupHits = cpItems.filter(it => p1Keys.has(normalizeCatalogDedupeKey(it))).length;
                  if (dupHits >= Math.ceil(cpItems.length * 0.7)) {
                    isDuplicateOfPage1 = true;
                  }
                }
              }
              if (cpItems.length && hasRequestedSource && !isDuplicateOfPage1) {
                const perPage = Math.max(1, Math.min(60, Number(norm.perPage) || Math.min(CATALOG_PAGE_SIZE, cpItems.length)));
                const rawTotal = Number(norm.totalCount || 0);
                const validTotal = isPlaceholderTotalCount(rawTotal) ? 0 : rawTotal;
                const cpHasMore = Boolean(norm.hasMore);
                const totalPages = validTotal > 0
                  ? Math.max(rPage, Math.ceil(validTotal / perPage))
                  : (cpHasMore ? rPage + 1 : rPage);
                return {
                  ...norm,
                  ok: true,
                  list: rList,
                  source: rSource,
                  page: rPage,
                  perPage,
                  total: cpItems.length,
                  totalCount: validTotal || cpItems.length,
                  totalPages,
                  maxPage: totalPages,
                  hasMore: cpHasMore || rPage < totalPages,
                  items: cpItems
                };
              }
            }
          }

          if (isGlobalChartRankingList(rList)) {
            const pagedChart = await buildGlobalRankingPayload(rList, rPage, rSource, rLang);
            if (pagedChart.items.length > 0 || rPage > 1) {
              return { ok: true, list: rList, source: rSource, total: pagedChart.items.length, ...pagedChart };
            }
          }

          const rankQuery = new URLSearchParams(query);
          rankQuery.set("category", catPath);
          rankQuery.set("page", String(rPage));
          rankQuery.set("source", rSource);
          if (!rankQuery.get("sort")) rankQuery.set("sort", "Hottest");
          const rankedUnified = await buildUnifiedCatalogPayload(catPath, rPage, rankQuery, {
            preserveOrder: true,
            interleaveSources: true,
            extraPoolTag: `rank=${rList}`
          });
          return {
            ...rankedUnified,
            ok: true,
            list: rList,
            source: rSource,
            total: Array.isArray(rankedUnified?.items) ? rankedUnified.items.length : 0
          };
        }
      );
      return sendPreGzipped(req, res, out, out?.payload?.items?.length ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
    }

    if (legacy === "filter") {
      const fSource = String(query.get("source") || "all").trim().toLowerCase() || "all";
      const fCat = String(query.get("cat") || "").trim();
      const fGenre = String(query.get("genre") || "").trim();
      const fCountry = String(query.get("country") || "").trim();
      const fYear = String(query.get("year") || "").trim();
      const fSort = String(query.get("sort") || "").trim();
      const fLang = String(query.get("lang") || "en").trim().toLowerCase() || "en";
      const fPage = Math.max(1, Math.min(400, Math.floor(Number(query.get("page")) || 1)));
      const cacheKey = `api:filter:v2:${fSource}:${fCat}:${fGenre}:${fCountry}:${fYear}:${fSort}:${fLang}:${fPage}`;
      const out = await getSwrJsonCached(
        cacheKey,
        {
          freshMs: 60000,
          staleMs: 300000,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
        },
        async () => {
          if (isCinePulseConfigured()) {
            const cpQ = new URLSearchParams({ source: fSource, page: String(fPage), lang: fLang });
            if (fCat) cpQ.set("cat", fCat);
            if (fGenre) cpQ.set("genre", fGenre);
            if (fCountry) cpQ.set("country", fCountry);
            if (fYear) cpQ.set("year", fYear);
            if (fSort) cpQ.set("sort", fSort);
            const cpRes = await fetchCinePulseApi("filter", cpQ, { timeoutMs: 14000 });
            if (cpRes.ok && cpRes.data) {
              const norm = normalizeCinePulsePayload("filter", cpRes.data);
              const items = (Array.isArray(norm.items) ? norm.items : [])
                .filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x))
                .map(compactCatalogCard);
              const hasRequested = fSource !== "movielinkbd" || items.some(x => x.source === "movielinkbd");
              let isDuplicateOfPage1 = false;
              if (fPage > 1 && items.length > 0) {
                const p1Cache = swrApiCache.get(`api:filter:v2:${fSource}:${fCat}:${fGenre}:${fCountry}:${fYear}:${fSort}:${fLang}:1`)?.payload;
                if (Array.isArray(p1Cache?.items) && p1Cache.items.length > 0) {
                  const p1Keys = new Set(p1Cache.items.map(normalizeCatalogDedupeKey).filter(Boolean));
                  const dupHits = items.filter(it => p1Keys.has(normalizeCatalogDedupeKey(it))).length;
                  if (dupHits >= Math.ceil(items.length * 0.7)) {
                    isDuplicateOfPage1 = true;
                  }
                }
              }
              if (items.length && hasRequested && !isDuplicateOfPage1) {
                const perPage = Math.max(1, Math.min(60, Number(norm.perPage) || CATALOG_PAGE_SIZE));
                const rawTotal = Number(norm.totalCount || 0);
                const validTotal = isPlaceholderTotalCount(rawTotal) ? 0 : rawTotal;
                const cpHasMore = Boolean(norm.hasMore);
                const totalPages = validTotal > 0
                  ? Math.max(fPage, Math.ceil(validTotal / perPage))
                  : (cpHasMore ? fPage + 1 : fPage);
                return {
                  ok: true,
                  source: fSource,
                  page: fPage,
                  perPage,
                  totalCount: validTotal || items.length,
                  totalPages,
                  maxPage: totalPages,
                  hasMore: cpHasMore || fPage < totalPages,
                  items
                };
              }
            }
          }
          if (fSource === "movielinkbd") {
            const mlFiltered = await getMlbdFilteredCatalog({
              cat: fCat,
              genre: fGenre,
              country: fCountry,
              year: fYear,
              sort: fSort,
              page: fPage
            });
            const items = (mlFiltered.items || []).filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x)).map(compactCatalogCard);
            return { ...mlFiltered, items };
          }
          return await buildFilteredUnifiedPayload({
            source: fSource,
            cat: fCat,
            genre: fGenre,
            country: fCountry,
            year: fYear,
            sort: fSort,
            lang: fLang,
            page: fPage
          });
        }
      );
      return sendPreGzipped(req, res, out, out?.payload?.items?.length ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
    }

    if (legacy === "categories") {
      const out = await getSwrJsonCached(
        "api:categories",
        {
          freshMs: 180000,
          staleMs: 900000,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.categories) && d.categories.length > 0)
        },
        async () => {
          const [mbRes, mlbdRes, cpRes] = await Promise.allSettled([
            handleMovieBoxRoute("categories", new URLSearchParams()),
            getMlbdCategories(),
            isCinePulseConfigured() ? fetchCinePulseApi("categories", {}, { timeoutMs: 8000 }) : Promise.resolve(null)
          ]);
          const mbCats = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.categories) ? mbRes.value.categories : [];
          const mlbdCats = mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.categories) ? mlbdRes.value.categories : [];
          const cpRaw = cpRes.status === "fulfilled" && cpRes.value?.ok ? cpRes.value.data : null;
          const cpCats = [];
          if (cpRaw?.moviebox?.channels) {
            for (const ch of cpRaw.moviebox.channels) {
              if (ch?.slug && ch?.name && !/^\/web\//i.test(String(ch.path || ""))) continue;
              if (ch?.slug === "midnight") cpCats.push({ label: "Midnight / Short Drama", path: "/adult18plus", group: "Collections", icon: "🔞" });
            }
          }
          const ottCats = [
            { label: "Chorki", path: "/ott/chorki", group: "OTT Platforms", icon: "🇧🇩" },
            { label: "Hoichoi", path: "/ott/hoichoi", group: "OTT Platforms", icon: "🎬" },
            { label: "Bongo", path: "/ott/bongo", group: "OTT Platforms", icon: "📺" },
            { label: "Zee5", path: "/ott/zee5", group: "OTT Platforms", icon: "⚡" },
            { label: "Netflix", path: "/ott/netflix", group: "OTT Platforms", icon: "🔴" },
            { label: "Prime Video", path: "/ott/prime-video", group: "OTT Platforms", icon: "💠" },
            { label: "Disney+", path: "/ott/disney-plus", group: "OTT Platforms", icon: "✨" }
          ];
          const seen = new Set(mbCats.map(c => c.path));
          const mergedCats = [
            ...mbCats,
            ...mlbdCats.filter(c => c?.path && !seen.has(c.path) && seen.add(c.path)),
            ...cpCats.filter(c => c?.path && !seen.has(c.path) && seen.add(c.path)),
            ...ottCats.filter(c => c?.path && !seen.has(c.path) && seen.add(c.path))
          ];
          return {
            ok: true,
            categories: mergedCats,
            supportedLanguages: cpRaw?.supportedLanguages || ["en", "hi", "bn", "ar", "fr", "id", "ur"],
            servers: mlbdRes.status === "fulfilled" ? mlbdRes.value?.servers || [] : []
          };
        }
      );
      const hasCats = Array.isArray(out?.payload?.categories) && out.payload.categories.length > 0;
      return sendPreGzipped(req, res, out, hasCats ? "public, max-age=120, s-maxage=0, must-revalidate" : "no-store");
    }

    if (legacy === "filter-options") {
      const out = await getSwrJsonCached(
        "api:filter-options:v2",
        { freshMs: 600000, staleMs: 1800000 },
        async () => {
          const mbOpts = await handleMovieBoxRoute("filter-options", new URLSearchParams()).catch(() => ({ ok: true }));
          const currentYear = new Date().getUTCFullYear();
          const years = Array.from({ length: 20 }, (_, i) => String(currentYear - i));
          const countries = [
            "Bangladesh", "India", "United States", "South Korea", "Japan",
            "China", "United Kingdom", "Turkey", "Thailand", "Indonesia", "France", "Spain"
          ];
          const sortOptions = [
            { value: "latest", label: "Latest" },
            { value: "popular", label: "Most Popular" },
            { value: "rating", label: "Top Rated" }
          ];
          return {
            ...mbOpts,
            ok: true,
            years: Array.isArray(mbOpts?.years) && mbOpts.years.length ? mbOpts.years : years,
            countries: Array.isArray(mbOpts?.countries) && mbOpts.countries.length ? mbOpts.countries : countries,
            sortOptions
          };
        }
      );
      return sendPreGzipped(req, res, out, "public, max-age=300, s-maxage=0, must-revalidate");
    }

    if (legacy === "trending") {
      const tPage = Math.max(1, Number(query.get("page")) || 1);
      const tPerPage = Math.max(10, Math.min(60, Number(query.get("perPage")) || 30));
      const out = await getSwrJsonCached(
        `api:trending:v2:${tPage}:${tPerPage}`,
        {
          freshMs: 60000,
          staleMs: 300000,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
        },
        async () => {
          const d = await handleMovieBoxRoute("trending", new URLSearchParams({ page: String(tPage), perPage: String(tPerPage) }));
          if (d && Array.isArray(d.items)) {
            d.items = sortCatalogNewestFirst(d.items.filter(x => x && !isNigerianContent(x) && !isFilipinoOrPinoyContent(x))).map(compactCatalogCard);
            if (d.items.length === 0) {
              d.hasMore = false;
              d.totalPages = Math.max(1, Number(d.totalPages || tPage));
              d.maxPage = d.totalPages;
            }
          }
          return d;
        }
      );
      const hasTrending = Array.isArray(out?.payload?.items) && out.payload.items.length > 0;
      return sendPreGzipped(req, res, out, hasTrending ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
    }

    if (legacy === "hot-search") {
      const safeKey = query.get("safe") === "1" ? "1" : "0";
      const out = await getSwrJsonCached(
        `api:hot-search:${safeKey}`,
        { freshMs: 120000, staleMs: 600000 },
        () => handleMovieBoxRoute("hot-search", query)
      );
      return sendPreGzipped(req, res, out, "public, max-age=60, s-maxage=0, must-revalidate");
    }

    if (legacy === "sports-leagues") {
      const out = await getSwrJsonCached(
        "api:sports-leagues",
        { freshMs: 300000, staleMs: 1800000, isCacheable: d => Boolean(d?.ok && Array.isArray(d?.leagues) && d.leagues.length > 0) },
        async () => {
          const mbLeagues = await handleMovieBoxRoute("sports/leagues", query).catch(() => null);
          if (mbLeagues?.ok && Array.isArray(mbLeagues.leagues) && mbLeagues.leagues.length) {
            return { ok: true, leagues: mbLeagues.leagues };
          }
          if (isCinePulseConfigured()) {
            const cpRes = await fetchCinePulseApi("sports/leagues", {}, { timeoutMs: 10000 }).catch(() => null);
            if (cpRes?.ok && Array.isArray(cpRes.data?.data?.list) && cpRes.data.data.list.length) {
              return {
                ok: true,
                leagues: cpRes.data.data.list.map(l => ({
                  id: String(l.id ?? "0"),
                  name: String(l.localName || l.name || "All").trim() || "All"
                }))
              };
            }
          }
          return {
            ok: true,
            leagues: [
              { id: "4663840386660596064", name: "Premier League" },
              { id: "8879209637879380320", name: "LaLiga" },
              { id: "4807955574736451936", name: "Serie A" },
              { id: "4807955574736451935", name: "Bundesliga" },
              { id: "1391412307422509408", name: "Champions League" }
            ]
          };
        }
      );
      return sendPreGzipped(req, res, out, "public, max-age=180, s-maxage=300, stale-while-revalidate=600");
    }

    if (legacy === "sports") {
      const leagueId = String(query.get("leagueId") || "").trim();
      const cacheKey = leagueId && leagueId !== "0" ? `api:sports:${leagueId}` : "api:sports";
      const out = await getSwrJsonCached(
        cacheKey,
        {
          freshMs: 20000,
          staleMs: 90000,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.channels) && d.channels.length > 0)
        },
        async () => {
          const mbQuery = new URLSearchParams();
          if (leagueId && leagueId !== "0") mbQuery.set("leagueId", leagueId);
          const [mbSports, cpMatches] = await Promise.allSettled([
            handleMovieBoxRoute("sports", mbQuery),
            isCinePulseConfigured()
              ? fetchCinePulseApi("sports/matches", leagueId && leagueId !== "0" ? { leagueId } : {}, { timeoutMs: 10000 })
              : Promise.resolve(null)
          ]);
          const mbChannels = mbSports.status === "fulfilled" && Array.isArray(mbSports.value?.channels) ? mbSports.value.channels : [];
          const cpList = cpMatches.status === "fulfilled" && Array.isArray(cpMatches.value?.data?.data?.list)
            ? cpMatches.value.data.data.list
            : [];
          const normalizedCpMatches = cpList.map(m => {
            const t1 = m.team1 || {};
            const t2 = m.team2 || {};
            const isLive = m.status === "MatchIng" || m.status === "Live" || Number(m.statusLive) === 2;
            const rawPlayPath = String(m.playPath || "").trim();
            const proxiedPlayPath = rawPlayPath && /^https?:\/\//i.test(rawPlayPath)
              ? (/aisports\.mobi/i.test(rawPlayPath)
                  ? `/api/sports-hls/live.m3u8?t=${encodeURIComponent(signMediaToken(rawPlayPath))}`
                  : `/api/mlbd-hls.m3u8?t=${encodeURIComponent(signMediaToken(rawPlayPath))}`)
              : rawPlayPath;
            return {
              id: String(m.id || ""),
              name: `${t1.name || "Team 1"} vs ${t2.name || "Team 2"}`,
              title: `${t1.name || "Team 1"} vs ${t2.name || "Team 2"}`,
              league: String(m.league || m.matchRound || "Live Sports"),
              leagueId: String(m.leagueId || ""),
              sport: String(m.type || t1.type || "sports"),
              status: String(m.status || ""),
              timeDesc: String(m.timeDesc || ""),
              startTime: m.startTime,
              live: isLive,
              quality: isLive ? "● LIVE" : (m.timeDesc || "MATCH"),
              logo: t1.avatar ? `/api/moviebox-image/team1.png?t=${encodeURIComponent(signMediaToken(t1.avatar))}` : "",
              team1: {
                ...t1,
                avatar: t1.avatar ? `/api/moviebox-image/team1.png?t=${encodeURIComponent(signMediaToken(t1.avatar))}` : ""
              },
              team2: {
                ...t2,
                avatar: t2.avatar ? `/api/moviebox-image/team2.png?t=${encodeURIComponent(signMediaToken(t2.avatar))}` : ""
              },
              url: proxiedPlayPath,
              playPath: proxiedPlayPath,
              playSource: Array.isArray(m.playSource) ? m.playSource : []
            };
          });
          const seenIds = new Set(mbChannels.map(c => String(c.id || c.name || "")));
          const merged = [
            ...mbChannels.map(ch => {
              const cpMatch = normalizedCpMatches.find(x => x.id && String(ch.id) === x.id);
              return cpMatch ? { ...cpMatch, ...ch, team1: ch.team1 || cpMatch.team1, team2: ch.team2 || cpMatch.team2, playSource: (Array.isArray(ch.playSource) && ch.playSource.length) ? ch.playSource : cpMatch.playSource } : ch;
            }),
            ...normalizedCpMatches.filter(x => x.id && !seenIds.has(x.id))
          ];
          return { ok: true, channels: merged, matches: normalizedCpMatches.length ? normalizedCpMatches : merged };
        }
      );
      return sendPreGzipped(req, res, out, "no-store");
    }

    if (legacy === "bottom-tabs" || legacy === "app-info") {
      const out = await getSwrJsonCached(
        `api:cp:${legacy}`,
        { freshMs: 600000, staleMs: 3600000, isCacheable: d => Boolean(d?.ok) },
        async () => {
          if (isCinePulseConfigured()) {
            const cpRes = await fetchCinePulseApi(legacy, query, { timeoutMs: 8000 });
            if (cpRes.ok && cpRes.data) return cpRes.data;
          }
          return { ok: true, data: [] };
        }
      );
      return sendPreGzipped(req, res, out, "public, max-age=300, s-maxage=0, must-revalidate");
    }

    if (legacy === "upcoming") {
      const out = await getSwrJsonCached(
        "api:upcoming",
        { freshMs: 180000, staleMs: 900000, isCacheable: d => Boolean(d?.ok) },
        async () => {
          const [mbRes, cpRes] = await Promise.allSettled([
            handleMovieBoxRoute("upcoming", query),
            isCinePulseConfigured() ? fetchCinePulseApi("upcoming", query, { timeoutMs: 8000 }) : Promise.resolve(null)
          ]);
          const mbItems = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.items) ? mbRes.value.items : [];
          const cpItems = cpRes.status === "fulfilled" && cpRes.value?.ok && cpRes.value?.data
            ? (normalizeCinePulsePayload("upcoming", cpRes.value.data)?.items || [])
            : [];
          const combined = dedupeCatalogItems([...mbItems, ...cpItems]).map(compactCatalogCard);
          return { ok: true, items: combined };
        }
      );
      return sendPreGzipped(req, res, out, "public, max-age=120, s-maxage=0, must-revalidate");
    }

    if (legacy === "platform") {
      const pName = String(query.get("name") || query.get("platform") || "Netflix").trim();
      const pPage = Math.max(1, Number(query.get("page")) || 1);
      const spec = resolvePlatformSpec(pName);
      const reqSource = String(query.get("source") || "all").trim().toLowerCase() || "all";
      const out = await getSwrJsonCached(
        `api:platform:v5:${spec.key}:${reqSource}:${pPage}`,
        {
          freshMs: 300000,
          staleMs: 900000,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
        },
        () => buildAccuratePlatformPayload(pName, pPage, query)
      );
      return sendPreGzipped(req, res, out, out?.payload?.items?.length ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
    }

    if (legacy === "search") {
      const q = String(query.get("q") || "").trim();
      const page = Math.max(1, Math.min(100, Math.floor(Number(query.get("page")) || 1)));
      const safeMode = query.get("safe") === "1";
      const subjectType = String(query.get("subjectType") || "0");
      const searchRes = await buildPooledSearchPayload({ q, page, safeMode, subjectType });
      setApiNoEdgeCache(res, searchRes.items.length ? 30 : 0);
      return res.json(searchRes);
    }

    if (legacy === "catalog") {
      const category = String(query.get("category") || query.get("path") || "/");
      const page = Math.max(1, Math.floor(Number(query.get("page")) || 1));
      const reqSource = String(query.get("source") || "all").trim().toLowerCase() || "all";
      if (/^\/updates-24h\/?$/i.test(category)) {
        const [cpRes, mlLiveNew] = await Promise.all([
          isCinePulseConfigured()
            ? fetchCinePulseApi("updates-24h", new URLSearchParams({ source: reqSource, lang: query.get("lang") || "en" }), { timeoutMs: 14000 }).catch(() => null)
            : Promise.resolve(null),
          reqSource !== "moviebox" ? getMlbdCatalog({ path: "/new", page: 1 }).catch(() => null) : Promise.resolve(null)
        ]);
        const norm = cpRes?.ok && cpRes?.data ? normalizeCinePulsePayload("updates-24h", cpRes.data) : null;
        const mlItems = (Array.isArray(norm?.movielinkbd?.items) && norm.movielinkbd.items.length)
          ? norm.movielinkbd.items
          : (Array.isArray(mlLiveNew?.items) && mlLiveNew.items.length ? mlLiveNew.items : (Array.isArray(mergedHomeCache?.payload?.mlbdLatest) ? mergedHomeCache.payload.mlbdLatest : []));
        const mbItems = reqSource === "movielinkbd" ? [] : (Array.isArray(norm?.moviebox?.items) ? norm.moviebox.items : []);
        const raw = [...mlItems, ...mbItems];
        const items = dedupeCatalogItems(raw).filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x)).map(compactCatalogCard);
        const paged = paginateCatalogItems(items, page, CATALOG_PAGE_SIZE);
        setApiNoEdgeCache(res, paged.items.length ? 30 : 0);
        return res.json({ ok: true, category, heading: "Last 24h Updates", ...paged });
      }
      if (/^\/ott\//i.test(category)) {
        const spec = resolvePlatformSpec(category);
        const out = await getSwrJsonCached(
          `api:catalog:ott:v5:${spec.key}:${reqSource}:${page}`,
          {
            freshMs: 300000,
            staleMs: 900000,
            isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
          },
          async () => {
            const p = await buildAccuratePlatformPayload(category, page, query);
            const items = Array.isArray(p?.items) ? p.items : [];
            const rawTotalPages = Math.max(1, Number(p?.totalPages || page));
            const totalPages = items.length > 0 ? Math.max(page, rawTotalPages) : Math.max(1, Math.min(page, rawTotalPages));
            const hasMore = items.length > 0 && page < totalPages;
            return {
              ok: true,
              category,
              heading: spec.label,
              page,
              perPage: items.length || CATALOG_PAGE_SIZE,
              totalCount: items.length,
              totalPages,
              maxPage: totalPages,
              hasMore,
              items
            };
          }
        );
        const hasItems = Array.isArray(out?.payload?.items) && out.payload.items.length > 0;
        return sendPreGzipped(req, res, out, hasItems ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
      }
      if (/^\/web\//i.test(category) && isCinePulseConfigured()) {
        const cpOut = await getSwrJsonCached(
          `api:cp-catalog:${category.toLowerCase()}:${reqSource}:${page}`,
          { freshMs: 90000, staleMs: 420000, isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0) },
          async () => {
            const cpRes = await fetchCinePulseApi("catalog", new URLSearchParams({ category, page: String(page), source: reqSource }), { timeoutMs: 14000 });
            if (cpRes.ok && cpRes.data) {
              const norm = normalizeCinePulsePayload("catalog", cpRes.data);
              const items = dedupeCatalogItems(norm.items || []).filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x)).map(compactCatalogCard);
              return { ok: true, category, page, totalPages: items.length >= 20 ? page + 1 : page, hasMore: items.length >= 20, items };
            }
            return { ok: true, category, page, totalPages: page, hasMore: false, items: [] };
          }
        );
        if (cpOut?.payload?.items?.length) {
          return sendPreGzipped(req, res, cpOut, "public, max-age=30, s-maxage=0, must-revalidate");
        }
      }
      const extraQuery = ["channelId", "genre", "country", "year", "sort", "classify"].some(k => query.has(k));
      const normCat = category.toLowerCase().replace(/\/+$/, "") || "/";
      const cacheKey = `api:catalog:${normCat}:${reqSource}:${page}`;
      const out = await getSwrJsonCached(
        cacheKey,
        {
          freshMs: 90000,
          staleMs: 600000,
          bypass: extraQuery,
          isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
        },
        async () => {
          const unified = await buildUnifiedCatalogPayload(category, page, query);
          if ((!unified?.items || !unified.items.length) && isCinePulseConfigured()) {
            const cpRes = await fetchCinePulseApi("catalog", new URLSearchParams({ category, page: String(page), source: reqSource }), { timeoutMs: 12000 });
            if (cpRes.ok && cpRes.data) {
              const norm = normalizeCinePulsePayload("catalog", cpRes.data);
              if (Array.isArray(norm.items) && norm.items.length) {
                unified.items = dedupeCatalogItems(norm.items).filter(x => x && !isNigerianContent(x)).map(compactCatalogCard);
              }
            }
          }
          return unified;
        }
      );
      const hasItems = Array.isArray(out?.payload?.items) && out.payload.items.length > 0;
      return sendPreGzipped(req, res, out, hasItems ? "public, max-age=30, s-maxage=0, must-revalidate" : "no-store");
    }

    let mbCacheKey = "";
    const bypassMbStreamCache = query.get("fresh") === "1" || query.get("bypassCache") === "1";
    if (legacy === "stream") {
      mbCacheKey = `mb:${query.get("subjectId") || ""}:${query.get("path") || ""}:${query.get("se") || 0}:${query.get("ep") || 0}:${query.get("dubLock") === "1" ? 1 : 0}`;
      const cachedMbStream = bypassMbStreamCache ? null : getCachedStreamResolution(mbCacheKey);
      if (cachedMbStream) {
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json(cachedMbStream);
      }
    }

    let payload = null;
    if (legacy === "details") {
      const detKey = `api:details:mb:${reqPath}:${query.get("subjectId") || ""}:${query.get("id") || ""}:${query.get("dubLock") === "1" ? "1" : "0"}`;
      const detOut = await getSwrJsonCached(
        detKey,
        {
          freshMs: 120000,
          staleMs: 600000,
          bypass: bypassMbStreamCache,
          isCacheable: d => Boolean(d?.ok !== false && d?.detail && d.detail.hasResource !== false)
        },
        async () => {
          let p = await handleMovieBoxRoute("details", query);
          if (isCinePulseConfigured() && (!p || p.ok === false || !p.detail || p.detail?.hasResource === false)) {
            const cpRes = await fetchCinePulseApi("details", query, { timeoutMs: 12000 }).catch(() => null);
            if (cpRes?.ok && cpRes.data) {
              const normCp = normalizeCinePulsePayload("details", cpRes.data);
              if (normCp && normCp.ok !== false) p = normCp;
            }
          }
          return p;
        }
      );
      payload = detOut?.payload;
      if (payload?.detail && payload.detail.hasResource !== false && isUsableRelayJson(incomingUrl.pathname, payload)) {
        return sendPreGzipped(req, res, detOut, "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
      }
    } else {
      payload = await handleMovieBoxRoute(legacy, query);
    }
    if (
      isCinePulseConfigured() &&
      ["details", "captions", "related", "comments", "staff"].includes(legacy) &&
      (!payload || payload.ok === false ||
        (legacy === "details" && (!payload.detail || payload.detail?.hasResource === false)) ||
        (legacy === "captions" && !(Array.isArray(payload.captions) && payload.captions.length) && !(Array.isArray(payload.subtitles) && payload.subtitles.length)) ||
        (legacy === "related" && !(Array.isArray(payload.items) && payload.items.some(x => x?.poster || x?.rawPoster))) ||
        (legacy === "comments" && !(Array.isArray(payload.comments) && payload.comments.length) && !(Array.isArray(payload.items) && payload.items.length)) ||
        (legacy === "staff" && !(Array.isArray(payload.items) && payload.items.length) && !payload.staff))
    ) {
      const cpRes = await fetchCinePulseApi(legacy, query, { timeoutMs: 12000 }).catch(() => null);
      if (cpRes?.ok && cpRes.data) {
        const normCp = normalizeCinePulsePayload(legacy, cpRes.data);
        if (normCp && normCp.ok !== false) {
          payload = normCp;
        }
      }
    }
    if (legacy === "related") {
      const reqSubjId = String(query.get("subjectId") || "").trim();
      const reqRelPath = String(query.get("path") || "").trim();
      const rawItems = Array.isArray(payload?.items) ? payload.items : [];
      const postered = rawItems.filter(x => x?.path && (x?.poster || x?.rawPoster));
      if (!postered.length) {
        const cachedHome = mergedHomeCache?.payload;
        let pool = [
          ...(Array.isArray(cachedHome?.recentlyUploaded) ? cachedHome.recentlyUploaded : []),
          ...(Array.isArray(cachedHome?.mlbdTrending) ? cachedHome.mlbdTrending : []),
          ...(Array.isArray(cachedHome?.mlbdLatest) ? cachedHome.mlbdLatest : []),
          ...(Array.isArray(cachedHome?.curated?.hindiMovies) ? cachedHome.curated.hindiMovies : []),
          ...(Array.isArray(cachedHome?.curated?.hindiSeries) ? cachedHome.curated.hindiSeries : []),
          ...(Array.isArray(cachedHome?.trending) ? cachedHome.trending : [])
        ];
        if (!pool.some(x => x?.path && (x?.poster || x?.rawPoster))) {
          const [mlHomeRes, mlTrendRes] = await Promise.allSettled([
            getMlbdHomeFeed(),
            getMlbdCatalog({ path: "/mostwatch/7d", page: 1 })
          ]);
          const mlHome = mlHomeRes.status === "fulfilled" ? mlHomeRes.value : null;
          const mlTrend = mlTrendRes.status === "fulfilled" ? mlTrendRes.value : null;
          pool = [
            ...(Array.isArray(mlTrend?.items) ? mlTrend.items : []),
            ...(Array.isArray(mlHome?.trending) ? mlHome.trending : []),
            ...(Array.isArray(mlHome?.latest) ? mlHome.latest : []),
            ...((Array.isArray(mlHome?.sections) ? mlHome.sections : []).flatMap(s => s?.items || []))
          ];
        }
        const fallbackItems = dedupeCatalogItems(pool)
          .filter(x =>
            x?.path &&
            (x?.poster || x?.rawPoster) &&
            !isNigerianContent(x) &&
            !isMusicOrClipSubject(x) &&
            (!reqSubjId || String(x.subjectId || "") !== reqSubjId) &&
            (!reqRelPath || x.path !== reqRelPath)
          )
          .slice(0, 18)
          .map(compactCatalogCard);
        if (fallbackItems.length) {
          payload = { ...(payload && typeof payload === "object" ? payload : {}), ok: true, items: fallbackItems };
        }
      } else {
        const rest = rawItems.filter(x => x?.path && !(x?.poster || x?.rawPoster));
        payload = { ...payload, ok: true, items: [...postered, ...rest].slice(0, 18) };
      }
    }
    if (payload && payload.ok === false && /^Unknown MovieBox API endpoint/i.test(payload.error || "")) {
      return res.status(404).json(payload);
    }
    if (legacy === "stream") {
      payload = await probeAndRankStreamPayload(payload);
      let curSources = Array.isArray(payload?.sources)
        ? payload.sources
        : Array.isArray(payload?.stream?.sources)
          ? payload.stream.sources
          : [];
      let sourceCount = curSources.length;
      const isTrailerOnlyInitial = Boolean(
        payload?.isTrailer ||
        payload?.stream?.isTrailer ||
        (sourceCount > 0 && curSources.every(s => s?.isTrailer))
      );
      const hasHealthyPlayable = curSources.some(s => !s?.isTrailer && s?.serverOk !== false);
      const reqTitle = String(query.get("title") || "").trim();
      const applyFullStreamBackup = async (backupSources, backupSubs, providerTag) => {
        const cleanFull = backupSources.filter(s => s && !s.isTrailer);
        const existingFull = curSources.filter(s => s && !s.isTrailer);
        const merged = cleanFull.length ? [...existingFull, ...cleanFull] : [...curSources, ...backupSources];
        payload = await probeAndRankStreamPayload({
          ...(payload && typeof payload === "object" ? payload : { ok: true }),
          ok: true,
          ...(cleanFull.length ? { isTrailer: false } : {}),
          ...(payload?.stream && cleanFull.length
            ? { stream: { ...payload.stream, isTrailer: false, hasResource: true } }
            : {}),
          sources: merged,
          subtitles: Array.isArray(payload?.subtitles) && payload.subtitles.length ? payload.subtitles : (backupSubs || []),
          backupFrom: providerTag
        });
        curSources = Array.isArray(payload?.sources) ? payload.sources : [];
        sourceCount = curSources.length;
      };

      if ((sourceCount === 0 || (!hasHealthyPlayable && !payload?.isUpcoming)) && reqTitle) {
        try {
          const wantMovie = (Number(query.get("se") || 0) || 0) === 0;
          const mlbdBackup = await Promise.race([
            findExactTitleMlbdBackup(reqTitle, wantMovie),
            new Promise(r => setTimeout(() => r(null), (sourceCount > 0 && !isTrailerOnlyInitial) ? 1200 : 2800))
          ]);
          if (mlbdBackup?.path) {
            const bStream = await Promise.race([
              getMlbdStream({
                path: mlbdBackup.path,
                se: query.get("se") || 0,
                ep: query.get("ep") || 1,
                title: reqTitle
              }),
              new Promise(r => setTimeout(() => r(null), (sourceCount > 0 && !isTrailerOnlyInitial) ? 1500 : 4500))
            ]);
            const bSources = Array.isArray(bStream?.sources) ? bStream.sources : [];
            if (bSources.length) {
              await applyFullStreamBackup(bSources, bStream.subtitles, "moviestreambd");
            }
          }
        } catch {}
      }
      const stillNeedsFull = !curSources.some(s => !s?.isTrailer && s?.serverOk !== false) && !payload?.isUpcoming;
      if ((sourceCount === 0 || stillNeedsFull) && isCinePulseConfigured()) {
        try {
          const cpStreamRes = await fetchCinePulseApi("stream", query, { timeoutMs: 12000 });
          if (cpStreamRes.ok && cpStreamRes.data) {
            const normCpStream = normalizeCinePulsePayload("stream", cpStreamRes.data);
            const cpSources = Array.isArray(normCpStream?.sources)
              ? normCpStream.sources
              : Array.isArray(normCpStream?.stream?.sources)
                ? normCpStream.stream.sources
                : [];
            if (cpSources.length) {
              await applyFullStreamBackup(cpSources, normCpStream.subtitles || normCpStream.stream?.subtitles || [], "cinepulse");
            }
          }
        } catch {}
      }
      const stillOnlyTrailerOrEmpty = (sourceCount === 0 || curSources.every(s => s?.isTrailer)) && !payload?.isUpcoming;
      if (stillOnlyTrailerOrEmpty && reqTitle) {
        try {
          const seNum = Number.parseInt(query.get("se") || "0", 10) || 0;
          const epNum = Number.parseInt(query.get("ep") || "1", 10) || 1;
          const embedBackups = await buildImdbEmbedBackupSources({
            title: reqTitle,
            year: String(query.get("year") || ""),
            isSeries: seNum > 0,
            se: seNum || 1,
            ep: epNum,
            language: String(query.get("language") || payload?.language || "")
          });
          if (embedBackups.length) {
            payload = {
              ...(payload && typeof payload === "object" ? payload : { ok: true }),
              ok: true,
              isTrailer: false,
              ...(payload?.stream ? { stream: { ...payload.stream, isTrailer: false, hasResource: true, sources: embedBackups } } : {}),
              sources: embedBackups,
              backupFrom: "imdb-cloud"
            };
            curSources = embedBackups;
            sourceCount = embedBackups.length;
          }
        } catch {}
      }
      const evt = {
        title: reqTitle,
        subjectId: query.get("subjectId") || "",
        se: query.get("se") || "0",
        ep: query.get("ep") || "0",
        status: payload?.ok === false && sourceCount === 0 ? 502 : 200,
        sourceCount,
        message: payload?.message || payload?.error || "",
        durationMs: Date.now() - startedAt
      };
      if (sourceCount > 0) {
        setCachedStreamResolution(mbCacheKey, payload);
      }
      recordStreamEvent(evt);
      if (sourceCount === 0 || evt.status >= 400) {
        console.warn("[MovieBox stream empty/error]", JSON.stringify(evt));
      }
    }
    const statusCode = payload?.ok === false && !(Array.isArray(payload?.sources) && payload.sources.length) ? 502 : 200;
    if (
      legacy !== "status" &&
      hasConfiguredCfRelay() &&
      (statusCode >= 400 || !isUsableRelayJson(incomingUrl.pathname, payload))
    ) {
      const relayMaxAge = (legacy === "stream" || legacy === "sports") ? 0 : legacy === "details" ? 60 : 30;
      if (await relayJsonToExpress(req, res, incomingUrl.pathname + incomingUrl.search, relayMaxAge)) {
        markCfAutoPreferredIfConfigured();
        return;
      }
    }
    if (legacy === "status" && payload && typeof payload === "object") {
      payload.recentStreamEvents = recentStreamEvents.slice(0, 15);
      payload.cinepulseConfigured = isCinePulseConfigured();
      payload.activeMlbdMirror = getActiveMlbdReferer();
      payload.cloudflareRelay = getCloudflareRelayConfig();
    }
    const cacheMaxAge = (legacy === "stream" || legacy === "sports")
      ? 0
      : legacy === "details"
        ? (payload?.detail?.hasResource !== false ? 60 : 0)
        : statusCode === 200
          ? 30
          : 0;
    setApiNoEdgeCache(res, cacheMaxAge);
    return res.status(statusCode).json(payload);
  } catch (error) {
    console.warn(`[MovieBox API fallback] ${legacy}:`, error?.message || error);
    if (legacy !== "status" && hasConfiguredCfRelay()) {
      const relayMaxAge = (legacy === "stream" || legacy === "sports") ? 0 : legacy === "details" ? 60 : 30;
      if (await relayJsonToExpress(req, res, incomingUrl.pathname + incomingUrl.search, relayMaxAge)) {
        markCfAutoPreferredIfConfigured();
        return;
      }
    }
    if (isCinePulseConfigured()) {
      const cpRoute = legacy === "shorts" ? "reels" : legacy === "sports" ? "sports/matches" : legacy;
      const cpQuery = new URLSearchParams(query);
      if (legacy === "shorts" && !cpQuery.has("type")) cpQuery.set("type", "all");
      if (legacy === "catalog" && cpQuery.has("path") && !cpQuery.has("category")) {
        cpQuery.set("category", cpQuery.get("path"));
        cpQuery.delete("path");
      }
      if (legacy === "platform" && cpQuery.has("name") && !cpQuery.has("platform")) {
        cpQuery.set("platform", cpQuery.get("name"));
        cpQuery.delete("name");
      }
      const cpRes = await fetchCinePulseApi(cpRoute, cpQuery, {
        accept: req.get("accept") || "application/json",
        timeoutMs: 15000
      });
      if (cpRes.ok && cpRes.data) {
        res.setHeader("Cache-Control", "no-store");
        return res.json(normalizeCinePulsePayload(cpRoute, cpRes.data));
      }
    }
    const fallback = handleMockMovieApi(legacy, query, getBaseUrl(req));
    if (legacy === "stream") {
      const sourceCount = Array.isArray(fallback?.stream?.sources) ? fallback.stream.sources.length : 0;
      recordStreamEvent({
        title: query.get("title") || "",
        subjectId: query.get("subjectId") || "",
        se: query.get("se") || "0",
        ep: query.get("ep") || "0",
        status: 200,
        sourceCount,
        fallback: true,
        error: error?.message || String(error),
        durationMs: Date.now() - startedAt
      });
    }
    res.setHeader("Cache-Control", "no-store");
    return res.json(fallback);
  }
});

// Fast SWR cache for merged /api/movie-api/home payload + pre-gzipped buffer + generic API SWR LRU
const HOME_FRESH_MS = 2 * 60 * 1000;
const HOME_STALE_MS = 60 * 60 * 1000;
const HOME_SNAPSHOT_PATH = path.join(__dirname, ".moviestream-home-snapshot.json");
const HOME_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
let mergedHomeCache = null;
let mergedHomeInFlight = null;
let lastHomeSnapshotSavedAt = 0;

function loadHomeSnapshotFromDisk() {
  try {
    if (!fs.existsSync(HOME_SNAPSHOT_PATH)) return null;
    const raw = fs.readFileSync(HOME_SNAPSHOT_PATH, "utf8");
    if (!raw || raw.length < 200) return null;
    const parsed = JSON.parse(raw);
    const builtAt = Number(parsed?.builtAt || 0);
    const payload = parsed?.payload;
    if (!payload || payload.ok !== true || payload.isMockFallback) return null;
    if (builtAt && Date.now() - builtAt > HOME_SNAPSHOT_MAX_AGE_MS) return null;
    const jsonStr = JSON.stringify(payload);
    // Mark builtAt slightly stale so first boot serves instantly while immediately refreshing live data in background
    const effectiveBuiltAt = Math.min(builtAt || Date.now(), Date.now() - HOME_FRESH_MS - 1000);
    return { payload, jsonStr, gzipBuf: null, builtAt: effectiveBuiltAt };
  } catch {
    return null;
  }
}

function saveHomeSnapshotToDisk(entry) {
  if (!entry?.payload || entry.payload.ok !== true || entry.payload.isMockFallback) return;
  const now = Date.now();
  if (now - lastHomeSnapshotSavedAt < 60_000) return;
  lastHomeSnapshotSavedAt = now;
  try {
    const tmpPath = `${HOME_SNAPSHOT_PATH}.tmp`;
    const body = JSON.stringify({ builtAt: entry.builtAt || now, payload: entry.payload });
    fs.promises.writeFile(tmpPath, body, "utf8")
      .then(() => fs.promises.rename(tmpPath, HOME_SNAPSHOT_PATH))
      .catch(() => {});
  } catch {}
}

const SWR_MAX_ENTRIES = 90;
const swrApiCache = new Map();
const swrInFlight = new Map();

function setSwrEntry(key, entry) {
  if (swrApiCache.has(key)) swrApiCache.delete(key);
  swrApiCache.set(key, entry);
  while (swrApiCache.size > SWR_MAX_ENTRIES) {
    const oldestKey = swrApiCache.keys().next().value;
    if (oldestKey === undefined) break;
    swrApiCache.delete(oldestKey);
  }
}

async function encodePreGzipped(payload) {
  const jsonStr = JSON.stringify(payload);
  const gzipBuf = jsonStr.length >= 768
    ? await gzipAsync(Buffer.from(jsonStr, "utf8"), { level: 4 }).catch(() => null)
    : null;
  return { payload, jsonStr, gzipBuf, builtAt: Date.now() };
}

function setApiNoEdgeCache(res, browserMaxAge = 0) {
  const age = Math.max(0, Number(browserMaxAge) || 0);
  res.setHeader("Cache-Control", age > 0 ? `public, max-age=${age}, s-maxage=0, must-revalidate` : "no-store");
  res.setHeader("CDN-Cache-Control", "no-store");
  res.setHeader("Cloudflare-CDN-Cache-Control", "no-store");
}

function sendPreGzipped(req, res, out, cacheHeader) {
  if (cacheHeader) res.setHeader("Cache-Control", cacheHeader);
  const noEdge = !cacheHeader || cacheHeader === "no-store" || /\bs-maxage=0\b/i.test(cacheHeader);
  if (noEdge) {
    res.setHeader("CDN-Cache-Control", "no-store");
    res.setHeader("Cloudflare-CDN-Cache-Control", "no-store");
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const acceptEnc = String(req.headers["accept-encoding"] || "");
  if (/\bgzip\b/i.test(acceptEnc) && out?.jsonStr) {
    if (!out.gzipBuf && out.jsonStr.length >= 768) {
      try {
        out.gzipBuf = gzipSync(Buffer.from(out.jsonStr, "utf8"), { level: 4 });
      } catch {}
    }
    if (out.gzipBuf) {
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Content-Length", String(out.gzipBuf.length));
      return res.status(200).end(out.gzipBuf);
    }
  }
  return res.status(200).send(out.jsonStr);
}

function isSwrAuthOrForbiddenError(err) {
  const st = Number(err?.status || 0);
  return st === 401 || st === 403 || Boolean(err?.isAuthError) || Boolean(err?.isCloudflareBlock);
}

async function getSwrJsonCached(key, opts = {}, builderFn) {
  const { freshMs = 60000, staleMs = 300000, bypass = false, isCacheable = null } = opts;
  if (bypass) {
    const raw = await builderFn();
    return await encodePreGzipped(raw);
  }
  const now = Date.now();
  let hit = swrApiCache.get(key);
  // Never serve a cached payload that no longer satisfies this route's cache policy.
  if (hit && isCacheable && !isCacheable(hit.payload)) {
    swrApiCache.delete(key);
    hit = null;
  }
  if (hit && now - hit.builtAt < freshMs) {
    return hit;
  }
  const refresh = () => {
    if (swrInFlight.has(key)) return swrInFlight.get(key);
    const p = Promise.resolve()
      .then(() => builderFn())
      .then(async payload => {
        const out = await encodePreGzipped(payload);
        if (!isCacheable || isCacheable(payload)) {
          setSwrEntry(key, out);
        }
        return out;
      })
      .catch(err => {
        if (isSwrAuthOrForbiddenError(err)) {
          swrApiCache.delete(key);
        }
        throw err;
      })
      .finally(() => {
        swrInFlight.delete(key);
      });
    swrInFlight.set(key, p);
    return p;
  };
  if (hit && now - hit.builtAt < staleMs) {
    refresh().catch(() => {});
    return hit;
  }
  try {
    return await refresh();
  } catch (err) {
    if (hit && !isSwrAuthOrForbiddenError(err)) return hit;
    throw err;
  }
}

function parseUploadCandidateMs(raw, nowLimit) {
  if (!raw) return 0;
  let ms = 0;
  if (typeof raw === "number") {
    ms = raw < 1e12 ? raw * 1000 : raw;
  } else {
    const s = String(raw).trim();
    if (!s || /^(?:19|20)\d{2}$/.test(s)) return 0;
    const lower = s.toLowerCase();
    if (/^\d{9,16}$/.test(s)) {
      const n = Number(s);
      ms = n < 1e12 ? n * 1000 : n;
    } else if (/\b(?:just now|now|today)\b/.test(lower)) {
      ms = Date.now();
    } else if (/\byesterday\b/.test(lower)) {
      ms = Date.now() - 86400 * 1000;
    } else {
      const ago = /(\d+)\s*(sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|years?)\s*ago/i.exec(lower);
      if (ago) {
        const n = Number(ago[1]) || 1;
        const u = ago[2].toLowerCase();
        const mult = u.startsWith("sec") ? 1000 : u.startsWith("min") ? 60000 : u.startsWith("h") ? 3600000 : u.startsWith("d") ? 86400000 : u.startsWith("w") ? 604800000 : u.startsWith("mo") ? 2592000000 : 31536000000;
        ms = Math.max(1, Date.now() - n * mult);
      } else {
        const parsed = Date.parse(s);
        if (Number.isFinite(parsed) && parsed > 0) ms = parsed;
      }
    }
  }
  return ms > 0 && ms <= nowLimit ? ms : 0;
}

function parseExactUploadMs(item) {
  if (!item || typeof item !== "object") return 0;
  const nowLimit = Date.now() + 12 * 3600 * 1000;
  let best = 0;
  for (const raw of [item.uploadedAtMs, item.uploadTimestamp]) {
    const ms = parseUploadCandidateMs(raw, nowLimit);
    if (ms > best) best = ms;
  }
  if (best === 0 && !item.fromArchive) {
    for (const raw of [item.uploadTime, item.updatedAt, item.createdAt]) {
      const ms = parseUploadCandidateMs(raw, nowLimit);
      if (ms > best) best = ms;
    }
  }
  return best;
}

function parseHomeRecencyMs(item) {
  if (!item || typeof item !== "object") return 0;
  const up = parseExactUploadMs(item);
  if (up > 0) return up;
  const nowLimit = Date.now() + 12 * 3600 * 1000;
  const rel = item.releaseDate || item.appointmentDate || (item.year && /^\d{4}$/.test(String(item.year)) ? `${item.year}-01-01` : "");
  const relMs = rel ? Date.parse(String(rel)) : 0;
  return Number.isFinite(relMs) && relMs > 0 && relMs <= nowLimit ? relMs : 0;
}

function getCatalogReleaseTimestamp(item) {
  const nowLimit = Date.now() + 12 * 3600 * 1000;
  const relRaw = item?.releaseDate || item?.appointmentDate || "";
  if (relRaw) {
    const t = Date.parse(String(relRaw));
    if (Number.isFinite(t) && t > 0) return t;
  }
  const yr = Number(String(item?.year || "").match(/\b(19\d\d|20\d\d)\b/)?.[1] || 0);
  if (yr >= 1900) {
    const yt = Date.parse(`${yr}-01-01`);
    if (Number.isFinite(yt) && yt > 0 && yt <= nowLimit) return yt;
  }
  return 0;
}

function sortCatalogNewestFirst(items = []) {
  const nowLimit = Date.now() + 12 * 3600 * 1000;
  const mlbdDirectOk = isMlbdDirectPlaybackAvailable();
  return [...(Array.isArray(items) ? items : [])]
    .map((item, idx) => {
      const up = parseExactUploadMs(item);
      const rel = getCatalogReleaseTimestamp(item);
      const isFuture = rel > nowLimit && up === 0;
      const isLiveUpdate = !item?.fromArchive ? 1 : 0;
      const recency = up > 0 ? up : rel;
      const hasPoster = item?.poster || item?.previewImage ? 1 : 0;
      const isDirect = (mlbdDirectOk || item?.source !== "movielinkbd" || item?.mbSubjectId) ? 1 : 0;
      return { item, idx, up, recency, isFuture, isLiveUpdate, hasPoster, isDirect };
    })
    .sort((a, b) => {
      if (a.isFuture !== b.isFuture) return a.isFuture ? 1 : -1;
      if (a.isFuture && b.isFuture) return a.recency - b.recency;
      if (!mlbdDirectOk && b.isDirect !== a.isDirect) return b.isDirect - a.isDirect;
      if (b.recency !== a.recency) return b.recency - a.recency;
      if (b.isLiveUpdate !== a.isLiveUpdate) return b.isLiveUpdate - a.isLiveUpdate;
      if (Boolean(b.up > 0) !== Boolean(a.up > 0)) return b.up > 0 ? 1 : -1;
      if (b.up !== a.up) return b.up - a.up;
      if (b.hasPoster !== a.hasPoster) return b.hasPoster - a.hasPoster;
      if (b.isDirect !== a.isDirect) return b.isDirect - a.isDirect;
      return (Number(b.item?.views) || 0) - (Number(a.item?.views) || 0) || a.idx - b.idx;
    })
    .map(x => x.item);
}

function decodeCardHtmlEntities(str = "") {
  const s = String(str || "");
  if (!s || !s.includes("&")) return s;
  return s
    .replace(/&rsquo;|&lsquo;|&#8217;|&#8216;|&#39;|&#039;/gi, "'")
    .replace(/&rdquo;|&ldquo;|&#8220;|&#8221;|&quot;/gi, "\"")
    .replace(/&ndash;|&#8211;/gi, "-")
    .replace(/&mdash;|&#8212;/gi, "—")
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : "";
    });
}

function normalizeCatalogDedupeKey(item) {
  if (!item || typeof item !== "object") return "";
  const rawTitle = decodeCardHtmlEntities(String(item.title || "")).trim();
  if (!rawTitle) return String(item.path || item.subjectId || item.id || "").trim().toLowerCase();
  const canonical = normalizeCatalogTitleKey(rawTitle, { preserveSeason: true });
  const kind = item.isSeries ? "s" : (item.isAnime ? "a" : "m");
  if (canonical.length >= 3) return `${kind}:${canonical}`;
  return String(item.path || item.subjectId || item.id || canonical).trim().toLowerCase();
}

function pickBetterCatalogItem(prev, next) {
  if (!prev) return next;
  if (!next) return prev;
  const mergeMeta = (winner, loser) => {
    const winUp = parseExactUploadMs(winner);
    const loseUp = parseExactUploadMs(loser);
    const eitherLive = !winner?.fromArchive || !loser?.fromArchive;
    const bestUp = Math.max(winUp, loseUp);
    if ((bestUp > winUp) || (eitherLive && winner?.fromArchive)) {
      return {
        ...winner,
        ...(bestUp > 0 ? { uploadedAtMs: bestUp } : {}),
        uploadTime: winner.uploadTime || loser.uploadTime,
        ...(eitherLive ? { fromArchive: false } : {})
      };
    }
    return winner;
  };
  const mlbdDirectOk = isMlbdDirectPlaybackAvailable();
  const prevPoster = prev?.poster || prev?.previewImage ? 1 : 0;
  const nextPoster = next?.poster || next?.previewImage ? 1 : 0;
  if (nextPoster !== prevPoster) {
    return nextPoster > prevPoster ? mergeMeta(next, prev) : mergeMeta(prev, next);
  }
  const prevMb = prev?.mbSubjectId || prev?.source !== "movielinkbd" ? 1 : 0;
  const nextMb = next?.mbSubjectId || next?.source !== "movielinkbd" ? 1 : 0;
  if (!mlbdDirectOk && nextMb !== prevMb) {
    return nextMb > prevMb ? mergeMeta(next, prev) : mergeMeta(prev, next);
  }
  const prevUp = parseExactUploadMs(prev);
  const nextUp = parseExactUploadMs(next);
  if (nextUp !== prevUp) return nextUp > prevUp ? mergeMeta(next, prev) : mergeMeta(prev, next);
  if (Boolean(!next?.fromArchive) !== Boolean(!prev?.fromArchive)) {
    return !next?.fromArchive ? mergeMeta(next, prev) : mergeMeta(prev, next);
  }
  if (nextMb !== prevMb) return nextMb > prevMb ? mergeMeta(next, prev) : mergeMeta(prev, next);
  return mergeMeta(prev, next);
}

function dedupeCatalogItems(items = []) {
  const byKey = new Map();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const key = normalizeCatalogDedupeKey(item);
    if (!key) continue;
    byKey.set(key, pickBetterCatalogItem(byKey.get(key), item));
  }
  return [...byKey.values()];
}

function compactHomeCard(item) {
  if (!item || typeof item !== "object") return item;
  const cleanTitle = decodeCardHtmlEntities(item.title || "");
  const cleanSearch = decodeCardHtmlEntities(item.searchTitle || "");
  const poster = item.poster || item.previewImage || "";
  const rawPoster = item.rawPoster || "";
  const out = {
    id: item.id,
    subjectId: item.subjectId,
    path: item.path,
    detailPath: item.detailPath,
    title: cleanTitle,
    ...(cleanSearch && cleanSearch !== cleanTitle ? { searchTitle: cleanSearch } : {}),
    poster,
    ...(rawPoster && rawPoster !== poster ? { rawPoster } : {}),
    quality: item.quality,
    language: item.language,
    country: item.country,
    genre: item.genre,
    type: item.type,
    typeBadge: item.typeBadge,
    ...(item.isSeries ? { isSeries: true } : {}),
    ...(item.isMovie ? { isMovie: true } : {}),
    ...(item.isAnime ? { isAnime: true } : {}),
    ...(item.isAdult === true ? { isAdult: true } : {}),
    ...(item.isUpcoming ? { isUpcoming: true } : {}),
    year: item.year,
    rating: item.rating,
    releaseDate: item.releaseDate,
    uploadTime: item.uploadTime,
    uploadedAtMs: item.uploadedAtMs,
    ...(item.duration > 0 ? { duration: item.duration } : {}),
    ...(item.platform ? { platform: item.platform } : {}),
    source: item.source,
    mbSubjectId: item.mbSubjectId,
    mbDetailPath: item.mbDetailPath,
    ...(item._hindiCatalog ? { _hindiCatalog: true } : {})
  };
  for (const k of Object.keys(out)) {
    if (out[k] === undefined || out[k] === "") delete out[k];
  }
  if (item.hasResource === false) out.hasResource = false;
  return out;
}

async function getMovieBoxExclusionSet(mbPlatformName) {
  const key = String(mbPlatformName || "").trim();
  if (!key) return { blockedIds: new Set(), blockedTitles: new Set() };
  try {
    const res = await getSwrJsonCached(
      `mb:excl:${key.toLowerCase()}`,
      {
        freshMs: 300000,
        staleMs: 900000,
        isCacheable: d => Boolean(d && Array.isArray(d.ids) && d.ids.length > 0)
      },
      async () => {
        const mb = await Promise.race([
          handleMovieBoxRoute("platform", new URLSearchParams({ platform: key, page: "1" })),
          new Promise(r => setTimeout(() => r(null), 2800))
        ]).catch(() => null);
        const list = Array.isArray(mb?.items) ? mb.items : [];
        const ids = list.map(x => String(x?.subjectId || "")).filter(Boolean);
        const titles = list
          .map(x => normalizeMatchText(cleanPlatformLookupTitle(x?.searchTitle || x?.title || "").title))
          .filter(Boolean);
        return { ids, titles };
      }
    );
    const p = res?.payload || {};
    return {
      blockedIds: new Set(Array.isArray(p.ids) ? p.ids : []),
      blockedTitles: new Set(Array.isArray(p.titles) ? p.titles : [])
    };
  } catch {
    return { blockedIds: new Set(), blockedTitles: new Set() };
  }
}

async function getCuratedAppleTvPlusItems() {
  try {
    const out = await getSwrJsonCached(
      "api:curated:appletv:v3",
      {
        freshMs: 1800000,
        staleMs: 7200000,
        isCacheable: d => Array.isArray(d?.items) && d.items.length > 0
      },
      async () => {
        const q = {
          query: `query {
            popularTitles(country: "US", first: 36, filter: { packages: ["atp"] }) {
              edges {
                node {
                  objectType
                  ... on MovieOrShow {
                    content(country: "US", language: "en") {
                      title
                      originalReleaseYear
                    }
                    offers(country: "US", platform: WEB) {
                      monetizationType
                      package {
                        clearName
                      }
                    }
                  }
                }
              }
            }
          }`
        };
        const j = await fetch("https://apis.justwatch.com/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
          body: JSON.stringify(q),
          signal: AbortSignal.timeout(3500)
        }).then(r => (r.ok ? r.json() : null)).catch(() => null);

        const edges = Array.isArray(j?.data?.popularTitles?.edges) ? j.data.popularTitles.edges : [];
        const targets = [];
        for (const edge of edges) {
          const node = edge?.node;
          const content = node?.content;
          if (!content?.title) continue;
          const yr = Number(content.originalReleaseYear || 0);
          const isShow = node.objectType === "SHOW";
          // Focus on genuine Apple TV+ series and modern Apple TV+ films (Apple TV+ launched late 2019)
          if (!isShow && yr > 0 && yr < 2020) continue;
          const hasAtpFlat = (Array.isArray(node.offers) ? node.offers : []).some(
            o => o?.monetizationType === "FLATRATE" && mapExternalPlatformLabel(o?.package?.clearName || "") === "appletv"
          );
          if (!hasAtpFlat) continue;
          targets.push({ title: content.title, year: yr, isShow });
          if (targets.length >= 20) break;
        }

        const matched = [];
        const concurrency = 6;
        let cursor = 0;
        async function worker() {
          while (cursor < targets.length) {
            const t = targets[cursor++];
            try {
              const [mbS, mlS] = await Promise.allSettled([
                Promise.race([
                  handleMovieBoxRoute("search", new URLSearchParams({ q: t.title, page: "1" })),
                  new Promise(r => setTimeout(() => r(null), 2600))
                ]),
                Promise.race([
                  getMlbdCatalog({ path: "/search", q: t.title, page: 1 }),
                  new Promise(r => setTimeout(() => r(null), 2600))
                ])
              ]);
              const pool = [
                ...(mlS.status === "fulfilled" && Array.isArray(mlS.value?.items) ? mlS.value.items : []),
                ...(mbS.status === "fulfilled" && Array.isArray(mbS.value?.items) ? mbS.value.items : [])
              ].filter(x => x && x.hasResource !== false);

              let best = null;
              let bestSc = 0;
              for (const cand of pool) {
                if (t.isShow && cand.isSeries === false) continue;
                if (!t.isShow && cand.isSeries === true) continue;
                if (/\b(?:thai|thailand|indones|filipino|tagalog|vietnam)\b/i.test(`${cand.language || ""} ${cand.country || ""}`)) continue;
                const sc = strictTitleMatchScore(t.title, cand.searchTitle || cand.title || "", {
                  queryYear: t.year || "",
                  candidateYear: cand.year || "",
                  isSeries: t.isShow
                });
                if (sc >= 0.85 && sc > bestSc) {
                  bestSc = sc;
                  best = cand;
                }
              }
              if (best) {
                matched.push({ ...best, _verifiedAppleTv: true });
              }
            } catch {}
          }
        }
        await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
        return { items: dedupeCatalogItems(matched) };
      }
    );
    return Array.isArray(out?.payload?.items) ? out.payload.items : [];
  } catch {
    return [];
  }
}

async function buildAccuratePlatformPayload(rawPlatform, page = 1, query = new URLSearchParams()) {
  const spec = resolvePlatformSpec(rawPlatform);
  const pPage = Math.max(1, Number(page) || 1);
  const reqSource = String(query?.get?.("source") || "all").trim().toLowerCase() || "all";
  const mlbdSlugs = Array.isArray(spec.mlbdSlugs) ? spec.mlbdSlugs.filter(Boolean) : [];
  const mlbdSlug = mlbdSlugs[0] || "";
  const needsAppleExcl = ["zee5", "sonyliv", "jiohotstar", "hoichoi"].includes(spec.key);

  const fetchMlbdPlatformWithSlugFallback = async () => {
    if (reqSource === "moviebox" || !mlbdSlugs.length) return null;
    for (const slug of mlbdSlugs) {
      try {
        const r = await Promise.race([
          getMlbdCatalog({ path: slug, page: pPage }),
          new Promise(res => setTimeout(() => res(null), 7500))
        ]);
        if (Array.isArray(r?.items) && r.items.length > 0) return r;
      } catch {}
    }
    return null;
  };

  const [mlbdRes, mbRes, appleCuratedRes, cpPlatRes, cpOttRes, vivamaxExcl, appleExcl] = await Promise.allSettled([
    fetchMlbdPlatformWithSlugFallback(),
    reqSource !== "movielinkbd" && spec.mbName
      ? Promise.race([
          handleMovieBoxRoute("platform", new URLSearchParams({ platform: spec.mbName, page: String(pPage) })),
          new Promise(res => setTimeout(() => res(null), 7000))
        ])
      : Promise.resolve(null),
    spec.key === "appletv" && pPage === 1 && reqSource !== "movielinkbd"
      ? Promise.race([getCuratedAppleTvPlusItems(), new Promise(res => setTimeout(() => res([]), 4500))])
      : Promise.resolve([]),
    isCinePulseConfigured() && spec.mbName
      ? fetchCinePulseApi("platform", new URLSearchParams({ platform: spec.key, page: String(pPage) }), { timeoutMs: 6500 })
      : Promise.resolve(null),
    isCinePulseConfigured() && mlbdSlug
      ? fetchCinePulseApi("catalog", new URLSearchParams({ category: mlbdSlug, page: String(pPage), source: reqSource }), { timeoutMs: 6500 })
      : Promise.resolve(null),
    spec.key !== "vivamax" ? Promise.race([getMovieBoxExclusionSet("Vivamax"), new Promise(res => setTimeout(() => res(null), 2500))]) : Promise.resolve(null),
    needsAppleExcl ? Promise.race([getMovieBoxExclusionSet("AppleTV"), new Promise(res => setTimeout(() => res(null), 2500))]) : Promise.resolve(null)
  ]);

  const mlbdVal = mlbdRes.status === "fulfilled" ? mlbdRes.value : null;
  const mbVal = mbRes.status === "fulfilled" ? mbRes.value : null;
  const mlbdItems = Array.isArray(mlbdVal?.items) ? mlbdVal.items : [];
  const mbItems = Array.isArray(mbVal?.items) ? mbVal.items : [];
  const appleCuratedItems = appleCuratedRes.status === "fulfilled" && Array.isArray(appleCuratedRes.value)
    ? appleCuratedRes.value
    : [];
  const cpPlatItems = cpPlatRes.status === "fulfilled" && cpPlatRes.value?.ok && cpPlatRes.value?.data
    ? (normalizeCinePulsePayload("platform", cpPlatRes.value.data)?.items || [])
    : [];
  const cpOttItems = cpOttRes.status === "fulfilled" && cpOttRes.value?.ok && cpOttRes.value?.data
    ? (normalizeCinePulsePayload("catalog", cpOttRes.value.data)?.items || [])
    : [];

  const merged = dedupeCatalogItems([...appleCuratedItems, ...mlbdItems, ...mbItems, ...cpPlatItems, ...cpOttItems]);
  const newestFirst = sortCatalogNewestFirst(merged);

  const blockedIds = new Set();
  const blockedTitles = new Set();
  for (const res of [vivamaxExcl, appleExcl]) {
    if (res.status !== "fulfilled" || !res.value) continue;
    res.value.blockedIds?.forEach(id => blockedIds.add(id));
    res.value.blockedTitles?.forEach(t => blockedTitles.add(t));
  }

  let verified = await verifyPlatformItemsBatch(newestFirst, spec.key, {
    maxVerify: 36,
    timeoutMs: 2800,
    extraExclusions: { blockedIds, blockedTitles }
  });

  // Never wipe out a live MLBD OTT page to 0 items due to strict external metadata lookup mismatches
  if (!verified.length && mlbdItems.length > 0 && spec.key !== "appletv") {
    verified = sortCatalogNewestFirst(mlbdItems).filter(
      item => item && !isNigerianContent(item) && !isMusicOrClipSubject(item)
    );
  }

  const tagged = verified.map(item => compactCatalogCard({ ...item, platform: spec.label }));
  const rawMbTotal = Number(mbVal?.totalPages || mbVal?.maxPage || 1);
  const mbTotal = isPlaceholderTotalCount(rawMbTotal * 30) ? (mbVal?.hasMore ? pPage + 1 : pPage) : rawMbTotal;
  const mlbdTotal = Number(mlbdVal?.maxPage || mlbdVal?.totalPages || 1);
  const totalPages = tagged.length > 0
    ? Math.max(mbTotal, mlbdTotal, tagged.length >= 16 ? pPage + 1 : pPage)
    : pPage;

  return {
    ok: true,
    platform: spec.label,
    key: spec.key,
    page: pPage,
    totalPages,
    maxPage: totalPages,
    hasMore: tagged.length > 0 && pPage < totalPages,
    items: tagged
  };
}

function compactCatalogCard(item) {
  const out = compactHomeCard(item);
  if (!out || typeof out !== "object") return out;
  if (item.isAdult === true) out.isAdult = true;
  if (item.isHindiDubbed === true) out.isHindiDubbed = true;
  if (item._animeCatalog === true) out._animeCatalog = true;
  if (item.views != null && Number(item.views) > 0) out.views = Number(item.views);
  if (item.viewsText) out.viewsText = String(item.viewsText);
  if (typeof item.fromArchive === "boolean") out.fromArchive = item.fromArchive;
  if (Array.isArray(item.categories) && item.categories.length) out.categories = item.categories;
  return out;
}

function matchesCatalogRecentCategory(item, categoryPath = "/") {
  if (!item || typeof item !== "object") return false;
  if (isNigerianContent(item) || isMusicOrClipSubject(item) || item.hasResource === false) return false;
  const norm = String(categoryPath || "/").toLowerCase().replace(/\/+$/, "") || "/";
  if (norm === "/" || norm === "/all" || norm === "/new" || norm === "/recently-updated" || norm === "/popular" || norm === "/mostwatch/7d") {
    return !isAdultCatalogItem(item);
  }
  if (norm === "/drama" || norm === "/type/series") {
    if (!item.isSeries && Number(item.subjectType || 0) !== 2) return false;
    if (/\b(?:hdcam|camrip)\b|\[cam\]/i.test(String(item.title || ""))) return false;
  }
  return matchesMlbdCategoryItem(item, norm);
}

function getRecentUploadsPoolForCategory(categoryPath = "/") {
  const norm = String(categoryPath || "/").toLowerCase().replace(/\/+$/, "") || "/";
  if (/^\/(?:new|latest|bollywood|top-rated|upcoming|popular|mostwatch(?:\/.*)?|adult18plus|midnight|genre\/(?:adult|erotic|hot))$/.test(norm)) {
    return [];
  }
  const home = mergedHomeCache?.payload;
  if (!home) return [];
  const mlbdLatestSec = (Array.isArray(home.mlbdSections) ? home.mlbdSections : []).find(s =>
    /latest\s*release|\b\/new\b/i.test(`${s?.title || ""} ${s?.categoryPath || ""}`)
  );
  const candidates = [
    ...(Array.isArray(home.recentlyUploaded) ? home.recentlyUploaded : []),
    ...(Array.isArray(mlbdLatestSec?.items) ? mlbdLatestSec.items : []),
    ...(Array.isArray(home.curated?.recentlyAdded) ? home.curated.recentlyAdded : []),
    ...(Array.isArray(home.curated?.latestMovies) ? home.curated.latestMovies : []),
    ...(Array.isArray(home.curated?.recentlyUpdated) ? home.curated.recentlyUpdated : []),
    ...(Array.isArray(home.mlbdBangla) ? home.mlbdBangla : []),
    ...(Array.isArray(home.mlbdSections) ? home.mlbdSections.flatMap(s => s?.items || []) : [])
  ];
  return candidates.filter(x => matchesCatalogRecentCategory(x, norm));
}

const UNIFIED_CATALOG_POOL_TTL_MS = 300000;
const UNIFIED_CATALOG_POOL_MAX = 80;
const MAX_UPSTREAM_STEPS_PER_REQ = 4;
const unifiedCatalogPools = new Map();

function buildUnifiedCatalogPoolKey(normCat, query, extraPoolTag = "") {
  const extraPairs = [];
  if (extraPoolTag) extraPairs.push(extraPoolTag);
  for (const k of ["source", "cat", "channelId", "genre", "country", "year", "sort", "classify", "lang"]) {
    const v = query?.get?.(k);
    if (v != null && String(v).trim() !== "") {
      extraPairs.push(`${k}=${String(v).trim().toLowerCase()}`);
    }
  }
  return extraPairs.length ? `${normCat}|${extraPairs.join("&")}` : normCat;
}

function getOrCreateUnifiedCatalogPool(poolKey, ttlMs = UNIFIED_CATALOG_POOL_TTL_MS) {
  const now = Date.now();
  const existing = unifiedCatalogPools.get(poolKey);
  if (existing && now - existing.createdAt < ttlMs) {
    unifiedCatalogPools.delete(poolKey);
    unifiedCatalogPools.set(poolKey, existing);
    return existing;
  }
  if (existing) unifiedCatalogPools.delete(poolKey);
  while (unifiedCatalogPools.size >= UNIFIED_CATALOG_POOL_MAX) {
    const oldestKey = unifiedCatalogPools.keys().next().value;
    if (!oldestKey) break;
    unifiedCatalogPools.delete(oldestKey);
  }
  const fresh = {
    createdAt: now,
    updatedAt: now,
    items: [],
    keyIndex: new Map(),
    fetchedUpstreamPage: 0,
    mbExhausted: false,
    mlbdExhausted: false,
    mbMaxPage: 1,
    mlbdMaxPage: 1,
    mbTotalCount: 0,
    lastMeta: {},
    suggestions: [],
    inFlight: null
  };
  unifiedCatalogPools.set(poolKey, fresh);
  return fresh;
}

async function fetchUnifiedCatalogUpstreamBatch({ category, norm, upstreamPage, query, isMlbdOnlyCategory, fetchMb, fetchMlbd, interleaveSources = false }) {
  const catKeywordFallback = c => {
    const low = String(c || "").toLowerCase();
    if (low.includes("mcu") || low.includes("marvel")) return "Marvel";
    if (low.includes("dc-universe") || low.includes("dceu")) return "Batman Superman";
    if (low.includes("wwe")) return "WWE";
    if (low.includes("dual-audio")) return "Hindi";
    if (low.includes("bangla-dubbed") || low.includes("bangla")) return "Bangla";
    const slug = low.replace(/^\/(?:language|genre|category|collection)\//, "").replace(/[-_]+/g, " ").trim();
    return slug || "Movie";
  };

  if (upstreamPage === 1 && !mergedHomeCache?.payload && mergedHomeInFlight) {
    await Promise.race([mergedHomeInFlight.catch(() => null), new Promise(r => setTimeout(r, 2500))]);
  }
  const reqSource = String(query?.get?.("source") || "all").trim().toLowerCase();
  const recentInjected = upstreamPage === 1 && !interleaveSources
    ? getRecentUploadsPoolForCategory(norm).filter(x => {
        if (reqSource === "movielinkbd") return x?.source === "movielinkbd";
        if (reqSource === "moviebox") return x?.source !== "movielinkbd";
        return true;
      })
    : [];
  const upQuery = new URLSearchParams(query);
  if (category && !upQuery.get("category")) upQuery.set("category", category);
  upQuery.set("page", String(upstreamPage));

  if (isMlbdOnlyCategory) {
    let mlbdPlayable = [];
    let mlbdMeta = {};
    let mlbdMaxPage = upstreamPage;
    let mlbdExhausted = true;
    try {
      const mlbdCat = await getMlbdCatalog({ path: category, page: upstreamPage });
      mlbdMeta = mlbdCat || {};
      if (Array.isArray(mlbdCat?.items)) {
        mlbdPlayable = mlbdCat.items.filter(x => x && !isNigerianContent(x) && x.hasResource !== false);
      }
      mlbdMaxPage = Math.max(1, Number(mlbdCat?.maxPage || mlbdCat?.totalPages || 1));
      const mlbdHasMore = Boolean(mlbdCat?.hasMore || upstreamPage < mlbdMaxPage);
      mlbdExhausted = mlbdPlayable.length === 0 ? true : !mlbdHasMore;
    } catch (err) {
      console.warn(`[MLBD catalog error] ${category}:`, err?.message || err);
    }

    const isTrendingRequest = norm === "/mostwatch/7d" || norm === "/mostwatch" || norm === "/popular";
    const isLatestRequest = norm === "/new" || norm === "/latest";
    if (reqSource !== "movielinkbd" && !isTrendingRequest && !isLatestRequest && mlbdPlayable.length < 6 && upstreamPage <= 2) {
      try {
        let mbItems = [];
        if (!/^(?:\/collection\/|\/category\/)/i.test(category)) {
          const mbFallback = await handleMovieBoxRoute("catalog", upQuery).catch(() => null);
          if (mbFallback?.ok && Array.isArray(mbFallback.items)) mbItems = mbFallback.items;
        }
        if (mbItems.length < 6) {
          const kw = catKeywordFallback(category);
          const mbSearch = await handleMovieBoxRoute("search", new URLSearchParams({ q: kw, page: String(upstreamPage) })).catch(() => null);
          if (Array.isArray(mbSearch?.items)) mbItems = [...mbItems, ...mbSearch.items];
        }
        mlbdPlayable.push(...mbItems.filter(item => item && !isNigerianContent(item) && !isMusicOrClipSubject(item) && item.hasResource !== false));
      } catch {}
    }

    return {
      rawItems: [...recentInjected, ...mlbdPlayable],
      mlbdRaw: mlbdPlayable,
      mbRaw: [],
      mbExhausted: true,
      mlbdExhausted,
      mbMaxPage: 1,
      mlbdMaxPage,
      mbTotalCount: 0,
      meta: mlbdMeta
    };
  }

  const [mbRes, mlbdRes] = await Promise.allSettled([
    fetchMb ? handleMovieBoxRoute("catalog", upQuery) : Promise.resolve({ ok: true, items: [], hasMore: false }),
    fetchMlbd ? getMlbdCatalog({ path: category, page: upstreamPage }) : Promise.resolve({ ok: true, items: [], hasMore: false })
  ]);

  const mbPayload = mbRes.status === "fulfilled" && mbRes.value?.ok ? mbRes.value : { ok: true, items: [] };
  const mbRaw = (Array.isArray(mbPayload?.items) ? mbPayload.items : []).filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x) && x.hasResource !== false);
  const mlbdPayload = mlbdRes.status === "fulfilled" ? mlbdRes.value : null;
  const mlbdRaw = (Array.isArray(mlbdPayload?.items) ? mlbdPayload.items : [])
    .filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x) && x.hasResource !== false);

  const mbPages = Math.max(1, Number(mbPayload?.totalPages || mbPayload?.maxPage || 1));
  const mbHasMoreFlag = Boolean(mbPayload?.hasMore || mbPayload?.pager?.hasMore || upstreamPage < mbPages);
  const mbNextExhausted = !fetchMb || (mbRaw.length === 0 ? true : !mbHasMoreFlag);
  const rawMbTotalCount = Number(mbPayload?.pager?.totalCount || mbPayload?.totalCount || 0);
  const mbTotalCount = isPlaceholderTotalCount(rawMbTotalCount) ? 0 : rawMbTotalCount;

  const mlbdPages = Math.max(1, Number(mlbdPayload?.maxPage || mlbdPayload?.totalPages || 1));
  const mlbdHasMoreFlag = Boolean(mlbdPayload?.hasMore || upstreamPage < mlbdPages);
  const mlbdNextExhausted = !fetchMlbd || (mlbdRaw.length === 0 ? true : !mlbdHasMoreFlag);

  const combinedRaw = interleaveSources
    ? interleaveArrays(mlbdRaw, mbRaw)
    : [...recentInjected, ...mlbdRaw, ...mbRaw];

  return {
    rawItems: combinedRaw,
    mlbdRaw,
    mbRaw,
    mbExhausted: mbNextExhausted,
    mlbdExhausted: mlbdNextExhausted,
    mbMaxPage: mbPages,
    mlbdMaxPage: mlbdPages,
    mbTotalCount,
    meta: mbPayload
  };
}

function interleaveArrays(a = [], b = []) {
  const out = [];
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    if (a[i]) out.push(a[i]);
    if (b[i]) out.push(b[i]);
  }
  return out;
}

function mergeBatchIntoUnifiedPool(pool, rawItems, { preserveOrder = false, allowResortWhole = false } = {}) {
  const arr = Array.isArray(rawItems) ? rawItems : [];
  const hasLiveInPool = pool.items.some(x => x && x.fromArchive !== true);
  const hasLiveInBatch = arr.some(x => x && x.fromArchive !== true);
  const separatedBatch = (hasLiveInPool || hasLiveInBatch)
    ? arr.filter(x => x && x.fromArchive !== true)
    : arr;
  const dedupedBatch = dedupeCatalogItems(separatedBatch);
  const newOnes = [];
  for (const item of dedupedBatch) {
    const key = normalizeCatalogDedupeKey(item);
    if (!key) continue;
    const existingIdx = pool.keyIndex.get(key);
    if (existingIdx !== undefined) {
      pool.items[existingIdx] = compactCatalogCard(pickBetterCatalogItem(pool.items[existingIdx], item));
    } else {
      newOnes.push(item);
    }
  }
  if (!newOnes.length) return;

  if (pool.items.length === 0 || allowResortWhole) {
    const combined = [...pool.items, ...newOnes];
    const ordered = preserveOrder ? combined : sortCatalogNewestFirst(combined);
    pool.items = ordered.map(compactCatalogCard);
    pool.keyIndex = new Map();
    pool.items.forEach((it, idx) => {
      const k = normalizeCatalogDedupeKey(it);
      if (k && !pool.keyIndex.has(k)) pool.keyIndex.set(k, idx);
    });
    return;
  }

  const orderedNew = preserveOrder ? newOnes : sortCatalogNewestFirst(newOnes);
  for (const rawNew of orderedNew) {
    const k = normalizeCatalogDedupeKey(rawNew);
    if (!k || pool.keyIndex.has(k)) continue;
    const compact = compactCatalogCard(rawNew);
    pool.keyIndex.set(k, pool.items.length);
    pool.items.push(compact);
  }
}

async function buildGlobalRankingPayload(rList = "top", page = 1, rSource = "all", rLang = "en") {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const poolKey = `ranking-chart:${rList}|source=${rSource}|lang=${rLang}`;
  const pool = getOrCreateUnifiedCatalogPool(poolKey);
  const targetCount = safePage * CATALOG_PAGE_SIZE;

  while (pool.inFlight) {
    await pool.inFlight.catch(() => null);
  }
  const p = (async () => {
    let steps = 0;
    while (pool.items.length < targetCount && (!pool.mbExhausted || !pool.mlbdExhausted) && steps < MAX_UPSTREAM_STEPS_PER_REQ) {
      const nextUpPage = pool.fetchedUpstreamPage + 1;
      const fetchMb = rSource !== "movielinkbd" && (nextUpPage === 1 || !pool.mbExhausted);
      const fetchMlbd = rSource !== "moviebox" && (nextUpPage === 1 || !pool.mlbdExhausted);
      const [mbRank, mlRank] = await Promise.allSettled([
        fetchMb
          ? handleMovieBoxRoute("ranking", new URLSearchParams({ list: rList, page: String(nextUpPage), perPage: "24" }))
          : Promise.resolve({ ok: true, items: [], hasMore: false }),
        fetchMlbd
          ? getMlbdCatalog({ path: "/mostwatch/7d", page: nextUpPage })
          : Promise.resolve({ ok: true, items: [], hasMore: false })
      ]);
      pool.fetchedUpstreamPage = nextUpPage;
      pool.updatedAt = Date.now();
      const mbPayload = mbRank.status === "fulfilled" ? mbRank.value : null;
      const mlPayload = mlRank.status === "fulfilled" ? mlRank.value : null;
      const mbRaw = (Array.isArray(mbPayload?.items) ? mbPayload.items : [])
        .filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x));
      const mlRaw = (Array.isArray(mlPayload?.items) ? mlPayload.items : [])
        .filter(x => x && !isNigerianContent(x) && !isMusicOrClipSubject(x));

      const mbDup = countBatchUnseenItems(pool.keyIndex, mbRaw, normalizeCatalogDedupeKey);
      const mlDup = countBatchUnseenItems(pool.keyIndex, mlRaw, normalizeCatalogDedupeKey);

      const mbMax = Math.max(1, Number(mbPayload?.totalPages || mbPayload?.maxPage || 1));
      const mlMax = Math.max(1, Number(mlPayload?.maxPage || mlPayload?.totalPages || 1));
      pool.mbMaxPage = Math.max(pool.mbMaxPage, mbMax);
      pool.mlbdMaxPage = Math.max(pool.mlbdMaxPage, mlMax);

      pool.mbExhausted = !fetchMb || mbRaw.length === 0 || (mbDup.validCount >= 5 && mbDup.isDuplicatePage) || (!mbPayload?.hasMore && nextUpPage >= mbMax);
      pool.mlbdExhausted = !fetchMlbd || mlRaw.length === 0 || (mlDup.validCount >= 5 && mlDup.isDuplicatePage) || (!mlPayload?.hasMore && nextUpPage >= mlMax);

      const interleaved = interleaveArrays(mlRaw, mbRaw);
      mergeBatchIntoUnifiedPool(pool, interleaved, { preserveOrder: true, allowResortWhole: false });
      steps++;
    }
  })();

  pool.inFlight = p;
  try {
    await p;
  } finally {
    if (pool.inFlight === p) pool.inFlight = null;
  }

  const upstreamHasMore = !pool.mbExhausted || !pool.mlbdExhausted;
  const estTotal = upstreamHasMore
    ? pool.items.length + Math.max(CATALOG_PAGE_SIZE, (Math.max(pool.mbMaxPage, pool.mlbdMaxPage) - pool.fetchedUpstreamPage) * 24)
    : pool.items.length;
  const paged = paginateCatalogItems(pool.items, safePage, CATALOG_PAGE_SIZE, {
    upstreamHasMore,
    estimatedTotalCount: estTotal
  });
  return paged;
}

async function buildFilteredUnifiedPayload({ source = "all", cat = "", genre = "", country = "", year = "", sort = "", lang = "en", page = 1 } = {}) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const fSource = String(source || "all").trim().toLowerCase() || "all";
  const fCat = String(cat || "").trim().toLowerCase();
  const fGenre = String(genre || "").trim().toLowerCase();
  const fCountry = String(country || "").trim().toLowerCase();
  const fYear = String(year || "").trim();
  const fSort = String(sort || "").trim().toLowerCase();
  const fLang = String(lang || "en").trim().toLowerCase() || "en";

  const catPath = fGenre
    ? `/genre/${fGenre.replace(/\s+/g, "-")}`
    : fCat === "series" || fCat === "tv"
      ? "/type/series"
      : fCat === "anime"
        ? "/anime"
        : fCat === "drama"
          ? "/drama"
          : fCat === "movies" || fCat === "movie"
            ? "/type/movies"
            : "/";

  const matchesFilterItem = item => {
    if (!item || isNigerianContent(item) || isMusicOrClipSubject(item) || item.hasResource === false) return false;
    if (fCat === "movies" || fCat === "movie") {
      if (item.isSeries || item.isAnime) return false;
    } else if (fCat === "series" || fCat === "tv") {
      if (!item.isSeries && Number(item.subjectType || 1) !== 2) return false;
    } else if (fCat === "anime") {
      if (!item.isAnime && !/anime/i.test(`${item.title || ""} ${item.genre || ""}`)) return false;
    } else if (fCat === "drama") {
      if (!item.isSeries && !/drama/i.test(`${item.path || ""} ${item.genre || ""} ${item.typeBadge || ""}`)) return false;
    }
    if (fYear && String(item.year || "") !== fYear) {
      const m = String(item.title || "").match(/\b(19\d\d|20\d\d)\b/);
      if (!m || m[1] !== fYear) return false;
    }
    if (fGenre) {
      const hay = `${item.title || ""} ${item.genre || ""} ${item.typeBadge || ""}`.toLowerCase();
      if (!hay.includes(fGenre) && !matchesMlbdCategoryItem(item, `/genre/${fGenre.replace(/\s+/g, "-")}`)) return false;
    }
    if (fCountry) {
      const hay = `${item.title || ""} ${item.language || ""} ${item.country || ""}`.toLowerCase();
      const usAlias = /united states|uk|united kingdom/i.test(fCountry) && /\b(?:english|usa|us|uk|american|british)\b/i.test(hay);
      const krAlias = /korea/i.test(fCountry) && /\b(?:korea|korean|k-drama)\b/i.test(hay);
      if (!usAlias && !krAlias && !hay.includes(fCountry)) return false;
    }
    return true;
  };

  const sortFiltered = list => {
    if (fSort === "rating") {
      return [...list].sort((a, b) => (Number(b.rating || 0) - Number(a.rating || 0)) || (Number(b.views || 0) - Number(a.views || 0)));
    }
    if (fSort === "popular" || fSort === "hottest") {
      return [...list].sort((a, b) => (Number(b.views || 0) - Number(a.views || 0)) || parseExactUploadMs(b) - parseExactUploadMs(a));
    }
    return sortCatalogNewestFirst(list);
  };

  const poolKey = `filter:${fSource}|cat=${fCat}|genre=${fGenre}|country=${fCountry}|year=${fYear}|sort=${fSort}|lang=${fLang}`;
  const pool = getOrCreateUnifiedCatalogPool(poolKey);
  const targetCount = safePage * CATALOG_PAGE_SIZE;

  while (pool.inFlight) {
    await pool.inFlight.catch(() => null);
  }
  const p = (async () => {
    let steps = 0;
    while (pool.items.length < targetCount && (!pool.mbExhausted || !pool.mlbdExhausted) && steps < MAX_UPSTREAM_STEPS_PER_REQ) {
      const nextUp = pool.fetchedUpstreamPage + 1;
      const fetchMb = fSource !== "movielinkbd" && (nextUp === 1 || !pool.mbExhausted);
      const fetchMlbd = fSource !== "moviebox" && (nextUp === 1 || !pool.mlbdExhausted);
      const mbQ = new URLSearchParams({ page: String(nextUp) });
      if (catPath && catPath !== "/") mbQ.set("category", catPath);
      if (fCat) mbQ.set("cat", fCat);
      if (fGenre) mbQ.set("genre", fGenre);
      if (fCountry) mbQ.set("country", fCountry);
      if (fYear) mbQ.set("year", fYear);
      if (fSort) mbQ.set("sort", fSort);

      const [mbRes, mlRes] = await Promise.allSettled([
        fetchMb ? handleMovieBoxRoute("filter", mbQ) : Promise.resolve({ ok: true, items: [], hasMore: false }),
        fetchMlbd ? getMlbdFilteredCatalog({ cat: fCat, genre: fGenre, country: fCountry, year: fYear, sort: fSort, page: nextUp }) : Promise.resolve({ ok: true, items: [], hasMore: false })
      ]);
      pool.fetchedUpstreamPage = nextUp;
      pool.updatedAt = Date.now();

      const mbVal = mbRes.status === "fulfilled" && mbRes.value?.ok ? mbRes.value : { items: [], hasMore: false };
      const mlVal = mlRes.status === "fulfilled" && mlRes.value?.ok ? mlRes.value : { items: [], hasMore: false };

      const mbFiltered = (Array.isArray(mbVal.items) ? mbVal.items : []).filter(matchesFilterItem);
      const mlFiltered = (Array.isArray(mlVal.items) ? mlVal.items : []).filter(matchesFilterItem);

      const mbDup = countBatchUnseenItems(pool.keyIndex, mbFiltered, normalizeCatalogDedupeKey);
      const mlDup = countBatchUnseenItems(pool.keyIndex, mlFiltered, normalizeCatalogDedupeKey);

      const mbMax = Math.max(1, Number(mbVal.totalPages || mbVal.maxPage || 1));
      const mlMax = Math.max(1, Number(mlVal.totalPages || mlVal.maxPage || 1));
      pool.mbMaxPage = Math.max(pool.mbMaxPage, mbMax);
      pool.mlbdMaxPage = Math.max(pool.mlbdMaxPage, mlMax);

      pool.mbExhausted = !fetchMb || (mbVal.items || []).length === 0 || (mbDup.validCount >= 5 && mbDup.isDuplicatePage) || (!mbVal.hasMore && nextUp >= mbMax);
      pool.mlbdExhausted = !fetchMlbd || (mlVal.items || []).length === 0 || (mlDup.validCount >= 5 && mlDup.isDuplicatePage) || (!mlVal.hasMore && nextUp >= mlMax);

      const batchInterleaved = sortFiltered(interleaveArrays(mlFiltered, mbFiltered));
      mergeBatchIntoUnifiedPool(pool, batchInterleaved, { preserveOrder: true, allowResortWhole: false });
      steps++;
    }
  })();

  pool.inFlight = p;
  try {
    await p;
  } finally {
    if (pool.inFlight === p) pool.inFlight = null;
  }

  const upstreamHasMore = !pool.mbExhausted || !pool.mlbdExhausted;
  const estTotal = upstreamHasMore
    ? pool.items.length + Math.max(CATALOG_PAGE_SIZE, (Math.max(pool.mbMaxPage, pool.mlbdMaxPage) - pool.fetchedUpstreamPage) * 24)
    : pool.items.length;

  const paged = paginateCatalogItems(pool.items, safePage, CATALOG_PAGE_SIZE, {
    upstreamHasMore,
    estimatedTotalCount: estTotal
  });

  return {
    ok: true,
    source: fSource,
    ...paged
  };
}

async function buildPooledSearchPayload({ q = "", page = 1, safeMode = false, subjectType = "0" } = {}) {
  const cleanQ = String(q || "").trim();
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  if (!cleanQ) {
    return { ok: true, items: [], suggestions: [], totalCount: 0, page: safePage, perPage: CATALOG_PAGE_SIZE, totalPages: 1, maxPage: 1, hasMore: false };
  }
  const allowMusicSearch = /\b(?:song|songs|music|ost|pop|lyric|lyrical|remix|album|naat|bhajan|track|audio)\b/i.test(cleanQ);
  const mlbdDirectOk = isMlbdDirectPlaybackAvailable();
  const isPlayableCandidate = x => Boolean(x && x.hasResource !== false && (mlbdDirectOk || x.source !== "movielinkbd" || x.mbSubjectId));
  const poolKey = `search:${cleanQ.toLowerCase()}|t=${subjectType}|s=${safeMode ? 1 : 0}`;
  const pool = getOrCreateUnifiedCatalogPool(poolKey, 120000);
  const targetCount = safePage * CATALOG_PAGE_SIZE;

  while (pool.inFlight) {
    await pool.inFlight.catch(() => null);
  }
  const p = (async () => {
    let steps = 0;
    while (pool.items.length < targetCount && (!pool.mbExhausted || !pool.mlbdExhausted) && steps < 3) {
      const nextUp = pool.fetchedUpstreamPage + 1;
      const fetchMb = nextUp === 1 || !pool.mbExhausted;
      const fetchMlbd = nextUp === 1 || !pool.mlbdExhausted;
      const searchQ = new URLSearchParams({
        q: cleanQ,
        page: String(nextUp),
        subjectType,
        ...(safeMode ? { safe: "1" } : {})
      });
      const isBanglaNatokQuery = /\b(?:natok|bangla\s*natok|bangla|bengali|dhallywood)\b/i.test(cleanQ);
      const [mbRes, mlbdRes, imdbRes, banglaCatRes] = await Promise.allSettled([
        fetchMb ? handleMovieBoxRoute("search", searchQ) : Promise.resolve({ ok: true, items: [], hasMore: false }),
        fetchMlbd ? getMlbdCatalog({ path: "/search", q: cleanQ, page: nextUp }) : Promise.resolve({ ok: true, items: [], hasMore: false }),
        nextUp === 1 ? fetchImdbSuggestTitles(cleanQ) : Promise.resolve([]),
        isBanglaNatokQuery && fetchMlbd ? getMlbdCatalog({ path: "/language/bangla", page: nextUp }) : Promise.resolve({ ok: true, items: [], hasMore: false })
      ]);
      pool.fetchedUpstreamPage = nextUp;
      pool.updatedAt = Date.now();

      const mbItems = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.items) ? mbRes.value.items : [];
      const mlbdLiveItems = mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.items) ? mlbdRes.value.items : [];
      const mlbdArchItems = mlbdLiveItems.length < 10 && mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.archiveItems)
        ? mlbdRes.value.archiveItems
        : [];
      const mlbdRawItems = mlbdArchItems.length ? [...mlbdLiveItems, ...mlbdArchItems] : mlbdLiveItems;
      const mlbdBanglaItems = banglaCatRes.status === "fulfilled" && Array.isArray(banglaCatRes.value?.items) ? banglaCatRes.value.items : [];
      const mlbdItems = mlbdBanglaItems.length ? [...mlbdRawItems, ...mlbdBanglaItems] : mlbdRawItems;
      if (nextUp === 1) {
        const mbSugg = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.suggestions) ? mbRes.value.suggestions : [];
        const imdbSugg = imdbRes.status === "fulfilled" && Array.isArray(imdbRes.value) ? imdbRes.value : [];
        pool.suggestions = collectTitleSuggestions(cleanQ, {
          suggestWords: mbSugg,
          items: [...mbItems, ...mlbdItems],
          extraTitles: imdbSugg,
          limit: 15
        });
      }

      const mbDup = countBatchUnseenItems(pool.keyIndex, mbItems, normalizeCatalogDedupeKey);
      const mlDup = countBatchUnseenItems(pool.keyIndex, mlbdItems, normalizeCatalogDedupeKey);
      pool.mbExhausted = !fetchMb || mbItems.length === 0 || (mbDup.validCount >= 3 && mbDup.isDuplicatePage) || !mbRes.value?.hasMore;
      pool.mlbdExhausted = !fetchMlbd || mlbdItems.length === 0 || (mlDup.validCount >= 3 && mlDup.isDuplicatePage) || (!mlbdRes.value?.hasMore && nextUp >= Number(mlbdRes.value?.maxPage || 1));

      const candidates = [];
      for (const candidate of [...mbItems, ...mlbdItems]) {
        if (!candidate || isNigerianContent(candidate)) continue;
        if (!allowMusicSearch && isMusicOrClipSubject(candidate)) continue;
        if (safeMode && isAdultCatalogItem(candidate)) continue;
        if (!matchesSearchType(candidate, subjectType)) continue;
        if (scoreMergedSearchItem(candidate, cleanQ) <= 0) continue;
        candidates.push(candidate);
      }
      const hasRes = candidates.filter(x => x && x.hasResource !== false);
      const finalBatch = hasRes.length ? hasRes : candidates;
      finalBatch.sort((a, b) =>
        scoreMergedSearchItem(b, cleanQ) - scoreMergedSearchItem(a, cleanQ) ||
        (isPlayableCandidate(b) ? 1 : 0) - (isPlayableCandidate(a) ? 1 : 0) ||
        (b?.fromArchive ? 0 : 1) - (a?.fromArchive ? 0 : 1) ||
        parseExactUploadMs(b) - parseExactUploadMs(a) ||
        (Number(b.views) || 0) - (Number(a.views) || 0)
      );
      mergeBatchIntoUnifiedPool(pool, finalBatch, { preserveOrder: true, allowResortWhole: false });
      steps++;
    }
  })();

  pool.inFlight = p;
  try {
    await p;
  } finally {
    if (pool.inFlight === p) pool.inFlight = null;
  }

  const upstreamHasMore = !pool.mbExhausted || !pool.mlbdExhausted;
  const paged = paginateCatalogItems(pool.items, safePage, CATALOG_PAGE_SIZE, {
    upstreamHasMore,
    estimatedTotalCount: upstreamHasMore ? pool.items.length + CATALOG_PAGE_SIZE : pool.items.length
  });

  return {
    ok: true,
    items: paged.items,
    suggestions: pool.suggestions || [],
    totalCount: paged.totalCount,
    page: paged.page,
    perPage: paged.perPage,
    totalPages: paged.totalPages,
    maxPage: paged.maxPage,
    hasMore: paged.hasMore
  };
}

async function buildUnifiedCatalogPayload(category, page, query, options = {}) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const norm = String(category || "/").toLowerCase().replace(/\/+$/, "") || "/";
  const reqSource = String(query?.get?.("source") || "all").trim().toLowerCase();
  const wantsMbOnly = reqSource === "moviebox";
  const wantsMlbdOnly = reqSource === "movielinkbd";
  const isLatestCat = norm === "/new" || norm === "/latest";
  const isTrendingCat = norm === "/mostwatch/7d" || norm === "/mostwatch" || norm === "/popular";
  const isMlbdOnlyCategory = !wantsMbOnly && (wantsMlbdOnly || isLatestCat || isTrendingCat || /^\/(?:language\/(?:dual-audio|gujrati|kannada|marathi|malaysian|vietnamese|german|italian|portuguese|others)|genre\/(?:biographical|historical|musical|sports|superhero|survival|suspense)|category\/|collection\/|collections|adult18plus)/i.test(category));
  const preserveOrder = Boolean(options.preserveOrder) || isTrendingCat || norm === "/top-rated" || norm === "/upcoming" || norm === "/top10";
  const interleaveSources = Boolean(options.interleaveSources);
  const poolKey = buildUnifiedCatalogPoolKey(norm, query, options.extraPoolTag || "");
  const pool = getOrCreateUnifiedCatalogPool(poolKey);
  const targetCount = safePage * CATALOG_PAGE_SIZE;

  const runInPool = async fn => {
    while (pool.inFlight) {
      await pool.inFlight.catch(() => null);
    }
    const p = fn();
    pool.inFlight = p;
    try {
      return await p;
    } finally {
      if (pool.inFlight === p) pool.inFlight = null;
    }
  };

  let deepFallbackItems = null;
  await runInPool(async () => {
    let steps = 0;
    while (
      pool.items.length < targetCount &&
      (!pool.mbExhausted || !pool.mlbdExhausted) &&
      steps < MAX_UPSTREAM_STEPS_PER_REQ
    ) {
      const nextUpPage = pool.fetchedUpstreamPage + 1;
      const prevLen = pool.items.length;
      const batch = await fetchUnifiedCatalogUpstreamBatch({
        category,
        norm,
        upstreamPage: nextUpPage,
        query,
        isMlbdOnlyCategory,
        fetchMb: !wantsMlbdOnly && (nextUpPage === 1 || !pool.mbExhausted),
        fetchMlbd: !wantsMbOnly && (nextUpPage === 1 || !pool.mlbdExhausted),
        interleaveSources
      });
      pool.fetchedUpstreamPage = nextUpPage;
      pool.updatedAt = Date.now();
      const mbDup = countBatchUnseenItems(pool.keyIndex, batch.mbRaw, normalizeCatalogDedupeKey);
      const mlDup = countBatchUnseenItems(pool.keyIndex, batch.mlbdRaw, normalizeCatalogDedupeKey);
      pool.mbExhausted = batch.mbExhausted || (mbDup.validCount >= 5 && mbDup.isDuplicatePage);
      pool.mlbdExhausted = batch.mlbdExhausted || (mlDup.validCount >= 5 && mlDup.isDuplicatePage);
      pool.mbMaxPage = Math.max(pool.mbMaxPage, batch.mbMaxPage || 1);
      pool.mlbdMaxPage = Math.max(pool.mlbdMaxPage, batch.mlbdMaxPage || 1);
      if (batch.mbTotalCount > 0 && !isPlaceholderTotalCount(batch.mbTotalCount)) {
        pool.mbTotalCount = Math.max(pool.mbTotalCount, batch.mbTotalCount);
      }
      if (batch.meta && typeof batch.meta === "object") {
        pool.lastMeta = {
          ...(batch.meta.heading ? { heading: batch.meta.heading } : {}),
          ...(batch.meta.source ? { source: batch.meta.source } : {}),
          ...(batch.meta.activeMirror ? { activeMirror: batch.meta.activeMirror } : {}),
          ...(batch.meta.upstreamPath ? { upstreamPath: batch.meta.upstreamPath } : {}),
          ...(batch.meta.contentSource ? { contentSource: batch.meta.contentSource } : {}),
          ...(typeof batch.meta.isArchiveFallback === "boolean" ? { isArchiveFallback: batch.meta.isArchiveFallback } : {}),
          ...(typeof batch.meta.liveCount === "number" ? { liveCount: batch.meta.liveCount } : {}),
          ...(typeof batch.meta.archiveCount === "number" ? { archiveCount: batch.meta.archiveCount } : {})
        };
      }
      mergeBatchIntoUnifiedPool(pool, batch.rawItems, {
        preserveOrder,
        allowResortWhole: safePage === 1 && prevLen < CATALOG_PAGE_SIZE
      });
      steps++;
    }

    // Deep page bookmark fallback if sequential pooling hit per-request step cap
    if (pool.items.length < targetCount && (!pool.mbExhausted || !pool.mlbdExhausted)) {
      const batch = await fetchUnifiedCatalogUpstreamBatch({
        category,
        norm,
        upstreamPage: safePage,
        query,
        isMlbdOnlyCategory,
        fetchMb: !wantsMlbdOnly && !pool.mbExhausted,
        fetchMlbd: !wantsMbOnly && !pool.mlbdExhausted,
        interleaveSources
      });
      const deduped = dedupeCatalogItems(batch.rawItems).filter(it => {
        const k = normalizeCatalogDedupeKey(it);
        return k && !pool.keyIndex.has(k);
      });
      const ordered = preserveOrder ? deduped : sortCatalogNewestFirst(deduped);
      deepFallbackItems = ordered.slice(0, CATALOG_PAGE_SIZE).map(compactCatalogCard);
    }
  });

  const upstreamHasMore = !pool.mbExhausted || !pool.mlbdExhausted;
  let estimatedTotalCount = pool.items.length;
  if (upstreamHasMore) {
    const mlbdRemPages = pool.mlbdExhausted ? 0 : Math.max(1, pool.mlbdMaxPage - pool.fetchedUpstreamPage);
    const mlbdRemEst = mlbdRemPages * 25;
    const mbRemEst = pool.mbExhausted
      ? 0
      : (pool.mbTotalCount > 0 && !isPlaceholderTotalCount(pool.mbTotalCount))
        ? Math.max(0, pool.mbTotalCount - pool.fetchedUpstreamPage * 24)
        : Math.max(1, pool.mbMaxPage - pool.fetchedUpstreamPage) * 30;
    const combinedRem = (mlbdRemEst > 0 && mbRemEst > 0)
      ? Math.round(Math.max(mlbdRemEst, mbRemEst) + Math.min(mlbdRemEst, mbRemEst) * 0.65)
      : mlbdRemEst + mbRemEst;
    estimatedTotalCount = pool.items.length + Math.max(CATALOG_PAGE_SIZE, combinedRem);
  }

  const paged = paginateCatalogItems(pool.items, safePage, CATALOG_PAGE_SIZE, {
    upstreamHasMore,
    estimatedTotalCount
  });
  const finalItems = deepFallbackItems && deepFallbackItems.length > 0 && paged.items.length === 0 ? deepFallbackItems : paged.items;
  const finalHasMore = finalItems.length > 0 ? paged.hasMore : false;
  const finalTotalPages = finalItems.length > 0 ? paged.totalPages : Math.max(1, Math.min(safePage, paged.totalPages));

  return {
    ...pool.lastMeta,
    ok: true,
    category,
    items: finalItems,
    page: paged.page,
    perPage: paged.perPage,
    pageSize: paged.pageSize,
    totalCount: finalItems.length > 0 ? paged.totalCount : pool.items.length,
    totalItems: finalItems.length > 0 ? paged.totalItems : pool.items.length,
    isExactTotal: !finalHasMore,
    totalPages: finalTotalPages,
    maxPage: finalTotalPages,
    hasMore: finalHasMore,
    pager: {
      page: String(paged.page),
      perPage: paged.perPage,
      totalCount: finalItems.length > 0 ? paged.totalCount : pool.items.length,
      totalPages: finalTotalPages,
      hasMore: finalHasMore,
      nextPage: finalHasMore ? String(paged.page + 1) : ""
    }
  };
}

async function buildMergedHomePayload(query = new URLSearchParams()) {
  const qs = query?.toString?.() || "";
  const homePath = qs ? `/api/movie-api/home?${qs}` : "/api/movie-api/home";
  const normalizeRelayedHome = cfData => {
    const out = { ...cfData, ok: true, isMockFallback: false, relayedFrom: "cloudflare-pages" };
    if ((!Array.isArray(out.heroPool) || !out.heroPool.length) && Array.isArray(out.banners) && out.banners.length) {
      out.heroPool = out.banners;
    }
    if (out.heroSlot == null) out.heroSlot = getHeroRotationSlot();
    if (!out.heroRotationIntervalMs) out.heroRotationIntervalMs = HERO_ROTATION_INTERVAL_MS;
    return out;
  };
  if (shouldUseCfRelay(null)) {
    const cfHome = await fetchJsonFromCloudflareRelay(homePath, { timeoutMs: 6500 });
    if (cfHome?.ok && cfHome.data) {
      const payload = normalizeRelayedHome(cfHome.data);
      const jsonStr = JSON.stringify(payload);
      const gzipBuf = await gzipAsync(Buffer.from(jsonStr, "utf8"), { level: 4 }).catch(() => null);
      return { payload, jsonStr, gzipBuf, builtAt: Date.now() };
    }
    if (isCloudflareStrictOnly()) {
      const mockHome = handleMockMovieApi("home", query, "");
      const payload = { ok: true, ...(mockHome || {}), isMockFallback: true };
      const jsonStr = JSON.stringify(payload);
      const gzipBuf = await gzipAsync(Buffer.from(jsonStr, "utf8"), { level: 4 }).catch(() => null);
      return { payload, jsonStr, gzipBuf, builtAt: Date.now() };
    }
  }
  const hasCardPoster = x => Boolean(x?.poster || x?.previewImage);
  const withHomeCap = (p, ms, fallback = null) =>
    Promise.race([Promise.resolve(p).catch(() => fallback), new Promise(r => setTimeout(() => r(fallback), ms))]);
  const isColdStart = !hasCachedHomeContent(mergedHomeCache);
  const [mbRes, mlbdRes, mlbdBanglaRes] = await Promise.allSettled([
    withHomeCap(handleMovieBoxRoute("home", query), isColdStart ? 3500 : 10000, { ok: true, sections: [], trending: [], banners: [], categories: [], curated: {} }),
    withHomeCap(getMlbdHomeFeed(), isColdStart ? 3500 : 10000, null),
    withHomeCap(getMlbdCatalog({ path: "/language/bangla", page: 1 }), isColdStart ? 3000 : 8000, null)
  ]);
  let resolvedMlbd = mlbdRes.status === "fulfilled" && mlbdRes.value?.ok ? mlbdRes.value : null;
  if (!resolvedMlbd || (!resolvedMlbd.sections?.length && !resolvedMlbd.latest?.length)) {
    try {
      const archiveFeed = await withHomeCap(getMlbdComHomeFeed(), 3500, null);
      if (archiveFeed?.ok && archiveFeed.sections?.length) {
        resolvedMlbd = archiveFeed;
      }
    } catch {}
  }
  const mlbdDirectOk = isMlbdDirectPlaybackAvailable();
  const isDirectlyStreamable = x => Boolean(x && x.hasResource !== false && (mlbdDirectOk || x.source !== "movielinkbd" || x.mbSubjectId));
  const hasPlayableStream = x => Boolean(x && x.hasResource !== false);
  const sortByPlayableThenRecency = (a, b) => {
    if (!mlbdDirectOk) {
      const da = isDirectlyStreamable(a) ? 1 : 0;
      const db = isDirectlyStreamable(b) ? 1 : 0;
      if (db !== da) return db - da;
    }
    const recA = parseHomeRecencyMs(a);
    const recB = parseHomeRecencyMs(b);
    if (recB !== recA) return recB - recA;
    const liveA = a?.fromArchive ? 0 : 1;
    const liveB = b?.fromArchive ? 0 : 1;
    if (liveB !== liveA) return liveB - liveA;
    const upA = parseExactUploadMs(a);
    const upB = parseExactUploadMs(b);
    if (Boolean(upB > 0) !== Boolean(upA > 0)) return upB > 0 ? 1 : -1;
    return upB - upA;
  };
  const rankHomeItems = list =>
    [...(Array.isArray(list) ? list : [])].sort((a, b) => {
      const score = x => (isDirectlyStreamable(x) ? 4 : 0) + (hasCardPoster(x) ? 2 : 0);
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      return parseHomeRecencyMs(b) - parseHomeRecencyMs(a);
    });

  const rawMb = mbRes.status === "fulfilled" && mbRes.value
    ? mbRes.value
    : { ok: true, sections: [], trending: [], banners: [], categories: [], curated: {} };
  const payload = {
    ok: true,
    mlbdDirectAvailable: mlbdDirectOk,
    mlbdContentSource: resolvedMlbd?.ok ? (resolvedMlbd.isArchiveFallback ? "archive" : (resolvedMlbd.contentSource || "live")) : "none",
    isMockFallback: false,
    categories: rawMb.categories || [],
    banners: [],
    trending: [],
    upcoming: Array.isArray(rawMb.upcoming) ? rawMb.upcoming.slice(0, 16).map(compactHomeCard) : [],
    sections: [],
    curated: rawMb.curated ? { ...rawMb.curated } : {},
    mlbdSections: [],
    mlbdTrending: [],
    mlbdCategories: [],
    mlbdBangla: [],
    recentlyUploaded: []
  };

  const isCleanHomeItem = (x, secTitle = "") =>
    Boolean(x && !isNigerianContent(x, secTitle) && !isFilipinoOrPinoyContent(x, secTitle));

  let mlbdFreshNewItems = [];
  if (resolvedMlbd?.ok) {
    const mlbd = resolvedMlbd;
    const rankTrendingItems = list => {
      const arr = Array.isArray(list) ? list : [];
      return arr
        .map((item, idx) => ({
          item,
          idx,
          score: (isDirectlyStreamable(item) ? 4 : 0) + (hasCardPoster(item) ? 2 : 0),
          views: Number(item?.views) || 0
        }))
        .sort((a, b) => (b.score - a.score) || (b.views - a.views) || (a.idx - b.idx))
        .map(x => x.item);
    };
    const itemHomeEligible = x => isCleanHomeItem(x) && hasPlayableStream(x) && (mlbdDirectOk || !resolvedMlbd.isArchiveFallback || isDirectlyStreamable(x));
    const cleanMlbdSecs = (mlbd.sections || [])
      .filter(s => !isNigerianContent(null, s?.title) && !isFilipinoOrPinoyContent(null, s?.title))
      .map(s => {
        const validItems = dedupeCatalogItems(
          (s.items || []).filter(x => isCleanHomeItem(x, s?.title) && hasPlayableStream(x) && (mlbdDirectOk || !resolvedMlbd.isArchiveFallback || isDirectlyStreamable(x)))
        );
        const postered = validItems.filter(hasCardPoster);
        const isMostWatchSec = /^\/mostwatch/i.test(String(s?.categoryPath || ""));
        const sorter = isMostWatchSec ? rankTrendingItems : rankHomeItems;
        const curatedItems = (postered.length >= 4 ? sorter(postered) : sorter(validItems)).slice(0, 20).map(compactHomeCard);
        return { ...s, items: curatedItems };
      })
      .filter(s => s.items.length > 0);

    const explicitLatestSec = cleanMlbdSecs.find(s => /^\/new$/i.test(String(s?.categoryPath || "").replace(/\/+$/, "")));
    const liveMlbdLatest = Array.isArray(mlbd.latest) && mlbd.latest.length
      ? mlbd.latest.filter(x => x && x.fromArchive !== true && isCleanHomeItem(x) && hasPlayableStream(x))
      : (explicitLatestSec?.items || []).filter(x => x && x.fromArchive !== true && isCleanHomeItem(x));
    mlbdFreshNewItems = liveMlbdLatest.slice(0, 28).map(compactCatalogCard);
    payload.mlbdSections = cleanMlbdSecs;
    payload.mlbdLatest = mlbdFreshNewItems;
    payload.mlbdTrending = rankTrendingItems((mlbd.trending || []).filter(x => x && x.fromArchive !== true && itemHomeEligible(x))).slice(0, 18).map(compactCatalogCard);
    payload.mlbdCategories = mlbd.categories || [];
    const existingCats = new Set((payload.categories || []).map(c => c?.path));
    payload.categories = [
      ...(payload.categories || []),
      ...(mlbd.categories || []).filter(c => c?.path && !existingCats.has(c.path))
    ];
    payload.activeMlbdMirror = mlbd.activeMirror;
  }

  const mlbdBanglaSecItems = (payload.mlbdSections || [])
    .find(s => s?.id === "mlbd-bangla" || /^\/language\/bangla$/i.test(s?.categoryPath || ""))?.items || [];
  const mlbdBanglaFeedItems = mlbdBanglaRes.status === "fulfilled" && Array.isArray(mlbdBanglaRes.value?.items)
    ? mlbdBanglaRes.value.items
    : [];
  const mergedBanglaPool = dedupeCatalogItems([...mlbdBanglaFeedItems, ...mlbdBanglaSecItems])
    .filter(x => isCleanHomeItem(x) && hasPlayableStream(x) && (mlbdDirectOk || !x?.fromArchive || isDirectlyStreamable(x)));
  if (mergedBanglaPool.length) {
    payload.mlbdBangla = rankHomeItems(mergedBanglaPool).slice(0, 18).map(compactHomeCard);
  }

  const redundantMbCategoryPaths = new Set([
    "/type/movies",
    "/type/series",
    "/language/hindi-dubbed",
    "/language/korean",
    "/anime",
    "/upcoming"
  ]);
  const mbSections = (rawMb.sections || [])
    .filter(s => {
      if (isNigerianContent(null, s?.title) || isFilipinoOrPinoyContent(null, s?.title)) return false;
      const cp = String(s?.categoryPath || "").trim().toLowerCase();
      if (cp && redundantMbCategoryPaths.has(cp)) return false;
      return true;
    })
    .map(s => ({
      ...s,
      items: (s.items || []).filter(x => isCleanHomeItem(x, s?.title)).slice(0, 16).map(compactHomeCard)
    }))
    .filter(s => s.items.length > 0);
  payload.sections = mbSections;

  if (Array.isArray(rawMb.trending)) {
    payload.trending = rawMb.trending.filter(x => isCleanHomeItem(x) && !isMusicOrClipSubject(x)).slice(0, 18).map(compactHomeCard);
  }

  if (payload.curated) {
    for (const key of Object.keys(payload.curated)) {
      const arr = payload.curated[key];
      if (!Array.isArray(arr)) continue;
      const limit = key === "top10" ? 10 : key === "recentlyAdded" ? 20 : 18;
      payload.curated[key] = arr
        .filter(x => isCleanHomeItem(x) && !isMusicOrClipSubject(x))
        .slice(0, limit)
        .map(compactHomeCard);
    }
    const existingIb = Array.isArray(payload.curated.indiaBangladeshTrending) ? payload.curated.indiaBangladeshTrending : [];
    const banglaPool = Array.isArray(payload.mlbdBangla) ? payload.mlbdBangla : [];
    const playablePosteredBangla = banglaPool.filter(x => isDirectlyStreamable(x) && hasCardPoster(x));
    const posteredBangla = banglaPool.filter(hasCardPoster);
    const seen = new Set();
    const prioritized = [
      ...playablePosteredBangla.slice(0, 6),
      ...existingIb.filter(x => hasCardPoster(x) && !isMusicOrClipSubject(x)),
      ...posteredBangla.slice(0, 8),
      ...existingIb.filter(x => !isMusicOrClipSubject(x))
    ];
    payload.curated.indiaBangladeshTrending = prioritized.filter(x => {
      if (!x || !isCleanHomeItem(x) || isMusicOrClipSubject(x)) return false;
      const k = x.path || x.subjectId || x.title;
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 18);
  }

  // First line & Hero Spotlight focus strictly on Trending + BD/India movies & dramas
  const bdIndiaFreshMlbd = mlbdFreshNewItems.filter(isBdOrIndiaContent);
  const recentPoolRaw = [
    ...bdIndiaFreshMlbd,
    ...(payload.mlbdBangla || []),
    ...(payload.curated?.indiaBangladeshTrending || []),
    ...(payload.curated?.bengali || []),
    ...(payload.mlbdTrending || []),
    ...(payload.curated?.hindiMovies || []),
    ...(payload.curated?.hindiSeries || []),
    ...(payload.curated?.southIndian || []),
    ...(payload.trending || []),
    ...(payload.curated?.trending || []),
    ...(payload.curated?.top10 || [])
  ];
  const isEligibleFeatured = x => Boolean(
    x &&
    isCleanHomeItem(x) &&
    !isMusicOrClipSubject(x) &&
    !isAdultCatalogItem(x) &&
    !isUpcomingUnreleased(x) &&
    hasPlayableStream(x) &&
    hasCardPoster(x)
  );
  const trendingIds = new Set(
    [...(payload.mlbdTrending || []), ...(payload.trending || []), ...(payload.curated?.trending || []), ...(payload.curated?.top10 || [])]
      .map(x => x?.path || x?.subjectId || x?.title)
      .filter(Boolean)
  );
  const isRealityTvShow = x => /\b(?:bigg\s*boss|dadagiri|indian\s+idol|sa\s+re\s+ga\s+ma|mtv\s+roadies|game\s+show|kbc|kaun\s+banega)\b/i.test(String(x?.title || ""));
  const sortFeaturedBdIndiaTrending = (a, b) => {
    const score = x =>
      (isDirectlyStreamable(x) ? 8 : 0) +
      (isRealityTvShow(x) ? 0 : 4) +
      (isBdOrIndiaContent(x) ? 3 : 0) +
      (trendingIds.has(x?.path || x?.subjectId || x?.title) ? 3 : 0) +
      (x?.fromArchive ? 0 : 1);
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return sortByPlayableThenRecency(a, b);
  };
  let featuredRecentList = dedupeCatalogItems(recentPoolRaw.filter(isEligibleFeatured));
  if (featuredRecentList.length < 8) {
    featuredRecentList = dedupeCatalogItems([
      ...featuredRecentList,
      ...(payload.curated?.recentlyAdded || []).filter(isEligibleFeatured)
    ]);
  }
  payload.recentlyUploaded = featuredRecentList
    .sort(sortFeaturedBdIndiaTrending)
    .slice(0, 20)
    .map(compactHomeCard);

  const mbBanners = (rawMb.banners || [])
    .filter(x => isEligibleFeatured(x) && (isBdOrIndiaContent(x) || trendingIds.has(x?.path || x?.subjectId || x?.title)))
    .map(compactHomeCard);
  const mlbdBanners = (resolvedMlbd?.ok && Array.isArray(resolvedMlbd?.banners) ? resolvedMlbd.banners : [])
    .filter(x => isEligibleFeatured(x) && (isBdOrIndiaContent(x) || trendingIds.has(x?.path || x?.subjectId || x?.title)))
    .map(compactHomeCard);
  const isHeroCandidate = x => isEligibleFeatured(x) && !isRealityTvShow(x);
  const heroPool = interleaveHeroPools(
    [
      (payload.curated?.indiaBangladeshTrending || []).filter(isHeroCandidate),
      (payload.curated?.hindiMovies || []).filter(isHeroCandidate),
      (payload.curated?.southIndian || []).filter(isHeroCandidate),
      [...(payload.mlbdTrending || []), ...(payload.trending || []), ...(payload.curated?.trending || []), ...(payload.curated?.top10 || [])].filter(isHeroCandidate),
      (payload.curated?.hollywood || []).filter(isHeroCandidate),
      [...(payload.curated?.kDramas || []), ...(payload.curated?.hindiSeries || [])].filter(isHeroCandidate),
      [...(payload.mlbdBangla || []), ...(payload.curated?.bengali || [])].filter(isHeroCandidate),
      [...(payload.curated?.imdbTopRated || []), ...(payload.curated?.latestMovies || []), ...payload.recentlyUploaded, ...mbBanners, ...mlbdBanners].filter(isHeroCandidate)
    ],
    48
  ).map(compactHomeCard);
  const heroSlot = getHeroRotationSlot();
  payload.heroRotationIntervalMs = HERO_ROTATION_INTERVAL_MS;
  payload.heroSlot = heroSlot;
  payload.heroPool = heroPool;
  payload.banners = selectHeroBannersForSlot(heroPool.length ? heroPool : payload.recentlyUploaded, heroSlot, 8);

  // Preserve healthy provider data from previous cache if a refresh timed out on only one provider
  const prevPayload = !query.toString() && mergedHomeCache?.payload && !mergedHomeCache.payload.isMockFallback
    ? mergedHomeCache.payload
    : null;
  if (prevPayload) {
    if (!hasMbHomeContent(payload) && hasMbHomeContent(prevPayload)) {
      if (Array.isArray(prevPayload.sections) && prevPayload.sections.length) payload.sections = prevPayload.sections;
      if (Array.isArray(prevPayload.trending) && prevPayload.trending.length) payload.trending = prevPayload.trending;
      if (Array.isArray(prevPayload.upcoming) && prevPayload.upcoming.length) payload.upcoming = prevPayload.upcoming;
      if (prevPayload.curated && typeof prevPayload.curated === "object") {
        payload.curated = { ...prevPayload.curated, ...(payload.curated || {}) };
        for (const k of Object.keys(prevPayload.curated)) {
          if (!Array.isArray(payload.curated[k]) || !payload.curated[k].length) {
            payload.curated[k] = prevPayload.curated[k];
          }
        }
      }
      if (!payload.banners.length && Array.isArray(prevPayload.banners) && prevPayload.banners.length) {
        payload.banners = prevPayload.banners;
      }
    }
    if ((!hasMlbdHomeContent(payload) || (payload.mlbdContentSource === "archive" && prevPayload.mlbdContentSource === "live")) && hasMlbdHomeContent(prevPayload)) {
      payload.mlbdSections = prevPayload.mlbdSections;
      if (Array.isArray(prevPayload.mlbdLatest) && prevPayload.mlbdLatest.length) payload.mlbdLatest = prevPayload.mlbdLatest;
      if (Array.isArray(prevPayload.mlbdTrending) && prevPayload.mlbdTrending.length) payload.mlbdTrending = prevPayload.mlbdTrending;
      if (Array.isArray(prevPayload.mlbdBangla) && prevPayload.mlbdBangla.length) payload.mlbdBangla = prevPayload.mlbdBangla;
      if (prevPayload.activeMlbdMirror) payload.activeMlbdMirror = prevPayload.activeMlbdMirror;
      payload.mlbdContentSource = prevPayload.mlbdContentSource;
    }
    if (payload.recentlyUploaded.length < 8 && Array.isArray(prevPayload.recentlyUploaded) && prevPayload.recentlyUploaded.length > payload.recentlyUploaded.length) {
      payload.recentlyUploaded = dedupeCatalogItems([...payload.recentlyUploaded, ...prevPayload.recentlyUploaded]).filter(isEligibleFeatured).slice(0, 20);
    }
    if (payload.heroPool.length < 16 && Array.isArray(prevPayload.heroPool) && prevPayload.heroPool.length > payload.heroPool.length) {
      payload.heroPool = dedupeCatalogItems([...payload.heroPool, ...prevPayload.heroPool]).filter(isHeroCandidate).slice(0, 48).map(compactHomeCard);
      payload.banners = selectHeroBannersForSlot(payload.heroPool, heroSlot, 8);
    }
  }

  const hasAnyHomeItems = Boolean(
    payload.banners.length ||
    payload.recentlyUploaded.length ||
    payload.mlbdSections.length ||
    payload.sections.length ||
    payload.trending.length
  );
  if ((!hasAnyHomeItems || !isCompleteHomePayload(payload)) && hasConfiguredCfRelay()) {
    const cfHome = await fetchJsonFromCloudflareRelay(homePath, { timeoutMs: 6000 }).catch(() => null);
    if (cfHome?.ok && cfHome.data) {
      const cfPayload = normalizeRelayedHome(cfHome.data);
      if (homeCompletenessScore(cfPayload) > homeCompletenessScore(payload) || !hasAnyHomeItems) {
        markCfAutoPreferredIfConfigured();
        const jsonStr = JSON.stringify(cfPayload);
        const gzipBuf = await gzipAsync(Buffer.from(jsonStr, "utf8"), { level: 4 }).catch(() => null);
        return { payload: cfPayload, jsonStr, gzipBuf, builtAt: Date.now() };
      }
    }
  }
  if (!hasAnyHomeItems) {
    const mockHome = handleMockMovieApi("home", query, "");
    if (mockHome && typeof mockHome === "object") {
      Object.assign(payload, mockHome);
      payload.isMockFallback = true;
    }
  }

  const jsonStr = JSON.stringify(payload);
  const gzipBuf = await gzipAsync(Buffer.from(jsonStr, "utf8"), { level: 4 }).catch(() => null);
  return { payload, jsonStr, gzipBuf, builtAt: Date.now() };
}

function hasMbHomeContent(p) {
  if (!p || p.ok !== true || p.isMockFallback) return false;
  const curatedHasItems = p.curated && typeof p.curated === "object"
    ? Object.values(p.curated).some(v => Array.isArray(v) && v.length > 0)
    : false;
  return Boolean(
    (Array.isArray(p.sections) && p.sections.length > 0) ||
    (Array.isArray(p.trending) && p.trending.length > 0) ||
    curatedHasItems
  );
}

function hasMlbdHomeContent(p) {
  if (!p || p.ok !== true || p.isMockFallback) return false;
  return Boolean(Array.isArray(p.mlbdSections) && p.mlbdSections.length > 0);
}

function isCompleteHomePayload(p) {
  if (!p || p.ok !== true || p.isMockFallback) return false;
  const hasSubstantialMb = Boolean(
    ((Array.isArray(p.sections) && p.sections.length >= 2) || (Array.isArray(p.curated?.hindiMovies) && p.curated.hindiMovies.length >= 4)) &&
    ((Array.isArray(p.trending) && p.trending.length >= 4) || (Array.isArray(p.curated?.southIndian) && p.curated.southIndian.length >= 4))
  );
  const hasSubstantialMlbd = Boolean(
    Array.isArray(p.mlbdSections) &&
    p.mlbdSections.length >= 2 &&
    p.mlbdContentSource !== "archive" &&
    ((Array.isArray(p.mlbdLatest) && p.mlbdLatest.length >= 4) || (Array.isArray(p.mlbdTrending) && p.mlbdTrending.length >= 4))
  );
  return hasSubstantialMb && hasSubstantialMlbd;
}

function homeCompletenessScore(p) {
  if (!p || p.ok !== true || p.isMockFallback) return 0;
  let score = 0;
  if (hasMbHomeContent(p)) score += 4 + Math.min(4, Math.floor((p.sections?.length || 0) / 3));
  if (hasMlbdHomeContent(p)) score += (p.mlbdContentSource === "archive" ? 2 : 5);
  if (Array.isArray(p.mlbdLatest) && p.mlbdLatest.length > 0) score += 2;
  if (Array.isArray(p.mlbdTrending) && p.mlbdTrending.length > 0) score += 2;
  if (Array.isArray(p.recentlyUploaded) && p.recentlyUploaded.length > 0) score += 1;
  return score;
}

function hasCachedHomeContent(entry) {
  const p = entry?.payload;
  if (!p || p.ok !== true || p.isMockFallback) return false;
  return Boolean(
    (Array.isArray(p.banners) && p.banners.length > 0) ||
    (Array.isArray(p.recentlyUploaded) && p.recentlyUploaded.length > 0) ||
    (Array.isArray(p.mlbdSections) && p.mlbdSections.length > 0) ||
    (Array.isArray(p.sections) && p.sections.length > 0) ||
    (Array.isArray(p.trending) && p.trending.length > 0)
  );
}

function hasHomeContentServer(p) {
  if (!p || p.ok !== true) return false;
  const curatedHasItems = p.curated && typeof p.curated === "object"
    ? Object.values(p.curated).some(v => Array.isArray(v) && v.length > 0)
    : false;
  return Boolean(
    (Array.isArray(p.banners) && p.banners.length > 0) ||
    (Array.isArray(p.recentlyUploaded) && p.recentlyUploaded.length > 0) ||
    (Array.isArray(p.mlbdSections) && p.mlbdSections.length > 0) ||
    (Array.isArray(p.sections) && p.sections.length > 0) ||
    (Array.isArray(p.trending) && p.trending.length > 0) ||
    curatedHasItems
  );
}

function isUsableHomePayload(p) {
  return hasMbHomeContent(p) || hasMlbdHomeContent(p);
}

function syncMergedHomeCacheHeroSlot(entry) {
  if (!entry || !entry.payload) return entry;
  const currentSlot = getHeroRotationSlot();
  if (entry.payload.heroSlot !== currentSlot && Array.isArray(entry.payload.heroPool) && entry.payload.heroPool.length) {
    entry.payload.heroSlot = currentSlot;
    entry.payload.heroRotationIntervalMs = HERO_ROTATION_INTERVAL_MS;
    entry.payload.banners = selectHeroBannersForSlot(entry.payload.heroPool, currentSlot, 8);
    entry.jsonStr = JSON.stringify(entry.payload);
    entry.gzipBuf = null;
  }
  return entry;
}

async function getMergedHomePayloadCached(query = new URLSearchParams()) {
  const qs = query.toString();
  if (qs) {
    return await buildMergedHomePayload(query);
  }
  const now = Date.now();
  const hasContent = hasCachedHomeContent(mergedHomeCache);
  if (hasContent) {
    syncMergedHomeCacheHeroSlot(mergedHomeCache);
  }
  const isComplete = isCompleteHomePayload(mergedHomeCache?.payload);
  const isUsable = isUsableHomePayload(mergedHomeCache?.payload);
  const effectiveFreshMs = isComplete ? HOME_FRESH_MS : (isUsable ? 15000 : 3000);
  if (hasContent && now - mergedHomeCache.builtAt < effectiveFreshMs) {
    return mergedHomeCache;
  }
  const ensureHomeRefresh = () => {
    if (!mergedHomeInFlight) {
      mergedHomeInFlight = buildMergedHomePayload(new URLSearchParams())
        .then(res => {
          if (homeCompletenessScore(res?.payload) >= homeCompletenessScore(mergedHomeCache?.payload) || !hasCachedHomeContent(mergedHomeCache)) {
            mergedHomeCache = res;
            if (isUsableHomePayload(res?.payload)) {
              saveHomeSnapshotToDisk(res);
            }
            liveFeatures.recordHomeSnapshotForSync(res?.payload, {
              broadcastIfNew: liveFeatures.syncState.syncCount > 0
            });
          }
          return mergedHomeCache || res;
        })
        .catch(() => mergedHomeCache)
        .finally(() => {
          mergedHomeInFlight = null;
        });
    }
    return mergedHomeInFlight;
  };
  if (hasContent && (isComplete || isUsable) && now - mergedHomeCache.builtAt < HOME_STALE_MS) {
    ensureHomeRefresh();
    return mergedHomeCache;
  }
  const refreshPromise = ensureHomeRefresh();
  if (hasContent) {
    return await Promise.race([
      refreshPromise,
      new Promise(resolve => setTimeout(() => resolve(mergedHomeCache), 8000))
    ]);
  }
  return await refreshPromise;
}

// Cached pre-gzipped static text serving (.html, .css, .js, .svg, .xml, .txt)
const STATIC_TEXT_MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8"
};
const staticGzipCache = new Map();
let indexHtmlTemplateCache = null;

async function getIndexHtmlTemplate() {
  const indexPath = path.join(__dirname, "index.html");
  const stat = await fs.promises.stat(indexPath);
  const sig = `${stat.mtimeMs}:${stat.size}`;
  if (!indexHtmlTemplateCache || indexHtmlTemplateCache.sig !== sig) {
    const html = await fs.promises.readFile(indexPath, "utf8");
    indexHtmlTemplateCache = { mtimeMs: stat.mtimeMs, size: stat.size, sig, html };
  }
  return indexHtmlTemplateCache;
}

app.get(["/", "/index.html"], async (req, res, next) => {
  try {
    if (!hasCachedHomeContent(mergedHomeCache)) {
      getMergedHomePayloadCached().catch(() => {});
      return next();
    }
    syncMergedHomeCacheHeroSlot(mergedHomeCache);
    if (Date.now() - mergedHomeCache.builtAt >= HOME_FRESH_MS) {
      getMergedHomePayloadCached().catch(() => {});
    }
    const tpl = await getIndexHtmlTemplate();
    const cacheKey = `${tpl.sig}:${mergedHomeCache.builtAt}:${mergedHomeCache.payload?.heroSlot || 0}`;
    let hydratedCache = mergedHomeCache._hydratedHtml;
    if (!hydratedCache || hydratedCache.key !== cacheKey) {
      const p = mergedHomeCache.payload;
      const trimShelfItems = (arr, limit = 8) => (Array.isArray(arr) ? arr.slice(0, limit) : []);
      const bootCuratedKeys = new Set(["top10", "trending", "hindiMovies", "bangla", "korean", "anime", "series", "latest"]);
      const leanCurated = p?.curated && typeof p.curated === "object"
        ? Object.fromEntries(
            Object.entries(p.curated)
              .filter(([k]) => bootCuratedKeys.has(k))
              .map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, k === "top10" ? 10 : 8) : v])
          )
        : {};
      const leanPayload = {
        ...p,
        __partialBoot: true,
        banners: trimShelfItems(p?.banners, 6),
        heroPool: trimShelfItems(p?.heroPool || p?.banners, 8),
        trending: trimShelfItems(p?.trending, 8),
        upcoming: trimShelfItems(p?.upcoming, 6),
        mlbdTrending: trimShelfItems(p?.mlbdTrending, 8),
        mlbdBangla: trimShelfItems(p?.mlbdBangla, 8),
        mlbdLatest: trimShelfItems(p?.mlbdLatest, 8),
        recentlyUploaded: trimShelfItems(p?.recentlyUploaded, 8),
        sections: (Array.isArray(p?.sections) ? p.sections : []).slice(0, 4).map(s => ({
          ...s,
          items: trimShelfItems(s?.items, 8)
        })),
        mlbdSections: (Array.isArray(p?.mlbdSections) ? p.mlbdSections : []).slice(0, 4).map(s => ({
          ...s,
          items: trimShelfItems(s?.items, 8)
        })),
        curated: leanCurated
      };
      const safeJson = JSON.stringify(leanPayload)
        .replace(/</g, "\\u003c")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
      const hydrated = tpl.html.replace(
        '<script id="cvHomeBootstrap"></script>',
        () => `<script>window.__CV_INITIAL_HOME__=${safeJson};</script>`
      );
      const outBuf = Buffer.from(hydrated, "utf8");
      const [gzBuf, brBuf] = await Promise.all([
        gzipAsync(outBuf, { level: 5 }).catch(() => null),
        brotliAsync(outBuf, 5).catch(() => null)
      ]);
      hydratedCache = { key: cacheKey, outBuf, gzBuf, brBuf };
      mergedHomeCache._hydratedHtml = hydratedCache;
    }
    res.setHeader(
      "Cache-Control",
      isCompleteHomePayload(mergedHomeCache.payload)
        ? "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
        : "no-cache, no-store, must-revalidate"
    );
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Vary", "Accept-Encoding");
    const acceptEnc = String(req.headers["accept-encoding"] || "");
    if (/\bbr\b/i.test(acceptEnc) && hydratedCache.brBuf) {
      res.setHeader("Content-Encoding", "br");
      res.setHeader("Content-Length", String(hydratedCache.brBuf.length));
      return res.end(req.method === "HEAD" ? undefined : hydratedCache.brBuf);
    }
    if (/\bgzip\b/i.test(acceptEnc) && hydratedCache.gzBuf) {
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Length", String(hydratedCache.gzBuf.length));
      return res.end(req.method === "HEAD" ? undefined : hydratedCache.gzBuf);
    }
    res.setHeader("Content-Length", String(hydratedCache.outBuf.length));
    return res.end(req.method === "HEAD" ? undefined : hydratedCache.outBuf);
  } catch {
    return next();
  }
});

app.use(async (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const acceptEnc = String(req.headers["accept-encoding"] || "");
  const useBr = /\bbr\b/i.test(acceptEnc);
  const useGz = /\bgzip\b/i.test(acceptEnc);
  if (!useBr && !useGz) return next();

  let reqPath = req.path || "/";
  if (reqPath === "/") reqPath = "/index.html";
  let ext = path.extname(reqPath).toLowerCase();
  if (!ext && !reqPath.endsWith("/") && !reqPath.startsWith("/api/")) {
    reqPath = `${reqPath}.html`;
    ext = ".html";
  }
  const mime = STATIC_TEXT_MIME[ext];
  if (!mime) return next();

  let decodedPath = "";
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch {
    return next();
  }
  const resolved = path.resolve(__dirname, "." + decodedPath);
  if (!resolved.startsWith(__dirname + path.sep) && resolved !== path.join(__dirname, "index.html")) {
    return next();
  }
  try {
    const stat = await fs.promises.stat(resolved);
    if (!stat.isFile() || stat.size < 512 || stat.size > 2 * 1024 * 1024) return next();
    const cacheSig = `${stat.mtimeMs}:${stat.size}`;
    let entry = staticGzipCache.get(resolved);
    if (!entry || entry.sig !== cacheSig) {
      const rawBuf = await fs.promises.readFile(resolved);
      const [gzBuf, brBuf] = await Promise.all([
        gzipAsync(rawBuf, { level: 6 }),
        brotliAsync(rawBuf, 6).catch(() => null)
      ]);
      const etag = `W/"${createHash("sha1").update(rawBuf).digest("hex").slice(0, 16)}"`;
      entry = { sig: cacheSig, gzBuf, brBuf, etag };
      if (staticGzipCache.size > 80) {
        const oldest = staticGzipCache.keys().next().value;
        if (oldest) staticGzipCache.delete(oldest);
      }
      staticGzipCache.set(resolved, entry);
    }
    const hasVersionQs = Boolean(req.query && req.query.v);
    if (ext === ".html" || reqPath === "/service-worker.js") {
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
    } else if (ext === ".css" || ext === ".js") {
      res.setHeader("Cache-Control", hasVersionQs ? "public, max-age=604800, stale-while-revalidate=2592000, immutable" : "public, max-age=300, must-revalidate");
    } else {
      res.setHeader("Cache-Control", "public, max-age=3600");
    }
    res.setHeader("Content-Type", mime);
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("ETag", entry.etag);
    if (req.get("if-none-match") === entry.etag) {
      return res.status(304).end();
    }
    if (useBr && entry.brBuf) {
      res.setHeader("Content-Encoding", "br");
      res.setHeader("Content-Length", String(entry.brBuf.length));
      return res.end(req.method === "HEAD" ? undefined : entry.brBuf);
    }
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Length", String(entry.gzBuf.length));
    return res.end(req.method === "HEAD" ? undefined : entry.gzBuf);
  } catch {
    return next();
  }
});

// Serve static HTML/CSS/JS/assets from repository root
app.use(
  express.static(__dirname, {
    extensions: ["html"],
    setHeaders: (res, filePath, _stat) => {
      if (/\.html$/i.test(filePath) || /[\\/]service-worker\.js$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
      } else if (/\.webmanifest$/i.test(filePath)) {
        res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
      } else if (/\.(?:js|css)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "public, max-age=300, must-revalidate");
      }
    }
  })
);

const configureServer = srv => {
  srv.requestTimeout = 0;
  srv.headersTimeout = 60000;
  srv.keepAliveTimeout = 65000;
  return srv;
};

const warmCatalogRoute = cat => {
  const norm = cat.toLowerCase().replace(/\/+$/, "") || "/";
  return getSwrJsonCached(
    `api:catalog:${norm}:all:1`,
    {
      freshMs: 90000,
      staleMs: 600000,
      isCacheable: d => Boolean(d?.ok && Array.isArray(d?.items) && d.items.length > 0)
    },
    () => buildUnifiedCatalogPayload(cat, 1, new URLSearchParams({ category: cat, page: "1" }))
  ).catch(() => {});
};

let autoSyncInterval = null;
const startPeriodicAutoSync = () => {
  if (autoSyncInterval) return;
  autoSyncInterval = setInterval(async () => {
    if (liveFeatures.syncState.syncing || mergedHomeInFlight) return;
    liveFeatures.syncState.syncing = true;
    try {
      const fresh = await (mergedHomeInFlight = buildMergedHomePayload(new URLSearchParams())
        .then(r => {
          if (homeCompletenessScore(r?.payload) >= homeCompletenessScore(mergedHomeCache?.payload) || !hasCachedHomeContent(mergedHomeCache)) {
            mergedHomeCache = r;
          }
          return r;
        })
        .finally(() => {
          mergedHomeInFlight = null;
        }));
      if (hasCachedHomeContent(fresh)) {
        liveFeatures.recordHomeSnapshotForSync(fresh.payload, {
          broadcastIfNew: liveFeatures.syncState.syncCount > 0
        });
      }
    } catch {} finally {
      liveFeatures.syncState.syncing = false;
    }
  }, 180_000);
  autoSyncInterval.unref?.();
};

const warmStartupCaches = () => {
  if (!mergedHomeCache) {
    const diskSnap = loadHomeSnapshotFromDisk();
    if (diskSnap && hasCachedHomeContent(diskSnap)) {
      mergedHomeCache = diskSnap;
      console.log("Loaded instant home snapshot from disk; refreshing live feed in background");
    }
  }
  setImmediate(() => {
    discoverLiveMirrorOrigin(3200, false)
      .then(origins => {
        if (Array.isArray(origins) && origins.length) {
          return mlbdFetchPage("/", { ttlMs: 120000, timeoutMs: 3500, budgetMs: 4500 }).catch(() => {});
        }
      })
      .catch(() => {});
    const homeWarmPromise = getMergedHomePayloadCached().catch(() => {});
    getSwrJsonCached(
      "api:sports",
      { freshMs: 20000, staleMs: 90000, isCacheable: d => Boolean(d?.ok && Array.isArray(d?.channels) && d.channels.length > 0) },
      () => handleMovieBoxRoute("sports", new URLSearchParams())
    ).catch(() => {});

    homeWarmPromise.then(() => {
      startPeriodicAutoSync();
      setTimeout(() => {
        getResolvedGithubApkBinary().catch(() => {});
        getSwrJsonCached("api:hot-search:0", { freshMs: 120000, staleMs: 600000 }, () => handleMovieBoxRoute("hot-search", new URLSearchParams())).catch(() => {});
        getSwrJsonCached(
          "api:reels:all:1:en",
          {
            freshMs: 180000,
            staleMs: 900000,
            isCacheable: d => Boolean(d?.ok && ((Array.isArray(d?.items) && d.items.length > 0) || (Array.isArray(d?.trailers) && d.trailers.length > 0)))
          },
          async () => {
            if (isCinePulseConfigured()) {
              const cpRes = await fetchCinePulseApi("reels", new URLSearchParams({ type: "all", page: "1", lang: "en" }), { timeoutMs: 14000 });
              if (cpRes.ok && cpRes.data) return normalizeCinePulsePayload("reels", cpRes.data);
            }
            return await handleMovieBoxRoute("shorts", new URLSearchParams({ type: "all", page: "1" }));
          }
        ).catch(() => {});
      }, 2500);

      // Stagger secondary catalog warmups gently so they never contend with initial page loads
      const staggerCats = ["/type/movies", "/type/series", "/language/hindi-dubbed", "/language/korean", "/southIndian", "/anime"];
      setTimeout(async () => {
        for (const cat of staggerCats) {
          await warmCatalogRoute(cat);
          await new Promise(r => setTimeout(r, 1600));
        }
      }, 8500);
    });
  });
};

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    try { liveFeatures.cleanupAllHlsSessions(); } catch {}
    process.exit(0);
  });
}

// Preload disk snapshot synchronously before accepting connections so the very first request is instant
if (!mergedHomeCache) {
  const bootSnap = loadHomeSnapshotFromDisk();
  if (bootSnap && hasCachedHomeContent(bootSnap)) {
    mergedHomeCache = bootSnap;
  }
}

if (IS_PORT_NUMBER) {
  const httpServer = http.createServer({ maxHeaderSize: 65536 }, app);
  configureServer(
    httpServer.listen(PORT, HOST, () => {
      console.log(`MovieStream BD server listening on http://${HOST}:${PORT}`);
      console.log("Primary upstream: MovieBox Direct API (https://h5-api.aoneroom.com)");
      warmStartupCaches();
    })
  );
} else {
  const httpServer = http.createServer({ maxHeaderSize: 65536 }, app);
  configureServer(
    httpServer.listen(PORT, () => {
      console.log(`MovieStream BD server listening on socket/pipe ${PORT}`);
      console.log("Primary upstream: MovieBox Direct API (https://h5-api.aoneroom.com)");
      warmStartupCaches();
    })
  );
}

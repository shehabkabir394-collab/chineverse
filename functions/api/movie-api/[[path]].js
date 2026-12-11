import {
  MOVIEBOX_PLAYER_REFERER,
  MOVIEBOX_REFERER,
  MOVIEBOX_UA,
  configureMediaSecret,
  handleMovieBoxRoute,
  sortByReleaseNewest,
  verifyMediaToken
} from "../../../moviebox-api.js";
import {
  getActiveMlbdReferer,
  getMlbdCatalog,
  getMlbdCategories,
  getMlbdDetails,
  getMlbdFilteredCatalog,
  getMlbdHomeFeed,
  getMlbdStream,
  isMlbdDirectPlaybackAvailable,
  isMlbdPath,
  resolveSafeMlbdToken,
  validateExternalHttpUrl
} from "../../../movielinkbd-api.js";
import { handleMockMovieApi } from "../../../mock-catalog.js";
import {
  computeDownloadStreamPlan,
  isKnownProtectedMediaHost,
  isNonVideoPayloadHeaders,
  looksLikeErrorBodyBytes,
  parseClientRangeHeader,
  rankDownloadSources,
  selectDownloadCandidatesWithResumeLock
} from "../../../lib/media-delivery.js";
import { getCinePulseUpstream, normalizeCinePulsePayload } from "../../../lib/cinepulse-normalize.js";
import { sanitizeMovieStreamFilename } from "../../../lib/mlbd-gateway.js";
import {
  CATALOG_PAGE_SIZE,
  isBdOrIndiaContent,
  isFilipinoOrPinoyContent,
  isGlobalChartRankingList,
  isMusicOrClipSubject,
  isNigerianContent,
  isPlaceholderTotalCount,
  isUpcomingUnreleased,
  normalizeCatalogTitleKey,
  paginateCatalogItems,
  resolveRankingCategoryPath
} from "../../../lib/catalog-rules.js";
import {
  passesPlatformContentRules,
  resolvePlatformSpec
} from "../../../lib/platform-rules.js";

const CINEPULSE_ROUTES = {
  home: "home",
  reels: "reels",
  categories: "categories",
  catalog: "catalog",
  search: "search",
  suggest: "suggest",
  "updates-24h": "updates-24h",
  details: "details",
  stream: "stream",
  captions: "captions",
  related: "related",
  comments: "comments",
  staff: "staff",
  trending: "trending",
  ranking: "ranking",
  "hot-search": "hot-search",
  filter: "filter",
  "filter-options": "filter-options",
  platform: "platform",
  upcoming: "upcoming",
  "sports/matches": "sports/matches",
  "sports/leagues": "sports/leagues",
  "sports-leagues": "sports/leagues",
  "bottom-tabs": "bottom-tabs",
  "app-info": "app-info",
  status: "status"
};

function json(data, status = 200, cacheControl = "no-store") {
  const isCacheable = Boolean(status === 200 && cacheControl && !/\bno-store\b/i.test(cacheControl));
  const cdnHeader = isCacheable ? cacheControl : "no-store";
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
      "cdn-cache-control": cdnHeader,
      "cloudflare-cdn-cache-control": cdnHeader,
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin"
    }
  });
}

async function fetchWithConnectTimeout(url, method, headers, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException("Connect timeout", "TimeoutError")), timeoutMs);
  try {
    return await fetch(url, { method, headers, redirect: "follow", signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMediaRange(targetUrl, method, reqHeaders) {
  const headers = new Headers({
    "User-Agent": MOVIEBOX_UA,
    Accept: reqHeaders.get("accept") || "*/*",
    Referer: MOVIEBOX_PLAYER_REFERER
  });
  const range = reqHeaders.get("range") || "";
  const ifRange = reqHeaders.get("if-range") || "";
  const parsedRange = parseClientRangeHeader(range);
  const isResumeRange = Boolean(parsedRange && !parsedRange.isSuffix && parsedRange.start > 0);
  if (range) headers.set("range", range);
  if (ifRange) headers.set("if-range", ifRange);

  let upstream = await fetchWithConnectTimeout(targetUrl, method, headers, 30000);
  if (upstream.status === 403) {
    try { await upstream.body?.cancel(); } catch {}
    for (const altRef of ["https://moviebox.ph/", MOVIEBOX_REFERER]) {
      const altHeaders = new Headers(headers);
      altHeaders.set("Referer", altRef);
      upstream = await fetchWithConnectTimeout(targetUrl, method, altHeaders, 30000);
      if (upstream.ok || upstream.status === 206) break;
      try { await upstream.body?.cancel(); } catch {}
    }
  }
  if (method === "GET" && isResumeRange && upstream.status === 200 && ifRange) {
    try { await upstream.body?.cancel(); } catch {}
    const retryHeaders = new Headers(headers);
    retryHeaders.delete("if-range");
    upstream = await fetchWithConnectTimeout(targetUrl, "GET", retryHeaders, 30000);
  }
  return upstream;
}

function buildDownloadDisposition(rawName) {
  const withExt = sanitizeMovieStreamFilename(rawName, "MovieStreamBD-Video.mp4");
  const ascii = withExt.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "") || "MovieStreamBD-Video.mp4";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(withExt)}`;
}

async function handleDownloadFile(request, incoming, env) {
  try {
    const query = new URLSearchParams(incoming.search);
    const reqPath = String(query.get("path") || "");
    const reqTitle = String(query.get("title") || "");
    const reqQuality = String(query.get("quality") || query.get("res") || "").match(/\d{3,4}/)?.[0] || "";
    const expectedSize = Number(query.get("size") || 0) || 0;
    const range = request.headers.get("range") || "";
    const parsedClientRange = parseClientRangeHeader(range);
    const resumeOffset = parsedClientRange && !parsedClientRange.isSuffix ? parsedClientRange.start : 0;
    const explicitCpToken = String(query.get("cp") || "").trim();
    const dubLock = query.get("dubLock") === "1";
    const mlbdMode = isMlbdPath(reqPath);

    const isDirectMp4Source = s => {
      if (!s?.url) return false;
      const u = String(s.url);
      const meta = `${s.type || ""} ${s.format || ""} ${s.mime || ""}`;
      return !/\.m3u8(?:$|[?#])/i.test(u) && !/\/api\/mlbd-hls\.m3u8/i.test(u) && !/\b(?:hls|m3u8|dash|embed|gateway)\b/i.test(meta) && s?.type !== "embed" && s?.format !== "embed";
    };

    let streamPayload = null;
    try {
      streamPayload = mlbdMode
        ? await getMlbdStream({ path: reqPath, title: reqTitle, se: query.get("se") || 0, ep: query.get("ep") || 1, dubLock })
        : await handleMovieBoxRoute("stream", query);
    } catch {
      streamPayload = null;
    }

    const extractSources = p =>
      (Array.isArray(p?.sources) ? p.sources : Array.isArray(p?.stream?.sources) ? p.stream.sources : []).filter(isDirectMp4Source);

    const collected = [...extractSources(streamPayload)];
    if (!collected.length && env?.CINEPULSE_API_KEY && getCinePulseUpstream(env)) {
      const cpPayload = await tryCinePulseFallback("stream", query, env.CINEPULSE_API_KEY, "application/json", getCinePulseUpstream(env)).catch(() => null);
      if (cpPayload) {
        collected.push(...extractSources(cpPayload));
        if (!streamPayload) streamPayload = cpPayload;
      }
    }

    if (explicitCpToken && /^cp1[A-Za-z0-9._~-]{8,2048}$/.test(explicitCpToken)) {
      collected.unshift({
        url: `/api/cinepulse-media?t=${encodeURIComponent(explicitCpToken)}`,
        proxyUrl: `/api/cinepulse-media?t=${encodeURIComponent(explicitCpToken)}`,
        quality: reqQuality ? `${reqQuality}p` : "HD",
        ...(expectedSize > 0 ? { size: expectedSize } : {}),
        serverOk: true
      });
    }

    const uniqCandidates = [...new Map(collected.map(s => [String(s.proxyUrl || s.url), s])).values()];
    const nonTrailer = uniqCandidates.filter(s => !s?.isTrailer);
    const rankedBase = rankDownloadSources(nonTrailer.length ? nonTrailer : uniqCandidates);
    const orderedCandidates = selectDownloadCandidatesWithResumeLock({
      candidates: rankedBase,
      requestedQuality: reqQuality,
      expectedSize,
      resumeOffset
    });

    if (!orderedCandidates.length) {
      return json(
        { ok: false, error: resumeOffset > 0 ? "Matching file size for resume unavailable" : "No downloadable MP4 source found" },
        resumeOffset > 0 ? 409 : 404
      );
    }

    const derivedTitle = String(streamPayload?.title || streamPayload?.stream?.title || reqTitle || "").trim();
    const customFilename = String(query.get("filename") || derivedTitle || "MovieStreamBD-Video");

    for (const candidate of orderedCandidates) {
      const candSize = Number(candidate.size || 0) || 0;
      const tol = expectedSize > 10 * 1024 * 1024 ? Math.max(4096, Math.round(expectedSize * 0.0005)) : 4096;
      const resumeSizeMatches = !resumeOffset || !expectedSize || !candSize || Math.abs(candSize - expectedSize) <= tol;
      if (!resumeSizeMatches) continue;

      const parsed = new URL(candidate.proxyUrl || candidate.url, incoming.origin);
      const cpToken = parsed.pathname === "/api/cinepulse-media" ? (parsed.searchParams.get("t") || "") : "";
      let targetUrl = null;
      const reqHeaders = new Headers({
        "User-Agent": MOVIEBOX_UA,
        Accept: request.headers.get("accept") || "*/*"
      });
      if (range) reqHeaders.set("range", range);
      const ifRange = "";

      let upstream = null;
      if (cpToken && /^cp1[A-Za-z0-9._~-]{8,2048}$/.test(cpToken)) {
        const cpUpstream = getCinePulseUpstream(env);
        if (!env?.CINEPULSE_API_KEY || !cpUpstream) continue;
        targetUrl = `${cpUpstream}/api/mb-stream.mp4?t=${encodeURIComponent(cpToken)}`;
        reqHeaders.set("x-api-key", env.CINEPULSE_API_KEY);
        upstream = await fetchWithConnectTimeout(targetUrl, request.method, reqHeaders, 30000).catch(() => null);
        if (request.method === "GET" && resumeOffset > 0 && upstream?.status === 200 && ifRange) {
          try { await upstream.body?.cancel(); } catch {}
          const noIfRange = new Headers(reqHeaders);
          noIfRange.delete("if-range");
          upstream = await fetchWithConnectTimeout(targetUrl, "GET", noIfRange, 30000).catch(() => null);
        }
      } else {
        if (parsed.pathname === "/api/mlbd-stream.mp4") {
          targetUrl = resolveSafeMlbdToken(parsed.searchParams.get("t") || "");
        } else if (parsed.pathname === "/api/cinepulse-media") {
          targetUrl = validateExternalHttpUrl(verifyMediaToken(parsed.searchParams.get("mb") || parsed.searchParams.get("t") || ""));
        } else if (/^https?:$/i.test(parsed.protocol) && parsed.origin !== incoming.origin) {
          targetUrl = validateExternalHttpUrl(candidate.directUrl || candidate.url || parsed.href);
        }
        if (!targetUrl) continue;
        reqHeaders.set("Referer", mlbdMode ? getActiveMlbdReferer() : MOVIEBOX_PLAYER_REFERER);
        if (mlbdMode) {
          upstream = await fetchWithConnectTimeout(targetUrl, request.method, reqHeaders, 30000).catch(() => null);
          if (request.method === "GET" && resumeOffset > 0 && upstream?.status === 200 && ifRange) {
            try { await upstream.body?.cancel(); } catch {}
            const noIfRange = new Headers(reqHeaders);
            noIfRange.delete("if-range");
            upstream = await fetchWithConnectTimeout(targetUrl, "GET", noIfRange, 30000).catch(() => null);
          }
        } else {
          upstream = await fetchMediaRange(targetUrl, request.method, request.headers).catch(() => null);
        }
      }

      if (!upstream || (!upstream.ok && upstream.status !== 206)) {
        try { await upstream?.body?.cancel(); } catch {}
        continue;
      }

      const ct = (upstream.headers.get("content-type") || "").toLowerCase();
      const cl = Number(upstream.headers.get("content-length") || 0);
      const crHeader = upstream.headers.get("content-range") || "";
      const crMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(crHeader.trim());
      const crParsed = crMatch
        ? {
            start: Number(crMatch[1]),
            end: Number(crMatch[2]),
            total: crMatch[3] === "*" ? 0 : Number(crMatch[3]),
            length: Number(crMatch[2]) - Number(crMatch[1]) + 1
          }
        : null;
      const plan =
        request.method === "GET"
          ? computeDownloadStreamPlan({
              clientRange: range,
              upstreamStatus: upstream.status,
              upstreamContentRange: crParsed,
              upstreamContentLength: cl,
              expectedSize
            })
          : null;
      if (plan && (!plan.ok || (resumeOffset > 0 && plan.upstreamResetToZero))) {
        try { await upstream.body?.cancel(); } catch {}
        continue;
      }
      if (isNonVideoPayloadHeaders({ contentType: ct, status: upstream.status, contentLength: cl, totalBytes: crParsed?.total || 0 })) {
        try { await upstream.body?.cancel(); } catch {}
        continue;
      }

      let bodyOut = null;
      if (request.method !== "HEAD" && upstream.body) {
        const reader = upstream.body.getReader();
        const first = await reader.read().catch(() => ({ done: true, value: null }));
        if (first?.value && first.value.byteLength > 0 && looksLikeErrorBodyBytes(first.value)) {
          try { await reader.cancel(); } catch {}
          continue;
        }
        bodyOut = new ReadableStream({
          async start(controller) {
            try {
              if (first?.value && first.value.byteLength > 0) {
                controller.enqueue(first.value);
              }
              if (!first?.done) {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (value && value.byteLength > 0) controller.enqueue(value);
                }
              }
              controller.close();
            } catch (err) {
              try { await reader.cancel(); } catch {}
              controller.error(err);
            }
          },
          cancel() {
            return reader.cancel().catch(() => {});
          }
        });
      }

      const responseHeaders = new Headers();
      for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified"]) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders.set(name, value);
      }
      if (!ct || ct.includes("octet-stream")) responseHeaders.set("content-type", "video/mp4");
      if (!upstream.headers.get("accept-ranges")) responseHeaders.set("accept-ranges", "bytes");
      responseHeaders.set("access-control-allow-origin", "*");
      responseHeaders.set("access-control-expose-headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag");
      const stableTotal = plan?.totalSize || crParsed?.total || expectedSize || cl || 0;
      const stableSeed = `${reqPath || customFilename}|${reqQuality}|${stableTotal}`.toLowerCase();
      responseHeaders.set("etag", `"msbd-cf-${stableSeed.length}-${stableTotal}"`);
      responseHeaders.set("content-disposition", buildDownloadDisposition(customFilename));
      responseHeaders.set("cache-control", "private, no-store");
      responseHeaders.set("x-content-type-options", "nosniff");
      return new Response(request.method === "HEAD" ? null : bodyOut, {
        status: upstream.status,
        headers: responseHeaders
      });
    }

    return json({ ok: false, error: "Download upstream returned an invalid response" }, 502);
  } catch (error) {
    return json({ ok: false, error: error?.message || "Download failed" }, 502);
  }
}

let cpCircuitOpenUntil = 0;

async function tryCinePulseFallback(legacy, query, apiKey, acceptHeader, upstreamBase = "") {
  if (!apiKey) return null;
  const base = String(upstreamBase || "").trim();
  if (!base) return null;
  if (Date.now() < cpCircuitOpenUntil) return null;
  let route = CINEPULSE_ROUTES[legacy];
  const cpQuery = new URLSearchParams(query);
  if (legacy === "shorts") {
    route = CINEPULSE_ROUTES.reels;
    if (!cpQuery.has("type")) cpQuery.set("type", "all");
  } else if (legacy === "sports") {
    route = CINEPULSE_ROUTES["sports/matches"];
  }
  if (!route) return null;
  if (legacy === "catalog") {
    const category = cpQuery.get("category") || cpQuery.get("path");
    cpQuery.delete("path");
    if (category && !cpQuery.has("category")) cpQuery.set("category", category);
  }
  if (legacy === "platform" && cpQuery.has("name") && !cpQuery.has("platform")) {
    cpQuery.set("platform", cpQuery.get("name"));
    cpQuery.delete("name");
  }
  if (!cpQuery.has("source") && ["home", "catalog", "search", "ranking", "filter", "platform"].includes(legacy)) {
    cpQuery.set("source", "all");
  }
  if (!cpQuery.has("lang") && legacy === "home") cpQuery.set("lang", "en");

  const target = new URL("/api/v1/" + route, base);
  target.search = cpQuery.toString();
  const timeoutMs = (legacy === "sports" || legacy === "sports/matches" || legacy === "sports-leagues" || legacy === "sports/leagues")
    ? 3200
    : (legacy === "stream" ? 3500 : 2400);
  try {
    const res = await fetch(target.toString(), {
      headers: { accept: acceptHeader || "application/json", "x-api-key": apiKey },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.status >= 500 || res.status === 429) {
      cpCircuitOpenUntil = Date.now() + 600_000;
      return null;
    }
    if (!res.ok) return null;
    cpCircuitOpenUntil = 0;
    const raw = await res.json();
    return normalizeCinePulsePayload(route, raw);
  } catch {
    cpCircuitOpenUntil = Date.now() + 600_000;
    return null;
  }
}

async function withEdgeSwrCache(cacheUrl, { freshMs = 120000, staleMs = 1800000, waitUntil } = {}, buildResponseFn) {
  const edgeCache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
  if (!edgeCache) return await buildResponseFn();
  const cacheReq = new Request(cacheUrl, { method: "GET" });
  let cachedRes = null;
  try {
    cachedRes = await edgeCache.match(cacheReq);
  } catch {}
  const now = Date.now();
  const cachedAt = cachedRes ? Number(cachedRes.headers.get("x-edge-cached-at") || 0) : 0;
  const ageMs = cachedAt > 0 ? Math.max(0, now - cachedAt) : staleMs + 1;

  const makeEdgeStorableResponse = res => {
    const storeTtlSec = Math.max(60, Math.ceil(staleMs / 1000));
    const cloned = res.clone();
    const storeHdrs = new Headers(cloned.headers);
    storeHdrs.set("x-edge-cached-at", String(Date.now()));
    storeHdrs.set("cache-control", `public, max-age=${storeTtlSec}`);
    storeHdrs.delete("cdn-cache-control");
    storeHdrs.delete("cloudflare-cdn-cache-control");
    storeHdrs.delete("set-cookie");
    storeHdrs.delete("vary");
    storeHdrs.delete("x-edge-skip");
    return new Response(cloned.body, {
      status: cloned.status,
      statusText: cloned.statusText,
      headers: storeHdrs
    });
  };

  const refreshAndStore = async () => {
    const res = await buildResponseFn();
    if (res && res.status === 200 && res.headers.get("x-edge-skip") !== "1") {
      try {
        await edgeCache.put(cacheReq, makeEdgeStorableResponse(res));
      } catch {}
    }
    return res;
  };

  if (cachedRes && ageMs < freshMs) {
    const hdrs = new Headers(cachedRes.headers);
    hdrs.set("cache-control", `public, max-age=60, s-maxage=${Math.max(60, Math.ceil(freshMs / 1000))}, stale-while-revalidate=${Math.max(300, Math.ceil(staleMs / 1000))}`);
    hdrs.set("x-edge-cache", "HIT");
    return new Response(cachedRes.body, { status: cachedRes.status, headers: hdrs });
  }
  if (cachedRes && ageMs < staleMs) {
    if (typeof waitUntil === "function") {
      waitUntil(refreshAndStore().catch(() => {}));
    }
    const hdrs = new Headers(cachedRes.headers);
    hdrs.set("cache-control", `public, max-age=30, s-maxage=60, stale-while-revalidate=${Math.max(300, Math.ceil(staleMs / 1000))}`);
    hdrs.set("x-edge-cache", "STALE");
    return new Response(cachedRes.body, { status: cachedRes.status, headers: hdrs });
  }

  const freshRes = await buildResponseFn();
  if (freshRes && freshRes.status === 200 && freshRes.headers.get("x-edge-skip") !== "1") {
    try {
      const putPromise = edgeCache.put(cacheReq, makeEdgeStorableResponse(freshRes));
      if (typeof waitUntil === "function") waitUntil(putPromise.catch(() => {}));
      else await putPromise.catch(() => {});
    } catch {}
  }
  if (freshRes) {
    const missHdrs = new Headers(freshRes.headers);
    if (!missHdrs.has("x-edge-cache")) missHdrs.set("x-edge-cache", "MISS");
    return new Response(freshRes.body, { status: freshRes.status, statusText: freshRes.statusText, headers: missHdrs });
  }
  return freshRes;
}

function withCap(promise, ms, fallback = null) {
  return Promise.race([Promise.resolve(promise).catch(() => fallback), new Promise(r => setTimeout(() => r(fallback), ms))]);
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const waitUntil = typeof context?.waitUntil === "function" ? context.waitUntil.bind(context) : null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  configureMediaSecret(env?.MEDIA_PROXY_SECRET);

  const parts = Array.isArray(params.path) ? params.path : String(params.path || "").split("/");
  const legacy = parts.filter(Boolean).join("/");
  const incoming = new URL(request.url);
  const query = new URLSearchParams(incoming.search);

  if (legacy === "download-file") {
    return await handleDownloadFile(request, incoming, env);
  }

  const reqPath = String(query.get("path") || "");

  try {
    if (legacy === "details" && isMlbdPath(reqPath)) {
      const detKey = `${incoming.origin}/_edge-cache/mlbd-details?path=${encodeURIComponent(reqPath)}&dubLock=${query.get("dubLock") === "1" ? "1" : "0"}`;
      return await withEdgeSwrCache(detKey, { freshMs: 180000, staleMs: 1200000, waitUntil }, async () => {
        const payload = await withCap(
          getMlbdDetails(reqPath, String(query.get("title") || ""), {
            dubLock: query.get("dubLock") === "1"
          }),
          11000,
          { ok: false, error: "Title details timed out" }
        );
        const okRes = Boolean(payload?.detail?.hasResource);
        const res = json(payload, payload?.ok === false && !payload?.detail ? 504 : 200, okRes ? "public, max-age=180, s-maxage=600, stale-while-revalidate=1200" : "no-store");
        if (!okRes) res.headers.set("x-edge-skip", "1");
        return res;
      });
    }

    if (legacy === "stream" && isMlbdPath(reqPath)) {
      const payload = await withCap(
        getMlbdStream({
          path: reqPath,
          se: query.get("se") || 0,
          ep: query.get("ep") || 1,
          title: String(query.get("title") || ""),
          dubLock: query.get("dubLock") === "1"
        }),
        12000,
        { ok: false, sources: [], error: "Stream lookup timed out" }
      );
      return json(payload, 200, "no-store");
    }

    if (legacy === "details" && reqPath && query.get("fresh") !== "1") {
      const mbDetKey = `${incoming.origin}/_edge-cache/mb-details?path=${encodeURIComponent(reqPath)}&lang=${encodeURIComponent(query.get("lang") || "en")}`;
      return await withEdgeSwrCache(mbDetKey, { freshMs: 300000, staleMs: 1800000, waitUntil }, async () => {
        let payload = await withCap(handleMovieBoxRoute("details", query), 10000, null);
        if ((!payload || payload.ok === false || !payload.detail || payload.detail?.hasResource === false) && env?.CINEPULSE_API_KEY && getCinePulseUpstream(env)) {
          const cpDet = await tryCinePulseFallback("details", query, env.CINEPULSE_API_KEY, request.headers.get("accept"), getCinePulseUpstream(env)).catch(() => null);
          if (cpDet?.detail) payload = cpDet;
        }
        if (!payload) return json({ ok: false, error: "Details timed out" }, 504, "no-store");
        const okRes = Boolean(payload?.detail && payload.detail?.hasResource !== false);
        const res = json(payload, payload?.ok === false && !payload?.detail ? 502 : 200, okRes ? "public, max-age=180, s-maxage=600, stale-while-revalidate=1800" : "no-store");
        if (!okRes) res.headers.set("x-edge-skip", "1");
        return res;
      });
    }

    if (legacy === "home") {
      const reqSource = String(query.get("source") || "all").trim().toLowerCase();
      const reqLang = String(query.get("lang") || "en").trim().toLowerCase() || "en";
      const bypassEdge = query.get("fresh") === "1" || query.get("bypassCache") === "1";
      const DEFAULT_PLATFORMS = [
        { name: "Netflix" },
        { name: "Hoichoi" },
        { name: "Zee5" },
        { name: "Chorki" },
        { name: "Prime Video" },
        { name: "Disney+" },
        { name: "Apple TV+" },
        { name: "SonyLIV" }
      ];
      const buildHomeResponse = async () => {
        const [mlbdRes, mlbdBanglaRes, mbRes] = await Promise.allSettled([
          reqSource === "moviebox" ? Promise.resolve(null) : withCap(getMlbdHomeFeed(), 7500, null),
          reqSource === "moviebox" ? Promise.resolve(null) : withCap(getMlbdCatalog({ path: "/language/bangla", page: 1 }), 5000, null),
          reqSource === "movielinkbd" ? Promise.resolve(null) : withCap(handleMovieBoxRoute("home", query), 3200, null)
        ]);
        const payload = mbRes.status === "fulfilled" && mbRes.value
          ? mbRes.value
          : { ok: true, sections: [], trending: [], banners: [], categories: [], platforms: DEFAULT_PLATFORMS, curated: {} };
        if (!Array.isArray(payload.platforms) || !payload.platforms.length) {
          payload.platforms = DEFAULT_PLATFORMS;
        }
        if (!payload.curated || typeof payload.curated !== "object") {
          payload.curated = {};
        }
        let mlbdFreshItems = [];
        let mlbdBanners = [];
        if (mlbdRes.status === "fulfilled" && mlbdRes.value?.ok) {
          const mlbd = mlbdRes.value;
          payload.mlbdSections = mlbd.sections || [];
          payload.mlbdLatest = mlbd.latest || [];
          payload.mlbdTrending = mlbd.trending || [];
          payload.mlbdCategories = mlbd.categories || [];
          const existingCats = new Set((payload.categories || []).map(c => c?.path));
          payload.categories = [
            ...(payload.categories || []),
            ...(mlbd.categories || []).filter(c => c?.path && !existingCats.has(c.path))
          ];
          payload.sections = Array.isArray(payload.sections) ? payload.sections : [];
          payload.activeMlbdMirror = mlbd.activeMirror;
          payload.mlbdContentSource = mlbd.isArchiveFallback ? "archive" : (mlbd.contentSource || "live");
          const freshSec = (mlbd.sections || []).find(s => /latest\s*release|new|\b\/new\b/i.test(`${s?.title || ""} ${s?.categoryPath || ""}`));
          mlbdFreshItems = (Array.isArray(mlbd.latest) && mlbd.latest.length) ? mlbd.latest : (Array.isArray(freshSec?.items) ? freshSec.items : (mlbd.sections?.[0]?.items || []));
          mlbdBanners = Array.isArray(mlbd.banners) ? mlbd.banners : [];
        }
        if (mlbdBanglaRes.status === "fulfilled" && Array.isArray(mlbdBanglaRes.value?.items)) {
          payload.mlbdBangla = mlbdBanglaRes.value.items;
        }
        const mlbdDirectOk = isMlbdDirectPlaybackAvailable();
        payload.mlbdDirectAvailable = mlbdDirectOk;
        const isDirectPlayable = x => Boolean(x && x.hasResource !== false && (mlbdDirectOk || x.source !== "movielinkbd" || x.mbSubjectId));
        const isCleanFeatured = x => Boolean(
          x &&
          x.hasResource !== false &&
          !isNigerianContent(x) &&
          !isFilipinoOrPinoyContent(x) &&
          !isMusicOrClipSubject(x) &&
          !isUpcomingUnreleased(x)
        );
        if (!Array.isArray(payload.trending) || !payload.trending.length) {
          const fallbackTrend = [
            ...(payload.mlbdTrending || []),
            ...(mlbdFreshItems || []),
            ...((payload.mlbdSections || []).flatMap(s => s?.items || []))
          ].filter(isCleanFeatured);
          const tSeen = new Set();
          payload.trending = fallbackTrend.filter(x => {
            const k = x?.path || x?.subjectId || x?.title;
            if (!k || tSeen.has(k)) return false;
            tSeen.add(k);
            return true;
          }).slice(0, 24);
        }
        const findSecItems = re => {
          const allSecs = [...(payload.mlbdSections || []), ...(payload.sections || [])];
          const matched = allSecs.filter(s => re.test(`${s?.title || ""} ${s?.categoryPath || ""}`));
          return matched.flatMap(s => Array.isArray(s?.items) ? s.items : []).filter(isCleanFeatured);
        };
        const allItemsPool = [...(payload.sections || []), ...(payload.mlbdSections || [])].flatMap(s => s?.items || []).filter(isCleanFeatured);
        if (!Array.isArray(payload.curated.trending) || !payload.curated.trending.length) {
          payload.curated.trending = payload.trending.slice(0, 24);
        }
        if (!Array.isArray(payload.curated.top10) || !payload.curated.top10.length) {
          payload.curated.top10 = findSecItems(/top\s*10|\/top10/i).slice(0, 10);
          if (!payload.curated.top10.length) payload.curated.top10 = payload.trending.slice(0, 10);
        }
        if (!Array.isArray(payload.curated.bengali) || !payload.curated.bengali.length) {
          payload.curated.bengali = [...(payload.mlbdBangla || []), ...findSecItems(/bangla|bengali/i)].slice(0, 24);
        }
        if (!Array.isArray(payload.curated.hindiMovies) || !payload.curated.hindiMovies.length) {
          payload.curated.hindiMovies = findSecItems(/hindi|bollywood/i).filter(x => !x?.isSeries).slice(0, 24);
        }
        if (!Array.isArray(payload.curated.hindiSeries) || !payload.curated.hindiSeries.length) {
          payload.curated.hindiSeries = findSecItems(/web\s*series|hindi|\/type\/series/i).filter(x => x?.isSeries).slice(0, 24);
        }
        if (!Array.isArray(payload.curated.kDramas) || !payload.curated.kDramas.length) {
          payload.curated.kDramas = findSecItems(/k-?drama|korean|drama/i).slice(0, 24);
        }
        if (!Array.isArray(payload.curated.southIndian) || !payload.curated.southIndian.length) {
          payload.curated.southIndian = findSecItems(/south\s*indian|tamil|telugu|malayalam/i).slice(0, 24);
        }
        if (!Array.isArray(payload.curated.anime) || !payload.curated.anime.length) {
          payload.curated.anime = findSecItems(/anime|animation/i).slice(0, 24);
        }
        if (!Array.isArray(payload.curated.latestMovies) || !payload.curated.latestMovies.length) {
          const lm = mlbdFreshItems.filter(x => isCleanFeatured(x) && !x?.isSeries);
          payload.curated.latestMovies = (lm.length ? lm : allItemsPool.filter(x => !x?.isSeries)).slice(0, 24);
        }
        if (!Array.isArray(payload.curated.recentlyUpdated) || !payload.curated.recentlyUpdated.length) {
          const rs = allItemsPool.filter(x => x?.isSeries);
          payload.curated.recentlyUpdated = rs.slice(0, 24);
        }
        if (!Array.isArray(payload.curated.imdbTopRated) || !payload.curated.imdbTopRated.length) {
          payload.curated.imdbTopRated = findSecItems(/top\s*rated|imdb/i).slice(0, 24);
          if (!payload.curated.imdbTopRated.length) {
            payload.curated.imdbTopRated = [...allItemsPool].sort((a, b) => Number(b?.rating || 0) - Number(a?.rating || 0)).slice(0, 24);
          }
        }
        if (!Array.isArray(payload.curated.indiaBangladeshTrending) || !payload.curated.indiaBangladeshTrending.length) {
          payload.curated.indiaBangladeshTrending = [...(payload.mlbdBangla || []), ...allItemsPool.filter(isBdOrIndiaContent)].slice(0, 24);
        }
        const trendingIds = new Set(
          [...(payload.mlbdTrending || []), ...(payload.trending || []), ...(payload.curated?.trending || []), ...(payload.curated?.top10 || [])]
            .map(x => x?.path || x?.subjectId || x?.title)
            .filter(Boolean)
        );
        const sortFeatured = (a, b) => {
          const score = x =>
            (isDirectPlayable(x) ? 8 : 0) +
            (isBdOrIndiaContent(x) ? 4 : 0) +
            (trendingIds.has(x?.path || x?.subjectId || x?.title) ? 2 : 0);
          return score(b) - score(a);
        };
        const recentSeen = new Set();
        const recentPoolRaw = [
          ...mlbdFreshItems.filter(isBdOrIndiaContent),
          ...(payload.mlbdBangla || []),
          ...(payload.curated?.indiaBangladeshTrending || []),
          ...(payload.curated?.bengali || []),
          ...(payload.mlbdTrending || []),
          ...(payload.curated?.hindiMovies || []),
          ...(payload.curated?.hindiSeries || []),
          ...(payload.curated?.southIndian || []),
          ...(payload.trending || []),
          ...(payload.curated?.trending || []),
          ...(payload.curated?.top10 || []),
          ...mlbdFreshItems,
          ...allItemsPool
        ].filter(x => {
          if (!isCleanFeatured(x)) return false;
          const k = x.path || x.subjectId || x.title;
          if (!k || recentSeen.has(k)) return false;
          recentSeen.add(k);
          return true;
        });
        payload.recentlyUploaded = [...recentPoolRaw].sort(sortFeatured).slice(0, 30);
        if (!Array.isArray(payload.curated.recentlyAdded) || !payload.curated.recentlyAdded.length) {
          payload.curated.recentlyAdded = payload.recentlyUploaded.slice(0, 24);
        }
        const bannerSeen = new Set();
        const bannerPoolRaw = [
          ...(payload.curated?.indiaBangladeshTrending || []).slice(0, 6),
          ...(payload.mlbdBangla || []).slice(0, 6),
          ...(payload.mlbdTrending || []).slice(0, 6),
          ...(payload.trending || []).slice(0, 6),
          ...payload.recentlyUploaded.slice(0, 8),
          ...(payload.banners || []).filter(x => isBdOrIndiaContent(x) || trendingIds.has(x?.path || x?.subjectId || x?.title)),
          ...mlbdBanners.filter(isBdOrIndiaContent),
          ...mlbdBanners,
          ...allItemsPool.slice(0, 10)
        ]
          .filter(x => {
            if (!isCleanFeatured(x)) return false;
            const k = x.path || x.subjectId || x.title;
            if (!k || bannerSeen.has(k)) return false;
            bannerSeen.add(k);
            return true;
          });
        payload.banners = [...bannerPoolRaw].sort(sortFeatured).slice(0, 10);
        if (payload.curated && Array.isArray(payload.mlbdBangla) && payload.mlbdBangla.length) {
          const existingIb = Array.isArray(payload.curated.indiaBangladeshTrending) ? payload.curated.indiaBangladeshTrending : [];
          const ibSeen = new Set();
          payload.curated.indiaBangladeshTrending = [...payload.mlbdBangla.slice(0, 10), ...existingIb]
            .filter(x => {
              if (!isCleanFeatured(x)) return false;
              const k = x?.path || x?.subjectId || x?.title;
              if (!k || ibSeen.has(k)) return false;
              ibSeen.add(k);
              return true;
            })
            .slice(0, 28);
        }
        const trimList = (arr, limit) => (Array.isArray(arr) ? arr.slice(0, limit) : []);
        payload.banners = trimList(payload.banners, 10);
        payload.trending = trimList(payload.trending, 18);
        payload.mlbdTrending = trimList(payload.mlbdTrending, 14);
        payload.mlbdLatest = trimList(payload.mlbdLatest, 18);
        payload.mlbdBangla = trimList(payload.mlbdBangla, 18);
        payload.recentlyUploaded = trimList(payload.recentlyUploaded, 18);
        if (payload.curated && typeof payload.curated === "object") {
          for (const [k, v] of Object.entries(payload.curated)) {
            if (Array.isArray(v)) {
              payload.curated[k] = v.slice(0, k === "top10" ? 10 : 14);
            }
          }
        }
        const hasMb = Boolean((payload.sections?.length || 0) >= 2 && (payload.trending?.length || 0) >= 4);
        const hasLiveMlbd = Boolean(mlbdRes.status === "fulfilled" && mlbdRes.value?.ok && !mlbdRes.value?.isArchiveFallback && (mlbdRes.value?.sections?.length || 0) >= 1);
        const hasAnyMlbd = Boolean(mlbdRes.status === "fulfilled" && mlbdRes.value?.ok && ((mlbdRes.value?.sections?.length || 0) >= 1 || (mlbdRes.value?.latest?.length || 0) >= 4));
        if (!hasMb && !hasAnyMlbd && env?.CINEPULSE_API_KEY) {
          const cpHome = await tryCinePulseFallback("home", query, env.CINEPULSE_API_KEY, request.headers.get("accept"), env?.CINEPULSE_API_URL).catch(() => null);
          if (cpHome && ((cpHome.sections?.length || 0) > 0 || (cpHome.mlbdSections?.length || 0) > 0 || (cpHome.trending?.length || 0) > 0)) {
            return json(cpHome, 200, "public, max-age=60, s-maxage=180, stale-while-revalidate=900");
          }
        }
        const hasUsableContent = Boolean(
          (payload.sections?.length || 0) > 0 ||
          (payload.mlbdSections?.length || 0) > 0 ||
          (payload.trending?.length || 0) > 0 ||
          (payload.recentlyUploaded?.length || 0) > 0
        );
        if (!hasUsableContent) {
          const errRes = json({ ok: false, error: "Home catalog temporarily unavailable" }, 503, "no-store");
          errRes.headers.set("x-edge-skip", "1");
          return errRes;
        }
        const isComplete = hasMb && hasLiveMlbd;
        const isUsable = hasMb || hasLiveMlbd || hasAnyMlbd;
        const cc = isComplete
          ? "public, max-age=60, s-maxage=180, stale-while-revalidate=1800"
          : (hasLiveMlbd ? "public, max-age=45, s-maxage=120, stale-while-revalidate=900" : (isUsable ? "public, max-age=15, s-maxage=30, stale-while-revalidate=120" : "no-store"));
        const res = json(payload, 200, cc);
        if (!isUsable) res.headers.set("x-edge-skip", "1");
        return res;
      };
      if (bypassEdge) return await buildHomeResponse();
      const cacheKeyUrl = `${incoming.origin}/_edge-cache/home?lang=${encodeURIComponent(reqLang)}&source=${encodeURIComponent(reqSource)}`;
      return await withEdgeSwrCache(cacheKeyUrl, { freshMs: 120000, staleMs: 1800000, waitUntil }, buildHomeResponse);
    }

    if (legacy === "categories") {
      const catCacheUrl = `${incoming.origin}/_edge-cache/categories`;
      return await withEdgeSwrCache(catCacheUrl, { freshMs: 300000, staleMs: 3600000, waitUntil }, async () => {
        const [mbRes, mlbdRes] = await Promise.allSettled([
          withCap(handleMovieBoxRoute("categories", query), 4500, null),
          withCap(getMlbdCategories(), 4500, null)
        ]);
        const mbCats = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.categories) ? mbRes.value.categories : [];
        const mlbdCats = mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.categories) ? mlbdRes.value.categories : [];
        const seen = new Set(mbCats.map(c => c.path));
        const mergedCats = [...mbCats, ...mlbdCats.filter(c => c?.path && !seen.has(c.path))];
        return json({
          ok: true,
          categories: mergedCats,
          servers: mlbdRes.status === "fulfilled" ? mlbdRes.value?.servers || [] : []
        }, 200, "public, max-age=300, s-maxage=900, stale-while-revalidate=1800");
      });
    }

    if (legacy === "search") {
      const q = String(query.get("q") || "").trim();
      const page = Math.max(1, Number(query.get("page")) || 1);
      const [mbRes, mlbdRes] = await Promise.allSettled([
        handleMovieBoxRoute("search", query),
        q ? getMlbdCatalog({ path: "/search", q, page }) : Promise.resolve({ items: [] })
      ]);
      const mbItems = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.items) ? mbRes.value.items : [];
      const mlbdItems = mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.items) ? mlbdRes.value.items : [];
      const merged = [];
      const seen = new Set();
      const maxLen = Math.max(mlbdItems.length, mbItems.length);
      for (let i = 0; i < maxLen; i++) {
        for (const candidate of [mlbdItems[i], mbItems[i]]) {
          if (!candidate) continue;
          const kind = candidate.isSeries ? "s" : "m";
          const titleKey = normalizeCatalogTitleKey(candidate.title || "", { preserveSeason: true });
          const key = (titleKey.length >= 3 ? `${kind}:${titleKey}` : "") || candidate.path || candidate.title;
          if (!key || seen.has(key)) continue;
          seen.add(key);
          merged.push(candidate);
        }
      }
      return json({
        ok: true,
        items: merged.slice(0, CATALOG_PAGE_SIZE),
        page,
        perPage: CATALOG_PAGE_SIZE,
        totalCount: merged.length,
        totalPages: Boolean(mbRes.value?.hasMore || mlbdRes.value?.hasMore) ? page + 1 : page,
        maxPage: Boolean(mbRes.value?.hasMore || mlbdRes.value?.hasMore) ? page + 1 : page,
        hasMore: Boolean(mbRes.value?.hasMore || mlbdRes.value?.hasMore)
      }, 200, "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
    }

    if (legacy === "platform") {
      const pName = String(query.get("name") || query.get("platform") || "Netflix").trim();
      const pPage = Math.max(1, Math.min(200, Math.floor(Number(query.get("page")) || 1)));
      const reqSource = String(query.get("source") || "all").trim().toLowerCase() || "all";
      const spec = resolvePlatformSpec(pName);
      const slugs = Array.isArray(spec.mlbdSlugs) ? spec.mlbdSlugs.filter(Boolean) : [];

      const fetchMlbdPlatform = async () => {
        if (reqSource === "moviebox" || !slugs.length) return null;
        for (const slug of slugs) {
          try {
            const res = await withCap(getMlbdCatalog({ path: slug, page: pPage }), 8000, null);
            if (Array.isArray(res?.items) && res.items.length > 0) return res;
          } catch {}
        }
        return null;
      };

      const [mlRes, mbRes] = await Promise.allSettled([
        fetchMlbdPlatform(),
        reqSource !== "movielinkbd" && spec.mbName
          ? withCap(
              handleMovieBoxRoute("platform", new URLSearchParams({ platform: spec.mbName, page: String(pPage) })),
              8000,
              null
            )
          : Promise.resolve(null)
      ]);

      const mlVal = mlRes.status === "fulfilled" ? mlRes.value : null;
      const mbVal = mbRes.status === "fulfilled" ? mbRes.value : null;
      const mlItems = Array.isArray(mlVal?.items) ? mlVal.items : [];
      const mbItems = Array.isArray(mbVal?.items) ? mbVal.items : [];

      let cpItems = [];
      if (!mlItems.length && !mbItems.length && env?.CINEPULSE_API_KEY && getCinePulseUpstream(env)) {
        const cpPlat = await tryCinePulseFallback("platform", query, env.CINEPULSE_API_KEY, request.headers.get("accept"), getCinePulseUpstream(env)).catch(() => null);
        if (Array.isArray(cpPlat?.items)) cpItems = cpPlat.items;
      }

      const rawCombined = [...mlItems, ...mbItems, ...cpItems];
      const seen = new Set();
      const deduped = [];
      for (const item of rawCombined) {
        if (!item) continue;
        const kind = item?.isSeries ? "s" : "m";
        const titleKey = normalizeCatalogTitleKey(item?.title || "", { preserveSeason: true });
        const key = (titleKey.length >= 3 ? `${kind}:${titleKey}` : "") || item?.path || String(item?.id || item?.title || "").trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        deduped.push(item);
      }
      const filtered = deduped.filter(x => passesPlatformContentRules(x, spec.key));
      const finalItems = sortByReleaseNewest(filtered.length ? filtered : mlItems.filter(x => x && !isNigerianContent(x))).map(item => ({
        ...item,
        platform: spec.label
      }));

      const rawMbTotal = Number(mbVal?.totalPages || mbVal?.maxPage || 1);
      const mbTotal = isPlaceholderTotalCount(rawMbTotal * 30) ? (mbVal?.hasMore ? pPage + 1 : pPage) : rawMbTotal;
      const mlTotal = Number(mlVal?.maxPage || mlVal?.totalPages || 1);
      const totalPages = finalItems.length > 0 ? Math.max(mbTotal, mlTotal, finalItems.length >= 16 ? pPage + 1 : pPage) : pPage;

      return json(
        {
          ok: true,
          platform: spec.label,
          key: spec.key,
          page: pPage,
          totalPages,
          maxPage: totalPages,
          hasMore: finalItems.length > 0 && pPage < totalPages,
          items: finalItems
        },
        200,
        finalItems.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store"
      );
    }

    if (legacy === "ranking") {
      const rList = String(query.get("list") || "top").trim().toLowerCase();
      const rSource = String(query.get("source") || "all").trim().toLowerCase() || "all";
      const rPage = Math.max(1, Math.min(400, Math.floor(Number(query.get("page")) || 1)));
      const catPath = resolveRankingCategoryPath(rList);
      const mbQuery = new URLSearchParams(query);
      mbQuery.set("page", String(rPage));
      mbQuery.set("list", rList);
      if (!isGlobalChartRankingList(rList)) {
        mbQuery.set("category", catPath);
        if (!mbQuery.get("sort")) mbQuery.set("sort", "Hottest");
      }
      const [mbRank, mlRank] = await Promise.allSettled([
        rSource === "movielinkbd"
          ? Promise.resolve(null)
          : handleMovieBoxRoute(isGlobalChartRankingList(rList) ? "ranking" : "catalog", mbQuery),
        rSource === "moviebox"
          ? Promise.resolve(null)
          : getMlbdCatalog({ path: catPath, page: rPage })
      ]);
      const mbPayload = mbRank.status === "fulfilled" ? mbRank.value : null;
      const mlPayload = mlRank.status === "fulfilled" ? mlRank.value : null;
      const mbItems = Array.isArray(mbPayload?.items) ? mbPayload.items : [];
      const mlItems = Array.isArray(mlPayload?.items) ? mlPayload.items : [];
      const interleaved = [];
      const maxLen = Math.max(mlItems.length, mbItems.length);
      for (let i = 0; i < maxLen; i++) {
        if (mlItems[i]) interleaved.push(mlItems[i]);
        if (mbItems[i]) interleaved.push(mbItems[i]);
      }
      const seen = new Set();
      const merged = [];
      for (const item of interleaved) {
        if (!item || isNigerianContent(item) || isMusicOrClipSubject(item)) continue;
        const kind = item?.isSeries ? "s" : "m";
        const titleKey = normalizeCatalogTitleKey(item?.title || "", { preserveSeason: true });
        const key = (titleKey.length >= 3 ? `${kind}:${titleKey}` : "") || item?.path || String(item?.title || "").trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
      const slice = merged.slice(0, CATALOG_PAGE_SIZE);
      const mbPages = Math.max(1, Number(mbPayload?.totalPages || mbPayload?.maxPage || 1));
      const mlPages = Math.max(1, Number(mlPayload?.maxPage || mlPayload?.totalPages || 1));
      const upstreamHasMore = slice.length > 0 && Boolean(mbPayload?.hasMore || mlPayload?.hasMore || rPage < Math.max(mbPages, mlPages));
      const totalPages = slice.length > 0 ? Math.max(rPage, mbPages, mlPages, upstreamHasMore ? rPage + 1 : rPage) : rPage;
      return json({
        ok: true,
        list: rList,
        source: rSource,
        page: rPage,
        perPage: CATALOG_PAGE_SIZE,
        total: slice.length,
        totalCount: slice.length + (upstreamHasMore ? CATALOG_PAGE_SIZE : 0),
        totalPages,
        maxPage: totalPages,
        hasMore: upstreamHasMore,
        items: slice
      }, 200, slice.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
    }

    if (legacy === "filter") {
      const fSource = String(query.get("source") || "all").trim().toLowerCase() || "all";
      const fCat = String(query.get("cat") || "").trim();
      const fGenre = String(query.get("genre") || "").trim();
      const fCountry = String(query.get("country") || "").trim();
      const fYear = String(query.get("year") || "").trim();
      const fSort = String(query.get("sort") || "").trim();
      const fPage = Math.max(1, Math.min(400, Math.floor(Number(query.get("page")) || 1)));
      if (fSource === "movielinkbd") {
        const mlFiltered = await getMlbdFilteredCatalog({ cat: fCat, genre: fGenre, country: fCountry, year: fYear, sort: fSort, page: fPage });
        return json(mlFiltered, 200, mlFiltered?.items?.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
      }
      const [mbRes, mlRes] = await Promise.allSettled([
        handleMovieBoxRoute("filter", query),
        fSource === "moviebox"
          ? Promise.resolve({ ok: true, items: [], hasMore: false })
          : getMlbdFilteredCatalog({ cat: fCat, genre: fGenre, country: fCountry, year: fYear, sort: fSort, page: fPage })
      ]);
      const mbVal = mbRes.status === "fulfilled" && mbRes.value?.ok ? mbRes.value : { items: [], hasMore: false };
      const mlVal = mlRes.status === "fulfilled" && mlRes.value?.ok ? mlRes.value : { items: [], hasMore: false };
      const mbItems = Array.isArray(mbVal.items) ? mbVal.items : [];
      const mlItems = Array.isArray(mlVal.items) ? mlVal.items : [];
      const seen = new Set();
      const merged = [];
      const maxLen = Math.max(mlItems.length, mbItems.length);
      for (let i = 0; i < maxLen; i++) {
        for (const item of [mlItems[i], mbItems[i]]) {
          if (!item || isNigerianContent(item) || isMusicOrClipSubject(item)) continue;
          const kind = item?.isSeries ? "s" : "m";
          const titleKey = normalizeCatalogTitleKey(item?.title || "", { preserveSeason: true });
          const key = (titleKey.length >= 3 ? `${kind}:${titleKey}` : "") || item?.path || String(item?.title || "").trim().toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
      }
      const slice = merged.slice(0, CATALOG_PAGE_SIZE);
      const mbMax = Math.max(1, Number(mbVal.totalPages || mbVal.maxPage || 1));
      const mlMax = Math.max(1, Number(mlVal.totalPages || mlVal.maxPage || 1));
      const hasMore = slice.length > 0 && Boolean(mbVal.hasMore || mlVal.hasMore || fPage < Math.max(mbMax, mlMax));
      const totalPages = slice.length > 0 ? Math.max(fPage, isPlaceholderTotalCount(mbMax * 30) ? mlMax : mbMax, mlMax, hasMore ? fPage + 1 : fPage) : fPage;
      return json({
        ok: true,
        source: fSource,
        page: fPage,
        perPage: CATALOG_PAGE_SIZE,
        totalCount: slice.length,
        totalPages,
        maxPage: totalPages,
        hasMore,
        items: slice
      }, 200, slice.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
    }

    if (legacy === "catalog") {
      const catPath = String(query.get("category") || query.get("path") || "/");
      const page = Math.max(1, Number(query.get("page")) || 1);
      const reqSource = String(query.get("source") || "all").trim().toLowerCase();
      const normCatPath = catPath.toLowerCase().replace(/\/page\/\d+\/?$/i, "").replace(/\/+$/, "") || "/";
      const isTrendingCat = normCatPath === "/mostwatch/7d" || normCatPath === "/mostwatch" || normCatPath === "/popular";
      const isLatestCat = normCatPath === "/new" || normCatPath === "/latest";
      if (isTrendingCat || isLatestCat) {
        const mlbdRouteRes = await getMlbdCatalog({ path: catPath, page });
        return json({ ...mlbdRouteRes, ok: true }, 200, mlbdRouteRes?.items?.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
      }
      const isMlbdOnlyCategory = reqSource !== "moviebox" && (reqSource === "movielinkbd" || /^\/(?:language\/(?:dual-audio|gujrati|kannada|marathi|malaysian|vietnamese|german|italian|portuguese|others)|genre\/(?:biographical|historical|musical|sports|superhero|survival|suspense)|category\/|collection\/|collections|adult18plus)/i.test(catPath));
      if (isMlbdOnlyCategory) {
        try {
          const mlbdCat = await getMlbdCatalog({ path: catPath, page });
          if (Array.isArray(mlbdCat?.items) && mlbdCat.items.length > 0) {
            return json({ ...mlbdCat, items: sortByReleaseNewest(mlbdCat.items) }, 200, "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
          }
        } catch {}
        if (reqSource !== "movielinkbd") {
          try {
            const mbFallback = await handleMovieBoxRoute("catalog", query);
            if (mbFallback?.ok && Array.isArray(mbFallback.items)) {
              return json({ ...mbFallback, items: sortByReleaseNewest(mbFallback.items) }, 200, mbFallback.items.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
            }
          } catch {}
        }
        if (env?.CINEPULSE_API_KEY && getCinePulseUpstream(env)) {
          const cpCat = await tryCinePulseFallback("catalog", query, env.CINEPULSE_API_KEY, request.headers.get("accept"), getCinePulseUpstream(env)).catch(() => null);
          if (cpCat?.items?.length) {
            return json(cpCat, 200, "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
          }
        }
        return json({ ok: true, items: [], maxPage: 1, page, hasMore: false }, 200, "no-store");
      }
      const [mbRes, mlbdRes] = await Promise.allSettled([
        reqSource === "movielinkbd" ? Promise.resolve({ ok: true, items: [] }) : handleMovieBoxRoute("catalog", query),
        reqSource === "moviebox" ? Promise.resolve({ ok: true, items: [] }) : getMlbdCatalog({ path: catPath, page })
      ]);
      const mbPayload = mbRes.status === "fulfilled" && mbRes.value?.ok ? mbRes.value : { ok: true, items: [] };
      const mbItems = Array.isArray(mbPayload?.items) ? mbPayload.items : [];
      const mlbdItems = mlbdRes.status === "fulfilled" && Array.isArray(mlbdRes.value?.items) ? mlbdRes.value.items : [];
      const ordered = [...mlbdItems, ...mbItems];
      const merged = [];
      const seen = new Set();
      for (const item of ordered) {
        const kind = item?.isSeries ? "s" : "m";
        const titleKey = normalizeCatalogTitleKey(item?.title || "", { preserveSeason: true });
        const key = (titleKey.length >= 3 ? `${kind}:${titleKey}` : "") || item?.path || String(item?.title || "").trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
      const normCat = catPath.toLowerCase().replace(/\/+$/, "") || "/";
      const preserveOrder = normCat === "/mostwatch/7d" || normCat === "/mostwatch" || normCat === "/popular" || normCat === "/top10" || normCat === "/top-rated";
      const paged = paginateCatalogItems(preserveOrder ? merged : sortByReleaseNewest(merged), 1, CATALOG_PAGE_SIZE, {
        upstreamHasMore: merged.length > 0 && Boolean(mbPayload?.hasMore || (mlbdRes.status === "fulfilled" && mlbdRes.value?.hasMore)),
        estimatedTotalCount: Math.max(
          merged.length,
          (Math.max(Number(mbPayload?.maxPage || 1), Number(mlbdRes.status === "fulfilled" ? mlbdRes.value?.maxPage || 1 : 1))) * CATALOG_PAGE_SIZE
        )
      });
      if (!paged.items.length && env?.CINEPULSE_API_KEY && getCinePulseUpstream(env)) {
        const cpCat = await tryCinePulseFallback("catalog", query, env.CINEPULSE_API_KEY, request.headers.get("accept"), getCinePulseUpstream(env)).catch(() => null);
        if (cpCat?.items?.length) {
          return json(cpCat, 200, "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
        }
      }
      return json({
        ...mbPayload,
        ok: true,
        items: paged.items,
        page,
        perPage: CATALOG_PAGE_SIZE,
        totalPages: Math.max(page, paged.totalPages),
        maxPage: Math.max(page, paged.maxPage),
        hasMore: paged.items.length > 0 && Boolean(mbPayload?.hasMore || (mlbdRes.status === "fulfilled" && mlbdRes.value?.hasMore))
      }, 200, paged.items.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
    }

    if (legacy === "trending" || legacy === "updates-24h") {
      const page = Math.max(1, Number(query.get("page")) || 1);
      const mlbdSlug = legacy === "updates-24h" ? "/new" : "/mostwatch/7d";
      const cacheKeyUrl = `${incoming.origin}/_edge-cache/${legacy}?page=${page}&source=${encodeURIComponent(query.get("source") || "all")}`;
      return await withEdgeSwrCache(cacheKeyUrl, { freshMs: 120000, staleMs: 600000, waitUntil }, async () => {
        const [mbRes, mlRes] = await Promise.allSettled([
          withCap(handleMovieBoxRoute(legacy, query), 2600, null),
          withCap(getMlbdCatalog({ path: mlbdSlug, page }), 5500, null)
        ]);
        const mbItems = mbRes.status === "fulfilled" && Array.isArray(mbRes.value?.items) ? mbRes.value.items : [];
        const mlItems = mlRes.status === "fulfilled" && Array.isArray(mlRes.value?.items) ? mlRes.value.items : [];
        const seen = new Set();
        const merged = [];
        for (const item of [...mlItems, ...mbItems]) {
          if (!item || isNigerianContent(item) || isMusicOrClipSubject(item)) continue;
          const kind = item?.isSeries ? "s" : "m";
          const titleKey = normalizeCatalogTitleKey(item?.title || "", { preserveSeason: true });
          const key = (titleKey.length >= 3 ? `${kind}:${titleKey}` : "") || item?.path || String(item?.title || "").trim().toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
        const items = merged.slice(0, CATALOG_PAGE_SIZE);
        const hasMore = Boolean(items.length > 0 && ((mlRes.status === "fulfilled" && mlRes.value?.hasMore) || mbRes.status === "fulfilled" && mbRes.value?.hasMore));
        const res = json({
          ok: true,
          items,
          page,
          perPage: CATALOG_PAGE_SIZE,
          totalCount: items.length,
          totalPages: hasMore ? page + 1 : page,
          maxPage: hasMore ? page + 1 : page,
          hasMore
        }, 200, items.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
        if (!items.length) res.headers.set("x-edge-skip", "1");
        return res;
      });
    }

    if (legacy === "reels" || legacy === "shorts") {
      const rPage = Math.max(1, Number(query.get("page")) || 1);
      const rType = String(query.get("type") || "all").trim().toLowerCase();
      const cacheKeyUrl = `${incoming.origin}/_edge-cache/reels?type=${encodeURIComponent(rType)}&page=${rPage}`;
      return await withEdgeSwrCache(cacheKeyUrl, { freshMs: 180000, staleMs: 900000, waitUntil }, async () => {
        const mbRes = await withCap(handleMovieBoxRoute("shorts", query), 2600, null);
        let items = Array.isArray(mbRes?.items) ? mbRes.items : [];
        if (!items.length && env?.CINEPULSE_API_KEY) {
          const cpReels = await tryCinePulseFallback("reels", query, env.CINEPULSE_API_KEY, request.headers.get("accept"), env?.CINEPULSE_API_URL).catch(() => null);
          if (Array.isArray(cpReels?.items) && cpReels.items.length) items = cpReels.items;
        }
        if (!items.length) {
          const [mlNew, mlHot] = await Promise.allSettled([
            withCap(getMlbdCatalog({ path: "/new", page: rPage }), 5500, null),
            withCap(getMlbdCatalog({ path: "/mostwatch/7d", page: rPage }), 5500, null)
          ]);
          const pool = [
            ...(mlNew.status === "fulfilled" && Array.isArray(mlNew.value?.items) ? mlNew.value.items : []),
            ...(mlHot.status === "fulfilled" && Array.isArray(mlHot.value?.items) ? mlHot.value.items : [])
          ];
          const seen = new Set();
          for (const x of pool) {
            if (!x?.path || !(x?.poster || x?.rawPoster) || isNigerianContent(x) || isMusicOrClipSubject(x)) continue;
            if (seen.has(x.path)) continue;
            seen.add(x.path);
            items.push({
              id: x.id || x.path,
              subjectId: x.mbSubjectId || x.id || "",
              path: x.path,
              title: x.searchTitle || x.title || "Featured Preview",
              poster: x.poster || x.rawPoster,
              previewImage: x.poster || x.rawPoster,
              reelType: x.isSeries ? "shorttv" : "trailer",
              year: x.year || "",
              rating: x.rating || "",
              genre: x.genre || x.typeBadge || "Movie",
              durationSec: x.durationSec || 120
            });
            if (items.length >= 24) break;
          }
        }
        const res = json({ ok: true, items, page: rPage, hasMore: items.length >= 12 }, 200, items.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
        if (!items.length) res.headers.set("x-edge-skip", "1");
        return res;
      });
    }

    if (legacy === "hot-search") {
      const mbHot = await withCap(handleMovieBoxRoute("hot-search", query), 2200, null);
      if (mbHot?.subjects?.length) {
        return json(mbHot, 200, "public, max-age=180, s-maxage=600, stale-while-revalidate=1200");
      }
      const mlHot = await withCap(getMlbdCatalog({ path: "/mostwatch/7d", page: 1 }), 4500, null);
      const mlItems = (Array.isArray(mlHot?.items) ? mlHot.items : []).filter(x => x && !isNigerianContent(x)).slice(0, 12);
      return json({
        ok: true,
        items: mlItems.length ? mlItems.map(x => x.searchTitle || x.title).filter(Boolean).slice(0, 10) : ["South Indian Hindi", "Bangla Movies", "K-Drama", "Hindi Dubbed"],
        subjects: mlItems,
        rankings: { movie: mlItems.filter(x => !x.isSeries).slice(0, 6), series: mlItems.filter(x => x.isSeries).slice(0, 6), anime: [], drama: [] }
      }, 200, mlItems.length ? "public, max-age=180, s-maxage=600, stale-while-revalidate=1200" : "no-store");
    }

    if (legacy === "upcoming") {
      const mbUp = await withCap(handleMovieBoxRoute("upcoming", query), 2400, null);
      if (mbUp?.items?.length) {
        return json(mbUp, 200, "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
      }
      const mlNew = await withCap(getMlbdCatalog({ path: "/new", page: Number(query.get("page") || 1) }), 4500, null);
      const items = (Array.isArray(mlNew?.items) ? mlNew.items : []).slice(0, 18);
      return json({ ok: true, items, page: Number(query.get("page") || 1) }, 200, items.length ? "public, max-age=120, s-maxage=300, stale-while-revalidate=600" : "no-store");
    }

    if (legacy === "sports" || legacy === "sports/matches") {
      const spKey = `${incoming.origin}/_edge-cache/${legacy}?${query.toString()}`;
      return await withEdgeSwrCache(spKey, { freshMs: 45000, staleMs: 180000, waitUntil }, async () => {
        let spPayload = await withCap(handleMovieBoxRoute(legacy, query), 3800, { ok: false, error: "Upstream timed out" });
        if ((!spPayload || spPayload.ok === false || !Array.isArray(spPayload?.channels) || !spPayload.channels.length) && env?.CINEPULSE_API_KEY) {
          const cpSp = await tryCinePulseFallback(legacy, query, env.CINEPULSE_API_KEY, request.headers.get("accept"), env?.CINEPULSE_API_URL).catch(() => null);
          if (cpSp && cpSp.ok !== false) spPayload = cpSp;
        }
        const okSp = Boolean(spPayload && spPayload.ok !== false);
        const res = json(spPayload, okSp ? 200 : 502, okSp ? "public, max-age=30, s-maxage=45, stale-while-revalidate=180" : "no-store");
        if (!okSp) res.headers.set("x-edge-skip", "1");
        return res;
      });
    }

    const routeCapMs = (legacy === "related" || legacy === "comments" || legacy === "staff" || legacy === "captions")
      ? 4500
      : (legacy === "sports" || legacy === "sports/matches" || legacy === "sports-leagues" || legacy === "sports/leagues")
        ? 3800
        : (legacy === "stream" || legacy === "details" ? 11000 : 8000);
    let payload = await withCap(handleMovieBoxRoute(legacy, query), routeCapMs, { ok: false, error: "Upstream timed out" });
    if (payload && payload.ok === false && /^Unknown MovieBox API endpoint/i.test(payload.error || "")) {
      return json(payload, 404);
    }
    const isNonEssentialWatchMeta = legacy === "comments" || legacy === "staff" || legacy === "related" || legacy === "captions";
    const needsCpFallback = Boolean(
      env?.CINEPULSE_API_KEY &&
      !isNonEssentialWatchMeta &&
      (
        !payload ||
        payload.ok === false ||
        (legacy === "details" && (!payload.detail || payload.detail?.hasResource === false)) ||
        ((legacy === "sports" || legacy === "sports/matches") && (!Array.isArray(payload?.channels) || !payload.channels.length)) ||
        ((legacy === "sports/leagues" || legacy === "sports-leagues") && (!Array.isArray(payload?.leagues) || payload.leagues.length <= 1)) ||
        (legacy === "stream" && (!Array.isArray(payload?.sources) || !payload.sources.length) && payload?.isUpcoming !== true)
      )
    );
    if (needsCpFallback) {
      const cpPayload = await tryCinePulseFallback(legacy, query, env.CINEPULSE_API_KEY, request.headers.get("accept"), env?.CINEPULSE_API_URL).catch(() => null);
      if (cpPayload && cpPayload.ok !== false) {
        if (legacy !== "related" || (Array.isArray(cpPayload.items) && cpPayload.items.some(x => x?.poster || x?.rawPoster))) {
          if (legacy !== "related") {
            return json(cpPayload, 200, "no-store");
          }
          payload = cpPayload;
        }
      }
    }
    if (legacy === "related") {
      const reqSubjId = String(query.get("subjectId") || "").trim();
      const reqRelPath = String(query.get("path") || "").trim();
      const rawItems = Array.isArray(payload?.items) ? payload.items : [];
      const postered = rawItems.filter(x => x?.path && (x?.poster || x?.rawPoster));
      if (postered.length) {
        const rest = rawItems.filter(x => x?.path && !(x?.poster || x?.rawPoster));
        payload = { ...payload, ok: true, items: [...postered, ...rest].slice(0, 18) };
      } else {
        const [mlHomeRes, mlTrendRes] = await Promise.allSettled([
          getMlbdHomeFeed(),
          getMlbdCatalog({ path: "/mostwatch/7d", page: 1 })
        ]);
        const mlHome = mlHomeRes.status === "fulfilled" ? mlHomeRes.value : null;
        const mlTrend = mlTrendRes.status === "fulfilled" ? mlTrendRes.value : null;
        const pool = [
          ...(Array.isArray(mlTrend?.items) ? mlTrend.items : []),
          ...(Array.isArray(mlHome?.trending) ? mlHome.trending : []),
          ...(Array.isArray(mlHome?.latest) ? mlHome.latest : []),
          ...((Array.isArray(mlHome?.sections) ? mlHome.sections : []).flatMap(s => s?.items || []))
        ];
        const seenRel = new Set();
        const mlbdRel = [];
        for (const item of pool) {
          if (!item?.path || !(item?.poster || item?.rawPoster)) continue;
          if (isNigerianContent(item) || isMusicOrClipSubject(item)) continue;
          if (reqSubjId && String(item.subjectId || "") === reqSubjId) continue;
          if (reqRelPath && item.path === reqRelPath) continue;
          const key = item.path || item.subjectId || item.title;
          if (!key || seenRel.has(key)) continue;
          seenRel.add(key);
          mlbdRel.push(item);
          if (mlbdRel.length >= 18) break;
        }
        if (mlbdRel.length) {
          payload = { ok: true, items: mlbdRel };
        }
      }
    }
    const statusCode = payload?.ok === false ? 502 : 200;
    const isSportsRoute = legacy === "sports" || legacy === "sports/matches";
    const isEmptyLeagues = (legacy === "sports/leagues" || legacy === "sports-leagues") && (!Array.isArray(payload?.leagues) || payload.leagues.length <= 1);
    const cacheControl = (legacy === "stream" || isSportsRoute || isEmptyLeagues)
      ? "no-store"
      : legacy === "details"
        ? (payload?.detail?.hasResource !== false ? "public, max-age=180, s-maxage=600, stale-while-revalidate=1200" : "no-store")
        : legacy === "filter-options"
          ? "public, max-age=600, s-maxage=1800, stale-while-revalidate=3600"
          : (legacy === "related" && !(Array.isArray(payload?.items) && payload.items.some(x => x?.poster || x?.rawPoster)))
            ? "no-store"
            : "public, max-age=120, s-maxage=300, stale-while-revalidate=600";
    return json(payload, statusCode, cacheControl);
  } catch (error) {
    try {
      const cpPayload = await tryCinePulseFallback(legacy, query, env?.CINEPULSE_API_KEY, request.headers.get("accept"), getCinePulseUpstream(env));
      if (cpPayload) {
        return json(cpPayload, 200, "no-store");
      }
    } catch {}

    const fallback = handleMockMovieApi(legacy, query, incoming.origin);
    return json(fallback, 200, "no-store");
  }
}

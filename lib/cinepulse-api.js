import fs from "node:fs";
import path from "node:path";
import { CHROME_SEC_HEADERS, curlHttpRequest, isCurlPreferredForHost, markCurlPreferredForHost } from "./http-transport.js";
import { CINEPULSE_UPSTREAM, getCinePulseUpstream } from "./cinepulse-normalize.js";
export {
  CINEPULSE_UPSTREAM,
  getCinePulseUpstream,
  isCinePulseStreamUrl,
  normalizeCinePulseDetail,
  normalizeCinePulseDownloadButtons,
  normalizeCinePulseItem,
  normalizeCinePulsePayload,
  normalizeCinePulseReelItem,
  normalizeCinePulseSources,
  normalizeCinePulseSubtitles,
  proxyCinePulseImageUrl,
  rewriteCinePulseMediaUrl,
  sanitizeCinePulseSearchParams
} from "./cinepulse-normalize.js";

export const CINEPULSE_ALLOWED_ROUTES = new Set([
  "home",
  "reels",
  "categories",
  "catalog",
  "search",
  "suggest",
  "updates-24h",
  "details",
  "stream",
  "captions",
  "related",
  "comments",
  "staff",
  "trending",
  "ranking",
  "hot-search",
  "filter",
  "filter-options",
  "platform",
  "upcoming",
  "sports/matches",
  "sports/leagues",
  "bottom-tabs",
  "app-info",
  "status"
]);

export const CINEPULSE_SOURCE_DEFAULT_ROUTES = new Set([
  "home",
  "catalog",
  "search",
  "suggest",
  "updates-24h",
  "trending",
  "ranking",
  "filter",
  "platform"
]);

export function loadDotEnvIfPresent(envFilePath = path.resolve(process.cwd(), ".env")) {
  try {
    if (!fs.existsSync(envFilePath)) return false;
    const raw = fs.readFileSync(envFilePath, "utf8");
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined || process.env[key] === "") {
        process.env[key] = val;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function getCinePulseApiKey() {
  return String(process.env.CINEPULSE_API_KEY || "").trim();
}

export function isCinePulseConfigured() {
  return Boolean(getCinePulseApiKey() && getCinePulseUpstream());
}

export function normalizeCinePulseRoute(rawRoute = "") {
  let clean = String(rawRoute || "").trim().replace(/^\/+|\/+$/g, "");
  clean = clean.replace(/^v1\//i, "");
  return CINEPULSE_ALLOWED_ROUTES.has(clean) ? clean : "";
}

export function buildCinePulseUpstreamUrl(rawRoute, searchParams = "", upstreamBase = getCinePulseUpstream()) {
  const route = normalizeCinePulseRoute(rawRoute);
  const base = String(upstreamBase || "").trim();
  if (!route || !base) return null;

  const query = searchParams instanceof URLSearchParams
    ? new URLSearchParams(searchParams.toString())
    : new URLSearchParams(searchParams && typeof searchParams === "object" ? Object.entries(searchParams) : String(searchParams || ""));

  if (CINEPULSE_SOURCE_DEFAULT_ROUTES.has(route) && !query.has("source")) {
    query.set("source", "all");
  }
  if (route === "home" && !query.has("lang")) {
    query.set("lang", "en");
  }

  try {
    const target = new URL(`/api/v1/${route}`, base);
    const qs = query.toString();
    if (qs) target.search = qs;
    return target;
  } catch {
    return null;
  }
}

export async function fetchCinePulseApi(rawRoute, params = {}, options = {}) {
  const upstreamBase = getCinePulseUpstream();
  if (!upstreamBase) {
    return { ok: false, status: 503, error: "CINEPULSE_API_URL is not configured", data: null };
  }

  const target = buildCinePulseUpstreamUrl(rawRoute, params, upstreamBase);
  if (!target) {
    return { ok: false, status: 404, error: `Unknown CinePulse route: ${rawRoute}`, data: null };
  }

  const apiKey = getCinePulseApiKey();
  if (!apiKey) {
    return { ok: false, status: 503, error: "CINEPULSE_API_KEY is not configured", data: null };
  }

  const reqHeaders = {
    ...CHROME_SEC_HEADERS,
    Accept: options.accept || "application/json",
    "x-api-key": apiKey,
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  };

  let status = 0;
  let ok = false;
  let text = "";
  let cfMitigated = "";
  let data = null;
  let fetchErr = null;
  const preferCurl = isCurlPreferredForHost(target.toString());

  if (!preferCurl) {
    try {
      const res = await fetch(target.toString(), {
        method: "GET",
        headers: reqHeaders,
        signal: AbortSignal.timeout(options.timeoutMs || 15000)
      });
      status = res.status;
      ok = res.ok;
      cfMitigated = res.headers.get("cf-mitigated") || "";
      text = await res.text();
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
    } catch (err) {
      fetchErr = err;
    }
  }

  const initialCfBlock =
    status === 403 &&
    (
      /challenge/i.test(cfMitigated) ||
      (!data && /Just a moment|Attention Required|cf-browser-verification|Cloudflare/i.test(text || ""))
    );

  if (preferCurl || fetchErr || initialCfBlock || status === 0 || (status === 403 && !data)) {
    const cRes = await curlHttpRequest(target.toString(), {
      method: "GET",
      headers: reqHeaders,
      timeoutMs: options.timeoutMs || 15000
    });
    if (cRes && (cRes.status > 0 || cRes.text)) {
      let cData = null;
      try {
        cData = cRes.text ? JSON.parse(cRes.text) : null;
      } catch {
        cData = null;
      }
      if (cRes.ok && cData !== null) {
        markCurlPreferredForHost(target.toString());
      }
      status = cRes.status;
      ok = cRes.ok;
      text = cRes.text;
      data = cData;
      cfMitigated = "";
      fetchErr = null;
    }
  }

  if (fetchErr || status === 0) {
    return {
      ok: false,
      status: 502,
      errorCode: "UPSTREAM_UNREACHABLE",
      isCloudflareBlock: false,
      isAuthError: false,
      isTemporary: true,
      error: fetchErr?.message || "CinePulse upstream unreachable",
      data: null
    };
  }

  const isCloudflareBlock =
    status === 403 &&
    (
      /challenge/i.test(cfMitigated) ||
      (!data && /Just a moment|Attention Required|cf-browser-verification|Cloudflare/i.test(text || ""))
    );
  const rawErrMsg = String(data?.error || data?.message || "").trim();
  const isAuthError = !isCloudflareBlock && (status === 401 || (status === 403 && /api\s*key|unauthoriz|expired|invalid\s*key|forbidden/i.test(rawErrMsg || text)));
  const isTemporary = status === 429 || status >= 500;
  const errorCode = isCloudflareBlock
    ? "CLOUDFLARE_403"
    : status === 401 || isAuthError
      ? "API_KEY_ERROR"
      : status === 429
        ? "RATE_LIMITED"
        : ok
          ? ""
          : `HTTP_${status}`;
  const errorMsg = ok
    ? ""
    : isCloudflareBlock
      ? "Upstream blocked by Cloudflare challenge (HTTP 403)"
      : (rawErrMsg || `CinePulse HTTP ${status}`);

  return {
    ok: ok && data !== null,
    status,
    data,
    rawText: data === null ? text : "",
    errorCode,
    isCloudflareBlock,
    isAuthError,
    isTemporary,
    error: errorMsg
  };
}

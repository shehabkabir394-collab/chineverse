import { isMlbdUpstreamUrl } from "./http-transport.js";

export const DEFAULT_CLOUDFLARE_RELAY_ORIGINS = [
  "https://chineverse.pages.dev"
];

const AUTO_PREFERRED_DEFAULT_TTL_MS = 10 * 60 * 1000;
const BASE_COOLDOWN_DEFAULT_MS = 45 * 1000;
let autoPreferredUntil = 0;
const baseCooldownUntil = new Map();

export function parseCloudflareRelayBases(rawValue = "") {
  const parts = String(rawValue || "")
    .split(/[\s,;]+/)
    .map(s => s.trim())
    .filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const raw of parts) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) continue;
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const u = new URL(withProto);
      if (u.protocol !== "https:" && u.protocol !== "http:") continue;
      const origin = u.origin.replace(/\/+$/, "");
      if (!seen.has(origin)) {
        seen.add(origin);
        out.push(origin);
      }
    } catch {}
  }
  return out;
}

export function normalizeRelayMode(rawMode = "", hasExplicitBase = false) {
  const clean = String(rawMode || "").trim().toLowerCase();
  if (clean === "off" || clean === "false" || clean === "0" || clean === "disabled" || clean === "none") {
    return "off";
  }
  if (clean === "only" || clean === "strict") return "only";
  if (clean === "primary" || clean === "cloudflare" || clean === "cf" || clean === "force") return "primary";
  if (clean === "fallback" || clean === "backup") return "fallback";
  if (clean === "auto") return "auto";
  return hasExplicitBase ? "primary" : "auto";
}

export function getCloudflareRelayConfig(env = typeof process !== "undefined" ? process.env : {}) {
  const rawBase = env?.CLOUDFLARE_API_BASE || env?.CF_PAGES_URL || env?.CLOUDFLARE_RELAY_URL || "";
  const configuredBases = parseCloudflareRelayBases(rawBase);
  const mode = normalizeRelayMode(env?.CLOUDFLARE_RELAY_MODE || env?.CF_RELAY_MODE || "", configuredBases.length > 0);
  const secret = String(env?.CLOUDFLARE_RELAY_SECRET || env?.CF_RELAY_SECRET || "").trim();
  const bases = configuredBases.length ? configuredBases : DEFAULT_CLOUDFLARE_RELAY_ORIGINS;
  return {
    enabled: mode !== "off" && bases.length > 0,
    configured: configuredBases.length > 0,
    configuredBases,
    bases,
    mode,
    secret,
    autoPreferred: Date.now() < autoPreferredUntil
  };
}

export function markCloudflareAutoPreferred(ttlMs = AUTO_PREFERRED_DEFAULT_TTL_MS) {
  const ms = Math.max(10_000, Number(ttlMs) || AUTO_PREFERRED_DEFAULT_TTL_MS);
  autoPreferredUntil = Date.now() + ms;
}

export function clearCloudflareAutoPreferred() {
  autoPreferredUntil = 0;
}

export function isCloudflareAutoPreferred() {
  return Date.now() < autoPreferredUntil;
}

export function clearCloudflareRelayCooldowns() {
  baseCooldownUntil.clear();
}

export function isCloudflareBaseInCooldown(baseUrl) {
  const until = baseCooldownUntil.get(String(baseUrl || "")) || 0;
  return Date.now() < until;
}

export function isSameRelayHost(baseUrl, reqHost = "") {
  const rawReqHost = String(reqHost || "").trim().toLowerCase();
  if (!rawReqHost) return false;
  const [reqHostname, reqPortRaw = ""] = rawReqHost.split(":");
  if (!reqHostname) return false;
  try {
    const u = new URL(baseUrl);
    if (u.hostname.toLowerCase() !== reqHostname) return false;
    const defaultPort = u.protocol === "https:" ? "443" : "80";
    const basePort = u.port || defaultPort;
    const reqPort = reqPortRaw || defaultPort;
    return basePort === reqPort;
  } catch {
    return false;
  }
}

export function getEligibleRelayBases(req = null, env = typeof process !== "undefined" ? process.env : {}) {
  const cfg = getCloudflareRelayConfig(env);
  if (!cfg.enabled) return [];
  if (req?.get?.("x-cf-relay-hop") || req?.headers?.["x-cf-relay-hop"]) {
    return [];
  }
  const reqHost = req?.get?.("host") || req?.headers?.host || "";
  return cfg.bases.filter(base => !isSameRelayHost(base, reqHost));
}

export function shouldPreferCloudflareRelay(req = null, env = typeof process !== "undefined" ? process.env : {}) {
  const cfg = getCloudflareRelayConfig(env);
  if (!cfg.enabled) return false;
  if (getEligibleRelayBases(req, env).length === 0) return false;
  if (cfg.mode === "primary" || cfg.mode === "only") return true;
  if (cfg.mode === "auto" && cfg.autoPreferred) return true;
  return false;
}

export function isCloudflareStrictOnly(env = typeof process !== "undefined" ? process.env : {}) {
  return getCloudflareRelayConfig(env).mode === "only";
}

export function isUsableRelayJson(apiPath = "", data = null) {
  if (!data || typeof data !== "object") return false;
  if (data.ok === false) return false;
  if (data.isMockFallback === true) return false;

  const cleanPath = String(apiPath || "").split("?")[0].toLowerCase();

  if (cleanPath === "/api/movie-api/home") {
    const curatedHasItems = data.curated && typeof data.curated === "object"
      ? Object.values(data.curated).some(v => Array.isArray(v) && v.length > 0)
      : false;
    return Boolean(
      (Array.isArray(data.sections) && data.sections.length > 0) ||
      (Array.isArray(data.mlbdSections) && data.mlbdSections.length > 0) ||
      (Array.isArray(data.trending) && data.trending.length > 0) ||
      (Array.isArray(data.banners) && data.banners.length > 0) ||
      (Array.isArray(data.recentlyUploaded) && data.recentlyUploaded.length > 0) ||
      curatedHasItems
    );
  }

  if (cleanPath === "/api/home-feed") {
    return Boolean(
      (Array.isArray(data.sections) && data.sections.length > 0) ||
      (Array.isArray(data.latest) && data.latest.length > 0) ||
      (Array.isArray(data.trending) && data.trending.length > 0)
    );
  }

  if (
    cleanPath === "/api/catalog" ||
    cleanPath === "/api/movie-api/catalog" ||
    cleanPath === "/api/movie-api/ranking" ||
    cleanPath === "/api/movie-api/filter" ||
    cleanPath === "/api/movie-api/platform" ||
    cleanPath === "/api/movie-api/trending" ||
    cleanPath === "/api/movie-api/updates-24h"
  ) {
    return Array.isArray(data.items) && data.items.length > 0;
  }

  if (cleanPath === "/api/movie-api/reels" || cleanPath === "/api/movie-api/shorts") {
    return Boolean(
      (Array.isArray(data.items) && data.items.length > 0) ||
      (Array.isArray(data.trailers) && data.trailers.length > 0) ||
      (Array.isArray(data.shorttv) && data.shorttv.length > 0)
    );
  }

  if (cleanPath === "/api/movie-api/sports") {
    return Boolean(
      (Array.isArray(data.channels) && data.channels.length > 0) ||
      (Array.isArray(data.matches) && data.matches.length > 0)
    );
  }

  if (cleanPath === "/api/categories" || cleanPath === "/api/movie-api/categories") {
    return Array.isArray(data.categories) && data.categories.length > 0;
  }

  if (cleanPath === "/api/details" || cleanPath === "/api/movie-api/details") {
    return Boolean(data.detail || data.subjectId || data.title);
  }

  if (cleanPath === "/api/movie-api/stream") {
    const sources = Array.isArray(data.sources)
      ? data.sources
      : Array.isArray(data.stream?.sources)
        ? data.stream.sources
        : [];
    return sources.length > 0 || data.isUpcoming === true;
  }

  return true;
}

function buildRelayHeaders(extra = {}, cfg = getCloudflareRelayConfig()) {
  const headers = {
    "User-Agent": "MovieStreamBD-cPanel-Relay/1.0",
    "X-CF-Relay-Hop": "1",
    ...extra
  };
  if (cfg.secret) {
    headers["X-CF-Relay-Secret"] = cfg.secret;
  }
  return headers;
}

export async function fetchJsonFromCloudflareRelay(pathAndQuery, options = {}) {
  const env = options.env || (typeof process !== "undefined" ? process.env : {});
  const cfg = getCloudflareRelayConfig(env);
  const bases = getEligibleRelayBases(options.req || null, env);
  if (!bases.length) return null;

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;

  const cleanPath = String(pathAndQuery || "/").startsWith("/") ? String(pathAndQuery) : `/${pathAndQuery}`;
  const timeoutMs = Math.max(2000, Number(options.timeoutMs) || 6500);
  const bypassCooldown = options.bypassCooldown === true;
  const cooldownMs = Math.max(5000, Number(options.cooldownMs) || BASE_COOLDOWN_DEFAULT_MS);
  const validate = typeof options.validate === "function"
    ? options.validate
    : data => isUsableRelayJson(cleanPath, data);

  for (const base of bases) {
    if (!bypassCooldown && isCloudflareBaseInCooldown(base)) continue;
    const targetUrl = `${base}${cleanPath}`;
    if (isMlbdUpstreamUrl(targetUrl)) continue;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException("Cloudflare relay timeout", "TimeoutError")), timeoutMs);
    try {
      const resp = await fetchImpl(targetUrl, {
        method: "GET",
        headers: buildRelayHeaders({ Accept: "application/json" }, cfg),
        redirect: "follow",
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!resp.ok) {
        try { await resp.body?.cancel(); } catch {}
        if (resp.status >= 500 || resp.status === 403 || resp.status === 429) {
          baseCooldownUntil.set(base, Date.now() + cooldownMs);
        }
        continue;
      }
      const data = await resp.json().catch(() => null);
      if (!validate(data)) {
        baseCooldownUntil.set(base, Date.now() + cooldownMs);
        continue;
      }
      baseCooldownUntil.delete(base);
      return { ok: true, status: resp.status, baseUrl: base, data };
    } catch {
      clearTimeout(timer);
      baseCooldownUntil.set(base, Date.now() + cooldownMs);
    }
  }
  return null;
}

export async function fetchResponseFromCloudflareRelay(pathAndQuery, options = {}) {
  const env = options.env || (typeof process !== "undefined" ? process.env : {});
  const cfg = getCloudflareRelayConfig(env);
  const bases = getEligibleRelayBases(options.req || null, env);
  if (!bases.length) return null;

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;

  const cleanPath = String(pathAndQuery || "/").startsWith("/") ? String(pathAndQuery) : `/${pathAndQuery}`;
  const method = String(options.method || "GET").toUpperCase();
  const timeoutMs = Math.max(2000, Number(options.timeoutMs) || 25000);
  const redirectMode = options.redirect || "follow";

  for (const base of bases) {
    const targetUrl = `${base}${cleanPath}`;
    if (isMlbdUpstreamUrl(targetUrl)) continue;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException("Cloudflare relay timeout", "TimeoutError")), timeoutMs);
    let signal = ctrl.signal;
    if (options.signal && typeof AbortSignal?.any === "function") {
      signal = AbortSignal.any([options.signal, ctrl.signal]);
    }
    try {
      const resp = await fetchImpl(targetUrl, {
        method,
        headers: buildRelayHeaders(options.headers || {}, cfg),
        redirect: redirectMode,
        signal
      });
      clearTimeout(timer);
      if (resp.status >= 500 || resp.status === 403 || resp.status === 404) {
        try { await resp.body?.cancel(); } catch {}
        continue;
      }
      return { ok: true, status: resp.status, baseUrl: base, response: resp };
    } catch {
      clearTimeout(timer);
      if (options.signal?.aborted) break;
    }
  }
  return null;
}

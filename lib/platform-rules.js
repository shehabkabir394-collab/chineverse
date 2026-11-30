import {
  isBdOrIndiaContent,
  isFilipinoOrPinoyContent,
  isMusicOrClipSubject,
  isNigerianContent,
  normalizeMatchText
} from "./catalog-rules.js";

export const PLATFORM_DEFS = [
  { key: "chorki", label: "Chorki", mbName: "", mlbdSlugs: ["/ott/chorki"], aliases: ["chorki"] },
  { key: "bongo", label: "Bongo", mbName: "", mlbdSlugs: ["/ott/bongo"], aliases: ["bongo", "bongobd"] },
  { key: "toffee", label: "Toffee", mbName: "", mlbdSlugs: ["/ott/toffee"], aliases: ["toffee"] },
  { key: "hoichoi", label: "Hoichoi", mbName: "Hoichoi", mlbdSlugs: ["/ott/hoichoi"], aliases: ["hoichoi"] },
  { key: "zee5", label: "Zee5", mbName: "Zee5", mlbdSlugs: ["/ott/zee5"], aliases: ["zee5", "zee 5"] },
  { key: "sonyliv", label: "SonyLIV", mbName: "", mlbdSlugs: ["/ott/sonyliv", "/ott/sony-liv"], aliases: ["sonyliv", "sony liv", "sony-liv"] },
  { key: "jiohotstar", label: "JioHotstar", mbName: "", mlbdSlugs: ["/ott/jiohotstar", "/ott/hotstar", "/ott/disney-hotstar"], aliases: ["jiohotstar", "hotstar", "disney+ hotstar", "disney hotstar", "jiocinema"] },
  { key: "netflix", label: "Netflix", mbName: "Netflix", mlbdSlugs: ["/ott/netflix"], aliases: ["netflix", "netflix standard with ads", "netflix basic with ads"] },
  { key: "prime", label: "Prime Video", mbName: "PrimeVideo", mlbdSlugs: ["/ott/prime", "/ott/prime-video", "/ott/amazon-prime"], aliases: ["prime", "primevideo", "prime video", "amazon prime", "amazon prime video", "amazon prime video with ads"] },
  { key: "disney", label: "Disney+", mbName: "Disney", mlbdSlugs: ["/ott/disney", "/ott/disney-plus"], aliases: ["disney", "disney+", "disney plus", "disneyplus"] },
  { key: "appletv", label: "Apple TV+", mbName: "AppleTV", mlbdSlugs: ["/ott/apple-tv", "/ott/apple-tv-plus"], aliases: ["appletv", "apple tv", "apple tv+", "appletv+", "apple tv plus", "apple tv+ amazon channel"] },
  { key: "max", label: "Max", mbName: "", mlbdSlugs: ["/ott/hbomax", "/ott/max", "/ott/hbo-max"], aliases: ["max", "hbomax", "hbo max", "hbo", "max amazon channel"] },
  { key: "crunchyroll", label: "Crunchyroll", mbName: "", mlbdSlugs: ["/ott/crunchyroll"], aliases: ["crunchyroll", "crunchyroll amazon channel"] },
  { key: "viu", label: "Viu", mbName: "Viu", mlbdSlugs: ["/ott/viki"], aliases: ["viu"] },
  { key: "hulu", label: "Hulu", mbName: "Hulu", mlbdSlugs: ["/ott/hulu"], aliases: ["hulu"] },
  { key: "paramount", label: "Paramount+", mbName: "", mlbdSlugs: ["/ott/paramount", "/ott/paramount-plus"], aliases: ["paramount", "paramount+", "paramount plus", "paramount+ amazon channel"] },
  { key: "peacock", label: "Peacock", mbName: "", mlbdSlugs: ["/ott/peacock"], aliases: ["peacock", "peacock premium", "peacock premium plus"] },
  { key: "showmax", label: "Showmax", mbName: "Showmax", mlbdSlugs: [], aliases: ["showmax"] },
  { key: "vivamax", label: "Vivamax", mbName: "Vivamax", mlbdSlugs: [], aliases: ["vivamax", "vmx"] }
];

const PLATFORM_BY_KEY = new Map(PLATFORM_DEFS.map(d => [d.key, d]));
const PLATFORM_ALIAS_MAP = new Map();
for (const def of PLATFORM_DEFS) {
  PLATFORM_ALIAS_MAP.set(def.key, def);
  PLATFORM_ALIAS_MAP.set(def.label.toLowerCase().replace(/[^a-z0-9]+/g, ""), def);
  for (const a of def.aliases) {
    PLATFORM_ALIAS_MAP.set(a.toLowerCase(), def);
    PLATFORM_ALIAS_MAP.set(a.toLowerCase().replace(/[^a-z0-9]+/g, ""), def);
  }
  for (const s of def.mlbdSlugs) {
    const slug = s.replace(/^\/ott\//i, "").toLowerCase();
    PLATFORM_ALIAS_MAP.set(slug, def);
    PLATFORM_ALIAS_MAP.set(slug.replace(/[^a-z0-9]+/g, ""), def);
  }
}

export function resolvePlatformSpec(rawInput = "") {
  let raw = String(rawInput || "").trim();
  if (!raw) return PLATFORM_BY_KEY.get("netflix");
  if (/^\/ott\//i.test(raw)) {
    raw = raw.replace(/^\/ott\//i, "").replace(/\/+$/, "");
  }
  const lower = raw.toLowerCase().trim();
  const compact = lower.replace(/\+/g, "plus").replace(/[^a-z0-9]+/g, "");
  const noPlusCompact = lower.replace(/[^a-z0-9]+/g, "");
  return (
    PLATFORM_ALIAS_MAP.get(lower) ||
    PLATFORM_ALIAS_MAP.get(compact) ||
    PLATFORM_ALIAS_MAP.get(noPlusCompact) ||
    {
      key: noPlusCompact || "netflix",
      label: raw,
      mbName: raw,
      mlbdSlugs: [`/ott/${lower.replace(/\+/g, "-plus").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`],
      aliases: [lower]
    }
  );
}

export function mapExternalPlatformLabel(rawLabel = "") {
  const clean = String(rawLabel || "").trim().toLowerCase();
  if (!clean) return "";
  // Ignore digital buy/rent storefronts (not SVOD platform exclusivity)
  if (/\b(?:apple\s*tv\s*store|itunes|amazon\s*video|google\s*play|youtube|vudu|fandango|microsoft|plex|pluto|tubi|freevee|roku)\b/i.test(clean)) {
    return "";
  }
  const direct = PLATFORM_ALIAS_MAP.get(clean) || PLATFORM_ALIAS_MAP.get(clean.replace(/\+/g, "plus").replace(/[^a-z0-9]+/g, ""));
  if (direct) return direct.key;
  if (/netflix/i.test(clean)) return "netflix";
  if (/prime\s*video|amazon\s*prime/i.test(clean)) return "prime";
  if (/disney\+?\s*hotstar|jio\s*hotstar|hotstar|jiocinema/i.test(clean)) return "jiohotstar";
  if (/disney/i.test(clean)) return "disney";
  if (/apple\s*tv/i.test(clean)) return "appletv";
  if (/hbo\s*max|^max$/i.test(clean)) return "max";
  if (/paramount/i.test(clean)) return "paramount";
  if (/crunchyroll/i.test(clean)) return "crunchyroll";
  if (/hulu/i.test(clean)) return "hulu";
  if (/hoichoi/i.test(clean)) return "hoichoi";
  if (/chorki/i.test(clean)) return "chorki";
  if (/bongo/i.test(clean)) return "bongo";
  if (/zee\s*5/i.test(clean)) return "zee5";
  if (/sony\s*liv/i.test(clean)) return "sonyliv";
  if (/peacock/i.test(clean)) return "peacock";
  if (/\bviu\b/i.test(clean)) return "viu";
  return "";
}

export function cleanPlatformLookupTitle(rawTitle = "") {
  let s = String(rawTitle || "")
    .replace(/&amp;/gi, "&")
    .replace(/&rsquo;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
  const yearMatch = s.match(/\b((?:19|20)\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : 0;

  s = s
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\(\s*(?:19|20)\d{2}\s*(?:[-–]\s*(?:19|20)?\d{2})?\s*\)/g, " ")
    .replace(/\b(?:s\d{1,2}(?:\s*e\d{1,5}(?:\s*[-–to]+\s*\d{1,5})?)?|season\s*\d{1,2}|ep(?:isode)?s?\s*\d{1,5}(?:\s*[-–to]+\s*\d{1,5})?)\b/gi, " ")
    .replace(/\b(?:full\s*hd|hdrip|web-?dl|webrip|bluray|dvdrip|1080p|720p|480p|360p|dual\s*audio|hindi\s*(?:org|dub(?:bed)?)|bangla\s*(?:org|dub(?:bed)?)|org|completed|added|good\s*quality|hq|uncut)\b/gi, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { title: s, year };
}

function isAdultItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.isAdult === true) return true;
  const hay = `${item.title || ""} ${item.genre || ""} ${item.typeBadge || ""} ${item.path || ""}`;
  return /\b(?:adult|erotic|18\+|xxx|porn|softcore|uncut)\b/i.test(hay);
}

const BD_BENGALI_RE = /\b(?:bangla|bengali|bangladesh|dhallywood|chorki|bongo|toffee|hoichoi|natok|kolkata|tollywood|dhaka)\b/i;
const ANIME_RE = /\b(?:anime|animation|animated|crunchyroll|shonen|isekai|manga)\b/i;

export function passesPlatformContentRules(item, platformKey = "") {
  if (!item || typeof item !== "object") return false;
  if (isNigerianContent(item) || isMusicOrClipSubject(item) || item.hasResource === false) {
    return false;
  }

  const key = resolvePlatformSpec(platformKey).key;
  if (key !== "vivamax" && isAdultItem(item)) return false;

  const title = String(item.title || "");
  const lang = String(item.language || item.audioLanguage || "");
  const country = String(item.country || item.countryName || "");
  const genre = String(item.genre || "");
  const path = String(item.path || "");
  const hay = `${title} ${lang} ${country} ${genre} ${item.typeBadge || ""} ${item.description || ""} ${path}`;

  // Never let Filipino/Vivamax items leak into mainstream global/regional platforms
  if (key !== "vivamax" && isFilipinoOrPinoyContent(item)) {
    return false;
  }

  if (key === "chorki" || key === "bongo" || key === "toffee") {
    return BD_BENGALI_RE.test(hay) || (item.source === "movielinkbd" && /\bbangla|bengali|bangladesh\b/i.test(hay));
  }

  if (key === "hoichoi") {
    if (item.source === "movielinkbd") return true;
    const itemNoPlat = { ...item, platform: "" };
    return BD_BENGALI_RE.test(hay) || isBdOrIndiaContent(itemNoPlat);
  }

  if (key === "zee5" || key === "sonyliv" || key === "jiohotstar") {
    // Prevent non-South-Asian English/European/Latin PVOD items (e.g. MovieBox AppleTV leaks into Zee5)
    if (item.source === "movielinkbd") return true;
    const itemNoPlat = { ...item, platform: "" };
    return isBdOrIndiaContent(itemNoPlat);
  }

  if (key === "crunchyroll") {
    if (item.source === "movielinkbd") return true;
    return Boolean(item.isAnime || item._animeCatalog || /^\/anime\//i.test(path) || ANIME_RE.test(hay));
  }

  return true;
}

const VERIFY_CACHE_TTL_MS = 6 * 3600 * 1000;
const VERIFY_CACHE_MAX = 2500;
const platformVerifyCache = new Map();
const platformVerifyInFlight = new Map();

function getVerifyCached(key) {
  const hit = platformVerifyCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    platformVerifyCache.delete(key);
    return null;
  }
  return hit.value;
}

function setVerifyCached(key, value, ttlMs = VERIFY_CACHE_TTL_MS) {
  while (platformVerifyCache.size >= VERIFY_CACHE_MAX) {
    const oldest = platformVerifyCache.keys().next().value;
    if (!oldest) break;
    platformVerifyCache.delete(oldest);
  }
  platformVerifyCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function isLikelySeries(item) {
  if (!item || typeof item !== "object") return false;
  if (item.isSeries === true || item.subjectType === 2 || item.type === "series") return true;
  const path = String(item.path || "");
  if (/^\/(?:series|drama)\//i.test(path)) return true;
  if (/\b(?:s\d{1,2}|season\s*\d{1,2}|ep(?:isode)?s?\s*\d{1,5})\b/i.test(String(item.title || ""))) return true;
  if (item.episodePill) return true;
  return false;
}

function titlesStrictlyMatch(a, b) {
  const na = normalizeMatchText(a);
  const nb = normalizeMatchText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ca = na.replace(/\s+/g, "");
  const cb = nb.replace(/\s+/g, "");
  if (ca === cb) return true;
  // Reject partial substring mismatches like "Not Okay" vs "I Am Not Okay With This"
  const wa = na.split(" ").filter(Boolean);
  const wb = nb.split(" ").filter(Boolean);
  if (Math.abs(wa.length - wb.length) > 1) return false;
  const longer = wa.length >= wb.length ? wa : wb;
  const shorter = wa.length >= wb.length ? wb : wa;
  const setLong = new Set(longer);
  const common = shorter.filter(w => setLong.has(w)).length;
  return common === shorter.length && shorter.length >= 2 && longer.length <= shorter.length + 1;
}

function yearsCompatible(yearA, yearB, allowOngoingSeries = false) {
  const ya = Number(yearA || 0);
  const yb = Number(yearB || 0);
  if (!ya || !yb) return true;
  if (Math.abs(ya - yb) <= 2) return true;
  // Multi-season series cards often carry the latest season's year (e.g. 2026 S03 vs 2023 S01 premiere)
  if (allowOngoingSeries && ya >= yb && ya - yb <= 15) return true;
  return false;
}

async function lookupTvMazeCanonicalPlatform(cleanTitle, itemYear, isSeries = true) {
  try {
    const res = await fetch(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(cleanTitle)}`, {
      headers: { Accept: "application/json", "User-Agent": "MovieStreamBD/1.0" },
      signal: AbortSignal.timeout(2200)
    });
    if (!res.ok) return null;
    const show = await res.json();
    if (!show?.name || !titlesStrictlyMatch(cleanTitle, show.name)) return null;
    const showYear = Number(String(show.premiered || "").slice(0, 4)) || 0;
    if (!yearsCompatible(itemYear, showYear, isSeries)) return null;

    const webKey = mapExternalPlatformLabel(show.webChannel?.name || "");
    if (webKey) {
      return { owners: [webKey], authoritative: true, source: "tvmaze" };
    }
    const netKey = mapExternalPlatformLabel(show.network?.name || "");
    if (netKey) {
      return { owners: [netKey], authoritative: true, source: "tvmaze" };
    }
    return null;
  } catch {
    return null;
  }
}

async function lookupJustWatchPlatforms(cleanTitle, itemYear, isSeries, country = "US") {
  try {
    const q = {
      query: `query GetSuggestedTitles($country: Country!, $language: Language!, $first: Int!, $filter: TitleFilter) {
        popularTitles(country: $country, first: $first, filter: $filter) {
          edges {
            node {
              objectType
              ... on MovieOrShow {
                content(country: $country, language: $language) {
                  title
                  originalReleaseYear
                }
                offers(country: $country, platform: WEB) {
                  monetizationType
                  package {
                    clearName
                  }
                }
              }
            }
          }
        }
      }`,
      variables: {
        country,
        language: "en",
        first: 4,
        filter: { searchQuery: cleanTitle }
      }
    };
    const res = await fetch("https://apis.justwatch.com/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
      body: JSON.stringify(q),
      signal: AbortSignal.timeout(2400)
    });
    if (!res.ok) return null;
    const j = await res.json();
    const edges = Array.isArray(j?.data?.popularTitles?.edges) ? j.data.popularTitles.edges : [];
    for (const edge of edges) {
      const node = edge?.node;
      const content = node?.content;
      if (!content?.title || !titlesStrictlyMatch(cleanTitle, content.title)) continue;
      if (!yearsCompatible(itemYear, content.originalReleaseYear, isSeries)) continue;
      if (isSeries && node.objectType === "MOVIE") continue;
      if (!isSeries && node.objectType === "SHOW") continue;

      const flatOffers = (Array.isArray(node.offers) ? node.offers : [])
        .filter(o => o?.monetizationType === "FLATRATE" && o?.package?.clearName);
      const keys = [...new Set(flatOffers.map(o => mapExternalPlatformLabel(o.package.clearName)).filter(Boolean))];
      if (keys.length) {
        return { owners: keys, authoritative: false, source: `justwatch:${country}` };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function resolveItemCanonicalPlatforms(item, targetPlatformKey = "") {
  const parsed = cleanPlatformLookupTitle(item?.searchTitle || item?.title || "");
  if (!parsed.title || parsed.title.length < 2) return null;
  const year = parsed.year || Number(String(item?.year || "").match(/\b((?:19|20)\d{2})\b/)?.[1] || 0);
  const series = isLikelySeries(item);
  const region = ["zee5", "sonyliv", "jiohotstar", "hoichoi", "chorki", "bongo"].includes(targetPlatformKey) ? "IN" : "US";
  const cacheKey = `${normalizeMatchText(parsed.title)}|${year || 0}|${series ? "S" : "M"}|${region}`;

  const cached = getVerifyCached(cacheKey);
  if (cached !== null) return cached;

  let inflight = platformVerifyInFlight.get(cacheKey);
  if (!inflight) {
    inflight = (async () => {
      if (series) {
        const tv = await lookupTvMazeCanonicalPlatform(parsed.title, year, true);
        if (tv?.owners?.length) {
          return setVerifyCached(cacheKey, tv);
        }
      }
      const jw = await lookupJustWatchPlatforms(parsed.title, year, series, region);
      if (jw?.owners?.length) {
        return setVerifyCached(cacheKey, jw);
      }
      return setVerifyCached(cacheKey, { owners: [], authoritative: false }, 30 * 60 * 1000);
    })().finally(() => {
      platformVerifyInFlight.delete(cacheKey);
    });
    platformVerifyInFlight.set(cacheKey, inflight);
  }
  return await inflight;
}

export function doesResolvedPlatformAllow(resolved, targetKey, item = null, extraExclusions = null) {
  if (!targetKey) return true;

  // Cross-index exclusions (e.g., Vivamax items or AppleTV PVOD leaks into Zee5)
  if (extraExclusions && item) {
    const id = String(item.subjectId || "");
    const titleKey = normalizeMatchText(cleanPlatformLookupTitle(item.searchTitle || item.title || "").title);
    if (extraExclusions.blockedIds?.has(id) || (titleKey && extraExclusions.blockedTitles?.has(titleKey))) {
      return false;
    }
  }

  if (!resolved || !Array.isArray(resolved.owners) || resolved.owners.length === 0) {
    return true;
  }

  // Authoritative TVMaze webChannel check:
  // Strictly allow only if targetKey is in owners (prevents Disney+ shows like Percy Jackson / The Murky Stream
  // from leaking into Hulu, and prevents Hulu shows like Good American Family from leaking into Disney+)
  if (resolved.authoritative) {
    return resolved.owners.includes(targetKey);
  }

  // JustWatch FLATRATE check:
  // If JustWatch clearly lists SVOD providers and targetKey is absent, reject the mismatch.
  // Exception: JustWatch US often bundles Hulu on Disney+ titles when TVMaze didn't catch it,
  // so only reject Disney+ -> Hulu mismatch when TVMaze confirmed it or when JustWatch shows a completely unrelated platform like Netflix/Prime.
  if (resolved.owners.includes(targetKey)) {
    return true;
  }
  if (targetKey === "disney" && resolved.owners.includes("hulu") && resolved.owners.length === 1) {
    // Allow Disney+ when US JustWatch reports Hulu bundle unless authoritative TVMaze said Hulu
    return true;
  }
  return false;
}

export async function verifyPlatformItemsBatch(items = [], targetPlatformKey = "", options = {}) {
  const list = Array.isArray(items) ? items : [];
  const targetKey = resolvePlatformSpec(targetPlatformKey).key;
  const maxVerify = Math.min(list.length, Number(options.maxVerify) || 64);
  const timeoutMs = Number(options.timeoutMs) || 4200;
  const extraExclusions = options.extraExclusions || null;

  const preFiltered = list.filter(item => passesPlatformContentRules(item, targetKey));
  if (!preFiltered.length) return [];

  // Skip external OTT verification for local/regional platforms (Chorki/Bongo/Toffee/Viu/Crunchyroll) where TVMaze/JustWatch US lack accurate regional licensing
  const skipExternalVerify = ["chorki", "bongo", "toffee", "vivamax", "showmax", "viu", "crunchyroll"].includes(targetKey);
  if (skipExternalVerify) {
    return preFiltered.filter(item => doesResolvedPlatformAllow(null, targetKey, item, extraExclusions));
  }

  const head = preFiltered.slice(0, maxVerify);
  const tail = preFiltered.slice(maxVerify);

  const deadline = Date.now() + timeoutMs;
  const results = new Array(head.length).fill(null);
  const concurrency = 10;
  let cursor = 0;

  async function worker() {
    while (cursor < head.length && Date.now() < deadline) {
      const idx = cursor++;
      try {
        results[idx] = await Promise.race([
          resolveItemCanonicalPlatforms(head[idx], targetKey),
          new Promise(r => setTimeout(() => r(null), Math.max(400, deadline - Date.now())))
        ]);
      } catch {
        results[idx] = null;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, head.length) }, () => worker()));

  const verifiedHead = head.filter((item, idx) =>
    doesResolvedPlatformAllow(results[idx], targetKey, item, extraExclusions)
  );
  const verifiedTail = tail.filter(item =>
    doesResolvedPlatformAllow(null, targetKey, item, extraExclusions)
  );
  return [...verifiedHead, ...verifiedTail];
}

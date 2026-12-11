import { signMediaToken } from "../moviebox-api.js";

export const CINEPULSE_UPSTREAM = "";

export function getCinePulseUpstream(envOverride = null) {
  const sourceEnv = envOverride || (typeof process !== "undefined" && process.env ? process.env : {});
  const raw = String(sourceEnv?.CINEPULSE_API_URL || sourceEnv?.ALLSTREAMINGBD_API_URL || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.origin;
  } catch {
    return "";
  }
}

const SENSITIVE_QUERY_KEYS = new Set([
  "api_key",
  "apikey",
  "x-api-key",
  "x_api_key",
  "key",
  "auth",
  "authorization"
]);

export function sanitizeCinePulseSearchParams(rawSearch = "") {
  const clean = new URLSearchParams();
  const src = new URLSearchParams(String(rawSearch || "").replace(/^\?/, ""));
  for (const [k, v] of src.entries()) {
    if (SENSITIVE_QUERY_KEYS.has(String(k || "").trim().toLowerCase())) continue;
    clean.append(k, v);
  }
  const qs = clean.toString();
  return qs ? `?${qs}` : "";
}

function isSafeExternalHttp(rawUrl = "") {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function isCinePulseStreamUrl(rawUrl = "") {
  const s = String(rawUrl || "").trim();
  if (!s) return false;
  if (/^\/api\/mb-stream\.mp4(?:[?#]|$)/i.test(s)) return true;
  if (/^\/api\/cinepulse-media(?:[?#]|$)/i.test(s)) return true;
  try {
    const u = new URL(s);
    return u.pathname === "/api/mb-stream.mp4";
  } catch {
    return false;
  }
}

export function proxyCinePulseImageUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  if (s.startsWith("/api/")) return s;
  if (!isSafeExternalHttp(s)) return "";
  return `/api/moviebox-image/cp-poster.jpg?t=${encodeURIComponent(signMediaToken(s))}`;
}

export function rewriteCinePulseMediaUrl(rawUrl, kind = "stream", filename = "") {
  const s = String(rawUrl || "").trim();
  if (!s) return "";

  if (s.startsWith("/api/mb-stream.mp4") || s.startsWith("/api/cinepulse-media")) {
    const qIdx = s.indexOf("?");
    const cleanQ = qIdx >= 0 ? sanitizeCinePulseSearchParams(s.slice(qIdx)) : "";
    return `/api/cinepulse-media${cleanQ}`;
  }
  if (s.startsWith("/api/")) {
    return s;
  }
  if (!isSafeExternalHttp(s)) return "";

  try {
    const parsed = new URL(s);
    if (parsed.pathname === "/api/mb-stream.mp4") {
      return `/api/cinepulse-media${sanitizeCinePulseSearchParams(parsed.search)}`;
    }
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
  } catch {}

  if (kind === "subtitle") {
    return `/api/moviebox-subtitle/cp-sub.vtt?vtt=1&t=${encodeURIComponent(signMediaToken(s))}`;
  }
  if (kind === "hls" || /\.m3u8(?:$|[?#])/i.test(s) || /\/(?:hls|m)\//i.test(s)) {
    return `/api/mlbd-hls.m3u8?t=${encodeURIComponent(signMediaToken(s))}`;
  }
  const qs = new URLSearchParams({ t: signMediaToken(s) });
  if (filename) qs.set("filename", filename);
  return `/api/mlbd-stream.mp4?${qs.toString()}`;
}

function isMlbdLikeItem(item) {
  const p = String(item?.path || item?.detailPath || "");
  return item?.source === "movielinkbd" || /^\/(?:mlbd\/|movie\/|series\/|drama\/|anime\/|download18plus\/)/i.test(p);
}

function extractImageUrl(val) {
  if (!val) return "";
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val)) return extractImageUrl(val[0]);
  if (typeof val === "object") {
    return extractImageUrl(
      val.url ||
      val.src ||
      val.imageUrl ||
      val.image_url ||
      val.original ||
      val.large ||
      val.medium ||
      val.thumbnail ||
      val.path
    );
  }
  return "";
}

function pickPreferredImageCandidate(raw, keys) {
  let firstApiPath = "";
  for (const key of keys) {
    const candidate = extractImageUrl(raw?.[key]);
    if (!candidate) continue;
    if (isSafeExternalHttp(candidate)) {
      return { external: candidate, apiPath: firstApiPath };
    }
    if (!firstApiPath && candidate.startsWith("/api/")) {
      firstApiPath = candidate;
    }
  }
  return { external: "", apiPath: firstApiPath };
}

const ITEM_POSTER_KEYS = [
  "poster",
  "posterUrl",
  "poster_url",
  "cover",
  "coverUrl",
  "coverImage",
  "cover_image",
  "verticalPoster",
  "horizontalCover",
  "previewImage",
  "preview_image",
  "bannerImage",
  "banner_image",
  "image",
  "imageUrl",
  "image_url",
  "thumbnail",
  "thumbnailUrl",
  "thumbnail_url",
  "pic",
  "img",
  "stills",
  "rawPoster"
];

const ITEM_PREVIEW_KEYS = [
  "previewImage",
  "preview_image",
  "bannerImage",
  "banner_image",
  "horizontalCover",
  "cover",
  "coverUrl",
  "coverImage",
  "cover_image",
  "poster",
  "posterUrl",
  "poster_url",
  "rawPoster"
];

export function normalizeCinePulseItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawPath = String(raw.path || "").trim();
  const detailPath = String(raw.detailPath || "").trim();
  const subjectId = String(raw.subjectId || raw.id || "").replace(/^mb_/i, "").trim();
  const isMlbd = isMlbdLikeItem(raw);
  const pathVal = rawPath || (!isMlbd && subjectId && detailPath ? `/mb/${subjectId}/${detailPath}` : detailPath);
  const pickedPoster = pickPreferredImageCandidate(raw, ITEM_POSTER_KEYS);
  const pickedPreview = pickPreferredImageCandidate(raw, ITEM_PREVIEW_KEYS);
  const externalPoster = pickedPoster.external || pickedPreview.external;
  const poster = proxyCinePulseImageUrl(externalPoster) || pickedPoster.apiPath || pickedPreview.apiPath || "";
  const previewSource = pickedPreview.external || externalPoster;
  const previewImage = proxyCinePulseImageUrl(previewSource) || pickedPreview.apiPath || poster || "";
  const isSeries = Boolean(
    raw.isSeries ||
    raw.type === "series" ||
    raw.subjectType === 2 ||
    /^\/(?:mlbd\/)?(?:series|drama)\//i.test(pathVal)
  );
  const isAnime = Boolean(
    raw.isAnime ||
    raw.type === "anime" ||
    raw.subjectType === 6 ||
    /^\/(?:mlbd\/)?anime\//i.test(pathVal)
  );
  const yearMatch = String(raw.year || raw.releaseDate || "").match(/\b(19\d\d|20\d\d)\b/);
  const genreStr = Array.isArray(raw.genres) ? raw.genres.join(", ") : String(raw.genre || raw.sportGenre || "");

  const normalized = {
    ...raw,
    id: String(raw.id || subjectId || pathVal || raw.title || ""),
    ...(subjectId && !isMlbd ? { subjectId } : {}),
    ...(detailPath ? { detailPath } : {}),
    path: pathVal,
    title: String(raw.title || raw.name || "Untitled"),
    year: yearMatch ? yearMatch[1] : "",
    rating: String(raw.rating || raw.imdbRatingValue || ""),
    country: String(raw.country || raw.countryName || ""),
    genre: genreStr,
    poster,
    ...(externalPoster ? { rawPoster: externalPoster } : {}),
    previewImage,
    isSeries,
    isMovie: !isSeries,
    isAnime,
    type: isAnime ? "anime" : isSeries ? "series" : "movie",
    typeBadge: raw.typeBadge || (isAnime ? "Anime" : isSeries ? "Series" : "Movie"),
    source: raw.source || (isMlbd ? "movielinkbd" : "moviebox")
  };

  if (isMlbd && pathVal) {
    normalized.path = pathVal;
    normalized.detailsEndpoint = `/api/details?path=${encodeURIComponent(pathVal)}`;
  } else if (pathVal) {
    normalized.detailsEndpoint = `/api/movie-api/details?path=${encodeURIComponent(pathVal)}`;
  }
  return normalized;
}

export function normalizeCinePulseReelItem(raw) {
  const base = normalizeCinePulseItem(raw);
  if (!base) return null;
  const rawVideo = String(raw.videoUrl || raw.url || "").trim();
  const proxyVideo = rawVideo && isSafeExternalHttp(rawVideo)
    ? `/api/cinepulse-media?mb=${encodeURIComponent(signMediaToken(rawVideo))}`
    : "";
  return {
    ...base,
    reelType: String(raw.reelType || raw.type || "trailer").toLowerCase(),
    playUrl: proxyVideo || raw.proxyUrl || rawVideo || "",
    directVideoUrl: rawVideo,
    durationSec: Number(raw.durationSec || raw.duration || 0) || 0,
    width: Number(raw.width || 0) || 0,
    height: Number(raw.height || 0) || 0
  };
}

export function normalizeCinePulseSources(sources = [], title = "") {
  return (Array.isArray(sources) ? sources : [])
    .map(s => {
      if (!s || typeof s !== "object") return null;
      const rawUrl = String(
        s.url ||
        s.src ||
        s.downloadUrl ||
        s.download_url ||
        s.fileUrl ||
        s.file_url ||
        s.link ||
        s.proxyUrl ||
        s.proxy_url ||
        ""
      ).trim();
      if (!rawUrl) return null;
      const isHls = /hls|mpegurl/i.test(String(s.format || s.mime || s.type || "")) || /\.m3u8(?:$|[?#])/i.test(rawUrl);
      const url = rewriteCinePulseMediaUrl(rawUrl, isHls ? "hls" : "stream", title ? `${title}.mp4` : "");
      if (!url) return null;

      const clean = { ...s };
      delete clean.downloadUrl;
      delete clean.download_url;
      delete clean.directUrl;
      delete clean.fileUrl;
      delete clean.file_url;
      delete clean.link;
      delete clean.src;
      delete clean.proxy_url;

      return {
        ...clean,
        url,
        ...(url.startsWith("/api/") ? { proxyUrl: url, directPlayback: false, directAttachment: false } : {}),
        format: s.format || (isHls ? "HLS" : "MP4"),
        mime: s.mime || (isHls ? "application/vnd.apple.mpegurl" : "video/mp4"),
        quality: String(s.quality || s.resolutions || s.label || "720p")
      };
    })
    .filter(Boolean);
}

export function normalizeCinePulseDownloadButtons(buttons = [], title = "") {
  return (Array.isArray(buttons) ? buttons : [])
    .map(b => {
      if (!b || typeof b !== "object") return null;
      const rawUrl = String(b.downloadUrl || b.download_url || b.url || b.link || b.fileUrl || "").trim();
      if (!rawUrl) return null;
      const clean = { ...b };
      delete clean.downloadUrl;
      delete clean.download_url;
      delete clean.directUrl;
      delete clean.link;
      delete clean.fileUrl;

      if (isCinePulseStreamUrl(rawUrl) || /[?&](?:api_key|apikey)=/i.test(rawUrl)) {
        const isHls = /hls|mpegurl|\.m3u8(?:$|[?#])/i.test(`${b.type || ""} ${b.format || ""} ${rawUrl}`);
        const rewritten = rewriteCinePulseMediaUrl(rawUrl, isHls ? "hls" : "stream", title ? `${title}.mp4` : "");
        if (!rewritten) return null;
        return {
          ...clean,
          url: rewritten,
          proxyUrl: rewritten,
          directPlayback: false,
          directAttachment: false,
          type: b.type === "gateway" ? "mp4" : (b.type || "mp4")
        };
      }
      return { ...clean, url: rawUrl };
    })
    .filter(Boolean);
}

export function normalizeCinePulseSubtitles(subtitles = []) {
  return (Array.isArray(subtitles) ? subtitles : [])
    .map(sub => {
      if (!sub || typeof sub !== "object") return null;
      const rawUrl = sub.url || sub.src || "";
      const url = rewriteCinePulseMediaUrl(rawUrl, "subtitle");
      if (!url) return null;
      return {
        ...sub,
        label: sub.label || sub.lanName || sub.language || sub.lang || "Subtitle",
        language: String(sub.language || sub.lan || sub.lang || "und"),
        url
      };
    })
    .filter(Boolean);
}

export function normalizeCinePulseDetail(rawDetail, fallbackPath = "") {
  if (!rawDetail || typeof rawDetail !== "object") return null;
  const title = String(rawDetail.title || rawDetail.name || "Untitled");
  const pickedPoster = pickPreferredImageCandidate(rawDetail, ITEM_POSTER_KEYS);
  const pickedPreview = pickPreferredImageCandidate(rawDetail, ITEM_PREVIEW_KEYS);
  const externalPoster = pickedPoster.external || pickedPreview.external;
  const poster = proxyCinePulseImageUrl(externalPoster) || pickedPoster.apiPath || pickedPreview.apiPath || "";
  const episodes = (Array.isArray(rawDetail.episodes) ? rawDetail.episodes : []).map((ep, idx) => ({
    ...ep,
    label: ep?.label || `Episode ${ep?.episodeNumber || ep?.ep || idx + 1}`,
    number: Number(ep?.number || ep?.episodeNumber || ep?.ep || idx + 1),
    episodeNumber: Number(ep?.episodeNumber || ep?.ep || ep?.number || idx + 1),
    seasonNumber: Number(ep?.seasonNumber ?? ep?.se ?? 0),
    se: Number(ep?.se ?? ep?.seasonNumber ?? 0),
    ep: Number(ep?.ep ?? ep?.episodeNumber ?? ep?.number ?? idx + 1),
    sources: normalizeCinePulseSources(ep?.sources, title),
    subtitles: normalizeCinePulseSubtitles(ep?.subtitles),
    audioTracks: Array.isArray(ep?.audioTracks) ? ep.audioTracks : [],
    downloadButtons: normalizeCinePulseDownloadButtons(ep?.downloadButtons, title)
  }));
  const topSources = normalizeCinePulseSources(rawDetail.sources, title);
  const topSubs = normalizeCinePulseSubtitles(rawDetail.subtitles);
  const topButtons = normalizeCinePulseDownloadButtons(rawDetail.downloadButtons, title);
  const hasResource = Boolean(
    rawDetail.hasResource ||
    topSources.length > 0 ||
    episodes.some(e => e.sources.length > 0 || e.downloadButtons.length > 0)
  );

  return {
    ...rawDetail,
    title,
    path: rawDetail.path || fallbackPath || rawDetail.detailPath || "",
    poster: poster || rawDetail.poster || "",
    ...(externalPoster ? { rawPoster: externalPoster } : {}),
    sources: topSources,
    subtitles: topSubs,
    downloadButtons: topButtons,
    episodes,
    totalEpisodes: rawDetail.totalEpisodes || episodes.length || 1,
    hasResource
  };
}

export function normalizeCinePulsePayload(route, payload) {
  if (!payload || typeof payload !== "object") return payload;
  const out = { ...payload };

  if (route === "reels") {
    if (Array.isArray(out.items)) out.items = out.items.map(normalizeCinePulseReelItem).filter(Boolean);
    if (Array.isArray(out.trailers)) out.trailers = out.trailers.map(normalizeCinePulseReelItem).filter(Boolean);
    if (Array.isArray(out.shorttv)) out.shorttv = out.shorttv.map(normalizeCinePulseReelItem).filter(Boolean);
    return out;
  }

  if (route === "sports/matches" && !Array.isArray(out.channels)) {
    const rawList = Array.isArray(out.data?.list) ? out.data.list : (Array.isArray(out.matches) ? out.matches : []);
    if (rawList.length) {
      out.channels = rawList.map(m => {
        const t1 = m.team1 || {};
        const t2 = m.team2 || {};
        const isLive = Boolean(m.live || m.status === "MatchIng" || m.status === "Live" || Number(m.statusLive) === 2);
        const rawPlayPath = String(m.playPath || m.streamUrl || m.url || "").trim();
        const proxiedPlayPath = rawPlayPath && /^https?:\/\//i.test(rawPlayPath)
          ? (/aisports\.mobi/i.test(rawPlayPath)
              ? `/api/sports-hls/live.m3u8?t=${encodeURIComponent(signMediaToken(rawPlayPath))}`
              : `/api/mlbd-hls.m3u8?t=${encodeURIComponent(signMediaToken(rawPlayPath))}`)
          : rawPlayPath;
        const t1Avatar = t1.avatar ? proxyCinePulseImageUrl(t1.avatar) : "";
        const t2Avatar = t2.avatar ? proxyCinePulseImageUrl(t2.avatar) : "";
        return {
          id: String(m.id || ""),
          name: `${t1.name || m.team1Name || "Team 1"} vs ${t2.name || m.team2Name || "Team 2"}`,
          title: `${t1.name || m.team1Name || "Team 1"} vs ${t2.name || m.team2Name || "Team 2"}`,
          team1Name: t1.name || m.team1Name || "Team 1",
          team2Name: t2.name || m.team2Name || "Team 2",
          team1Score: t1.score !== undefined ? String(t1.score) : "",
          team2Score: t2.score !== undefined ? String(t2.score) : "",
          team1Logo: t1Avatar,
          team2Logo: t2Avatar,
          logo: t1Avatar || t2Avatar,
          team1: { ...t1, avatar: t1Avatar },
          team2: { ...t2, avatar: t2Avatar },
          league: String(m.league || m.matchRound || "Live Sports"),
          leagueName: String(m.league || m.matchRound || "Live Sports"),
          leagueId: String(m.leagueId || ""),
          sport: String(m.type || t1.type || "sports"),
          status: String(m.status || ""),
          timeDesc: String(m.timeDesc || ""),
          startTime: Number(m.startTime || 0),
          live: isLive,
          quality: isLive ? (proxiedPlayPath ? "LIVE HD" : "● LIVE") : (m.timeDesc || "MATCH"),
          streamUrl: proxiedPlayPath,
          playUrl: proxiedPlayPath,
          url: proxiedPlayPath,
          playPath: proxiedPlayPath,
          playSource: Array.isArray(m.playSource) ? m.playSource : []
        };
      });
      out.ok = true;
    }
  }

  if (Array.isArray(out.items)) {
    out.items = out.items.map(normalizeCinePulseItem).filter(Boolean);
  }
  if (Array.isArray(out.trending)) {
    out.trending = out.trending.map(normalizeCinePulseItem).filter(Boolean);
  }
  if (Array.isArray(out.banners)) {
    out.banners = out.banners.map(normalizeCinePulseItem).filter(Boolean);
  }
  if (Array.isArray(out.sections)) {
    out.sections = out.sections
      .map(sec => ({
        ...sec,
        items: (Array.isArray(sec?.items) ? sec.items : []).map(normalizeCinePulseItem).filter(Boolean)
      }))
      .filter(sec => sec.items.length > 0);
  }
  if (Array.isArray(out.mlbdSections)) {
    out.mlbdSections = out.mlbdSections
      .map(sec => ({
        ...sec,
        items: (Array.isArray(sec?.items) ? sec.items : []).map(normalizeCinePulseItem).filter(Boolean)
      }))
      .filter(sec => sec.items.length > 0);
  }

  if (out.moviebox && typeof out.moviebox === "object") {
    const mb = { ...out.moviebox };
    if (Array.isArray(mb.items)) mb.items = mb.items.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(mb.heroSlideshow)) mb.heroSlideshow = mb.heroSlideshow.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(mb.trending)) mb.trending = mb.trending.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(mb.sections)) {
      mb.sections = mb.sections.map(sec => ({
        ...sec,
        items: (Array.isArray(sec?.items) ? sec.items : []).map(normalizeCinePulseItem).filter(Boolean)
      }));
    }
    if (Array.isArray(mb.shelves)) {
      mb.shelves = mb.shelves.map(sec => ({
        ...sec,
        items: (Array.isArray(sec?.items) ? sec.items : []).map(normalizeCinePulseItem).filter(Boolean)
      }));
    }
    out.moviebox = mb;
  }

  if (out.movielinkbd && typeof out.movielinkbd === "object") {
    const ml = { ...out.movielinkbd };
    if (Array.isArray(ml.items)) ml.items = ml.items.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(ml.latestUploads)) ml.latestUploads = ml.latestUploads.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(ml.bangla)) ml.bangla = ml.bangla.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(ml.bollywood)) ml.bollywood = ml.bollywood.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(ml.south)) ml.south = ml.south.map(normalizeCinePulseItem).filter(Boolean);
    if (Array.isArray(ml.sections)) {
      ml.sections = ml.sections.map(sec => ({
        ...sec,
        items: (Array.isArray(sec?.items) ? sec.items : []).map(normalizeCinePulseItem).filter(Boolean)
      }));
    }
    out.movielinkbd = ml;
  }

  if ((route === "updates-24h" || route === "catalog" || route === "search") && !Array.isArray(out.items)) {
    const combined = [
      ...(Array.isArray(out.movielinkbd?.items) ? out.movielinkbd.items : []),
      ...(Array.isArray(out.moviebox?.items) ? out.moviebox.items : [])
    ];
    if (combined.length) out.items = combined;
  }

  if ((route === "ranking" || route === "filter" || route === "upcoming") && !Array.isArray(out.items)) {
    const rawList =
      (Array.isArray(out.data?.subjectList) && out.data.subjectList) ||
      (Array.isArray(out.data?.items) && out.data.items) ||
      (Array.isArray(out.data?.subjectList?.items) && out.data.subjectList.items) ||
      (Array.isArray(out.data?.subjects) && out.data.subjects) ||
      [];
    out.items = rawList.map(normalizeCinePulseItem).filter(Boolean);
    if (out.data?.title && !out.title) out.title = out.data.title;
    const pager = out.data?.pager || out.data?.subjectList?.pager;
    if (pager) {
      out.hasMore = Boolean(pager.hasMore);
      out.totalCount = Number(pager.totalCount || out.items.length || 0);
      if (pager.perPage) out.perPage = Number(pager.perPage);
    }
  }

  if (out.detail && typeof out.detail === "object") {
    out.detail = normalizeCinePulseDetail(out.detail);
  }
  if (route === "stream" || Array.isArray(out.sources) || (out.stream && typeof out.stream === "object")) {
    const title = out.title || "";
    const normSources = normalizeCinePulseSources(out.sources || out.stream?.sources, title);
    const normSubs = normalizeCinePulseSubtitles(out.subtitles || out.stream?.subtitles);
    out.sources = normSources;
    out.subtitles = normSubs;
    if (Array.isArray(out.downloadButtons)) {
      out.downloadButtons = normalizeCinePulseDownloadButtons(out.downloadButtons, title);
    }
    if (out.stream && typeof out.stream === "object") {
      out.stream = {
        ...out.stream,
        sources: normSources,
        subtitles: normSubs,
        ...(Array.isArray(out.stream.downloadButtons)
          ? { downloadButtons: normalizeCinePulseDownloadButtons(out.stream.downloadButtons, title) }
          : {}),
        hasResource: Boolean(out.stream.hasResource || normSources.length > 0)
      };
    }
  }
  return out;
}

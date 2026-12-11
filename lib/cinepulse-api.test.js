import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildCinePulseUpstreamUrl,
  getCinePulseUpstream,
  loadDotEnvIfPresent,
  normalizeCinePulseDetail,
  normalizeCinePulseItem,
  normalizeCinePulsePayload,
  normalizeCinePulseRoute,
  rewriteCinePulseMediaUrl
} from "./cinepulse-api.js";
import {
  MLBD_HEALTH_CHECKS,
  evaluateMlbdHealthHtml,
  extractCardsFromHtml,
  fetchLiveCatalogShelves,
  getMlbdHomeFeed,
  isMlbdLatestPath,
  isMlbdTrendingPath,
  mapCategoryToMlbdComUrls,
  matchesMlbdCategoryItem,
  orderMlbdTrendingItems,
  resolveMlbdUpstreamCatalogPath
} from "../movielinkbd-api.js";
import {
  applyDirectSourceMetadata,
  isDirectMediaResponseSafe,
  isDirectPublicImageCdn,
  isKnownProtectedMediaHost
} from "./media-delivery.js";

test("normalizeCinePulseRoute validates allowed allstreamingbd routes", () => {
  assert.equal(normalizeCinePulseRoute("home"), "home");
  assert.equal(normalizeCinePulseRoute("/v1/catalog/"), "catalog");
  assert.equal(normalizeCinePulseRoute("sports/matches"), "sports/matches");
  assert.equal(normalizeCinePulseRoute("updates-24h"), "updates-24h");
  assert.equal(normalizeCinePulseRoute("unknown-secret"), "");
});

test("buildCinePulseUpstreamUrl defaults source=all on discovery routes and preserves explicit source", () => {
  const prevUrl = process.env.CINEPULSE_API_URL;
  process.env.CINEPULSE_API_URL = "https://api.example.com";
  try {
    const homeUrl = buildCinePulseUpstreamUrl("home", {});
    assert.equal(homeUrl.origin, getCinePulseUpstream());
    assert.equal(homeUrl.pathname, "/api/v1/home");
    assert.equal(homeUrl.searchParams.get("source"), "all");
    assert.equal(homeUrl.searchParams.get("lang"), "en");

    const mlbdCat = buildCinePulseUpstreamUrl("catalog", { source: "movielinkbd", category: "/language/bangla", page: "2" });
    assert.equal(mlbdCat.searchParams.get("source"), "movielinkbd");
    assert.equal(mlbdCat.searchParams.get("category"), "/language/bangla");
    assert.equal(mlbdCat.searchParams.get("page"), "2");

    const streamUrl = buildCinePulseUpstreamUrl("stream", { path: "/movie/test-2026" });
    assert.equal(streamUrl.searchParams.get("source"), null);
  } finally {
    if (prevUrl === undefined) delete process.env.CINEPULSE_API_URL;
    else process.env.CINEPULSE_API_URL = prevUrl;
  }
});

test("rewriteCinePulseMediaUrl maps CinePulse tokens, strips api_key params, and proxies external URLs", () => {
  assert.equal(
    rewriteCinePulseMediaUrl("/api/mb-stream.mp4?t=cp1abc12345"),
    "/api/cinepulse-media?t=cp1abc12345"
  );
  assert.equal(
    rewriteCinePulseMediaUrl("https://api.example.com/api/mb-stream.mp4?t=cp1xyz999&api_key=dummy_key_for_unit_test_only"),
    "/api/cinepulse-media?t=cp1xyz999"
  );
  assert.equal(
    rewriteCinePulseMediaUrl("/api/cinepulse-media?t=cp1xyz999&api_key=dummy_key_for_unit_test_only&download=1"),
    "/api/cinepulse-media?t=cp1xyz999&download=1"
  );
  const hls = rewriteCinePulseMediaUrl("https://cdn.example.com/live/master.m3u8", "hls");
  assert.match(hls, /^\/api\/mlbd-hls\.m3u8\?t=/);
  const sub = rewriteCinePulseMediaUrl("https://cdn.example.com/sub.srt", "subtitle");
  assert.match(sub, /^\/api\/moviebox-subtitle\/cp-sub\.vtt\?vtt=1&t=/);
});

test("normalizeCinePulseItem and normalizeCinePulsePayload preserve movielinkbd paths, proxy posters, and strip raw upstream/api_key download URLs", () => {
  const item = normalizeCinePulseItem({
    title: "Premik Premika aar Petnee (2026)",
    path: "/series/premik-premika-aar-petnee-2026",
    poster: "https://img.movielinkapp.com/p/123.jpg",
    year: "2026"
  });
  assert.equal(item.source, "movielinkbd");
  assert.equal(item.isSeries, true);
  assert.match(item.poster, /^\/api\/moviebox-image\/cp-poster\.jpg\?t=/);
  assert.equal(item.detailsEndpoint, "/api/details?path=%2Fseries%2Fpremik-premika-aar-petnee-2026");

  const detail = normalizeCinePulseDetail({
    title: "Demo Movie",
    poster: "https://cdn.example.com/poster.jpg",
    sources: [{
      url: "https://api.example.com/api/mb-stream.mp4?t=cp1detailTok123&api_key=dummy_key_for_unit_test_only",
      downloadUrl: "https://api.example.com/api/mb-stream.mp4?t=cp1detailTok123&api_key=dummy_key_for_unit_test_only",
      directUrl: "https://api.example.com/api/mb-stream.mp4?t=cp1detailTok123&api_key=dummy_key_for_unit_test_only",
      directPlayback: true,
      directAttachment: true,
      quality: "1080p"
    }],
    downloadButtons: [{
      url: "https://api.example.com/api/mb-stream.mp4?t=cp1btnTok456&api_key=dummy_key_for_unit_test_only",
      downloadUrl: "https://api.example.com/api/mb-stream.mp4?t=cp1btnTok456&api_key=dummy_key_for_unit_test_only",
      quality: "720p"
    }],
    subtitles: [{ url: "https://cdn.example.com/en.srt", label: "English" }]
  }, "/movie/demo-movie-2026");
  assert.equal(detail.hasResource, true);
  assert.equal(detail.sources[0].url, "/api/cinepulse-media?t=cp1detailTok123");
  assert.equal(detail.sources[0].proxyUrl, "/api/cinepulse-media?t=cp1detailTok123");
  assert.equal(detail.sources[0].downloadUrl, undefined);
  assert.equal(detail.sources[0].directUrl, undefined);
  assert.equal(detail.sources[0].directPlayback, false);
  assert.equal(detail.sources[0].directAttachment, false);
  assert.equal(detail.downloadButtons[0].url, "/api/cinepulse-media?t=cp1btnTok456");
  assert.equal(detail.downloadButtons[0].downloadUrl, undefined);
  assert.match(detail.subtitles[0].url, /^\/api\/moviebox-subtitle\/cp-sub\.vtt\?vtt=1&t=/);

  const payload = normalizeCinePulsePayload("stream", {
    ok: true,
    sources: [{
      url: "https://api.example.com/api/mb-stream.mp4?t=cp1tok123456&api_key=dummy_key_for_unit_test_only",
      downloadUrl: "https://api.example.com/api/mb-stream.mp4?t=cp1tok123456&api_key=dummy_key_for_unit_test_only",
      quality: "720p"
    }],
    downloadButtons: [{
      downloadUrl: "https://api.example.com/api/mb-stream.mp4?t=cp1tok123456&api_key=dummy_key_for_unit_test_only",
      quality: "720p"
    }]
  });
  const serialized = JSON.stringify(payload);
  assert.equal(payload.sources[0].url, "/api/cinepulse-media?t=cp1tok123456");
  assert.equal(payload.downloadButtons[0].url, "/api/cinepulse-media?t=cp1tok123456");
  assert.equal(serialized.includes("api.example.com"), false);
  assert.equal(serialized.includes("api_key="), false);
});

test("loadDotEnvIfPresent loads unset env vars without overwriting existing process.env", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cp-env-"));
  const envFile = path.join(tmpDir, ".env");
  fs.writeFileSync(envFile, '# comment\nTEST_CP_KEY="secret-value-1"\nTEST_CP_EXISTING="should-not-overwrite"\n');
  const prevA = process.env.TEST_CP_KEY;
  const prevB = process.env.TEST_CP_EXISTING;
  delete process.env.TEST_CP_KEY;
  process.env.TEST_CP_EXISTING = "already-set";

  try {
    assert.equal(loadDotEnvIfPresent(envFile), true);
    assert.equal(process.env.TEST_CP_KEY, "secret-value-1");
    assert.equal(process.env.TEST_CP_EXISTING, "already-set");
  } finally {
    if (prevA === undefined) delete process.env.TEST_CP_KEY;
    else process.env.TEST_CP_KEY = prevA;
    if (prevB === undefined) delete process.env.TEST_CP_EXISTING;
    else process.env.TEST_CP_EXISTING = prevB;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("mapCategoryToMlbdComUrls maps superhero, sports, and language categories cleanly", () => {
  assert.deepEqual(mapCategoryToMlbdComUrls("/collection/mcu-marvel-cinematic-universe"), ["/browse/genre-superhero"]);
  assert.deepEqual(mapCategoryToMlbdComUrls("/category/wwe"), ["/browse/genre-sports"]);
  assert.deepEqual(mapCategoryToMlbdComUrls("/language/bangla"), ["/browse/bangla", "/browse/bangla-dubbed"]);
});

test("matchesMlbdCategoryItem prevents unrelated anime/series leaks into MCU and WWE", () => {
  const animeItem = { title: "Fool Night (2026)", isSeries: true, isAnime: true, language: "Japanese" };
  const marvelItem = { title: "Captain America: Brave New World (2025)", isMovie: true, language: "English" };
  const wweItem = { title: "WWE WrestleMania 42 (2026)", isMovie: true, language: "English" };
  const banglaItem = { title: "Premik Premika aar Petnee (2026)", isSeries: true, language: "Bangla" };

  assert.equal(matchesMlbdCategoryItem(animeItem, "/collection/mcu-marvel-cinematic-universe"), false);
  assert.equal(matchesMlbdCategoryItem(marvelItem, "/collection/mcu-marvel-cinematic-universe"), true);
  assert.equal(matchesMlbdCategoryItem(animeItem, "/category/wwe"), false);
  assert.equal(matchesMlbdCategoryItem(wweItem, "/category/wwe"), true);
  assert.equal(matchesMlbdCategoryItem(banglaItem, "/language/bangla"), true);
  assert.equal(matchesMlbdCategoryItem(animeItem, "/language/bangla"), false);

  const hindiMovie = { title: "April X (2026) Hindi ORG", isSeries: false, isHindiDubbed: true, language: "Hindi" };
  const knightAnime = { title: "The Seven Knights of the Marronnier Kingdom (2026)", isSeries: true, isAnime: true };
  const banglaHorrorMovie = { title: "Bhooth Bangla (2026)", isSeries: false, language: "Hindi" };
  const banglaDubbedMovie = { title: "Pushpa 2 (2024) Bangla Dubbed", isSeries: false, language: "Bangla Dubbed" };
  const indianSeries = { title: "Mirzapur (2024) Hindi Original", isSeries: true, language: "Hindi Original" };

  assert.equal(matchesMlbdCategoryItem(hindiMovie, "/collection/best-bangla-dubbed-movies"), false);
  assert.equal(matchesMlbdCategoryItem(banglaDubbedMovie, "/collection/best-bangla-dubbed-movies"), true);
  assert.equal(matchesMlbdCategoryItem(knightAnime, "/collection/horror-night"), false);
  assert.equal(matchesMlbdCategoryItem(banglaHorrorMovie, "/collection/bangla-web-series"), false);
  assert.equal(matchesMlbdCategoryItem(banglaItem, "/collection/bangla-web-series"), true);
  assert.equal(matchesMlbdCategoryItem(animeItem, "/indian-series"), false);
  assert.equal(matchesMlbdCategoryItem(indianSeries, "/indian-series"), true);
});

test("MLBD_HEALTH_CHECKS requires /, /new, and /mostwatch/7d and evaluateMlbdHealthHtml excludes portals and redirects", () => {
  assert.deepEqual(
    MLBD_HEALTH_CHECKS.map(c => c.path),
    ["/", "/new", "/mostwatch/7d"]
  );

  const liveCardHtml = `
    <html><body>
      <div class="movie-card">
        <a href="/movie/test-live-movie-2026" class="title">Test Live Movie (2026)</a>
        <img data-src="https://img.movielinkapp.com/p/test.jpg" alt="Test Live Movie" />
        <span class="quality">1080p</span>
      </div>
    </body></html>
  `;

  for (const path of ["/", "/new", "/mostwatch/7d"]) {
    const res = evaluateMlbdHealthHtml({
      path,
      status: 200,
      ok: true,
      text: liveCardHtml,
      finalUrl: `https://rnztvk.movielinkbd.de${path}`,
      finalOrigin: "https://rnztvk.movielinkbd.de",
      baseUrl: "https://rnztvk.movielinkbd.de"
    });
    assert.equal(res.live, true);
    assert.equal(res.ok, true);
    assert.equal(res.fromArchive, false);
    assert.equal(res.cardCount, 1);
    assert.equal(res.reason, "ok");
  }

  const portalHtml = `<html><head><title>MovieLinkBD.com — Official</title></head><body>${"x".repeat(2000)}</body></html>`;
  const portalRes = evaluateMlbdHealthHtml({
    path: "/",
    status: 200,
    ok: true,
    text: portalHtml,
    finalUrl: "https://movielinkbd.com/",
    baseUrl: "https://movielinkbd.com"
  });
  assert.equal(portalRes.live, false);
  assert.equal(portalRes.ok, false);
  assert.equal(portalRes.cardCount, 0);
  assert.equal(portalRes.reason, "portal_landing");

  const collapsedRedirect = evaluateMlbdHealthHtml({
    path: "/new",
    status: 200,
    ok: true,
    text: liveCardHtml,
    finalUrl: "https://movielinkbd.com/",
    baseUrl: "https://movielinkbd.com"
  });
  assert.equal(collapsedRedirect.live, false);
  assert.equal(collapsedRedirect.reason, "redirected_to_home");

  const trapRes = evaluateMlbdHealthHtml({
    path: "/mostwatch/7d",
    status: 302,
    ok: false,
    blockedRedirect: "https://movielinkbd.app/",
    baseUrl: "https://movielinkbd.tv"
  });
  assert.equal(trapRes.live, false);
  assert.equal(trapRes.reason, "trap_redirect");
});

test("Trending /mostwatch/7d routing resolves upstream paths and preserves popularity ranking", () => {
  assert.equal(isMlbdTrendingPath("/mostwatch/7d"), true);
  assert.equal(isMlbdTrendingPath("/mostwatch/7d/page/2/"), true);
  assert.equal(isMlbdTrendingPath("/mostwatch"), true);
  assert.equal(isMlbdTrendingPath("/popular"), true);
  assert.equal(isMlbdTrendingPath("/new"), false);

  assert.equal(resolveMlbdUpstreamCatalogPath({ path: "/mostwatch/7d", page: 1 }), "/mostwatch/7d");
  assert.equal(resolveMlbdUpstreamCatalogPath({ path: "/mostwatch/7d", page: 2 }), "/mostwatch/7d/page/2/");
  assert.equal(resolveMlbdUpstreamCatalogPath({ path: "/popular", page: 1 }), "/mostwatch/7d");
  assert.equal(resolveMlbdUpstreamCatalogPath({ path: "/new", page: 1 }), "/new");

  const sampleHtml = `
    <div class="movie-card">
      <a href="/movie/older-hit-2024" class="title">Older Hit (2024)</a>
      <img data-src="https://img.movielinkapp.com/p/old.jpg" alt="Older Hit" />
      <span class="views-badge-top">188.42K</span>
    </div>
    <div class="movie-card">
      <a href="/series/bigg-boss-2026" class="title">Bigg Boss (2026) S20</a>
      <img data-src="https://img.movielinkapp.com/p/bb.jpg" alt="Bigg Boss" />
      <span class="views-badge-top">2.02M</span>
    </div>
  `;
  const parsed = extractCardsFromHtml(sampleHtml, "https://rnztvk.movielinkbd.de", {
    skipArchiveUpsert: true,
    skipRegistry: true
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].viewsText, "188.42K");
  assert.equal(parsed[0].views, 188420);
  assert.equal(parsed[0].fromArchive, false);
  assert.equal(parsed[1].viewsText, "2.02M");
  assert.equal(parsed[1].views, 2020000);
  assert.equal(parsed[1].fromArchive, false);

  const ordered = orderMlbdTrendingItems(parsed);
  assert.deepEqual(ordered.map(x => x.path), ["/series/bigg-boss-2026", "/movie/older-hit-2024"]);
});

test("Latest /new route resolves strictly to /new and never maps /new or /mostwatch/7d to homepage /", () => {
  assert.equal(isMlbdLatestPath("/new"), true);
  assert.equal(isMlbdLatestPath("/new/page/3/"), true);
  assert.equal(isMlbdLatestPath("/latest"), true);
  assert.equal(isMlbdLatestPath("/"), false);
  assert.equal(isMlbdLatestPath("/mostwatch/7d"), false);

  assert.equal(resolveMlbdUpstreamCatalogPath({ path: "/new", page: 1 }), "/new");
  assert.equal(resolveMlbdUpstreamCatalogPath({ path: "/new", page: 2 }), "/new/page/2/");
  assert.equal(resolveMlbdUpstreamCatalogPath({ path: "/latest", page: 1 }), "/new");

  assert.deepEqual(mapCategoryToMlbdComUrls("/new"), []);
  assert.deepEqual(mapCategoryToMlbdComUrls("/latest"), []);
  assert.deepEqual(mapCategoryToMlbdComUrls("/mostwatch/7d"), []);
  assert.deepEqual(mapCategoryToMlbdComUrls("/popular"), []);
});

test("media-delivery keeps protected CDNs proxied and serves verified MP4 CDNs directly with proxyUrl fallback", () => {
  assert.equal(isDirectPublicImageCdn("https://image.tmdb.org/t/p/w500/abc.jpg"), true);
  assert.equal(isDirectPublicImageCdn("https://img.movielinkapp.com/p/123.jpg"), true);
  assert.equal(isDirectPublicImageCdn("https://hakunaymatata.com/private/img.jpg"), false);

  assert.equal(isKnownProtectedMediaHost("https://mlbd-hls.fsldownload-worker.workers.dev/seg.m3u8"), true);
  assert.equal(isKnownProtectedMediaHost("https://bcdnxw.hakunaymatata.com/resource/vid.mp4"), true);
  assert.equal(isKnownProtectedMediaHost("https://fsl-cdn.fsldownload-worker.workers.dev/movie.mp4"), false);

  const directUrl = "https://fsl-cdn.fsldownload-worker.workers.dev/movie.mp4";
  const directSrc = applyDirectSourceMetadata(
    {
      url: "/api/mlbd-stream.mp4?t=abc",
      proxyUrl: "/api/mlbd-stream.mp4?t=abc",
      quality: "1080p",
      format: "MP4"
    },
    directUrl
  );
  assert.equal(directSrc.url, directUrl);
  assert.equal(directSrc.directUrl, directUrl);
  assert.equal(directSrc.proxyUrl, "/api/mlbd-stream.mp4?t=abc");
  assert.equal(directSrc.directPlayback, true);

  const downgradedSrc = applyDirectSourceMetadata(directSrc, directUrl, { directOk: false, directCors: false });
  assert.equal(downgradedSrc.url, "/api/mlbd-stream.mp4?t=abc");
  assert.equal(downgradedSrc.proxyUrl, "/api/mlbd-stream.mp4?t=abc");
  assert.equal(downgradedSrc.directPlayback, false);

  const hlsSrc = applyDirectSourceMetadata(
    {
      url: "/api/mlbd-hls.m3u8?t=xyz",
      proxyUrl: "/api/mlbd-hls.m3u8?t=xyz",
      quality: "720p",
      format: "HLS"
    },
    "https://mlbd-hls.fsldownload-worker.workers.dev/master.m3u8"
  );
  assert.equal(hlsSrc.url, "/api/mlbd-hls.m3u8?t=xyz");
  assert.equal(hlsSrc.directPlayback, false);

  assert.deepEqual(
    isDirectMediaResponseSafe({
      ok: true,
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "accept-ranges": "bytes",
        "content-range": "bytes 0-255/1048576",
        "access-control-allow-origin": "*"
      }
    }),
    { directOk: true, directCors: true, directAttachment: false, contentLength: 1048576 }
  );
  assert.deepEqual(
    isDirectMediaResponseSafe({
      ok: true,
      status: 200,
      headers: {
        "content-type": "image/jpeg"
      }
    }),
    { directOk: false, directCors: false, directAttachment: false, contentLength: 0 }
  );
});

test("getMlbdHomeFeed builds live portal sections without archive mixing when homepage mirrors fail", async () => {
  const makeItem = (slug, title, year = "2026", extra = {}) => ({
    title: `${title} (${year})`,
    path: `/movie/${slug}`,
    poster: `https://img.movielinkapp.com/p/${slug}.jpg`,
    year,
    fromArchive: false,
    ...extra
  });

  const liveByPath = {
    "/type/movies": [
      makeItem("live-movie-1", "Live Movie One", "2026"),
      makeItem("live-movie-2", "Live Movie Two", "2025")
    ],
    "/type/series": [
      makeItem("live-series-1", "Live Series One", "2026", { path: "/series/live-series-1", isSeries: true }),
      makeItem("live-series-2", "Live Series Two", "2026", { path: "/series/live-series-2", isSeries: true })
    ],
    "/anime/": [
      makeItem("live-anime-1", "Live Anime One", "2026", { path: "/anime/live-anime-1", isAnime: true })
    ],
    "/southIndian/": [
      makeItem("live-south-1", "Live South One", "2026")
    ],
    "/genre/animation/": [
      makeItem("live-anim-1", "Live Animation One", "2026")
    ]
  };

  const feed = await getMlbdHomeFeed({
    bypassCache: true,
    pageFetcher: async () => {
      throw new Error("HTTP 403 Cloudflare blocked");
    },
    catalogFetcher: async ({ path: catPath }) => {
      if (catPath === "/new" || catPath === "/mostwatch/7d") {
        return {
          ok: true,
          source: "movielinkbd",
          activeMirror: "https://movielinkbd.com",
          contentSource: "archive",
          isArchiveFallback: true,
          items: [{ title: "Archive Leak (2023)", path: "/movie/archive-leak", fromArchive: true }]
        };
      }
      const items = liveByPath[catPath] || [];
      return {
        ok: true,
        source: "movielinkbd",
        activeMirror: "https://movielinkbd.com",
        contentSource: "portal",
        isArchiveFallback: false,
        items
      };
    }
  });

  assert.equal(feed.ok, true);
  assert.equal(feed.isArchiveFallback, false);
  assert.equal(feed.contentSource, "portal");
  assert.equal(feed.activeMirror, "https://movielinkbd.com");
  assert.equal(feed.diagnostics.usedCatalogBuilder, true);
  assert.equal(feed.diagnostics.strategy, "catalog-shelves");
  assert.equal(feed.diagnostics.fallbackUsed, false);
  assert.equal(feed.diagnostics.latestDerivedFromLiveShelves, true);
  assert.match(feed.diagnostics.homePageError, /403/);

  const sectionIds = feed.sections.map(s => s.id);
  assert.ok(sectionIds.includes("mlbd-latest"));
  assert.ok(sectionIds.includes("mlbd-movies"));
  assert.ok(sectionIds.includes("mlbd-series"));
  assert.ok(sectionIds.includes("mlbd-anime"));
  assert.ok(sectionIds.includes("mlbd-south"));
  assert.ok(feed.latest.length >= 5);

  const allPaths = feed.sections.flatMap(s => s.items.map(i => i.path));
  assert.equal(allPaths.includes("/movie/archive-leak"), false);
  assert.equal(feed.sections.flatMap(s => s.items).some(i => i.fromArchive === true), false);
});

test("fetchLiveCatalogShelves includes Latest and Trending when live mirror catalog routes succeed", async () => {
  const diagnostics = {};
  const result = await fetchLiveCatalogShelves(diagnostics, {
    catalogFetcher: async ({ path: catPath }) => ({
      ok: true,
      activeMirror: "https://rnztvk.movielinkbd.de",
      contentSource: "live",
      isArchiveFallback: false,
      items: [
        {
          title: `Sample ${catPath} (2026)`,
          path: `/movie/sample-${catPath.replace(/[^a-z0-9]+/gi, "-")}`,
          poster: "https://img.movielinkapp.com/p/sample.jpg",
          year: "2026",
          fromArchive: false
        },
        {
          title: "Mixed Archive Item",
          path: "/movie/mixed-archive",
          fromArchive: true
        }
      ]
    })
  });

  assert.equal(result.contentSource, "live");
  assert.equal(result.activeMirror, "https://rnztvk.movielinkbd.de");
  assert.equal(result.latest.length, 1);
  assert.equal(result.trending.length, 1);
  const ids = result.sections.map(s => s.id);
  assert.deepEqual(ids, [
    "mlbd-latest",
    "mlbd-trending",
    "mlbd-movies",
    "mlbd-series",
    "mlbd-anime",
    "mlbd-south",
    "mlbd-anim"
  ]);
  assert.equal(result.sections.flatMap(s => s.items).some(x => x.fromArchive === true), false);
  assert.equal(diagnostics.catalogShelves.length, 7);
  assert.equal(diagnostics.catalogShelves.every(s => s.ok === true && s.itemCount === 1), true);
});

test("getMlbdHomeFeed falls back to archive only when all live catalog shelves fail or return no live items", async () => {
  const prevCinePulseUrl = process.env.CINEPULSE_API_URL;
  const prevAllStreamingUrl = process.env.ALLSTREAMINGBD_API_URL;
  delete process.env.CINEPULSE_API_URL;
  delete process.env.ALLSTREAMINGBD_API_URL;

  try {
    const feed = await getMlbdHomeFeed({
      bypassCache: true,
      pageFetcher: async () => {
        throw new Error("Homepage mirror timeout");
      },
      catalogFetcher: async () => ({
        ok: true,
        activeMirror: "https://movielinkbd.com",
        contentSource: "archive",
        isArchiveFallback: true,
        items: [{ title: "Only Archive Item", path: "/movie/only-archive", fromArchive: true }]
      })
    });

    assert.equal(feed.ok, true);
    assert.equal(feed.isArchiveFallback, true);
    assert.equal(feed.contentSource, "archive");
    assert.equal(feed.diagnostics.strategy, "archive-fallback");
    assert.equal(feed.diagnostics.fallbackUsed, true);
    assert.equal(feed.diagnostics.liveFeedEmptyReason, "no_live_sections_or_items");
    assert.ok(Array.isArray(feed.sections) && feed.sections.length > 0);
  } finally {
    if (prevCinePulseUrl !== undefined) process.env.CINEPULSE_API_URL = prevCinePulseUrl;
    if (prevAllStreamingUrl !== undefined) process.env.ALLSTREAMINGBD_API_URL = prevAllStreamingUrl;
  }
});

test("normalizeCinePulseItem extracts expanded poster fields and re-signs external rawPoster over upstream /api/ tokens", () => {
  const withForeignApiToken = normalizeCinePulseItem({
    title: "Foreign Token Movie",
    path: "/mb/12345/foreign-token-movie",
    poster: "/api/moviebox-image/poster.jpg?t=upstream_foreign_sig",
    rawPoster: "https://pbcdnw.aoneroom.com/poster/foreign-token.jpg"
  });
  assert.match(withForeignApiToken.poster, /^\/api\/moviebox-image\/cp-poster\.jpg\?t=/);
  assert.notEqual(withForeignApiToken.poster, "/api/moviebox-image/poster.jpg?t=upstream_foreign_sig");
  assert.equal(withForeignApiToken.rawPoster, "https://pbcdnw.aoneroom.com/poster/foreign-token.jpg");

  const withPosterUrl = normalizeCinePulseItem({
    title: "PosterUrl Movie",
    path: "/movie/poster-url-movie",
    posterUrl: "https://img.movielinkapp.com/p/poster-url.jpg"
  });
  assert.match(withPosterUrl.poster, /^\/api\/moviebox-image\/cp-poster\.jpg\?t=/);
  assert.equal(withPosterUrl.rawPoster, "https://img.movielinkapp.com/p/poster-url.jpg");
});




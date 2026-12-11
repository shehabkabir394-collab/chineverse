import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDirectSourceMetadata,
  buildBoundedRangeHeader,
  computeDownloadStreamPlan,
  isDirectMediaResponseSafe,
  isKnownProtectedMediaHost,
  isNonVideoPayloadHeaders,
  isProbeBandwidthSeverelyThrottled,
  looksLikeErrorBodyBytes,
  parseClientRangeHeader,
  rankDownloadSources,
  readProbeBandwidthSample,
  selectDownloadCandidatesWithResumeLock
} from "./media-delivery.js";
import { signMediaToken, verifyMediaToken } from "../moviebox-api.js";
import { mlbdProxyHlsUrl, validateAndRewriteMlbdHlsPlaylist } from "../movielinkbd-api.js";

test("buildBoundedRangeHeader preserves unbounded ranges when preserveUnbounded=true (download mode)", () => {
  assert.equal(buildBoundedRangeHeader("bytes=0-", true, false), "bytes=0-");
  assert.equal(buildBoundedRangeHeader("bytes=524288000-", true, false), "bytes=524288000-");
  assert.equal(buildBoundedRangeHeader("bytes=0-2534317224", true, false), "bytes=0-2534317224");
  assert.equal(buildBoundedRangeHeader(null, true, false), null);
});

test("buildBoundedRangeHeader clamps streaming playback ranges when preserveUnbounded=false", () => {
  assert.equal(buildBoundedRangeHeader(null, false, false), "bytes=0-3145727");
  assert.equal(buildBoundedRangeHeader("bytes=0-", false, false), "bytes=0-3145727");
  assert.equal(buildBoundedRangeHeader("bytes=5000000-", false, false), "bytes=5000000-17582911");
});

test("isDirectMediaResponseSafe detects inline vs attachment disposition and total length", () => {
  const inlineRes = isDirectMediaResponseSafe({
    ok: true,
    status: 206,
    headers: new Headers({
      "content-type": "video/mp4",
      "content-disposition": 'inline; filename="stream.mp4"',
      "content-range": "bytes 0-0/2534317225",
      "accept-ranges": "bytes",
      "access-control-allow-origin": "*"
    })
  });
  assert.equal(inlineRes.directOk, true);
  assert.equal(inlineRes.directCors, true);
  assert.equal(inlineRes.directAttachment, false);
  assert.equal(inlineRes.contentLength, 2534317225);

  const attachRes = isDirectMediaResponseSafe({
    ok: true,
    status: 206,
    headers: new Headers({
      "content-type": "video/mp4",
      "content-disposition": 'attachment; filename="Movie.mp4"',
      "content-range": "bytes 0-0/104857600",
      "accept-ranges": "bytes"
    })
  });
  assert.equal(attachRes.directOk, true);
  assert.equal(attachRes.directAttachment, true);
  assert.equal(attachRes.contentLength, 104857600);
});

test("applyDirectSourceMetadata retains proxyUrl and flags directAttachment accurately", () => {
  const src = { url: "/api/mlbd-stream.mp4?t=abc", quality: "720p" };
  const inlineTagged = applyDirectSourceMetadata(src, "https://cdn.fnckcdn.com/video.mp4", {
    directOk: true,
    directCors: true,
    directAttachment: false,
    contentLength: 987654321
  });
  assert.equal(inlineTagged.url, "https://cdn.fnckcdn.com/video.mp4");
  assert.equal(inlineTagged.proxyUrl, "/api/mlbd-stream.mp4?t=abc");
  assert.equal(inlineTagged.directAttachment, false);
  assert.equal(inlineTagged.size, 987654321);

  const attachTagged = applyDirectSourceMetadata(src, "https://cdn.example.com/movie.mp4", {
    directOk: true,
    directCors: false,
    directAttachment: true,
    contentLength: 500000000
  });
  assert.equal(attachTagged.directAttachment, true);
});

test("rankDownloadSources prioritizes fastest healthy server over slow or failed ones", () => {
  const ranked = rankDownloadSources([
    { url: "/api/cinepulse-media?mb=dead", quality: "1080p", serverOk: false, serverLatencyMs: 2400 },
    { url: "/api/cinepulse-media?mb=hls", quality: "1080p", format: "HLS", type: "application/vnd.apple.mpegurl", serverOk: true, serverLatencyMs: 60 },
    { url: "/api/cinepulse-media?mb=slow", quality: "1080p", serverOk: true, serverLatencyMs: 1600, serverBps: 100000 },
    { url: "/api/cinepulse-media?mb=fast720", quality: "720p", serverOk: true, serverLatencyMs: 110, serverBps: 5000000, autoFast: true },
    { url: "/api/cinepulse-media?mb=fast1080", quality: "1080p", serverOk: true, serverLatencyMs: 130, serverBps: 4500000, autoFast: true }
  ]);
  assert.equal(ranked.length, 4); // HLS excluded
  assert.equal(ranked[0].url, "/api/cinepulse-media?mb=fast1080");
  assert.equal(ranked[1].url, "/api/cinepulse-media?mb=fast720");
  assert.equal(ranked[2].url, "/api/cinepulse-media?mb=slow");
  assert.equal(ranked[3].url, "/api/cinepulse-media?mb=dead");
});

test("media-delivery blocks protected Render/api_key hosts and detects HTML/JSON/tiny non-video error payloads", () => {
  assert.equal(
    isKnownProtectedMediaHost("https://okay-891h.onrender.com/api/mb-stream.mp4?t=cp1abc"),
    true
  );
  assert.equal(
    isKnownProtectedMediaHost("https://cdn.example.com/video.mp4?api_key=dummy_key_for_unit_test_only"),
    true
  );

  const protectedMeta = applyDirectSourceMetadata(
    {
      url: "/api/cinepulse-media?t=cp1abc",
      downloadUrl: "https://okay-891h.onrender.com/api/mb-stream.mp4?t=cp1abc&api_key=dummy_key_for_unit_test_only",
      directUrl: "https://okay-891h.onrender.com/api/mb-stream.mp4?t=cp1abc&api_key=dummy_key_for_unit_test_only",
      quality: "720p"
    },
    "https://okay-891h.onrender.com/api/mb-stream.mp4?t=cp1abc&api_key=dummy_key_for_unit_test_only"
  );
  assert.equal(protectedMeta.url, "/api/cinepulse-media?t=cp1abc");
  assert.equal(protectedMeta.directPlayback, false);
  assert.equal(protectedMeta.directAttachment, false);
  assert.equal(protectedMeta.downloadUrl, undefined);
  assert.equal(protectedMeta.directUrl, undefined);

  assert.equal(
    isNonVideoPayloadHeaders({ contentType: "text/html; charset=utf-8", status: 200, contentLength: 14500 }),
    true
  );
  assert.equal(
    isNonVideoPayloadHeaders({ contentType: "application/json", status: 403, contentLength: 62 }),
    true
  );
  assert.equal(
    isNonVideoPayloadHeaders({ contentType: "application/octet-stream", status: 200, contentLength: 15360 }),
    true
  );
  assert.equal(
    isNonVideoPayloadHeaders({ contentType: "video/mp4", status: 200, contentLength: 250_000_000 }),
    false
  );
  assert.equal(
    isNonVideoPayloadHeaders({ contentType: "video/mp4", status: 206, contentLength: 1, totalBytes: 250_000_000 }),
    false
  );

  assert.equal(
    looksLikeErrorBodyBytes(Buffer.from('<!DOCTYPE html><html><title>Just a moment...</title></html>')),
    true
  );
  assert.equal(
    looksLikeErrorBodyBytes(Buffer.from('{"ok":false,"error":"Access denied by CinePulse Security Shield"}')),
    true
  );
  // Valid MP4 ftyp box header should pass
  assert.equal(
    looksLikeErrorBodyBytes(Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])),
    false
  );
});

test("computeDownloadStreamPlan exposes full remainder even when upstream 206 window is capped", () => {
  assert.deepEqual(parseClientRangeHeader("bytes=943718400-"), {
    start: 943718400,
    end: null,
    isOpenEnded: true,
    isSuffix: false
  });

  // Upstream returned only a 16 MiB capped chunk on resume, client expects full remaining 1.45 GB
  const resumePlan = computeDownloadStreamPlan({
    clientRange: "bytes=943718400-",
    upstreamStatus: 206,
    upstreamContentRange: { start: 943718400, end: 960495615, total: 2397757899, length: 16777216 },
    upstreamContentLength: 16777216,
    expectedSize: 2397757899
  });
  assert.equal(resumePlan.ok, true);
  assert.equal(resumePlan.responseStatus, 206);
  assert.equal(resumePlan.startOffset, 943718400);
  assert.equal(resumePlan.targetEndByte, 2397757898);
  assert.equal(resumePlan.expectedClientBytes, 2397757899 - 943718400);
  assert.equal(resumePlan.contentRangeHeader, "bytes 943718400-2397757898/2397757899");
  assert.equal(resumePlan.contentLengthHeader, String(2397757899 - 943718400));

  // Initial full-file GET (no client Range) answered by bounded upstream 206 window -> emit 200 OK full length
  const initialPlan = computeDownloadStreamPlan({
    clientRange: "",
    upstreamStatus: 206,
    upstreamContentRange: { start: 0, end: 25165823, total: 2397757899, length: 25165824 },
    upstreamContentLength: 25165824
  });
  assert.equal(initialPlan.ok, true);
  assert.equal(initialPlan.responseStatus, 200);
  assert.equal(initialPlan.contentRangeHeader, null);
  assert.equal(initialPlan.contentLengthHeader, "2397757899");
  assert.equal(initialPlan.expectedClientBytes, 2397757899);

  // Size conflict on resume rejects rather than splicing different encode
  const conflictPlan = computeDownloadStreamPlan({
    clientRange: "bytes=500000000-",
    upstreamStatus: 206,
    upstreamContentRange: { start: 500000000, end: 525165823, total: 1153433600, length: 25165824 },
    upstreamContentLength: 25165824,
    expectedSize: 2397757899
  });
  assert.equal(conflictPlan.ok, false);
  assert.equal(conflictPlan.conflictStatus, 409);
});

test("selectDownloadCandidatesWithResumeLock prevents switching quality or size mid-resume", () => {
  const candidates = [
    { url: "/api/cinepulse-media?mb=480p", quality: "480p", size: 550_000_000, serverOk: true },
    { url: "/api/cinepulse-media?mb=720p", quality: "720p", size: 1_150_000_000, serverOk: true },
    { url: "/api/cinepulse-media?mb=1080p", quality: "1080p", size: 2_397_757_899, serverOk: false }
  ];

  // When resuming a 1080p 2.39GB download at byte 900MB, NEVER fall back to 480p or 720p
  const locked = selectDownloadCandidatesWithResumeLock({
    candidates,
    requestedQuality: "1080",
    expectedSize: 2_397_757_899,
    resumeOffset: 900_000_000
  });
  assert.equal(locked.length, 1);
  assert.equal(locked[0].quality, "1080p");
  assert.equal(locked[0].size, 2_397_757_899);

  // At byte 0, fallback qualities remain available sorted behind the requested quality
  const fresh = selectDownloadCandidatesWithResumeLock({
    candidates,
    requestedQuality: "1080",
    expectedSize: 2_397_757_899,
    resumeOffset: 0
  });
  assert.equal(fresh.length, 3);
  assert.equal(fresh[0].quality, "1080p");
});

test("computeDownloadStreamPlan aligns earlier upstream 206 start via skipInitialBytes and rejects range gaps", () => {
  const earlierPlan = computeDownloadStreamPlan({
    clientRange: "bytes=10000000-",
    upstreamStatus: 206,
    upstreamContentRange: { start: 9990000, end: 19999999, total: 50000000, length: 10010000 },
    upstreamContentLength: 10010000,
    expectedSize: 50000000
  });
  assert.equal(earlierPlan.ok, true);
  assert.equal(earlierPlan.responseStatus, 206);
  assert.equal(earlierPlan.skipInitialBytes, 10000);
  assert.equal(earlierPlan.contentRangeHeader, "bytes 10000000-49999999/50000000");

  const gapPlan = computeDownloadStreamPlan({
    clientRange: "bytes=10000000-",
    upstreamStatus: 206,
    upstreamContentRange: { start: 10005000, end: 19999999, total: 50000000, length: 9995000 },
    upstreamContentLength: 9995000,
    expectedSize: 50000000
  });
  assert.equal(gapPlan.ok, false);
  assert.equal(gapPlan.conflictStatus, 502);

  const shortPlan = computeDownloadStreamPlan({
    clientRange: "bytes=10000000-",
    upstreamStatus: 206,
    upstreamContentRange: { start: 5000000, end: 9000000, total: 50000000, length: 4000001 },
    upstreamContentLength: 4000001,
    expectedSize: 50000000
  });
  assert.equal(shortPlan.ok, false);
  assert.equal(shortPlan.conflictStatus, 502);
});

test("readProbeBandwidthSample accumulates chunks across multiple reads and avoids tiny-packet false throttling", async () => {
  const chunks = [
    new Uint8Array(42).fill(0x41),
    new Uint8Array(8192).fill(0x42),
    new Uint8Array(8192).fill(0x43)
  ];
  let idx = 0;
  let fakeNow = 1000;
  let cancelled = false;
  const fakeReader = {
    async read() {
      fakeNow += idx === 0 ? 150 : 12;
      if (idx >= chunks.length) return { done: true, value: undefined };
      return { done: false, value: chunks[idx++] };
    },
    async cancel() {
      cancelled = true;
    }
  };
  const sample = await readProbeBandwidthSample(fakeReader, fakeNow, {
    minTargetBytes: 16384,
    deadlineMs: 1100,
    nowFn: () => fakeNow
  });
  assert.equal(sample.bytes, 16426);
  assert.equal(sample.firstBytes.byteLength, 42);
  assert.equal(cancelled, true);
  assert.ok(sample.bps > 50000);

  // Tiny initial packet (e.g. 42 bytes in 343ms => 122 bps) must NOT falsely flag healthy CDN MP4 as throttled
  assert.equal(
    isProbeBandwidthSeverelyThrottled({
      isPlaylist: false,
      serverOk: true,
      bytes: 42,
      totalMs: 343,
      bps: 122
    }),
    false
  );

  // Sustained slow throughput over full sample window MUST flag throttling
  assert.equal(
    isProbeBandwidthSeverelyThrottled({
      isPlaylist: false,
      serverOk: true,
      bytes: 8192,
      totalMs: 1100,
      bps: 7447
    }),
    true
  );
});

test("signMediaToken and mlbdProxyHlsUrl keep 30KB MLBD HLS URLs compact and verifiable", () => {
  const shortUrl = "https://cdn.example.com/video/sample.mp4?token=abc123";
  const shortTok = signMediaToken(shortUrl);
  assert.equal(verifyMediaToken(shortTok), shortUrl);

  const hugeUrl = `https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/m/${"a".repeat(26000)}/master.m3u8`;
  const hugeTok = signMediaToken(hugeUrl);
  assert.ok(hugeTok.startsWith("r_"), `expected compact r_ token, got ${hugeTok.slice(0, 12)}`);
  assert.ok(hugeTok.length < 100, `expected token < 100 chars, got ${hugeTok.length}`);
  assert.equal(verifyMediaToken(hugeTok), hugeUrl);
  assert.equal(verifyMediaToken(hugeTok + "x"), "");

  const proxied = mlbdProxyHlsUrl(hugeUrl);
  assert.ok(proxied.startsWith("/api/mlbd-hls.m3u8?t=r_"));
  assert.ok(proxied.length < 150);
});

test("validateAndRewriteMlbdHlsPlaylist prunes dead variants, promotes surviving audio default, and rejects unplayable masters", async () => {
  const masterUrl = "https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/m/test/master.m3u8";
  const goodSub = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:10",
    '#EXT-X-MAP:URI="https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/s/init.jpg",BYTERANGE="900@0"',
    "#EXTINF:8.0,",
    "https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/s/seg1.jpg",
    "#EXT-X-ENDLIST"
  ].join("\n");

  const partialMaster = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES,AUTOSELECT=YES,URI="https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/hly/aud-hi"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/hly/aud-en"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/vsub/en"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2900000,RESOLUTION=1920x1080,AUDIO="aud",SUBTITLES="subs"',
    "https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/hly/1080p",
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,AUDIO="aud",SUBTITLES="subs"',
    "https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/hly/720p"
  ].join("\n");

  const partialRes = await validateAndRewriteMlbdHlsPlaylist(partialMaster, masterUrl, async u => {
    if (u.endsWith("/1080p") || u.endsWith("/aud-hi")) {
      return { ok: false, rawText: "#EXTM3U\n#EXT-X-ERROR:head 404" };
    }
    return { ok: true, rawText: goodSub, finalUrl: u };
  });

  assert.equal(partialRes.ok, true);
  assert.equal(partialRes.keptVariants, 1);
  assert.equal(partialRes.droppedVariants, 1);
  assert.ok(partialRes.body.includes("RESOLUTION=1280x720"));
  assert.ok(!partialRes.body.includes("RESOLUTION=1920x1080"));
  assert.ok(!partialRes.body.includes('NAME="Hindi"'));
  assert.ok(partialRes.body.includes('NAME="English",LANGUAGE="en",DEFAULT=YES'));
  assert.ok(partialRes.body.includes("TYPE=SUBTITLES"));
  assert.equal(partialRes.cachedSubPlaylists.length, 2);

  // When ALL required audio tracks fail upstream, master must be rejected as unplayable
  const deadAudioMaster = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",DEFAULT=YES,URI="https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/hly/aud-hi"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480,AUDIO="aud"',
    "https://mlbd-hls-nbd.edge-s2k9v7.workers.dev/hly/480p"
  ].join("\n");
  const deadRes = await validateAndRewriteMlbdHlsPlaylist(deadAudioMaster, masterUrl, async u => {
    if (u.endsWith("/aud-hi")) return { ok: false, rawText: "#EXTM3U\n#EXT-X-ERROR:head 404" };
    return { ok: true, rawText: goodSub, finalUrl: u };
  });
  assert.equal(deadRes.ok, false);
  assert.equal(deadRes.keptVariants, 0);
});



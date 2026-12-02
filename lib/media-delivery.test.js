import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDirectSourceMetadata,
  buildBoundedRangeHeader,
  isDirectMediaResponseSafe,
  isKnownProtectedMediaHost,
  isNonVideoPayloadHeaders,
  looksLikeErrorBodyBytes,
  rankDownloadSources
} from "./media-delivery.js";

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

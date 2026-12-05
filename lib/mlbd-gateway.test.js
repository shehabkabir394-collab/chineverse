import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeMlbdGatewayXor,
  extractMlbdGatewayData,
  resolveAndRenderMlbdGateway,
  sanitizeMovieStreamFilename,
  stripGatewayBrand
} from "./mlbd-gateway.js";

test("sanitizeMovieStreamFilename replaces MovieLinkBD with MovieStreamBD without duplication", () => {
  assert.equal(
    sanitizeMovieStreamFilename("MovieLinkBD.com - Inception.2010.1080p.mkv"),
    "MovieStreamBD - Inception.2010.1080p.mkv"
  );
  assert.equal(
    sanitizeMovieStreamFilename("MovieStreamBD - MovieStreamBD - Title (2025).mp4"),
    "MovieStreamBD - Title (2025).mp4"
  );
  assert.equal(
    sanitizeMovieStreamFilename("Action Film 720p"),
    "MovieStreamBD - Action Film 720p.mp4"
  );
  assert.equal(
    sanitizeMovieStreamFilename("MovieLinkBD.de - Drama S01E02.mp4"),
    "MovieStreamBD - Drama S01E02.mp4"
  );
});

test("stripGatewayBrand strips MovieLinkBD and MovieStreamBD prefixes cleanly", () => {
  assert.equal(stripGatewayBrand("MovieLinkBD.com - Roadies.S21E01.mkv"), "Roadies.S21E01.mkv");
  assert.equal(stripGatewayBrand("MovieLinkBD — Test Movie (2026)"), "Test Movie (2026)");
});

test("decodeMlbdGatewayXor decodes base64url XOR strings using key K", () => {
  const key = "95b1dc43428d7890e5096941";
  const plain = "/go/sample-path-123";
  let raw = "";
  for (let i = 0; i < plain.length; i++) {
    raw += String.fromCharCode(plain.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  }
  const encoded = Buffer.from(raw, "binary").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  assert.equal(decodeMlbdGatewayXor(encoded, key), plain);
});

test("extractMlbdGatewayData filters ads and extracts sub-pages & direct CDN servers", () => {
  const step1Html = `
    <html>
      <head><title>MovieLinkBD.com - Sample.Movie.2026.720p.mkv</title></head>
      <body>
        <a href="https://t.me/movielinkbd_official">Join Telegram</a>
        <a href="https://jaya9bdt.com/promo">Betting Ad</a>
        <a href="/file/STEP2PRIMARY" class="dlh-arow prim" data-host="oneclick"><b>One Click Download</b><small>Direct High Speed</small></a>
        <a href="/file/STEP2MP4" class="dlh-arow" data-host="mp4-entry"><b>MP4 Download — All Devices</b><small>Phone/TV/PC</small></a>
        <a href="/how2download/">How to Download</a>
      </body>
    </html>
  `;
  const parsed1 = extractMlbdGatewayData(step1Html, "https://qf48yd.movielinkbd.de/file/ROOT1");
  assert.equal(parsed1.displayTitle, "Sample.Movie.2026.720p.mkv");
  assert.equal(parsed1.downloadFilename, "MovieStreamBD - Sample.Movie.2026.720p.mkv");
  assert.equal(parsed1.subPages.length, 2);
  assert.equal(parsed1.subPages[0].isPrimary, true);
  assert.equal(parsed1.subPages[1].isMp4, true);
  assert.equal(parsed1.externalMirrors.length, 0);
});

test("resolveAndRenderMlbdGateway resolves multi-hop gateway into branded MovieStreamBD HTML with zero MovieLinkBD mentions", async () => {
  const step1Url = "https://qf48yd.movielinkbd.de/file/ROOT1";
  const step2Url = "https://qf48yd.movielinkbd.de/file/STEP2PRIMARY";
  const mp4Url = "https://qf48yd.movielinkbd.de/file/STEP2MP4";

  const pages = new Map([
    [
      step1Url,
      `<html><head><title>MovieLinkBD.com - Sample.Movie.2026.720p.mkv</title></head><body>
        <a href="/file/STEP2PRIMARY" class="dlh-arow prim" data-host="oneclick"><b>One Click Download</b></a>
        <a href="/file/STEP2MP4" class="dlh-arow" data-host="mp4-entry"><b>MP4 Download — All Devices</b></a>
      </body></html>`
    ],
    [
      step2Url,
      `<html><head><title>MovieLinkBD.com - Sample.Movie.2026.720p.mkv</title></head><body>
        <div>MovieLinkBD Cloud Downloader!</div>
        <ul><li><span>File Size</span><strong>716.4 MB</strong></li></ul>
        <a href="https://79120e38.r2.cloudflarestorage.com/filelinkbd/media/abc/main?response-content-disposition=attachment%3B%20filename%3D%22MovieLinkBD.com%20-%20Sample.mkv%22" class="btn btn-cloud" data-host="instant">Download [Fast Cloud]</a>
        <a href="https://fsl-cdn.example.workers.dev/d/xyz123" class="btn btn-fslturbo" data-host="fsl-turbo">Turbo Download</a>
      </body></html>`
    ],
    [
      mp4Url,
      `<html><body>
        <a class="dlh-cta mp4" href="https://79120e38.r2.cloudflarestorage.com/filelinkbd/media/abc/stream.mp4" data-host="mp4-fast">Download MP4</a>
      </body></html>`
    ]
  ]);

  const res = await resolveAndRenderMlbdGateway({
    targetUrl: step1Url,
    requestUrl: "/api/go?t=abc",
    backUrl: "/download.html?path=%2Fmovie%2F123",
    fetchHtml: async url => ({ ok: true, status: 200, url, html: pages.get(url) || "", ct: "text/html" })
  });

  assert.equal(res.status, 200);
  assert.equal(res.type, "html");
  assert.match(res.body, /MovieStreamBD/);
  assert.match(res.body, /716\.4 MB/);
  assert.match(res.body, /\/api\/mlbd-stream\.mp4\?t=/);
  assert.match(res.body, /filename=MovieStreamBD\+-\+Sample\.Movie\.2026\.720p\.mkv|filename=MovieStreamBD%20-%20Sample/);
  assert.doesNotMatch(res.body, /movielink/i);
  assert.doesNotMatch(res.body, /r2\.cloudflarestorage\.com/i);
});

test("resolveAndRenderMlbdGateway never redirects browser to movielinkbd when upstream fails", async () => {
  const res = await resolveAndRenderMlbdGateway({
    targetUrl: "https://qf48yd.movielinkbd.de/file/BROKEN",
    requestUrl: "/api/go?t=broken",
    fetchHtml: async () => ({ ok: false, status: 503, url: "https://qf48yd.movielinkbd.de/file/BROKEN", html: "", ct: "" })
  });

  assert.equal(res.status, 502);
  assert.equal(res.type, "html");
  assert.match(res.body, /MovieStreamBD/);
  assert.doesNotMatch(res.body, /movielink/i);
});

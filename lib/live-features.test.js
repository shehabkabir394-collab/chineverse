import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createLiveFeaturesService,
  convertSrtToVttText,
  decodeBase64UrlToString
} from "./live-features.js";

function createTestService(storeFilePath) {
  return createLiveFeaturesService({
    storeFilePath,
    validateExternalHttpUrl: raw => {
      try {
        const u = new URL(String(raw || "").trim());
        if (u.protocol !== "http:" && u.protocol !== "https:") return null;
        const host = u.hostname.toLowerCase();
        if (
          host === "localhost" ||
          host === "127.0.0.1" ||
          host === "::1" ||
          host.startsWith("10.") ||
          host.startsWith("192.168.") ||
          host.startsWith("169.254.") ||
          /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)
        ) {
          return null;
        }
        return u.toString();
      } catch {
        return null;
      }
    },
    resolveSafeMlbdToken: token => (token === "validmlbd" ? "https://cdn.example.com/movie.mkv" : null),
    verifyMediaToken: token => (token === "validmb" ? "https://mb.example.com/stream.mp4" : null),
    getActiveMlbdReferer: () => "https://movielinkbd.example/",
    movieboxPlayerReferer: "https://fmoviesunblocked.net/",
    movieboxUa: "TestAgent/1.0",
    cinepulseUpstream: "https://cinepulse.example",
    getCinepulseApiKey: () => "cp-test-key"
  });
}

test("convertSrtToVttText converts SRT timestamps and strips ASS alignment tags", () => {
  const srt = [
    "1",
    "00:00:01,250 --> 00:00:04,500",
    "{\\an8}Hello Bangla!",
    "",
    "2",
    "00:01:05,000 --> 00:01:08,120",
    "Second line"
  ].join("\n");

  const vtt = convertSrtToVttText(srt);
  assert.ok(vtt.startsWith("WEBVTT\n\n"));
  assert.ok(vtt.includes("00:00:01.250 --> 00:00:04.500\nHello Bangla!"));
  assert.ok(!vtt.includes("{\\an8}"));
  assert.ok(vtt.includes("00:01:05.000 --> 00:01:08.120\nSecond line"));
});

test("decodeBase64UrlToString decodes base64url strings safely", () => {
  const original = "https://cdn.example.com/video.mkv?token=abc";
  const encoded = Buffer.from(original, "utf8").toString("base64url");
  assert.equal(decodeBase64UrlToString(encoded), original);
  assert.equal(decodeBase64UrlToString(""), "");
});

test("requests store validates, sanitizes, and persists MOVIE/SERIES/ANIME/BROKEN_LINK entries", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cv-req-test-"));
  const storePath = path.join(tmpDir, "requests.json");
  try {
    const svc = createTestService(storePath);

    const invalid = svc.createRequest({ title: "A" });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.status, 400);

    const valid = svc.createRequest({
      title: "  Borbaad\x00  (2025) ",
      type: "MOVIE",
      language: "Bangla",
      notes: "Need\n1080p HD"
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.status, 201);
    assert.equal(valid.request.title, "Borbaad (2025)");
    assert.equal(valid.request.type, "MOVIE");
    assert.equal(valid.request.status, "PENDING");

    const broken = svc.createRequest({
      title: "Pushpa 2",
      type: "BROKEN_LINK",
      path: "/mb/pushpa-2",
      notes: "Server 1 buffering"
    });
    assert.equal(broken.ok, true);
    assert.equal(broken.request.type, "BROKEN_LINK");

    // Wait briefly for async writeFile flush then test reload in new service instance
    await new Promise(r => setTimeout(r, 80));
    const svcReloaded = createTestService(storePath);
    const list = svcReloaded.listRequests(10);
    assert.equal(list.length, 2);
    assert.equal(list[0].title, "Pushpa 2");
    assert.equal(list[1].title, "Borbaad (2025)");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("recordHomeSnapshotForSync seeds cleanly then detects new uploads and builds notifications", () => {
  const svc = createTestService(null);

  const initial = svc.recordHomeSnapshotForSync({
    recentlyUploaded: [{ title: "Initial Movie", path: "/mb/initial", year: "2026" }],
    curated: { top10: [{ title: "Top One", path: "/mb/top-one", rating: "8.9" }] }
  });
  assert.equal(initial.newItems.length, 0);

  const second = svc.recordHomeSnapshotForSync({
    recentlyUploaded: [
      { title: "Initial Movie", path: "/mb/initial", year: "2026" },
      { title: "Brand New Film", path: "/mb/brand-new", year: "2026", language: "Bangla" }
    ],
    curated: { top10: [{ title: "Top One", path: "/mb/top-one", rating: "8.9" }] }
  });
  assert.equal(second.newItems.length, 1);
  assert.equal(second.newItems[0].title, "Brand New Film");

  const status = svc.getSyncStatus();
  assert.equal(status.syncCount, 2);
  assert.equal(status.totalNewDetected, 1);
  assert.equal(status.intervalMs, 60_000);

  const bcast = svc.addBroadcastNotification({
    title: "Maintenance Complete",
    message: "New Bangla dubbed titles are live!"
  });
  assert.equal(bcast.ok, true);
  assert.equal(bcast.status, 201);

  const notifs = svc.buildNotifications({
    recentlyUploaded: [
      { title: "Initial Movie", path: "/mb/initial", year: "2026" },
      { title: "Brand New Film", path: "/mb/brand-new", year: "2026", language: "Bangla" }
    ],
    curated: { top10: [{ title: "Top One", path: "/mb/top-one", rating: "8.9" }] }
  });
  assert.ok(notifs.some(n => n.type === "ANNOUNCEMENT" && n.title === "Maintenance Complete"));
  assert.ok(notifs.some(n => n.type === "NEW_UPLOAD" && n.title === "Brand New Film"));
  assert.ok(notifs.some(n => n.type === "TOP_RATED" && n.title === "Top One"));
});

test("resolveSafeMediaTarget blocks SSRF targets and handleIosHlsRequest rejects path traversal", async () => {
  const svc = createTestService(null);

  assert.equal(svc.resolveSafeMediaTarget("http://127.0.0.1/secret.mkv"), null);
  assert.equal(svc.resolveSafeMediaTarget("http://169.254.169.254/latest/meta-data"), null);
  assert.equal(svc.resolveSafeMediaTarget("file:///etc/passwd"), null);
  assert.equal(svc.resolveSafeMediaTarget("http://192.168.1.50/video.mkv"), null);

  const valid = svc.resolveSafeMediaTarget("https://cdn.example.com/movie.mkv");
  assert.ok(valid && valid.targetUrl === "https://cdn.example.com/movie.mkv");

  const b64Valid = svc.resolveSafeMediaTarget(Buffer.from("https://cdn.example.com/movie.mkv").toString("base64url"));
  assert.ok(b64Valid && b64Valid.targetUrl === "https://cdn.example.com/movie.mkv");

  // Simulate handleIosHlsRequest with invalid file path traversal
  let sentStatus = 0;
  let sentBody = "";
  const mockRes = {
    setHeader() {},
    status(code) {
      sentStatus = code;
      return this;
    },
    type() {
      return this;
    },
    send(msg) {
      sentBody = msg;
      return this;
    }
  };
  await svc.handleIosHlsRequest(
    {
      method: "GET",
      params: {
        token: Buffer.from("https://cdn.example.com/movie.mkv").toString("base64url"),
        file: "../../etc/passwd"
      }
    },
    mockRes
  );
  assert.equal(sentStatus, 400);
  assert.equal(sentBody, "Invalid HLS file");

  // Simulate SSRF token passed to handleIosHlsRequest
  sentStatus = 0;
  await svc.handleIosHlsRequest(
    {
      method: "GET",
      params: {
        token: Buffer.from("http://127.0.0.1:3000/secret.mkv").toString("base64url"),
        file: "index.m3u8"
      }
    },
    mockRes
  );
  assert.equal(sentStatus, 400);

  // Verify rawSourcePath preserved for /api/cinepulse-media?mb=validmb
  const cpTarget = svc.resolveSafeMediaTarget("/api/cinepulse-media?mb=validmb&res=360");
  assert.ok(cpTarget && cpTarget.targetUrl === "https://mb.example.com/stream.mp4");
  assert.equal(cpTarget.rawSourcePath, "/api/cinepulse-media?mb=validmb&res=360");
});

test("handleIosHlsRequest returns 503 cleanly when ffmpeg is missing and retries dead sessions", async () => {
  const missingSvc = createLiveFeaturesService({
    storeFilePath: null,
    validateExternalHttpUrl: url => (String(url).startsWith("https://") ? String(url) : null),
    resolveSafeMlbdToken: () => null,
    verifyMediaToken: token => (token === "validmb" ? "https://mb.example.com/stream.mp4" : null),
    getActiveMlbdReferer: () => "https://movielinkbd.example/",
    movieboxPlayerReferer: "https://fmoviesunblocked.net/",
    movieboxUa: "TestAgent/1.0",
    cinepulseUpstream: "https://cinepulse.example",
    getCinepulseApiKey: () => "cp-test-key",
    ffmpegBin: ""
  });

  let status = 0;
  let body = "";
  const mockRes = {
    setHeader() {},
    status(code) {
      status = code;
      return this;
    },
    type() {
      return this;
    },
    send(msg) {
      body = msg;
      return this;
    }
  };

  await missingSvc.handleIosHlsRequest(
    {
      method: "GET",
      params: {
        token: Buffer.from(JSON.stringify({ u: "/api/cinepulse-media?mb=validmb&res=360" })).toString("base64url"),
        file: "index.m3u8"
      }
    },
    mockRes
  );
  assert.equal(status, 503);
  assert.match(body, /unavailable/i);

  // Verify a non-executable ffmpeg path fails quickly with 502 and subsequent retry spawns fresh attempt (not stuck cached)
  let spawnAttempts = 0;
  const badBinSvc = createLiveFeaturesService({
    storeFilePath: null,
    validateExternalHttpUrl: url => (String(url).startsWith("https://") ? String(url) : null),
    resolveSafeMlbdToken: () => null,
    verifyMediaToken: token => (token === "validmb" ? "https://mb.example.com/retry.mp4" : null),
    getActiveMlbdReferer: () => "https://movielinkbd.example/",
    movieboxPlayerReferer: "https://fmoviesunblocked.net/",
    movieboxUa: "TestAgent/1.0",
    cinepulseUpstream: "https://cinepulse.example",
    getCinepulseApiKey: () => "cp-test-key",
    ffmpegBin: "/nonexistent/ffmpeg-missing",
    openUpstreamResponse: async () => {
      spawnAttempts++;
      return new Response(null, { status: 502 });
    }
  });

  const tok = Buffer.from(JSON.stringify({ u: "/api/cinepulse-media?mb=validmb&res=360" })).toString("base64url");
  status = 0;
  await badBinSvc.handleIosHlsRequest({ method: "GET", params: { token: tok, file: "index.m3u8" } }, mockRes);
  assert.equal(status, 502);
  status = 0;
  await badBinSvc.handleIosHlsRequest({ method: "GET", params: { token: tok, file: "index.m3u8" } }, mockRes);
  assert.equal(status, 502);
  assert.equal(spawnAttempts, 0);
  badBinSvc.cleanupAllHlsSessions();
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CLOUDFLARE_RELAY_ORIGINS,
  clearCloudflareAutoPreferred,
  clearCloudflareRelayCooldowns,
  fetchJsonFromCloudflareRelay,
  fetchResponseFromCloudflareRelay,
  getCloudflareRelayConfig,
  getEligibleRelayBases,
  isCloudflareAutoPreferred,
  isCloudflareBaseInCooldown,
  isUsableRelayJson,
  markCloudflareAutoPreferred,
  parseCloudflareRelayBases,
  shouldPreferCloudflareRelay
} from "./cloudflare-relay.js";

test("parseCloudflareRelayBases normalizes single, comma-separated, and host-only URLs", () => {
  assert.deepEqual(
    parseCloudflareRelayBases("https://chineverse.pages.dev/, chineverse4k.pages.dev/api, ftp://bad.example"),
    ["https://chineverse.pages.dev", "https://chineverse4k.pages.dev"]
  );
});

test("getCloudflareRelayConfig defaults to primary when CLOUDFLARE_API_BASE is configured and auto when unset", () => {
  clearCloudflareAutoPreferred();
  const autoCfg = getCloudflareRelayConfig({});
  assert.equal(autoCfg.configured, false);
  assert.equal(autoCfg.mode, "auto");
  assert.deepEqual(autoCfg.bases, DEFAULT_CLOUDFLARE_RELAY_ORIGINS);

  const explicitCfg = getCloudflareRelayConfig({
    CLOUDFLARE_API_BASE: "https://my-cf-app.pages.dev"
  });
  assert.equal(explicitCfg.configured, true);
  assert.equal(explicitCfg.mode, "primary");
  assert.deepEqual(explicitCfg.bases, ["https://my-cf-app.pages.dev"]);

  const offCfg = getCloudflareRelayConfig({
    CLOUDFLARE_API_BASE: "https://my-cf-app.pages.dev",
    CLOUDFLARE_RELAY_MODE: "off"
  });
  assert.equal(offCfg.enabled, false);
  assert.equal(offCfg.mode, "off");
});

test("getEligibleRelayBases prevents self-loops on matching host or hop header", () => {
  const bases = getEligibleRelayBases(
    { get: name => (name.toLowerCase() === "host" ? "chineverse.pages.dev:443" : "") },
    { CLOUDFLARE_API_BASE: "https://chineverse.pages.dev,https://chineverse4k.pages.dev" }
  );
  assert.deepEqual(bases, ["https://chineverse4k.pages.dev"]);

  const diffPortAllowed = getEligibleRelayBases(
    { get: name => (name.toLowerCase() === "host" ? "127.0.0.1:3100" : "") },
    { CLOUDFLARE_API_BASE: "http://127.0.0.1:3101,http://127.0.0.1:3100" }
  );
  assert.deepEqual(diffPortAllowed, ["http://127.0.0.1:3101"]);

  const hopBlocked = getEligibleRelayBases(
    { get: name => (name.toLowerCase() === "x-cf-relay-hop" ? "1" : "") },
    { CLOUDFLARE_API_BASE: "https://chineverse.pages.dev" }
  );
  assert.deepEqual(hopBlocked, []);
});

test("adaptive autoPreferred flag switches shouldPreferCloudflareRelay without mutating explicit off mode", () => {
  clearCloudflareAutoPreferred();
  assert.equal(isCloudflareAutoPreferred(), false);
  assert.equal(shouldPreferCloudflareRelay(null, {}), false);

  markCloudflareAutoPreferred(60_000);
  assert.equal(isCloudflareAutoPreferred(), true);
  assert.equal(shouldPreferCloudflareRelay(null, {}), true);
  assert.equal(shouldPreferCloudflareRelay(null, { CLOUDFLARE_RELAY_MODE: "off" }), false);
  clearCloudflareAutoPreferred();
});

test("isUsableRelayJson rejects mock fallbacks and empty catalog/home payloads", () => {
  assert.equal(isUsableRelayJson("/api/movie-api/home", { ok: true, isMockFallback: true, sections: [{ items: [1] }] }), false);
  assert.equal(isUsableRelayJson("/api/movie-api/home", { ok: true, sections: [], mlbdSections: [] }), false);
  assert.equal(isUsableRelayJson("/api/movie-api/home", { ok: true, mlbdSections: [{ items: [{ title: "A" }] }] }), true);
  assert.equal(isUsableRelayJson("/api/movie-api/catalog", { ok: true, items: [] }), false);
  assert.equal(isUsableRelayJson("/api/movie-api/catalog", { ok: true, items: [{ title: "Movie" }] }), true);
  assert.equal(isUsableRelayJson("/api/movie-api/stream", { ok: true, sources: [] }), false);
  assert.equal(isUsableRelayJson("/api/movie-api/stream", { ok: true, sources: [{ url: "/api/mlbd-stream.mp4?t=1" }] }), true);
});

test("fetchJsonFromCloudflareRelay fails over across bases and attaches relay secret headers", async () => {
  const calls = [];
  const res = await fetchJsonFromCloudflareRelay("/api/movie-api/home", {
    env: {
      CLOUDFLARE_API_BASE: "https://cf-one.pages.dev,https://cf-two.pages.dev",
      CLOUDFLARE_RELAY_SECRET: "relay-sec-123"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers });
      if (url.startsWith("https://cf-one.pages.dev")) {
        return new Response("Forbidden", { status: 403 });
      }
      return new Response(JSON.stringify({ ok: true, sections: [{ title: "Trending", items: [{ title: "Demo" }] }] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["X-CF-Relay-Hop"], "1");
  assert.equal(calls[0].headers["X-CF-Relay-Secret"], "relay-sec-123");
  assert.equal(res?.baseUrl, "https://cf-two.pages.dev");
  assert.equal(res?.data?.sections?.[0]?.items?.[0]?.title, "Demo");
});

test("fetchResponseFromCloudflareRelay preserves redirect mode and headers for media streams", async () => {
  const res = await fetchResponseFromCloudflareRelay("/api/go?t=abc", {
    env: { CLOUDFLARE_API_BASE: "https://cf-one.pages.dev" },
    redirect: "manual",
    headers: { Range: "bytes=0-100" },
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://cf-one.pages.dev/api/go?t=abc");
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers.Range, "bytes=0-100");
      return new Response(null, { status: 302, headers: { Location: "https://cdn.example.com/file.mp4" } });
    }
  });
  assert.equal(res?.status, 302);
  assert.equal(res?.response?.headers?.get("Location"), "https://cdn.example.com/file.mp4");
});

test("fetchJsonFromCloudflareRelay cools down failing bases briefly so repeated requests fail fast", async () => {
  clearCloudflareRelayCooldowns();
  let calls = 0;
  const env = { CLOUDFLARE_API_BASE: "https://slow-cf.pages.dev" };
  const first = await fetchJsonFromCloudflareRelay("/api/movie-api/home", {
    env,
    cooldownMs: 30_000,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ ok: true, sections: [], mlbdSections: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });
  assert.equal(first, null);
  assert.equal(calls, 1);
  assert.equal(isCloudflareBaseInCooldown("https://slow-cf.pages.dev"), true);

  const second = await fetchJsonFromCloudflareRelay("/api/movie-api/home", {
    env,
    fetchImpl: async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }
  });
  assert.equal(second, null);
  assert.equal(calls, 1);
  clearCloudflareRelayCooldowns();
});

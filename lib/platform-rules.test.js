import test from "node:test";
import assert from "node:assert/strict";
import {
  resolvePlatformSpec,
  mapExternalPlatformLabel,
  cleanPlatformLookupTitle,
  passesPlatformContentRules,
  doesResolvedPlatformAllow
} from "./platform-rules.js";

test("resolvePlatformSpec maps aliases and /ott/ paths to canonical specs", () => {
  assert.equal(resolvePlatformSpec("Prime Video").key, "prime");
  assert.equal(resolvePlatformSpec("/ott/prime-video").mlbdSlugs[0], "/ott/prime");
  assert.equal(resolvePlatformSpec("Disney+").key, "disney");
  assert.equal(resolvePlatformSpec("/ott/disney-plus").mlbdSlugs[0], "/ott/disney");
  assert.equal(resolvePlatformSpec("Max").key, "max");
  assert.equal(resolvePlatformSpec("HBO Max").mlbdSlugs[0], "/ott/hbomax");
  assert.equal(resolvePlatformSpec("Chorki").key, "chorki");
  assert.equal(resolvePlatformSpec("SonyLIV").mlbdSlugs[0], "/ott/sonyliv");
  assert.equal(resolvePlatformSpec("Apple TV+").mbName, "AppleTV");
});

test("mapExternalPlatformLabel recognizes SVOD providers and ignores buy/rent storefronts", () => {
  assert.equal(mapExternalPlatformLabel("Netflix"), "netflix");
  assert.equal(mapExternalPlatformLabel("Disney+"), "disney");
  assert.equal(mapExternalPlatformLabel("Hulu"), "hulu");
  assert.equal(mapExternalPlatformLabel("Amazon Prime Video"), "prime");
  assert.equal(mapExternalPlatformLabel("Apple TV+"), "appletv");
  assert.equal(mapExternalPlatformLabel("Max"), "max");
  assert.equal(mapExternalPlatformLabel("ZEE5"), "zee5");

  // Buy/rent PVOD stores must NOT count as SVOD platform ownership
  assert.equal(mapExternalPlatformLabel("Apple TV Store"), "");
  assert.equal(mapExternalPlatformLabel("Amazon Video"), "");
  assert.equal(mapExternalPlatformLabel("Google Play Movies"), "");
});

test("cleanPlatformLookupTitle strips season/episode/quality tags and keeps clean title & year", () => {
  assert.deepEqual(
    cleanPlatformLookupTitle("Percy Jackson and the Olympians (2026) S03 [Ep 01-04 Added]"),
    { title: "Percy Jackson and the Olympians", year: 2026 }
  );
  assert.deepEqual(
    cleanPlatformLookupTitle("The Remarried Empress (2026) [S01 Ep 1-10 Hindi Good Quality]"),
    { title: "The Remarried Empress", year: 2026 }
  );
  assert.deepEqual(
    cleanPlatformLookupTitle("Merlin (2008) Season 2-5"),
    { title: "Merlin", year: 2008 }
  );
  assert.deepEqual(
    cleanPlatformLookupTitle("The Boys (2026) S05 Hindi Not Available -"),
    { title: "The Boys", year: 2026 }
  );
});

test("passesPlatformContentRules blocks cross-platform leaks (Zee5 US/UK, Netflix Vivamax, Chorki non-Bangla)", () => {
  // MovieBox Zee5 leaks US/UK English titles tagged with platform: "Zee5"
  assert.equal(
    passesPlatformContentRules({ title: "The Internship", country: "United States", language: "English", platform: "Zee5" }, "zee5"),
    false
  );
  assert.equal(
    passesPlatformContentRules({ title: "The Choral", country: "United Kingdom", language: "English", platform: "Zee5" }, "zee5"),
    false
  );
  // Real Indian Zee5 title passes
  assert.equal(
    passesPlatformContentRules({ title: "Rangbaaz: The Bihar Chapter", country: "India", language: "Hindi", platform: "Zee5" }, "zee5"),
    true
  );

  // Filipino/Vivamax items must not appear in Netflix
  assert.equal(
    passesPlatformContentRules({ title: "18th Rose", country: "Philippines", language: "Filipino", platform: "Netflix" }, "netflix"),
    false
  );
  assert.equal(
    passesPlatformContentRules({ title: "18th Rose", country: "Philippines", language: "Filipino", platform: "Vivamax" }, "vivamax"),
    true
  );

  // Chorki rejects non-Bangla Hindi items
  assert.equal(
    passesPlatformContentRules({ title: "72 HOURS (2026) [ORG Hindi]", language: "Hindi", source: "movielinkbd" }, "chorki"),
    false
  );
  assert.equal(
    passesPlatformContentRules({ title: "Feu Complete Saga (2026)", language: "Bangla", source: "movielinkbd" }, "chorki"),
    true
  );
});

test("doesResolvedPlatformAllow enforces Disney+ vs Hulu exclusivity, Apple TV+ fail-closed, and cross-index exclusions", () => {
  const percyResolved = { owners: ["disney"], authoritative: true, source: "tvmaze" };
  assert.equal(doesResolvedPlatformAllow(percyResolved, "disney"), true);
  assert.equal(doesResolvedPlatformAllow(percyResolved, "hulu"), false);

  const goodAmericanFamily = { owners: ["hulu"], authoritative: true, source: "tvmaze" };
  assert.equal(doesResolvedPlatformAllow(goodAmericanFamily, "hulu"), true);
  assert.equal(doesResolvedPlatformAllow(goodAmericanFamily, "disney"), false);

  // Hulu-only JustWatch film must not leak into Disney+
  const grimcutty = { owners: ["hulu"], authoritative: false, source: "justwatch:US" };
  assert.equal(doesResolvedPlatformAllow(grimcutty, "disney"), false);
  assert.equal(doesResolvedPlatformAllow(grimcutty, "hulu"), true);

  // Apple TV+ is fail-closed unless Apple TV+ SVOD or _verifiedAppleTv is present
  assert.equal(doesResolvedPlatformAllow(null, "appletv", { title: "One Mile" }), false);
  assert.equal(doesResolvedPlatformAllow({ owners: [], authoritative: false }, "appletv", { title: "Rahu Ketu" }), false);
  assert.equal(doesResolvedPlatformAllow({ owners: ["appletv"], authoritative: true }, "appletv", { title: "Severance" }), true);
  assert.equal(doesResolvedPlatformAllow(null, "appletv", { title: "Ted Lasso", _verifiedAppleTv: true }), true);

  const excl = {
    blockedIds: new Set(["999"]),
    blockedTitles: new Set(["18th rose"])
  };
  assert.equal(
    doesResolvedPlatformAllow(null, "netflix", { subjectId: "123", title: "18th Rose" }, excl),
    false
  );
});

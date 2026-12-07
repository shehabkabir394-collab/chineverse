import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import {
  buildNightlyLinkUrls,
  extractApkFromZipBuffer,
  getGithubApkConfig
} from "./github-apk.js";

function makeSyntheticZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const rawBuf = Buffer.from(item.data);
    const compressed = item.deflate ? deflateRawSync(rawBuf) : rawBuf;
    const method = item.deflate ? 8 : 0;

    // Local header (30 + name) — use 0 in local header sizes when simulateDataDescriptor is true
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(item.simulateDataDescriptor ? 0x08 : 0x00, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(item.simulateDataDescriptor ? 0 : compressed.length, 18);
    lh.writeUInt32LE(item.simulateDataDescriptor ? 0 : rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    const dd = item.simulateDataDescriptor ? Buffer.alloc(16) : Buffer.alloc(0);
    if (item.simulateDataDescriptor) {
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(compressed.length, 8);
      dd.writeUInt32LE(rawBuf.length, 12);
    }

    localParts.push(lh, nameBuf, compressed, dd);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(item.simulateDataDescriptor ? 0x08 : 0x00, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    centralParts.push(cd, nameBuf);
    offset += lh.length + nameBuf.length + compressed.length + dd.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test("extractApkFromZipBuffer extracts deflated .apk entry even with data-descriptor local sizes", () => {
  const fakeApkPayload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("ANDROID-APK-DATA-TEST")]);
  const zip = makeSyntheticZip([
    { name: "README.txt", data: "ignored", deflate: false },
    { name: "MovieStreamBD.apk", data: fakeApkPayload, deflate: true, simulateDataDescriptor: true }
  ]);

  const out = extractApkFromZipBuffer(zip, "MovieStreamBD.apk");
  assert.equal(out.fileName, "MovieStreamBD.apk");
  assert.deepEqual(out.buffer, fakeApkPayload);
});

test("buildNightlyLinkUrls constructs run and workflow URLs cleanly", () => {
  const urls = buildNightlyLinkUrls({
    repo: "shehabkabir394-collab/chineverse",
    workflow: "build-android-apk.yml",
    branch: "main",
    artifactName: "MovieStreamBD-Android-APK",
    runId: 47785360522
  });
  assert.equal(urls.length, 2);
  assert.equal(urls[0], "https://nightly.link/shehabkabir394-collab/chineverse/actions/runs/47785360522/MovieStreamBD-Android-APK.zip");
  assert.equal(urls[1], "https://nightly.link/shehabkabir394-collab/chineverse/workflows/build-android-apk/main/MovieStreamBD-Android-APK.zip");
});

test("getGithubApkConfig uses defaults for shehabkabir394-collab/chineverse", () => {
  const cfg = getGithubApkConfig({});
  assert.equal(cfg.repo, "shehabkabir394-collab/chineverse");
  assert.equal(cfg.workflow, "build-android-apk");
  assert.equal(cfg.branch, "main");
  assert.equal(cfg.artifactName, "MovieStreamBD-Android-APK");
});

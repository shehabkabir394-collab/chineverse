import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

export const DEFAULT_GITHUB_APK_REPO = "shehabkabir394-collab/chineverse";
export const DEFAULT_GITHUB_APK_WORKFLOW = "build-android-apk";
export const DEFAULT_GITHUB_APK_BRANCH = "main";
export const DEFAULT_GITHUB_APK_ARTIFACT = "MovieStreamBD-Android-APK";
export const DEFAULT_APK_FILENAME = "MovieStreamBD.apk";

const META_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_RETRY_MS = 60 * 1000;
const DISK_CACHE_APK_PATH = path.join(os.tmpdir(), "moviestreambd-github-app.apk");
const DISK_CACHE_META_PATH = path.join(os.tmpdir(), "moviestreambd-github-app.json");

let cachedMeta = null;
let metaInFlight = null;
let cachedApk = null; // { buffer, fileName, sizeBytes, runId, artifactId, buildNumber, updatedAt, source, sha256 }
let apkInFlight = null;

export function getGithubApkConfig(env = process.env) {
  const repo = String(env.GITHUB_APK_REPO || DEFAULT_GITHUB_APK_REPO).trim() || DEFAULT_GITHUB_APK_REPO;
  const workflow = String(env.GITHUB_APK_WORKFLOW || DEFAULT_GITHUB_APK_WORKFLOW).trim() || DEFAULT_GITHUB_APK_WORKFLOW;
  const branch = String(env.GITHUB_APK_BRANCH || DEFAULT_GITHUB_APK_BRANCH).trim() || DEFAULT_GITHUB_APK_BRANCH;
  const artifactName = String(env.GITHUB_APK_ARTIFACT || DEFAULT_GITHUB_APK_ARTIFACT).trim() || DEFAULT_GITHUB_APK_ARTIFACT;
  const customApkUrl = String(env.ANDROID_APK_URL || "").trim();
  const githubToken = String(env.GITHUB_TOKEN || "").trim();
  return {
    repo,
    workflow,
    branch,
    artifactName,
    customApkUrl: /^https?:\/\//i.test(customApkUrl) ? customApkUrl : "",
    githubToken
  };
}

/**
 * Pure Node.js ZIP extractor using Central Directory + node:zlib.
 * Handles GitHub Actions artifact ZIPs (including data-descriptor entries where local header sizes are 0).
 */
export function extractApkFromZipBuffer(zipBuffer, preferredName = "") {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error("Invalid ZIP archive buffer");
  }

  // Locate End of Central Directory (PK\x05\x06) searching backwards from end (max comment 64KB)
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (
      zipBuffer[i] === 0x50 &&
      zipBuffer[i + 1] === 0x4b &&
      zipBuffer[i + 2] === 0x05 &&
      zipBuffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("ZIP End of Central Directory not found");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  if (cdOffset >= zipBuffer.length) {
    throw new Error("Invalid ZIP Central Directory offset");
  }

  let cursor = cdOffset;
  let fallbackCandidate = null;
  const prefLower = String(preferredName || "").toLowerCase();

  for (let idx = 0; idx < totalEntries && cursor + 46 <= zipBuffer.length; idx++) {
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const fileName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!/\.apk$/i.test(fileName)) continue;

    const entry = { fileName, method, compressedSize, uncompressedSize, localHeaderOffset };
    if (prefLower && path.basename(fileName).toLowerCase() === prefLower) {
      fallbackCandidate = entry;
      break;
    }
    if (!fallbackCandidate) fallbackCandidate = entry;
  }

  if (!fallbackCandidate) {
    throw new Error("No .apk file found inside GitHub artifact archive");
  }

  const lh = fallbackCandidate.localHeaderOffset;
  if (lh + 30 > zipBuffer.length || zipBuffer.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error("Invalid ZIP local file header");
  }
  const lhNameLen = zipBuffer.readUInt16LE(lh + 26);
  const lhExtraLen = zipBuffer.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + lhNameLen + lhExtraLen;
  const dataEnd = dataStart + fallbackCandidate.compressedSize;
  if (dataEnd > zipBuffer.length) {
    throw new Error("Truncated ZIP entry payload");
  }

  const compressedSlice = zipBuffer.subarray(dataStart, dataEnd);
  let outBuffer;
  if (fallbackCandidate.method === 0) {
    outBuffer = Buffer.from(compressedSlice);
  } else if (fallbackCandidate.method === 8) {
    outBuffer = inflateRawSync(compressedSlice);
  } else {
    throw new Error(`Unsupported ZIP compression method: ${fallbackCandidate.method}`);
  }

  // Android APKs are ZIP containers starting with PK\x03\x04
  if (outBuffer.length < 4 || outBuffer[0] !== 0x50 || outBuffer[1] !== 0x4b) {
    throw new Error("Extracted file is not a valid Android APK");
  }

  return {
    fileName: path.basename(fallbackCandidate.fileName) || DEFAULT_APK_FILENAME,
    buffer: outBuffer
  };
}

function buildGithubApiHeaders(token = "") {
  const headers = {
    "User-Agent": "MovieStreamBD-Server",
    Accept: "application/vnd.github+json"
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchJsonSafe(url, headers = {}, timeoutMs = 10000) {
  const res = await fetch(url, {
    headers,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  const data = await res.json().catch(() => null);
  return { ok: Boolean(data), status: res.status, data };
}

export function buildNightlyLinkUrls({ repo, workflow, branch, artifactName, runId }) {
  const wfSlug = String(workflow || "").replace(/\.ya?ml$/i, "");
  const encodedArtifact = encodeURIComponent(artifactName);
  const urls = [];
  if (runId) {
    urls.push(`https://nightly.link/${repo}/actions/runs/${runId}/${encodedArtifact}.zip`);
  }
  if (wfSlug && branch) {
    urls.push(`https://nightly.link/${repo}/workflows/${encodeURIComponent(wfSlug)}/${encodeURIComponent(branch)}/${encodedArtifact}.zip`);
  }
  return [...new Set(urls)];
}

async function resolveLatestGithubApkMeta(cfg) {
  const headers = buildGithubApiHeaders(cfg.githubToken);

  // 1. Check GitHub Releases first (permanent direct .apk assets if published)
  try {
    const rel = await fetchJsonSafe(`https://api.github.com/repos/${cfg.repo}/releases/latest`, headers, 9000);
    if (rel.ok && Array.isArray(rel.data?.assets)) {
      const apkAsset = rel.data.assets.find(a => /\.apk$/i.test(String(a?.name || "")) && a?.browser_download_url);
      if (apkAsset) {
        return {
          available: true,
          source: "github-release",
          fileName: apkAsset.name || DEFAULT_APK_FILENAME,
          sizeBytes: Number(apkAsset.size || 0) || 0,
          buildNumber: rel.data.tag_name || rel.data.name || "",
          updatedAt: apkAsset.updated_at || rel.data.published_at || "",
          runId: `release-${rel.data.id || apkAsset.id}`,
          artifactId: String(apkAsset.id || ""),
          htmlUrl: rel.data.html_url || `https://github.com/${cfg.repo}/releases`,
          directApkUrls: [apkAsset.browser_download_url],
          zipDownloadUrls: []
        };
      }
    }
  } catch {}

  // 2. Check GitHub Actions workflow runs for the configured APK build workflow
  const wfCandidates = [`${cfg.workflow}.yml`, `${cfg.workflow}.yaml`];
  let matchedRun = null;

  for (const wfFile of wfCandidates) {
    try {
      const runsRes = await fetchJsonSafe(
        `https://api.github.com/repos/${cfg.repo}/actions/workflows/${encodeURIComponent(wfFile)}/runs?branch=${encodeURIComponent(cfg.branch)}&status=success&per_page=3`,
        headers,
        10000
      );
      if (runsRes.ok && Array.isArray(runsRes.data?.workflow_runs) && runsRes.data.workflow_runs.length > 0) {
        matchedRun = runsRes.data.workflow_runs[0];
        break;
      }
    } catch {}
  }

  if (!matchedRun) {
    try {
      const allRuns = await fetchJsonSafe(
        `https://api.github.com/repos/${cfg.repo}/actions/runs?branch=${encodeURIComponent(cfg.branch)}&status=success&per_page=10`,
        headers,
        10000
      );
      const list = Array.isArray(allRuns.data?.workflow_runs) ? allRuns.data.workflow_runs : [];
      matchedRun =
        list.find(r => /build-android-apk|android-apk/i.test(String(r?.path || r?.name || ""))) || null;
    } catch {}
  }

  if (matchedRun?.id) {
    try {
      const artRes = await fetchJsonSafe(
        `https://api.github.com/repos/${cfg.repo}/actions/runs/${matchedRun.id}/artifacts`,
        headers,
        10000
      );
      const artifacts = Array.isArray(artRes.data?.artifacts) ? artRes.data.artifacts : [];
      const artifact =
        artifacts.find(a => !a.expired && a.name === cfg.artifactName) ||
        artifacts.find(a => !a.expired && /apk/i.test(String(a?.name || "")));
      if (artifact) {
        const wfName = String(matchedRun.path || cfg.workflow).split("/").pop() || cfg.workflow;
        const zipUrls = buildNightlyLinkUrls({
          repo: cfg.repo,
          workflow: wfName,
          branch: matchedRun.head_branch || cfg.branch,
          artifactName: artifact.name,
          runId: matchedRun.id
        });
        if (cfg.githubToken && artifact.archive_download_url) {
          zipUrls.push(artifact.archive_download_url);
        }
        return {
          available: true,
          source: "github-actions",
          fileName: DEFAULT_APK_FILENAME,
          sizeBytes: Number(artifact.size_in_bytes || 0) || 0,
          buildNumber: matchedRun.run_number ? `#${matchedRun.run_number}` : "",
          updatedAt: artifact.updated_at || matchedRun.updated_at || "",
          runId: String(matchedRun.id),
          artifactId: String(artifact.id),
          artifactName: artifact.name,
          headSha: String(matchedRun.head_sha || "").slice(0, 7),
          htmlUrl: matchedRun.html_url || `https://github.com/${cfg.repo}/actions`,
          directApkUrls: [],
          zipDownloadUrls: zipUrls
        };
      }
    } catch {}
  }

  // 3. Fallback: direct nightly.link URL without API lookup
  return {
    available: true,
    source: "github-actions",
    fileName: DEFAULT_APK_FILENAME,
    sizeBytes: 0,
    buildNumber: "",
    updatedAt: "",
    runId: "",
    artifactId: "",
    artifactName: cfg.artifactName,
    htmlUrl: `https://github.com/${cfg.repo}/actions`,
    directApkUrls: [],
    zipDownloadUrls: buildNightlyLinkUrls({
      repo: cfg.repo,
      workflow: cfg.workflow,
      branch: cfg.branch,
      artifactName: cfg.artifactName
    })
  };
}

export async function getLatestGithubApkMeta(forceRefresh = false) {
  const cfg = getGithubApkConfig();
  if (cfg.customApkUrl) {
    return {
      available: true,
      source: "custom",
      customApkUrl: cfg.customApkUrl,
      fileName: DEFAULT_APK_FILENAME,
      sizeBytes: 0,
      buildNumber: "",
      updatedAt: ""
    };
  }

  const now = Date.now();
  if (!forceRefresh && cachedMeta && cachedMeta.expiresAt > now) {
    return cachedMeta.value;
  }
  if (metaInFlight) return metaInFlight;

  metaInFlight = resolveLatestGithubApkMeta(cfg)
    .then(value => {
      cachedMeta = {
        value,
        expiresAt: Date.now() + (value?.available ? META_TTL_MS : NEGATIVE_RETRY_MS)
      };
      return value;
    })
    .finally(() => {
      metaInFlight = null;
    });

  return metaInFlight;
}

function loadDiskCachedApk() {
  try {
    if (!fs.existsSync(DISK_CACHE_APK_PATH) || !fs.existsSync(DISK_CACHE_META_PATH)) return null;
    const meta = JSON.parse(fs.readFileSync(DISK_CACHE_META_PATH, "utf8"));
    const buf = fs.readFileSync(DISK_CACHE_APK_PATH);
    if (!buf.length || buf[0] !== 0x50 || buf[1] !== 0x4b) return null;
    return {
      ...meta,
      buffer: buf,
      sizeBytes: buf.length
    };
  } catch {
    return null;
  }
}

function saveDiskCachedApk(entry) {
  try {
    fs.writeFileSync(DISK_CACHE_APK_PATH, entry.buffer);
    fs.writeFileSync(
      DISK_CACHE_META_PATH,
      JSON.stringify({
        fileName: entry.fileName,
        sizeBytes: entry.sizeBytes,
        runId: entry.runId || "",
        artifactId: entry.artifactId || "",
        buildNumber: entry.buildNumber || "",
        updatedAt: entry.updatedAt || "",
        source: entry.source || "github-actions"
      })
    );
  } catch {}
}

export function getCachedApkSummary() {
  if (cachedApk?.buffer?.length) {
    return {
      sizeBytes: cachedApk.sizeBytes,
      buildNumber: cachedApk.buildNumber,
      updatedAt: cachedApk.updatedAt,
      fileName: cachedApk.fileName
    };
  }
  const disk = loadDiskCachedApk();
  if (disk) {
    cachedApk = disk;
    return {
      sizeBytes: disk.sizeBytes,
      buildNumber: disk.buildNumber,
      updatedAt: disk.updatedAt,
      fileName: disk.fileName
    };
  }
  return null;
}

export async function getResolvedGithubApkBinary(forceRefresh = false) {
  const cfg = getGithubApkConfig();
  const meta = await getLatestGithubApkMeta(forceRefresh);

  if (!cachedApk) {
    const disk = loadDiskCachedApk();
    if (disk) cachedApk = disk;
  }

  const cacheMatchesLatest =
    cachedApk?.buffer?.length &&
    (!meta?.runId || !cachedApk.runId || cachedApk.runId === meta.runId) &&
    (!meta?.artifactId || !cachedApk.artifactId || cachedApk.artifactId === meta.artifactId);

  if (!forceRefresh && cacheMatchesLatest) {
    return cachedApk;
  }

  if (apkInFlight) return apkInFlight;

  apkInFlight = (async () => {
    const dlHeaders = {
      "User-Agent": "MovieStreamBD-Server"
    };

    // Try direct .apk URLs first (Release asset or custom URL)
    const directCandidates = [
      ...(meta?.directApkUrls || []),
      ...(cfg.customApkUrl ? [cfg.customApkUrl] : [])
    ];
    for (const url of directCandidates) {
      try {
        const res = await fetch(url, {
          headers: dlHeaders,
          redirect: "follow",
          signal: AbortSignal.timeout(45000)
        });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 500_000 && buf[0] === 0x50 && buf[1] === 0x4b) {
          const entry = {
            buffer: buf,
            fileName: meta?.fileName || DEFAULT_APK_FILENAME,
            sizeBytes: buf.length,
            runId: meta?.runId || "",
            artifactId: meta?.artifactId || "",
            buildNumber: meta?.buildNumber || "",
            updatedAt: meta?.updatedAt || new Date().toISOString(),
            source: meta?.source || "github-release"
          };
          cachedApk = entry;
          saveDiskCachedApk(entry);
          return entry;
        }
      } catch {}
    }

    // Try GitHub Actions artifact ZIP URLs and extract the .apk directly
    for (const zipUrl of meta?.zipDownloadUrls || []) {
      try {
        const reqHeaders = { ...dlHeaders };
        if (cfg.githubToken && /api\.github\.com/i.test(zipUrl)) {
          reqHeaders.Authorization = `Bearer ${cfg.githubToken}`;
        }
        const res = await fetch(zipUrl, {
          headers: reqHeaders,
          redirect: "follow",
          signal: AbortSignal.timeout(45000)
        });
        if (!res.ok) continue;
        const ct = String(res.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("text/html")) continue;
        const zipBuf = Buffer.from(await res.arrayBuffer());
        const extracted = extractApkFromZipBuffer(zipBuf, DEFAULT_APK_FILENAME);
        const entry = {
          buffer: extracted.buffer,
          fileName: extracted.fileName || DEFAULT_APK_FILENAME,
          sizeBytes: extracted.buffer.length,
          runId: meta?.runId || "",
          artifactId: meta?.artifactId || "",
          buildNumber: meta?.buildNumber || "",
          updatedAt: meta?.updatedAt || new Date().toISOString(),
          source: meta?.source || "github-actions"
        };
        cachedApk = entry;
        saveDiskCachedApk(entry);
        return entry;
      } catch {}
    }

    if (cachedApk?.buffer?.length) {
      return cachedApk;
    }
    return null;
  })().finally(() => {
    apkInFlight = null;
  });

  return apkInFlight;
}

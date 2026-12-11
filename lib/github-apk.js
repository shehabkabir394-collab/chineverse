import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

export const DEFAULT_GITHUB_APK_REPO = "shehabkabir394-collab/chineverse";
export const DEFAULT_GITHUB_RELEASES_REPO = "shehabkabir394-collab/moviestreambd-releases";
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

export function normalizeCustomApkUrl(rawUrl = "") {
  const trimmed = String(rawUrl || "").trim();
  if (!/^https?:\/\//i.test(trimmed)) return "";
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    // Convert Google Drive share URLs into direct download URLs
    if (host === "drive.google.com") {
      const fileMatch = u.pathname.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
      const id = fileMatch?.[1] || u.searchParams.get("id") || "";
      if (id) {
        return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
      }
    }
    // Convert Dropbox share URLs to direct download (?dl=1)
    if (host === "www.dropbox.com" || host === "dropbox.com") {
      u.searchParams.delete("dl");
      u.searchParams.set("dl", "1");
      return u.toString();
    }
    // Convert GitHub web blob URLs to raw binary download
    if (host === "github.com" && /\/blob\/.+\.apk$/i.test(u.pathname)) {
      u.searchParams.set("raw", "1");
      return u.toString();
    }
    return u.toString();
  } catch {
    return trimmed;
  }
}

export function isValidApkBuffer(buf, minBytes = 500_000) {
  return Buffer.isBuffer(buf) && buf.length >= minBytes && buf[0] === 0x50 && buf[1] === 0x4b;
}

function readApkHeaderValid(filePath, minBytes = 500_000) {
  let fd = null;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < minBytes) return null;
    const head = Buffer.alloc(4);
    fd = fs.openSync(filePath, "r");
    const n = fs.readSync(fd, head, 0, 4, 0);
    if (n < 4 || head[0] !== 0x50 || head[1] !== 0x4b) return null;
    return st;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function findLocalApkFile(rootDir = process.cwd(), { minBytes = 500_000 } = {}) {
  const candidates = [];
  const addFile = (p, priorityBoost = 0) => {
    try {
      const abs = path.resolve(rootDir, p);
      if (!/\.apk$/i.test(abs)) return;
      const st = readApkHeaderValid(abs, minBytes);
      if (!st) return;
      const base = path.basename(abs);
      const isDebug = /debug/i.test(base) || /\/debug\//i.test(abs.replace(/\\/g, "/"));
      candidates.push({
        filePath: abs,
        fileName: base || DEFAULT_APK_FILENAME,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
        updatedAt: new Date(st.mtimeMs).toISOString(),
        isDebug,
        priorityBoost
      });
    } catch {}
  };
  const scanDir = (dirRel, priorityBoost = 0) => {
    try {
      const absDir = path.resolve(rootDir, dirRel);
      if (!fs.existsSync(absDir)) return;
      for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (entry.isFile() && /\.apk$/i.test(entry.name)) {
          addFile(path.join(absDir, entry.name), priorityBoost);
        }
      }
    } catch {}
  };

  scanDir(".", 20);
  scanDir("downloads", 30);
  scanDir("apk", 30);
  scanDir("public", 25);
  scanDir("data", 15);
  scanDir("android-app", 20);
  scanDir("android-app/android/app/build/outputs/apk/release", 35);
  scanDir("android-app/android/app/build/outputs/apk/debug", 10);
  scanDir("android/app/build/outputs/apk/release", 35);
  scanDir("android/app/build/outputs/apk/debug", 10);

  if (!candidates.length) return null;
  // Deduplicate by resolved path, then pick newest (preferring release over debug if built together)
  const unique = [...new Map(candidates.map(c => [c.filePath, c])).values()];
  unique.sort((a, b) => {
    const timeDiff = b.mtimeMs - a.mtimeMs;
    if (Math.abs(timeDiff) > 60_000) return timeDiff;
    if (a.isDebug !== b.isDebug) return a.isDebug ? 1 : -1;
    return b.priorityBoost - a.priorityBoost || timeDiff;
  });

  const best = unique[0];
  return {
    available: true,
    source: "local-apk",
    filePath: best.filePath,
    fileName: best.fileName,
    sizeBytes: best.sizeBytes,
    buildNumber: "",
    updatedAt: best.updatedAt,
    runId: `local-${Math.round(best.mtimeMs)}-${best.sizeBytes}`,
    artifactId: best.fileName
  };
}

export function getGithubApkConfig(env = process.env) {
  const repo = String(env.GITHUB_APK_REPO || DEFAULT_GITHUB_APK_REPO).trim() || DEFAULT_GITHUB_APK_REPO;
  const releasesRepo = String(env.GITHUB_RELEASES_REPO || DEFAULT_GITHUB_RELEASES_REPO).trim() || DEFAULT_GITHUB_RELEASES_REPO;
  const workflow = String(env.GITHUB_APK_WORKFLOW || DEFAULT_GITHUB_APK_WORKFLOW).trim() || DEFAULT_GITHUB_APK_WORKFLOW;
  const branch = String(env.GITHUB_APK_BRANCH || DEFAULT_GITHUB_APK_BRANCH).trim() || DEFAULT_GITHUB_APK_BRANCH;
  const artifactName = String(env.GITHUB_APK_ARTIFACT || DEFAULT_GITHUB_APK_ARTIFACT).trim() || DEFAULT_GITHUB_APK_ARTIFACT;
  const customApkUrl = normalizeCustomApkUrl(env.ANDROID_APK_URL || "");
  const githubToken = String(env.GITHUB_TOKEN || "").trim();
  return {
    repo,
    releasesRepo,
    workflow,
    branch,
    artifactName,
    customApkUrl,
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

  // 1. Check recent GitHub Releases first across dedicated releases repo + main repo (permanent direct .apk assets)
  const releaseRepos = [...new Set([cfg.releasesRepo, cfg.repo].filter(Boolean))];
  const releaseCandidates = [];
  await Promise.all(
    releaseRepos.map(async relRepo => {
      try {
        const relList = await fetchJsonSafe(`https://api.github.com/repos/${relRepo}/releases?per_page=5`, headers, 9000);
        const releases = Array.isArray(relList.data) ? relList.data : [];
        for (const rel of releases) {
          if (rel?.draft || !Array.isArray(rel?.assets)) continue;
          const apkAssets = rel.assets.filter(a => /\.apk$/i.test(String(a?.name || "")) && a?.browser_download_url);
          if (!apkAssets.length) continue;
          const preferredAsset =
            apkAssets.find(a => !/-latest\.apk$/i.test(String(a.name || ""))) || apkAssets[0];
          const directApkUrls = [...new Set([
            preferredAsset.browser_download_url,
            ...apkAssets.map(a => a.browser_download_url)
          ])];
          const updatedAt = preferredAsset.updated_at || rel.published_at || rel.created_at || "";
          releaseCandidates.push({
            available: true,
            source: "github-release",
            fileName: preferredAsset.name || DEFAULT_APK_FILENAME,
            sizeBytes: Number(preferredAsset.size || 0) || 0,
            buildNumber: rel.tag_name || rel.name || "",
            updatedAt,
            runId: `release-${relRepo}-${rel.id || preferredAsset.id}`,
            artifactId: String(preferredAsset.id || ""),
            htmlUrl: rel.html_url || `https://github.com/${relRepo}/releases`,
            directApkUrls,
            zipDownloadUrls: []
          });
        }
      } catch {}
    })
  );
  if (releaseCandidates.length) {
    releaseCandidates.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
    return releaseCandidates[0];
  }

  // 2. Check GitHub Actions workflow runs across configured & android-apk workflows, picking the newest build
  const wfCandidates = [...new Set([`${cfg.workflow}.yml`, `${cfg.workflow}.yaml`, "android-apk.yml"])];
  const candidateRuns = [];

  await Promise.all(
    wfCandidates.map(async wfFile => {
      try {
        const runsRes = await fetchJsonSafe(
          `https://api.github.com/repos/${cfg.repo}/actions/workflows/${encodeURIComponent(wfFile)}/runs?branch=${encodeURIComponent(cfg.branch)}&status=success&per_page=3`,
          headers,
          10000
        );
        if (runsRes.ok && Array.isArray(runsRes.data?.workflow_runs)) {
          for (const r of runsRes.data.workflow_runs) {
            if (r?.id) candidateRuns.push(r);
          }
        }
      } catch {}
    })
  );

  if (!candidateRuns.length) {
    try {
      const allRuns = await fetchJsonSafe(
        `https://api.github.com/repos/${cfg.repo}/actions/runs?branch=${encodeURIComponent(cfg.branch)}&status=success&per_page=10`,
        headers,
        10000
      );
      const list = Array.isArray(allRuns.data?.workflow_runs) ? allRuns.data.workflow_runs : [];
      for (const r of list) {
        if (/build-android-apk|android-apk|apk/i.test(String(r?.path || r?.name || ""))) {
          candidateRuns.push(r);
        }
      }
    } catch {}
  }

  candidateRuns.sort((a, b) => Date.parse(b.updated_at || b.created_at || 0) - Date.parse(a.updated_at || a.created_at || 0));

  for (const matchedRun of candidateRuns.slice(0, 4)) {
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
    let customFileName = DEFAULT_APK_FILENAME;
    try {
      const base = path.basename(new URL(cfg.customApkUrl).pathname || "");
      if (/\.apk$/i.test(base)) customFileName = base;
    } catch {}
    return {
      available: true,
      source: "custom",
      customApkUrl: cfg.customApkUrl,
      fileName: customFileName,
      sizeBytes: 0,
      buildNumber: "",
      updatedAt: "",
      runId: `custom-${Buffer.from(cfg.customApkUrl).toString("base64url").slice(0, 16)}`
    };
  }

  const localApk = findLocalApkFile();
  if (localApk) {
    return localApk;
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
  const localApk = findLocalApkFile();
  if (localApk) {
    return {
      sizeBytes: localApk.sizeBytes,
      buildNumber: "",
      updatedAt: localApk.updatedAt,
      fileName: localApk.fileName,
      runId: localApk.runId,
      source: "local-apk"
    };
  }
  if (cachedApk?.buffer?.length) {
    return {
      sizeBytes: cachedApk.sizeBytes,
      buildNumber: cachedApk.buildNumber,
      updatedAt: cachedApk.updatedAt,
      fileName: cachedApk.fileName,
      runId: cachedApk.runId || "",
      source: cachedApk.source || "github-actions"
    };
  }
  const disk = loadDiskCachedApk();
  if (disk) {
    cachedApk = disk;
    return {
      sizeBytes: disk.sizeBytes,
      buildNumber: disk.buildNumber,
      updatedAt: disk.updatedAt,
      fileName: disk.fileName,
      runId: disk.runId || "",
      source: disk.source || "github-actions"
    };
  }
  return null;
}

export async function getResolvedGithubApkBinary(forceRefresh = false) {
  const cfg = getGithubApkConfig();
  const meta = await getLatestGithubApkMeta(forceRefresh);

  if (meta?.source === "local-apk" && meta.filePath) {
    if (!forceRefresh && cachedApk?.buffer?.length && cachedApk.runId === meta.runId) {
      return cachedApk;
    }
    try {
      const buf = fs.readFileSync(meta.filePath);
      if (isValidApkBuffer(buf)) {
        const entry = {
          buffer: buf,
          fileName: meta.fileName || DEFAULT_APK_FILENAME,
          sizeBytes: buf.length,
          runId: meta.runId,
          artifactId: meta.artifactId || "",
          buildNumber: meta.buildNumber || "",
          updatedAt: meta.updatedAt || new Date().toISOString(),
          source: "local-apk"
        };
        cachedApk = entry;
        return entry;
      }
    } catch {}
  }

  if (!cachedApk) {
    const disk = loadDiskCachedApk();
    if (disk) cachedApk = disk;
  }

  const cacheMatchesLatest =
    cachedApk?.buffer?.length &&
    (!meta?.runId || cachedApk.runId === meta.runId) &&
    (!meta?.artifactId || cachedApk.artifactId === meta.artifactId);

  if (!forceRefresh && cacheMatchesLatest) {
    return cachedApk;
  }

  if (apkInFlight) return apkInFlight;

  apkInFlight = (async () => {
    const dlHeaders = {
      "User-Agent": "MovieStreamBD-Server"
    };

    // Try direct .apk URLs first (Custom URL or Release asset)
    const directCandidates = [
      ...(cfg.customApkUrl ? [cfg.customApkUrl] : []),
      ...(meta?.directApkUrls || [])
    ];
    for (const url of directCandidates) {
      try {
        const res = await fetch(url, {
          headers: dlHeaders,
          redirect: "follow",
          signal: AbortSignal.timeout(45000)
        });
        if (!res.ok) continue;
        const ct = String(res.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("text/html")) continue;
        const rawBuf = Buffer.from(await res.arrayBuffer());
        if (!isValidApkBuffer(rawBuf)) continue;
        let finalBuf = rawBuf;
        let finalName = meta?.fileName || DEFAULT_APK_FILENAME;
        // If custom URL points to a ZIP bundle containing an APK, extract the APK transparently
        if (/\.zip(?:$|[?#])/i.test(url) || ct.includes("application/zip")) {
          try {
            const extracted = extractApkFromZipBuffer(rawBuf, DEFAULT_APK_FILENAME);
            finalBuf = extracted.buffer;
            finalName = extracted.fileName || finalName;
          } catch {}
        }
        const entry = {
          buffer: finalBuf,
          fileName: finalName,
          sizeBytes: finalBuf.length,
          runId: meta?.runId || "",
          artifactId: meta?.artifactId || "",
          buildNumber: meta?.buildNumber || "",
          updatedAt: meta?.updatedAt || new Date().toISOString(),
          source: cfg.customApkUrl && url === cfg.customApkUrl ? "custom" : (meta?.source || "github-release")
        };
        cachedApk = entry;
        saveDiskCachedApk(entry);
        return entry;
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

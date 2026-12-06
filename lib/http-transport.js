let execFilePromise = null;
let spawnPromise = null;
let streamModPromise = null;
let curlSupportsHttp2 = true;
let curlBinaryPath = "";
const curlPreferredHosts = new Map();

export const CHROME_SEC_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9,bn;q=0.8",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  "Sec-Ch-Ua": '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  "Sec-Ch-Ua-Mobile": "?0",
  "Sec-Ch-Ua-Platform": '"Windows"',
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1"
};

export function getConfiguredMlbdProxyUrl() {
  if (typeof process === "undefined" || !process.env) return "";
  const raw = String(process.env.MLBD_PROXY_URL || "").trim();
  if (!raw || /[\r\n\0\s]/.test(raw)) return "";
  try {
    const u = new URL(raw);
    const okProto = new Set(["http:", "https:", "socks4:", "socks4a:", "socks5:", "socks5h:"]);
    return okProto.has(u.protocol.toLowerCase()) ? raw : "";
  } catch {
    return "";
  }
}

export function isMlbdUpstreamUrl(rawUrl) {
  try {
    const host = new URL(String(rawUrl || "")).hostname.toLowerCase();
    return /(?:^|\.)movielinkbd\.[a-z]{2,12}$/i.test(host) || /(?:^|\.)fifadekho\.com$/i.test(host);
  } catch {
    return false;
  }
}

export function isCurlPreferredForHost(rawUrl) {
  try {
    const host = new URL(String(rawUrl || "")).hostname.toLowerCase();
    const exp = curlPreferredHosts.get(host) || 0;
    if (exp > Date.now()) return true;
    if (exp) curlPreferredHosts.delete(host);
  } catch {}
  return false;
}

export function markCurlPreferredForHost(rawUrl, ttlMs = 15 * 60 * 1000) {
  try {
    const host = new URL(String(rawUrl || "")).hostname.toLowerCase();
    if (host) curlPreferredHosts.set(host, Date.now() + ttlMs);
  } catch {}
}

export function clearCurlPreferredForHost(rawUrl) {
  try {
    const host = new URL(String(rawUrl || "")).hostname.toLowerCase();
    if (host) curlPreferredHosts.delete(host);
  } catch {}
}

async function getNodeStreamMod() {
  if (typeof process === "undefined" || !process.versions?.node) return null;
  try {
    const mod = process.getBuiltinModule?.("stream");
    if (mod?.PassThrough && mod?.Readable) return mod;
  } catch {}
  if (!streamModPromise) {
    const modName = "node:stream";
    streamModPromise = import(/* @vite-ignore */ modName).catch(() => null);
  }
  return await streamModPromise;
}

async function getChildProcessMod() {
  if (typeof process === "undefined" || !process.versions?.node) return null;
  try {
    const mod = process.getBuiltinModule?.("child_process");
    if (mod?.execFile) return mod;
  } catch {}
  if (!spawnPromise) {
    const modName = "node:child_process";
    spawnPromise = import(/* @vite-ignore */ modName).catch(() => null);
  }
  return await spawnPromise;
}

async function getExecFile() {
  const mod = await getChildProcessMod();
  if (mod?.execFile) return mod.execFile;
  if (!execFilePromise) {
    const modName = "node:child_process";
    execFilePromise = import(/* @vite-ignore */ modName)
      .then(m => m?.execFile || null)
      .catch(() => null);
  }
  return await execFilePromise;
}

function resolveEffectiveProxyUrl(targetUrl, options = {}) {
  if (options.proxyUrl === false) return "";
  if (typeof options.proxyUrl === "string" && options.proxyUrl.trim()) {
    return options.proxyUrl.trim();
  }
  const configured = getConfiguredMlbdProxyUrl();
  if (!configured) return "";
  if (options.useMlbdProxy === true || (options.useMlbdProxy !== false && isMlbdUpstreamUrl(targetUrl))) {
    return configured;
  }
  return "";
}

function sanitizeCurlHeaders(headersObj) {
  const out = [];
  if (!headersObj) return out;
  const entries = headersObj instanceof Headers
    ? [...headersObj.entries()]
    : (typeof headersObj === "object" ? Object.entries(headersObj) : []);
  for (const [k, v] of entries) {
    if (v == null || v === "") continue;
    const cleanKey = String(k).replace(/[\r\n:]+/g, "").trim();
    const cleanVal = String(v).replace(/[\r\n]+/g, " ").trim();
    if (cleanKey && cleanVal) {
      out.push("-H", `${cleanKey}: ${cleanVal}`);
    }
  }
  return out;
}

export async function curlHttpRequest(targetUrl, options = {}) {
  const execFile = await getExecFile();
  if (!execFile) return null;

  let parsed;
  try {
    parsed = new URL(String(targetUrl || ""));
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  } catch {
    return null;
  }

  const method = String(options.method || "GET").toUpperCase();
  const timeoutMs = Math.max(2500, Number(options.timeoutMs) || 12000);
  const maxSec = Math.max(3, Math.ceil(timeoutMs / 1000));
  const followRedirects = options.followRedirects !== false;
  const wantBuffer = options.responseType === "buffer";
  const proxyUrl = resolveEffectiveProxyUrl(parsed.href, options);
  const marker = "__HTTP_TRANSP_META__:";
  const markerBuf = Buffer.from(`\n${marker}`, "utf8");

  const buildArgs = useHttp2 => {
    const args = [
      ...(useHttp2 ? ["--http2"] : []),
      "--ipv4",
      ...(wantBuffer ? [] : ["--compressed"]),
      "-sS",
      "--connect-timeout",
      String(Math.min(8, maxSec)),
      "--max-time",
      String(maxSec),
      "-X",
      method,
      "-w",
      `\n${marker}%{http_code}|%{url_effective}|%{redirect_url}|%{content_type}`
    ];

    if (proxyUrl) {
      args.push("-x", proxyUrl);
    }

    if (followRedirects) {
      args.push("-L", "--max-redirs", String(options.maxRedirs ?? 5));
    }

    args.push(...sanitizeCurlHeaders(options.headers));

    if (options.body != null && method !== "GET" && method !== "HEAD") {
      args.push("--data-raw", String(options.body));
    }

    args.push("--url", parsed.href);
    return args;
  };

  const runCurlOnce = (bin, args) =>
    new Promise(resolve => {
      try {
        execFile(
          bin,
          args,
          { maxBuffer: 14 * 1024 * 1024, encoding: wantBuffer ? "buffer" : "utf8", timeout: timeoutMs + 2500 },
          (err, stdout, stderr) => {
            if (wantBuffer) {
              const rawBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || "");
              const idx = rawBuf.lastIndexOf(markerBuf);
              if (idx < 0) {
                return resolve({ ok: false, enoent: err?.code === "ENOENT", stderr: String(stderr || "") });
              }
              const bodyBuf = rawBuf.subarray(0, idx);
              const metaPart = rawBuf.subarray(idx + markerBuf.length).toString("utf8").trim();
              const [codeStr = "0", effectiveUrl = parsed.href, redirectUrl = "", contentType = ""] = metaPart.split("|");
              const status = Number(codeStr) || 0;
              if (!status && err) {
                return resolve({ ok: false, enoent: false, stderr: String(stderr || "") });
              }
              let finalOrigin = parsed.origin;
              try {
                finalOrigin = new URL(effectiveUrl || parsed.href).origin;
              } catch {}
              return resolve({
                ok: true,
                data: {
                  ok: status >= 200 && status < 300,
                  status,
                  buffer: bodyBuf,
                  contentType: contentType || "",
                  finalUrl: effectiveUrl || parsed.href,
                  finalOrigin,
                  redirectUrl: redirectUrl || ""
                }
              });
            }

            const raw = typeof stdout === "string" ? stdout : "";
            const idx = raw.lastIndexOf(`\n${marker}`);
            if (idx < 0) {
              return resolve({ ok: false, enoent: err?.code === "ENOENT", stderr: String(stderr || "") });
            }
            const body = raw.slice(0, idx);
            const metaPart = raw.slice(idx + marker.length + 1).trim();
            const [codeStr = "0", effectiveUrl = parsed.href, redirectUrl = "", contentType = ""] = metaPart.split("|");
            const status = Number(codeStr) || 0;
            if (!status && err) {
              return resolve({ ok: false, enoent: false, stderr: String(stderr || "") });
            }
            let finalOrigin = parsed.origin;
            try {
              finalOrigin = new URL(effectiveUrl || parsed.href).origin;
            } catch {}
            resolve({
              ok: true,
              data: {
                ok: status >= 200 && status < 300,
                status,
                text: body,
                contentType: contentType || "",
                finalUrl: effectiveUrl || parsed.href,
                finalOrigin,
                redirectUrl: redirectUrl || ""
              }
            });
          }
        );
      } catch {
        resolve({ ok: false, enoent: false, stderr: "" });
      }
    });

  let bin = curlBinaryPath || "curl";
  let attempt = await runCurlOnce(bin, buildArgs(curlSupportsHttp2));
  if (!attempt.ok && attempt.enoent && bin === "curl") {
    bin = "/usr/bin/curl";
    attempt = await runCurlOnce(bin, buildArgs(curlSupportsHttp2));
    if (attempt.ok) curlBinaryPath = "/usr/bin/curl";
  }
  if (!attempt.ok && curlSupportsHttp2) {
    const fallback = await runCurlOnce(bin, buildArgs(false));
    if (fallback.ok) {
      curlSupportsHttp2 = false;
      if (bin !== "curl") curlBinaryPath = bin;
      return fallback.data;
    }
  }
  if (attempt.ok) {
    if (bin !== "curl") curlBinaryPath = bin;
    return attempt.data;
  }
  return null;
}

function findHeaderSeparator(buf) {
  const crlf = buf.indexOf("\r\n\r\n");
  if (crlf >= 0) return { index: crlf, len: 4 };
  const lf = buf.indexOf("\n\n");
  if (lf >= 0) return { index: lf, len: 2 };
  return null;
}

function parseRawHttpHeaderBlock(rawHeaderStr) {
  const lines = String(rawHeaderStr || "").split(/\r?\n/);
  const statusLine = lines[0] || "";
  const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s+(.*))?$/i.exec(statusLine.trim());
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const statusText = statusMatch ? String(statusMatch[2] || "").trim() : "";
  const isPreamble =
    (status >= 100 && status < 200) ||
    (status === 200 && /^connection\s+established$/i.test(statusText));
  const headers = new Headers();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (key) {
      try {
        headers.append(key, val);
      } catch {}
    }
  }
  return { status, statusText, isPreamble, headers };
}

function spawnCurlSingleHop(targetUrl, method, headersObj, abortSignal, connectTimeoutMs, useHttp2, proxyUrl) {
  return new Promise((resolve, reject) => {
    Promise.all([getChildProcessMod(), getNodeStreamMod()])
      .then(([mod, streamMod]) => {
        if (!mod?.spawn || !streamMod?.PassThrough || !streamMod?.Readable) {
          return reject(new Error("Node child_process/stream unavailable"));
        }
        const { PassThrough, Readable } = streamMod;
        if (abortSignal?.aborted) return reject(new DOMException("Aborted", "AbortError"));

        const bin = curlBinaryPath || "curl";
        const maxConnectSec = Math.max(3, Math.ceil((Number(connectTimeoutMs) || 15000) / 1000));
        const args = [
          ...(useHttp2 ? ["--http2"] : []),
          "--ipv4",
          "-sS",
          "-i",
          "--no-buffer",
          "--connect-timeout",
          String(Math.min(15, maxConnectSec)),
          ...(method === "HEAD" ? ["--head"] : ["-X", method]),
          ...(proxyUrl ? ["-x", proxyUrl] : []),
          ...sanitizeCurlHeaders(headersObj),
          "--url",
          targetUrl
        ];

        let settled = false;
        let child;
        try {
          child = mod.spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
        } catch (err) {
          return reject(err);
        }

        let headerBuf = Buffer.alloc(0);
        let stderrText = "";
        let headerParsed = false;
        let streamController = null;
        let streamClosed = false;
        const closeWebStream = (err = null) => {
          if (streamClosed) return;
          streamClosed = true;
          abortSignal?.removeEventListener("abort", onAbort);
          const ctrl = streamController;
          streamController = null;
          if (ctrl) {
            try {
              if (err) ctrl.error(err);
              else ctrl.close();
            } catch {}
          }
        };
        const enqueueWebChunk = buf => {
          if (streamClosed || !streamController || !buf || buf.length === 0) return false;
          try {
            streamController.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
            return (streamController.desiredSize ?? 1) > 0;
          } catch {
            streamClosed = true;
            streamController = null;
            try { child.kill("SIGKILL"); } catch {}
            return false;
          }
        };
        let connectTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { child.kill("SIGKILL"); } catch {}
            reject(new DOMException("Connect timeout", "TimeoutError"));
          }
        }, Math.max(3000, Number(connectTimeoutMs) || 15000));

        const onAbort = () => {
          clearTimeout(connectTimer);
          try { child.kill("SIGKILL"); } catch {}
          if (!settled) {
            settled = true;
            reject(new DOMException("Client aborted request", "AbortError"));
          } else {
            closeWebStream(new DOMException("Client aborted request", "AbortError"));
          }
        };
        abortSignal?.addEventListener("abort", onAbort, { once: true });

        child.stderr?.on("data", chunk => {
          if (stderrText.length < 2048) stderrText += chunk.toString("utf8");
        });

        child.stdout?.on("data", chunk => {
          if (headerParsed) {
            if (streamClosed) {
              try { child.kill("SIGKILL"); } catch {}
              return;
            }
            const ok = enqueueWebChunk(chunk);
            if (!ok && !streamClosed) {
              try { child.stdout.pause(); } catch {}
            }
            return;
          }

          headerBuf = Buffer.concat([headerBuf, chunk]);
          if (headerBuf.length > 131072) {
            clearTimeout(connectTimer);
            abortSignal?.removeEventListener("abort", onAbort);
            try { child.kill("SIGKILL"); } catch {}
            if (!settled) {
              settled = true;
              reject(new Error("Upstream response headers exceeded limit"));
            }
            return;
          }

          while (!headerParsed) {
            const sep = findHeaderSeparator(headerBuf);
            if (!sep) break;
            const blockStr = headerBuf.subarray(0, sep.index).toString("latin1");
            const rest = headerBuf.subarray(sep.index + sep.len);
            const parsed = parseRawHttpHeaderBlock(blockStr);
            if (parsed.isPreamble) {
              headerBuf = rest;
              continue;
            }

            headerParsed = true;
            clearTimeout(connectTimer);

            let webBody = null;
            if (method === "HEAD") {
              streamClosed = true;
              try { child.kill("SIGKILL"); } catch {}
              abortSignal?.removeEventListener("abort", onAbort);
            } else {
              const initialRest = rest.length > 0 ? Buffer.from(rest) : null;
              webBody = new ReadableStream(
                {
                  start(controller) {
                    streamController = controller;
                    if (initialRest && initialRest.length > 0) {
                      const ok = enqueueWebChunk(initialRest);
                      if (!ok && !streamClosed) {
                        try { child.stdout?.pause(); } catch {}
                      }
                    }
                  },
                  pull() {
                    if (!streamClosed) {
                      try { child.stdout?.resume(); } catch {}
                    }
                  },
                  cancel() {
                    streamClosed = true;
                    streamController = null;
                    abortSignal?.removeEventListener("abort", onAbort);
                    try { child.stdout?.pause(); } catch {}
                    try { child.kill("SIGKILL"); } catch {}
                  }
                },
                { highWaterMark: 4 }
              );
            }
            if (!settled) {
              settled = true;
              resolve({
                ok: parsed.status >= 200 && parsed.status < 300,
                status: parsed.status,
                statusText: parsed.statusText,
                url: targetUrl,
                headers: parsed.headers,
                body: webBody,
                async arrayBuffer() {
                  if (!webBody) return new ArrayBuffer(0);
                  const reader = webBody.getReader();
                  const chunks = [];
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value) chunks.push(Buffer.from(value));
                  }
                  const joined = Buffer.concat(chunks);
                  return joined.buffer.slice(joined.byteOffset, joined.byteOffset + joined.byteLength);
                },
                async text() {
                  const ab = await this.arrayBuffer();
                  return Buffer.from(ab).toString("utf8");
                }
              });
            }
          }
        });

        child.on("error", err => {
          clearTimeout(connectTimer);
          abortSignal?.removeEventListener("abort", onAbort);
          if (!settled) {
            settled = true;
            reject(err);
          } else {
            closeWebStream(err);
          }
        });

        child.on("close", code => {
          clearTimeout(connectTimer);
          abortSignal?.removeEventListener("abort", onAbort);
          if (!settled) {
            settled = true;
            const err = new Error(stderrText.trim() || `curl exited with code ${code}`);
            if (code === 1 || code === 2 || /--http2/i.test(stderrText)) err.curlHttp2Unsupported = true;
            if (/ENOENT/i.test(stderrText)) err.code = "ENOENT";
            reject(err);
          } else {
            closeWebStream();
          }
        });
      })
      .catch(reject);
  });
}

export async function curlFetchMediaResponse(targetUrl, method = "GET", headersObj = {}, abortSignal = null, options = {}) {
  const proxyUrl = resolveEffectiveProxyUrl(targetUrl, options);
  const connectTimeoutMs = Math.max(3000, Number(options.connectTimeoutMs) || 15000);
  let currentUrl = String(targetUrl || "");

  for (let hop = 0; hop < 6; hop++) {
    let resp;
    try {
      resp = await spawnCurlSingleHop(currentUrl, method, headersObj, abortSignal, connectTimeoutMs, curlSupportsHttp2, proxyUrl);
    } catch (err) {
      if (curlSupportsHttp2 && err?.curlHttp2Unsupported) {
        curlSupportsHttp2 = false;
        resp = await spawnCurlSingleHop(currentUrl, method, headersObj, abortSignal, connectTimeoutMs, false, proxyUrl);
      } else {
        throw err;
      }
    }
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      try { await resp.body?.cancel(); } catch {}
      if (!loc) return resp;
      currentUrl = new URL(loc, currentUrl).href;
      continue;
    }
    return resp;
  }
  throw new Error("Too many redirects via curl proxy");
}

export function combineAbortSignals(sigA, sigB) {
  if (!sigA) return sigB;
  if (!sigB) return sigA;
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return AbortSignal.any([sigA, sigB]);
  }
  const ctrl = new AbortController();
  const forwardAbort = src => {
    try {
      ctrl.abort(src?.reason);
    } catch {
      ctrl.abort();
    }
  };
  if (sigA.aborted) {
    forwardAbort(sigA);
    return ctrl.signal;
  }
  if (sigB.aborted) {
    forwardAbort(sigB);
    return ctrl.signal;
  }
  sigA.addEventListener("abort", () => forwardAbort(sigA), { once: true });
  sigB.addEventListener("abort", () => forwardAbort(sigB), { once: true });
  return ctrl.signal;
}

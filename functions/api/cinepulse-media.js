import {
  MOVIEBOX_PLAYER_REFERER,
  MOVIEBOX_REFERER,
  MOVIEBOX_UA,
  configureMediaSecret,
  verifyMediaToken
} from "../../moviebox-api.js";
import {
  isNonVideoPayloadHeaders,
  looksLikeErrorBodyBytes,
  parseClientRangeHeader
} from "../../lib/media-delivery.js";

import { getCinePulseUpstream } from "../../lib/cinepulse-normalize.js";

const MAX_STREAM_CHUNK = 4 * 1024 * 1024;

function buildBoundedRangeHeader(rawRange) {
  if (!rawRange) {
    return `bytes=0-${MAX_STREAM_CHUNK - 1}`;
  }
  const match = /^bytes=(\d+)-(\d*)$/i.exec(String(rawRange).trim());
  if (!match) return rawRange;
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : null;
  if (!Number.isFinite(start) || start < 0) return rawRange;
  if (requestedEnd == null || !Number.isFinite(requestedEnd)) {
    return `bytes=${start}-${start + MAX_STREAM_CHUNK - 1}`;
  }
  if (requestedEnd - start + 1 > MAX_STREAM_CHUNK) {
    return `bytes=${start}-${start + MAX_STREAM_CHUNK - 1}`;
  }
  return `bytes=${start}-${requestedEnd}`;
}

function buildDownloadDisposition(rawName) {
  const cleaned = String(rawName || "MovieStreamBD-Video.mp4")
    .replace(/[\r\n"\\/;]+/g, " ")
    .replace(/[<>:?*|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140) || "MovieStreamBD-Video.mp4";
  const withExt = /\.[a-z0-9]{2,5}$/i.test(cleaned) ? cleaned : `${cleaned}.mp4`;
  const ascii = withExt.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "") || "MovieStreamBD-Video.mp4";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(withExt)}`;
}

async function fetchMediaWithRetry(targetUrl, method, headers, retries = 1, timeoutMs = 10000) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const connectController = new AbortController();
    const timer = setTimeout(() => {
      connectController.abort(new DOMException("Connect timeout", "TimeoutError"));
    }, timeoutMs);
    try {
      const upstream = await fetch(targetUrl, {
        method,
        headers,
        redirect: "follow",
        signal: connectController.signal
      });
      clearTimeout(timer);
      if ((upstream.status >= 500 || upstream.status === 429) && attempt < retries) {
        try { await upstream.body?.cancel(); } catch {}
        await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      return upstream;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt >= retries) throw err;
      await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastError || new Error("Media upstream unavailable");
}

async function proxyMediaStream(request, targetUrl, extraHeaders = {}, forceDownload = false, customFilename = "", expectedSize = 0) {
  const headers = new Headers({
    "User-Agent": MOVIEBOX_UA,
    Accept: request.headers.get("accept") || "*/*",
    ...extraHeaders
  });
  const clientRange = request.headers.get("range") || "";
  const parsedRange = parseClientRangeHeader(clientRange);
  const isResumeRange = Boolean(parsedRange && !parsedRange.isSuffix && parsedRange.start > 0);
  if (request.method === "GET" && !forceDownload) {
    headers.set("range", buildBoundedRangeHeader(clientRange));
  } else if (clientRange) {
    headers.set("range", clientRange);
  }
  const ifRange = request.headers.get("if-range");
  if (ifRange && !forceDownload) headers.set("if-range", ifRange);

  let upstream = await fetchMediaWithRetry(targetUrl, request.method, headers, forceDownload ? 2 : 1, forceDownload ? 20000 : 10000);
  if ((upstream.status === 403 || upstream.status === 429) && extraHeaders.Referer === MOVIEBOX_PLAYER_REFERER) {
    try { await upstream.body?.cancel(); } catch {}
    for (const altRef of ["https://moviebox.ph/", MOVIEBOX_REFERER]) {
      const altHeaders = new Headers(headers);
      altHeaders.set("Referer", altRef);
      upstream = await fetchMediaWithRetry(targetUrl, request.method, altHeaders, 0, 8000);
      if (upstream.ok || upstream.status === 206) break;
      try { await upstream.body?.cancel(); } catch {}
    }
  }

  if (request.method === "GET" && isResumeRange && upstream.status === 200 && ifRange) {
    const upCl = Number(upstream.headers.get("content-length") || 0);
    if (!expectedSize || !upCl || Math.abs(upCl - expectedSize) <= 4096) {
      try { await upstream.body?.cancel(); } catch {}
      const retryHeaders = new Headers(headers);
      retryHeaders.delete("if-range");
      upstream = await fetchMediaWithRetry(targetUrl, "GET", retryHeaders, 1, 10000);
    }
  }

  if (!upstream.ok && upstream.status !== 206) {
    try { await upstream.body?.cancel(); } catch {}
    const errHeaders = new Headers({ "content-type": "text/plain; charset=utf-8" });
    const errContentRange = upstream.headers.get("content-range");
    if (errContentRange) errHeaders.set("content-range", errContentRange);
    return new Response("Media upstream unavailable", { status: upstream.status, headers: errHeaders });
  }

  const ct = (upstream.headers.get("content-type") || "").toLowerCase();
  const cl = Number(upstream.headers.get("content-length") || 0);
  if (isNonVideoPayloadHeaders({ contentType: ct, status: upstream.status, contentLength: cl })) {
    try { await upstream.body?.cancel(); } catch {}
    return new Response("Upstream returned non-video response", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }

  let bodyOut = null;
  if (request.method === "GET" && upstream.body) {
    const reader = upstream.body.getReader();
    const first = await reader.read();
    if (first?.value && first.value.byteLength > 0 && looksLikeErrorBodyBytes(first.value)) {
      try { await reader.cancel(); } catch {}
      return new Response("Upstream returned invalid HTML/JSON media response", {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
    bodyOut = new ReadableStream({
      async start(controller) {
        try {
          if (first?.value && first.value.byteLength > 0) {
            controller.enqueue(first.value);
          }
          if (!first?.done) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) controller.enqueue(value);
            }
          }
          controller.close();
        } catch (err) {
          try { await reader.cancel(); } catch {}
          controller.error(err);
        }
      },
      cancel() {
        return reader.cancel().catch(() => {});
      }
    });
  }

  const responseHeaders = new Headers();
  for (const name of ["content-type", "content-length", "content-range", "accept-ranges", ...(forceDownload ? [] : ["etag"]), "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  if (!ct || ct.includes("octet-stream")) {
    responseHeaders.set("content-type", "video/mp4");
  }
  if (!upstream.headers.get("accept-ranges")) {
    responseHeaders.set("accept-ranges", "bytes");
  }
  responseHeaders.set("access-control-allow-origin", "*");
  responseHeaders.set("access-control-expose-headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag");
  if (forceDownload) {
    const etagName = String(customFilename || "download").toLowerCase().trim();
    responseHeaders.set("etag", `"msbd-cf-${etagName.length}-${Math.max(0, Number(expectedSize) || cl || 0)}"`);
    responseHeaders.set("content-disposition", buildDownloadDisposition(customFilename));
    responseHeaders.set("cache-control", "private, no-store");
  } else {
    responseHeaders.set("vary", "Range");
    responseHeaders.set("cache-control", "public, max-age=1800, s-maxage=3600, stale-while-revalidate=600, no-transform");
  }
  responseHeaders.set("x-content-type-options", "nosniff");

  return new Response(request.method === "HEAD" ? null : bodyOut, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders
  });
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  configureMediaSecret(env?.MEDIA_PROXY_SECRET);

  const incoming = new URL(request.url);
  const forceDownload = incoming.searchParams.get("download") === "1";
  const customFilename = incoming.searchParams.get("filename") || "";
  const mbToken = incoming.searchParams.get("mb") || "";

  if (mbToken) {
    const targetUrl = verifyMediaToken(mbToken);
    if (!targetUrl) {
      return new Response("Invalid or expired media token", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    try {
      return await proxyMediaStream(request, targetUrl, { Referer: MOVIEBOX_PLAYER_REFERER }, forceDownload, customFilename);
    } catch (error) {
      return new Response(
        error?.name === "TimeoutError" ? "Media upstream timed out" : "Media upstream unavailable",
        { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } }
      );
    }
  }

  const apiKey = env?.CINEPULSE_API_KEY;
  const cpUpstream = getCinePulseUpstream(env);
  const token = incoming.searchParams.get("t") || "";
  if (!apiKey || !cpUpstream || !/^cp1[A-Za-z0-9._~-]{8,2048}$/.test(token)) {
    return new Response("Invalid or missing media token", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  try {
    return await proxyMediaStream(
      request,
      `${cpUpstream}/api/mb-stream.mp4?t=${encodeURIComponent(token)}`,
      { "x-api-key": apiKey },
      forceDownload,
      customFilename
    );
  } catch (error) {
    return new Response(
      error?.name === "TimeoutError" ? "Media upstream timed out" : "Media upstream unavailable",
      { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } }
    );
  }
}

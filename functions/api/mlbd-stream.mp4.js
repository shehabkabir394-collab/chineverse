import { MOVIEBOX_UA, configureMediaSecret } from "../../moviebox-api.js";
import { MLBD_MIRRORS, getActiveMlbdReferer, resolveSafeMlbdToken } from "../../movielinkbd-api.js";
import { parseClientRangeHeader } from "../../lib/media-delivery.js";
import { sanitizeMovieStreamFilename } from "../../lib/mlbd-gateway.js";

function buildDownloadDisposition(rawName) {
  const withExt = sanitizeMovieStreamFilename(rawName, "MovieStreamBD-Video.mp4");
  const ascii = withExt.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "") || "MovieStreamBD-Video.mp4";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(withExt)}`;
}

async function fetchWithConnectTimeout(url, method, headers, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException("Connect timeout", "TimeoutError")), timeoutMs);
  try {
    return await fetch(url, { method, headers, redirect: "follow", signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD" }
    });
  }
  configureMediaSecret(env?.MEDIA_PROXY_SECRET);
  const url = new URL(request.url);
  const token = String(url.searchParams.get("t") || "").trim();
  const targetUrl = resolveSafeMlbdToken(token);
  if (!targetUrl) {
    return new Response("Invalid or expired MovieStreamBD media token", {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }

  const reqHeaders = new Headers({
    "User-Agent": MOVIEBOX_UA,
    Accept: request.headers.get("accept") || "*/*",
    Referer: getActiveMlbdReferer()
  });
  const range = request.headers.get("range") || "";
  const parsedRange = parseClientRangeHeader(range);
  const isResumeRange = Boolean(parsedRange && !parsedRange.isSuffix && parsedRange.start > 0);
  if (range) reqHeaders.set("Range", range);
  const ifRange = request.headers.get("if-range");
  if (ifRange) reqHeaders.set("If-Range", ifRange);

  try {
    let upstream = await fetchWithConnectTimeout(targetUrl, request.method, reqHeaders, 30000);
    if (request.method === "HEAD" && !upstream.ok) {
      try { await upstream.body?.cancel(); } catch {}
      const probeHeaders = new Headers(reqHeaders);
      probeHeaders.delete("If-Range");
      probeHeaders.set("Range", "bytes=0-0");
      upstream = await fetchWithConnectTimeout(targetUrl, "GET", probeHeaders, 20000);
      try { await upstream.body?.cancel(); } catch {}
    }
    if (upstream.status === 403 || upstream.status === 429) {
      try { await upstream.body?.cancel(); } catch {}
      const triedRef = reqHeaders.get("Referer") || "";
      for (const mirror of MLBD_MIRRORS.slice(0, 4)) {
        const altRef = `${mirror.baseUrl}/`;
        if (altRef === triedRef) continue;
        const altHeaders = new Headers(reqHeaders);
        altHeaders.set("Referer", altRef);
        upstream = await fetchWithConnectTimeout(targetUrl, request.method, altHeaders, 20000);
        if (upstream.ok || upstream.status === 206) break;
        try { await upstream.body?.cancel(); } catch {}
      }
    }
    if (request.method === "GET" && isResumeRange && upstream.status === 200 && ifRange) {
      try { await upstream.body?.cancel(); } catch {}
      const retryHeaders = new Headers(reqHeaders);
      retryHeaders.delete("If-Range");
      upstream = await fetchWithConnectTimeout(targetUrl, "GET", retryHeaders, 30000);
    }

    if (!upstream.ok && upstream.status !== 206) {
      try { await upstream.body?.cancel(); } catch {}
      return new Response("Media upstream unavailable", { status: upstream.status });
    }

    const headers = new Headers();
    for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
      const v = upstream.headers.get(name);
      if (v) headers.set(name, v);
    }
    const rawCt = (upstream.headers.get("content-type") || "").toLowerCase();
    const isSub = /\/v(?:sub|seg)\//i.test(targetUrl);
    const isHlsSeg = /\/(?:s|vseg|hls|vsub)\//i.test(targetUrl);
    if (!rawCt || rawCt.includes("octet-stream") || (rawCt.startsWith("image/") && (/movielink/i.test(targetUrl) || isHlsSeg))) {
      headers.set("content-type", isSub ? "text/vtt; charset=utf-8" : (isHlsSeg ? "video/mp2t" : "video/mp4"));
    }
    if (!headers.get("accept-ranges")) {
      headers.set("accept-ranges", "bytes");
    }
    const forceDownload = url.searchParams.get("download") === "1";
    const rawName = String(url.searchParams.get("filename") || "MovieStreamBD-Video.mp4");
    if (forceDownload) {
      headers.set("content-disposition", buildDownloadDisposition(rawName));
      headers.set("cache-control", "private, no-store");
    } else {
      headers.set("vary", "Range");
      headers.set(
        "cache-control",
        isHlsSeg
          ? "public, max-age=3600, s-maxage=21600, stale-while-revalidate=3600, no-transform"
          : "public, max-age=1800, s-maxage=3600, stale-while-revalidate=600, no-transform"
      );
    }
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition");
    headers.set("X-Content-Type-Options", "nosniff");

    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers
    });
  } catch (err) {
    return new Response(err?.message || "MovieStreamBD stream proxy failed", { status: 502 });
  }
}

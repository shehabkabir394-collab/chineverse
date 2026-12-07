import {
  MOVIEBOX_REFERER,
  MOVIEBOX_UA,
  configureMediaSecret,
  verifyMediaToken
} from "../../../moviebox-api.js";
import { getActiveMlbdReferer } from "../../../movielinkbd-api.js";

export async function onRequest(context) {
  const { request, env } = context;
  const waitUntil = typeof context?.waitUntil === "function" ? context.waitUntil.bind(context) : null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }

  configureMediaSecret(env?.MEDIA_PROXY_SECRET);

  const incoming = new URL(request.url);
  const targetUrl = verifyMediaToken(incoming.searchParams.get("t"));
  if (!targetUrl) {
    return new Response("Invalid or missing image token", { status: 400 });
  }

  const edgeCache = request.method === "GET" && typeof caches !== "undefined" && caches?.default ? caches.default : null;
  const cacheKey = edgeCache ? new Request(incoming.toString(), { method: "GET" }) : null;
  if (edgeCache && cacheKey) {
    try {
      const hit = await edgeCache.match(cacheKey);
      if (hit) return hit;
    } catch {}
  }

  const referer = /aisports/i.test(targetUrl)
    ? "https://aisports.mobi/"
    : /movielinkbd\.com/i.test(targetUrl)
      ? "https://movielinkbd.com/"
      : /movielink/i.test(targetUrl)
        ? getActiveMlbdReferer()
        : MOVIEBOX_REFERER;

  try {
    const imgHeaders = {
      "User-Agent": MOVIEBOX_UA,
      Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
    };
    if (!/(?:image\.tmdb\.org|media-amazon\.com|r2\.dev|ibb\.co(?:\.com)?|postimg\.cc|ytimg\.com|mzstatic\.com|tvmaze\.com|wikimedia\.org|wikipedia\.org|imageflix\.cam|img\.movielinkapp\.com|pbcdn\w*\.aoneroom\.com)/i.test(targetUrl)) {
      imgHeaders.Referer = referer;
    }
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: imgHeaders,
      redirect: "follow",
      cf: { cacheEverything: true, cacheTtl: 604800 },
      signal: AbortSignal.timeout(10000)
    });
    if (!upstream.ok) {
      return new Response("Image unavailable", { status: upstream.status });
    }
    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("content-type") || "image/jpeg");
    headers.set("Cache-Control", "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400");
    headers.set("X-Content-Type-Options", "nosniff");
    const response = new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers
    });
    if (edgeCache && cacheKey && upstream.status === 200) {
      try {
        const putP = edgeCache.put(cacheKey, response.clone());
        if (typeof waitUntil === "function") waitUntil(putP.catch(() => {}));
      } catch {}
    }
    return response;
  } catch {
    return new Response("Image upstream unavailable", { status: 502 });
  }
}

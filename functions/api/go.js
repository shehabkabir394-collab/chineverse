import { configureMediaSecret } from "../../moviebox-api.js";
import { resolveSafeMlbdToken } from "../../movielinkbd-api.js";
import { resolveAndRenderMlbdGateway } from "../../lib/mlbd-gateway.js";

function safeSameOriginBackUrl(request, incomingOrigin) {
  const ref = String(request.headers.get("referer") || "").trim();
  if (!ref) return "/";
  try {
    const u = new URL(ref, incomingOrigin);
    if (u.origin === incomingOrigin) {
      return `${u.pathname}${u.search}` || "/";
    }
  } catch {}
  return "/";
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }
  configureMediaSecret(env?.MEDIA_PROXY_SECRET);
  const url = new URL(request.url);
  const token = String(url.searchParams.get("t") || "").trim();
  const targetUrl = resolveSafeMlbdToken(token);
  if (!targetUrl) {
    return new Response("Invalid or expired download redirect token", {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }

  const asJson = url.searchParams.get("format") === "json";
  const result = await resolveAndRenderMlbdGateway({
    targetUrl,
    requestUrl: `${url.pathname}${url.search}`,
    backUrl: safeSameOriginBackUrl(request, url.origin),
    asJson
  });

  if (result.type === "redirect" && result.location) {
    return new Response(null, {
      status: result.status || 302,
      headers: {
        Location: result.location,
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store"
      }
    });
  }
  if (result.type === "json") {
    return new Response(JSON.stringify(result.body), {
      status: result.status || 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store"
      }
    });
  }
  if (result.type === "html") {
    return new Response(request.method === "HEAD" ? null : result.body, {
      status: result.status || 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow"
      }
    });
  }
  return new Response(String(result.body || "Download unavailable"), {
    status: result.status || 400,
    headers: { "content-type": "text/plain; charset=utf-8" }
  });
}

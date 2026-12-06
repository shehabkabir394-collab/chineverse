const ALLOWED_HOSTS = new Set(["chinevarse.pages.dev", "chineverse.pages.dev", "chineverse4k.pages.dev", "moviestreambd.fun", "www.moviestreambd.fun"]);
const ALLOWED_ORIGINS = new Set(["https://chinevarse.pages.dev", "https://chineverse.pages.dev", "https://chineverse4k.pages.dev", "https://moviestreambd.fun", "https://www.moviestreambd.fun"]);

function blocked(status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Vary": "Origin"
    }
  });
}

function parseExtraCsv(raw = "") {
  return new Set(
    String(raw || "")
      .split(/[\s,;]+/)
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  // Redirect www.moviestreambd.fun to apex domain so offline storage (IndexedDB/SW) stays on one origin
  if (
    url.hostname.toLowerCase() === "www.moviestreambd.fun" &&
    (request.method === "GET" || request.method === "HEAD") &&
    !url.pathname.startsWith("/api/")
  ) {
    const target = new URL(url.href);
    target.protocol = "https:";
    target.hostname = "moviestreambd.fun";
    return Response.redirect(target.toString(), 301);
  }

  // Apply origin and host protections to MovieBox and CinePulse proxy APIs; leave other routes untouched.
  if (!url.pathname.startsWith("/api/movie-api/") && !url.pathname.startsWith("/api/cinepulse/")) {
    return context.next();
  }

  const relaySecret = String(env?.CF_RELAY_SECRET || env?.CLOUDFLARE_RELAY_SECRET || "").trim();
  const providedSecret = String(request.headers.get("X-CF-Relay-Secret") || "").trim();
  const hasValidRelaySecret = Boolean(relaySecret && providedSecret && providedSecret === relaySecret);

  const extraHosts = parseExtraCsv(env?.CF_ALLOWED_HOSTS);
  const extraOrigins = parseExtraCsv(env?.CF_ALLOWED_ORIGINS);

  const isAllowedHostname = hostname => {
    const host = String(hostname || "").toLowerCase();
    return (
      ALLOWED_HOSTS.has(host) ||
      extraHosts.has(host) ||
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.pages\.dev$/.test(host) ||
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.workers\.dev$/.test(host)
    );
  };
  if (!hasValidRelaySecret && !isAllowedHostname(url.hostname)) {
    return blocked(403, "API host is not allowed.");
  }

  const origin = request.headers.get("Origin");
  let originAllowed = !origin || origin === "null" || hasValidRelaySecret;
  if (!originAllowed && origin && origin !== "null") {
    try {
      const originUrl = new URL(origin);
      originAllowed =
        ALLOWED_ORIGINS.has(origin) ||
        extraOrigins.has(origin.toLowerCase()) ||
        isAllowedHostname(originUrl.hostname);
    } catch {
      originAllowed = false;
    }
  }
  if (!originAllowed) {
    return blocked(403, "This origin is not allowed to use the API.");
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...(origin && originAllowed ? { "Access-Control-Allow-Origin": origin } : {}),
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, If-Range, Accept, Content-Type, X-CF-Relay-Secret",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin"
      }
    });
  }

  // Requests without Origin (direct navigation, curl, cPanel server relay, or same-origin
  // browser requests that omit it) are allowed. Secrets remain server-side only.
  const response = await context.next();
  const headers = new Headers(response.headers);
  if (origin && origin !== "null" && originAllowed) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Disposition");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.append("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

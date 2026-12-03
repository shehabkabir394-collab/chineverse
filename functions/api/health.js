function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }
  return json({
    ok: true,
    service: "MovieStream BD",
    runtime: "cloudflare-pages",
    cinepulseConfigured: Boolean(env?.CINEPULSE_API_KEY),
    relaySecretConfigured: Boolean(env?.CF_RELAY_SECRET || env?.CLOUDFLARE_RELAY_SECRET),
    checkedAt: new Date().toISOString()
  });
}

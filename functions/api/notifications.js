import { configureMediaSecret } from "../../moviebox-api.js";
import { getMlbdCatalog } from "../../movielinkbd-api.js";

function json(data, status = 200, cacheControl = "public, max-age=60, s-maxage=180") {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
      "x-content-type-options": "nosniff"
    }
  });
}

export async function onRequest(context) {
  const { request, env } = context;
  const waitUntil = typeof context?.waitUntil === "function" ? context.waitUntil.bind(context) : null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ ok: false, error: "Method not allowed" }, 405, "no-store");
  }
  configureMediaSecret(env?.MEDIA_PROXY_SECRET);

  const incoming = new URL(request.url);
  const edgeCache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
  const cacheReq = edgeCache ? new Request(`${incoming.origin}/_edge-cache/notifications`, { method: "GET" }) : null;

  const buildNotificationsRes = async () => {
    const mlbdNew = await Promise.race([
      getMlbdCatalog({ path: "/new", page: 1 }).catch(() => null),
      new Promise(r => setTimeout(() => r(null), 4500))
    ]);
    const items = Array.isArray(mlbdNew?.items) ? mlbdNew.items : [];
    const notifications = items.slice(0, 12).map((item, idx) => ({
      id: String(item.id || item.path || `notif-${idx}`),
      type: "RELEASE",
      title: item.searchTitle || item.title || "New Release",
      message: item.title || item.searchTitle || "New release added",
      path: item.path || "",
      poster: item.poster || item.rawPoster || "",
      quality: item.quality || (item.isSeries ? "Series" : "HD"),
      rating: item.rating || "",
      createdAt: item.uploadedAtMs || Date.now() - idx * 60_000
    }));
    const res = json(
      {
        ok: true,
        notifications,
        syncStatus: {
          runtime: "cloudflare-pages",
          mode: "edge",
          lastSyncAt: new Date().toISOString()
        }
      },
      200,
      notifications.length ? "public, max-age=60, s-maxage=180, stale-while-revalidate=600" : "no-store"
    );
    if (!notifications.length) res.headers.set("x-edge-skip", "1");
    return res;
  };

  try {
    if (edgeCache && cacheReq) {
      const cached = await edgeCache.match(cacheReq).catch(() => null);
      if (cached) {
        const cachedAt = Number(cached.headers.get("x-edge-cached-at") || 0);
        const ageMs = cachedAt > 0 ? Math.max(0, Date.now() - cachedAt) : 9999999;
        if (ageMs >= 120000 && ageMs < 900000 && waitUntil) {
          waitUntil((async () => {
            const fresh = await buildNotificationsRes();
            if (fresh.status === 200 && fresh.headers.get("x-edge-skip") !== "1") {
              const storeHdrs = new Headers(fresh.headers);
              storeHdrs.set("x-edge-cached-at", String(Date.now()));
              storeHdrs.set("cache-control", "public, max-age=900");
              await edgeCache.put(cacheReq, new Response(fresh.clone().body, { status: 200, headers: storeHdrs }));
            }
          })().catch(() => {}));
        }
        if (ageMs < 900000) {
          const hdrs = new Headers(cached.headers);
          hdrs.set("x-edge-cache", ageMs < 120000 ? "HIT" : "STALE");
          hdrs.set("cache-control", "public, max-age=60, s-maxage=180, stale-while-revalidate=600");
          return new Response(cached.body, { status: cached.status, headers: hdrs });
        }
      }
    }

    const freshRes = await buildNotificationsRes();
    if (edgeCache && cacheReq && freshRes.status === 200 && freshRes.headers.get("x-edge-skip") !== "1") {
      const cloned = freshRes.clone();
      const storeHdrs = new Headers(cloned.headers);
      storeHdrs.set("x-edge-cached-at", String(Date.now()));
      storeHdrs.set("cache-control", "public, max-age=900");
      storeHdrs.delete("x-edge-skip");
      const putP = edgeCache.put(cacheReq, new Response(cloned.body, { status: 200, headers: storeHdrs })).catch(() => {});
      if (waitUntil) waitUntil(putP);
      else await putP;
    }
    return freshRes;
  } catch {
    return json(
      {
        ok: true,
        notifications: [],
        syncStatus: {
          runtime: "cloudflare-pages",
          mode: "edge",
          lastSyncAt: new Date().toISOString()
        }
      },
      200,
      "no-store"
    );
  }
}

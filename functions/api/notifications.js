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

export async function onRequest({ request, env }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ ok: false, error: "Method not allowed" }, 405, "no-store");
  }
  configureMediaSecret(env?.MEDIA_PROXY_SECRET);
  try {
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
    return json(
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

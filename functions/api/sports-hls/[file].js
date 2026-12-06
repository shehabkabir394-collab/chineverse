import {
  buildSportsHlsHeaderCandidates,
  configureMediaSecret,
  signMediaToken,
  verifyMediaToken
} from "../../../moviebox-api.js";

function resolveSafeDirectSportsUrl(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 2048) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:") return "";
    if (u.username || u.password) return "";
    if (!/(?:^|\.)aisports\.mobi$/i.test(u.hostname)) return "";
    if (!/\.m3u8$/i.test(u.pathname)) return "";
    return u.href;
  } catch {
    return "";
  }
}

export async function onRequest({ request, env, params }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }

  configureMediaSecret(env?.MEDIA_PROXY_SECRET);

  const incoming = new URL(request.url);
  const targetUrl =
    verifyMediaToken(incoming.searchParams.get("t")) ||
    resolveSafeDirectSportsUrl(incoming.searchParams.get("u"));
  if (!targetUrl) {
    return new Response("Invalid or missing sports stream token", { status: 400 });
  }

  try {
    const range = request.headers.get("range") || "";
    const candidates = buildSportsHlsHeaderCandidates(targetUrl, range);
    let upstream = null;
    for (const reqHeaders of candidates) {
      upstream = await fetch(targetUrl, {
        method: request.method,
        headers: reqHeaders,
        redirect: "follow",
        signal: AbortSignal.timeout(10000)
      });
      if (upstream.ok || upstream.status === 206) break;
      if (upstream.status !== 401 && upstream.status !== 403 && upstream.status !== 429) break;
      try { await upstream.body?.cancel?.(); } catch {}
    }
    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      const st = upstream?.status || 502;
      const msg = st === 404
        ? "Live sports stream is offline (match not started or ended)"
        : "Live sports stream unavailable";
      return new Response(msg, { status: st, headers: { "Cache-Control": "no-store" } });
    }

    const ct = (upstream.headers.get("content-type") || "").toLowerCase();
    const cl = Number(upstream.headers.get("content-length") || 0);
    const file = String(params.file || "");
    const maybePlaylist =
      ct.includes("mpegurl") ||
      ct.includes("text/plain") ||
      /\.m3u8(?:$|[?#])/i.test(targetUrl) ||
      file.endsWith(".m3u8") ||
      (cl > 0 && cl < 524288 && !ct.includes("mp2t") && !ct.includes("video/"));

    const headers = new Headers({
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });

    if (maybePlaylist) {
      const buf = await upstream.arrayBuffer();
      const raw = new TextDecoder().decode(buf);
      if (raw.trimStart().startsWith("#EXTM3U")) {
        let nextIsVariant = false;
        const rewritten = raw
          .split(/\r?\n/)
          .map(line => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith("#")) {
              if (/^#EXT-X-(?:STREAM-INF|I-FRAME-STREAM-INF)/i.test(trimmed)) {
                nextIsVariant = true;
              }
              return line.replace(/URI="([^"]+)"/gi, (_, uri) => {
                try {
                  const abs = new URL(uri, upstream.url || targetUrl).href;
                  const isSubM3u8 = /\.m3u8(?:$|[?#])/i.test(abs) || /#EXT-X-MEDIA/i.test(trimmed);
                  const ext = isSubM3u8 ? "sub.m3u8" : "key.bin";
                  return `URI="/api/sports-hls/${ext}?t=${encodeURIComponent(signMediaToken(abs))}"`;
                } catch {
                  return `URI="${uri}"`;
                }
              });
            }
            try {
              const abs = new URL(trimmed, upstream.url || targetUrl).href;
              const isSubM3u8 = nextIsVariant || /\.m3u8(?:$|[?#])/i.test(abs);
              nextIsVariant = false;
              const ext = isSubM3u8 ? "sub.m3u8" : "seg.ts";
              return `/api/sports-hls/${ext}?t=${encodeURIComponent(signMediaToken(abs))}`;
            } catch {
              nextIsVariant = false;
              return line;
            }
          })
          .join("\n");
        headers.set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        return new Response(rewritten, { status: 200, headers });
      }
      headers.set("Content-Type", ct || "video/mp2t");
      return new Response(buf, { status: upstream.status, headers });
    }

    headers.set("Content-Type", ct || "video/mp2t");
    if (upstream.headers.get("content-range")) {
      headers.set("Content-Range", upstream.headers.get("content-range"));
    }
    if (upstream.headers.get("content-length")) {
      headers.set("Content-Length", upstream.headers.get("content-length"));
    }
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers
    });
  } catch (error) {
    return new Response(error?.message || "Sports stream proxy error", { status: 502 });
  }
}

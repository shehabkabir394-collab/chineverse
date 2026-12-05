import {
  decodeHtmlEntities,
  mlbdProxyGoUrl,
  mlbdProxyStreamUrl,
  validateExternalHttpUrl
} from "../movielinkbd-api.js";

const GATEWAY_AD_URL_RE =
  /(?:jaya9|knowacaliforniafarmer|t\.me\/|telegram\.|facebook\.com|instagram\.com|twitter\.com|x\.com\/|youtube\.com|whatsapp\.|how2download|betting|casino|1xbet|melbet)/i;

const GATEWAY_AD_TEXT_RE =
  /(?:join\s+telegram|telegram\s+channel|follow\s+us|how\s+to\s+download|ডাউনলোড\s+করার\s+নিয়ম|advertisement)/i;

export function stripGatewayBrand(raw = "") {
  return decodeHtmlEntities(String(raw || ""))
    .replace(/\bmovie\s*(?:stream|link)\s*bd\b(?:\s*\.\s*(?:com|de|tv|app|one|shop|at))?/gi, "")
    .replace(/^(?:\s*[—–\-|:.•]+\s*)+/g, "")
    .replace(/(?:\s*[—–\-|:]+\s*)+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeMovieStreamFilename(raw = "", fallback = "MovieStreamBD-Video.mp4") {
  let text = decodeHtmlEntities(String(raw || "")).trim();
  if (!text) return fallback;
  text = text
    .replace(/[\r\n"\\/;]+/g, " ")
    .replace(/[<>:?*|]+/g, " ")
    .replace(/\bmovie\s*(?:stream|link)\s*bd\b(?:\s*\.\s*(?:com|de|tv|app|one|shop|at))?/gi, "MovieStreamBD")
    .replace(/^(?:\s*[—–\-:.•]+\s*)+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // Collapse accidental repeated MovieStreamBD prefixes (e.g. "MovieStreamBD - MovieStreamBD - Title.mp4")
  text = text.replace(/^(?:MovieStreamBD(?:\s*[—–\-|:]\s*)?)+/i, "MovieStreamBD - ").trim();
  if (/^MovieStreamBD\s*-\s*$/i.test(text) || !text) {
    text = fallback;
  } else if (!/^MovieStreamBD\b/i.test(text)) {
    text = `MovieStreamBD - ${text}`;
  }
  text = text.slice(0, 140).trim() || fallback;
  return /\.[a-z0-9]{2,5}$/i.test(text) ? text : `${text}.mp4`;
}

export function isMlbdGatewayHostUrl(rawUrl = "") {
  try {
    const u = new URL(String(rawUrl || "").trim());
    const h = u.hostname.toLowerCase();
    return (
      /(?:^|\.)movielinkbd\.[a-z]{2,12}$/i.test(h) ||
      /(?:^|\.)fifadekho\.com$/i.test(h)
    );
  } catch {
    return false;
  }
}

export function isDirectMediaAssetUrl(rawUrl = "") {
  try {
    const u = new URL(String(rawUrl || "").trim());
    const h = u.hostname.toLowerCase();
    const p = u.pathname.toLowerCase();
    if (h.endsWith(".r2.cloudflarestorage.com")) return true;
    if (h.endsWith(".workers.dev") && /^\/(?:d|p)\//i.test(u.pathname)) return true;
    if (h.endsWith(".googleusercontent.com") && /(?:videoplayback|download)/i.test(u.pathname + u.search)) return true;
    return /\.(?:mp4|mkv|webm|mov|m4v|avi)$/i.test(p);
  } catch {
    return false;
  }
}

export function extractFilenameFromMediaUrl(rawUrl = "") {
  try {
    const u = new URL(String(rawUrl || ""));
    const rcd = u.searchParams.get("response-content-disposition") || u.searchParams.get("filename") || "";
    if (rcd) {
      const m = rcd.match(/filename\*=UTF-8''([^;]+)/i) || rcd.match(/filename="?([^";]+)"?/i);
      if (m?.[1]) {
        try {
          return decodeURIComponent(m[1]).trim();
        } catch {
          return m[1].trim();
        }
      }
      if (!/filename=/i.test(rcd)) return rcd.trim();
    }
    const seg = decodeURIComponent(u.pathname.split("/").pop() || "");
    if (/\.(?:mp4|mkv|webm|mov|m4v|avi)$/i.test(seg)) return seg;
  } catch {}
  return "";
}

export function decodeMlbdGatewayXor(encoded = "", key = "") {
  const b64Raw = String(encoded || "").trim();
  const xorKey = String(key || "");
  if (!b64Raw || !xorKey) return "";
  try {
    let b64 = b64Raw.replace(/-/g, "+").replace(/_/g, "/");
    const mod = b64.length % 4;
    if (mod) b64 += "====".slice(mod);
    const bin = atob(b64);
    let out = "";
    for (let i = 0; i < bin.length; i++) {
      out += String.fromCharCode(bin.charCodeAt(i) ^ xorKey.charCodeAt(i % xorKey.length));
    }
    return out;
  } catch {
    return "";
  }
}

function stripTags(html = "") {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function escHtml(str = "") {
  return String(str ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

function getAttr(tag = "", name = "") {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(tag);
  return decodeHtmlEntities(m ? (m[1] ?? m[2] ?? "") : "").trim();
}

function isAdLink(url = "", label = "") {
  return GATEWAY_AD_URL_RE.test(String(url)) || GATEWAY_AD_TEXT_RE.test(String(label));
}

function withExtension(filename = "", targetUrl = "", hostHint = "") {
  const isMp4 =
    hostHint === "mp4-fast" ||
    /\/stream\.mp4(?:$|[?#])/i.test(targetUrl) ||
    /\.mp4(?:$|[?#])/i.test(targetUrl) ||
    /filename(?:%2A|\*)?[^&]*\.mp4/i.test(targetUrl);
  const isMkv =
    /\.mkv(?:$|[?#])/i.test(targetUrl) ||
    /filename(?:%2A|\*)?[^&]*\.mkv/i.test(targetUrl);
  const clean = sanitizeMovieStreamFilename(filename);
  if (isMp4 && !/\.mp4$/i.test(clean)) return clean.replace(/\.[a-z0-9]{2,5}$/i, "") + ".mp4";
  if (isMkv && !/\.mkv$/i.test(clean)) return clean.replace(/\.[a-z0-9]{2,5}$/i, "") + ".mkv";
  return clean;
}

export function extractMlbdGatewayData(html = "", pageUrl = "") {
  const src = String(html || "");
  let baseOrigin = "https://movielinkbd.com";
  try {
    baseOrigin = new URL(pageUrl).origin;
  } catch {}

  const exactFileEl = stripTags(
    src.match(/class="[^"]*(?:mlbd-exact-filename|fsl-file-name)[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || ""
  );
  const h1Text = stripTags(src.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  const ogTitle = stripTags(src.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1] || "");
  const titleTag = stripTags(src.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");

  const rawTitle = exactFileEl || (h1Text && !/ready to download/i.test(h1Text) ? h1Text : "") || ogTitle || titleTag;
  const displayTitle = stripGatewayBrand(rawTitle) || "MovieStreamBD Download";

  const sizeLi =
    src.match(/File\s*Size<\/span>\s*<(?:span|strong)[^>]*>([\s\S]*?)<\/(?:span|strong)>/i)?.[1] ||
    src.match(/class="[^"]*dlh-size[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/i)?.[1] ||
    src.match(/\b(\d+(?:\.\d+)?\s*(?:GB|MB|KB))\b/i)?.[1] ||
    "";
  const sizeText = stripTags(sizeLi);

  const xorKey = src.match(/var\s+K\s*=\s*["']([^"']+)["']/i)?.[1] || "";

  const directServers = [];
  const subPages = [];
  const externalMirrors = [];
  const seenUrls = new Set();

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(src))) {
    const attrs = m[1] || "";
    const inner = m[2] || "";
    const cls = getAttr(attrs, "class");
    const hostAttr = getAttr(attrs, "data-host").toLowerCase();
    const btnAttr = stripGatewayBrand(getAttr(attrs, "data-btn"));
    const dataG = getAttr(attrs, "data-g");
    const rawHref = getAttr(attrs, "href");

    let resolvedUrl = "";
    if (dataG && xorKey) {
      const decoded = decodeMlbdGatewayXor(dataG, xorKey);
      if (decoded) {
        try {
          resolvedUrl = new URL(decoded, baseOrigin).href;
        } catch {}
      }
    }
    if (!resolvedUrl && rawHref && !rawHref.startsWith("#") && !/^javascript:/i.test(rawHref)) {
      try {
        resolvedUrl = new URL(rawHref, pageUrl || baseOrigin).href;
      } catch {}
    }
    if (!resolvedUrl || !validateExternalHttpUrl(resolvedUrl)) continue;

    const boldLabel = stripGatewayBrand(stripTags(inner.match(/<b[^>]*>([\s\S]*?)<\/b>/i)?.[1] || ""));
    const smallSub = stripGatewayBrand(stripTags(inner.match(/<small[^>]*>([\s\S]*?)<\/small>/i)?.[1] || ""));
    const fullText = stripGatewayBrand(stripTags(inner));
    const label = boldLabel || btnAttr || fullText;
    if (!label || isAdLink(resolvedUrl, `${label} ${smallSub}`)) continue;
    if (/^back\b|অন্য সার্ভার|report|home/i.test(label)) continue;
    if (/^\/(?:movie|series|drama|anime|how2download)/i.test(new URL(resolvedUrl).pathname)) continue;
    if (seenUrls.has(resolvedUrl)) continue;
    seenUrls.add(resolvedUrl);

    const parsed = new URL(resolvedUrl);
    const isGatewaySubPage = isMlbdGatewayHostUrl(resolvedUrl) && /^\/file\//i.test(parsed.pathname);
    const isInternalGoHop = isMlbdGatewayHostUrl(resolvedUrl) && /^\/go\//i.test(parsed.pathname);
    const isDirectCdn =
      isDirectMediaAssetUrl(resolvedUrl) ||
      /\bbtn-cloud\b|\bbtn-fslturbo\b|\bfsl-download\b|\bdlh-cta\b/i.test(cls);
    const isExternalMirrorBtn = /\bnl-link-btn\b/i.test(cls) && !isMlbdGatewayHostUrl(resolvedUrl);

    if (isDirectCdn && !isGatewaySubPage && !isInternalGoHop) {
      let cleanLabel = "Direct Cloud Server";
      let badge = "FAST";
      let priority = 3;
      if (hostAttr === "mp4-fast" || /\bmp4\b/i.test(cls) || /\.mp4(?:$|[?#])/i.test(resolvedUrl)) {
        cleanLabel = "MP4 Download (All Devices)";
        badge = "MP4 · PHONE & TV";
        priority = 2;
      } else if (hostAttr === "instant" || /\bbtn-cloud\b/i.test(cls) || /\.r2\.cloudflarestorage\.com$/i.test(parsed.hostname)) {
        cleanLabel = "Fast Cloud Server";
        badge = "BEST · HIGH SPEED";
        priority = 1;
      } else if (hostAttr.includes("fsl") || /\bbtn-fslturbo\b|\bfsl-download\b/i.test(cls) || /fsl-cdn/i.test(parsed.hostname)) {
        cleanLabel = "Turbo FSL Server";
        badge = "TURBO · RESUME";
        priority = 2;
      }
      directServers.push({
        label: cleanLabel,
        sublabel: smallSub || (badge.includes("MP4") ? "Ready-to-play MP4 · Phone / TV / PC" : "High-speed CDN · Resume Supported"),
        badge,
        host: hostAttr || (badge.includes("MP4") ? "mp4-fast" : "cloud"),
        url: resolvedUrl,
        priority
      });
    } else if (isGatewaySubPage) {
      const isPrimary = /\bprim\b/i.test(cls) || hostAttr === "oneclick" || /one\s*click/i.test(label);
      const isMp4 = hostAttr === "mp4-entry" || /\bmp4\b/i.test(label);
      const isFsl = hostAttr === "fsl" || /\bfsl\b/i.test(label);
      subPages.push({
        label,
        sublabel: smallSub || "High-Speed Mirror",
        host: hostAttr || "mirror",
        url: resolvedUrl,
        isPrimary,
        isMp4,
        isFsl,
        priority: isPrimary ? 1 : isMp4 ? 2 : isFsl ? 3 : 4
      });
    } else if (isExternalMirrorBtn || (!isMlbdGatewayHostUrl(resolvedUrl) && !isInternalGoHop)) {
      externalMirrors.push({
        label,
        sublabel: smallSub || parsed.hostname.replace(/^www\./i, ""),
        badge: "MIRROR",
        host: hostAttr || parsed.hostname,
        url: resolvedUrl,
        priority: 4
      });
    }
  }

  directServers.sort((a, b) => a.priority - b.priority);
  subPages.sort((a, b) => a.priority - b.priority);

  return {
    displayTitle,
    downloadFilename: sanitizeMovieStreamFilename(rawTitle || displayTitle),
    sizeText,
    directServers,
    subPages,
    externalMirrors
  };
}

export function renderMovieStreamGatewayHtml({
  displayTitle = "Download Video",
  downloadFilename = "MovieStreamBD-Video.mp4",
  sizeText = "",
  servers = [],
  fallbackMirrors = [],
  backUrl = "/",
  retryUrl = "",
  errorMessage = ""
} = {}) {
  const safeTitle = escHtml(stripGatewayBrand(displayTitle) || "MovieStreamBD Video");
  const safeFilename = escHtml(sanitizeMovieStreamFilename(downloadFilename));
  const safeBack = /^\/[^/]|^https?:\/\//i.test(String(backUrl || "")) ? escHtml(backUrl) : "/";

  const serverButtonsHtml = servers
    .map((srv, idx) => {
      const cls = idx === 0 ? "ms-gw-btn primary" : srv.badge?.includes("TURBO") ? "ms-gw-btn turbo" : "ms-gw-btn";
      const dlAttr = srv.isDirectStream ? ` download="${escHtml(srv.filename || downloadFilename)}"` : "";
      const extAttr = srv.isDirectStream ? "" : ' rel="noopener noreferrer" referrerpolicy="no-referrer"';
      return `<a class="${cls}" href="${escHtml(srv.href)}"${dlAttr}${extAttr}>
        <div class="ms-gw-btn-left">
          <div class="ms-gw-btn-title">${escHtml(srv.label)}</div>
          <div class="ms-gw-btn-sub">${escHtml(srv.sublabel || "Direct High-Speed Server · Resume Supported")}</div>
        </div>
        <div class="ms-gw-btn-right">
          ${srv.badge ? `<span class="ms-gw-badge">${escHtml(srv.badge)}</span>` : ""}
          <span class="ms-gw-arrow" aria-hidden="true">⬇</span>
        </div>
      </a>`;
    })
    .join("");

  const mirrorButtonsHtml = fallbackMirrors
    .map(m => `<a class="ms-gw-btn mirror" href="${escHtml(m.href)}">
        <div class="ms-gw-btn-left">
          <div class="ms-gw-btn-title">${escHtml(m.label)}</div>
          <div class="ms-gw-btn-sub">${escHtml(m.sublabel || "MovieStreamBD Cloud Mirror")}</div>
        </div>
        <div class="ms-gw-btn-right">
          <span class="ms-gw-badge">MIRROR</span>
          <span class="ms-gw-arrow" aria-hidden="true">↗</span>
        </div>
      </a>`)
    .join("");

  const hasActions = Boolean(serverButtonsHtml || mirrorButtonsHtml);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#050711">
  <title>${safeTitle} — MovieStreamBD Download</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <style>
    :root{color-scheme:dark;--bg:#050711;--card:rgba(15,23,42,.82);--border:rgba(255,255,255,.12);--accent:#f87171;--accent2:#fb7185;--text:#f8fafc;--muted:#94a3b8}
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:radial-gradient(circle at top right,rgba(248,113,113,.16),transparent 42%),radial-gradient(circle at bottom left,rgba(59,130,246,.14),transparent 46%),var(--bg);color:var(--text);display:flex;flex-direction:column}
    .ms-gw-wrap{width:100%;max-width:740px;margin:0 auto;padding:20px 16px 48px;flex:1}
    .ms-gw-topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:22px}
    .ms-gw-brand{display:inline-flex;align-items:center;gap:10px;text-decoration:none;color:#fff;font-weight:800;font-size:20px;letter-spacing:-.02em}
    .ms-gw-brand b{color:var(--accent)}
    .ms-gw-back{display:inline-flex;align-items:center;gap:6px;padding:9px 14px;border-radius:10px;background:rgba(255,255,255,.07);border:1px solid var(--border);color:#e2e8f0;text-decoration:none;font-size:13px;font-weight:600}
    .ms-gw-back:hover{background:rgba(255,255,255,.12)}
    .ms-gw-card{background:var(--card);backdrop-filter:blur(16px);border:1px solid var(--border);border-radius:20px;padding:clamp(18px,4vw,28px);box-shadow:0 24px 60px rgba(0,0,0,.55)}
    .ms-gw-eyebrow{display:inline-flex;align-items:center;gap:7px;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#fca5a5;margin-bottom:10px}
    .ms-gw-dot{width:8px;height:8px;border-radius:999px;background:#22c55e;box-shadow:0 0 10px #22c55e}
    .ms-gw-title{margin:0 0 12px;font-size:clamp(18px,3.8vw,24px);line-height:1.35;word-break:break-word;overflow-wrap:anywhere}
    .ms-gw-meta{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:20px}
    .ms-gw-chip{padding:7px 12px;border-radius:10px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);font-size:12px;color:#cbd5e1;font-weight:600}
    .ms-gw-list{display:grid;gap:12px}
    .ms-gw-btn{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:15px 18px;border-radius:14px;text-decoration:none;color:#fff;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);transition:transform .15s ease,filter .15s ease}
    .ms-gw-btn:hover{transform:translateY(-1px);filter:brightness(1.08)}
    .ms-gw-btn.primary{background:linear-gradient(135deg,#fb7185 0%,#f87171 50%,#ef4444 100%);border-color:rgba(252,165,165,.45);box-shadow:0 12px 30px rgba(248,113,113,.3)}
    .ms-gw-btn.turbo{background:linear-gradient(135deg,#3b82f6 0%,#2563eb 55%,#4f46e5 100%);border-color:rgba(147,197,253,.4);box-shadow:0 12px 28px rgba(37,99,235,.28)}
    .ms-gw-btn-title{font-size:15px;font-weight:800;line-height:1.3}
    .ms-gw-btn-sub{margin-top:4px;font-size:12px;opacity:.9;line-height:1.4}
    .ms-gw-btn-right{display:flex;align-items:center;gap:10px;flex-shrink:0}
    .ms-gw-badge{padding:4px 9px;border-radius:8px;background:rgba(0,0,0,.32);font-size:10px;font-weight:800;letter-spacing:.05em;white-space:nowrap}
    .ms-gw-arrow{font-size:18px;font-weight:800}
    .ms-gw-empty{padding:18px;border-radius:14px;background:rgba(248,113,113,.1);border:1px solid rgba(248,113,113,.3);color:#fecaca;font-size:14px;line-height:1.6}
    .ms-gw-note{margin-top:18px;padding-top:14px;border-top:1px solid rgba(255,255,255,.08);color:var(--muted);font-size:12px;line-height:1.6}
    .ms-gw-foot{text-align:center;padding:16px;color:#64748b;font-size:12px}
    @media(max-width:520px){.ms-gw-btn{padding:14px}.ms-gw-badge{display:none}}
  </style>
</head>
<body>
  <div class="ms-gw-wrap">
    <header class="ms-gw-topbar">
      <a class="ms-gw-brand" href="/">
        <svg width="28" height="24" viewBox="0 0 40 34" fill="none" aria-hidden="true">
          <path d="M5 25C2 22 2 13 8 7C13 2 24 1 32 4C36 6 37 13 35 20C32 27 25 31 16 31C10 31 7 28 5 25Z" stroke="#f87171" stroke-width="2.2" stroke-linecap="round"/>
          <rect x="11" y="8" width="18" height="17" rx="4" fill="#070b14" stroke="#fca5a5" stroke-width="1.8"/>
          <path d="M17 12.2L25.5 16.5L17 20.8Z" fill="#fca5a5"/>
        </svg>
        <span>MovieStream<b>BD</b></span>
      </a>
      <a class="ms-gw-back" href="${safeBack}">← Back</a>
    </header>

    <main class="ms-gw-card">
      <div class="ms-gw-eyebrow"><span class="ms-gw-dot"></span> MovieStreamBD Cloud Downloader</div>
      <h1 class="ms-gw-title">${safeTitle}</h1>
      <div class="ms-gw-meta">
        ${sizeText ? `<span class="ms-gw-chip">📦 ${escHtml(sizeText)}</span>` : ""}
        <span class="ms-gw-chip">📁 ${safeFilename}</span>
        <span class="ms-gw-chip">⚡ Resume Supported</span>
      </div>

      ${hasActions
        ? `<div class="ms-gw-list">${serverButtonsHtml}${mirrorButtonsHtml}</div>`
        : `<div class="ms-gw-empty">
            <p style="margin:0 0 12px">${escHtml(errorMessage || "এই ফাইলটির ডাউনলোড সার্ভার সাময়িকভাবে ব্যস্ত আছে। নিচের বাটনে চাপ দিয়ে আবার চেষ্টা করুন।")}</p>
            ${retryUrl ? `<a class="ms-gw-btn primary" href="${escHtml(retryUrl)}"><div class="ms-gw-btn-left"><div class="ms-gw-btn-title">↻ Try Mirror Again</div><div class="ms-gw-btn-sub">MovieStreamBD Cloud Server রিফ্রেশ করুন</div></div><div class="ms-gw-btn-right"><span class="ms-gw-arrow">→</span></div></a>` : ""}
          </div>`}

      <div class="ms-gw-note">
        সব ডাউনলোড লিংক সরাসরি <b>MovieStreamBD</b> সুরক্ষিত সার্ভারের মাধ্যমে প্রদান করা হয়েছে। ডাউনলোড শুরু না হলে Turbo বা MP4 সার্ভার ব্যবহার করুন।
      </div>
    </main>
  </div>
  <footer class="ms-gw-foot">MovieStreamBD · Cloud Download Gateway</footer>
</body>
</html>`;
}

async function defaultFetchHtml(url, referer = "") {
  const res = await fetch(url, {
    redirect: "follow",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      ...(referer ? { Referer: referer } : {})
    },
    signal: AbortSignal.timeout(9000)
  });
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!res.ok) return { ok: false, status: res.status, url: res.url || url, html: "", ct };
  if (ct && !ct.includes("html") && !ct.includes("text")) {
    try { await res.body?.cancel(); } catch {}
    return { ok: true, status: res.status, url: res.url || url, html: "", ct, isMedia: true };
  }
  return { ok: true, status: res.status, url: res.url || url, html: await res.text(), ct };
}

export async function resolveAndRenderMlbdGateway({
  targetUrl,
  fetchHtml = defaultFetchHtml,
  requestUrl = "",
  backUrl = "/",
  asJson = false
} = {}) {
  const safeTarget = validateExternalHttpUrl(targetUrl);
  if (!safeTarget) {
    return { status: 400, type: "text", body: "Invalid or expired download link" };
  }

  // If the token already points directly to a media CDN file, stream through MovieStreamBD with clean filename
  if (isDirectMediaAssetUrl(safeTarget)) {
    const rawName = extractFilenameFromMediaUrl(safeTarget);
    const cleanName = sanitizeMovieStreamFilename(rawName);
    const streamPath = `${mlbdProxyStreamUrl(safeTarget, cleanName)}&download=1`;
    if (asJson) {
      return {
        status: 200,
        type: "json",
        body: { ok: true, displayTitle: stripGatewayBrand(rawName) || "MovieStreamBD Download", downloadFilename: cleanName, servers: [{ label: "Direct High-Speed Download", href: streamPath, filename: cleanName, isDirectStream: true }] }
      };
    }
    return { status: 302, type: "redirect", location: streamPath };
  }

  // Handle fifadekho link pages inside our MovieStreamBD gateway too
  let fetchTarget = safeTarget;
  if (/fifadekho\.com\/[a-z0-9]+/i.test(safeTarget) && !safeTarget.includes("view=links")) {
    fetchTarget = `${safeTarget.replace(/\/+$/, "")}?view=links`;
  }

  // External non-MovieLinkBD hosters (hubcloud / gdflix / xcloud / etc.) pass through cleanly
  if (!isMlbdGatewayHostUrl(fetchTarget)) {
    if (asJson) {
      return {
        status: 200,
        type: "json",
        body: { ok: true, displayTitle: "MovieStreamBD Mirror", servers: [{ label: "Open Download Server", href: safeTarget, isDirectStream: false }] }
      };
    }
    return { status: 302, type: "redirect", location: safeTarget };
  }

  let originRef = "";
  try {
    originRef = `${new URL(fetchTarget).origin}/`;
  } catch {}

  const step1 = await fetchHtml(fetchTarget, originRef).catch(() => null);
  if (!step1?.ok) {
    const html = renderMovieStreamGatewayHtml({
      displayTitle: "MovieStreamBD Download",
      backUrl,
      retryUrl: requestUrl,
      errorMessage: "ডাউনলোড মিররটি এই মুহূর্তে সাড়া দিচ্ছে না। অনুগ্রহ করে আবার চেষ্টা করুন।"
    });
    return asJson
      ? { status: 502, type: "json", body: { ok: false, error: "Gateway mirror unavailable" } }
      : { status: 502, type: "html", body: html };
  }

  if (step1.isMedia) {
    const cleanName = sanitizeMovieStreamFilename(extractFilenameFromMediaUrl(step1.url || fetchTarget));
    const streamPath = `${mlbdProxyStreamUrl(step1.url || fetchTarget, cleanName)}&download=1`;
    return { status: 302, type: "redirect", location: streamPath };
  }

  const parsed1 = extractMlbdGatewayData(step1.html, step1.url || fetchTarget);
  const directPool = [...parsed1.directServers];
  const externalPool = [...parsed1.externalMirrors];
  const remainingSubPages = [];

  if (!directPool.length && parsed1.subPages.length) {
    // Follow primary + MP4 (or up to 2 top) sub-pages in parallel to expose instant direct downloads
    const pickedSubPages = [];
    const prim = parsed1.subPages.find(s => s.isPrimary);
    const mp4 = parsed1.subPages.find(s => s.isMp4 && s.url !== prim?.url);
    if (prim) pickedSubPages.push(prim);
    if (mp4) pickedSubPages.push(mp4);
    for (const s of parsed1.subPages) {
      if (pickedSubPages.length >= 2) break;
      if (!pickedSubPages.includes(s)) pickedSubPages.push(s);
    }

    const subResults = await Promise.all(
      pickedSubPages.map(sp => fetchHtml(sp.url, step1.url || fetchTarget).catch(() => null))
    );

    const pickedSet = new Set(pickedSubPages.map(s => s.url));
    subResults.forEach(res => {
      if (!res?.ok || !res.html) return;
      const parsed2 = extractMlbdGatewayData(res.html, res.url);
      if (parsed2.displayTitle && parsed2.displayTitle !== "MovieStreamBD Download" && parsed1.displayTitle === "MovieStreamBD Download") {
        parsed1.displayTitle = parsed2.displayTitle;
        parsed1.downloadFilename = parsed2.downloadFilename;
      }
      if (!parsed1.sizeText && parsed2.sizeText) parsed1.sizeText = parsed2.sizeText;
      directPool.push(...parsed2.directServers);
      externalPool.push(...parsed2.externalMirrors);
    });

    // If still no direct servers, try one more sub-page (e.g. FSL)
    if (!directPool.length) {
      const nextSub = parsed1.subPages.find(s => !pickedSet.has(s.url));
      if (nextSub) {
        pickedSet.add(nextSub.url);
        const res3 = await fetchHtml(nextSub.url, step1.url || fetchTarget).catch(() => null);
        if (res3?.ok && res3.html) {
          const parsed3 = extractMlbdGatewayData(res3.html, res3.url);
          directPool.push(...parsed3.directServers);
          externalPool.push(...parsed3.externalMirrors);
        }
      }
    }

    for (const s of parsed1.subPages) {
      if (!pickedSet.has(s.url)) remainingSubPages.push(s);
    }
  } else {
    remainingSubPages.push(...parsed1.subPages);
  }

  // Deduplicate direct servers & rewrite URLs to MovieStreamBD stream proxy with clean filename
  const dedupDirect = [...new Map(directPool.map(s => [s.url, s])).values()]
    .sort((a, b) => a.priority - b.priority)
    .map(s => {
      const targetFilename = withExtension(parsed1.downloadFilename, s.url, s.host);
      const proxiedHref = `${mlbdProxyStreamUrl(s.url, targetFilename)}&download=1`;
      return {
        label: s.label,
        sublabel: s.sublabel,
        badge: s.badge,
        href: proxiedHref,
        filename: targetFilename,
        isDirectStream: true
      };
    });

  const dedupExt = [...new Map(externalPool.map(s => [s.url, s])).values()].map(s => ({
    label: s.label,
    sublabel: s.sublabel,
    badge: s.badge || "MIRROR",
    href: s.url,
    isDirectStream: false
  }));

  const fallbackMirrors = [
    ...dedupExt,
    ...remainingSubPages.map(s => ({
      label: s.label,
      sublabel: s.sublabel,
      href: mlbdProxyGoUrl(s.url)
    }))
  ];

  if (asJson) {
    return {
      status: 200,
      type: "json",
      body: {
        ok: true,
        displayTitle: parsed1.displayTitle,
        downloadFilename: parsed1.downloadFilename,
        sizeText: parsed1.sizeText,
        servers: dedupDirect,
        fallbackMirrors
      }
    };
  }

  const html = renderMovieStreamGatewayHtml({
    displayTitle: parsed1.displayTitle,
    downloadFilename: parsed1.downloadFilename,
    sizeText: parsed1.sizeText,
    servers: dedupDirect,
    fallbackMirrors,
    backUrl,
    retryUrl: requestUrl
  });
  return { status: 200, type: "html", body: html };
}

(() => {
  "use strict";
  const $ = s => document.querySelector(s);
  const esc = s =>
    String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const imageValue = value => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return imageValue(value[0]);
    if (value && typeof value === "object") return imageValue(value.url || value.src || value.imageUrl || value.image_url || value.original || value.large || value.medium || value.path);
    return "";
  };
  const posterOf = item => imageValue(
    item?.poster || item?.posterUrl || item?.poster_url || item?.cover || item?.coverUrl ||
    item?.coverImage || item?.cover_image || item?.previewImage || item?.preview_image ||
    item?.bannerImage || item?.banner_image || item?.image || item?.imageUrl || item?.image_url ||
    item?.thumbnail || item?.thumbnailUrl || item?.thumbnail_url || item?.pic || item?.img ||
    item?.stills?.[0]?.url || item?.rawPoster
  );
  const rawPosterOf = item => {
    const u = imageValue(item?.rawPoster);
    return /^(?:https?:\/\/|\/\/|\/api\/)/i.test(String(u || "")) ? String(u) : "";
  };
  const safeImg = u => (/^(?:https?:\/\/|\/\/|\/api\/)/i.test(String(u || "")) ? String(u) : "");
  const isWatchUpcoming = detail => {
    if (!detail || typeof detail !== "object") return false;
    const bdt = new Date(Date.now() + 6 * 3600 * 1000);
    const endToday = Date.UTC(bdt.getUTCFullYear(), bdt.getUTCMonth(), bdt.getUTCDate(), 23, 59, 59, 999) - 6 * 3600 * 1000;
    const currentYear = bdt.getUTCFullYear();
    const rawDate = String(detail.releaseDate || detail.appointmentDate || "").trim();
    if (rawDate) {
      const ts = Date.parse(rawDate);
      if (Number.isFinite(ts) && ts > 0) {
        if (ts > endToday + 2 * 86400 * 1000) return true;
        if (ts > endToday && detail.hasResource !== true) return true;
        if (ts <= endToday) return false;
      }
    }
    const yearNum = Number(String(detail.year || "").match(/\b(19\d\d|20\d\d)\b/)?.[1] || 0);
    if (yearNum > currentYear) return true;
    if (yearNum > 0 && yearNum < currentYear && detail.isUpcoming !== true) return false;
    return detail.isUpcoming === true;
  };
  const WATCHLIST_KEY = "cv_watchlist_v1";

  const params = new URLSearchParams(location.search);
  const normalizeWatchPath = raw => {
    let v = String(raw || "").trim();
    if (/^%2f/i.test(v)) {
      try { v = decodeURIComponent(v); } catch {}
    }
    return v;
  };
  const initialSubjectId = String(params.get("subjectId") || params.get("id") || "").trim();
  let path = normalizeWatchPath(params.get("path") || "");
  if (!path && initialSubjectId) {
    path = `/mb/title-${initialSubjectId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  }
  const initialWatchPath = path;
  const offlineId = params.get("offline") || "";
  let requestedTitle = params.get("title") || "";
  const root = $("#movieWatchRoot");
  const statusEl = $("#movieWatchStatus");

  let watchDetail = null;
  let episodes = [];
  let currentDubs = [];
  let seasonGroups = new Map();
  let playerApi = null;
  let selectedEpIdx = 0;
  let selectedSeasonNum = 0;
  let showAllEpisodes = false;
  let streamReqId = 0;
  let manualDubSelected = false;
  let currentPlayableSources = [];
  let currentSubtitles = [];

  function getPlaybackMode() {
    if (playerApi?.getPlaybackMode) {
      return playerApi.getPlaybackMode();
    }
    if (window.CineVerseAccount?.getPlaybackMode) {
      return window.CineVerseAccount.getPlaybackMode();
    }
    try {
      const saved = localStorage.getItem("cv_playback_quality_mode_v1");
      if (saved === "data-saver" || saved === "high-quality") return saved;
    } catch {}
    try {
      if (navigator.connection?.saveData) return "data-saver";
    } catch {}
    return "high-quality";
  }

  function currentOfflineKey() {
    if (!window.CineVerseOffline || !path) return "";
    const ep = episodes[selectedEpIdx];
    const se = Number(ep?.seasonNumber ?? ep?.se ?? 0) || 0;
    const epNum = ep?.ep != null ? Number(ep.ep) : Number(ep?.episodeNumber ?? ep?.number ?? 1);
    return window.CineVerseOffline.buildId(path, se, epNum);
  }

  function decorateOfflineUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ""), location.origin);
      if (u.origin === location.origin && (u.pathname === "/api/cinepulse-media" || u.pathname === "/api/mlbd-stream.mp4")) {
        u.searchParams.set("download", "1");
        return u.pathname + u.search;
      }
      return u.href;
    } catch {
      return String(rawUrl || "");
    }
  }

  function pickOfflineMp4Source() {
    const mp4s = currentPlayableSources.filter(s => {
      const u = String(s?.url || "");
      const m = String(s?.mime || "") + " " + String(s?.format || "");
      return u && !/\.m3u8(?:$|[?#])/i.test(u) && !/hls|m3u8|dash/i.test(m) && !/\/api\/mlbd-hls\.m3u8/i.test(u);
    });
    if (!mp4s.length) return null;
    const activeQ = String(playerApi?.getState?.()?.activeQuality || "");
    const nonTrailers = mp4s.filter(s => !s.isTrailer);
    const pool = nonTrailers.length ? nonTrailers : mp4s;
    return pool.find(s => activeQ && s.quality === activeQ) || pool[0];
  }

  async function refreshOfflineBar() {
    const btn = $("#cvUtilOfflineSave");
    const bar = $("#cvOfflineBar");
    const barText = $("#cvOfflineBarText");
    const barFill = $("#cvOfflineBarFill");
    const pauseBtn = $("#cvOfflinePauseBtn");
    const playLink = $("#cvOfflinePlayLink");
    const barExportBtn = $("#cvOfflineBarExportBtn");
    const rmBtn = $("#cvOfflineRemoveBtn");
    if (!btn || !window.CineVerseOffline || offlineId) return;

    const id = currentOfflineKey();
    if (!id) return;
    const rec = await window.CineVerseOffline.getDownload(id);
    const span = btn.querySelector("span");

    if (!rec) {
      btn.classList.remove("active");
      if (span) span.textContent = "Save Offline";
      if (bar) {
        bar.hidden = true;
        bar.style.display = "none";
      }
      return;
    }

    const total = Number(rec.totalBytes || 0);
    const done = Number(rec.downloadedBytes || 0);
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const fmt = window.CineVerseOffline.formatBytes;

    if (rec.status === "complete") {
      btn.classList.add("active");
      if (span) span.textContent = "Saved Offline ✓";
      if (bar) {
        bar.hidden = false;
        bar.style.display = "flex";
      }
      if (barText) barText.textContent = `Offline Ready · ${rec.quality || "HD"} · ${fmt(done || total)}`;
      if (barFill) barFill.style.width = "100%";
      if (pauseBtn) pauseBtn.hidden = true;
      if (playLink) {
        playLink.hidden = false;
        playLink.href = `watch.html?offline=${encodeURIComponent(rec.id)}`;
      }
      if (barExportBtn) barExportBtn.hidden = false;
      if (rmBtn) rmBtn.hidden = false;
    } else if (rec.status === "downloading" || window.CineVerseOffline.isActive(id)) {
      btn.classList.add("active");
      if (span) span.textContent = total > 0 ? `Saving ${pct}%` : "Saving…";
      if (bar) {
        bar.hidden = false;
        bar.style.display = "flex";
      }
      if (barText) barText.textContent = `Downloading offline: ${fmt(done)} / ${total > 0 ? fmt(total) : "?"} (${pct}%)`;
      if (barFill) barFill.style.width = `${pct}%`;
      if (pauseBtn) {
        pauseBtn.hidden = false;
        pauseBtn.textContent = "Pause";
      }
      if (playLink) playLink.hidden = true;
      if (barExportBtn) barExportBtn.hidden = true;
      if (rmBtn) rmBtn.hidden = false;
    } else {
      btn.classList.remove("active");
      if (span) span.textContent = `Resume Offline (${pct}%)`;
      if (bar) {
        bar.hidden = false;
        bar.style.display = "flex";
      }
      if (barText) barText.textContent = rec.status === "error"
        ? `Paused (${fmt(done)} saved) · ${rec.error || "Tap Resume"}`
        : `Paused offline download (${fmt(done)} / ${total > 0 ? fmt(total) : "?"})`;
      if (barFill) barFill.style.width = `${pct}%`;
      if (pauseBtn) {
        pauseBtn.hidden = false;
        pauseBtn.textContent = "Resume";
      }
      if (playLink) playLink.hidden = true;
      if (barExportBtn) barExportBtn.hidden = true;
      if (rmBtn) rmBtn.hidden = false;
    }
  }

  async function triggerWatchOfflineAction() {
    if (!window.CineVerseOffline) {
      showToast("Offline storage module unavailable");
      return;
    }
    const id = currentOfflineKey();
    if (!id) return;
    const existing = await window.CineVerseOffline.getDownload(id);
    if (existing?.status === "complete") {
      const bar = $("#cvOfflineBar");
      if (bar) bar.hidden = false;
      showToast("Already saved offline! Tap Play Offline or visit My List.");
      return;
    }
    if (existing && window.CineVerseOffline.isActive(id)) {
      window.CineVerseOffline.pauseDownload(id);
      showToast("Offline download paused");
      return;
    }
    if (existing && existing.sourceUrl) {
      showToast("Resuming offline download…");
      window.CineVerseOffline.resumeDownload(id).catch(err => {
        if (err?.name !== "AbortError") showToast(err?.message || "Offline download paused");
      });
      refreshOfflineBar();
      return;
    }

    const mp4 = pickOfflineMp4Source();
    if (!mp4) {
      showToast("Direct MP4 offline source unavailable for this stream yet");
      return;
    }
    const ep = episodes[selectedEpIdx];
    const se = Number(ep?.seasonNumber ?? ep?.se ?? 0) || 0;
    const epNum = ep?.ep != null ? Number(ep.ep) : Number(ep?.episodeNumber ?? ep?.number ?? 1);
    const isSeries = episodes.length > 1 || se > 0;
    const episodeLabel = isSeries ? ep?.label || `S${String(Math.max(1, se)).padStart(2, "0")} E${String(epNum).padStart(2, "0")}` : "";

    showToast("Saving video for offline playback…");
    window.CineVerseOffline
      .startDownload({
        id,
        path,
        title: watchDetail?.title || requestedTitle || "MovieStream BD",
        episodeLabel,
        se,
        ep: epNum,
        quality: mp4.quality || "HD",
        totalBytes: Number(mp4.size || 0) || 0,
        url: decorateOfflineUrl(mp4.url),
        fallbackUrl: mp4.proxyUrl && mp4.proxyUrl !== mp4.url ? decorateOfflineUrl(mp4.proxyUrl) : "",
        posterUrl: safeImg(watchDetail?.poster || ""),
        posterFallbackUrl: safeImg(watchDetail?.rawPoster || ""),
        subtitles: currentSubtitles
      })
      .then(() => {
        showToast("Saved offline! Watch anytime in Downloads.");
      })
      .catch(err => {
        if (err?.name !== "AbortError") showToast(err?.message || "Offline download failed");
      });
    refreshOfflineBar();
  }

  function showToast(msg) {
    document.querySelector(".cv-toast")?.remove();
    const t = document.createElement("div");
    t.className = "cv-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  async function safeFetchJson(url, opts = {}) {
    let lastErr = null;
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 11000;
    for (let attempt = 0; attempt < 2; attempt++) {
      let ctrl = null;
      let timer = 0;
      try {
        const fetchOpts = { ...opts };
        delete fetchOpts.timeoutMs;
        if (!fetchOpts.signal && typeof AbortController !== "undefined") {
          ctrl = new AbortController();
          fetchOpts.signal = ctrl.signal;
          timer = setTimeout(() => ctrl.abort(), timeoutMs);
        }
        const res = await fetch(url, fetchOpts);
        if (timer) clearTimeout(timer);
        const text = await res.text();
        const trimmed = String(text || "").trim();
        const looksHtml = trimmed.startsWith("<") || /^<!doctype/i.test(trimmed);
        if (looksHtml || res.status === 502 || res.status === 503 || res.status === 504) {
          if (attempt === 0) {
            await new Promise(resolve => setTimeout(resolve, 700));
            continue;
          }
          throw new Error(
            looksHtml
              ? `Server returned an unexpected page (HTTP ${res.status}). Please tap Retry.`
              : `Upstream server busy (HTTP ${res.status}). Please tap Retry.`
          );
        }
        let data;
        try {
          data = trimmed ? JSON.parse(trimmed) : {};
        } catch {
          if (attempt === 0) {
            await new Promise(resolve => setTimeout(resolve, 700));
            continue;
          }
          throw new Error(`Invalid server response (HTTP ${res.status}). Please tap Retry.`);
        }
        return { res, data };
      } catch (err) {
        if (timer) clearTimeout(timer);
        lastErr = err;
        if (attempt === 0) {
          await new Promise(resolve => setTimeout(resolve, 700));
          continue;
        }
      }
    }
    throw lastErr || new Error("Network error while connecting to server.");
  }

  function getWatchlist() {
    try {
      const list = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || "[]");
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function isInWatchlist() {
    return getWatchlist().some(x => x.path === path);
  }

  function toggleWatchlist() {
    const list = getWatchlist();
    const exists = list.some(x => x.path === path);
    const entry = {
      path,
      title: watchDetail?.title || requestedTitle || "Saved Title",
      poster: watchDetail?.poster || "",
      rawPoster: watchDetail?.rawPoster || "",
      rating: watchDetail?.rating || "",
      year: watchDetail?.year || "",
      typeBadge: watchDetail?.typeBadge || (watchDetail?.isMovie ? "Movie" : "Series"),
      folder: "watchLater",
      addedAt: Date.now()
    };
    const next = exists ? list.filter(x => x.path !== path) : [entry, ...list].slice(0, 60);
    try {
      localStorage.setItem(WATCHLIST_KEY, JSON.stringify(next));
    } catch {}
    syncWatchlistButtons();
    showToast(exists ? "Removed from your list" : "Added to your list");
  }

  function syncWatchlistButtons() {
    const active = isInWatchlist();
    const topBtn = $("#cvWatchTopList");
    const actionBtn = $("#cvWatchActionList");
    if (topBtn) topBtn.classList.toggle("active", active);
    if (actionBtn) {
      actionBtn.classList.toggle("active", active);
      actionBtn.innerHTML = active
        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="20 6 9 17 4 12"/></svg><span>In my list</span>`
        : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 12H3"/><path d="M16 6H3"/><path d="M16 18H3"/><path d="M18 9v6"/><path d="M21 12h-6"/></svg><span>Add to list</span>`;
    }
  }

  async function shareCurrentTitle() {
    const title = watchDetail?.title || requestedTitle || "MovieStream BD";
    const url = location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast("Watch link copied to clipboard");
    } catch {
      showToast("Copy link from your browser address bar");
    }
  }

  function renderEpisodeButtons(groups) {
    const strip = $("#cvEpisodeStrip");
    if (!strip) return;
    const activeGroup = groups.get(selectedSeasonNum) || [...groups.values()][0] || [];
    strip.classList.toggle("expanded", showAllEpisodes);

    const allBtn =
      activeGroup.length > 1
        ? `<button type="button" class="cv-ep-btn ${showAllEpisodes ? "active" : ""}" id="cvToggleAllEps">All</button>`
        : "";
    const btns = activeGroup
      .map(({ ep, idx }) => {
        const labelNum = String(ep.episodeNumber || ep.number || idx + 1).padStart(2, "0");
        return `<button type="button" class="cv-ep-btn ${idx === selectedEpIdx ? "active" : ""}" data-watch-ep="${idx}" aria-label="Play episode ${labelNum}">${labelNum}</button>`;
      })
      .join("");

    strip.innerHTML =
      activeGroup.length <= 1 && watchDetail?.isMovie
        ? `<button type="button" class="cv-ep-btn active" data-watch-ep="0">Full Movie</button>`
        : allBtn + btns;
  }

  function updateDownloadLink() {
    const dlBtn = $("#movieWatchDownload");
    const fullCenterLink = $("#cvWatchDlCenterLink");
    const qs = new URLSearchParams({
      path: String(path || ""),
      title: String(watchDetail?.title || requestedTitle || ""),
      episode: String(selectedEpIdx)
    });
    const activeQual = String(playerApi?.getState?.().activeQuality || "").trim();
    if (activeQual && !/^auto$/i.test(activeQual)) {
      const numQ = activeQual.match(/\d{3,4}/)?.[0];
      qs.set("quality", numQ ? `${numQ}p` : activeQual);
    }
    const href = `download.html?${qs.toString()}`;
    if (dlBtn) dlBtn.href = href;
    if (fullCenterLink) fullCenterLink.href = href;
  }

  function stripExternalBrandLabel(raw) {
    return String(raw || "")
      .replace(/movielinkbd(?:\.[a-z0-9-]+)*/gi, "MovieStreamBD")
      .replace(/movie\s*link\s*bd/gi, "MovieStreamBD")
      .replace(/\s+/g, " ")
      .trim();
  }

  function formatInlineDlBytes(val) {
    if (typeof val === "string" && /\b(?:mb|gb|kb|tb)\b/i.test(val)) return val.trim();
    const n = Number(val || 0);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (n >= 1024 * 1024) return `${Math.round(n / (1024 * 1024))} MB`;
    return `${Math.max(1, Math.round(n / 1024))} KB`;
  }

  function sanitizeInlineDlUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    try {
      const u = new URL(s, location.origin);
      if (!/^https?:$/i.test(u.protocol)) return "";
      if (u.hostname === "okay-891h.onrender.com" && u.pathname === "/api/mb-stream.mp4") {
        const t = u.searchParams.get("t") || "";
        return t ? `/api/cinepulse-media?t=${encodeURIComponent(t)}` : "";
      }
      if (u.hostname === "okay-891h.onrender.com") return "";
      for (const k of ["api_key", "apikey", "x-api-key", "x_api_key"]) {
        u.searchParams.delete(k);
      }
      return u.origin === location.origin ? u.pathname + u.search : u.href;
    } catch {
      return "";
    }
  }

  function decorateInlineDlUrl(rawUrl, filename) {
    const clean = sanitizeInlineDlUrl(rawUrl);
    if (!clean) return "";
    try {
      const u = new URL(clean, location.origin);
      if (
        u.origin === location.origin &&
        (u.pathname === "/api/cinepulse-media" ||
          u.pathname === "/api/mlbd-stream.mp4" ||
          u.pathname === "/api/movie-api/download-file")
      ) {
        u.searchParams.set("download", "1");
        if (filename) u.searchParams.set("filename", filename);
        return u.pathname + u.search;
      }
      return u.origin === location.origin ? u.pathname + u.search : u.href;
    } catch {
      return clean;
    }
  }

  function buildInlineDlFilename(ep, quality) {
    const stem = String(watchDetail?.title || requestedTitle || "MovieStreamBD")
      .replace(/[\\/:*?"<>|\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 96) || "MovieStreamBD";
    const se = Number(ep?.seasonNumber ?? ep?.se ?? 0) || 0;
    const epNum = Number(ep?.episodeNumber ?? ep?.number ?? 0) || 0;
    const isMulti = episodes.length > 1 || (!watchDetail?.isMovie && (se > 0 || epNum > 0));
    const epTag = isMulti
      ? (se > 0 ? ` - S${String(se).padStart(2, "0")}E${String(epNum || 1).padStart(2, "0")}` : ` - EP${String(epNum || 1).padStart(2, "0")}`)
      : "";
    const qTag = String(quality || "HD").replace(/[\\/:*?"<>|\r\n]+/g, "").trim() || "HD";
    return `${stem}${epTag} - ${qTag}.mp4`;
  }

  function renderInlineWatchDownloads(epIdx = selectedEpIdx, opts = {}) {
    const box = $("#cvWatchDownloadsBox");
    if (!box || offlineId) return;
    const ep = episodes[epIdx] || episodes[0] || {};
    const loadingStream = Boolean(opts.loadingStream);
    const extraBtns = Array.isArray(opts.extraDownloadButtons) ? opts.extraDownloadButtons : [];

    // 1. Collect Direct MP4 links (exclude HLS .m3u8 and HTML embeds)
    const isHlsOrEmbed = (url, item) => {
      const fmt = String(item?.format || item?.type || item?.mime || item?.mimeType || "").toLowerCase();
      const u = String(url || "");
      return (
        fmt === "embed" ||
        fmt === "text/html" ||
        fmt.includes("hls") ||
        fmt.includes("mpegurl") ||
        fmt.includes("dash") ||
        /\.m3u8(?:$|[?#])/i.test(u) ||
        /\/api\/(?:mlbd-hls|ios-hls|sports-hls)/i.test(u) ||
        /(?:vidsrc\.|2embed\.|\/embed(?:tv)?\/)/i.test(u)
      );
    };

    const mp4Candidates = [
      ...(Array.isArray(currentPlayableSources) ? currentPlayableSources : []),
      ...(Array.isArray(ep?.sources) ? ep.sources : []),
      ...(Array.isArray(ep?.downloadButtons) ? ep.downloadButtons.filter(b => b && b.type === "mp4") : []),
      ...extraBtns.filter(b => b && b.type === "mp4")
    ];

    const mp4Links = [];
    const seenMp4 = new Set();
    for (const s of mp4Candidates) {
      const rawUrl = s?.downloadUrl || s?.url || s?.proxyUrl || "";
      if (!rawUrl || isHlsOrEmbed(rawUrl, s)) continue;
      const cleanUrl = sanitizeInlineDlUrl(rawUrl);
      if (!cleanUrl) continue;
      const qRaw = String(s?.quality || s?.resolution || "HD").trim();
      const qNum = Number(qRaw.match(/\d{3,4}/)?.[0] || 0);
      const quality = qNum ? `${qNum}p` : (/4k/i.test(qRaw) ? "4K" : qRaw || "HD");
      const dedupeKey = (() => {
        try {
          const u = new URL(cleanUrl, location.origin);
          const tok = u.searchParams.get("mb") || u.searchParams.get("mlbd") || u.searchParams.get("t") || u.pathname;
          return `${tok}:${quality}`.toLowerCase();
        } catch {
          return `${cleanUrl}:${quality}`.toLowerCase();
        }
      })();
      if (seenMp4.has(dedupeKey)) continue;
      seenMp4.add(dedupeKey);
      const fname = buildInlineDlFilename(ep, quality);
      const href = decorateInlineDlUrl(cleanUrl, fname);
      if (!href) continue;
      const sizeText = formatInlineDlBytes(s?.sizeText || s?.sizeBytes || s?.size || 0);
      const langText = String(s?.language || watchDetail?.language || "").split("·")[0].trim();
      mp4Links.push({
        quality,
        qNum,
        href,
        fname,
        sizeText,
        langText,
        isTrailer: Boolean(s?.isTrailer),
        isExternal: /^https?:\/\//i.test(href)
      });
    }
    mp4Links.sort((a, b) => (a.isTrailer ? 1 : 0) - (b.isTrailer ? 1 : 0) || b.qNum - a.qNum);

    // 2. Collect Gateway / Mirror download links (480p / 720p / 1080p / 4K / Best Quality)
    const rawGateway = [
      ...(Array.isArray(ep?.downloadButtons) ? ep.downloadButtons : []),
      ...extraBtns,
      ...(episodes.length <= 1 && Array.isArray(watchDetail?.downloadButtons) ? watchDetail.downloadButtons : [])
    ];
    const gatewayLinks = [];
    const seenGateway = new Set();
    for (const b of rawGateway) {
      if (!b?.url || b.type !== "gateway") continue;
      const cleanUrl = sanitizeInlineDlUrl(b.url);
      if (!cleanUrl || seenGateway.has(cleanUrl)) continue;
      seenGateway.add(cleanUrl);
      const label =
        stripExternalBrandLabel(b.label || `Download ${b.quality || "HD"}`)
          .replace(/^(?:MovieStreamBD\s*[-:|]\s*)+/i, "")
          .trim() || `Download ${b.quality || "HD"}`;
      const sizeText = formatInlineDlBytes(b.sizeText || b.size || "");
      const provider = stripExternalBrandLabel(b.provider || "MovieStreamBD Mirror") || "MovieStreamBD Mirror";
      gatewayLinks.push({ url: cleanUrl, label, sizeText, provider, quality: b.quality || "" });
    }

    // 3. Collect Subtitle download links (like "English Subtitle" button)
    const rawSubs = [
      ...(Array.isArray(currentSubtitles) ? currentSubtitles : []),
      ...(Array.isArray(ep?.subtitles) ? ep.subtitles : []),
      ...(episodes.length <= 1 && Array.isArray(watchDetail?.subtitles) ? watchDetail.subtitles : [])
    ];
    const subLinks = [];
    const seenSub = new Set();
    for (const sub of rawSubs) {
      const cleanUrl = sanitizeInlineDlUrl(sub?.url || sub?.src || "");
      if (!cleanUrl || seenSub.has(cleanUrl)) continue;
      const label = String(sub?.label || sub?.language || sub?.lang || "").trim() || "Subtitle";
      const labelKey = label.toLowerCase();
      if (seenSub.has(`lbl:${labelKey}`)) continue;
      seenSub.add(cleanUrl);
      seenSub.add(`lbl:${labelKey}`);
      subLinks.push({
        url: cleanUrl,
        label: /subtitle/i.test(label) ? label : `${label} Subtitle`
      });
      if (subLinks.length >= 2) break;
    }

    const totalCount = mp4Links.length + gatewayLinks.length + subLinks.length;
    if (!totalCount && !loadingStream && isWatchUpcoming(watchDetail)) {
      box.hidden = true;
      return;
    }

    box.hidden = false;
    const se = Number(ep?.seasonNumber ?? ep?.se ?? 0) || 0;
    const epNum = Number(ep?.episodeNumber ?? ep?.number ?? epIdx + 1) || (epIdx + 1);
    const epBadge = episodes.length > 1
      ? `<span class="cv-watch-dl-ep-badge">${se > 0 ? `S${String(se).padStart(2, "0")} · ` : ""}EP ${String(epNum).padStart(2, "0")}</span>`
      : "";

    const cloudIcon = '<svg class="cv-dl-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 13v8"/><path d="m8 17 4 4 4-4"/><path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2"/></svg>';

    const mp4Html = mp4Links
      .map(s => {
        const sub = [s.sizeText || "Direct MP4", s.langText, s.isTrailer ? "Trailer" : ""].filter(Boolean).join(" · ");
        const extAttrs = s.isExternal ? ' referrerpolicy="no-referrer" rel="noopener noreferrer"' : "";
        return `<a class="cv-watch-dl-btn is-direct" href="${esc(s.href)}" download="${esc(s.fname)}" data-inline-mp4="${esc(s.quality)}"${extAttrs}>
          ${cloudIcon}
          <span class="cv-watch-dl-btn-txt"><b>Download ${esc(s.quality)}</b><small>${esc(sub)}</small></span>
          <i class="cv-watch-dl-arrow" aria-hidden="true">↓</i>
        </a>`;
      })
      .join("");

    const gatewayHtml = gatewayLinks
      .map(b => {
        const sub = [b.sizeText, b.provider].filter(Boolean).join(" · ");
        return `<a class="cv-watch-dl-btn is-mirror" href="${esc(b.url)}" data-mlbd-gateway="1">
          ${cloudIcon}
          <span class="cv-watch-dl-btn-txt"><b>${esc(b.label)}</b><small>${esc(sub)}</small></span>
          <i class="cv-watch-dl-arrow" aria-hidden="true">↗</i>
        </a>`;
      })
      .join("");

    const subHtml = subLinks
      .map(s => `<a class="cv-watch-dl-btn is-sub" href="${esc(s.url)}" download rel="noopener noreferrer">
          ${cloudIcon}
          <span class="cv-watch-dl-btn-txt"><b>${esc(s.label)}</b><small>VTT / SRT Caption</small></span>
          <i class="cv-watch-dl-arrow" aria-hidden="true">↓</i>
        </a>`)
      .join("");

    const bodyHtml = totalCount
      ? `<div class="cv-watch-dl-grid">${mp4Html}${gatewayHtml}${subHtml}</div>${loadingStream && !mp4Links.length ? `<div class="cv-watch-dl-hint">Checking direct MP4 server links…</div>` : ""}`
      : loadingStream
        ? `<div class="cv-watch-dl-loading">Loading download links…</div>`
        : `<div class="cv-watch-dl-hint">এই ভিডিওর সরাসরি ডাউনলোড লিংক এখনো পাওয়া যায়নি। অন্য Audio Dub বা Episode চেষ্টা করুন।</div>`;

    const primaryMp4 = mp4Links.find(x => !x.isTrailer) || mp4Links[0] || null;
    const quickBarHtml = primaryMp4
      ? `<div class="cv-watch-dl-quick">
          <a class="cv-watch-dl-primary" href="${esc(primaryMp4.href)}" download="${esc(primaryMp4.fname)}" data-inline-mp4="${esc(primaryMp4.quality)}"${primaryMp4.isExternal ? ' referrerpolicy="no-referrer" rel="noopener noreferrer"' : ""}>
            <span>⚡ ONE CLICK DOWNLOAD · ${esc(primaryMp4.quality)}<small>${esc([primaryMp4.sizeText || "Direct Server", primaryMp4.langText || "Direct MP4"].filter(Boolean).join(" · "))}</small></span>
            <b aria-hidden="true">↓</b>
          </a>
          <button type="button" class="cv-watch-dl-offline" data-inline-offline-save="1">
            <span>📥 SAVE OFFLINE<small>Watch without internet</small></span>
            <b aria-hidden="true">▶</b>
          </button>
        </div>`
      : "";

    const dlCenterQs = new URLSearchParams({
      path: String(path || ""),
      title: String(watchDetail?.title || requestedTitle || ""),
      episode: String(epIdx)
    });

    box.innerHTML = `
      <div class="cv-watch-vlc-tip">
        <span>🔇 মুভি প্লে করলে সাউন্ড না আসলে <b>VLC Player</b> দিয়ে প্লে করুন — সমস্যা ঠিক হবে।</span>
        <a href="https://www.videolan.org/vlc/" target="_blank" rel="noopener noreferrer" class="cv-vlc-chip">▶ VLC Player ডাউনলোড</a>
      </div>
      <div class="cv-watch-dl-head">
        <div class="cv-watch-dl-title">
          <span aria-hidden="true">👇</span>
          <h2>DOWNLOAD LINKS</h2>
          <span aria-hidden="true">👇</span>
          ${epBadge}
        </div>
        <a id="cvWatchDlCenterLink" class="cv-watch-dl-center" href="download.html?${esc(dlCenterQs.toString())}">More Options ↗</a>
      </div>
      ${quickBarHtml}
      ${bodyHtml}
      <div class="cv-watch-dl-foot">MovieStreamBD · Direct &amp; Verified Mirror Downloads</div>
    `;
  }

  function syncPlayerUiState() {
    updateDownloadLink();
    if (!playerApi) return;
    const st = playerApi.getState();

    // Update utility strip buttons below player
    const boostChip = $("#cvUtilBoost");
    const subChip = $("#cvUtilSub");
    const qualChip = $("#cvUtilQual");
    const ambientChip = $("#cvUtilAmbient");
    if (boostChip) {
      boostChip.classList.toggle("boosted", st.soundBoost > 100);
      boostChip.innerHTML = `<span aria-hidden="true">🔊</span> Sound Boost: ${st.soundBoost}%`;
    }
    if (subChip) {
      const activeSub = st.activeSubtitleIdx >= 0 ? st.subtitles[st.activeSubtitleIdx] : null;
      subChip.classList.toggle("active", Boolean(activeSub));
      subChip.textContent = activeSub ? `CC: ${activeSub.label}` : "Subtitles (CC)";
    }
    if (qualChip) {
      const qualText = st.preferredQuality === "auto" ? `Auto (${st.activeQuality})` : st.activeQuality;
      qualChip.textContent = qualText;
    }
    if (ambientChip) {
      ambientChip.classList.toggle("active", Boolean(st.ambientMode));
      ambientChip.setAttribute("aria-pressed", st.ambientMode ? "true" : "false");
      const labelEl = ambientChip.querySelector("span");
      if (labelEl) labelEl.textContent = st.ambientMode ? "Ambient: ON" : "Ambient: OFF";
    }

    // Update Settings modal if open
    const modal = $("#cvPlayerSettingsModal");
    if (!modal || modal.hidden) return;

    const isSaver = st.playbackMode === "data-saver";
    const modeVal = $("#cvModalPlaybackModeVal");
    const modeHint = $("#cvModalPlaybackModeHint");
    if (modeVal) {
      modeVal.textContent = isSaver ? "Data Saver ON" : "High Quality";
      modeVal.style.color = isSaver ? "#34d399" : "#fda4af";
    }
    if (modeHint) {
      modeHint.textContent = isSaver
        ? "Caps bitrate (≤480p) and limits background buffering."
        : "Streams highest available HD resolution & full bitrate.";
    }
    modal.querySelectorAll("[data-set-playback-mode]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.setPlaybackMode === (st.playbackMode || "high-quality"));
    });

    const qualGrid = $("#cvModalQualGrid");
    if (qualGrid) {
      const autoLabel = `Auto (${st.activeQuality})`;
      const pills = [
        `<button type="button" class="cv-qs-btn ${st.preferredQuality === "auto" ? "active" : ""}" data-set-quality="auto">${esc(autoLabel)}${st.preferredQuality === "auto" ? " <span>✓</span>" : ""}</button>`,
        ...st.qualities
          .slice()
          .sort((a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10))
          .map(q => {
            const active = st.preferredQuality === q;
            return `<button type="button" class="cv-qs-btn ${active ? "active" : ""}" data-set-quality="${esc(q)}">${esc(q)} HD${active ? " <span>✓</span>" : ""}</button>`;
          })
      ];
      qualGrid.innerHTML = pills.join("");
    }

    const boostVal = $("#cvModalBoostVal");
    const boostRange = $("#cvModalBoostRange");
    if (boostVal) boostVal.innerHTML = `${st.soundBoost}%${st.soundBoost > 100 ? " 🔥" : ""}`;
    if (boostRange && Number(boostRange.value) !== st.soundBoost) boostRange.value = String(st.soundBoost);
    modal.querySelectorAll("[data-boost-preset]").forEach(btn => {
      btn.classList.toggle("active", Number(btn.dataset.boostPreset) === st.soundBoost);
    });

    const brightVal = $("#cvModalBrightVal");
    const brightRange = $("#cvModalBrightRange");
    if (brightVal) brightVal.textContent = `${st.brightness}%`;
    if (brightRange && Number(brightRange.value) !== st.brightness) brightRange.value = String(st.brightness);

    const ambientVal = $("#cvModalAmbientVal");
    const ambientLevels = $("#cvModalAmbientLevels");
    if (ambientVal) {
      ambientVal.textContent = st.ambientMode ? "ON ✓" : "OFF";
      ambientVal.classList.toggle("on", Boolean(st.ambientMode));
    }
    if (ambientLevels) {
      ambientLevels.hidden = !st.ambientMode;
      ambientLevels.querySelectorAll("[data-ambient-level]").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.ambientLevel === st.ambientLevel);
      });
    }

    const bnToggleVal = $("#cvModalBnSubVal");
    if (bnToggleVal) {
      const activeSub = st.activeSubtitleIdx >= 0 ? st.subtitles[st.activeSubtitleIdx] : null;
      bnToggleVal.textContent = activeSub ? `${activeSub.label} ✓` : st.subtitles.length ? "OFF" : "Unavailable";
      bnToggleVal.classList.toggle("on", Boolean(activeSub));
    }

    const subPicker = $("#cvModalSubTracks");
    if (subPicker) {
      if (st.subtitles.length) {
        subPicker.hidden = false;
        subPicker.innerHTML = [
          `<button type="button" class="cv-sub-pill ${st.activeSubtitleIdx < 0 ? "active" : ""}" data-set-sub="-1">OFF</button>`,
          ...st.subtitles.map(
            s => `<button type="button" class="cv-sub-pill ${st.activeSubtitleIdx === s.index ? "active" : ""}" data-set-sub="${s.index}">${esc(s.label)}</button>`
          )
        ].join("");
      } else {
        subPicker.hidden = true;
      }
    }

    const speedVal = $("#cvModalSpeedVal");
    if (speedVal) speedVal.textContent = `${st.speed}x`;
    modal.querySelectorAll("[data-set-speed]").forEach(btn => {
      btn.classList.toggle("active", Number(btn.dataset.setSpeed) === st.speed);
    });

    const audioSec = $("#cvModalAudioSection");
    const audioPicker = $("#cvModalAudioTracks");
    if (audioSec && audioPicker) {
      if (Array.isArray(st.audioTracks) && st.audioTracks.length > 1) {
        audioSec.hidden = false;
        audioPicker.innerHTML = st.audioTracks
          .map(a => `<button type="button" class="cv-sub-pill ${st.activeAudioIdx === a.index ? "active" : ""}" data-set-audio="${a.index}">${esc(a.label)}</button>`)
          .join("");
      } else {
        audioSec.hidden = true;
      }
    }
  }

  function ensureSettingsModal() {
    let modal = $("#cvPlayerSettingsModal");
    if (modal) return modal;

    modal = document.createElement("div");
    modal.id = "cvPlayerSettingsModal";
    modal.className = "cv-ps-backdrop";
    modal.hidden = true;
    modal.innerHTML = `
      <div class="cv-ps-card" role="dialog" aria-modal="true" aria-label="Player Settings">
        <div class="cv-ps-head">
          <span class="cv-ps-head-title">PLAYBACK DATA MODE (ডেটা সেভার)</span>
          <button type="button" class="cv-ps-close" aria-label="Close settings">×</button>
        </div>
        <div class="cv-ps-row-head" style="margin-bottom:8px">
          <small id="cvModalPlaybackModeHint" style="color:#94a3b8;font-size:12px">Streams highest available HD resolution &amp; full bitrate.</small>
          <b id="cvModalPlaybackModeVal" style="font-size:12px">High Quality</b>
        </div>
        <div class="cv-qs-grid" style="margin-bottom:14px">
          <button type="button" class="cv-qs-btn" data-set-playback-mode="data-saver">⚡ Data Saver</button>
          <button type="button" class="cv-qs-btn" data-set-playback-mode="high-quality">✨ High Quality</button>
        </div>

        <div class="cv-ps-head" style="margin-top:4px">
          <span class="cv-ps-head-title">VIDEO QUALITY (কোয়ালিটি সিলেক্ট করুন)</span>
        </div>
        <div id="cvModalQualGrid" class="cv-qs-grid"></div>

        <div class="cv-ps-section">
          <div class="cv-ps-row-head">
            <span>🔊 Ultra Sound Boost (সাউন্ড বুস্ট)</span>
            <b id="cvModalBoostVal" class="cv-ps-boost-val">100%</b>
          </div>
          <input id="cvModalBoostRange" class="cv-ps-slider cv-ps-slider-red" type="range" min="100" max="400" step="5" value="100" aria-label="Ultra Sound Boost percentage">
          <div class="cv-boost-presets">
            <button type="button" data-boost-preset="100">100%</button>
            <button type="button" data-boost-preset="150">150%</button>
            <button type="button" data-boost-preset="200">200%</button>
            <button type="button" data-boost-preset="300">300%</button>
            <button type="button" data-boost-preset="400">400% 🔥</button>
          </div>
        </div>

        <div class="cv-ps-section">
          <div class="cv-ps-row-head">
            <span>☀ Brightness (ব্রাইটনেস)</span>
            <b id="cvModalBrightVal" class="cv-ps-bright-val">100%</b>
          </div>
          <input id="cvModalBrightRange" class="cv-ps-slider cv-ps-slider-gold" type="range" min="30" max="180" step="5" value="100" aria-label="Screen brightness percentage">
        </div>

        <div class="cv-ps-section">
          <div class="cv-ps-subhead">SCREEN &amp; PIP MODE</div>
          <div class="cv-screen-grid">
            <button type="button" class="cv-screen-btn" data-screen-mode="portrait">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M12 18h.01"/></svg>
              <span>Portrait</span>
            </button>
            <button type="button" class="cv-screen-btn" data-screen-mode="landscape">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
              <span>Landscape</span>
            </button>
            <button type="button" class="cv-screen-btn" data-screen-mode="pip">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="15" rx="2"/><rect x="12" y="10" width="8" height="6" rx="1"/></svg>
              <span>PiP Mode</span>
            </button>
          </div>
        </div>

        <button type="button" id="cvModalAmbientBtn" class="cv-ps-action-row">
          <span>Ambient Mode (সিনেমা গ্লো লাইট)</span>
          <b id="cvModalAmbientVal" class="on">ON ✓</b>
        </button>
        <div id="cvModalAmbientLevels" class="cv-sub-pill-strip">
          <button type="button" class="cv-sub-pill" data-ambient-level="soft">Soft</button>
          <button type="button" class="cv-sub-pill" data-ambient-level="cinema">Cinema</button>
          <button type="button" class="cv-sub-pill" data-ambient-level="vivid">Vivid</button>
        </div>

        <button type="button" id="cvModalBnSubBtn" class="cv-ps-action-row">
          <span>বাংলা Subtitle</span>
          <b id="cvModalBnSubVal">OFF</b>
        </button>
        <div id="cvModalSubTracks" class="cv-sub-pill-strip" hidden></div>
        <button type="button" id="cvModalExtractSubBtn" class="cv-ps-action-row" style="margin-top:6px">
          <span>Extract Embedded Subtitles (MKV)</span>
          <b id="cvModalExtractSubVal" style="color:#fca5a5">Extract</b>
        </button>

        <div id="cvModalAudioSection" hidden>
          <div class="cv-ps-action-row"><span>Audio Track (Multi-Audio)</span></div>
          <div id="cvModalAudioTracks" class="cv-sub-pill-strip"></div>
        </div>

        <div class="cv-ps-action-row cv-ps-speed-row">
          <span>Playback Speed</span>
          <b id="cvModalSpeedVal" class="cv-ps-speed-val">1x</b>
        </div>
        <div class="cv-speed-pills">
          <button type="button" data-set-speed="0.5">0.5x</button>
          <button type="button" data-set-speed="0.75">0.75x</button>
          <button type="button" data-set-speed="1">1x</button>
          <button type="button" data-set-speed="1.25">1.25x</button>
          <button type="button" data-set-speed="1.5">1.5x</button>
          <button type="button" data-set-speed="2">2x</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener("click", e => {
      if (e.target === modal || e.target.closest(".cv-ps-close")) {
        modal.hidden = true;
        $("#cvWatchTopSettings")?.classList.remove("active");
        return;
      }
      const modePick = e.target.closest("[data-set-playback-mode]");
      if (modePick && playerApi) {
        playerApi.setPlaybackMode?.(modePick.dataset.setPlaybackMode);
        syncPlayerUiState();
        return;
      }
      const qBtn = e.target.closest("[data-set-quality]");
      if (qBtn && playerApi) {
        playerApi.selectQuality(qBtn.dataset.setQuality);
        syncPlayerUiState();
        return;
      }
      const boostBtn = e.target.closest("[data-boost-preset]");
      if (boostBtn && playerApi) {
        playerApi.setSoundBoost(Number(boostBtn.dataset.boostPreset));
        syncPlayerUiState();
        return;
      }
      const modeBtn = e.target.closest("[data-screen-mode]");
      if (modeBtn && playerApi) {
        playerApi.setScreenMode(modeBtn.dataset.screenMode);
        modal.hidden = true;
        $("#cvWatchTopSettings")?.classList.remove("active");
        return;
      }
      if (e.target.closest("#cvModalAmbientBtn") && playerApi) {
        playerApi.toggleAmbientMode?.();
        syncPlayerUiState();
        return;
      }
      const ambLevelBtn = e.target.closest("[data-ambient-level]");
      if (ambLevelBtn && playerApi) {
        playerApi.setAmbientLevel?.(ambLevelBtn.dataset.ambientLevel);
        syncPlayerUiState();
        return;
      }
      if (e.target.closest("#cvModalBnSubBtn") && playerApi) {
        const res = playerApi.toggleBanglaSubtitle();
        if (res < 0 && !playerApi.getState().subtitles.length) {
          showToast("No subtitle tracks available for this episode");
        }
        syncPlayerUiState();
        return;
      }
      if (e.target.closest("#cvModalExtractSubBtn")) {
        extractEmbeddedMkvSubtitles();
        return;
      }
      const subBtn = e.target.closest("[data-set-sub]");
      if (subBtn && playerApi) {
        playerApi.setActiveSubtitle(Number(subBtn.dataset.setSub));
        syncPlayerUiState();
        return;
      }
      const audioBtn = e.target.closest("[data-set-audio]");
      if (audioBtn && playerApi) {
        playerApi.setAudioTrack?.(Number(audioBtn.dataset.setAudio));
        syncPlayerUiState();
        return;
      }
      const spdBtn = e.target.closest("[data-set-speed]");
      if (spdBtn && playerApi) {
        playerApi.setSpeed(Number(spdBtn.dataset.setSpeed));
        syncPlayerUiState();
      }
    });

    $("#cvModalBoostRange")?.addEventListener("input", e => {
      playerApi?.setSoundBoost(Number(e.target.value));
      syncPlayerUiState();
    });
    $("#cvModalBrightRange")?.addEventListener("input", e => {
      playerApi?.setBrightness(Number(e.target.value));
      syncPlayerUiState();
    });

    return modal;
  }

  let mkvSubExtracting = false;
  async function extractEmbeddedMkvSubtitles() {
    if (mkvSubExtracting) return;
    const activeSrc = playerApi?.getActiveSource?.() || currentPlayableSources[0];
    const targetUrl = String(activeSrc?.originalUrl || activeSrc?.directUrl || activeSrc?.url || "").trim();
    if (!targetUrl) {
      showToast("ভিডিও স্ট্রিম লোড হওয়ার পর আবার চেষ্টা করুন");
      return;
    }
    const statusLabel = $("#cvModalExtractSubVal");
    mkvSubExtracting = true;
    if (statusLabel) statusLabel.textContent = "Extracting…";
    try {
      const video = $("#movieWatchVideo");
      const curSec = Math.max(0, Math.floor(video?.currentTime || 0));
      let resp = await fetch(`/api/subtitles/extract?url=${encodeURIComponent(targetUrl)}&mode=probe`);
      let data = await resp.json().catch(() => ({}));
      if ((!resp.ok || !data?.ok || !data?.vtt) && curSec >= 0) {
        resp = await fetch(`/api/subtitles/extract?url=${encodeURIComponent(targetUrl)}&mode=window&start=${curSec}`);
        data = await resp.json().catch(() => ({}));
      }
      if (!resp.ok || !data?.ok || !data?.vtt) {
        throw new Error(data?.error || "No embedded MKV subtitle track found");
      }
      const blobUrl = URL.createObjectURL(new Blob([data.vtt], { type: "text/vtt" }));
      const nextSub = { label: "Embedded (MKV)", language: "en", url: blobUrl };
      currentSubtitles = [...currentSubtitles.filter(s => s?.label !== "Embedded (MKV)"), nextSub];
      if (playerApi?.setSubtitles) {
        await playerApi.setSubtitles(currentSubtitles);
        const st = playerApi.getState();
        const foundIdx = (st?.subtitles || []).findIndex(s => s.label === "Embedded (MKV)");
        if (foundIdx >= 0) playerApi.setActiveSubtitle(foundIdx);
      }
      if (statusLabel) statusLabel.textContent = "Loaded ✓";
      syncPlayerUiState();
      showToast("MKV সাবটাইটেল যুক্ত হয়েছে!");
    } catch (err) {
      if (statusLabel) statusLabel.textContent = "Unavailable";
      showToast(err?.message || "এমবেডেড সাবটাইটেল পাওয়া যায়নি");
    } finally {
      mkvSubExtracting = false;
    }
  }

  function closeReportModal() {
    const m = $("#cvBrokenReportModal");
    if (!m) return;
    m.remove();
    document.body.classList.remove("cv-modal-open");
  }

  function openBrokenLinkReportModal() {
    closeReportModal();
    const ep = episodes[selectedEpIdx];
    const epLabel = watchDetail?.isMovie
      ? "Full Movie"
      : `S${String(Number(ep?.seasonNumber ?? ep?.se ?? 1) || 1).padStart(2, "0")}E${String(Number(ep?.episodeNumber ?? ep?.number ?? selectedEpIdx + 1) || 1).padStart(2, "0")}`;
    const title = watchDetail?.title || requestedTitle || "Untitled";

    const modal = document.createElement("div");
    modal.id = "cvBrokenReportModal";
    modal.className = "cv-details-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Report Broken Video Link");
    modal.innerHTML = `
      <div class="cv-details-backdrop" data-close-report></div>
      <div class="cv-req-sheet">
        <button type="button" class="cv-details-close" data-close-report aria-label="Close report modal">×</button>
        <h2 class="cv-req-title">⚠️ Report Broken Link (লিংক রিপোর্ট)</h2>
        <p class="cv-req-sub">${esc(title)} · ${esc(epLabel)}</p>
        <form id="cvReportForm" class="cv-req-form">
          <div class="cv-req-field">
            <label for="cvReportReason">সমস্যার ধরন (Issue Type)</label>
            <select id="cvReportReason" class="cv-req-select">
              <option value="Video not playing / Server error">ভিডিও প্লে হচ্ছে না (Video not playing)</option>
              <option value="Audio or Dub mismatch">অডিও বা ডাবিং সমস্যা (Audio issue)</option>
              <option value="Subtitle missing or out of sync">সাবটাইটেল সমস্যা (Subtitle issue)</option>
              <option value="Wrong episode or dead download link">ভুল এপিসোড / ডাউনলোড কাজ করছে না</option>
            </select>
          </div>
          <div class="cv-req-field">
            <label for="cvReportNotes">বিস্তারিত বিবরণ (ঐচ্ছিক)</label>
            <textarea id="cvReportNotes" class="cv-req-textarea" maxlength="400" placeholder="কোন সার্ভারে সমস্যা হচ্ছে বা কী এরর দেখাচ্ছে লিখুন…"></textarea>
          </div>
          <button type="submit" id="cvReportSubmitBtn" class="cv-btn-blue-grad" style="width:100%">রিপোর্ট পাঠান</button>
        </form>
      </div>
    `;
    document.body.appendChild(modal);
    document.body.classList.add("cv-modal-open");

    modal.addEventListener("click", e => {
      if (e.target.closest("[data-close-report]")) closeReportModal();
    });

    $("#cvReportForm")?.addEventListener("submit", async e => {
      e.preventDefault();
      const reason = $("#cvReportReason")?.value || "Broken link";
      const extra = $("#cvReportNotes")?.value?.trim() || "";
      const notes = extra ? `${reason} — ${extra}` : reason;
      const btn = $("#cvReportSubmitBtn");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "পাঠানো হচ্ছে…";
      }
      try {
        const r = await fetch("/api/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "BROKEN_LINK",
            title,
            path,
            episode: epLabel,
            language: watchDetail?.language || "",
            notes
          })
        });
        const d = await r.json();
        if (!r.ok || !d?.ok) throw new Error(d?.error || "Report failed");
        showToast("রিপোর্ট জমা হয়েছে! দ্রুত লিংক ঠিক করা হবে।");
        closeReportModal();
      } catch (err) {
        showToast(err?.message || "রিপোর্ট পাঠানো যায়নি");
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "রিপোর্ট পাঠান";
        }
      }
    });
  }

  function openSettingsModal() {
    const modal = ensureSettingsModal();
    modal.hidden = false;
    $("#cvWatchTopSettings")?.classList.add("active");
    syncPlayerUiState();
  }

  async function playEpisode(idx, opts = {}) {
    const ep = episodes[idx];
    if (!ep) return;
    selectedEpIdx = idx;
    const reqId = ++streamReqId;
    const video = $("#movieWatchVideo");
    if (video && (opts.fromUserClick || opts.dubLock)) {
      video.muted = false;
      video.defaultMuted = false;
    }
    const streamMsg = $("#cvStreamStatusText");
    if (streamMsg) streamMsg.textContent = "Loading video stream…";
    const stageEl = root.querySelector(".cv-player-stage");
    if (stageEl) {
      stageEl.querySelector(".cv-stage-embed")?.remove();
      stageEl.querySelector(".cv-stage-fallback")?.remove();
      stageEl.querySelector(".cv-stage-loading")?.remove();
      const loadBox = document.createElement("div");
      loadBox.className = "cv-stage-loading";
      const bgPoster = safeImg(posterOf(watchDetail));
      loadBox.style.cssText =
        `position:absolute;inset:0;z-index:18;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:18px;text-align:center;color:#f3f4f6;border-radius:10px;${bgPoster ? `background:linear-gradient(rgba(8,10,16,.72),rgba(8,10,16,.84)),url('${bgPoster.replace(/'/g, "%27")}') center/cover no-repeat;` : "background:rgba(8,10,16,.92);"}`;
      loadBox.innerHTML = `<div style="width:36px;height:36px;border-radius:50%;border:3px solid rgba(255,255,255,.18);border-top-color:#f87171;animation:spin .8s linear infinite"></div>
        <div style="font-size:13px;font-weight:600;letter-spacing:.01em">Loading video stream…</div>`;
      stageEl.appendChild(loadBox);
    }
    if (video) {
      video.controls = false;
      video.style.opacity = "0";
      video.style.visibility = "";
    }

    root.querySelectorAll("[data-watch-ep]").forEach(b => b.classList.toggle("active", Number(b.dataset.watchEp) === idx));
    updateDownloadLink();
    currentPlayableSources = [];
    currentSubtitles = [];
    refreshOfflineBar();
    renderInlineWatchDownloads(idx, { loadingStream: true });

    const se = Number(ep.seasonNumber ?? ep.se ?? 0) || 0;
    const epNum = ep.ep != null ? Number(ep.ep) : Number(ep.episodeNumber ?? ep.number ?? 1);

    const streamCache = (window.__cvEpStreamCache = window.__cvEpStreamCache || new Map());
    const buildStreamQs = (targetEpIdx, optsObj = {}) => {
      const targetEp = episodes[targetEpIdx];
      const tSe = Number(targetEp?.seasonNumber ?? targetEp?.se ?? 0) || 0;
      const tEpNum = targetEp?.ep != null ? Number(targetEp.ep) : Number(targetEp?.episodeNumber ?? targetEp?.number ?? 1);
      return new URLSearchParams({
        path: String(path || watchDetail?.path || ""),
        subjectId: String(watchDetail?.subjectId || watchDetail?.id || ""),
        detailPath: String(watchDetail?.detailPath || ""),
        title: String(watchDetail?.title || ""),
        se: String(tSe),
        ep: String(tEpNum),
        ...(manualDubSelected || optsObj.dubLock ? { dubLock: "1" } : {})
      });
    };

    try {
      const qs = buildStreamQs(idx, opts);
      const cacheKey = qs.toString();
      const bypassCache = Boolean(opts.bypassCache);
      if (bypassCache) streamCache.delete(cacheKey);
      let r, payload;
      const cachedStream = !opts.retryCount && !bypassCache && streamCache.get(cacheKey);
      const inlineEpSourcesReady =
        !opts.retryCount &&
        !bypassCache &&
        !manualDubSelected &&
        !opts.dubLock &&
        Array.isArray(ep?.sources) &&
        ep.sources.length > 0 &&
        ep.sources.every(s => s && s.serverOk !== undefined);
      if (cachedStream && Date.now() - cachedStream.at < 120000) {
        r = { ok: true };
        payload = cachedStream.payload;
      } else if (inlineEpSourcesReady) {
        r = { ok: true };
        payload = {
          ok: true,
          sources: ep.sources,
          subtitles: Array.isArray(ep.subtitles) ? ep.subtitles : [],
          audioTracks: Array.isArray(ep.audioTracks) ? ep.audioTracks : []
        };
        streamCache.set(cacheKey, { payload, at: Date.now() });
      } else {
        try {
          const preStream = window.__cvWatchStreamPreload;
          if (
            preStream &&
            !opts.retryCount &&
            !bypassCache &&
            !manualDubSelected &&
            !opts.dubLock &&
            (preStream.path === String(path || watchDetail?.path || "") || preStream.path === initialWatchPath) &&
            ((preStream.se === 0 && se === 0 && (epNum === 0 || epNum === 1)) ||
              (preStream.se === se && preStream.ep === epNum)) &&
            preStream.promise
          ) {
            window.__cvWatchStreamPreload = null;
            const preRes = await preStream.promise.catch(() => null);
            if (preRes?.ok && Array.isArray(preRes?.data?.sources) && preRes.data.sources.length) {
              r = { ok: true };
              payload = preRes.data;
              if (!payload?.isTrailer) {
                streamCache.set(cacheKey, { payload, at: Date.now() });
              }
            }
          }
          if (!payload) {
            const streamFetchUrl = `/api/movie-api/stream?${cacheKey}${bypassCache ? "&fresh=1" : ""}`;
            ({ res: r, data: payload } = await safeFetchJson(streamFetchUrl, { cache: bypassCache ? "no-store" : "default", timeoutMs: 14000 }));
            if (r?.ok && Array.isArray(payload?.sources) && payload.sources.length && !payload?.isTrailer) {
              streamCache.set(cacheKey, { payload, at: Date.now() });
            }
          }
        } catch (fetchErr) {
          if (Array.isArray(ep?.sources) && ep.sources.length) {
            r = { ok: true };
            payload = { ok: true, sources: ep.sources, subtitles: Array.isArray(ep.subtitles) ? ep.subtitles : [], audioTracks: Array.isArray(ep.audioTracks) ? ep.audioTracks : [] };
          } else {
            throw fetchErr;
          }
        }
      }
      if (reqId !== streamReqId) return;

      const streamRoot = payload.stream || payload.data?.stream || payload.result?.stream || payload.data || payload.result || payload;
      let explicitList = Array.isArray(streamRoot.sources)
        ? streamRoot.sources
        : Array.isArray(streamRoot.streams)
          ? streamRoot.streams
          : Array.isArray(payload.sources)
            ? payload.sources
            : null;
      const sourceObjects = [];
      const visited = new Set();
      const skipWalkKeys = new Set(["subtitles", "subtitle", "captions", "caption", "tracks", "poster", "thumbnail", "images", "dubs"]);
      const isPlayableStreamUrl = url => {
        const s = String(url || "").trim();
        if (!s || (!/^(https?:)?\/\//i.test(s) && !/^\/(?!\/)/.test(s))) return false;
        if (/\/api\/moviebox-(?:subtitle|image)\//i.test(s) || /\/api\/poster\//i.test(s)) return false;
        if (/\.(?:vtt|srt|ass|ssa|jpg|jpeg|png|webp|svg)(?:$|[?#])/i.test(s)) return false;
        return true;
      };
      const sourceKeys = ["url", "playUrl", "play_url", "src", "file", "videoUrl", "video_url", "streamUrl", "stream_url", "downloadUrl", "download_url", "m3u8", "mp4", "proxyUrl", "proxy_url"];
      const walkStream = (node, depth = 0) => {
        if (!node || depth > 7 || typeof node !== "object" || visited.has(node)) return;
        visited.add(node);
        if (Array.isArray(node)) { node.forEach(item => walkStream(item, depth + 1)); return; }
        const candidate = sourceKeys.map(key => node[key]).find(value => typeof value === "string" && isPlayableStreamUrl(value));
        if (candidate) sourceObjects.push(node);
        for (const [key, value] of Object.entries(node)) {
          if (skipWalkKeys.has(key)) continue;
          if (value && typeof value === "object") walkStream(value, depth + 1);
          else if (typeof value === "string" && ["playUrl", "play_url", "videoUrl", "video_url", "streamUrl", "stream_url", "m3u8", "mp4"].includes(key) && isPlayableStreamUrl(value)) {
            sourceObjects.push({ [key]: value, quality: node.quality || node.resolution || node.label, type: node.type || node.mime || node.mimeType });
          }
        }
      };
      if (!explicitList?.length && Array.isArray(ep?.sources) && ep.sources.length) {
        explicitList = ep.sources;
      }
      if (explicitList && explicitList.length) {
        explicitList.forEach(item => {
          if (item && typeof item === "object") {
            const fmt = String(item.format || item.type || item.mime || item.mimeType || "");
            if (/\bdash\b|dash\+xml/i.test(fmt)) return;
            const candidate = sourceKeys.map(key => item[key]).find(value => typeof value === "string" && isPlayableStreamUrl(value) && !/\.mpd(?:$|[?#])/i.test(value));
            if (candidate) sourceObjects.push(item);
          } else if (typeof item === "string" && isPlayableStreamUrl(item) && !/\.mpd(?:$|[?#])/i.test(item)) {
            sourceObjects.push({ url: item, quality: "Auto", format: "MP4" });
          }
        });
      } else {
        walkStream(streamRoot);
      }
      const normQ = raw => {
        const s = String(raw || "Auto").trim();
        const m = /^(\d{3,4})\s*p?$/i.exec(s);
        return m ? `${m[1]}p` : s || "Auto";
      };
      const isWatchMlbd = watchDetail?.source === "movielinkbd" || watchDetail?.source === "movielinkbd-cinepulse";
      const isEmbedSourceLike = (url, item) => {
        const fmt = String(item?.format || item?.type || item?.mime || item?.mimeType || "").toLowerCase();
        return fmt === "embed" || fmt === "text/html" || /(?:vidsrc\.|2embed\.|\/embed(?:tv)?\/)/i.test(String(url || ""));
      };
      const sanitizeMediaSourceUrl = raw => {
        const s = String(raw || "").trim();
        if (!s) return "";
        try {
          const u = new URL(s, location.origin);
          if (!/^https?:$/i.test(u.protocol)) return "";
          const isCpStream =
            (u.hostname === "okay-891h.onrender.com" && u.pathname === "/api/mb-stream.mp4") ||
            u.pathname === "/api/mb-stream.mp4";
          for (const k of ["api_key", "apikey", "x-api-key", "x_api_key", "key", "auth", "authorization"]) {
            u.searchParams.delete(k);
          }
          if (isCpStream) {
            const t = u.searchParams.get("t") || "";
            return t ? `/api/cinepulse-media?t=${encodeURIComponent(t)}` : "";
          }
          return u.origin === location.origin ? u.pathname + u.search : u.href;
        } catch {
          return s;
        }
      };
      const isUnsafeWatchDirectUrl = raw =>
        /(?:okay-891h\.onrender\.com|hakunaymatata\.com|movielinkbd\.[a-z]+)|\/api\/mb-stream\.mp4|[?&](?:api_key|apikey|x-api-key)=/i.test(String(raw || ""));
      let sources = [...new Map(sourceObjects.map(s => {
        const url = sanitizeMediaSourceUrl(s.url || s.playUrl || s.play_url || s.src || s.file || s.videoUrl || s.video_url || s.streamUrl || s.stream_url || s.downloadUrl || s.download_url || s.m3u8 || s.mp4 || s.proxyUrl || s.proxy_url);
        const safeProxy = sanitizeMediaSourceUrl(s.proxyUrl || s.proxy_url || "");
        const safeDirect = sanitizeMediaSourceUrl(s.directUrl || "");
        const mime = s.type || s.mime || s.mimeType || (/\.m3u8(?:$|[?#])/i.test(url) ? "application/vnd.apple.mpegurl" : "video/mp4");
        const isEmb = isEmbedSourceLike(url, s);
        const fallbackProvider = isEmb
          ? (/2embed/i.test(String(url || "")) ? "Cloud Server 2" : "Cloud Server 1")
          : (isWatchMlbd ? "MovieStreamBD Mirror" : "MovieBox Direct");
        return [url, {
          url,
          quality: normQ(s.quality || s.resolution || s.label || s.name || "Auto"),
          provider: s.provider || s.source || fallbackProvider,
          format: String(s.format || ""),
          mime,
          audioLanguage: s.audioLanguage || s.audio_language || "",
          ...(safeProxy ? { proxyUrl: safeProxy } : {}),
          ...(safeDirect && !isUnsafeWatchDirectUrl(safeDirect) ? { directUrl: safeDirect } : {}),
          ...(s.directPlayback !== undefined ? { directPlayback: Boolean(s.directPlayback && !isUnsafeWatchDirectUrl(url)) } : {}),
          ...(s.directCors !== undefined ? { directCors: Boolean(s.directCors && !isUnsafeWatchDirectUrl(url)) } : {}),
          ...(s.serverOk !== undefined ? { serverOk: s.serverOk } : {}),
          ...(s.serverLatencyMs != null ? { serverLatencyMs: Number(s.serverLatencyMs) } : {}),
          ...(s.serverBps != null ? { serverBps: Number(s.serverBps) } : {}),
          ...(s.autoSelected ? { autoSelected: true } : {}),
          ...(s.autoFast ? { autoFast: true } : {})
        }];
      }).values())].filter(s => isPlayableStreamUrl(s.url) && !/\.mpd(?:$|[?#])/i.test(s.url) && !/\bdash\b|dash\+xml/i.test(s.format + " " + s.mime));

      if (!sources.length && Array.isArray(explicitList) && explicitList.length) {
        sources = explicitList
          .map(item => {
            const rawCandidate = typeof item === "string" ? item : sourceKeys.map(k => item?.[k]).find(v => typeof v === "string" && v.trim());
            const url = sanitizeMediaSourceUrl(rawCandidate);
            const isEmb = isEmbedSourceLike(url, item);
            const fallbackProvider = isEmb
              ? (/2embed/i.test(String(url || "")) ? "Cloud Server 2" : "Cloud Server 1")
              : (isWatchMlbd ? "MovieStreamBD Mirror" : "MovieBox Direct");
            return url && !/\.mpd(?:$|[?#])/i.test(url)
              ? {
                  url: url.trim(),
                  quality: String(item?.quality || item?.resolution || "Auto"),
                  provider: item?.provider || item?.source || fallbackProvider,
                  format: String(item?.format || (isEmb ? "embed" : "MP4")),
                  mime: isEmb ? "text/html" : (/\.m3u8(?:$|[?#])/i.test(url) ? "application/vnd.apple.mpegurl" : "video/mp4"),
                  audioLanguage: ""
                }
              : null;
          })
          .filter(Boolean);
      }

      const subtitles = Array.isArray(streamRoot.subtitles) ? streamRoot.subtitles
        : Array.isArray(payload.subtitles) ? payload.subtitles
        : Array.isArray(streamRoot.caption) ? streamRoot.caption : [];

      const renderStageRetry = errText => {
        if (streamMsg) streamMsg.textContent = errText;
        const altDub = currentDubs.find(d => d?.path && d.path !== path);
        const trailerId = String(streamRoot?.trailerYoutubeId || payload?.trailerYoutubeId || watchDetail?.trailerYoutubeId || "").trim();
        const safeYtId = /^[A-Za-z0-9_-]{8,20}$/.test(trailerId) ? trailerId : "";
        const upcomingTitle = isWatchUpcoming(watchDetail);
        const stage = root.querySelector(".cv-player-stage");
        if (video) {
          video.controls = false;
          video.style.opacity = "0";
          video.style.visibility = "hidden";
          if (!video.getAttribute("src") && !video.currentSrc) {
            try { video.removeAttribute("src"); } catch {}
          }
        }
        const displayMsg = safeYtId && /no direct video stream/i.test(String(errText || ""))
          ? "Direct stream isn't available on this server right now — watch the official trailer below."
          : errText;
        if (streamMsg) streamMsg.textContent = displayMsg;
        if (stage) {
          stage.querySelector(".cv-stage-loading")?.remove();
          stage.querySelector(".cv-stage-fallback")?.remove();
          const bgPoster = safeImg(posterOf(watchDetail));
          const box = document.createElement("div");
          box.className = "cv-stage-fallback";
          box.style.cssText =
            `position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:20px;text-align:center;color:#f3f4f6;border-radius:10px;${bgPoster ? `background:linear-gradient(rgba(10,12,18,.78),rgba(10,12,18,.9)),url('${bgPoster.replace(/'/g, "%27")}') center/cover no-repeat;` : "background:rgba(11,13,16,.94);"}`;
          box.innerHTML = `<div style="max-width:460px;font-size:14px;line-height:1.5">${esc(displayMsg)}</div>
            <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center">
              ${safeYtId ? `<button type="button" data-play-trailer class="cv-action-btn cv-action-btn-trailer" style="cursor:pointer">▶ Watch Official Trailer</button>` : ""}
              <button type="button" data-retry-stream class="cv-action-btn cv-action-btn-retry" style="cursor:pointer">↻ Retry Stream</button>
              ${altDub ? `<button type="button" data-switch-alt-dub class="cv-action-btn" style="cursor:pointer">Switch to ${esc(altDub.language || altDub.lanName || "Original Audio")}</button>` : ""}
            </div>`;
          box.querySelector("[data-play-trailer]")?.addEventListener("click", () => {
            if (!safeYtId) return;
            box.style.padding = "0";
            box.style.background = "#000";
            box.innerHTML = `<iframe title="Official Trailer" src="https://www.youtube.com/embed/${encodeURIComponent(safeYtId)}?autoplay=1&rel=0" style="width:100%;height:100%;border:0" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
            if (streamMsg) {
              streamMsg.textContent = upcomingTitle
                ? "Playing Official Trailer · Full stream releases soon"
                : "Playing Official Trailer";
            }
          });
          box.querySelector("[data-retry-stream]")?.addEventListener("click", () => {
            box.remove();
            playEpisode(idx, { ...opts, retryCount: 0, bypassCache: true });
          });
          box.querySelector("[data-switch-alt-dub]")?.addEventListener("click", () => {
            box.remove();
            if (altDub) switchDubInPlace(altDub.path, altDub.language || altDub.lanName || "Original Audio");
          });
          stage.appendChild(box);
        }
      };

      const retryCount = Number(opts.retryCount || 0);
      if (!sources.length) {
        const isUpcomingItem = isWatchUpcoming(watchDetail);
        if (!isUpcomingItem && retryCount < 2 && (!r.ok || payload?.retryable !== false || /busy|rate|429|timeout|unavailable/i.test(String(payload?.message || payload?.error || "")))) {
          if (streamMsg) streamMsg.textContent = retryCount === 0 ? "Connecting to backup video server…" : "Retrying fresh video link…";
          setTimeout(() => {
            if (reqId === streamReqId) {
              playEpisode(idx, { ...opts, retryCount: retryCount + 1, bypassCache: true });
            }
          }, retryCount === 0 ? 900 : 1800);
          return;
        }
        const upcomingTitle = isWatchUpcoming(watchDetail);
        const rawSrvMsg = String(payload?.message || payload?.error || "").trim();
        const errText =
          (upcomingTitle ? rawSrvMsg : rawSrvMsg.replace(/Upcoming \/ Unreleased/gi, "currently unavailable")) ||
          (upcomingTitle
            ? "This title is Upcoming / Coming Soon and does not have a playable video yet."
            : "No direct video stream is available on this server right now. Tap Watch Official Trailer or Retry Stream.");
        renderInlineWatchDownloads(idx, {
          loadingStream: false,
          extraDownloadButtons: Array.isArray(payload?.downloadButtons) ? payload.downloadButtons : []
        });
        renderStageRetry(errText);
        return;
      }

      root.querySelector(".cv-stage-loading")?.remove();
      root.querySelector(".cv-stage-fallback")?.remove();
      root.querySelector(".cv-stage-embed")?.remove();

      const isEmbedSrc = s => {
        const fmt = String(s?.format || s?.type || s?.mime || "").toLowerCase();
        const url = String(s?.url || "");
        return fmt === "embed" || fmt === "text/html" || /(?:vidsrc\.|2embed\.|\/embed(?:tv)?\/)/i.test(url);
      };
      const directSources = sources.filter(s => !isEmbedSrc(s));
      const embedSources = sources.filter(isEmbedSrc);

      currentPlayableSources = directSources;
      currentSubtitles = subtitles;
      refreshOfflineBar();
      renderInlineWatchDownloads(idx, {
        loadingStream: false,
        extraDownloadButtons: Array.isArray(payload?.downloadButtons) ? payload.downloadButtons : []
      });

      const mountEmbedFallbackStage = embedList => {
        if (!Array.isArray(embedList) || !embedList.length) return false;
        if (video) {
          try { video.pause(); } catch {}
          video.controls = false;
          video.style.opacity = "0";
          video.style.visibility = "hidden";
        }
        const stage = root.querySelector(".cv-player-stage");
        if (!stage) return false;
        stage.querySelector(".cv-stage-loading")?.remove();
        stage.querySelector(".cv-stage-fallback")?.remove();
        stage.querySelector(".cv-stage-embed")?.remove();
        const usedLabels = new Map();
        const labeledEmbeds = embedList.map((srv, si) => {
          const urlStr = String(srv?.url || "");
          let baseLabel = String(srv?.provider || "").trim();
          if (!baseLabel || /^moviebox direct$/i.test(baseLabel)) {
            baseLabel = /2embed/i.test(urlStr) ? "Cloud Server 2" : `Cloud Server ${si + 1}`;
          }
          const count = (usedLabels.get(baseLabel.toLowerCase()) || 0) + 1;
          usedLabels.set(baseLabel.toLowerCase(), count);
          const displayLabel = count > 1 ? `${baseLabel} #${count}` : baseLabel;
          return { ...srv, displayLabel };
        });
        const trailerId = String(streamRoot?.trailerYoutubeId || payload?.trailerYoutubeId || watchDetail?.trailerYoutubeId || "").trim();
        const safeYtId = /^[A-Za-z0-9_-]{8,20}$/.test(trailerId) ? trailerId : "";
        let activeSrvIdx = -1;
        const wrap = document.createElement("div");
        wrap.className = "cv-stage-embed";
        wrap.style.cssText = "position:absolute;inset:0;z-index:19;background:#000;border-radius:10px;overflow:hidden;";
        const mountFrame = idxSrv => {
          if (idxSrv === activeSrvIdx) return;
          activeSrvIdx = idxSrv;
          const chosenSrv = labeledEmbeds[idxSrv] || labeledEmbeds[0];
          const safeUrl = String(chosenSrv?.url || "").trim();
          const btnsHtml = labeledEmbeds.length > 1
            ? `<div style="position:absolute;top:10px;right:10px;z-index:5;display:flex;gap:6px;background:rgba(6,9,19,.82);padding:4px;border-radius:999px;border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(8px)">
                ${labeledEmbeds.map((srv, si) => `<button type="button" data-embed-srv="${si}" style="border:0;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer;background:${si === idxSrv ? "#ef4444" : "transparent"};color:#fff">${esc(srv.displayLabel)}</button>`).join("")}
              </div>`
            : "";
          const toolsHtml = `<div style="position:absolute;top:10px;left:10px;z-index:5;display:flex;gap:6px;background:rgba(6,9,19,.82);padding:4px;border-radius:999px;border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(8px)">
              <button type="button" data-embed-retry style="border:0;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer;background:transparent;color:#e2e8f0">↻ Retry</button>
              ${safeYtId ? `<button type="button" data-embed-trailer style="border:0;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer;background:transparent;color:#fda4af">▶ Trailer</button>` : ""}
            </div>`;
          wrap.innerHTML = `${toolsHtml}${btnsHtml}<iframe title="${esc(watchDetail?.title || "Cloud Player")}" src="${esc(safeUrl)}" style="width:100%;height:100%;border:0" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="origin"></iframe>`;
          if (streamMsg) {
            streamMsg.textContent = `${chosenSrv?.displayLabel || "Cloud Server"} · ${chosenSrv?.quality || "HD"} Backup Stream`;
          }
        };
        wrap.addEventListener("click", e => {
          const btn = e.target.closest("[data-embed-srv]");
          if (btn) {
            mountFrame(Number(btn.dataset.embedSrv) || 0);
            return;
          }
          if (e.target.closest("[data-embed-retry]")) {
            wrap.remove();
            playEpisode(idx, { ...opts, retryCount: 0, bypassCache: true });
            return;
          }
          if (e.target.closest("[data-embed-trailer]") && safeYtId) {
            wrap.innerHTML = `<iframe title="Official Trailer" src="https://www.youtube.com/embed/${encodeURIComponent(safeYtId)}?autoplay=1&rel=0" style="width:100%;height:100%;border:0" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
            if (streamMsg) streamMsg.textContent = "Playing Official Trailer";
          }
        });
        mountFrame(0);
        stage.appendChild(wrap);
        return true;
      };

      if (!directSources.length && embedSources.length) {
        mountEmbedFallbackStage(embedSources);
        return;
      }

      const handleAllDirectSourcesFailed = async failCtx => {
        if (reqId !== streamReqId) return true;
        if (!opts.freshStreamRetried && !isWatchUpcoming(watchDetail)) {
          if (streamMsg) streamMsg.textContent = "Refreshing video server link automatically…";
          const resumeSec = Math.max(0, Number(failCtx?.resumeAt || video?.currentTime || 0));
          setTimeout(() => {
            if (reqId === streamReqId) {
              playEpisode(idx, {
                ...opts,
                retryCount: 0,
                bypassCache: true,
                freshStreamRetried: true,
                seekTo: resumeSec,
                autoplay: true
              });
            }
          }, 600);
          return true;
        }
        if (embedSources.length) {
          return mountEmbedFallbackStage(embedSources);
        }
        const upcomingTitle = isWatchUpcoming(watchDetail);
        if (!upcomingTitle && watchDetail?.title) {
          try {
            if (streamMsg) streamMsg.textContent = "Direct server blocked or offline — checking cloud backup servers…";
            const fbQs = new URLSearchParams({
              title: String(watchDetail.title || ""),
              year: String(watchDetail.year || ""),
              isSeries: !watchDetail.isMovie || se > 0 ? "1" : "0",
              se: String(se || 1),
              ep: String(epNum || 1),
              language: String(watchDetail.language || "")
            });
            const { res: fbRes, data: fbData } = await safeFetchJson(`/api/movie-api/embed-fallback?${fbQs.toString()}`, { cache: "no-store" });
            if (reqId !== streamReqId) return true;
            if (fbRes?.ok && Array.isArray(fbData?.sources) && fbData.sources.length) {
              return mountEmbedFallbackStage(fbData.sources);
            }
          } catch {}
        }
        const trailerId = String(streamRoot?.trailerYoutubeId || payload?.trailerYoutubeId || watchDetail?.trailerYoutubeId || "").trim();
        if (/^[A-Za-z0-9_-]{8,20}$/.test(trailerId) || currentDubs.some(d => d?.path && d.path !== path)) {
          renderStageRetry("Direct video stream failed in your browser — tap Watch Official Trailer, Switch Audio, or Retry Stream.");
          return true;
        }
        return false;
      };

      sources = directSources;
      if (streamMsg) {
        const uniqueQ = [...new Set(sources.map(s => s.quality))];
        const upcomingTitle = isWatchUpcoming(watchDetail);
        const fastLabel = sources.some(s => s.autoFast) ? "⚡ Auto Fast Server · " : sources.length > 1 ? "Auto Server · " : "";
        streamMsg.textContent = streamRoot?.isTrailer
          ? (upcomingTitle ? "Upcoming title · Playing Official Trailer" : "Full video unavailable on server · Playing Official Trailer")
          : `${fastLabel}${uniqueQ.join(" · ")}${subtitles.length ? ` · ${subtitles.length} subtitles` : ""}`;
      }

      const historyMeta = {
        path,
        title: watchDetail?.title || "Untitled",
        poster: watchDetail?.poster || "",
        isSeries: !watchDetail?.isMovie,
        se,
        ep: epNum
      };
      const storageKey = `cv-mb-${watchDetail?.subjectId || path}-${se}-${epNum}`;

      if (video) {
        video.style.opacity = "";
        video.style.visibility = "";
      }
      if (playerApi) {
        playerApi.setSources(sources, {
          seekTo: opts.seekTo || 0,
          autoplay: opts.autoplay !== false,
          storageKey,
          title: watchDetail?.title || "Now Playing",
          historyMeta,
          onAllFailed: handleAllDirectSourcesFailed
        });
        playerApi.setSubtitles(subtitles).catch(() => {});
        syncPlayerUiState();
      } else if (video && window.CineVersePlayer) {
        video.hidden = false;
        playerApi = window.CineVersePlayer.mount({
          video,
          sources,
          subtitles,
          storageKey,
          title: watchDetail?.title || "Now Playing",
          backUrl: "./",
          historyMeta,
          onOpenSettings: openSettingsModal,
          onStateChange: syncPlayerUiState,
          onRetryStream: () => playEpisode(selectedEpIdx, { seekTo: video.currentTime || 0, autoplay: true, retryCount: 0, bypassCache: true }),
          onAllFailed: handleAllDirectSourcesFailed
        });
        syncPlayerUiState();
      } else if (video) {
        video.controls = true;
      }

      try {
        if (episodes[idx + 1] && getPlaybackMode() !== "data-saver") {
          const nextKey = buildStreamQs(idx + 1, opts).toString();
          if (!streamCache.has(nextKey)) {
            setTimeout(() => {
              try {
                if (reqId !== streamReqId || streamCache.has(nextKey) || getPlaybackMode() === "data-saver") return;
                safeFetchJson(`/api/movie-api/stream?${nextKey}`, { cache: "no-store", priority: "low" })
                  .then(({ res: nr, data: np }) => {
                    if (nr?.ok && Array.isArray(np?.sources) && np.sources.length) {
                      streamCache.set(nextKey, { payload: np, at: Date.now() });
                    }
                  })
                  .catch(() => {});
              } catch {}
            }, 3500);
          }
        }
      } catch {}
    } catch (err) {
      if (reqId === streamReqId) {
        const retryCount = Number(opts.retryCount || 0);
        if (retryCount < 2) {
          if (streamMsg) streamMsg.textContent = retryCount === 0 ? "Reconnecting to video stream…" : "Fetching fresh stream link…";
          setTimeout(() => {
            if (reqId === streamReqId) playEpisode(idx, { ...opts, retryCount: retryCount + 1, bypassCache: true });
          }, retryCount === 0 ? 1000 : 1800);
          return;
        }
        const msg = `Stream connection failed (${err?.message || "Network error"}). Tap Retry or try another audio dub.`;
        if (streamMsg) streamMsg.textContent = msg;
        renderInlineWatchDownloads(idx, { loadingStream: false });
        const stage = root.querySelector(".cv-player-stage");
        if (stage) {
          stage.querySelector(".cv-stage-loading")?.remove();
          stage.querySelector(".cv-stage-fallback")?.remove();
          const box = document.createElement("div");
          box.className = "cv-stage-fallback";
          box.style.cssText =
            "position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:20px;text-align:center;background:rgba(11,13,16,.88);color:#f3f4f6;border-radius:10px;";
          box.innerHTML = `<div style="max-width:460px;font-size:14px;line-height:1.5">${esc(msg)}</div>
            <button type="button" data-retry-stream class="cv-action-btn" style="background:var(--cv-red,#f87171);border-color:var(--cv-red,#f87171);color:#fff;cursor:pointer">↻ Retry Stream</button>`;
          box.querySelector("[data-retry-stream]")?.addEventListener("click", () => {
            box.remove();
            playEpisode(idx, { ...opts, retryCount: 0, bypassCache: true });
          });
          stage.appendChild(box);
        }
      }
    }
  }

  async function switchDubInPlace(targetPath, selectedLabel) {
    if (!targetPath || targetPath === path) return;
    manualDubSelected = true;
    const video = $("#movieWatchVideo");
    if (video) {
      video.muted = false;
      video.defaultMuted = false;
    }
    const currentEp = episodes[selectedEpIdx];
    const targetSe = Number(currentEp?.seasonNumber ?? currentEp?.se ?? 0) || 0;
    const targetEpNum = Number(currentEp?.episodeNumber ?? currentEp?.number ?? 1) || 1;
    const resumeTime = video && Number.isFinite(video.currentTime) ? video.currentTime : 0;

    // Trigger immediate play unlock inside user change gesture when supported
    if (video && video.paused && video.src) {
      video.play().catch(() => {});
    }

    const streamMsg = $("#cvStreamStatusText");
    if (streamMsg) streamMsg.textContent = `Switching audio to ${selectedLabel || "selected dub"}…`;

    try {
      const { res: r, data } = await safeFetchJson(
        `/api/movie-api/details?path=${encodeURIComponent(targetPath)}&title=${encodeURIComponent(watchDetail?.title || requestedTitle)}&dubLock=1`,
        { cache: "no-store" }
      );
      if (!r.ok || !data?.detail) throw new Error(data?.error || "Dub version unavailable");

      path = targetPath;
      const d = data.detail;
      // Normalize common image fields returned by different source adapters.
      d.poster = posterOf(d);
      if (video && safeImg(d.poster)) video.poster = safeImg(d.poster);
      root.querySelector(".cv-stage-fallback")?.remove();
      watchDetail = d;
      requestedTitle = d.title || requestedTitle;
      episodes =
        Array.isArray(d.episodes) && d.episodes.length
          ? d.episodes
          : [{ label: d.title || "Play", number: 1, seasonNumber: 0, episodeNumber: 1, se: 0, ep: 0 }];
      currentDubs = Array.isArray(d.dubs) ? d.dubs : currentDubs;

      try {
        history.replaceState(
          null,
          "",
          `watch.html?path=${encodeURIComponent(path)}&title=${encodeURIComponent(d.title || "")}`
        );
      } catch {}
      document.title = `${d.title || "Watch"} — MovieStream BD`;

      const titleHeading = root.querySelector(".cv-watch-title");
      if (titleHeading) titleHeading.textContent = d.title || "Untitled";

      seasonGroups = new Map();
      episodes.forEach((ep, idx) => {
        const sNum = Number(ep.seasonNumber ?? ep.se ?? 0) || 0;
        if (!seasonGroups.has(sNum)) seasonGroups.set(sNum, []);
        seasonGroups.get(sNum).push({ ep, idx });
      });

      const matchIdx = Math.max(
        0,
        episodes.findIndex(
          ep =>
            (Number(ep.seasonNumber ?? ep.se ?? 0) || 0) === targetSe &&
            (Number(ep.episodeNumber ?? ep.number ?? 1) || 1) === targetEpNum
        )
      );
      selectedSeasonNum = Number(episodes[matchIdx]?.seasonNumber ?? episodes[matchIdx]?.se ?? 0) || 0;
      const seasonSel = $("#cvSeasonSelect");
      if (seasonSel) seasonSel.value = String(selectedSeasonNum);

      renderEpisodeButtons(seasonGroups);
      syncWatchlistButtons();
      await playEpisode(matchIdx, { seekTo: resumeTime, autoplay: true, dubLock: true });
      showToast(`Audio switched: ${selectedLabel || d.language || "Updated"}`);
    } catch (err) {
      showToast(err?.message || "Could not switch dub version");
    }
  }

  function extractHomePool(hd) {
    if (!hd || typeof hd !== "object") return [];
    const curated = hd.curated && typeof hd.curated === "object" ? hd.curated : {};
    const mb = hd.moviebox && typeof hd.moviebox === "object" ? hd.moviebox : {};
    const ml = hd.movielinkbd && typeof hd.movielinkbd === "object" ? hd.movielinkbd : {};
    const fromSections = list => (Array.isArray(list) ? list : []).flatMap(s => (Array.isArray(s?.items) ? s.items : []));
    return [
      ...(Array.isArray(hd.recentlyUploaded) ? hd.recentlyUploaded : []),
      ...(Array.isArray(hd.mlbdTrending) ? hd.mlbdTrending : []),
      ...(Array.isArray(hd.mlbdLatest) ? hd.mlbdLatest : []),
      ...(Array.isArray(hd.mlbdBangla) ? hd.mlbdBangla : []),
      ...(Array.isArray(curated.hindiMovies) ? curated.hindiMovies : []),
      ...(Array.isArray(curated.hindiSeries) ? curated.hindiSeries : []),
      ...(Array.isArray(curated.indiaBangladeshTrending) ? curated.indiaBangladeshTrending : []),
      ...(Array.isArray(curated.bengali) ? curated.bengali : []),
      ...(Array.isArray(curated.top10) ? curated.top10 : []),
      ...(Array.isArray(curated.latestMovies) ? curated.latestMovies : []),
      ...(Array.isArray(curated.southIndian) ? curated.southIndian : []),
      ...(Array.isArray(curated.kDramas) ? curated.kDramas : []),
      ...(Array.isArray(curated.anime) ? curated.anime : []),
      ...(Array.isArray(curated.hollywood) ? curated.hollywood : []),
      ...(Array.isArray(hd.trending) ? hd.trending : []),
      ...(Array.isArray(hd.banners) ? hd.banners : []),
      ...fromSections(hd.sections),
      ...fromSections(hd.mlbdSections),
      ...(Array.isArray(mb.items) ? mb.items : []),
      ...(Array.isArray(mb.trending) ? mb.trending : []),
      ...fromSections(mb.sections),
      ...fromSections(mb.shelves),
      ...(Array.isArray(ml.items) ? ml.items : []),
      ...(Array.isArray(ml.latestUploads) ? ml.latestUploads : []),
      ...(Array.isArray(ml.bangla) ? ml.bangla : []),
      ...(Array.isArray(ml.bollywood) ? ml.bollywood : []),
      ...(Array.isArray(ml.south) ? ml.south : []),
      ...fromSections(ml.sections)
    ];
  }

  async function loadRelated(detail) {
    const grid = $("#cvForYouGrid");
    if (!grid) return;
    const currentSubj = String(detail?.subjectId || "").trim();
    const collected = [];
    const seenKeys = new Set();
    const pushCandidates = list => {
      for (const x of Array.isArray(list) ? list : []) {
        if (!x || typeof x !== "object" || !x.path) continue;
        if (x.path === path) continue;
        if (currentSubj && String(x.subjectId || "") === currentSubj) continue;
        const key = String(x.path || x.subjectId || x.title || "").trim().toLowerCase();
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        collected.push(x);
      }
    };

    try {
      const relQs = new URLSearchParams({
        subjectId: currentSubj,
        title: detail?.title || "",
        path: path || detail?.path || ""
      });
      const { data: d } = await safeFetchJson(`/api/movie-api/related?${relQs.toString()}`);
      pushCandidates(d?.items);
    } catch {}

    const countPostered = () => collected.filter(x => safeImg(posterOf(x))).length;

    if (countPostered() < 12) {
      for (const cacheKey of ["cv_home_cache_v5", "cv_home_cache_v4", "cv_home_cache_v2"]) {
        try {
          const cachedHome = JSON.parse(localStorage.getItem(cacheKey) || "null")?.data;
          if (cachedHome) {
            pushCandidates(extractHomePool(cachedHome));
          }
        } catch {}
        if (countPostered() >= 12) break;
      }
    }

    if (countPostered() < 12) {
      try {
        const { data: hd } = await safeFetchJson("/api/movie-api/home");
        pushCandidates(extractHomePool(hd));
      } catch {}
    }

    const parseTs = x => {
      const raw = x?.releaseDate || (x?.year && /^\d{4}$/.test(String(x.year)) ? `${x.year}-01-01` : "");
      const t = Date.parse(String(raw || ""));
      return Number.isFinite(t) && t > 0 ? t : 0;
    };
    const posteredPool = collected.filter(x => safeImg(posterOf(x)));
    const sourcePool = posteredPool.length ? posteredPool : collected;
    const usable = sourcePool
      .sort((a, b) => parseTs(b) - parseTs(a) || (Number(b.views) || 0) - (Number(a.views) || 0))
      .slice(0, 12);
    if (!usable.length) {
      grid.innerHTML = `<div class="cv-status-banner">No recommendations available.</div>`;
      return;
    }

    grid.innerHTML = usable
      .map((x, idx) => {
        const poster = safeImg(posterOf(x));
        const fbCandidates = [
          rawPosterOf(x),
          safeImg(imageValue(x?.previewImage || x?.bannerImage || x?.cover || x?.coverUrl || x?.poster))
        ];
        const rawFb = fbCandidates.find(u => u && u !== poster) || "";
        const fbAttr = rawFb ? ` data-fallback-src="${esc(rawFb)}"` : "";
        const loadAttr = idx < 6 ? `loading="eager"` : `loading="lazy"`;
        const prioAttr = idx < 4 ? ` fetchpriority="high"` : "";
        const lang = x._hindiCatalog || x.isHindiDubbed ? "Hindi Dubbed" : String(x.language || x.typeBadge || "").split("·")[0].trim();
        const rate = x.rating && Number(x.rating) > 0 ? `★ ${esc(x.rating)}` : "";
        return `
          <a class="cv-card" href="watch.html?path=${encodeURIComponent(x.path)}&title=${encodeURIComponent(x.title || "")}">
            <div class="cv-card-thumb">
              ${poster
                ? `<img ${loadAttr}${prioAttr} decoding="async" referrerpolicy="no-referrer" src="${esc(poster)}"${fbAttr} data-poster-img="1" alt="${esc(x.title || "")}"><div class="cv-card-fallback" hidden>${esc(x.title || "")}</div>`
                : `<div class="cv-card-fallback">${esc(x.title || "")}</div>`}
              <div class="cv-card-top">
                ${lang ? `<span class="cv-card-lang">${esc(lang)}</span>` : ""}
                ${rate ? `<span class="cv-card-rate">${rate}</span>` : ""}
              </div>
            </div>
            <h3 class="cv-card-title">${esc(x.title || "Untitled")}</h3>
          </a>
        `;
      })
      .join("");
  }

  async function loadComments(detail) {
    const box = $("#cvReviewsPanel");
    if (!box || !detail?.subjectId) return;
    try {
      const { data: d } = await safeFetchJson(`/api/movie-api/comments?subjectId=${encodeURIComponent(detail.subjectId)}&page=1`);
      const rows = Array.isArray(d?.comments) ? d.comments : [];
      box.innerHTML = rows.length
        ? rows
            .slice(0, 20)
            .map(
              c => `<article class="cv-comment-item">
                <b>${esc(c.userName || "Viewer")}</b>
                <p>${esc(c.content || "")}</p>
                ${c.createdAt ? `<small>${esc(c.createdAt)}</small>` : ""}
              </article>`
            )
            .join("")
        : `<div class="cv-status-banner">No viewer reviews posted yet for this title.</div>`;
    } catch {
      box.innerHTML = `<div class="cv-status-banner">Reviews are currently unavailable.</div>`;
    }
  }

  async function loadOfflinePlayback() {
    if (!window.CineVerseOffline) {
      statusEl.textContent = "Offline storage is unavailable in this browser.";
      return;
    }
    try {
      const media = await window.CineVerseOffline.getPlayableMedia(offlineId);
      const meta = media.meta || {};
      path = meta.path || path;
      watchDetail = {
        title: meta.title || "Offline Video",
        poster: media.posterUrl || "",
        isMovie: !meta.episodeLabel,
        path: meta.path || "",
        language: "Offline"
      };
      document.title = `${watchDetail.title} (Offline) — MovieStream BD`;
      const sizeText = window.CineVerseOffline.formatBytes(meta.downloadedBytes || meta.totalBytes || 0);
      const onlineHref = meta.path
        ? `watch.html?path=${encodeURIComponent(meta.path)}&title=${encodeURIComponent(meta.title || "")}`
        : "";

      statusEl.hidden = true;
      root.innerHTML = `
        <div class="cv-watch-grid">
          <div class="cv-watch-primary-col">
            <div class="cv-player-stage ms-watch-player">
              <video id="movieWatchVideo" class="movie-player" playsinline webkit-playsinline="true" x5-playsinline="true" x5-video-player-type="h5" preload="auto" ${media.posterUrl ? `poster="${esc(media.posterUrl)}"` : ""}></video>
            </div>
            <div class="cv-watch-info-pad">
              <div class="cv-watch-title-row">
                <h1 class="cv-watch-title">${esc(meta.title || "Offline Video")}</h1>
                <span class="cv-util-pill active" style="border-color:rgba(74,222,128,.45);color:#86efac">📥 Offline Mode</span>
              </div>
              <div class="cv-watch-meta-line">
                <span>${esc(meta.episodeLabel || "Feature Film")}</span>
                <span aria-hidden="true">|</span>
                <span>${esc(meta.quality || "HD")}</span>
                <span aria-hidden="true">|</span>
                <span>${esc(sizeText)}</span>
              </div>
              <div class="cv-utility-strip" aria-label="Offline player controls">
                <button type="button" id="cvUtilBoost" class="cv-util-pill"><span aria-hidden="true">🔊</span> Sound Boost: 100%</button>
                <button type="button" id="cvUtilAmbient" class="cv-util-pill active" aria-pressed="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="6" width="16" height="12" rx="2.5"/><path d="M8 2v2M16 2v2M8 20v2M16 20v2M1 12h1.5M21.5 12H23"/></svg><span>Ambient: ON</span></button>
                <button type="button" id="cvUtilSub" class="cv-util-pill">Subtitles (CC)</button>
                <button type="button" id="cvUtilQual" class="cv-util-pill">${esc(meta.quality || "Offline")}</button>
                <button type="button" id="cvOfflineExportBtn" class="cv-util-pill">⬇ Save MP4 to Device</button>
                <button type="button" id="cvOfflineDeleteBtn" class="cv-util-pill" style="border-color:rgba(248,113,113,.45);color:#fca5a5">🗑 Delete Offline</button>
                <a class="cv-util-pill" href="saved.html?tab=offline">← Offline Library</a>
                ${onlineHref ? `<a class="cv-util-pill" href="${esc(onlineHref)}">Online Page</a>` : ""}
              </div>
              <div id="cvStreamStatusText" style="margin-top:8px;font-size:12px;color:#86efac" aria-live="polite">Playing from in-app offline storage · Works without internet</div>
            </div>
          </div>
          <aside class="cv-resources-panel">
            <div class="cv-resources-head">
              <h2>Offline Playback</h2>
              <span>Saved on this device</span>
            </div>
            <p style="margin:8px 0 14px;font-size:13px;color:#cbd5e1;line-height:1.55">এই ভিডিওটি অ্যাপের নিজস্ব অফলাইন স্টোরেজে সংরক্ষিত আছে। ইন্টারনেট না থাকলেও স্বাচ্ছন্দ্যে দেখতে পারবেন।</p>
            <a class="cv-util-pill" href="saved.html?tab=offline" style="display:inline-flex">Manage Offline Downloads →</a>
          </aside>
        </div>
      `;

      const video = $("#movieWatchVideo");
      const statusLine = $("#cvStreamStatusText");
      const mountOfflineSource = sourceUrl => {
        if (!video) return;
        video.hidden = false;
        video.muted = false;
        video.defaultMuted = false;
        if (window.CineVersePlayer) {
          if (playerApi?.destroy) {
            try { playerApi.destroy(); } catch {}
          }
          playerApi = window.CineVersePlayer.mount({
            video,
            sources: [{ url: sourceUrl, quality: meta.quality || "HD", mime: meta.mimeType || "video/mp4" }],
            subtitles: media.subtitles || [],
            storageKey: `cv-off-${meta.id || offlineId}`,
            title: meta.title || "Offline Video",
            backUrl: "saved.html?tab=offline",
            onOpenSettings: openSettingsModal,
            onStateChange: syncPlayerUiState
          });
          syncPlayerUiState();
        } else {
          video.controls = true;
          video.src = sourceUrl;
          for (const sub of media.subtitles || []) {
            const tr = document.createElement("track");
            tr.kind = "subtitles";
            tr.label = sub.label || "Subtitle";
            tr.srclang = sub.language || "und";
            tr.src = sub.url;
            video.appendChild(tr);
          }
          video.load();
        }
      };

      if (video) {
        let switchedToBlobFallback = false;
        video.addEventListener("error", async () => {
          if (switchedToBlobFallback || media.mode !== "sw-stream" || typeof media.createBlobFallback !== "function") {
            return;
          }
          switchedToBlobFallback = true;
          if (statusLine) statusLine.textContent = "Switching offline playback engine…";
          try {
            const fallbackUrl = await media.createBlobFallback();
            if (!fallbackUrl) return;
            const resumeTime = Number(video.currentTime || 0);
            mountOfflineSource(fallbackUrl);
            if (resumeTime > 1) {
              video.addEventListener("loadedmetadata", () => {
                try { video.currentTime = resumeTime; } catch {}
              }, { once: true });
            }
            if (statusLine) statusLine.textContent = "Playing from in-app offline storage · Works without internet";
          } catch (fbErr) {
            if (statusLine) {
              statusLine.style.color = "#fca5a5";
              statusLine.textContent = fbErr?.message || "Offline playback failed — try Save MP4 to Device.";
            }
          }
        });
        mountOfflineSource(media.videoUrl);
      }

      $("#cvWatchTopSettings")?.addEventListener("click", openSettingsModal);
      $("#cvUtilBoost")?.addEventListener("click", openSettingsModal);
      $("#cvUtilSub")?.addEventListener("click", openSettingsModal);
      $("#cvUtilQual")?.addEventListener("click", openSettingsModal);
      $("#cvUtilAmbient")?.addEventListener("click", () => {
        if (!playerApi?.toggleAmbientMode) return;
        const next = playerApi.toggleAmbientMode();
        syncPlayerUiState();
        showToast(next ? "Ambient Mode ON" : "Ambient Mode OFF");
      });
      $("#cvWatchTopPip")?.addEventListener("click", async () => {
        const v = $("#movieWatchVideo");
        if (!v) return;
        try {
          if (document.pictureInPictureElement) await document.exitPictureInPicture();
          else await v.requestPictureInPicture();
        } catch {
          showToast("Picture-in-Picture is unavailable until video starts");
        }
      });
      $("#cvOfflineExportBtn")?.addEventListener("click", async () => {
        try {
          showToast("Preparing MP4 file…");
          const fname = await window.CineVerseOffline.exportToDevice(offlineId);
          showToast(`Saved: ${fname}`);
        } catch (e) {
          showToast(e?.message || "Export failed");
        }
      });
      $("#cvOfflineDeleteBtn")?.addEventListener("click", async () => {
        await window.CineVerseOffline.deleteDownload(offlineId);
        media.revoke();
        location.href = "saved.html?tab=offline";
      });

      window.addEventListener("pagehide", () => media.revoke(), { once: true });
    } catch (err) {
      statusEl.hidden = false;
      statusEl.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center;padding:8px 0">
        <span>${esc(err?.message || "Could not load offline video.")}</span>
        <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center">
          <a class="cv-util-pill" href="saved.html?tab=offline">← Back to Offline Downloads</a>
          <a class="cv-util-pill" href="./">Home</a>
        </div>
      </div>`;
    }
  }

  const WATCH_DETAIL_CACHE_KEY = "cv_watch_detail_v1";
  const WATCH_DETAIL_TTL_MS = 3 * 60 * 1000;
  function readCachedWatchDetail(targetPath) {
    try {
      const m = JSON.parse(sessionStorage.getItem(WATCH_DETAIL_CACHE_KEY) || "{}");
      const hit = m[targetPath];
      if (hit && hit.ts && Date.now() - hit.ts < WATCH_DETAIL_TTL_MS && hit.detail && hit.detail.hasResource !== false && Array.isArray(hit.detail.episodes) && hit.detail.episodes.length > 0) {
        return hit.detail;
      }
    } catch {}
    return null;
  }
  function writeCachedWatchDetail(targetPath, d) {
    if (!targetPath || !d || d.hasResource === false || !Array.isArray(d.episodes) || !d.episodes.length) return;
    try {
      const m = JSON.parse(sessionStorage.getItem(WATCH_DETAIL_CACHE_KEY) || "{}");
      delete m[targetPath];
      m[targetPath] = { ts: Date.now(), detail: d };
      const ks = Object.keys(m);
      while (ks.length > 8) delete m[ks.shift()];
      sessionStorage.setItem(WATCH_DETAIL_CACHE_KEY, JSON.stringify(m));
    } catch {}
  }

  let commentsLoaded = false;

  function isValidWatchPath(p) {
    return /^\/(?:mb|mlbd|movie|series|drama|anime|download18plus)\/[^\s?#]{1,500}$/i.test(String(p || ""));
  }

  const WATCH_STOP_WORDS = new Set(["the", "a", "an", "and", "or", "of", "in", "on", "at", "to", "for", "with", "by", "from", "movie", "film", "series", "drama", "full", "hd", "hindi", "dubbed", "bangla", "bengali", "sub", "subtitle", "dual", "audio", "season", "episode"]);
  function normWatchTitleTokens(raw) {
    return String(raw || "")
      .toLowerCase()
      .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
      .replace(/\b(?:19|20)\d{2}\b|\b(?:480|720|1080|2160)p\b/g, " ")
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter(t => t && !WATCH_STOP_WORDS.has(t));
  }
  function extractWatchInstallments(raw) {
    const out = new Set();
    const roman = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };
    const words = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" };
    const lower = String(raw || "").toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\b(?:19|20)\d{2}\b/g, " ");
    for (const m of lower.matchAll(/\b(?:part|pt|season|se|chapter|vol|volume)\s*[:.-]?\s*(\d+|ii|iii|iv|v|vi|one|two|three|four|five|six)\b/gi)) {
      out.add(roman[m[1]] || words[m[1]] || String(Number(m[1]) || m[1]));
    }
    for (const m of lower.matchAll(/(?:^|\s)(\d+|ii|iii|iv|v)(?=$|\s|:|-)/gi)) {
      const k = roman[m[1]] || String(Number(m[1]) || m[1]);
      if (Number(k) >= 2 && Number(k) <= 15) out.add(k);
    }
    return [...out].sort().join(",");
  }
  function watchTitleScore(a, b) {
    if (extractWatchInstallments(a) !== extractWatchInstallments(b)) return 0;
    const ta = normWatchTitleTokens(a);
    const tb = normWatchTitleTokens(b);
    if (!ta.length || !tb.length) return 0;
    const sa = new Set(ta);
    const sb = new Set(tb);
    let hit = 0;
    for (const t of sa) if (sb.has(t)) hit++;
    return hit / Math.max(sa.size, sb.size);
  }
  async function resolveWatchPathBySearch(queryTitle) {
    const clean = String(queryTitle || "").trim();
    if (!clean) return "";
    try {
      const { res, data } = await safeFetchJson(`/api/movie-api/search?q=${encodeURIComponent(clean)}`, { cache: "no-store" });
      if (!res?.ok) return "";
      const list = (Array.isArray(data?.items) ? data.items : [])
        .filter(x => x?.path && isValidWatchPath(x.path))
        .map(x => ({ x, score: watchTitleScore(clean, x.title || "") }))
        .filter(e => e.score >= 0.78)
        .sort((a, b) => b.score - a.score);
      return list[0]?.x?.path || "";
    } catch {
      return "";
    }
  }

  async function load() {
    if (offlineId) {
      await loadOfflinePlayback();
      return;
    }

    if (!isValidWatchPath(path) && requestedTitle) {
      const recovered = await resolveWatchPathBySearch(requestedTitle);
      if (recovered) path = recovered;
    }

    if (!isValidWatchPath(path)) {
      statusEl.innerHTML = 'Invalid title URL. <a href="catalog.html" style="color:#fda4af;text-decoration:underline;font-weight:700">Browse Movies &amp; Series →</a>';
      return;
    }

    try {
      let d = readCachedWatchDetail(path);
      const fetchDetailsFresh = async targetPath => {
        const reqUrl = `/api/movie-api/details?path=${encodeURIComponent(targetPath)}&title=${encodeURIComponent(requestedTitle)}`;
        const pre = window.__cvWatchDetailPreload;
        if (pre && pre.url === reqUrl && pre.promise) {
          window.__cvWatchDetailPreload = null;
          const payload = await pre.promise;
          return { res: { ok: Boolean(payload?.detail) }, data: payload };
        }
        return await safeFetchJson(reqUrl, { cache: "default" });
      };

      if (!d) {
        let { res: r, data } = await fetchDetailsFresh(path);
        if ((!r.ok || !data?.detail) && requestedTitle) {
          const recovered = await resolveWatchPathBySearch(requestedTitle);
          if (recovered && recovered !== path) {
            path = recovered;
            ({ res: r, data } = await fetchDetailsFresh(path));
          }
        }
        if (!r.ok || !data?.detail) throw new Error(data?.error || "Title details unavailable.");
        d = data.detail;
        writeCachedWatchDetail(path, d);
        if (d.path && d.path !== path) writeCachedWatchDetail(d.path, d);
      } else {
        // Revalidate in background in case new episodes were added; do not block playback start
        fetchDetailsFresh(path).then(({ res: rr, data: fresh }) => {
          if (rr?.ok && fresh?.detail) {
            writeCachedWatchDetail(path, fresh.detail);
            if (fresh.detail.path && fresh.detail.path !== path) writeCachedWatchDetail(fresh.detail.path, fresh.detail);
          }
        }).catch(() => {});
      }

      if (d.path && d.path !== path) {
        path = d.path;
        const nextUrl = `watch.html?path=${encodeURIComponent(path)}&title=${encodeURIComponent(d.title || requestedTitle || "")}${params.get("episode") ? `&episode=${encodeURIComponent(params.get("episode"))}` : ""}`;
        try { history.replaceState(null, "", nextUrl); } catch {}
      }
      d.poster = posterOf(d);
      watchDetail = d;
      episodes = Array.isArray(d.episodes) && d.episodes.length ? d.episodes : [{ label: d.title || "Play", number: 1, seasonNumber: 0, episodeNumber: 1, se: 0, ep: 0 }];
      currentDubs = Array.isArray(d.dubs) ? d.dubs : [];
      document.title = `${d.title || "Watch"} — MovieStream BD`;

      seasonGroups = new Map();
      episodes.forEach((ep, idx) => {
        const sNum = Number(ep.seasonNumber ?? ep.se ?? 0) || 0;
        if (!seasonGroups.has(sNum)) seasonGroups.set(sNum, []);
        seasonGroups.get(sNum).push({ ep, idx });
      });
      const seasonKeys = [...seasonGroups.keys()].sort((a, b) => a - b);
      const hasExplicitEpisodeParam = params.has("episode") && params.get("episode") !== "";
      const initialEpIdx = hasExplicitEpisodeParam
        ? (Number.isInteger(Number(params.get("episode"))) && Number(params.get("episode")) >= 0 && Number(params.get("episode")) < episodes.length
          ? Number(params.get("episode"))
          : 0)
        : (Number.isInteger(Number(d.startEpisodeIndex)) && Number(d.startEpisodeIndex) >= 0 && Number(d.startEpisodeIndex) < episodes.length
          ? Number(d.startEpisodeIndex)
          : 0);
      selectedSeasonNum = Number(episodes[initialEpIdx]?.seasonNumber ?? episodes[initialEpIdx]?.se ?? seasonKeys[0] ?? 0) || 0;

      const isSeries = Boolean(d.isSeries && !d.isMovie) || seasonKeys.some(k => k > 0) || episodes.length > 1;
      const seasonsLabel = isSeries ? `${seasonKeys.filter(k => k > 0).length || 1} season${seasonKeys.length > 1 ? "s" : ""}` : "Feature Film";
      const metaItems = [
        isWatchUpcoming(d) ? `<span style="color:#00c882;font-weight:700">Upcoming</span>` : "",
        d.rating ? `<span class="cv-star">★ ${esc(d.rating)}</span>` : "",
        d.year ? `<span>${esc(d.year)}</span>` : "",
        d.language ? `<span>${esc(String(d.language).split("·")[0].trim())}</span>` : "",
        d.genre ? `<span>${esc(String(d.genre).split(",")[0].trim())}</span>` : "",
        `<span>${esc(seasonsLabel)}</span>`
      ].filter(Boolean);

      const dubChoices = currentDubs.filter(x => x?.path);
      const dubSelectHtml =
        dubChoices.length > 1
          ? `<select id="cvDubSelect" class="cv-select" aria-label="Select audio language">
              ${dubChoices.map(x => `<option value="${esc(x.path)}" ${x.path === path ? "selected" : ""}>${esc(x.language || x.lanName || x.label || "Audio")}</option>`).join("")}
            </select>`
          : `<select id="cvDubSelect" class="cv-select" aria-label="Audio language">
              <option value="${esc(path)}">${esc(d.language || "Original Audio")}</option>
            </select>`;

      const seenSeasonLabels = new Set();
      const dedupedSeasons = (Array.isArray(d.relatedSeasons) ? d.relatedSeasons : []).filter(rs => {
        if (!rs?.path || rs.path === path) return false;
        const lblKey = String(rs.title || rs.language || "Edition").trim().toLowerCase().replace(/\s+/g, " ");
        if (!lblKey || seenSeasonLabels.has(lblKey)) return false;
        seenSeasonLabels.add(lblKey);
        return true;
      });
      const relatedSeasonsHtml =
        dedupedSeasons.length > 0
          ? `<div class="cv-related-seasons" style="margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.08)">
              <div style="font-size:12px;font-weight:700;color:#cbd5e1;margin-bottom:8px">Seasons &amp; Editions</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                ${dedupedSeasons
                  .slice(0, 10)
                  .map(rs => `<a class="cv-util-pill" style="padding:5px 10px;font-size:12px" href="watch.html?path=${encodeURIComponent(rs.path)}&title=${encodeURIComponent(rs.title || "")}">${esc(rs.title || rs.language || "Edition")}</a>`)
                  .join("")}
              </div>
            </div>`
          : "";

      const seasonSelectHtml =
        seasonKeys.length > 1 || (seasonKeys.length === 1 && seasonKeys[0] > 0)
          ? `<select id="cvSeasonSelect" class="cv-select" aria-label="Select season">
              ${seasonKeys.map(s => `<option value="${s}" ${s === selectedSeasonNum ? "selected" : ""}>Season ${String(s || 1).padStart(2, "0")}</option>`).join("")}
            </select>`
          : "";

      const staffList = Array.isArray(d.staff) ? d.staff.slice(0, 12) : [];
      const poster = safeImg(
        d.poster || d.previewImage || d.bannerImage || d.cover || d.coverImage ||
        d.image || d.thumbnail || d.thumbnailUrl || d.pic
      );

      statusEl.hidden = true;
      root.innerHTML = `
        <div class="cv-watch-grid">
          <div class="cv-watch-primary-col">
            <div class="cv-player-stage ms-watch-player">
              <video id="movieWatchVideo" class="movie-player" playsinline webkit-playsinline="true" x5-playsinline="true" x5-video-player-type="h5" preload="auto" ${poster ? `poster="${esc(poster)}"` : ""}></video>
            </div>

            <div class="cv-watch-info-pad">
              <div class="cv-watch-title-row">
                <h1 class="cv-watch-title">${esc(d.title || "Untitled")}</h1>
                <button type="button" id="cvToggleInfoBtn" class="cv-info-toggle" aria-expanded="false">Info ›</button>
              </div>

              <div class="cv-watch-meta-line">
                <span aria-hidden="true">📺</span>
                ${metaItems.map(m => `<span aria-hidden="true">|</span>${m}`).join("")}
              </div>

              <div id="cvSynopsisBox" class="cv-watch-synopsis" hidden>
                <p style="margin:0 0 8px">${esc(d.storyline || d.description || "No synopsis available for this title.")}</p>
                <div style="font-size:12px;color:#98a2b3">
                  ${[
                    d.country ? `Country: ${d.country}` : "",
                    d.genre ? `Genre: ${d.genre}` : "",
                    d.releaseDate ? `Released: ${d.releaseDate}` : "",
                    d.qualityNote ? `Quality: ${d.qualityNote}` : "",
                    d.communityScore ? `Score: ${d.communityScore}` : ""
                  ].filter(Boolean).map(esc).join(" · ")}
                </div>
              </div>

              <div class="cv-utility-strip" aria-label="Player sound boost, subtitles, ambient mode, quality and actions">
                <button type="button" id="cvUtilBoost" class="cv-util-pill"><span aria-hidden="true">🔊</span> Sound Boost: 100%</button>
                <button type="button" id="cvUtilAmbient" class="cv-util-pill active" aria-pressed="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="6" width="16" height="12" rx="2.5"/><path d="M8 2v2M16 2v2M8 20v2M16 20v2M1 12h1.5M21.5 12H23"/></svg><span>Ambient: ON</span></button>
                <button type="button" id="cvUtilSub" class="cv-util-pill">Subtitles (CC)</button>
                <button type="button" id="cvUtilQual" class="cv-util-pill">Auto</button>
                <button type="button" id="cvWatchActionList" class="cv-util-pill"></button>
                <button type="button" id="cvWatchActionShare" class="cv-util-pill">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
                  <span>Share</span>
                </button>
                <button type="button" id="cvUtilOfflineSave" class="cv-util-pill">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><rect x="4" y="18" width="16" height="3" rx="1"/></svg>
                  <span>Save Offline</span>
                </button>
                <a id="movieWatchDownload" class="cv-util-pill" href="download.html?path=${encodeURIComponent(path)}&title=${encodeURIComponent(d.title || "")}&episode=0">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                  <span>Download</span>
                </a>
                <button type="button" id="cvWatchReportBtn" class="cv-util-pill" style="border-color:rgba(251,146,60,.4);color:#fdba74">
                  <span aria-hidden="true">⚠️</span>
                  <span>Report Link</span>
                </button>
              </div>
              <div id="cvStreamStatusText" style="margin-top:8px;font-size:12px;color:#98a2b3" aria-live="polite">Preparing stream…</div>
              <div id="cvOfflineBar" hidden style="margin-top:8px;padding:10px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);display:none;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px">
                <div style="flex:1;min-width:160px">
                  <div id="cvOfflineBarText" style="color:#e2e8f0;margin-bottom:5px">Preparing offline download…</div>
                  <div style="height:6px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden"><i id="cvOfflineBarFill" style="display:block;width:0%;height:100%;background:linear-gradient(90deg,#fb7185,#ef4444);transition:width .2s"></i></div>
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                  <button type="button" id="cvOfflinePauseBtn" class="cv-util-pill" style="padding:6px 12px">Pause</button>
                  <a id="cvOfflinePlayLink" class="cv-util-pill" href="saved.html?tab=offline" hidden style="padding:6px 12px;border-color:rgba(74,222,128,.45);color:#86efac">▶ Play Offline</a>
                  <button type="button" id="cvOfflineBarExportBtn" class="cv-util-pill" style="padding:6px 12px" hidden>⬇ Save MP4</button>
                  <button type="button" id="cvOfflineRemoveBtn" class="cv-util-pill" style="padding:6px 12px" hidden>Delete</button>
                </div>
              </div>

              <section id="cvWatchDownloadsBox" class="cv-watch-dl-box" aria-label="Download links"></section>
            </div>
          </div>

          <aside class="cv-resources-panel">
            <div class="cv-resources-head">
              <h2>Resources</h2>
              <span>${d.source === "movielinkbd" ? "Verified · MovieStreamBD Mirror" : "Verified · MovieBox Direct"}</span>
            </div>
            <div class="cv-resources-selects">
              ${dubSelectHtml}
              ${seasonSelectHtml}
            </div>
            <div id="cvEpisodeStrip" class="cv-ep-strip"></div>
            ${relatedSeasonsHtml}
          </aside>
        </div>

        <div class="cv-watch-tabs-bar" role="tablist" aria-label="Related titles, cast and reviews">
          <button type="button" class="cv-watch-tab-btn active" data-watch-tab="foryou" role="tab" aria-selected="true">For you</button>
          <button type="button" class="cv-watch-tab-btn" data-watch-tab="cast" role="tab" aria-selected="false">Info &amp; Cast</button>
          <button type="button" class="cv-watch-tab-btn" data-watch-tab="reviews" role="tab" aria-selected="false">Reviews ${d.rating ? `<span class="cv-star">★ ${esc(d.rating)}</span>` : ""}</button>
        </div>

        <section id="cvForYouPanel" class="cv-watch-tab-panel">
          <div id="cvForYouGrid" class="cv-poster-grid"><div class="cv-status-banner">Loading recommendations…</div></div>
        </section>

        <section id="cvCastPanel" class="cv-watch-tab-panel" hidden>
          <div style="margin-bottom:18px;font-size:14px;line-height:1.65;color:#d5dce6">
            ${esc(d.storyline || d.description || "Explore cast and production credits below.")}
          </div>
          ${
            staffList.length
              ? `<div class="cv-cast-grid-clean">
                  ${staffList
                    .map(
                      st => `<button type="button" class="cv-cast-card" data-staff-id="${esc(st.staffId || "")}">
                        ${safeImg(st.avatarUrl) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(st.avatarUrl)}" alt="${esc(st.name || "")}">` : `<img alt="" src="favicon.svg">`}
                        <div><b>${esc(st.name || "Cast Member")}</b><small>${esc(st.role || "Actor")}</small></div>
                      </button>`
                    )
                    .join("")}
                </div>
                <div id="cvStaffBioBox" class="cv-status-banner" hidden></div>`
              : `<div class="cv-status-banner">Cast details were not supplied for this title.</div>`
          }
        </section>

        <section id="cvReviewsPanel" class="cv-watch-tab-panel" hidden>
          <div class="cv-status-banner">Loading viewer reviews…</div>
        </section>
      `;

      syncWatchlistButtons();
      renderEpisodeButtons(seasonGroups);
      renderInlineWatchDownloads(initialEpIdx, { loadingStream: true });

      $("#cvWatchDownloadsBox")?.addEventListener("click", e => {
        const offTrigger = e.target.closest("[data-inline-offline-save]");
        if (offTrigger) {
          e.preventDefault();
          triggerWatchOfflineAction();
          return;
        }
        const mp4Link = e.target.closest("[data-inline-mp4]");
        if (mp4Link) {
          const q = mp4Link.dataset.inlineMp4 || "MP4";
          showToast(`Direct Download শুরু হয়েছে (${q})…`);
        }
      });

      // Wire controls
      $("#cvToggleInfoBtn")?.addEventListener("click", e => {
        const box = $("#cvSynopsisBox");
        const open = !box.hidden;
        box.hidden = open;
        e.currentTarget.setAttribute("aria-expanded", String(!open));
      });

      $("#cvWatchActionList")?.addEventListener("click", toggleWatchlist);
      $("#cvWatchTopList")?.addEventListener("click", toggleWatchlist);
      $("#cvWatchActionShare")?.addEventListener("click", shareCurrentTitle);
      $("#cvWatchTopShare")?.addEventListener("click", shareCurrentTitle);
      $("#cvWatchTopSettings")?.addEventListener("click", openSettingsModal);
      $("#cvUtilBoost")?.addEventListener("click", openSettingsModal);
      $("#cvUtilAmbient")?.addEventListener("click", () => {
        if (!playerApi?.toggleAmbientMode) return;
        const next = playerApi.toggleAmbientMode();
        syncPlayerUiState();
        showToast(next ? "Ambient Mode ON" : "Ambient Mode OFF");
      });
      $("#cvUtilSub")?.addEventListener("click", openSettingsModal);
      $("#cvUtilQual")?.addEventListener("click", openSettingsModal);
      $("#cvWatchReportBtn")?.addEventListener("click", openBrokenLinkReportModal);
      $("#cvUtilOfflineSave")?.addEventListener("click", triggerWatchOfflineAction);
      $("#cvOfflinePauseBtn")?.addEventListener("click", triggerWatchOfflineAction);
      $("#cvOfflineBarExportBtn")?.addEventListener("click", async () => {
        const id = currentOfflineKey();
        if (!id || !window.CineVerseOffline) return;
        try {
          showToast("Preparing MP4 file…");
          const fname = await window.CineVerseOffline.exportToDevice(id);
          showToast(`Saved: ${fname}`);
        } catch (err) {
          if (err?.name !== "AbortError") showToast(err?.message || "Export failed");
        }
      });
      $("#cvOfflineRemoveBtn")?.addEventListener("click", async () => {
        const id = currentOfflineKey();
        if (!id || !window.CineVerseOffline) return;
        await window.CineVerseOffline.deleteDownload(id);
        refreshOfflineBar();
        showToast("Removed from offline storage");
      });
      window.addEventListener("cv:offline-change", ev => {
        if (!ev?.detail?.id || ev.detail.id === currentOfflineKey()) refreshOfflineBar();
      });

      $("#cvWatchTopPip")?.addEventListener("click", async () => {
        const v = $("#movieWatchVideo");
        if (!v) return;
        try {
          if (document.pictureInPictureElement) await document.exitPictureInPicture();
          else await v.requestPictureInPicture();
        } catch {
          showToast("Picture-in-Picture is unavailable until video starts");
        }
      });

      $("#cvDubSelect")?.addEventListener("change", e => {
        const targetPath = e.target.value;
        const optLabel = e.target.selectedOptions?.[0]?.textContent || "";
        if (targetPath && targetPath !== path) {
          switchDubInPlace(targetPath, optLabel);
        }
      });

      $("#cvSeasonSelect")?.addEventListener("change", e => {
        selectedSeasonNum = Number(e.target.value);
        const firstInSeason = seasonGroups.get(selectedSeasonNum)?.[0];
        renderEpisodeButtons(seasonGroups);
        if (firstInSeason) playEpisode(firstInSeason.idx, { fromUserClick: true });
      });

      root.addEventListener("click", async e => {
        if (e.target.closest("#cvToggleAllEps")) {
          showAllEpisodes = !showAllEpisodes;
          renderEpisodeButtons(seasonGroups);
          return;
        }
        const epBtn = e.target.closest("[data-watch-ep]");
        if (epBtn) {
          playEpisode(Number(epBtn.dataset.watchEp), { fromUserClick: true });
          return;
        }
        const tabBtn = e.target.closest("[data-watch-tab]");
        if (tabBtn) {
          const target = tabBtn.dataset.watchTab;
          root.querySelectorAll("[data-watch-tab]").forEach(t => {
            const active = t === tabBtn;
            t.classList.toggle("active", active);
            t.setAttribute("aria-selected", String(active));
          });
          $("#cvForYouPanel").hidden = target !== "foryou";
          $("#cvCastPanel").hidden = target !== "cast";
          $("#cvReviewsPanel").hidden = target !== "reviews";
          if (target === "reviews" && !commentsLoaded) {
            commentsLoaded = true;
            loadComments(d);
          }
          return;
        }
        const castCard = e.target.closest("[data-staff-id]");
        if (castCard && castCard.dataset.staffId) {
          const bio = $("#cvStaffBioBox");
          if (!bio) return;
          bio.hidden = false;
          bio.textContent = "Loading actor profile…";
          try {
            const { data: sd } = await safeFetchJson(`/api/movie-api/staff?staffId=${encodeURIComponent(castCard.dataset.staffId)}&page=1`);
            bio.textContent = sd?.staff?.biography || `${sd?.staff?.name || "Actor"} — No additional details.`;
          } catch {
            bio.textContent = "Profile unavailable right now.";
          }
        }
      });

      const startEpIdx = initialEpIdx;
      playEpisode(startEpIdx);
      setTimeout(() => loadRelated(d), 300);
      setTimeout(() => {
        if (!commentsLoaded) {
          commentsLoaded = true;
          loadComments(d);
        }
      }, 1100);
    } catch (err) {
      statusEl.hidden = false;
      statusEl.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center;padding:8px 0">
        <span>${esc(err?.message || "Could not load this title. Try selecting another movie or series.")}</span>
        <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center">
          <button type="button" id="cvWatchRetryBtn" class="cv-util-pill" style="cursor:pointer">↻ Retry</button>
          <a class="cv-util-pill" href="catalog.html">Browse Catalog</a>
          <a class="cv-util-pill" href="./">Home</a>
        </div>
      </div>`;
      $("#cvWatchRetryBtn")?.addEventListener("click", () => {
        statusEl.textContent = "Retrying…";
        load();
      });
    }
  }

  if (!window.__cvPosterRecoveryInstalled) {
    window.__cvPosterRecoveryInstalled = true;
    document.addEventListener("error", e => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.dataset.posterImg) return;
      const fb = img.dataset.fallbackSrc || "";
      if (fb && !img.dataset.triedFb) {
        img.dataset.triedFb = "1";
        img.src = fb;
        return;
      }
      const sib = img.nextElementSibling;
      if (sib && (sib.classList?.contains("cv-card-fallback") || sib.classList?.contains("cv-rank-thumb-fallback"))) {
        img.style.display = "none";
        sib.hidden = false;
      } else {
        img.style.visibility = "hidden";
      }
    }, true);
  }

  load();
})();
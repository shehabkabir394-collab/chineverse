(() => {
  "use strict";
  const $ = s => document.querySelector(s);
  const grid = $("#sportsGrid");
  const status = $("#sportsStatus");
  const box = $("#sportsPlayerBox");
  const video = $("#sportsVideo");
  const title = $("#sportsPlayerTitle");
  const embedFrame = $("#sportsEmbedFrame");
  const leaguesBar = $("#sportsLeaguesBar");
  const channelBar = $("#sportsChannelBar");
  let hls = null;
  let allRawItems = [];
  let items = [];
  let playSeq = 0;
  let activeLeagueId = new URLSearchParams(location.search).get("leagueId") || "";
  if (activeLeagueId === "0") activeLeagueId = "";
  let liveOnly = false;

  const val = (o, keys) => {
    for (const k of keys) {
      const v = o?.[k];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (typeof v === "number") return String(v);
    }
    return "";
  };

  const HTTP_ONLY_BROKEN_TLS_HOSTS = /(?:^|\.)sportsteam368\.com$/i;

  const safe = u => {
    const raw = String(u || "").trim();
    if (!raw) return "";
    if (/^\/api\//i.test(raw)) return raw;
    try {
      const x = new URL(raw, location.href);
      if (x.origin === location.origin || x.protocol === "https:") {
        if (x.protocol === "https:" && HTTP_ONLY_BROKEN_TLS_HOSTS.test(x.hostname)) return "";
        return x.href;
      }
      if (x.protocol === "http:") {
        if (location.protocol === "http:") return x.href;
        if (HTTP_ONLY_BROKEN_TLS_HOSTS.test(x.hostname)) return "";
        x.protocol = "https:";
        return x.href;
      }
      return "";
    } catch {
      return "";
    }
  };

  const matchPhase = x => {
    if (x?.live || x?.status === "MatchIng") return "live";
    if (x?.status === "MatchEnded" || /^ended\b/i.test(String(x?.quality || x?.league || ""))) return "ended";
    return "upcoming";
  };

  const NAME = [
    "name",
    "title",
    "channelName",
    "channel_name",
    "channelTitle",
    "channel_title",
    "displayName",
    "display_name",
    "matchName",
    "eventName",
    "teamName",
    "channel"
  ];
  const LOGO = [
    "logo",
    "logoUrl",
    "logo_url",
    "channelLogo",
    "channel_logo",
    "channelImage",
    "channel_image",
    "image",
    "imageUrl",
    "image_url",
    "poster",
    "posterUrl",
    "poster_url",
    "thumbnail",
    "thumb",
    "icon",
    "cover",
    "coverUrl",
    "cover_url",
    "banner"
  ];

  function findArray(d, depth = 0) {
    if (depth > 5 || !d) return [];
    if (Array.isArray(d)) {
      if (d.length && d.some(x => x && typeof x === "object")) return d;
      return [];
    }
    if (typeof d !== "object") return [];
    for (const k of [
      "channels",
      "channelList",
      "channel_list",
      "sports",
      "matches",
      "events",
      "items",
      "results",
      "list",
      "data",
      "result",
      "live",
      "liveChannels",
      "live_channels"
    ]) {
      const a = findArray(d[k], depth + 1);
      if (a.length) return a;
    }
    for (const v of Object.values(d)) {
      const a = findArray(v, depth + 1);
      if (a.length) return a;
    }
    return [];
  }

  function deepValues(obj, keys, depth = 0, out = []) {
    if (!obj || typeof obj !== "object" || depth > 4) return out;
    if (Array.isArray(obj)) {
      for (const v of obj) deepValues(v, keys, depth + 1, out);
      return out;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (keys.includes(k)) {
        if (typeof v === "string" && v.trim()) out.push(v.trim());
        else if (v && typeof v === "object") {
          deepValues(
            v,
            ["url", "src", "file", "link", "value", "href", "m3u8", "hls", "streamUrl", "playUrl"],
            depth + 1,
            out
          );
        }
      }
      if (v && typeof v === "object") deepValues(v, keys, depth + 1, out);
    }
    return out;
  }

  function streams(x) {
    const raw = [
      x?.playPath,
      x?.url,
      x?.streamUrl,
      x?.playUrl,
      ...deepValues(x, [
        "url",
        "src",
        "file",
        "streamUrl",
        "stream_url",
        "m3u8",
        "hls",
        "link",
        "playUrl",
        "play_url",
        "stream",
        "source",
        "sources",
        "streams",
        "server",
        "playback",
        "urlList"
      ])
    ];
    const clean = [...new Set(raw.map(safe).filter(Boolean))];
    return clean.sort((a, b) => {
      const rank = u => {
        const pathOnly = u.split(/[?#]/)[0];
        return (
          (/\/api\/sports-hls\//i.test(pathOnly) ? 4 : 0) +
          (/\.m3u8$/i.test(pathOnly) ? 3 : 0) +
          (/^https:|^\/api\//i.test(u) ? 2 : 0)
        );
      };
      return rank(b) - rank(a);
    });
  }

  function isHls(u, x) {
    const pathOnly = String(u || "").split(/[?#]/)[0];
    if (/\.html?$/i.test(pathOnly)) return false;
    return (
      /\.m3u8$/i.test(pathOnly) ||
      /\/api\/sports-hls\//i.test(pathOnly) ||
      (/m3u8|hls/i.test(val(x, ["type", "format", "protocol", "streamType", "stream_type"])) && !/\/play\//i.test(pathOnly))
    );
  }

  function streamOf(x) {
    const all = streams(x);
    return all.find(u => isHls(u, x)) || all[0] || "";
  }

  function nameOf(x) {
    const direct =
      val(x, NAME) ||
      val(x?.info, NAME) ||
      val(x?.channelInfo, NAME) ||
      val(x?.channel, NAME) ||
      val(x?.event, NAME) ||
      val(x?.match, NAME);
    if (direct) return direct;
    const nested = deepValues(x, NAME);
    return nested[0] || val(x, ["id", "slug", "key"]) || "Live Channel";
  }

  function logoOf(x) {
    const direct =
      val(x, LOGO) ||
      val(x?.info, LOGO) ||
      val(x?.channelInfo, LOGO) ||
      val(x?.images, ["logo", "poster", "cover"]);
    return safe(direct || deepValues(x, LOGO)[0] || "");
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  function card(x, i) {
    const name = nameOf(x);
    const logo = logoOf(x);
    const stream = streamOf(x);
    const sub = val(x, ["league", "leagueName", "category", "sport", "group", "country", "quality"]);
    if (x?.team1 && x?.team2) {
      const t1Name = x.team1.name || "Team A";
      const t2Name = x.team2.name || "Team B";
      const t1Avatar = safe(x.team1.avatar || "");
      const t2Avatar = safe(x.team2.avatar || "");
      const s1 = x.team1.score !== undefined && x.team1.score !== "" ? String(x.team1.score) : "";
      const s2 = x.team2.score !== undefined && x.team2.score !== "" ? String(x.team2.score) : "";
      const scoreText = s1 !== "" && s2 !== "" ? `${s1} - ${s2}` : "VS";
      const phase = matchPhase(x);
      const timeText = x.timeDesc || (phase === "live" ? "LIVE NOW" : phase === "ended" ? "Full Time" : "Upcoming");
      const liveBadge = phase === "live"
        ? (stream ? "● LIVE STREAM" : "● LIVE SCORE")
        : phase === "ended"
          ? "ENDED"
          : esc(x?.quality || "SOON");
      const footerNotice = stream
        ? (phase === "ended"
            ? '<small class="sports-no-stream" style="color:#94a3b8">Match Ended</small>'
            : phase === "upcoming"
              ? '<small class="sports-no-stream" style="color:#cbd5e1">Starts at kickoff</small>'
              : "")
        : (phase === "live"
            ? '<small class="sports-no-stream" style="color:#94a3b8">Live Score Only</small>'
            : phase === "ended"
              ? '<small class="sports-no-stream" style="color:#94a3b8">Match Ended</small>'
              : '<small class="sports-no-stream">Stream not started</small>');
      return (
        '<article class="sports-card sports-card-match" tabindex="0" role="button" data-index="' + i + '">' +
        '<div class="sports-match-head">' +
        '<span class="sports-live">' + liveBadge + '</span>' +
        '<small>' + esc(sub || "Sports") + '</small>' +
        '</div>' +
        '<div class="sports-match-versus">' +
        '<div class="sports-match-team">' +
        (t1Avatar ? '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(t1Avatar) + '" alt="' + esc(t1Name) + '" onerror="this.style.display=\'none\'">' : '') +
        '<b>' + esc(t1Name) + '</b></div>' +
        '<div class="sports-match-score"><strong class="tabular-nums">' + esc(scoreText) + '</strong><span>' + esc(timeText) + '</span></div>' +
        '<div class="sports-match-team">' +
        (t2Avatar ? '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(t2Avatar) + '" alt="' + esc(t2Name) + '" onerror="this.style.display=\'none\'">' : '') +
        '<b>' + esc(t2Name) + '</b></div>' +
        '</div>' +
        footerNotice +
        "</article>"
      );
    }
    return (
      '<article class="sports-card" tabindex="0" role="button" data-index="' +
      i +
      '">' +
      (logo
        ? '<img ' +
          (i < 4 ? 'loading="eager" ' : 'loading="lazy" ') +
          'decoding="async" referrerpolicy="no-referrer" src="' +
          esc(logo) +
          '" alt="' +
          esc(name) +
          '" onerror="this.style.display=\'none\';this.nextElementSibling.hidden=false"><div class="sports-fallback" hidden>📺</div>'
        : '<div class="sports-fallback">📺</div>') +
      '<div class="sports-card-body"><span class="sports-live">' +
      (x?.live ? "● LIVE" : x?.quality || "MATCH") +
      "</span><h3>" +
      esc(name) +
      "</h3><small>" +
      esc(sub || "Live Sports") +
      "</small>" +
      (stream ? "" : '<small class="sports-no-stream">Stream unavailable</small>') +
      "</div></article>"
    );
  }

  function loadHlsScript() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (window.__cvSportsHlsPromise) return window.__cvSportsHlsPromise;
    window.__cvSportsHlsPromise = new Promise((resolve, reject) => {
      const sc = document.createElement("script");
      sc.src = "https://cdn.jsdelivr.net/npm/hls.js@1.6.15/dist/hls.min.js";
      sc.onload = () => resolve(window.Hls);
      sc.onerror = reject;
      document.head.appendChild(sc);
    });
    return window.__cvSportsHlsPromise;
  }

  async function tryAutoplay(matchName, seq) {
    try {
      video.muted = false;
      await video.play();
      if (seq === playSeq) status.textContent = "● LIVE: " + matchName;
    } catch {
      try {
        video.muted = true;
        await video.play();
        if (seq === playSeq) status.textContent = "● LIVE (Muted): " + matchName + " — সাউন্ড চালু করতে স্পিকার চাপুন।";
      } catch {
        if (seq === playSeq) status.textContent = "Stream প্রস্তুত — ভিডিওতে ▶ Play চাপুন।";
      }
    }
  }

  function isDirectMediaStream(u, item) {
    return (
      isHls(u, item) ||
      /\.mp4(?:$|[?#])/i.test(u) ||
      /\/api\/(?:mlbd-hls\.m3u8|mlbd-stream\.mp4|cinepulse-media)/i.test(u)
    );
  }

  function getPlaySources(item) {
    const sources = Array.isArray(item?.playSource) ? item.playSource : [];
    const primaryHls = safe(item?.playPath || item?.url || item?.streamUrl || item?.playUrl || "");
    const normalized = [];
    const seenUrls = new Set();
    if (primaryHls) {
      seenUrls.add(primaryHls);
      normalized.push({ label: "Server 1 (HD HLS)", url: primaryHls });
    }
    sources.forEach(src => {
      const rawUrl = typeof src === "string" ? src : (src?.url || src?.playUrl || src?.streamUrl || src?.path || "");
      const u = safe(rawUrl);
      if (!u || seenUrls.has(u)) return;
      seenUrls.add(u);
      const label = (typeof src === "object" && (src?.title || src?.name || src?.label)) || `Channel ${normalized.length + 1}`;
      normalized.push({ label, url: u });
    });
    for (const extraUrl of streams(item)) {
      if (!extraUrl || seenUrls.has(extraUrl)) continue;
      seenUrls.add(extraUrl);
      normalized.push({ label: `Server ${normalized.length + 1}`, url: extraUrl });
    }
    return normalized;
  }

  function renderPlaySources(item, activeUrl) {
    if (!channelBar) return;
    const normalized = getPlaySources(item);
    if (normalized.length <= 1) {
      channelBar.hidden = true;
      channelBar.innerHTML = "";
      return;
    }
    channelBar.hidden = false;
    channelBar.innerHTML = normalized
      .map(
        (ch, idx) =>
          `<button type="button" class="catalog-chip ${ch.url === activeUrl || (!activeUrl && idx === 0) ? "active" : ""}" data-sports-src="${esc(ch.url)}">${esc(ch.label)}</button>`
      )
      .join("");
    channelBar.onclick = e => {
      const btn = e.target.closest("[data-sports-src]");
      if (!btn?.dataset.sportsSrc) return;
      play(item, btn.dataset.sportsSrc, { manual: true });
    };
  }

  const DIRECT_SPORT_HOSTS = [
    "https://h5-sport-api.aoneroom.com",
    "https://h5-api.aoneroom.com"
  ];

  function normalizeDirectSportsMatch(m) {
    if (!m || typeof m !== "object") return null;
    const t1 = m.team1?.name || "Team A";
    const t2 = m.team2?.name || "Team B";
    const s1 = m.team1?.score ?? "";
    const s2 = m.team2?.score ?? "";
    const scoreText = s1 !== "" && s2 !== "" ? ` (${s1} - ${s2})` : "";
    const isLive = m.status === "MatchIng";
    const rawUrl = String(m.playPath || "").trim();
    const proxiedUrl = rawUrl && /^https:\/\/[^/]*aisports\.mobi\/.*\.m3u8/i.test(rawUrl)
      ? `/api/sports-hls/playlist.m3u8?u=${encodeURIComponent(rawUrl)}`
      : rawUrl;
    const t1Logo = safe(m.team1?.avatar || "");
    const t2Logo = safe(m.team2?.avatar || "");
    return {
      id: String(m.id || ""),
      name: `${t1} vs ${t2}${scoreText}`,
      title: `${t1} vs ${t2}${scoreText}`,
      team1Name: t1,
      team2Name: t2,
      team1Score: s1 !== "" ? String(s1) : "",
      team2Score: s2 !== "" ? String(s2) : "",
      team1: m.team1 ? { ...m.team1, avatar: t1Logo } : null,
      team2: m.team2 ? { ...m.team2, avatar: t2Logo } : null,
      logo: t1Logo || t2Logo,
      team1Logo: t1Logo,
      team2Logo: t2Logo,
      streamUrl: proxiedUrl,
      playUrl: proxiedUrl,
      url: proxiedUrl,
      playSource: Array.isArray(m.playSource) ? m.playSource : [],
      playType: m.playType || "",
      leagueId: String(m.leagueId || ""),
      category: m.team1?.type || m.type || "Football",
      sportType: m.type || m.team1?.type || "Sports",
      leagueName: m.league || m.matchRound || m.type || m.team1?.type || "Live Sports",
      startTime: Number(m.startTime || m.arrangedTime || 0),
      timeDesc: m.timeDesc || "",
      league: isLive
        ? `LIVE · ${m.timeDesc || m.league || "Match in progress"}`
        : m.status === "MatchNotStart"
          ? `Upcoming · ${m.timeDesc || "Scheduled"}`
          : `Ended · ${m.timeDesc || "Full Time"}`,
      quality: isLive ? (proxiedUrl ? "LIVE HD" : "LIVE") : m.status === "MatchNotStart" ? "SOON" : "ENDED",
      status: m.status || "",
      live: isLive
    };
  }

  async function fetchDirectSportsMatches(leagueId = "") {
    const spQs = leagueId && leagueId !== "0" ? `?leagueId=${encodeURIComponent(leagueId)}` : "";
    for (const host of DIRECT_SPORT_HOSTS) {
      try {
        const r = await fetch(`${host}/wefeed-h5api-bff/live/match-list-v5${spQs}`, {
          headers: { Accept: "application/json" },
          cache: "no-store"
        });
        if (!r.ok) continue;
        const j = await r.json().catch(() => null);
        const list = Array.isArray(j?.data?.list) ? j.data.list : [];
        if (list.length) {
          return list.map(normalizeDirectSportsMatch).filter(Boolean);
        }
      } catch {}
    }
    return [];
  }

  async function fetchDirectSportsLeagues() {
    for (const host of DIRECT_SPORT_HOSTS) {
      try {
        const r = await fetch(`${host}/wefeed-h5api-bff/live/league-tab`, {
          headers: { Accept: "application/json" }
        });
        if (!r.ok) continue;
        const j = await r.json().catch(() => null);
        const raw = Array.isArray(j?.data?.list) ? j.data.list : (Array.isArray(j?.data) ? j.data : []);
        if (raw.length) {
          return raw
            .map(l => ({ id: String(l.id ?? l.leagueId ?? ""), name: String(l.name || l.title || l.leagueName || "").trim() }))
            .filter(l => l.id && l.id !== "0" && l.name);
        }
      } catch {}
    }
    return [];
  }

  async function refreshMatchItemTokens(staleItem) {
    try {
      const qs = activeLeagueId ? `?leagueId=${encodeURIComponent(activeLeagueId)}` : "";
      const r = await fetch(`/api/movie-api/sports${qs}`, { headers: { Accept: "application/json" }, cache: "no-store" });
      const d = r.ok ? await r.json().catch(() => null) : null;
      let list = findArray(d);
      if (!list.length) {
        list = await fetchDirectSportsMatches(activeLeagueId);
      }
      if (!list.length) return null;
      allRawItems = [...list].sort((a, b) => {
        const sa = (a?.live ? 2 : 0) + (streamOf(a) ? 4 : 0);
        const sb = (b?.live ? 2 : 0) + (streamOf(b) ? 4 : 0);
        return sb - sa;
      });
      const targetId = String(staleItem?.id || "").trim();
      const targetName = nameOf(staleItem).trim().toLowerCase();
      return (
        allRawItems.find(x => targetId && String(x?.id || "").trim() === targetId) ||
        allRawItems.find(x => targetName && nameOf(x).trim().toLowerCase() === targetName) ||
        null
      );
    } catch {
      return null;
    }
  }

  async function play(item, overrideUrl = "", retryState = {}) {
    const url = overrideUrl ? safe(overrideUrl) : streamOf(item);
    const matchName = nameOf(item);
    const attempted = retryState.attempted instanceof Set ? retryState.attempted : new Set();
    if (url) attempted.add(url);
    renderPlaySources(item, url);
    const phase = matchPhase(item);
    if (!url) {
      status.textContent = phase === "live"
        ? `${matchName} — এই মুহূর্তে লাইভ স্কোর চলছে (ভিডিও স্ট্রিম এখনো যুক্ত হয়নি)।`
        : phase === "ended"
          ? `${matchName} — ম্যাচটি শেষ হয়ে গেছে। ● LIVE লেখা চলমান ম্যাচ দেখুন।`
          : `${matchName} — ম্যাচটি এখনো শুরু হয়নি, শুরু হলে স্ট্রিম চালু হবে।`;
      return;
    }
    const seq = ++playSeq;
    if (hls) {
      hls.destroy();
      hls = null;
    }
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (embedFrame) {
      embedFrame.src = "about:blank";
      embedFrame.hidden = true;
    }
    video.hidden = false;

    // Prevent gray native play icon placeholder on Android/desktop before frames arrive
    video.poster =
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#090c12"/></svg>'
      );

    title.textContent = matchName;
    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "start" });

    if (!isDirectMediaStream(url, item) && embedFrame) {
      video.hidden = true;
      embedFrame.hidden = false;
      embedFrame.src = url;
      status.textContent = "● LIVE (Channel Player): " + matchName;
      return;
    }

    status.textContent = "Stream সংযোগ করা হচ্ছে…";

    const tryFailover = async reasonLabel => {
      if (seq !== playSeq) return;
      const nextCand = getPlaySources(item).find(s => s?.url && !attempted.has(s.url));
      if (nextCand) {
        status.textContent = `অন্য server (${nextCand.label}) চেষ্টা করা হচ্ছে…`;
        await play(item, nextCand.url, { ...retryState, attempted });
        return;
      }
      if (!retryState.refreshed) {
        status.textContent = "নতুন stream link আনা হচ্ছে…";
        const freshItem = await refreshMatchItemTokens(item);
        if (seq !== playSeq) return;
        if (freshItem && streamOf(freshItem)) {
          await play(freshItem, "", { refreshed: true, attempted: new Set() });
          return;
        }
      }
      status.textContent = phase === "live"
        ? `${reasonLabel} — এই ম্যাচের লাইভ স্ট্রিম সাময়িকভাবে অফলাইন আছে। অন্য server বা ↻ Refresh চেষ্টা করুন।`
        : phase === "ended"
          ? `${matchName} — ম্যাচটি শেষ হয়ে গেছে তাই লাইভ স্ট্রিম বন্ধ রয়েছে। ● LIVE লেখা ম্যাচ দেখুন।`
          : `${matchName} — ম্যাচটি এখনো শুরু হয়নি (${item?.timeDesc || "Scheduled"})। ম্যাচ শুরু হলে লাইভ স্ট্রিম চালু হবে।`;
    };

    video.onplaying = () => {
      if (seq === playSeq) status.textContent = "● LIVE: " + matchName;
    };
    video.onerror = () => {
      if (seq !== playSeq) return;
      const e = video.error;
      tryFailover("ভিডিও চালু হয়নি (error " + (e?.code || "unknown") + ")");
    };

    const ua = navigator.userAgent || "";
    const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|Android/i.test(ua);

    // Prefer Hls.js over native HLS on Chromium/Android (Chrome returns "maybe" for canPlayType but stalls)
    let HlsCtor = window.Hls;
    if (!HlsCtor && !isSafari) {
      try {
        HlsCtor = await loadHlsScript();
      } catch {}
    }
    if (seq !== playSeq) return;

    const isDataSaverMode = () => {
      try {
        const saved = localStorage.getItem("cv_playback_quality_mode_v1");
        if (saved === "data-saver") return true;
        if (saved === "high-quality") return false;
      } catch {}
      return Boolean(navigator.connection?.saveData);
    };

    const applySportsHlsCap = hlsInst => {
      if (!hlsInst) return;
      const saver = isDataSaverMode();
      if (hlsInst.config) {
        hlsInst.config.maxBufferLength = saver ? 10 : 30;
        hlsInst.config.maxMaxBufferLength = saver ? 18 : 60;
        hlsInst.config.capLevelToPlayerSize = saver;
      }
      if (Array.isArray(hlsInst.levels) && hlsInst.levels.length > 0) {
        if (saver) {
          let capIdx = -1;
          for (let i = 0; i < hlsInst.levels.length; i++) {
            const h = Number(hlsInst.levels[i]?.height || 0);
            if (h > 0 && h <= 480) capIdx = i;
          }
          if (capIdx < 0) capIdx = 0;
          hlsInst.autoLevelCapping = capIdx;
          if (hlsInst.currentLevel > capIdx || hlsInst.nextLevel > capIdx) hlsInst.nextLevel = capIdx;
        } else {
          hlsInst.autoLevelCapping = -1;
        }
      }
    };

    if (!isSafari && HlsCtor && HlsCtor.isSupported()) {
      let mediaRecoveries = 0;
      let netRecoveries = 0;
      const saverInit = isDataSaverMode();
      hls = new HlsCtor({
        enableWorker: true,
        lowLatencyMode: false,
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 10,
        maxBufferLength: saverInit ? 10 : 30,
        maxMaxBufferLength: saverInit ? 18 : 60,
        backBufferLength: saverInit ? 30 : 60,
        capLevelToPlayerSize: saverInit,
        manifestLoadingTimeOut: 12000,
        fragLoadingTimeOut: 16000,
        manifestLoadingMaxRetry: 2,
        fragLoadingMaxRetry: 3,
        levelLoadingMaxRetry: 3,
        xhrSetup: xhr => {
          xhr.withCredentials = false;
        }
      });

      hls.on(HlsCtor.Events.ERROR, (_, d) => {
        if (seq !== playSeq || !d.fatal) return;
        if (d.type === HlsCtor.ErrorTypes.NETWORK_ERROR && netRecoveries < 2) {
          netRecoveries++;
          status.textContent = "Stream পুনরায় সংযোগ করা হচ্ছে…";
          hls?.startLoad();
          return;
        }
        if (d.type === HlsCtor.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries++;
          hls?.recoverMediaError();
          return;
        }
        hls?.destroy();
        hls = null;
        tryFailover("HLS error: " + d.details);
      });

      hls.on(HlsCtor.Events.MEDIA_ATTACHED, () => {
        if (seq === playSeq && hls) hls.loadSource(url);
      });
      hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
        if (seq !== playSeq) return;
        applySportsHlsCap(hls);
        tryAutoplay(matchName, seq);
      });
      if (!window.__cvSportsSaverBound) {
        window.__cvSportsSaverBound = true;
        window.addEventListener("cv:playback-mode-change", () => applySportsHlsCap(hls));
      }
      hls.attachMedia(video);
      return;
    }

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;
      video.addEventListener(
        "loadedmetadata",
        () => {
          if (seq === playSeq) tryAutoplay(matchName, seq);
        },
        { once: true }
      );
      tryAutoplay(matchName, seq);
      return;
    }

    status.textContent = "এই ব্রাউজারে HLS লাইভ স্ট্রিম সমর্থিত নয়।";
  }

  function renderSportsList(list, { autoSelectRequested = false } = {}) {
    items = list;
    grid.innerHTML = items.map(card).join("");
    const liveCount = items.filter(x => x.live).length;
    status.textContent =
      items.length + "টি ম্যাচ পাওয়া গেছে (" + liveCount + "টি ● LIVE)। LIVE ম্যাচে ক্লিক করে দেখুন।";
    grid.onclick = e => {
      const c = e.target.closest("[data-index]");
      if (c) {
        grid.querySelectorAll(".sports-card.active").forEach(el => el.classList.remove("active"));
        c.classList.add("active");
        play(items[Number(c.dataset.index)]);
      }
    };
    grid.onkeydown = e => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-index]")) {
        e.preventDefault();
        grid.querySelectorAll(".sports-card.active").forEach(el => el.classList.remove("active"));
        e.target.classList.add("active");
        play(items[Number(e.target.dataset.index)]);
      }
    };

    if (autoSelectRequested) {
      const requestedMatch = (new URLSearchParams(location.search).get("match") || "").trim().toLowerCase();
      if (requestedMatch) {
        const matchIdx = items.findIndex(item => {
          const id = String(item?.id || "").trim().toLowerCase();
          const nm = nameOf(item).trim().toLowerCase();
          const t1 = String(item?.team1?.name || item?.team1Name || "").trim().toLowerCase();
          const t2 = String(item?.team2?.name || item?.team2Name || "").trim().toLowerCase();
          const tPair = `${t1}-${t2}`;
          return (id && id === requestedMatch) || (tPair !== "-" && tPair === requestedMatch) || nm.includes(requestedMatch);
        });
        if (matchIdx >= 0) {
          const matchedCard = grid.querySelector(`[data-index="${matchIdx}"]`);
          matchedCard?.classList.add("active");
          const matchedItem = items[matchIdx];
          if (streamOf(matchedItem)) {
            play(matchedItem);
          } else {
            status.textContent = `${nameOf(matchedItem)} — ${matchedItem?.league || "এই ম্যাচটি এখনো শুরু হয়নি বা স্ট্রিম এখনো আসেনি"}।`;
            matchedCard?.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }
      }
    }
  }

  function applyLeagueAndLiveFilter({ autoSelectRequested = false } = {}) {
    let list = [...allRawItems];
    if (liveOnly) {
      list = list.filter(x => Boolean(x?.live));
    }
    renderSportsList(list, { autoSelectRequested });
  }

  async function loadLeagues() {
    if (!leaguesBar) return;
    let leagues = [];
    try {
      const r = await fetch("/api/movie-api/sports-leagues", { headers: { Accept: "application/json" } });
      const d = await r.json().catch(() => null);
      leagues = (Array.isArray(d?.leagues) ? d.leagues : []).filter(l => l && String(l.id ?? "") !== "0");
    } catch {}
    if (!leagues.length) {
      leagues = await fetchDirectSportsLeagues();
    }
    const chips = [
      `<button type="button" class="catalog-chip ${!activeLeagueId ? "active" : ""}" data-league-id="">All Leagues</button>`,
      `<button type="button" class="catalog-chip ${liveOnly ? "active" : ""}" id="sportsLiveOnlyBtn">● LIVE Only</button>`,
      ...leagues.map(
        l =>
          `<button type="button" class="catalog-chip ${String(activeLeagueId) === String(l.id) ? "active" : ""}" data-league-id="${esc(String(l.id))}">${esc(l.name || "League")}</button>`
      )
    ];
    leaguesBar.innerHTML = chips.join("");
    leaguesBar.onclick = async e => {
      if (e.target.closest("#sportsLiveOnlyBtn")) {
        liveOnly = !liveOnly;
        e.target.closest("#sportsLiveOnlyBtn").classList.toggle("active", liveOnly);
        applyLeagueAndLiveFilter({ autoSelectRequested: false });
        return;
      }
      const btn = e.target.closest("[data-league-id]");
      if (!btn) return;
      activeLeagueId = btn.dataset.leagueId || "";
      leaguesBar.querySelectorAll("[data-league-id]").forEach(el => {
        el.classList.toggle("active", (el.dataset.leagueId || "") === activeLeagueId);
      });
      await load({ usePreload: false, forceFresh: true });
    };
  }

  async function load({ usePreload = true, forceFresh = false } = {}) {
    let paintedCached = false;
    if (!activeLeagueId && usePreload && !forceFresh) {
      try {
        const cached = JSON.parse(localStorage.getItem("cv_sports_cache_v1") || "null");
        if (cached && cached.ts && Date.now() - cached.ts < 60 * 1000 && Array.isArray(cached.channels) && cached.channels.length) {
          allRawItems = cached.channels;
          applyLeagueAndLiveFilter({ autoSelectRequested: false });
          paintedCached = true;
        }
      } catch {}
    }
    if (!paintedCached) {
      status.textContent = "Live Sports চ্যানেল লোড হচ্ছে…";
      grid.innerHTML = "";
    }
    try {
      let data = null;
      const pre = usePreload && !forceFresh ? window.__cvSportsPreload : null;
      if (pre) {
        window.__cvSportsPreload = null;
        data = await pre.catch(() => null);
      }
      if (!data || !findArray(data).length) {
        try {
          const qs = activeLeagueId ? `?leagueId=${encodeURIComponent(activeLeagueId)}` : "";
          const r = await fetch(`/api/movie-api/sports${qs}`, {
            headers: { Accept: "application/json" },
            cache: "no-store"
          });
          if (r.ok) {
            data = await r.json().catch(() => null);
          }
        } catch {}
      }
      let rawItems = findArray(data);
      if (!rawItems.length) {
        rawItems = await fetchDirectSportsMatches(activeLeagueId);
      }
      if (!rawItems.length) {
        allRawItems = [];
        if (!paintedCached) {
          grid.innerHTML = "";
          status.textContent = activeLeagueId ? "এই league-এ বর্তমানে কোনো ম্যাচ পাওয়া যায়নি।" : "এই মুহূর্তে কোনো লাইভ ম্যাচ পাওয়া যায়নি — কিছুক্ষণ পর Refresh দিন।";
        }
        return;
      }
      const freshItems = [...rawItems].sort((a, b) => {
        const sa = (a?.live ? 2 : 0) + (streamOf(a) ? 4 : 0);
        const sb = (b?.live ? 2 : 0) + (streamOf(b) ? 4 : 0);
        return sb - sa;
      });
      allRawItems = freshItems;
      if (!activeLeagueId) {
        try {
          localStorage.setItem("cv_sports_cache_v1", JSON.stringify({ ts: Date.now(), channels: freshItems.slice(0, 32) }));
        } catch {}
      }
      applyLeagueAndLiveFilter({ autoSelectRequested: true });
    } catch (e) {
      if (!paintedCached) status.textContent = "Live Sports লোড হয়নি: " + e.message;
    }
  }

  $("#sportsRefresh")?.addEventListener("click", () => load({ usePreload: false, forceFresh: true }));
  loadLeagues();
  load({ usePreload: true });
})();
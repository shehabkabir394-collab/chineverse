(() => {
  "use strict";
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const params = new URLSearchParams(location.search);
  let activeType = ["all", "trailers", "shorttv"].includes((params.get("type") || "").toLowerCase())
    ? params.get("type").toLowerCase()
    : "all";
  let activeLang = params.get("lang") || (() => {
    try { return localStorage.getItem("cv_api_lang_v1") || "en"; } catch { return "en"; }
  })();
  let requestedId = params.get("id") || "";
  let currentPage = 1;
  let items = [];
  let activeIndex = 0;
  let isMuted = true;
  let hasMore = false;
  let reelSelectSeq = 0;

  const statusEl = $("#reelsStatus");
  const shellEl = $("#reelsShell");
  const videoEl = $("#reelsVideo");
  const titleEl = $("#reelsTitle");
  const metaEl = $("#reelsMeta");
  const badgeEl = $("#reelsBadge");
  const counterEl = $("#reelsCounter");
  const watchBtn = $("#reelsWatchBtn");
  const muteBtn = $("#reelsMuteBtn");
  const prevBtn = $("#reelsPrevBtn");
  const nextBtn = $("#reelsNextBtn");
  const queueEl = $("#reelsQueueGrid");
  const loadMoreBtn = $("#reelsLoadMoreBtn");
  const langSelect = $("#reelsLangSelect");
  const playerWrap = $("#reelsPlayerWrap");

  if (langSelect) {
    langSelect.value = activeLang;
  }

  function safeUrl(u) {
    const raw = String(u || "").trim();
    if (!raw) return "";
    if (/^\/api\//i.test(raw)) return raw;
    try {
      const parsed = new URL(raw, location.href);
      return parsed.protocol === "https:" || parsed.origin === location.origin ? parsed.href : "";
    } catch {
      return "";
    }
  }

  function formatDuration(sec) {
    const n = Number(sec || 0);
    if (!Number.isFinite(n) || n <= 0) return "";
    const m = Math.floor(n / 60);
    const s = Math.round(n % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function syncMuteUi() {
    if (!videoEl || !muteBtn) return;
    videoEl.muted = isMuted;
    muteBtn.textContent = isMuted ? "🔇 Unmute" : "🔊 Sound On";
  }

  function pickReelStreamUrl(streamPayload) {
    const list = Array.isArray(streamPayload?.sources)
      ? streamPayload.sources
      : Array.isArray(streamPayload?.stream?.sources)
        ? streamPayload.stream.sources
        : [];
    const valid = list.filter(s => s && s.url && !/\.m3u8(?:$|[?#])/i.test(String(s.url)));
    if (!valid.length) return safeUrl(list[0]?.url || "");
    const scoreQ = s => {
      const n = Number(String(s?.quality || "").match(/\d+/)?.[0] || 0);
      if (n === 720) return 4000;
      if (n === 480) return 3500;
      if (n === 1080) return 3000;
      if (n === 360) return 2500;
      return n > 1080 ? 500 : 1000 + n;
    };
    valid.sort((a, b) => scoreQ(b) - scoreQ(a));
    return safeUrl(valid[0]?.url || "");
  }

  async function selectReel(idx) {
    if (!items.length) return;
    const seq = ++reelSelectSeq;
    activeIndex = Math.max(0, Math.min(items.length - 1, idx));
    const item = items[activeIndex];
    let playUrl = safeUrl(item.playUrl || item.videoUrl || item.directVideoUrl);
    const posterUrl = safeUrl(item.poster || item.previewImage);

    titleEl.textContent = item.title || "Untitled Reel";
    const buildMetaText = extra =>
      [
        item.reelType === "shorttv" ? "ShortTV Drama" : "HD Trailer",
        item.episode ? `Ep ${item.episode}` : "",
        item.year || "",
        formatDuration(item.durationSec),
        item.rating && Number(item.rating) > 0 ? `★ ${item.rating}` : "",
        item.genre || "",
        extra || ""
      ]
        .filter(Boolean)
        .join(" · ");
    metaEl.textContent = buildMetaText(!playUrl ? "Loading stream…" : "");
    badgeEl.textContent = item.reelType === "shorttv" ? "SHORTTV" : "HD TRAILER";
    counterEl.textContent = `${activeIndex + 1} / ${items.length}`;

    if (item.path || item.title) {
      const wqs = new URLSearchParams();
      if (item.path) wqs.set("path", item.path);
      if (item.title) wqs.set("title", item.title);
      watchBtn.href = `watch.html?${wqs.toString()}`;
      watchBtn.hidden = false;
    } else {
      watchBtn.hidden = true;
    }

    if (prevBtn) prevBtn.disabled = activeIndex <= 0;
    if (nextBtn) nextBtn.disabled = activeIndex >= items.length - 1 && !hasMore;

    queueEl?.querySelectorAll(".cv-reel-queue-card").forEach((el, i) => {
      el.classList.toggle("active", i === activeIndex);
    });
    const activeCard = queueEl?.querySelector(`.cv-reel-queue-card[data-reel-idx="${activeIndex}"]`);
    activeCard?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });

    if (videoEl) {
      delete videoEl.dataset.triedDirect;
      videoEl.poster = posterUrl || "";
      syncMuteUi();
    }

    if (!playUrl && (item.path || item.subjectId)) {
      if (videoEl && !videoEl.paused) {
        try { videoEl.pause(); } catch {}
      }
      try {
        const targetPath = item.path || `/mb/title-${String(item.subjectId).replace(/[^a-zA-Z0-9_-]/g, "")}`;
        const sq = new URLSearchParams({
          path: targetPath,
          se: String(item.season || 0),
          ep: String(item.episode || 1)
        });
        if (item.title) sq.set("title", item.title);
        const sr = await fetch(`/api/movie-api/stream?${sq.toString()}`, { headers: { Accept: "application/json" } });
        if (seq !== reelSelectSeq) return;
        const sdata = await sr.json().catch(() => null);
        playUrl = pickReelStreamUrl(sdata);
        if (playUrl) {
          item.playUrl = playUrl;
        }
      } catch {}
    }
    if (seq !== reelSelectSeq) return;

    metaEl.textContent = buildMetaText(!playUrl ? "Stream unavailable — tap Watch Full" : "");

    if (videoEl && playUrl) {
      if (videoEl.getAttribute("src") !== playUrl) {
        videoEl.src = playUrl;
        videoEl.load();
      }
      videoEl.play().catch(err => {
        if (seq !== reelSelectSeq || err?.name === "AbortError") return;
        isMuted = true;
        syncMuteUi();
        videoEl.play().catch(() => {});
      });
    }
  }

  function renderQueue() {
    if (!queueEl) return;
    queueEl.innerHTML = items.map((item, idx) => {
      const poster = safeUrl(item.poster || item.previewImage);
      const badge = item.reelType === "shorttv" ? "ShortTV" : "Trailer";
      const dur = formatDuration(item.durationSec);
      return `
        <button type="button" class="cv-reel-queue-card ${idx === activeIndex ? "active" : ""}" data-reel-idx="${idx}">
          <div class="cv-reel-queue-thumb">
            ${poster ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(poster)}" alt="${esc(item.title || "")}">` : `<span>▶</span>`}
            <span class="cv-reel-queue-tag">${esc(badge)}</span>
            ${dur ? `<span class="cv-reel-queue-dur tabular-nums">${esc(dur)}</span>` : ""}
          </div>
          <div class="cv-reel-queue-copy">
            <b>${esc(item.title || "Untitled")}</b>
            <span>${esc([item.year, item.genre].filter(Boolean).join(" · ") || "MovieStream BD")}</span>
          </div>
        </button>
      `;
    }).join("");
  }

  async function fetchReels({ append = false } = {}) {
    if (!append) {
      currentPage = 1;
      statusEl.hidden = false;
      statusEl.textContent = "Loading HD trailer reels & ShortTV…";
    } else {
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = "Loading…";
    }

    try {
      let data = null;
      if (!append && currentPage === 1 && activeType === "all" && activeLang === "en" && window.__cvReelsPreload) {
        const pre = window.__cvReelsPreload;
        window.__cvReelsPreload = null;
        data = await pre.catch(() => null);
      }
      if (!data) {
        const qs = new URLSearchParams({
          type: activeType,
          page: String(currentPage),
          lang: activeLang
        });
        const r = await fetch(`/api/movie-api/reels?${qs.toString()}`, { headers: { Accept: "application/json" } });
        data = await r.json();
        if (!r.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${r.status}`);
      }

      const incoming = (Array.isArray(data?.items) ? data.items : []).filter(
        x => x && (x.playUrl || x.videoUrl || x.directVideoUrl || x.path || x.subjectId)
      );
      if (!append) {
        items = incoming;
      } else {
        const seen = new Set(items.map(x => String(x.id || x.playUrl || x.title)));
        for (const it of incoming) {
          const k = String(it.id || it.playUrl || it.title);
          if (!seen.has(k)) {
            seen.add(k);
            items.push(it);
          }
        }
      }

      hasMore = Boolean(data?.hasMore || incoming.length >= 8);
      if (loadMoreBtn) {
        loadMoreBtn.hidden = !hasMore;
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = "Load More Reels";
      }

      if (!items.length) {
        shellEl.hidden = true;
        statusEl.hidden = false;
        statusEl.textContent = "No reels found for this filter right now.";
        return;
      }

      statusEl.hidden = true;
      shellEl.hidden = false;
      renderQueue();

      if (!append) {
        let initialIdx = 0;
        if (requestedId) {
          const hit = items.findIndex(x => String(x.id || x.subjectId || "") === requestedId);
          if (hit >= 0) initialIdx = hit;
          requestedId = "";
        }
        selectReel(initialIdx);
      }
    } catch (err) {
      if (!append) {
        shellEl.hidden = true;
        statusEl.hidden = false;
        statusEl.textContent = `Could not load Reels: ${err?.message || "Network error"}`;
      } else if (loadMoreBtn) {
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = "Load More Reels";
      }
    }
  }

  function setActiveType(type) {
    activeType = type;
    $$("[data-reel-type]").forEach(btn => {
      const isAct = btn.dataset.reelType === type;
      btn.classList.toggle("active", isAct);
      btn.setAttribute("aria-selected", isAct ? "true" : "false");
    });
    fetchReels({ append: false });
  }

  setActiveType(activeType);

  $$("[data-reel-type]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.reelType !== activeType) {
        setActiveType(btn.dataset.reelType);
      }
    });
  });

  langSelect?.addEventListener("change", () => {
    activeLang = langSelect.value || "en";
    try { localStorage.setItem("cv_api_lang_v1", activeLang); } catch {}
    fetchReels({ append: false });
  });

  queueEl?.addEventListener("click", e => {
    const card = e.target.closest("[data-reel-idx]");
    if (card) selectReel(Number(card.dataset.reelIdx) || 0);
  });

  prevBtn?.addEventListener("click", () => selectReel(activeIndex - 1));
  nextBtn?.addEventListener("click", async () => {
    if (activeIndex < items.length - 1) {
      selectReel(activeIndex + 1);
    } else if (hasMore) {
      currentPage += 1;
      await fetchReels({ append: true });
      if (activeIndex < items.length - 1) selectReel(activeIndex + 1);
    }
  });

  muteBtn?.addEventListener("click", () => {
    isMuted = !isMuted;
    syncMuteUi();
  });

  videoEl?.addEventListener("click", () => {
    if (videoEl.paused) videoEl.play().catch(() => {});
    else videoEl.pause();
  });

  videoEl?.addEventListener("error", () => {
    const item = items[activeIndex];
    if (item?.directVideoUrl && videoEl.src !== item.directVideoUrl && !videoEl.dataset.triedDirect) {
      videoEl.dataset.triedDirect = "1";
      videoEl.src = item.directVideoUrl;
      videoEl.load();
      videoEl.play().catch(() => {});
    }
  });

  loadMoreBtn?.addEventListener("click", () => {
    currentPage += 1;
    fetchReels({ append: true });
  });

  $("#reelsRefreshBtn")?.addEventListener("click", () => fetchReels({ append: false }));

  // Vertical swipe support on mobile touch devices
  let touchStartY = 0;
  playerWrap?.addEventListener("touchstart", e => {
    if (e.touches?.[0]) touchStartY = e.touches[0].clientY;
  }, { passive: true });
  playerWrap?.addEventListener("touchend", e => {
    if (!e.changedTouches?.[0] || !touchStartY) return;
    const dy = e.changedTouches[0].clientY - touchStartY;
    touchStartY = 0;
    if (Math.abs(dy) < 55) return;
    if (dy < 0 && activeIndex < items.length - 1) selectReel(activeIndex + 1);
    else if (dy > 0 && activeIndex > 0) selectReel(activeIndex - 1);
  }, { passive: true });

  document.addEventListener("keydown", e => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (activeIndex < items.length - 1) selectReel(activeIndex + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (activeIndex > 0) selectReel(activeIndex - 1);
    } else if (e.key.toLowerCase() === "m") {
      isMuted = !isMuted;
      syncMuteUi();
    }
  });
})();

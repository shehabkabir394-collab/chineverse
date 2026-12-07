(() => {
  "use strict";
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fetchTimed = (url, opts = {}, timeoutMs = 10000) => {
    if (opts?.signal || typeof AbortController === "undefined") return fetch(url, opts);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    return fetch(url, { ...opts, signal: ac.signal }).finally(() => clearTimeout(timer));
  };
  const imageValue = value => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return imageValue(value[0]);
    if (value && typeof value === "object") return imageValue(value.url || value.src || value.imageUrl || value.image_url || value.original || value.large || value.medium || value.path);
    return "";
  };
  const posterOf = item => imageValue(item?.poster || item?.posterUrl || item?.poster_url || item?.previewImage || item?.preview_image || item?.bannerImage || item?.banner_image || item?.cover || item?.coverUrl || item?.coverImage || item?.image || item?.imageUrl || item?.image_url || item?.thumbnail || item?.thumbnailUrl || item?.thumbnail_url || item?.pic || item?.img || item?.rawPoster);
  const rawPosterOf = item => {
    const u = imageValue(item?.rawPoster);
    return /^(?:https?:\/\/|\/\/|\/api\/)/i.test(String(u || "")) ? String(u) : "";
  };
  const safeImg = u => (/^(?:https?:\/\/|\/\/|\/api\/)/i.test(String(u || "")) ? String(u) : "");
  const posterImgAttrs = (poster, rawPoster, alt, eager = false, highPriority = false) => {
    const fbAttr = rawPoster && rawPoster !== poster ? ` data-fallback-src="${esc(rawPoster)}"` : "";
    const loadAttr = eager ? `loading="eager"` : `loading="lazy"`;
    const prioAttr = highPriority ? ` fetchpriority="high"` : "";
    return `${loadAttr}${prioAttr} decoding="async" referrerpolicy="no-referrer" src="${esc(poster)}"${fbAttr} alt="${esc(alt)}" data-poster-img="1"`;
  };
  const isNigerian = (item, sectionTitle = "") => {
    const sec = String(sectionTitle || "").trim();
    if (sec && (/\b(?:nollywood|must-watch\s*black\s*shows?|black\s*cinema|black\s*shows?|nigeria|nigerian|ghana)\b|bet\+/i.test(sec))) return true;
    if (!item || typeof item !== "object") return false;
    const country = String(item.country || item.countryName || "").trim();
    if (/\b(?:nigeria|nollywood|ghana)\b/i.test(country)) return true;
    const title = String(item.title || "").trim();
    const hay = `${title} ${item.language || ""} ${item.genre || ""} ${item.platform || ""} ${country} ${item.description || item.storyline || ""}`;
    if (/\b(?:nollywood|nigeria|nigerian|yoruba|igbo|hausa|naija|lagos|abuja|ekiti|enugu|anambra|ibadan|ogun|kano|odunlade|funke\s+akindele|iyabo\s+ojo|osita\s+iheme|chinedu\s+ikedieze|pete\s+edochie|ramsey\s+nouah|genevieve\s+nnaji|omoni\s+oboli|destiny\s+etiko|yul\s+edochie|zubby\s+michael|frederick\s+leonard|maurice\s+sam|ruth\s+kadiri|akotagiri|jagun\s+jagun|anik[uo]lapo|omo\s+ghetto|king\s+of\s+boys)\b/i.test(hay)) return true;
    if (/^(?:akotagiri|save\s+my\s+life\s*2|the\s+wrong\s+boyfriend|love\s+is\s+blind|husband\s+on\s+lease|his\s+unloved\s+wife|unbreakable\s+bonds)$/i.test(title) && !/\b(?:india|korean|japan|china|bangla|hindi|united\s+states|uk|turkey)\b/i.test(`${country} ${item.language || ""}`)) return true;
    return false;
  };
  const isBdOrIndia = item => {
    if (!item || typeof item !== "object") return false;
    if (item._hindiCatalog === true || item.isHindiDubbed === true) return true;
    const country = String(item.country || item.countryName || "").trim();
    if (/\b(?:bangladesh|india)\b/i.test(country)) return true;
    const lang = String(item.language || item.audioLanguage || "").trim();
    if (/\b(?:bangla|bengali|hindi|tamil|telugu|malayalam|kannada|punjabi|marathi|gujarati|bhojpuri)\b/i.test(lang)) return true;
    const hay = `${item.title || ""} ${item.genre || ""} ${item.platform || ""} ${item.typeBadge || ""} ${item.path || ""}`;
    return /\b(?:bangladesh|bangla|bengali|dhallywood|natok|chorki|hoichoi|bongo|toffee|deepto|bioscope|india|indian|bollywood|tollywood|kollywood|mollywood|sandalwood|hindi|dubbed|tamil|telugu|malayalam|kannada|punjabi|marathi|zee5|sonyliv|hotstar|jiohotstar|jiocinema|bachelor\s*point|borbaad|taandob|toofan|saiyaara|irumudi|indian\s+idol|sa\s+re\s+ga\s+ma\s+pa|dadagiri|gopal\s+bhar)\b/i.test(hay);
  };
  const isFilipinoOrPinoy = (item, sectionTitle = "") => {
    const sec = String(sectionTitle || "").trim();
    if (sec && /\b(?:filipino|tagalog|pinoy|philippines|vivamax)\b/i.test(sec)) return true;
    if (!item || typeof item !== "object") return false;
    const title = String(item.title || "").trim();
    const lang = String(item.language || item.audioLanguage || "").trim();
    if (item._hindiCatalog === true || item.isHindiDubbed === true || /\b(?:hindi|bangla|bengali|tamil|telugu|malayalam|kannada|urdu)\b/i.test(`${title} ${lang}`)) {
      return false;
    }
    const country = String(item.country || item.countryName || "").trim();
    if (/\b(?:philippines|pinoy)\b/i.test(country)) return true;
    if (/\b(?:filipino|tagalog|pinoy|cebuano|bisaya|ilokano)\b/i.test(lang)) return true;
    const hay = `${title} ${item.genre || ""} ${item.platform || ""} ${item.description || item.storyline || ""}`;
    return /\b(?:vivamax|vmx|pinoy|tagalog|tatlong\s+tatay|pakitong|isa,?\s*dalawa,?\s*takbo|milyonaryong\s+mini|divino:\s*the\s*blessed\s*man|batang\s+quiapo)\b/i.test(hay);
  };
  const isUpcomingUnreleased = item => {
    if (!item || typeof item !== "object") return false;
    const endToday = getEndOfTodayMs();
    const currentYear = new Date(Date.now() + 6 * 3600 * 1000).getUTCFullYear();
    const rawDate = String(item.releaseDate || item.appointmentDate || "").trim();
    let hasPastReleaseDate = false;
    if (rawDate) {
      const ts = Date.parse(rawDate);
      if (Number.isFinite(ts) && ts > 0) {
        if (ts > endToday + 2 * 86400 * 1000) return true;
        if (ts > endToday && item.hasResource !== true) return true;
        if (ts <= endToday) hasPastReleaseDate = true;
      }
    }
    if (hasPastReleaseDate) return false;
    const yearNum = Number(String(item.year || "").match(/\b(19\d\d|20\d\d)\b/)?.[1] || 0);
    if (yearNum > currentYear) return true;
    if (yearNum > 0 && yearNum < currentYear && item.isUpcoming !== true) return false;
    if (item.isUpcoming === true) return true;
    const titleBadge = `${item.title || ""} ${item.typeBadge || ""}`;
    if (/\b(?:upcoming|coming\s*soon|unreleased)\b/i.test(titleBadge) && item.hasResource !== true) return true;
    return false;
  };

  const heroEl = $("#cvHeroSpotlight");
  const catSection = $("#cvCategorySection");
  const catGrid = $("#cvCategoryGrid");
  const sectionsRoot = $("#movieApiSections");
  const statusEl = $("#movieApiStatus");
  const platformEl = $("#cvPlatformsSection");
  const liveSportsEl = $("#cvLiveSportsSection");
  const reelsEl = $("#cvReelsSection");
  const updates24hEl = $("#cvUpdates24hSection");
  const homeLangSelect = $("#cvHomeLangSelect");
  const moreDropdown = $("#cvMoreDropdown");

  const WATCHLIST_KEY = "cv_watchlist_v1";
  const SPORTS_REMINDER_KEY = "cv_sports_reminders_v1";
  const HOME_CACHE_KEY = "cv_home_cache_v5";
  const API_LANG_KEY = "cv_api_lang_v1";
  const HOME_CACHE_TTL_MS = 10 * 60 * 1000;

  function getApiLang() {
    try {
      const v = String(localStorage.getItem(API_LANG_KEY) || "en").trim().toLowerCase();
      return ["en", "bn", "hi", "ar", "fr", "id", "ur"].includes(v) ? v : "en";
    } catch {
      return "en";
    }
  }
  function setApiLang(lang) {
    const clean = ["en", "bn", "hi", "ar", "fr", "id", "ur"].includes(String(lang || "").toLowerCase())
      ? String(lang).toLowerCase()
      : "en";
    try { localStorage.setItem(API_LANG_KEY, clean); } catch {}
    if (homeLangSelect && homeLangSelect.value !== clean) homeLangSelect.value = clean;
    window.dispatchEvent(new CustomEvent("cv:lang-change", { detail: { lang: clean } }));
    return clean;
  }
  try {
    localStorage.removeItem("cv_home_cache_v3");
    localStorage.removeItem("cv_home_cache_v4");
  } catch {}

  const EXPLORE_CATEGORIES = [
    { icon: "🇧🇩", title: "Bangla", bnLabel: "বাংলা মুভি", href: "catalog.html?category=%2Flanguage%2Fbangla" },
    { icon: "🎙️", title: "Bangla Dubbed", bnLabel: "বাংলা ডাবড", href: "catalog.html?category=%2Flanguage%2Fbangla-dubbed" },
    { icon: "🎧", title: "Dual Audio", bnLabel: "ডুয়াল অডিও", href: "catalog.html?category=%2Flanguage%2Fdual-audio" },
    { icon: "🎤", title: "Hindi Dubbed", bnLabel: "হিন্দি ডাবড", href: "catalog.html?category=%2Flanguage%2Fhindi-dubbed" },
    { icon: "🎬", title: "Bollywood", bnLabel: "বলিউড", href: "catalog.html?category=%2Fbollywood" },
    { icon: "🎥", title: "Hollywood", bnLabel: "হলিউড", href: "catalog.html?category=%2Flanguage%2Fenglish" },
    { icon: "🌏", title: "South Indian", bnLabel: "সাউথ ইন্ডিয়ান", href: "catalog.html?category=%2FsouthIndian" },
    { icon: "🇰🇷", title: "K-Drama", bnLabel: "কে-ড্রামা", href: "catalog.html?category=%2Flanguage%2Fkorean" },
    { icon: "🇨🇳", title: "C-Drama", bnLabel: "সি-ড্রামা", href: "catalog.html?category=%2Flanguage%2Fchinese" },
    { icon: "🇯🇵", title: "J-Drama", bnLabel: "জে-ড্রামা", href: "catalog.html?category=%2Flanguage%2Fjapanese-drama" },
    { icon: "🍥", title: "Anime", bnLabel: "এনিমে", href: "catalog.html?category=%2Fanime" },
    { icon: "🎨", title: "Animation", bnLabel: "অ্যানিমেশন", href: "catalog.html?category=%2Fgenre%2Fanimation" },
    { icon: "🤼", title: "WWE", bnLabel: "ডব্লিউডব্লিউই", href: "catalog.html?category=%2Fcategory%2Fwwe" },
    { icon: "🛡️", title: "MCU", bnLabel: "মার্ভেল", href: "catalog.html?category=%2Fcollection%2Fmcu-marvel-cinematic-universe" },
    { icon: "🦇", title: "DC Universe", bnLabel: "ডিসি", href: "catalog.html?category=%2Fcollection%2Fdc-universe-dceu-dcu" },
    { icon: "👻", title: "Horror", bnLabel: "হরর", href: "catalog.html?category=%2Fgenre%2Fhorror" }
  ];

  const BN_CATEGORY_LABELS = {
    "/type/movies": "মুভি",
    "/type/series": "ওয়েব সিরিজ",
    "/language/bangla": "বাংলা",
    "/language/bangla-dubbed": "বাংলা ডাবড",
    "/language/dual-audio": "ডুয়াল অডিও",
    "/language/hindi-dubbed": "হিন্দি ডাবড",
    "/language/hindi-dubbed-series": "হিন্দি ডাবড সিরিজ",
    "/bollywood": "বলিউড",
    "/language/english": "হলিউড",
    "/southindian": "সাউথ ইন্ডিয়ান",
    "/language/tamil": "তামিল",
    "/language/telugu": "তেলেগু",
    "/language/malayalam": "মালায়ালাম",
    "/language/kannada": "কন্নড়",
    "/language/punjabi": "পাঞ্জাবি",
    "/language/korean": "কে-ড্রামা",
    "/language/chinese": "সি-ড্রামা",
    "/language/japanese-drama": "জে-ড্রামা",
    "/language/turkish": "টার্কিশ ড্রামা",
    "/indian-series": "ভারতীয় সিরিজ",
    "/bengali-series": "বাংলা সিরিজ",
    "/anime": "এনিমে",
    "/genre/animation": "অ্যানিমেশন",
    "/genre/horror": "হরর",
    "/genre/action": "অ্যাকশন",
    "/genre/thriller": "থ্রিলার",
    "/genre/romance": "রোমান্স",
    "/genre/comedy": "কমেডি",
    "/genre/sci-fi": "সাই-ফাই",
    "/category/wwe": "রেসলিং",
    "/collection/mcu-marvel-cinematic-universe": "মার্ভেল",
    "/collection/dc-universe-dceu-dcu": "ডিসি",
    "/top-rated": "টপ রেটেড",
    "/top10": "টপ ১০",
    "/mostwatch/7d": "ট্রেন্ডিং"
  };

  function getBnCatLabel(catPath, fallbackLabel) {
    const key = String(catPath || "").trim().toLowerCase();
    if (BN_CATEGORY_LABELS[key]) return BN_CATEGORY_LABELS[key];
    const lbl = String(fallbackLabel || "").toLowerCase();
    if (/action/i.test(lbl)) return "অ্যাকশন";
    if (/thriller|mystery/i.test(lbl)) return "থ্রিলার";
    if (/horror/i.test(lbl)) return "হরর";
    if (/comedy/i.test(lbl)) return "কমেডি";
    if (/romance/i.test(lbl)) return "রোমান্স";
    if (/drama/i.test(lbl)) return "ড্রামা";
    if (/crime/i.test(lbl)) return "ক্রাইম";
    if (/sci-?fi|fantasy/i.test(lbl)) return "ফ্যান্টাসি";
    return "";
  }

  const PLATFORMS = [
    { name: "Chorki", short: "CH", logo: "https://www.google.com/s2/favicons?domain=chorki.com&sz=128" },
    { name: "Bongo", short: "BG", logo: "https://www.google.com/s2/favicons?domain=bongobd.com&sz=128" },
    { name: "Hoichoi", short: "H", logo: "https://www.google.com/s2/favicons?domain=hoichoi.tv&sz=128" },
    { name: "Zee5", short: "Z5", logo: "https://www.google.com/s2/favicons?domain=zee5.com&sz=128" },
    { name: "Netflix", short: "N", logo: "https://www.google.com/s2/favicons?domain=netflix.com&sz=128" },
    { name: "Prime Video", short: "PV", logo: "https://www.google.com/s2/favicons?domain=primevideo.com&sz=128" },
    { name: "Disney+", short: "D+", logo: "https://www.google.com/s2/favicons?domain=disneyplus.com&sz=128" },
    { name: "Apple TV+", short: "TV+", logo: "https://www.google.com/s2/favicons?domain=tv.apple.com&sz=128" },
    { name: "Max", short: "MAX", logo: "https://www.google.com/s2/favicons?domain=max.com&sz=128" },
    { name: "Crunchyroll", short: "CR", logo: "https://www.google.com/s2/favicons?domain=crunchyroll.com&sz=128" },
    { name: "Viu", short: "Viu", logo: "https://www.google.com/s2/favicons?domain=viu.com&sz=128" },
    { name: "Hulu", short: "hulu", logo: "https://www.google.com/s2/favicons?domain=hulu.com&sz=128" }
  ];

  const stripCatBrand = s => String(s || "")
    .replace(/\bmovie\s*(?:stream|link)\s*bd\b(?:\.com|\.at)?/gi, "")
    .replace(/\s*[—–\-|:]+\s*$/g, "")
    .replace(/^\s*[—–\-|:]+\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const getEndOfTodayMs = () => {
    const bdt = new Date(Date.now() + 6 * 3600 * 1000);
    return Date.UTC(bdt.getUTCFullYear(), bdt.getUTCMonth(), bdt.getUTCDate(), 23, 59, 59, 999) - 6 * 3600 * 1000;
  };

  const parseFlexibleDateMs = raw => {
    if (raw == null || raw === "") return 0;
    if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? (raw < 1e12 ? raw * 1000 : raw) : 0;
    const s = String(raw).trim();
    if (!s) return 0;
    if (/^\d{9,16}$/.test(s)) {
      const n = Number(s);
      return n < 1e12 ? n * 1000 : n;
    }
    const lower = s.toLowerCase();
    const now = Date.now();
    if (/\b(?:just now|now|today)\b/.test(lower)) return now;
    if (/\byesterday\b/.test(lower)) return now - 86400 * 1000;
    const ago = /(\d+)\s*(sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|years?)\s*ago/i.exec(lower);
    if (ago) {
      const n = Number(ago[1]) || 1;
      const u = ago[2].toLowerCase();
      const mult = u.startsWith("sec") ? 1000
        : u.startsWith("min") ? 60 * 1000
        : u.startsWith("h") ? 3600 * 1000
        : u.startsWith("d") ? 86400 * 1000
        : u.startsWith("w") ? 7 * 86400 * 1000
        : u.startsWith("mo") ? 30 * 86400 * 1000
        : 365 * 86400 * 1000;
      return Math.max(1, now - n * mult);
    }
    const t = Date.parse(s);
    return Number.isFinite(t) && t > 0 ? t : 0;
  };

  const releaseTime = item => {
    const nowLimit = getEndOfTodayMs();
    let bestUpload = 0;
    for (const raw of [item?.uploadedAtMs, item?.uploadTimestamp, item?.uploadTime, item?.updatedAt, item?.createdAt]) {
      const t = parseFlexibleDateMs(raw);
      if (t > 0 && t <= nowLimit) bestUpload = Math.max(bestUpload, t);
    }
    let bestRelease = 0;
    for (const raw of [item?.releaseDate, item?.appointmentDate, item?.year && /^\d{4}$/.test(String(item.year)) ? `${item.year}-01-01` : ""]) {
      const t = parseFlexibleDateMs(raw);
      if (t > 0) {
        bestRelease = t;
        break;
      }
    }
    if (bestUpload > 0 && bestRelease > nowLimit) return bestUpload;
    return Math.max(bestUpload, bestRelease);
  };

  const sortNewestFirst = list => {
    const futureCutoff = getEndOfTodayMs();
    return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
      const ta = releaseTime(a);
      const tb = releaseTime(b);
      const aFuture = ta > futureCutoff;
      const bFuture = tb > futureCutoff;
      if (aFuture !== bFuture) return aFuture ? 1 : -1;
      if (aFuture && bFuture) return ta - tb;
      if (tb !== ta) return tb - ta;
      return 0;
    });
  };

  let homeData = null;
  let sportsChannels = [];
  let spotlightSlides = [];
  let spotlightTimer = 0;
  let resumeSpotlightFn = null;
  let lastRenderedHeroSlot = -1;
  let detailsModalSeq = 0;
  let isHomeView = true;
  let deferredShelfRaf = 0;
  let shelfObserver = null;
  let shelfAppendTimer = 0;

  const HERO_ROTATION_INTERVAL_MS = 8 * 60 * 60 * 1000;
  const getHeroRotationSlot = (nowMs = Date.now()) => {
    const bdOffsetMs = 6 * 3600 * 1000;
    return Math.floor((nowMs + bdOffsetMs) / HERO_ROTATION_INTERVAL_MS);
  };
  const heroItemIdentityKey = item => {
    if (!item || typeof item !== "object") return "";
    const p = String(item.path || "").trim();
    if (p) return p;
    const sid = String(item.subjectId || item.id || "").trim();
    if (sid) return `id:${sid}`;
    return String(item.title || "").trim().toLowerCase().replace(/\s*\[[^\]]*\]/g, "").replace(/\s+/g, " ");
  };
  const interleaveHeroPools = (buckets = [], maxPool = 48) => {
    const safeBuckets = buckets.map(b => (Array.isArray(b) ? b : []));
    const cursors = safeBuckets.map(() => 0);
    const seen = new Set();
    const out = [];
    while (out.length < maxPool) {
      let added = false;
      for (let i = 0; i < safeBuckets.length && out.length < maxPool; i++) {
        const bucket = safeBuckets[i];
        while (cursors[i] < bucket.length) {
          const item = bucket[cursors[i]++];
          const k = heroItemIdentityKey(item);
          if (!k || seen.has(k)) continue;
          seen.add(k);
          out.push(item);
          added = true;
          break;
        }
      }
      if (!added) break;
    }
    return out;
  };
  const seededShuffleHero = (arr, seed) => {
    const copy = [...arr];
    let state = (Number(seed) >>> 0) || 1;
    const nextRand = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  };
  const selectHeroBannersForSlot = (candidates = [], slot = getHeroRotationSlot(), count = 8) => {
    const safeCount = Math.max(1, Math.floor(Number(count) || 8));
    const safeSlot = Math.max(0, Math.floor(Number(slot) || 0));
    const seen = new Set();
    const pool = [];
    for (const item of Array.isArray(candidates) ? candidates : []) {
      const k = heroItemIdentityKey(item);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      pool.push(item);
      if (pool.length >= 64) break;
    }
    if (!pool.length) return [];
    if (pool.length <= safeCount) {
      const shift = safeSlot % pool.length;
      return [...pool.slice(shift), ...pool.slice(0, shift)];
    }
    const batchCount = Math.max(1, Math.floor(pool.length / safeCount));
    const cycle = Math.floor(safeSlot / batchCount);
    const batchIdx = safeSlot % batchCount;
    if (batchCount < 2) {
      const start = (safeSlot * safeCount) % pool.length;
      return [...pool.slice(start), ...pool.slice(0, start)].slice(0, safeCount);
    }
    if (batchCount === 2) {
      let prevKeys = new Set();
      let b0 = [];
      let b1 = [];
      for (let c = Math.max(0, cycle - 2); c <= cycle; c++) {
        const s = seededShuffleHero(pool, (c + 1) * 2654435761);
        b0 = s.filter(x => !prevKeys.has(heroItemIdentityKey(x))).slice(0, safeCount);
        const b0Keys = new Set(b0.map(heroItemIdentityKey));
        b1 = s.filter(x => !b0Keys.has(heroItemIdentityKey(x))).slice(0, safeCount);
        prevKeys = new Set(b1.map(heroItemIdentityKey));
      }
      return batchIdx === 0 ? b0 : b1;
    }
    const shuffled = seededShuffleHero(pool, (cycle + 1) * 2654435761);
    const restCount = (batchCount - 1) * safeCount;
    const lastBatch = shuffled.slice(restCount, restCount + safeCount);
    if (batchIdx === batchCount - 1) return lastBatch;
    const rest = shuffled.slice(0, restCount);
    if (cycle === 0) return rest.slice(batchIdx * safeCount, batchIdx * safeCount + safeCount);
    const prevShuffled = seededShuffleHero(pool, cycle * 2654435761);
    const prevLastKeys = new Set(prevShuffled.slice(restCount, restCount + safeCount).map(heroItemIdentityKey));
    const head = [];
    const tail = [];
    for (const item of rest) {
      if (prevLastKeys.has(heroItemIdentityKey(item))) tail.push(item);
      else head.push(item);
    }
    return [...head, ...tail].slice(batchIdx * safeCount, batchIdx * safeCount + safeCount);
  };

  function showToast(msg) {
    document.querySelector(".cv-toast")?.remove();
    const t = document.createElement("div");
    t.className = "cv-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  function loadJsonList(key) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveJsonList(key, arr) {
    try {
      localStorage.setItem(key, JSON.stringify(arr));
    } catch {}
  }

  function isInWatchlist(path) {
    if (!path) return false;
    return loadJsonList(WATCHLIST_KEY).some(x => x && x.path === path);
  }

  function toggleWatchlist(item) {
    const path = String(item?.path || "");
    if (!path) {
      showToast("Watchlist unavailable for this item");
      return false;
    }
    const list = loadJsonList(WATCHLIST_KEY);
    const exists = list.some(x => x && x.path === path);
    if (exists) {
      saveJsonList(WATCHLIST_KEY, list.filter(x => x && x.path !== path));
      showToast("Removed from My List");
      return false;
    }
    const entry = {
      path,
      title: String(item.title || "Untitled"),
      poster: safeImg(posterOf(item)),
      typeBadge: String(item.typeBadge || item.quality || ""),
      rating: item.rating || "",
      folder: "watchLater",
      savedAt: Date.now()
    };
    saveJsonList(WATCHLIST_KEY, [entry, ...list].slice(0, 100));
    showToast("Saved to My List");
    return true;
  }

  function getSportsReminders() {
    return new Set(loadJsonList(SPORTS_REMINDER_KEY).map(String));
  }

  function toggleSportsReminder(key, matchName) {
    const set = getSportsReminders();
    let added = false;
    if (set.has(key)) {
      set.delete(key);
      showToast(`Reminder removed for ${matchName}`);
    } else {
      set.add(key);
      added = true;
      showToast(`Notification set for ${matchName}`);
    }
    saveJsonList(SPORTS_REMINDER_KEY, [...set].slice(0, 60));
    return added;
  }

  function initialsOf(name) {
    const words = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "SP";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  function formatMatchTime(ch) {
    const desc = String(ch?.timeDesc || "").trim();
    if (desc) return desc;
    const rawTs = Number(ch?.startTime || 0);
    if (rawTs > 0) {
      const ms = rawTs < 1e12 ? rawTs * 1000 : rawTs;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) {
        try {
          return new Intl.DateTimeFormat("en-US", {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false
          }).format(d);
        } catch {}
      }
    }
    return ch?.live ? "LIVE NOW" : ch?.quality || "Upcoming";
  }

  function parseMatchTeams(ch) {
    let t1 = String(ch?.team1?.name || ch?.team1Name || "").trim();
    let t2 = String(ch?.team2?.name || ch?.team2Name || "").trim();
    if (!t1 || !t2) {
      const rawName = String(ch?.name || ch?.title || "").replace(/\([^)]*\)$/, "").trim();
      const parts = rawName.split(/\s+vs\.?\s+/i);
      t1 = t1 || parts[0] || "Team A";
      t2 = t2 || parts[1] || "Team B";
    }
    return { t1, t2 };
  }

  let sportsFeedLoading = true;
  let sportsFeedFailed = false;

  function renderLiveSportsSection() {
    if (!liveSportsEl) return;
    if (!isHomeView) {
      liveSportsEl.hidden = true;
      return;
    }
    liveSportsEl.hidden = false;
    if (!sportsChannels.length) {
      liveSportsEl.innerHTML = `
        <div class="cv-section-header">
          <div class="cv-section-title-group">
            <h2 class="cv-section-title">Live Sports</h2>
          </div>
          <a class="cv-more-link" href="sports.html">All ›</a>
        </div>
        <div class="cv-live-sports-row">
          <article class="cv-match-card is-live" style="flex:1 1 100%;max-width:560px">
            <div class="cv-match-league">
              <span class="cv-match-dot live" aria-hidden="true"></span>
              <span class="cv-match-league-name">${sportsFeedLoading ? "Checking Live Matches…" : "Live Cricket, Football & Sports"}</span>
            </div>
            <p style="margin:0;font-size:13px;color:var(--cv-text-muted);text-align:center">
              ${sportsFeedLoading ? "লাইভ ম্যাচ লোড হচ্ছে…" : (sportsFeedFailed ? "ম্যাচ তালিকা লোড করা যায়নি — আবার চেষ্টা করুন।" : "এই মুহূর্তে কোনো ফিচার্ড ম্যাচ দেখাচ্ছে না, Live Sports পেজে সব চ্যানেল দেখুন।")}
            </p>
            <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
              <a class="cv-match-btn cv-match-btn-live" href="sports.html" style="flex:1 1 160px">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                <span>Open Live Sports</span>
              </a>
              <button type="button" id="cvHomeSportsRetryBtn" class="cv-match-btn" style="flex:0 0 auto;padding:0 14px">↻ Refresh</button>
            </div>
          </article>
        </div>
      `;
      liveSportsEl.querySelector("#cvHomeSportsRetryBtn")?.addEventListener("click", () => {
        sportsFeedLoading = true;
        sportsFeedFailed = false;
        renderLiveSportsSection();
        loadSportsPreview(0, true);
      });
      return;
    }
    const reminders = getSportsReminders();
    const visible = sportsChannels.slice(0, 12);
    liveSportsEl.innerHTML = `
      <div class="cv-section-header">
        <div class="cv-section-title-group">
          <h2 class="cv-section-title">Live Sports</h2>
        </div>
        <a class="cv-more-link" href="sports.html">All ›</a>
      </div>
      <div class="cv-live-sports-row" role="list" aria-label="Live and upcoming sports matches">
        ${visible.map(ch => {
          const { t1, t2 } = parseMatchTeams(ch);
          const matchKey = String(ch.id || `${t1}-${t2}`).trim();
          const matchHref = `sports.html?match=${encodeURIComponent(matchKey)}`;
          const league = String(ch.league || ch.leagueName || ch.sport || ch.sportType || ch.category || "Sports").trim();
          const rawS1 = ch.team1?.score ?? ch.team1Score;
          const rawS2 = ch.team2?.score ?? ch.team2Score;
          const s1 = rawS1 !== undefined && rawS1 !== null && rawS1 !== "" ? String(rawS1) : "";
          const s2 = rawS2 !== undefined && rawS2 !== null && rawS2 !== "" ? String(rawS2) : "";
          const hasScore = s1 !== "" && s2 !== "";
          const centerScore = hasScore ? `${s1} - ${s2}` : "VS";
          const timeText = formatMatchTime(ch);
          const logo1 = safeImg(ch.team1?.avatar || ch.team1Logo || ch.logo);
          const logo2 = safeImg(ch.team2?.avatar || ch.team2Logo || ch.logo);
          const isLive = Boolean(ch.live);
          const isReminded = reminders.has(matchKey);

          const hasPlayableStream = Boolean(
            ch.streamUrl ||
            ch.playUrl ||
            ch.url ||
            ch.playPath ||
            (Array.isArray(ch.playSource) && ch.playSource.some(s => Boolean(typeof s === "string" ? s : (s?.url || s?.playUrl || s?.streamUrl || s?.path))))
          );

          const actionHtml = isLive && hasPlayableStream
            ? `<a class="cv-match-btn cv-match-btn-live" href="${esc(matchHref)}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                <span>Watch Live</span>
              </a>`
            : hasPlayableStream
              ? `<a class="cv-match-btn" href="${esc(matchHref)}">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                  <span>Open Match</span>
                </a>`
              : `<button type="button" class="cv-match-btn ${isReminded ? "active" : ""}" data-sports-remind="${esc(matchKey)}" data-sports-name="${esc(`${t1} vs ${t2}`)}">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
                  <span>${isReminded ? "Notified" : "Notify Me"}</span>
                </button>`;

          return `
            <article class="cv-match-card ${isLive ? "is-live" : ""}" role="listitem">
              <div class="cv-match-league">
                <span class="cv-match-dot ${isLive ? "live" : ""}" aria-hidden="true"></span>
                <span class="cv-match-league-name">${esc(league)}</span>
              </div>
              <a class="cv-match-scoreboard" href="${esc(matchHref)}" aria-label="${esc(`${t1} vs ${t2}`)}">
                <div class="cv-match-team">
                  <div class="cv-match-crest">
                    ${logo1 ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(logo1)}" alt="${esc(t1)}" onerror="this.style.display='none';this.nextElementSibling.hidden=false"><span hidden>${esc(initialsOf(t1))}</span>` : `<span>${esc(initialsOf(t1))}</span>`}
                  </div>
                  <span class="cv-match-team-name">${esc(t1)}</span>
                </div>
                <div class="cv-match-center">
                  <b class="cv-match-score tabular-nums">${esc(centerScore)}</b>
                  <span class="cv-match-time tabular-nums">${esc(timeText)}</span>
                </div>
                <div class="cv-match-team">
                  <div class="cv-match-crest">
                    ${logo2 ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(logo2)}" alt="${esc(t2)}" onerror="this.style.display='none';this.nextElementSibling.hidden=false"><span hidden>${esc(initialsOf(t2))}</span>` : `<span>${esc(initialsOf(t2))}</span>`}
                  </div>
                  <span class="cv-match-team-name">${esc(t2)}</span>
                </div>
              </a>
              ${actionHtml}
            </article>
          `;
        }).join("")}
      </div>
    `;
  }

  function renderCategories() {
    if (!catGrid) return;
    const perSlide = 4;
    const slides = [];
    for (let i = 0; i < EXPLORE_CATEGORIES.length; i += perSlide) {
      slides.push(EXPLORE_CATEGORIES.slice(i, i + perSlide));
    }

    catGrid.innerHTML = slides
      .map(
        group => `<div class="cv-cat-slide">
          ${group
            .map(
              c => `<a class="cv-cat-card" href="${esc(c.href)}">
                <span class="cv-cat-emoji" aria-hidden="true">${c.icon}</span>
                <div class="cv-cat-copy">
                  <b>${esc(c.title)}</b>
                  ${c.bnLabel ? `<span>${esc(c.bnLabel)}</span>` : ""}
                </div>
                <span class="cv-cat-arrow" aria-hidden="true">›</span>
              </a>`
            )
            .join("")}
        </div>`
      )
      .join("");

    const dotsEl = $("#cvCategoryDots");
    const prevBtn = $("#cvCatPrev");
    const nextBtn = $("#cvCatNext");
    const totalSlides = slides.length;

    if (dotsEl) {
      dotsEl.innerHTML = slides
        .map((_, idx) => `<button type="button" class="cv-cat-dot ${idx === 0 ? "active" : ""}" data-cat-slide="${idx}" aria-label="Category page ${idx + 1}"></button>`)
        .join("");
    }

    const slideWidth = () => {
      const first = catGrid.querySelector(".cv-cat-slide");
      return (first ? first.getBoundingClientRect().width : catGrid.clientWidth) + 12;
    };

    const updateNavState = () => {
      const step = slideWidth();
      const idx = step > 0 ? Math.max(0, Math.min(totalSlides - 1, Math.round(catGrid.scrollLeft / step))) : 0;
      if (dotsEl) {
        dotsEl.querySelectorAll(".cv-cat-dot").forEach((dot, i) => dot.classList.toggle("active", i === idx));
      }
      if (prevBtn) prevBtn.disabled = idx <= 0;
      if (nextBtn) nextBtn.disabled = idx >= totalSlides - 1;
    };

    const goToSlide = idx => {
      const clamped = Math.max(0, Math.min(totalSlides - 1, idx));
      catGrid.scrollTo({ left: clamped * slideWidth(), behavior: "smooth" });
    };

    if (!catGrid.dataset.sliderBound) {
      catGrid.dataset.sliderBound = "1";
      let scrollRaf = 0;
      catGrid.addEventListener(
        "scroll",
        () => {
          if (scrollRaf) cancelAnimationFrame(scrollRaf);
          scrollRaf = requestAnimationFrame(updateNavState);
        },
        { passive: true }
      );
      prevBtn?.addEventListener("click", () => {
        const step = slideWidth();
        const cur = step > 0 ? Math.round(catGrid.scrollLeft / step) : 0;
        goToSlide(cur - 1);
      });
      nextBtn?.addEventListener("click", () => {
        const step = slideWidth();
        const cur = step > 0 ? Math.round(catGrid.scrollLeft / step) : 0;
        goToSlide(cur + 1);
      });
      dotsEl?.addEventListener("click", e => {
        const dot = e.target.closest("[data-cat-slide]");
        if (dot) goToSlide(Number(dot.dataset.catSlide) || 0);
      });
      window.addEventListener("resize", updateNavState, { passive: true });
    }
    updateNavState();
  }

  function renderMoreCategories(cats) {
    const list = Array.isArray(cats) ? cats : [];
    const seen = new Set();
    const deduped = [];
    for (const c of list) {
      const path = String(c?.path || "").trim();
      const rawLabel = String(c?.label || "").trim();
      const label = stripCatBrand(rawLabel) || rawLabel;
      if (!path || !label || seen.has(path)) continue;
      seen.add(path);
      deduped.push({ path, label, group: c.group || "Collections", icon: c.icon || "🎬" });
    }
    if (!deduped.length) return;

    const allCatsLink = $("#cvAllCategoriesLink");
    if (allCatsLink) allCatsLink.textContent = `All Categories (${deduped.length}) ›`;

    const dropBody = $("#cvMoreDropdownBody");
    if (!dropBody) return;
    const groupsOrder = ["Collections", "OTT Platforms", "Languages & Regions", "Genres"];
    const grouped = new Map();
    for (const c of deduped) {
      if (!grouped.has(c.group)) grouped.set(c.group, []);
      grouped.get(c.group).push(c);
    }
    const orderedGroups = [...new Set([...groupsOrder, ...grouped.keys()])].filter(g => grouped.has(g));
    dropBody.innerHTML = orderedGroups
      .map(groupName => {
        const items = grouped.get(groupName) || [];
        return `
          <div class="cv-more-group-label">${esc(groupName)} (${items.length})</div>
          <div class="cv-more-dropdown-grid">
            ${items
              .map(c => {
                const bn = getBnCatLabel(c.path, c.label);
                return `<a class="cv-more-item" role="menuitem" href="catalog.html?category=${encodeURIComponent(c.path)}"><span>${esc(c.icon)} ${esc(c.label)}</span>${bn ? `<span class="cv-more-bn">${esc(bn)}</span>` : ""}</a>`;
              })
              .join("")}
          </div>
        `;
      })
      .join("");
  }

  function renderPlatforms() {
    if (!platformEl) return;
    platformEl.hidden = false;
    platformEl.innerHTML = `
      <div class="cv-platform-logos-bar" role="list" aria-label="Streaming Platforms">
        ${PLATFORMS.map(
          p => `<a class="cv-platform-logo" role="listitem" href="platform.html?name=${encodeURIComponent(p.name)}" aria-label="${esc(p.name)}" title="${esc(p.name)}">
            <img loading="lazy" referrerpolicy="no-referrer" src="${esc(p.logo)}" alt="${esc(p.name)}" onerror="this.style.display='none';this.nextElementSibling.hidden=false">
            <span class="cv-platform-logo-fallback" hidden>${esc(p.short)}</span>
          </a>`
        ).join("")}
      </div>
    `;
  }

  function itemHref(item) {
    const title = String(item.title || "Untitled").trim();
    const path = String(item.path || "");
    return path
      ? `watch.html?path=${encodeURIComponent(path)}&title=${encodeURIComponent(title)}`
      : `catalog.html?q=${encodeURIComponent(title)}`;
  }

  function downloadHref(item) {
    const title = String(item.title || "Untitled").trim();
    const path = String(item.path || "");
    return path
      ? `download.html?path=${encodeURIComponent(path)}&title=${encodeURIComponent(title)}`
      : `catalog.html?q=${encodeURIComponent(title)}`;
  }

  function formatRuntime(dur) {
    const n = Number(dur || 0);
    if (!Number.isFinite(n) || n <= 0) return "";
    const mins = n > 300 ? Math.round(n / 60) : Math.round(n);
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }

  function closeSpotlightDetails() {
    const modal = $("#cvSpotlightDetailsModal");
    if (!modal) return;
    modal.remove();
    document.body.classList.remove("cv-modal-open");
    if (typeof resumeSpotlightFn === "function") resumeSpotlightFn();
  }

  function renderDetailsModalBody(modal, item, detail, isLoading) {
    const d = detail || item || {};
    const title = String(d.title || item.title || "Featured");
    const year = d.year || item.year || "";
    const poster = safeImg(posterOf(d) || posterOf(item));
    const rating = d.rating && Number(d.rating) > 0 ? `★ ${esc(d.rating)}` : "";
    const lang = String(d.language || item.language || "International").split("·")[0].trim();
    const runtime = formatRuntime(d.duration || item.duration);
    const quality = d.quality || item.quality || "HD";
    const country = d.country || item.country || "";
    const genres = String(d.genre || item.genre || "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 4).join(" · ");
    const epSummary = Number(d.totalEpisodes) > 1 ? `${d.totalEpisodes} Episodes` : (d.typeBadge || item.typeBadge || "Movie");
    const metaLine = [rating, year, runtime, epSummary, quality, lang, country].filter(Boolean).join(" · ");
    const storyline = String(d.description || item.description || "").trim();
    const dubs = Array.isArray(d.dubs) ? d.dubs.map(x => x.language || x.lanName).filter(Boolean) : [];
    const staff = Array.isArray(d.staff) ? d.staff.filter(st => st && st.name) : [];
    const inList = isInWatchlist(d.path || item.path);

    const bodyEl = modal.querySelector(".cv-details-dynamic");
    if (!bodyEl) return;

    bodyEl.innerHTML = `
      <div class="cv-details-hero">
        <div class="cv-details-poster">
          ${poster ? `<img referrerpolicy="no-referrer" src="${esc(poster)}"${rawPosterOf(d) || rawPosterOf(item) ? ` data-fallback-src="${esc(rawPosterOf(d) || rawPosterOf(item))}"` : ""} alt="${esc(title)}" data-poster-img="1"><div class="cv-card-fallback" hidden>${esc(title)}</div>` : `<div class="cv-card-fallback">${esc(title)}</div>`}
        </div>
        <div class="cv-details-head">
          <h2 id="cvDetailsTitle" class="cv-details-title">${esc(title)}</h2>
          ${metaLine ? `<p class="cv-details-meta tabular-nums">${esc(metaLine)}</p>` : ""}
          ${genres ? `<p class="cv-details-genres">${esc(genres)}</p>` : ""}
          ${dubs.length ? `<p class="cv-details-dubs"><b>Audio:</b> ${esc([...new Set(dubs)].join(", "))}</p>` : ""}
          <div class="cv-details-actions">
            <a class="cv-btn-blue-grad" href="${esc(itemHref(d))}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
              <span>Watch Now</span>
            </a>
            <a class="cv-btn-glass" href="${esc(downloadHref(d))}">Download</a>
            <button type="button" class="cv-btn-glass ${inList ? "active" : ""}" data-modal-watchlist>
              ${inList ? "✓ In My List" : "+ My List"}
            </button>
          </div>
        </div>
      </div>

      <div class="cv-details-section">
        <h3>Storyline</h3>
        <p class="cv-details-synopsis">
          ${storyline ? esc(storyline) : (isLoading ? "Loading storyline &amp; cast details…" : "Storyline details are not available for this title yet.")}
        </p>
      </div>

      <div class="cv-details-section">
        <h3>Cast &amp; Crew</h3>
        ${isLoading && !staff.length
          ? `<p class="cv-details-loading">Fetching cast &amp; crew…</p>`
          : staff.length
            ? `<div class="cv-details-cast-row">
                ${staff.slice(0, 16).map(st => {
                  const av = safeImg(st.avatarUrl);
                  return `<a class="cv-details-cast-card" href="catalog.html?q=${encodeURIComponent(st.name)}">
                    <div class="cv-details-cast-avatar">
                      ${av ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(av)}" alt="${esc(st.name)}" onerror="this.style.display='none';this.nextElementSibling.hidden=false"><span hidden>${esc(initialsOf(st.name))}</span>` : `<span>${esc(initialsOf(st.name))}</span>`}
                    </div>
                    <b>${esc(st.name)}</b>
                    <span>${esc(st.role || "Cast")}</span>
                  </a>`;
                }).join("")}
              </div>`
            : `<p class="cv-details-loading">Cast &amp; crew information unavailable.</p>`}
      </div>
    `;

    const wlBtn = bodyEl.querySelector("[data-modal-watchlist]");
    if (wlBtn) {
      wlBtn.onclick = () => {
        const saved = toggleWatchlist(d.path ? d : item);
        wlBtn.classList.toggle("active", saved);
        wlBtn.textContent = saved ? "✓ In My List" : "+ My List";
      };
    }
  }

  async function openSpotlightDetails(item) {
    if (!item) return;
    clearInterval(spotlightTimer);
    closeSpotlightDetails();

    const seq = ++detailsModalSeq;
    const modal = document.createElement("div");
    modal.id = "cvSpotlightDetailsModal";
    modal.className = "cv-details-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "cvDetailsTitle");
    modal.innerHTML = `
      <div class="cv-details-backdrop" data-close-details></div>
      <div class="cv-details-sheet">
        <button type="button" class="cv-details-close" data-close-details aria-label="Close details">×</button>
        <div class="cv-details-dynamic"></div>
      </div>
    `;

    document.body.appendChild(modal);
    document.body.classList.add("cv-modal-open");
    renderDetailsModalBody(modal, item, null, true);

    modal.addEventListener("click", e => {
      if (e.target.closest("[data-close-details]")) closeSpotlightDetails();
    });
    modal.querySelector(".cv-details-close")?.focus();

    if (!item.path && !item.title) {
      renderDetailsModalBody(modal, item, null, false);
      return;
    }

    try {
      const qs = new URLSearchParams();
      if (item.path) qs.set("path", item.path);
      if (item.title) qs.set("title", item.title);
      const r = await fetch(`/api/movie-api/details?${qs.toString()}`);
      const d = await r.json();
      if (seq !== detailsModalSeq || !document.body.contains(modal)) return;
      renderDetailsModalBody(modal, item, d?.ok ? d.detail : null, false);
    } catch {
      if (seq === detailsModalSeq && document.body.contains(modal)) {
        renderDetailsModalBody(modal, item, null, false);
      }
    }
  }

  function cardMarkup(item, eager = false, highPriority = false) {
    const title = String(item.title || "Untitled").trim();
    const poster = safeImg(posterOf(item));
    const rawPoster = rawPosterOf(item);
    const href = itemHref(item);
    const langTag = String(item.language || item.country || item.typeBadge || "").split("·")[0].trim();
    const rating = item.rating && Number(item.rating) > 0 ? `★ ${esc(item.rating)}` : "";
    const metaParts = [item.year, langTag || item.typeBadge, rating].filter(Boolean).join(" · ");

    return `
      <a class="cv-card" href="${esc(href)}">
        <div class="cv-card-thumb">
          ${poster
            ? `<img ${posterImgAttrs(poster, rawPoster, title, eager, highPriority)}><div class="cv-card-fallback" hidden>${esc(title)}</div>`
            : `<div class="cv-card-fallback">${esc(title)}</div>`}
          <div class="cv-card-hover-play" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          </div>
          ${item.quality ? `<span class="cv-card-quality">${esc(item.quality)}</span>` : ""}
        </div>
        <h3 class="cv-card-title">${esc(title)}</h3>
        ${metaParts ? `<span class="cv-card-sub tabular-nums">${metaParts}</span>` : ""}
      </a>
    `;
  }

  function upcomingPosterCardMarkup(item) {
    const title = String(item?.title || "Upcoming Release").trim();
    const poster = safeImg(posterOf(item));
    const rawPoster = rawPosterOf(item);
    return `
      <div class="cv-card cv-card-upcoming" aria-label="${esc(title)} (Coming Soon)" title="${esc(title)} — Coming Soon">
        <div class="cv-card-thumb">
          ${poster
            ? `<img ${posterImgAttrs(poster, rawPoster, title, false)}><div class="cv-card-fallback" hidden>${esc(title)}</div>`
            : `<div class="cv-card-fallback">${esc(title)}</div>`}
        </div>
      </div>
    `;
  }

  function cardTop10Markup(item, rank) {
    const title = String(item.title || "Untitled").trim();
    const poster = safeImg(posterOf(item));
    const rawPoster = rawPosterOf(item);
    const href = itemHref(item);
    const rating = item.rating && Number(item.rating) > 0 ? `★ ${esc(item.rating)}` : "";
    const metaParts = [item.year, item.typeBadge, rating].filter(Boolean).join(" · ");

    return `
      <a class="cv-card cv-card-top10" href="${esc(href)}">
        <div class="cv-top10-stage">
          <span class="cv-top10-rank tabular-nums" aria-hidden="true">${rank}</span>
          <div class="cv-card-thumb">
            ${poster
              ? `<img ${posterImgAttrs(poster, rawPoster, title, false)}><div class="cv-card-fallback" hidden>${esc(title)}</div>`
              : `<div class="cv-card-fallback">${esc(title)}</div>`}
            <div class="cv-card-hover-play" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
            </div>
          </div>
        </div>
        <h3 class="cv-card-title">${esc(title)}</h3>
        ${metaParts ? `<span class="cv-card-sub tabular-nums">${metaParts}</span>` : ""}
      </a>
    `;
  }

  const COLLECTION_POSTER_CACHE_KEY = "cv_collection_posters_v2";
  const COLLECTION_POSTER_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const hydratedCollectionCats = new Set();
  const inFlightCollectionHydration = new Set();

  const CURATED_COLLECTION_SPECS = [
    {
      title: "Marvel Universe (MCU)",
      bnTitle: "মার্ভেল সুপারহিরো কালেকশন",
      icon: "🦸",
      category: "/collection/mcu-marvel-cinematic-universe",
      match: x => /\b(?:avengers|spider-?man|iron\s*man|captain\s*america|thor|doctor\s*strange|guardians\s+of\s+the\s+galaxy|black\s*panther|deadpool|wolverine|marvel|ant-?man|loki|venom|punisher|daredevil|defenders|agent\s*carter|shang-?chi|eternals|hulk|black\s*widow|hawkeye|moon\s*knight|wandavision|fantastic\s*four|thunderbolts|x-?men)\b/i.test(`${x.title || ""}`),
      prefer: x => {
        const t = String(x.title || "");
        if (/\b(?:avengers|spider-?man|iron\s*man|deadpool|captain\s*america|thor|doctor\s*strange|black\s*panther|guardians|wolverine)\b/i.test(t)) return 3;
        if (/\b(?:punisher|daredevil|loki|venom|marvel|ant-?man|hulk|x-?men|fantastic\s*four)\b/i.test(t)) return 2;
        return 1;
      }
    },
    {
      title: "DC Universe",
      bnTitle: "ডিসি হিরো ও ডার্ক নাইট",
      icon: "🦇",
      category: "/collection/dc-universe-dceu-dcu",
      match: x => /\b(?:batman|dark\s*knight|superman|supergirl|joker|aquaman|the\s*flash|wonder\s*woman|justice\s*league|shazam|black\s*adam|suicide\s*squad|harley\s*quinn|peacemaker|blue\s*beetle|green\s*lantern|lanterns|clayface|penguin|gotham|man\s*of\s*steel|constantine|titans|dc\s+league)\b/i.test(`${x.title || ""}`),
      prefer: x => {
        const t = String(x.title || "");
        if (/\b(?:batman|dark\s*knight|superman|joker|justice\s*league|wonder\s*woman|aquaman)\b/i.test(t)) return 3;
        if (/\b(?:supergirl|flash|shazam|black\s*adam|lanterns|clayface|suicide\s*squad|penguin)\b/i.test(t)) return 2;
        return 1;
      }
    },
    {
      title: "Best Bangla Dubbed",
      bnTitle: "সেরা বাংলা ডাবড মুভি",
      icon: "🇧🇩",
      category: "/collection/best-bangla-dubbed-movies",
      match: x => /(?:bangla|bengali)\s*(?:org\s*)?dub(?:bed)?/i.test(`${x.language || ""} ${x.title || ""}`),
      prefer: x => {
        const t = String(x.title || "");
        if (/three\s*stooges|ep\s*0*1-\d{2,}/i.test(t)) return 0;
        if (!x.isSeries && !/\bS0?\d+\b/i.test(t)) return 3;
        return 1;
      }
    },
    {
      title: "Hindi Dubbed Action",
      bnTitle: "হিন্দি ডাবড অ্যাকশন হিটস",
      icon: "💥",
      category: "/language/hindi-dubbed",
      posterCategory: "/genre/action",
      match: x => (x._hindiCatalog || /\bhindi\b/i.test(`${x.language || ""} ${x.audioLanguage || ""} ${x.title || ""}`)) && /\b(?:action|thriller|adventure|war|crime)\b/i.test(`${x.genre || ""}`) && !/\b(?:anime|animation|cartoon)\b/i.test(`${x.genre || ""} ${x.typeBadge || ""}`),
      prefer: x => {
        const t = `${x.title || ""} ${x.genre || ""} ${x.typeBadge || ""}`;
        if (/\b(?:anime|cartoon|gopal\s*bhar|ranma|boss\s*appeared|roadies|bigg\s*boss|dadagiri|reality)\b/i.test(t)) return 0;
        if (/\bhindi\b/i.test(t) && !/\bS0?\d+\b/i.test(String(x.title || ""))) return 3;
        if (/\baction\b/i.test(t)) return 2;
        return 1;
      }
    },
    {
      title: "Bangla Web Series",
      bnTitle: "বাংলা ওয়েব সিরিজ ও নাটক",
      icon: "📺",
      category: "/bengali-series",
      match: x => /(?:bangla|bengali|bangladesh)/i.test(`${x.language || ""} ${x.country || ""} ${x.title || ""}`) && (x.isSeries || x.type === "series" || /\bS0?\d+\b/i.test(x.title || "")) && !/\b(?:bigg\s*boss|dadagiri|gopal\s*bhar|three\s*stooges)\b/i.test(x.title || ""),
      prefer: x => {
        const t = String(x.title || "");
        if (/\b(?:bigg\s*boss|dadagiri|gopal\s*bhar|three\s*stooges)\b/i.test(t)) return 0;
        if (/\b(?:chorki|hoichoi|bongo|deepto|bengali|bangla)\b/i.test(`${t} ${x.language || ""} ${x.platform || ""}`)) return 3;
        return 2;
      }
    },
    {
      title: "K-Drama Favorites",
      bnTitle: "জনপ্রিয় কোরিয়ান ড্রামা",
      icon: "🇰🇷",
      category: "/language/korean",
      match: x => /\b(?:korea|korean|k-?drama)\b/i.test(`${x.language || ""} ${x.country || ""} ${x.genre || ""}`),
      prefer: x => (/\b(?:anime|animation)\b/i.test(`${x.genre || ""} ${x.typeBadge || ""}`) ? 0 : 2)
    },
    {
      title: "South Indian Blockbusters",
      bnTitle: "সাউথ ইন্ডিয়ান সুপারহিট",
      icon: "🔥",
      category: "/southIndian",
      match: x => /\b(?:south\s*indian|tamil|telugu|malayalam|kannada|tollywood|kollywood)\b/i.test(`${x.language || ""} ${x.genre || ""} ${x.title || ""}`),
      prefer: x => {
        const t = String(x.title || "");
        if (/\b(?:anime|cartoon|ep\s*0*1-\d{2,})\b/i.test(t)) return 0;
        if (!x.isSeries && !/\bS0?\d+\b/i.test(t)) return 3;
        return 1;
      }
    },
    {
      title: "Horror Night",
      bnTitle: "ভৌতিক ও হরর স্পেশাল",
      icon: "👻",
      category: "/genre/horror",
      match: x => /\b(?:horror|ghost|conjuring|evil|zombie|haunt|demon|vampire|bhoot|petnee|exorcist|insidious|annabelle|scream|dracula|torment|gothika)\b/i.test(`${x.genre || ""} ${x.title || ""}`),
      prefer: x => {
        const t = String(x.title || "");
        if (/\b(?:comedy|cartoon|gopal|ep\s*0*1-\d{2,})\b/i.test(t)) return 0;
        if (!x.isSeries && !/\bS0?\d+\b/i.test(t)) return 3;
        return 1;
      }
    },
    {
      title: "Family & Animation",
      bnTitle: "অ্যানিমেশন ও ফ্যামিলি",
      icon: "🎨",
      category: "/genre/animation",
      match: x => /\b(?:animation|animated|anime|pixar|disney|dreamworks)\b/i.test(`${x.genre || ""} ${x.typeBadge || ""}`) && !/\b(?:family\s*full\s*house|rohit\s*sharma|bigg\s*boss)\b/i.test(x.title || ""),
      prefer: x => {
        const t = String(x.title || "");
        if (/\b(?:rohit\s*sharma|talk\s*show|bigg\s*boss|dadagiri)\b/i.test(t)) return 0;
        if (/\bgopal\s*bhar\b/i.test(t)) return 1;
        return 3;
      }
    },
    {
      title: "Thriller & Mystery",
      bnTitle: "থ্রিলার ও রহস্য গল্প",
      icon: "🕵️",
      category: "/genre/thriller",
      match: x => /\b(?:thriller|mystery|crime|suspense|detective)\b/i.test(`${x.genre || ""}`) && !/\b(?:anime|animation|cartoon)\b/i.test(`${x.genre || ""} ${x.typeBadge || ""}`),
      prefer: x => {
        const t = `${x.title || ""} ${x.genre || ""} ${x.typeBadge || ""}`;
        if (/\b(?:anime|animation|cartoon|classroom\s+of\s+the\s+elite)\b/i.test(t)) return 0;
        if (!x.isSeries && !/\bS0?\d+\b/i.test(String(x.title || ""))) return 3;
        return 1;
      }
    }
  ];

  function readCollectionPosterCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLECTION_POSTER_CACHE_KEY) || "{}");
      if (!raw || typeof raw !== "object") return {};
      const now = Date.now();
      const out = {};
      for (const [k, entry] of Object.entries(raw)) {
        if (entry && entry.ts && now - entry.ts < COLLECTION_POSTER_CACHE_TTL_MS && Array.isArray(entry.posters) && entry.posters.length) {
          out[k] = entry.posters.filter(p => p && safeImg(p.img)).slice(0, 4);
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  function writeCollectionPosterCache(category, posters) {
    if (!category || !Array.isArray(posters) || !posters.length) return;
    try {
      const existing = JSON.parse(localStorage.getItem(COLLECTION_POSTER_CACHE_KEY) || "{}");
      const next = existing && typeof existing === "object" ? existing : {};
      next[category] = {
        ts: Date.now(),
        posters: posters.slice(0, 4).map(p => ({ img: p.img, rawImg: p.rawImg || "", title: p.title || "" }))
      };
      localStorage.setItem(COLLECTION_POSTER_CACHE_KEY, JSON.stringify(next));
    } catch {}
  }

  function pickTopCollectionPosters(items, spec, usedPosterKeys) {
    const valid = (Array.isArray(items) ? items : []).filter(x => x && safeImg(posterOf(x)));
    const ranked = [...valid].sort((a, b) => {
      const sa = typeof spec.prefer === "function" ? spec.prefer(a) : 1;
      const sb = typeof spec.prefer === "function" ? spec.prefer(b) : 1;
      return sb - sa;
    });
    const chosen = [];
    const seenLocal = new Set();
    const takePass = allowShared => {
      for (const item of ranked) {
        if (chosen.length >= 4) break;
        const img = safeImg(posterOf(item));
        const key = String(homeItemNormKey(item, { preserveSeason: false }) || item.path || img).toLowerCase();
        if (!img || seenLocal.has(key) || seenLocal.has(img)) continue;
        if (!allowShared && usedPosterKeys && (usedPosterKeys.has(key) || usedPosterKeys.has(img))) continue;
        seenLocal.add(key);
        seenLocal.add(img);
        chosen.push({
          key,
          img,
          rawImg: rawPosterOf(item),
          title: item.title || spec.title
        });
      }
    };
    takePass(false);
    if (chosen.length < 4) takePass(true);
    if (usedPosterKeys) {
      for (const c of chosen) {
        usedPosterKeys.add(c.key);
        usedPosterKeys.add(c.img);
      }
    }
    return chosen.map(({ img, rawImg, title }) => ({ img, rawImg, title }));
  }

  function buildCollectionCards(allPool, curated) {
    const combinedPool = dedupeList([
      ...allPool,
      ...(curated?.hindiMovies || []),
      ...(curated?.southIndian || []),
      ...(curated?.kDramas || []),
      ...(curated?.bengali || []),
      ...(curated?.hollywood || []),
      ...(curated?.anime || [])
    ]).filter(x => safeImg(posterOf(x)));

    const cachedMap = readCollectionPosterCache();
    const usedKeys = new Set();

    return CURATED_COLLECTION_SPECS.map(spec => {
      const cached = cachedMap[spec.category];
      if (cached && cached.length >= 4) {
        for (const p of cached) usedKeys.add(p.img);
        return { ...spec, posters: cached.slice(0, 4), needsHydrate: false };
      }
      // Strictly match ONLY items that belong to this collection — never pad with random titles
      const strictMatched = combinedPool.filter(spec.match);
      const picked = pickTopCollectionPosters(strictMatched, spec, usedKeys);
      const merged = [];
      const seenImgs = new Set();
      for (const p of [...(cached || []), ...picked]) {
        if (!p?.img || seenImgs.has(p.img)) continue;
        seenImgs.add(p.img);
        merged.push(p);
        if (merged.length >= 4) break;
      }
      return {
        ...spec,
        posters: merged,
        needsHydrate: merged.length < 4
      };
    });
  }

  function renderCollectionCollageCells(col) {
    return [0, 1, 2, 3]
      .map(i => {
        const p = col.posters[i];
        if (p?.img) {
          return `<div class="cv-collection-cell"><img ${posterImgAttrs(p.img, p.rawImg, p.title || col.title, false)}></div>`;
        }
        return `<div class="cv-collection-cell cv-collection-cell-placeholder" aria-hidden="true">${i === 0 && col.icon ? `<span>${col.icon}</span>` : ""}</div>`;
      })
      .join("");
  }

  function collectionCardMarkup(col) {
    const href = `catalog.html?category=${encodeURIComponent(col.category)}`;
    return `
      <a class="cv-collection-card" href="${esc(href)}" data-collection-cat="${esc(col.category)}"${col.needsHydrate ? ' data-needs-hydrate="1"' : ""}>
        <div class="cv-collection-collage">${renderCollectionCollageCells(col)}</div>
        <div class="cv-collection-meta">
          <b>${esc(col.title)}</b>
          <span>${esc(col.bnTitle)}</span>
        </div>
      </a>
    `;
  }

  async function hydrateCuratedCollectionPosters() {
    if (!sectionsRoot) return;
    const cards = [...sectionsRoot.querySelectorAll('.cv-collection-card[data-needs-hydrate="1"]')];
    if (!cards.length) return;

    const usedAcrossCards = new Set();
    sectionsRoot.querySelectorAll(".cv-collection-card .cv-collection-cell img").forEach(img => {
      const s = img.getAttribute("src");
      if (s) usedAcrossCards.add(s);
    });

    const queue = cards
      .map(el => {
        const cat = el.getAttribute("data-collection-cat") || "";
        const spec = CURATED_COLLECTION_SPECS.find(s => s.category === cat);
        return spec && !hydratedCollectionCats.has(cat) && !inFlightCollectionHydration.has(cat)
          ? { el, spec }
          : null;
      })
      .filter(Boolean);

    if (!queue.length) return;

    const batchSize = 2;
    for (let i = 0; i < queue.length; i += batchSize) {
      const batch = queue.slice(i, i + batchSize);
      await Promise.allSettled(
        batch.map(async ({ el, spec }) => {
          inFlightCollectionHydration.add(spec.category);
          try {
            const fetchCat = spec.posterCategory || spec.category;
            let items = [];
            const r = await fetch(`/api/movie-api/catalog?category=${encodeURIComponent(fetchCat)}&page=1`, {
              headers: { Accept: "application/json" },
              cache: "default"
            });
            if (r.ok) {
              const d = await r.json().catch(() => null);
              if (Array.isArray(d?.items)) items = d.items;
            }
            if (items.length < 4 && spec.posterCategory && spec.posterCategory !== spec.category) {
              const r2 = await fetch(`/api/movie-api/catalog?category=${encodeURIComponent(spec.category)}&page=1`, {
                headers: { Accept: "application/json" },
                cache: "default"
              });
              if (r2.ok) {
                const d2 = await r2.json().catch(() => null);
                if (Array.isArray(d2?.items)) items = [...items, ...d2.items];
              }
            }
            const strictItems = items.filter(spec.match);
            const sourcePool = strictItems.length >= 4 ? strictItems : [...strictItems, ...items];
            const picked = pickTopCollectionPosters(sourcePool, spec, usedAcrossCards);
            if (picked.length > 0) {
              hydratedCollectionCats.add(spec.category);
              if (picked.length >= 4) {
                writeCollectionPosterCache(spec.category, picked);
              }
              const liveCard = sectionsRoot.querySelector(`.cv-collection-card[data-collection-cat="${CSS.escape ? CSS.escape(spec.category) : spec.category}"]`) || el;
              const collage = liveCard?.querySelector(".cv-collection-collage");
              if (collage) {
                collage.innerHTML = renderCollectionCollageCells({ ...spec, posters: picked });
                liveCard.removeAttribute("data-needs-hydrate");
              }
            }
          } catch {} finally {
            inFlightCollectionHydration.delete(spec.category);
          }
        })
      );
    }
  }

  function renderSpotlight(slides) {
    if (heroEl && typeof heroEl._cleanupHeroSwipe === "function") {
      heroEl._cleanupHeroSwipe();
      heroEl._cleanupHeroSwipe = null;
    }
    spotlightSlides = slides || [];
    if (!heroEl || !slides.length) {
      if (heroEl) heroEl.hidden = true;
      resumeSpotlightFn = null;
      return;
    }
    heroEl.hidden = false;
    let activeIdx = 0;
    let isDraggingHero = false;
    let suppressStripSyncUntil = 0;
    let stripScrollRaf = 0;
    let stripScrollSettleTimer = 0;

    const cleanTagline = item => {
      const raw = String(item?.description || item?.storyline || item?.tagline || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (raw && raw.length >= 12) {
        return raw.length > 108 ? `${raw.slice(0, 105).replace(/\s+\S*$/, "")}…` : raw;
      }
      const g = String(item?.genre || "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 2).join(" & ");
      const l = String(item?.language || "Cinema").split("·")[0].trim();
      return g ? `A captivating ${g.toLowerCase()} story in ${l}…` : `Stream in crisp HD on MovieStream BD…`;
    };

    const slidesHtml = slides
      .map((item, i) => {
        const img = safeImg(posterOf(item));
        const rawImg = rawPosterOf(item);
        const title = String(item.title || "Featured").trim();
        const rawYear = String(item.year || "").match(/\b(19\d\d|20\d\d)\b/)?.[1] || String(item.year || "").trim();
        const showYearSub = rawYear && !new RegExp(`\\b${rawYear.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(title);
        const watchHref = itemHref(item);
        const lang = String(item.language || "International").split("·")[0].trim();
        const genre = String(item.genre || item.typeBadge || "").split(",").slice(0, 2).map(s => s.trim()).filter(Boolean).join(" / ");
        const duration = String(item.duration || item.runtime || "").trim();
        const quality = String(item.quality || "HD").replace(/\b1080p\s*/i, "").trim() || "HD";
        const ratingVal = item.rating && Number(item.rating) > 0 ? `${esc(item.rating)}/10` : "";
        const isSeries = Boolean(item.isSeries || /series|drama|show/i.test(`${item.type || ""} ${item.typeBadge || ""}`));
        const featLabel = isSeries ? "FEATURED SERIES" : "FEATURED MOVIE";
        const saved = isInWatchlist(item.path);
        const metaChunks = [
          ratingVal ? `<span class="cv-hero-rating"><span class="cv-star" aria-hidden="true">★</span> ${ratingVal}</span>` : "",
          rawYear ? `<span>${esc(rawYear)}</span>` : "",
          genre ? `<span>${esc(genre)}</span>` : lang ? `<span>${esc(lang)}</span>` : "",
          duration ? `<span>${esc(duration)}</span>` : "",
          `<span class="cv-hero-hd-tag">${esc(quality)}</span>`
        ].filter(Boolean);

        return `
          <article class="cv-spotlight-slide" data-spot-slide="${i}">
            ${img ? `<img class="cv-spotlight-bg" loading="${i < 2 ? "eager" : "lazy"}"${i === 0 ? ' fetchpriority="high"' : ""} decoding="async" referrerpolicy="no-referrer" src="${esc(img)}"${rawImg && rawImg !== img ? ` data-fallback-src="${esc(rawImg)}"` : ""} alt="${esc(title)}" data-poster-img="1">` : ""}
            <div class="cv-spotlight-scrim" aria-hidden="true"></div>
            <div class="cv-spotlight-content">
              <div class="cv-spotlight-label">
                <span class="cv-spotlight-label-star" aria-hidden="true">★</span>
                <span>${featLabel}</span>
              </div>
              <h1 class="cv-spotlight-title">${esc(title)}</h1>
              ${showYearSub ? `<div class="cv-spotlight-year-line">(${esc(rawYear)})</div>` : ""}
              <p class="cv-spotlight-tagline">${esc(cleanTagline(item))}</p>
              <div class="cv-spotlight-meta">${metaChunks.join('<span class="cv-meta-sep" aria-hidden="true">|</span>')}</div>
              <div class="cv-spotlight-cta-row">
                <a class="cv-btn-blue-grad" href="${esc(watchHref)}">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                  <span>Watch Now</span>
                </a>
                <button type="button" class="cv-btn-glass" data-spot-details="${i}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/></svg>
                  <span>More Details</span>
                </button>
                <button type="button" class="cv-spot-bookmark-btn ${saved ? "is-saved" : ""}" data-spot-save="${i}" aria-pressed="${saved ? "true" : "false"}" aria-label="${saved ? "Saved in My List" : "Save to My List"}" title="${saved ? "Saved in My List" : "Save to My List"}">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="${saved ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    heroEl.innerHTML = `
      <div class="cv-spotlight-stage">
        <div class="cv-spotlight-dots">
          ${slides
            .map((_, i) => `<button type="button" class="cv-spotlight-dot ${i === 0 ? "active" : ""}" data-spot-dot="${i}" aria-label="Spotlight slide ${i + 1}"></button>`)
            .join("")}
        </div>
        <div class="cv-spotlight-viewport">
          <div class="cv-spotlight-track">${slidesHtml}</div>
        </div>
      </div>
    `;

    const viewport = heroEl.querySelector(".cv-spotlight-viewport");
    const track = heroEl.querySelector(".cv-spotlight-track");
    const dotEls = Array.from(heroEl.querySelectorAll("[data-spot-dot]"));
    const slideImgs = Array.from(heroEl.querySelectorAll(".cv-spotlight-bg"));

    const warmNeighborImgs = idx => {
      for (const nIdx of [idx, (idx + 1) % slides.length, (idx - 1 + slides.length) % slides.length]) {
        const bgImg = slideImgs[nIdx];
        if (bgImg && bgImg.loading === "lazy") bgImg.loading = "eager";
      }
    };

    const syncUiState = idx => {
      activeIdx = (idx + slides.length) % slides.length;
      if (track) {
        track.style.transition = "";
        track.style.transform = `translate3d(-${activeIdx * 100}%, 0, 0)`;
      }
      dotEls.forEach((d, i) => d.classList.toggle("active", i === activeIdx));
      warmNeighborImgs(activeIdx);
    };

    const resetTimer = () => {
      clearInterval(spotlightTimer);
      if (slides.length > 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches && !$("#cvSpotlightDetailsModal")) {
        spotlightTimer = setInterval(() => {
          if (!document.hidden && !$("#cvSpotlightDetailsModal") && !isDraggingHero) {
            syncUiState(activeIdx + 1);
          }
        }, 7000);
      }
    };
    resumeSpotlightFn = resetTimer;

    const go = idx => {
      syncUiState(idx);
      resetTimer();
    };

    heroEl.onclick = e => {
      const saveBtn = e.target.closest("[data-spot-save]");
      if (saveBtn) {
        e.preventDefault();
        const idx = Number(saveBtn.dataset.spotSave);
        const item = slides[idx];
        const nowSaved = toggleWatchlist(item);
        saveBtn.classList.toggle("is-saved", nowSaved);
        saveBtn.setAttribute("aria-pressed", nowSaved ? "true" : "false");
        const svg = saveBtn.querySelector("svg");
        if (svg) svg.setAttribute("fill", nowSaved ? "currentColor" : "none");
        return;
      }
      const detailsBtn = e.target.closest("[data-spot-details]");
      if (detailsBtn) {
        e.preventDefault();
        openSpotlightDetails(slides[Number(detailsBtn.dataset.spotDetails)] || slides[activeIdx]);
        return;
      }
      const dot = e.target.closest("[data-spot-dot]");
      if (dot) {
        go(Number(dot.dataset.spotDot));
      }
    };

    heroEl.onkeydown = null;

    // Smooth finger/pointer drag swipe on Hero Poster
    let dragStartX = 0;
    let dragStartY = 0;
    let dragDeltaX = 0;
    let trackingPointer = false;
    let horizontalLocked = false;
    let dragStartTime = 0;

    viewport?.addEventListener(
      "pointerdown",
      e => {
        if (e.button !== 0 || slides.length < 2) return;
        if (e.target.closest("a, button")) return;
        trackingPointer = true;
        horizontalLocked = false;
        isDraggingHero = false;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragDeltaX = 0;
        dragStartTime = Date.now();
        clearInterval(spotlightTimer);
      },
      { passive: true }
    );

    const onPointerMove = e => {
      if (!trackingPointer || !viewport || !track) return;
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (!horizontalLocked) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
          trackingPointer = false;
          return;
        }
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.1) {
          horizontalLocked = true;
          isDraggingHero = true;
          track.style.transition = "none";
        } else {
          return;
        }
      }
      dragDeltaX = dx;
      const atEdge = (activeIdx === 0 && dx > 0) || (activeIdx === slides.length - 1 && dx < 0);
      const dampedDx = atEdge ? dx * 0.28 : dx;
      track.style.transform = `translate3d(calc(-${activeIdx * 100}% + ${dampedDx}px), 0, 0)`;
    };

    const finishHeroDrag = () => {
      if (!trackingPointer) return;
      trackingPointer = false;
      const wasLocked = horizontalLocked;
      horizontalLocked = false;
      isDraggingHero = false;
      if (!wasLocked) {
        resetTimer();
        return;
      }
      const elapsed = Math.max(1, Date.now() - dragStartTime);
      const velocity = Math.abs(dragDeltaX) / elapsed;
      const threshold = velocity > 0.35 ? 24 : 55;
      let targetIdx = activeIdx;
      if (dragDeltaX < -threshold && activeIdx < slides.length - 1) targetIdx = activeIdx + 1;
      else if (dragDeltaX > threshold && activeIdx > 0) targetIdx = activeIdx - 1;
      else if (dragDeltaX < -threshold && activeIdx === slides.length - 1) targetIdx = 0;
      else if (dragDeltaX > threshold && activeIdx === 0) targetIdx = slides.length - 1;
      syncUiState(targetIdx);
      resetTimer();
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", finishHeroDrag, { passive: true });
    window.addEventListener("pointercancel", finishHeroDrag, { passive: true });

    heroEl._cleanupHeroSwipe = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishHeroDrag);
      window.removeEventListener("pointercancel", finishHeroDrag);
    };

    syncUiState(0);
    resetTimer();
  }

  function homeItemNormKey(item, { preserveSeason = false } = {}) {
    if (!item) return "";
    let s = String(item.title || "").trim();
    if (!s) return String(item.path || item.subjectId || "").trim().toLowerCase();
    const seasonMatch = preserveSeason ? (/\bs(\d{1,2})\b/i.exec(s) || /\bseason\s*(\d{1,2})\b/i.exec(s)) : null;
    const seasonTag = seasonMatch ? `s${Number(seasonMatch[1])}` : "";
    s = s
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\(\s*(?:19|20)\d{2}\s*(?:[-–]\s*(?:19|20)?\d{2})?\s*\)/g, " ")
      .replace(/\b(?:s\d{1,2}(?:\s*e\d{1,5}(?:\s*[-–to]+\s*\d{1,5})?)?|season\s*\d{1,2}|ep(?:isode)?s?\s*\d{1,5}(?:\s*[-–to]+\s*\d{1,5})?)\b/gi, " ")
      .replace(/\b(?:added|complete|hdrip|web-?dl|webrip|hdtc|camrip|bluray|dvdrip|1080p|720p|480p|360p|x264|x265|hevc|10bit|the best quality|full movie|dual audio|hindi org|org|uncut|bangla dubbed|bengali dubbed|hindi dubbed|official)\b/gi, " ")
      .toLowerCase()
      .replace(/[^a-z0-9\u0980-\u09ff]+/g, "");
    if (!s) return String(item.path || item.subjectId || "").trim().toLowerCase();
    return seasonTag ? `${s}:${seasonTag}` : s;
  }

  const isSafeMode = () => {
    try { return localStorage.getItem("cv_family_safe_v1") === "1"; } catch { return false; }
  };
  const isAdultItem = x => Boolean(x?.isAdult || /^\/download18plus\//i.test(String(x?.path || "")));

  function dedupeList(list) {
    const seen = new Set();
    const seenTitles = new Set();
    const out = [];
    const safeMode = isSafeMode();
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || isNigerian(item) || isFilipinoOrPinoy(item)) continue;
      if (safeMode && isAdultItem(item)) continue;
      if (item.subjectType === 6 && !/anime|animation/i.test(String(item.genre || item.typeBadge || item.title || ""))) continue;
      if (/\b(?:official\s+video|video\s+song|lyrical(?:\s+video)?|full\s+song|audio\s+song)\b/i.test(String(item.title || ""))) continue;
      const key = item.path || item.subjectId || item.title;
      if (!key || seen.has(key)) continue;
      const coreTitle = homeItemNormKey(item, { preserveSeason: true });
      const titleYearKey = coreTitle ? `${coreTitle}|${String(item.year || "").slice(0, 4)}` : "";
      if (titleYearKey && seenTitles.has(titleYearKey)) continue;
      seen.add(key);
      if (titleYearKey) seenTitles.add(titleYearKey);
      out.push(item);
    }
    return out;
  }

  function interleaveLists(...lists) {
    const clean = lists.map(l => (Array.isArray(l) ? l : []));
    const out = [];
    const maxLen = Math.max(0, ...clean.map(l => l.length));
    for (let i = 0; i < maxLen; i++) {
      for (const l of clean) {
        if (l[i]) out.push(l[i]);
      }
    }
    return out;
  }

  function renderHomeView() {
    if (!homeData) return;
    const bootSk = $("#cvBootSkeleton");
    if (bootSk) bootSk.remove();
    isHomeView = true;
    catSection.hidden = false;
    renderPlatforms();
    renderLiveSportsSection();
    if (reelsEl && reelsPreviewItems.length) renderReelsPreview();
    if (updates24hEl && updates24hItems.length) renderUpdates24hPreview();

    const mlbdDirectAvailable = homeData.mlbdDirectAvailable !== false;
    const isPlayableCard = x => Boolean(x && x.hasResource !== false && (mlbdDirectAvailable || x.source !== "movielinkbd" || x.mbSubjectId));
    const mlbdSections = Array.isArray(homeData.mlbdSections) ? homeData.mlbdSections : [];
    const mlbdFreshSec = mlbdSections.find(sec => /^\/new$/i.test(String(sec?.categoryPath || "").replace(/\/+$/, "")));
    const mlbdLatestList = Array.isArray(homeData.mlbdLatest) && homeData.mlbdLatest.length
      ? homeData.mlbdLatest
      : (mlbdFreshSec?.items || []);
    const curated = homeData.curated || {};
    const trendingKeys = new Set(
      [
        ...(Array.isArray(homeData.mlbdTrending) ? homeData.mlbdTrending : []),
        ...(Array.isArray(homeData.trending) ? homeData.trending : []),
        ...(curated.trending || []),
        ...(curated.top10 || [])
      ]
        .map(x => x?.path || x?.subjectId || x?.title)
        .filter(Boolean)
    );
    const isRealityTvShow = x => /\b(?:bigg\s*boss|dadagiri|indian\s+idol|sa\s+re\s+ga\s+ma|mtv\s+roadies|game\s+show|kbc|kaun\s+banega)\b/i.test(String(x?.title || ""));
    const sortFeaturedBdIndiaTrending = list =>
      [...(Array.isArray(list) ? list : [])].sort((a, b) => {
        const score = x =>
          (isPlayableCard(x) ? 8 : 0) +
          (isRealityTvShow(x) ? 0 : 4) +
          (isBdOrIndia(x) ? 3 : 0) +
          (trendingKeys.has(x?.path || x?.subjectId || x?.title) ? 3 : 0) +
          (x?.fromArchive ? 0 : 1);
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        return releaseTime(b) - releaseTime(a);
      });

    const isHeroEligible = item => Boolean(
      item &&
      !isAdultItem(item) &&
      !isRealityTvShow(item) &&
      safeImg(posterOf(item)) &&
      isPlayableCard(item) &&
      !isUpcomingUnreleased(item)
    );
    const serverHeroPool = (Array.isArray(homeData.heroPool) ? homeData.heroPool : []).filter(isHeroEligible);
    const localHeroPool = interleaveHeroPools(
      [
        (curated.indiaBangladeshTrending || []).filter(isHeroEligible),
        (curated.hindiMovies || []).filter(isHeroEligible),
        (curated.southIndian || []).filter(isHeroEligible),
        [...(Array.isArray(homeData.mlbdTrending) ? homeData.mlbdTrending : []), ...(Array.isArray(homeData.trending) ? homeData.trending : []), ...(curated.trending || []), ...(curated.top10 || [])].filter(isHeroEligible),
        (curated.hollywood || []).filter(isHeroEligible),
        [...(curated.kDramas || []), ...(curated.hindiSeries || [])].filter(isHeroEligible),
        [...(Array.isArray(homeData.mlbdBangla) ? homeData.mlbdBangla : []), ...(curated.bengali || [])].filter(isHeroEligible),
        [...(curated.imdbTopRated || []), ...(curated.latestMovies || []), ...(Array.isArray(homeData.recentlyUploaded) ? homeData.recentlyUploaded : []), ...mlbdLatestList, ...(Array.isArray(homeData.banners) ? homeData.banners : [])].filter(isHeroEligible)
      ],
      48
    );
    const heroCandidates = serverHeroPool.length >= 16 ? serverHeroPool : dedupeList([...serverHeroPool, ...localHeroPool]);
    const currentHeroSlot = getHeroRotationSlot();
    lastRenderedHeroSlot = currentHeroSlot;
    const bannerUniq = selectHeroBannersForSlot(heroCandidates, currentHeroSlot, 8);
    renderSpotlight(bannerUniq);
    const sectionsPool = [
      ...(Array.isArray(homeData.sections) ? homeData.sections : []),
      ...mlbdSections
    ].flatMap(s => s.items || []);
    const allPool = dedupeList([
      ...(Array.isArray(homeData.recentlyUploaded) ? homeData.recentlyUploaded : []),
      ...mlbdLatestList,
      ...(Array.isArray(homeData.mlbdBangla) ? homeData.mlbdBangla : []),
      ...(Array.isArray(homeData.mlbdTrending) ? homeData.mlbdTrending : []),
      ...(curated.recentlyAdded || []),
      ...(curated.latestMovies || []),
      ...(curated.recentlyUpdated || []),
      ...(curated.trending || []),
      ...(homeData.trending || []),
      ...(curated.hindiMovies || []),
      ...(curated.kDramas || []),
      ...(curated.southIndian || []),
      ...(curated.hollywood || []),
      ...(curated.anime || []),
      ...sectionsPool
    ]);

    const matchAny = (pred) => allPool.filter(pred);
    const mlbdTop10Sec = mlbdSections.find(s => /top\s*10/i.test(String(s?.title || "")));
    const top10Keys = new Set((mlbdTop10Sec?.items || []).map(x => x?.path || x?.subjectId || x?.title).filter(Boolean));
    const mlbdBanglaRaw = dedupeList([
      ...(Array.isArray(homeData.mlbdBangla) ? homeData.mlbdBangla : []),
      ...mlbdSections.flatMap(s => s.items || []).filter(x => /bangla|bengali|bangladesh/i.test(`${x?.language || ""} ${x?.title || ""}`))
    ]);
    const mlbdBanglaDistinct = mlbdBanglaRaw.filter(x => !top10Keys.has(x?.path || x?.subjectId || x?.title));
    const mlbdItems = mlbdBanglaDistinct.length ? mlbdBanglaDistinct : mlbdBanglaRaw;
    const hasLang = (x, re) => re.test([x.language, x.audioLanguage, x.country, x.title, x.genre].filter(Boolean).join(" "));

    const curatedPoolsForCat = {
      "/new": [...mlbdLatestList, ...(homeData.recentlyUploaded || []), ...(curated.recentlyAdded || []), ...(curated.trending || [])],
      "/type/movies": curated.latestMovies || [],
      "/type/series": curated.recentlyUpdated || [],
      "/language/hindi": [...(curated.hindiMovies || []), ...(curated.hindiSeries || [])],
      "/language/hindi-dubbed": [...(curated.hindiMovies || []), ...(curated.hindiSeries || [])],
      "/southindian": curated.southIndian || [],
      "/language/korean": curated.kDramas || [],
      "/anime": curated.anime || [],
      "/language/bangla": curated.bengali || [],
      "/genre/action": matchAny(x => /action/i.test(`${x.genre || ""}`)),
      "/genre/thriller": matchAny(x => /thriller|horror|mystery|crime/i.test(`${x.genre || ""}`))
    };

    const prioritizePostered = list => {
      const arr = Array.isArray(list) ? list : [];
      const postered = arr.filter(x => safeImg(posterOf(x)));
      const pool = postered.length >= 6 ? postered : arr;
      return sortNewestFirst(pool).sort((a, b) => {
        const score = x => (isPlayableCard(x) ? 4 : 0) + (safeImg(posterOf(x)) ? 2 : 0);
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        return releaseTime(b) - releaseTime(a);
      });
    };

    const recentlyUploadedItems = sortFeaturedBdIndiaTrending(
      dedupeList([
        ...(curated.indiaBangladeshTrending || []),
        ...(Array.isArray(homeData.mlbdBangla) ? homeData.mlbdBangla : []),
        ...(curated.bengali || []),
        ...mlbdLatestList.filter(isBdOrIndia),
        ...(Array.isArray(homeData.mlbdTrending) ? homeData.mlbdTrending : []),
        ...(curated.hindiMovies || []),
        ...(curated.hindiSeries || []),
        ...(curated.southIndian || []),
        ...(Array.isArray(homeData.trending) ? homeData.trending : []),
        ...(curated.trending || []),
        ...(curated.top10 || []),
        ...(Array.isArray(homeData.recentlyUploaded) ? homeData.recentlyUploaded : [])
      ]).filter(x => !isAdultItem(x) && safeImg(posterOf(x)) && isPlayableCard(x) && !isUpcomingUnreleased(x))
    );

    const findMlbdSecItems = re =>
      mlbdSections.filter(sec => re.test(`${sec?.title || ""} ${sec?.categoryPath || ""}`)).flatMap(s => s?.items || []);

    const redundantMlbdShelfTitleRe = /^(?:new\s*&?\s*popular|latest\s*release|latest\s*(?:archive\s*)?movies?|movies?|series\s*&?\s*tv\s*shows?|tv\s*shows?|web\s*series|south\s*indian(?:\s*movies?)?|anime\s*(?:zone|collection)?|trending(?:\s*(?:now|series|movies))?|top\s*10(?:\s*this\s*week)?|bangla(?:\s*movies?)?|bengali(?:\s*movies?)?|hindi\s*dubbed(?:\s*(?:movies|series))?|k\s*-?\s*dramas?|hollywood(?:\s*movies?)?)$/i;

    const mlbdSectionShelves = mlbdSections
      .filter(sec => !isNigerian(null, sec?.title) && !isFilipinoOrPinoy(null, sec?.title))
      .map(sec => {
        const cleanTitle = stripCatBrand(String(sec?.title || "").trim());
        const alphaTitle = cleanTitle.replace(/[^\p{L}\p{N}\s&-]+/gu, "").replace(/\s+/g, " ").trim();
        if (!alphaTitle || redundantMlbdShelfTitleRe.test(alphaTitle)) return null;
        const catPath = String(sec?.categoryPath || "/new").trim();
        const mlbdOnly = prioritizePostered(sortNewestFirst(dedupeList(sec?.items || []).filter(isPlayableCard)));
        const extraCurated = mlbdOnly.length < 12
          ? (curatedPoolsForCat[catPath.toLowerCase()] || []).filter(isPlayableCard).slice(0, 14 - mlbdOnly.length)
          : [];
        const items = dedupeList([...mlbdOnly, ...extraCurated]).filter(isPlayableCard);
        if (!cleanTitle || !items.length) return null;
        return {
          title: cleanTitle,
          items,
          moreHref: `catalog.html?category=${encodeURIComponent(catPath)}`
        };
      })
      .filter(Boolean);

    const latestReleasesItems = prioritizePostered(
      dedupeList(
        interleaveLists(
          mlbdLatestList,
          curated.recentlyAdded || [],
          homeData.recentlyUploaded || []
        )
      ).filter(x => !isAdultItem(x) && !isUpcomingUnreleased(x))
    );

    const orderedShelves = [
      ...(recentlyUploadedItems.length
        ? [{
            title: "🔥 Trending & BD/India",
            items: recentlyUploadedItems,
            moreHref: "catalog.html?category=%2Fmostwatch%2F7d"
          }]
        : []),
      ...(latestReleasesItems.length
        ? [{
            title: "🆕 Latest Releases",
            items: latestReleasesItems,
            moreHref: "catalog.html?category=%2Fnew"
          }]
        : []),
      {
        title: "🎬 Latest Movies",
        items: prioritizePostered(
          dedupeList(
            interleaveLists(
              findMlbdSecItems(/\bmovies?\b|^\/type\/movies|^\/movie/i),
              mlbdLatestList.filter(x => !x.isSeries && !x.isAnime),
              curated.latestMovies || [],
              matchAny(x => (x.type === "movie" || x.isMovie) && !isAdultItem(x))
            )
          ).filter(x => !isAdultItem(x))
        ),
        moreHref: "catalog.html?category=%2Ftype%2Fmovies"
      },
      {
        title: "🔄 Latest Web Series & Dramas",
        items: prioritizePostered(
          dedupeList(
            interleaveLists(
              findMlbdSecItems(/ongoing|series|tv\s*shows?|^\/type\/series|^\/series|^\/ongoing/i),
              mlbdLatestList.filter(x => x.isSeries),
              curated.recentlyUpdated || [],
              matchAny(x => x.isSeries || x.type === "series")
            )
          ).filter(x => !isAdultItem(x))
        ),
        moreHref: "catalog.html?category=%2Frecently-updated"
      },
      {
        title: "🇧🇩 Bangla & Bengali",
        items: prioritizePostered(
          sortNewestFirst(
            dedupeList(
              interleaveLists(
                mlbdItems,
                curated.bengali || [],
                matchAny(x => hasLang(x, /bengali|bangla|bangladesh/i))
              )
            )
          )
        ),
        moreHref: "catalog.html?category=%2Flanguage%2Fbangla"
      },
      {
        title: "🔥 Trending Now",
        items: (Array.isArray(homeData.mlbdTrending) && homeData.mlbdTrending.length)
          ? dedupeList(interleaveLists(homeData.mlbdTrending, curated.trending || [], homeData.trending || []))
          : sortNewestFirst(dedupeList(curated.trending?.length ? curated.trending : homeData.trending)),
        moreHref: "catalog.html?category=%2Fmostwatch%2F7d"
      },
      {
        title: "🏆 Top 10 This Week",
        top10: true,
        items: dedupeList(
          interleaveLists(
            mlbdTop10Sec?.items || [],
            curated.top10 || [],
            homeData.mlbdTrending || []
          )
        ).slice(0, 10),
        moreHref: "catalog.html?category=%2Ftop10"
      },
      {
        title: "🇮🇳 Hindi Dubbed Movies",
        items: sortNewestFirst(
          dedupeList(
            interleaveLists(
              findMlbdSecItems(/hindi/i).filter(x => !x.isSeries),
              curated.hindiMovies || [],
              matchAny(x => (x._hindiCatalog || x.isHindiDubbed || hasLang(x, /hindi/i)) && !x.isSeries)
            )
          )
        ),
        moreHref: "catalog.html?category=%2Flanguage%2Fhindi-dubbed"
      },
      {
        title: "📺 Hindi Dubbed Web Series",
        items: sortNewestFirst(
          dedupeList(
            interleaveLists(
              findMlbdSecItems(/hindi/i).filter(x => x.isSeries),
              curated.hindiSeries || [],
              matchAny(x => (x._hindiCatalog || x.isHindiDubbed || hasLang(x, /hindi/i)) && (x.isSeries || x.type === "series"))
            )
          )
        ),
        moreHref: "catalog.html?category=%2Flanguage%2Fhindi-dubbed-series"
      },
      ...mlbdSectionShelves,
      {
        title: "🇰🇷 Popular K-Dramas",
        items: sortNewestFirst(
          dedupeList(
            interleaveLists(
              findMlbdSecItems(/drama|korean/i).filter(x => /korea|k-?drama/i.test(`${x.title || ""} ${x.language || ""} ${x.genre || ""}`)),
              curated.kDramas || [],
              matchAny(x => hasLang(x, /korea/i))
            )
          )
        ),
        moreHref: "catalog.html?category=%2Flanguage%2Fkorean"
      },
      {
        title: "🌏 South Indian Movies",
        items: sortNewestFirst(
          dedupeList(
            interleaveLists(
              findMlbdSecItems(/south\s*indian/i),
              curated.southIndian || [],
              matchAny(x => hasLang(x, /india|tamil|telugu|malayalam/i))
            )
          )
        ),
        moreHref: "catalog.html?category=%2FsouthIndian"
      },
      {
        title: "🍥 Anime Collection",
        items: sortNewestFirst(
          dedupeList(
            interleaveLists(
              findMlbdSecItems(/\banime\b/i),
              curated.anime || [],
              matchAny(x => x.isAnime || x.type === "anime" || /anime/i.test(x.genre || ""))
            )
          )
        ),
        moreHref: "catalog.html?category=%2Fanime"
      },
      {
        title: "🌍 Hollywood Movies",
        items: sortNewestFirst(
          dedupeList(
            interleaveLists(
              matchAny(x => x.source === "movielinkbd" && !x.isSeries && !isAdultItem(x) && hasLang(x, /english|dual|usa/i)),
              curated.hollywood || [],
              matchAny(x => !isAdultItem(x) && hasLang(x, /united states|english|usa/i) && !x.isSeries)
            )
          )
        ),
        moreHref: "catalog.html?category=%2Flanguage%2Fenglish"
      },
      {
        title: "⭐ IMDb Top Rated",
        items: dedupeList(
          curated.imdbTopRated?.length
            ? curated.imdbTopRated
            : sortNewestFirst(allPool).sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0))
        ),
        moreHref: "catalog.html?category=%2Ftop-rated"
      }
    ].map(s => ({
      ...s,
      items: Array.isArray(s.items) ? s.items.filter(isPlayableCard) : []
    })).filter(s => s.items.length > 0);

    const normShelfTitle = t => String(t || "").replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();
    const usedShelfTitles = new Set();
    const usedCategoryPaths = new Set();
    for (const s of orderedShelves) {
      if (s.items.length > 0) {
        usedShelfTitles.add(normShelfTitle(s.title));
        if (s.moreHref) {
          const catMatch = s.moreHref.match(/category=([^&]+)/);
          if (catMatch) usedCategoryPaths.add(decodeURIComponent(catMatch[1]).toLowerCase());
        }
      }
    }

    const extraLiveSections = (Array.isArray(homeData.sections) ? homeData.sections : [])
      .map(sec => {
        const cleanTitle = stripCatBrand(String(sec?.title || "").trim());
        if (!cleanTitle || isNigerian(null, cleanTitle) || /upcoming/i.test(cleanTitle)) return null;
        const alphaTitle = cleanTitle.replace(/[^\p{L}\p{N}\s&-]+/gu, "").replace(/\s+/g, " ").trim();
        if (!alphaTitle || redundantMlbdShelfTitleRe.test(alphaTitle)) return null;
        const items = sortNewestFirst(dedupeList(sec?.items || []));
        if (!items.length) return null;
        const nTitle = normShelfTitle(cleanTitle);
        const catPath = String(sec?.categoryPath || "").trim();
        if (catPath.toLowerCase() === "/upcoming") return null;
        if (usedShelfTitles.has(nTitle)) return null;
        if (catPath && usedCategoryPaths.has(catPath.toLowerCase())) return null;
        usedShelfTitles.add(nTitle);
        if (catPath) usedCategoryPaths.add(catPath.toLowerCase());
        return {
          title: cleanTitle,
          items,
          moreHref: catPath ? `catalog.html?category=${encodeURIComponent(catPath)}` : "catalog.html"
        };
      })
      .filter(Boolean);

    const collectionCards = buildCollectionCards(allPool, curated);
    const collectionsShelf = collectionCards.length
      ? {
          title: "✨ Curated Collections (কালেকশন)",
          isCollectionShelf: true,
          items: collectionCards,
          moreHref: "catalog.html?view=categories"
        }
      : null;

    const upcomingItems = dedupeList(curated.upcoming?.length ? curated.upcoming : homeData.upcoming)
      .filter(x => isUpcomingUnreleased(x) && safeImg(posterOf(x)));
    const upcomingShelf = {
      title: "⏳ Upcoming Movies",
      isUpcomingShelf: true,
      items: upcomingItems,
      moreHref: ""
    };

    const rawBaseShelves = [...orderedShelves];
    if (collectionsShelf) {
      rawBaseShelves.splice(Math.min(4, rawBaseShelves.length), 0, collectionsShelf);
    }
    const rawShelves = [...rawBaseShelves, ...extraLiveSections, upcomingShelf].filter(s => s.items.length > 0);
    const shownCounts = new Map();
    const allShelves = rawShelves
      .map((s, shelfIdx) => {
        if (s.isUpcomingShelf || s.isCollectionShelf) return s;
        const limit = s.top10 ? 10 : 18;
        const seenInShelf = new Set();
        const fresh = [];
        const onceUsed = [];
        for (const item of s.items) {
          const k = homeItemNormKey(item, { preserveSeason: false }) || String(item?.path || item?.subjectId || "");
          if (!k || seenInShelf.has(k)) continue;
          seenInShelf.add(k);
          const count = shownCounts.get(k) || 0;
          if (count === 0) fresh.push({ item, k });
          else if (count === 1) onceUsed.push({ item, k });
        }
        let chosen;
        if (s.top10) {
          chosen = [...fresh, ...onceUsed].slice(0, limit);
          if (chosen.length < limit) {
            for (const item of s.items) {
              const k = homeItemNormKey(item, { preserveSeason: false }) || String(item?.path || item?.subjectId || "");
              if (!k || chosen.some(c => c.k === k)) continue;
              chosen.push({ item, k });
              if (chosen.length >= limit) break;
            }
          }
        } else {
          chosen = fresh.slice(0, limit);
          if (chosen.length < 6 && shelfIdx < 6) {
            for (const cand of onceUsed) {
              chosen.push(cand);
              if (chosen.length >= Math.min(8, limit)) break;
            }
          }
          if (shelfIdx > 0 && chosen.length < 4) return null;
        }
        for (const entry of chosen) {
          shownCounts.set(entry.k, (shownCounts.get(entry.k) || 0) + 1);
        }
        return { ...s, items: chosen.map(c => c.item) };
      })
      .filter(s => s && s.items.length > 0);

    const buildShelfHtml = (s, shelfIdx) => {
      const visible = s.items.slice(0, s.top10 ? 10 : 18);
      const rowClass = s.top10 ? "cv-shelf-row cv-shelf-top10" : "cv-shelf-row";
      const cardsHtml = s.isCollectionShelf
        ? visible.map(collectionCardMarkup).join("")
        : s.top10
          ? visible.map((item, idx) => cardTop10Markup(item, idx + 1)).join("")
          : s.isUpcomingShelf
            ? visible.map(upcomingPosterCardMarkup).join("")
            : visible.map((item, cardIdx) => cardMarkup(item, shelfIdx === 0 && cardIdx < 5, shelfIdx === 0 && cardIdx < 3)).join("");

      return `
        <section class="cv-section${s.isUpcomingShelf ? " cv-section-upcoming" : ""}"${s.isUpcomingShelf ? ' data-section="upcoming"' : ""}>
          <div class="cv-section-header">
            <div class="cv-section-title-group">
              <h2 class="cv-section-title">${esc(s.title)}</h2>
            </div>
            ${s.moreHref ? `<a class="cv-more-link" href="${esc(s.moreHref)}">View All ›</a>` : `<span class="cv-section-sub">Coming Soon · Opens After Release</span>`}
          </div>
          <div class="${rowClass}">
            ${cardsHtml}
          </div>
        </section>
      `;
    };

    if (deferredShelfRaf) {
      cancelAnimationFrame(deferredShelfRaf);
      deferredShelfRaf = 0;
    }
    if (shelfObserver) {
      shelfObserver.disconnect();
      shelfObserver = null;
    }
    if (shelfAppendTimer) {
      clearTimeout(shelfAppendTimer);
      shelfAppendTimer = 0;
    }

    if (!allShelves.length) {
      const bootSk = $("#cvBootSkeleton");
      if (bootSk) bootSk.remove();
      sectionsRoot.innerHTML = `<div class="cv-status-banner">No titles available right now. <button type="button" id="cvRetryHomeBtn" class="cv-btn-glass" style="margin-left:10px;padding:6px 14px;font-size:13px">Retry</button></div>`;
      const retryBtn = $("#cvRetryHomeBtn");
      if (retryBtn) {
        retryBtn.onclick = () => {
          retryBtn.disabled = true;
          retryBtn.textContent = "Loading…";
          init();
        };
      }
      statusEl.hidden = true;
      return;
    }

    const initialCount = 2;
    const firstBatch = allShelves.slice(0, initialCount);
    const restBatch = allShelves.slice(initialCount);
    sectionsRoot.innerHTML = firstBatch.map((s, idx) => buildShelfHtml(s, idx)).join("");
    statusEl.hidden = true;

    const observeCuratedCollections = () => {
      const colShelf = sectionsRoot.querySelector('.cv-collection-card[data-needs-hydrate="1"]')?.closest(".cv-section");
      if (!colShelf) return;
      if ("IntersectionObserver" in window) {
        const colObs = new IntersectionObserver(entries => {
          if (entries.some(en => en.isIntersecting)) {
            colObs.disconnect();
            hydrateCuratedCollectionPosters();
          }
        }, { rootMargin: "320px 0px" });
        colObs.observe(colShelf);
      } else {
        setTimeout(() => hydrateCuratedCollectionPosters(), 1400);
      }
    };
    observeCuratedCollections();

    if (restBatch.length) {
      let cursor = 0;
      const chunkSize = 2;
      const sentinel = document.createElement("div");
      sentinel.id = "cvShelfSentinel";
      sentinel.style.height = "1px";
      sectionsRoot.appendChild(sentinel);

      const appendNextChunk = () => {
        if (!isHomeView || !sentinel.isConnected) return;
        const slice = restBatch.slice(cursor, cursor + chunkSize);
        if (!slice.length) {
          shelfObserver?.disconnect();
          shelfObserver = null;
          sentinel.remove();
          return;
        }
        const offset = initialCount + cursor;
        cursor += slice.length;
        sentinel.insertAdjacentHTML("beforebegin", slice.map((s, idx) => buildShelfHtml(s, offset + idx)).join(""));
        if (slice.some(s => s?.isCollectionShelf)) {
          observeCuratedCollections();
        }
        if (cursor >= restBatch.length) {
          shelfObserver?.disconnect();
          shelfObserver = null;
          sentinel.remove();
        }
      };

      if ("IntersectionObserver" in window) {
        shelfObserver = new IntersectionObserver(entries => {
          if (entries.some(en => en.isIntersecting)) {
            appendNextChunk();
          }
        }, { rootMargin: "360px 0px" });
        shelfObserver.observe(sentinel);
      } else {
        const scheduleNext = () => {
          shelfAppendTimer = setTimeout(() => {
            appendNextChunk();
            if (cursor < restBatch.length && isHomeView) scheduleNext();
          }, 120);
        };
        scheduleNext();
      }
    }
  }

  const TAB_CACHE_KEY = "cv_tab_cache_v1";
  const TAB_CACHE_TTL_MS = 5 * 60 * 1000;
  function readTabCache(key) {
    try {
      const m = JSON.parse(sessionStorage.getItem(TAB_CACHE_KEY) || "{}");
      const hit = m[key];
      if (hit && hit.ts && Date.now() - hit.ts < TAB_CACHE_TTL_MS && Array.isArray(hit.items)) return hit;
    } catch {}
    return null;
  }
  function writeTabCache(key, items, hasMore) {
    if (!Array.isArray(items) || !items.length) return;
    try {
      const m = JSON.parse(sessionStorage.getItem(TAB_CACHE_KEY) || "{}");
      delete m[key];
      m[key] = { ts: Date.now(), items: items.slice(0, 36), hasMore: Boolean(hasMore) };
      const ks = Object.keys(m);
      while (ks.length > 8) delete m[ks.shift()];
      sessionStorage.setItem(TAB_CACHE_KEY, JSON.stringify(m));
    } catch {}
  }

  function paintFilteredTab(tabKey, label, items, appendPage, hasMore) {
    statusEl.hidden = true;
    sectionsRoot.innerHTML = `
      <section class="cv-section">
        <div class="cv-section-header">
          <div class="cv-section-title-group">
            <h2 class="cv-section-title">${esc(label)}</h2>
            <span class="cv-section-sub tabular-nums">· ${items.length} titles</span>
          </div>
          <a class="cv-more-link" href="${tabKey === "trending" ? "catalog.html?category=%2Fmostwatch%2F7d" : `catalog.html?category=${encodeURIComponent(tabKey)}`}">View A–Z ›</a>
        </div>
        ${items.length ? `<div class="cv-poster-grid">${items.map((item, idx) => cardMarkup(item, idx < 6, idx < 4)).join("")}</div>` : `<div class="cv-status-banner">No titles found in ${esc(label)}.</div>`}
        ${hasMore ? `<div style="display:flex;justify-content:center;padding:20px 0 6px"><button type="button" class="cv-btn-glass" id="cvTabLoadMore">Load More Titles</button></div>` : ""}
      </section>
    `;
    const loadMoreBtn = $("#cvTabLoadMore");
    if (loadMoreBtn) {
      loadMoreBtn.onclick = () => {
        loadMoreBtn.disabled = true;
        loadMoreBtn.textContent = "Loading…";
        renderFilteredTab(tabKey, label, appendPage + 1, items);
      };
    }
  }

  async function renderFilteredTab(tabKey, label, appendPage = 1, existingItems = []) {
    isHomeView = false;
    if (shelfObserver) {
      shelfObserver.disconnect();
      shelfObserver = null;
    }
    if (shelfAppendTimer) {
      clearTimeout(shelfAppendTimer);
      shelfAppendTimer = 0;
    }
    clearInterval(spotlightTimer);
    heroEl.hidden = true;
    catSection.hidden = true;
    if (platformEl) platformEl.hidden = true;
    if (liveSportsEl) liveSportsEl.hidden = true;
    if (reelsEl) reelsEl.hidden = true;
    if (updates24hEl) updates24hEl.hidden = true;

    let paintedCached = false;
    if (appendPage === 1) {
      const cached = readTabCache(tabKey);
      if (cached) {
        paintFilteredTab(tabKey, label, sortNewestFirst(dedupeList(cached.items)), 1, cached.hasMore);
        paintedCached = true;
      } else {
        statusEl.hidden = false;
        statusEl.textContent = `Loading ${label}…`;
        sectionsRoot.innerHTML = "";
      }
    }

    try {
      const endpoint =
        tabKey === "trending"
          ? `/api/movie-api/trending?page=${appendPage}&perPage=30`
          : `/api/movie-api/catalog?category=${encodeURIComponent(tabKey)}&page=${appendPage}`;
      const r = await fetchTimed(endpoint, {}, 10000);
      const d = await r.json();
      if (isHomeView) return;
      const incoming = (Array.isArray(d?.items) ? d.items : []).filter(x => x && !isNigerian(x));
      const merged = dedupeList([...existingItems, ...incoming]);
      const items = sortNewestFirst(merged);
      const newlyAdded = merged.length - existingItems.length;
      const explicitHasMore = typeof d?.hasMore === "boolean" ? d.hasMore : null;
      const hasMore = newlyAdded > 0 && (
        explicitHasMore !== null
          ? explicitHasMore
          : Boolean((d?.maxPage && appendPage < Number(d.maxPage)) || incoming.length >= 18)
      );
      if (appendPage === 1 && items.length) {
        writeTabCache(tabKey, items, hasMore);
      }
      if (!paintedCached || window.scrollY < 160) {
        paintFilteredTab(tabKey, label, items, appendPage, hasMore);
      }
    } catch {
      if (!paintedCached) statusEl.textContent = `Could not load ${label}. Please try again.`;
    }
  }

  function closeMoreDropdown() {
    if (!moreDropdown || moreDropdown.hidden) return;
    moreDropdown.hidden = true;
    $$("[data-more-trigger]").forEach(btn => btn.setAttribute("aria-expanded", "false"));
  }

  function openMoreDropdown(trigger) {
    if (!moreDropdown || !trigger) return;
    const isSameOpen = !moreDropdown.hidden && moreDropdown._trigger === trigger;
    if (isSameOpen) {
      closeMoreDropdown();
      return;
    }
    moreDropdown._trigger = trigger;
    moreDropdown.hidden = false;
    $$("[data-more-trigger]").forEach(btn => btn.setAttribute("aria-expanded", btn === trigger ? "true" : "false"));

    const rect = trigger.getBoundingClientRect();
    const dropWidth = Math.min(440, window.innerWidth - 24);
    moreDropdown.style.width = `${dropWidth}px`;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - dropWidth - 12));
    const top = Math.min(rect.bottom + 8, window.innerHeight - 160);
    moreDropdown.style.left = `${left}px`;
    moreDropdown.style.top = `${top}px`;
  }

  function setActiveTab(tabKey) {
    $$("[data-home-tab]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.homeTab === tabKey);
    });
  }

  document.addEventListener("click", e => {
    const remindBtn = e.target.closest("[data-sports-remind]");
    if (remindBtn) {
      e.preventDefault();
      e.stopPropagation();
      const key = remindBtn.dataset.sportsRemind || "";
      const name = remindBtn.dataset.sportsName || "Match";
      const active = toggleSportsReminder(key, name);
      remindBtn.classList.toggle("active", active);
      const labelSpan = remindBtn.querySelector("span");
      if (labelSpan) labelSpan.textContent = active ? "Notified" : "Notify Me";
      return;
    }

    const reqTrigger = e.target.closest("#cvRequestMovieBtn, [data-open-request-modal]");
    if (reqTrigger) {
      e.preventDefault();
      e.stopPropagation();
      closeMoreDropdown();
      closeNotifPopover();
      openMovieRequestModal();
      return;
    }

    const bellBtn = e.target.closest("#cvNotifBtn");
    if (bellBtn) {
      e.preventDefault();
      e.stopPropagation();
      closeMoreDropdown();
      toggleNotifPopover(bellBtn);
      return;
    }
    if (notifPopoverEl && !notifPopoverEl.hidden && !e.target.closest("#cvNotifPopover")) {
      closeNotifPopover();
    }

    const moreBtn = e.target.closest("[data-more-trigger]");
    if (moreBtn) {
      e.preventDefault();
      e.stopPropagation();
      closeNotifPopover();
      openMoreDropdown(moreBtn);
      return;
    }
    if (moreDropdown && !moreDropdown.hidden && !e.target.closest("#cvMoreDropdown")) {
      closeMoreDropdown();
    }

    const tabBtn = e.target.closest("button[data-home-tab]");
    if (tabBtn) {
      closeMoreDropdown();
      const tabKey = tabBtn.dataset.homeTab;
      setActiveTab(tabKey);
      if (tabKey === "home") {
        renderHomeView();
      } else {
        renderFilteredTab(tabKey, tabBtn.textContent.trim());
      }
    }
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      closeSpotlightDetails();
      closeMoreDropdown();
      closeNotifPopover();
      closeMovieRequestModal();
    }
  });

  window.addEventListener("resize", () => {
    closeMoreDropdown();
    closeNotifPopover();
  }, { passive: true });

  async function loadSportsPreview(delayFetchMs = 0, forceFresh = false) {
    let hasCached = false;
    if (!forceFresh) {
      try {
        const c = JSON.parse(localStorage.getItem("cv_sports_cache_v1") || "null");
        if (c && c.ts && Date.now() - c.ts < 60 * 1000 && Array.isArray(c.channels) && c.channels.length) {
          sportsChannels = c.channels;
          sportsFeedLoading = false;
          sportsFeedFailed = false;
          renderLiveSportsSection();
          hasCached = true;
        }
      } catch {}
    }
    if (!hasCached) renderLiveSportsSection();
    const hasStream = ch => Boolean(
      ch?.streamUrl ||
      ch?.playUrl ||
      ch?.url ||
      ch?.playPath ||
      (Array.isArray(ch?.playSource) && ch.playSource.some(s => Boolean(typeof s === "string" ? s : (s?.url || s?.playUrl || s?.streamUrl || s?.path))))
    );
    const fetchDirectSportsFallback = async () => {
      const hosts = ["https://h5-sport-api.aoneroom.com", "https://h5-api.aoneroom.com"];
      for (const host of hosts) {
        try {
          const r = await fetch(`${host}/wefeed-h5api-bff/live/match-list-v5`, {
            headers: { Accept: "application/json" },
            cache: "no-store"
          });
          if (!r.ok) continue;
          const j = await r.json().catch(() => null);
          const raw = Array.isArray(j?.data?.list) ? j.data.list : [];
          if (!raw.length) continue;
          return raw.map(m => {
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
            return {
              id: String(m.id || ""),
              name: `${t1} vs ${t2}${scoreText}`,
              title: `${t1} vs ${t2}${scoreText}`,
              team1Name: t1,
              team2Name: t2,
              team1Score: s1 !== "" ? String(s1) : "",
              team2Score: s2 !== "" ? String(s2) : "",
              team1: m.team1 || null,
              team2: m.team2 || null,
              logo: m.team1?.avatar || m.team2?.avatar || "",
              streamUrl: proxiedUrl,
              playUrl: proxiedUrl,
              url: proxiedUrl,
              playSource: Array.isArray(m.playSource) ? m.playSource : [],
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
          });
        } catch {}
      }
      return [];
    };

    const fetchFresh = async () => {
      try {
        const r = await fetchTimed("/api/movie-api/sports", { cache: "no-store" }, 8000);
        const d = await r.json().catch(() => null);
        let list = Array.isArray(d?.channels) && d.channels.length
          ? d.channels
          : (Array.isArray(d?.matches) && d.matches.length ? d.matches : []);
        if (!list.length) {
          list = await fetchDirectSportsFallback();
        }
        sportsFeedLoading = false;
        sportsFeedFailed = !list.length && !r.ok;
        if (list.length) {
          sportsChannels = [...list].sort((a, b) => {
            const sa = (a?.live ? 2 : 0) + (hasStream(a) ? 1 : 0);
            const sb = (b?.live ? 2 : 0) + (hasStream(b) ? 1 : 0);
            return sb - sa;
          });
          try { localStorage.setItem("cv_sports_cache_v1", JSON.stringify({ ts: Date.now(), channels: sportsChannels.slice(0, 24) })); } catch {}
        }
      } catch {
        const directList = await fetchDirectSportsFallback().catch(() => []);
        sportsFeedLoading = false;
        if (directList.length) {
          sportsChannels = directList;
          sportsFeedFailed = false;
          try { localStorage.setItem("cv_sports_cache_v1", JSON.stringify({ ts: Date.now(), channels: sportsChannels.slice(0, 24) })); } catch {}
        } else {
          sportsFeedFailed = true;
        }
      } finally {
        renderLiveSportsSection();
      }
    };
    if (delayFetchMs > 0 && !hasCached) {
      setTimeout(fetchFresh, delayFetchMs);
    } else {
      fetchFresh();
    }
  }

  async function loadAllCategories(skipNetworkIfCached = false) {
    let hasCached = false;
    try {
      const c = JSON.parse(localStorage.getItem("cv_categories_cache_v1") || "null");
      if (c && c.ts && Date.now() - c.ts < 60 * 60 * 1000 && Array.isArray(c.val) && c.val.length) {
        renderMoreCategories(c.val);
        hasCached = true;
      }
    } catch {}
    if (skipNetworkIfCached && hasCached) return;
    try {
      const r = await fetchTimed("/api/movie-api/categories", { priority: "low" }, 8000);
      const d = await r.json();
      if (r.ok && d?.ok && Array.isArray(d.categories) && d.categories.length) {
        try { localStorage.setItem("cv_categories_cache_v1", JSON.stringify({ ts: Date.now(), val: d.categories })); } catch {}
        renderMoreCategories(d.categories);
      }
    } catch {}
  }

  function hasHomeContent(payload) {
    if (!payload || payload.ok !== true) return false;
    const curatedCount = payload.curated && typeof payload.curated === "object"
      ? Object.values(payload.curated).some(v => Array.isArray(v) && v.length > 0)
      : false;
    return Boolean(
      (Array.isArray(payload.banners) && payload.banners.length > 0) ||
      (Array.isArray(payload.recentlyUploaded) && payload.recentlyUploaded.length > 0) ||
      (Array.isArray(payload.mlbdSections) && payload.mlbdSections.length > 0) ||
      (Array.isArray(payload.sections) && payload.sections.length > 0) ||
      (Array.isArray(payload.trending) && payload.trending.length > 0) ||
      curatedCount
    );
  }

  function isFullHomeContent(payload) {
    if (!hasHomeContent(payload) || payload?.isMockFallback || payload?.__partialBoot) return false;
    const hasMb = Boolean(
      ((Array.isArray(payload.sections) && payload.sections.length >= 2) || (Array.isArray(payload.curated?.hindiMovies) && payload.curated.hindiMovies.length >= 4)) &&
      ((Array.isArray(payload.trending) && payload.trending.length >= 4) || (Array.isArray(payload.curated?.southIndian) && payload.curated.southIndian.length >= 4))
    );
    const hasMlbd = Boolean(
      Array.isArray(payload.mlbdSections) &&
      payload.mlbdSections.length >= 2 &&
      payload.mlbdContentSource !== "archive" &&
      ((Array.isArray(payload.mlbdLatest) && payload.mlbdLatest.length >= 4) || (Array.isArray(payload.mlbdTrending) && payload.mlbdTrending.length >= 4))
    );
    return hasMb && hasMlbd;
  }

  function countHomeShelves(payload) {
    if (!payload || payload.ok !== true) return 0;
    const curatedShelves = payload.curated && typeof payload.curated === "object"
      ? Object.values(payload.curated).filter(v => Array.isArray(v) && v.length > 0).length
      : 0;
    return (
      (Array.isArray(payload.mlbdSections) ? payload.mlbdSections.length : 0) +
      (Array.isArray(payload.sections) ? payload.sections.length : 0) +
      curatedShelves
    );
  }

  function homeFeedSignature(payload) {
    if (!payload || typeof payload !== "object") return "";
    const headKey = arr => {
      const first = Array.isArray(arr) ? arr[0] : null;
      return first ? String(first.path || first.subjectId || first.title || "") : "";
    };
    return [
      headKey(payload.banners),
      headKey(payload.recentlyUploaded),
      headKey(payload.mlbdLatest),
      headKey(payload.mlbdTrending)
    ].join("|");
  }

  function isUsableHomeSnapshot(payload) {
    if (!hasHomeContent(payload) || payload?.isMockFallback) return false;
    return true;
  }

  function readCachedHomeSnapshot(allowExpired = false) {
    try {
      const raw = localStorage.getItem(HOME_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.data || !parsed.savedAt) return null;
      const maxTtl = isFullHomeContent(parsed.data) ? HOME_CACHE_TTL_MS : 90 * 1000;
      if (!allowExpired && Date.now() - Number(parsed.savedAt) > maxTtl) return null;
      if (!isUsableHomeSnapshot(parsed.data)) {
        localStorage.removeItem(HOME_CACHE_KEY);
        return null;
      }
      return parsed.data;
    } catch {
      return null;
    }
  }

  function writeCachedHomeSnapshot(payload) {
    if (!isUsableHomeSnapshot(payload)) return;
    try {
      const trimList = (arr, n = 18) => (Array.isArray(arr) ? arr.slice(0, n) : []);
      const slimCurated = {};
      if (payload.curated && typeof payload.curated === "object") {
        for (const k of Object.keys(payload.curated)) {
          if (Array.isArray(payload.curated[k])) slimCurated[k] = trimList(payload.curated[k], 16);
        }
      }
      const snapshot = {
        ok: true,
        mlbdDirectAvailable: payload.mlbdDirectAvailable !== false,
        mlbdContentSource: payload.mlbdContentSource || "live",
        heroSlot: payload.heroSlot || getHeroRotationSlot(),
        heroPool: trimList(payload.heroPool, 48),
        banners: trimList(payload.banners, 8),
        recentlyUploaded: trimList(payload.recentlyUploaded, 20),
        mlbdLatest: trimList(payload.mlbdLatest, 18),
        trending: trimList(payload.trending, 18),
        mlbdBangla: trimList(payload.mlbdBangla, 18),
        mlbdTrending: trimList(payload.mlbdTrending, 18),
        mlbdSections: trimList(payload.mlbdSections, 14).map(s => ({ ...s, items: trimList(s?.items, 16) })),
        sections: trimList(payload.sections, 16).map(s => ({ ...s, items: trimList(s?.items, 16) })),
        curated: slimCurated,
        upcoming: trimList(payload.upcoming, 14),
        categories: Array.isArray(payload.categories) ? payload.categories.slice(0, 80) : []
      };
      localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), data: snapshot }));
    } catch {}
  }

  let reelsPreviewItems = [];
  let updates24hItems = [];

  function formatReelDur(sec) {
    const n = Number(sec || 0);
    if (!Number.isFinite(n) || n <= 0) return "";
    return `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, "0")}`;
  }

  function renderReelsPreview() {
    if (!reelsEl) return;
    if (!isHomeView || !reelsPreviewItems.length) {
      reelsEl.hidden = true;
      return;
    }
    const lang = getApiLang();
    reelsEl.hidden = false;
    reelsEl.innerHTML = `
      <div class="cv-section-header">
        <div class="cv-section-title-group">
          <h2 class="cv-section-title">🎬 Trailer Reels &amp; ShortTV</h2>
          <span class="cv-section-sub">Vertical HD clips</span>
        </div>
        <a class="cv-more-link" href="reels.html">Watch All ›</a>
      </div>
      <div class="cv-shelf-row">
        ${reelsPreviewItems.slice(0, 14).map((r, idx) => {
          const poster = safeImg(posterOf(r));
          const dur = formatReelDur(r.durationSec);
          const tag = r.reelType === "shorttv" ? "ShortTV" : "Trailer";
          const href = `reels.html?id=${encodeURIComponent(String(r.id || r.subjectId || ""))}&type=${encodeURIComponent(r.reelType === "shorttv" ? "shorttv" : "all")}&lang=${encodeURIComponent(lang)}`;
          return `
            <a class="cv-reels-card" href="${esc(href)}" aria-label="${esc(r.title || "Watch Reel")}">
              <div class="cv-reels-thumb">
                ${poster ? `<img ${posterImgAttrs(poster, rawPosterOf(r), r.title || "Reel", idx < 4, false)}>` : `<div class="cv-card-fallback"><b>▶</b></div>`}
                <span class="cv-reels-card-badge">${esc(tag)}</span>
                ${dur ? `<span class="cv-reels-card-dur tabular-nums">${esc(dur)}</span>` : ""}
                <span class="cv-reels-card-play" aria-hidden="true">▶</span>
              </div>
              <div class="cv-card-meta">
                <h3 class="cv-card-title">${esc(r.title || "Untitled Reel")}</h3>
                <div class="cv-card-sub">${esc([r.year, r.episode ? `Ep ${r.episode}` : "", r.genre].filter(Boolean).join(" · ") || "CinePulse Reels")}</div>
              </div>
            </a>
          `;
        }).join("")}
      </div>
    `;
  }

  async function loadReelsPreview() {
    if (!reelsEl) return;
    try {
      const lang = getApiLang();
      const r = await fetchTimed(`/api/movie-api/reels?type=all&page=1&lang=${encodeURIComponent(lang)}`, { priority: "low" }, 8000);
      const d = await r.json();
      if (r.ok && d?.ok && Array.isArray(d.items) && d.items.length) {
        reelsPreviewItems = d.items.filter(x => x && (x.playUrl || x.videoUrl || x.directVideoUrl || x.path || x.subjectId));
        renderReelsPreview();
      }
    } catch {}
  }

  function renderUpdates24hPreview() {
    if (!updates24hEl) return;
    if (!isHomeView || !updates24hItems.length) {
      updates24hEl.hidden = true;
      return;
    }
    updates24hEl.hidden = false;
    updates24hEl.innerHTML = `
      <div class="cv-section-header">
        <div class="cv-section-title-group">
          <h2 class="cv-section-title">⚡ Last 24h Updates</h2>
          <span class="cv-section-sub tabular-nums">· ${updates24hItems.length} fresh releases</span>
        </div>
        <a class="cv-more-link" href="catalog.html?category=%2Fupdates-24h">View All ›</a>
      </div>
      <div class="cv-shelf-row">
        ${updates24hItems.slice(0, 18).map((item, idx) => cardMarkup(item, idx < 4, false)).join("")}
      </div>
    `;
  }

  async function loadUpdates24hPreview() {
    if (!updates24hEl) return;
    try {
      const lang = getApiLang();
      const r = await fetchTimed(`/api/movie-api/updates-24h?lang=${encodeURIComponent(lang)}`, { priority: "low" }, 8000);
      const d = await r.json();
      if (r.ok && d?.ok && Array.isArray(d.items) && d.items.length) {
        updates24hItems = dedupeList(d.items).filter(x => safeImg(posterOf(x)));
        renderUpdates24hPreview();
      }
    } catch {}
  }

  async function init({ forceFresh = false } = {}) {
    const lang = getApiLang();
    if (homeLangSelect) homeLangSelect.value = lang;
    const langCacheKey = `${HOME_CACHE_KEY}:${lang}`;
    const homeUrl = lang && lang !== "en" ? `/api/movie-api/home?lang=${encodeURIComponent(lang)}` : "/api/movie-api/home";

    renderCategories();
    let cachedHome = null;
    if (!forceFresh) {
      if (lang === "en") {
        // Render the last good catalog immediately; the fresh API response below
        // replaces it in the background, even when this snapshot is past its TTL.
        cachedHome = readCachedHomeSnapshot(true);
      } else {
        try {
          const parsed = JSON.parse(localStorage.getItem(langCacheKey) || "null");
          if (parsed && parsed.data && parsed.savedAt && hasHomeContent(parsed.data)) {
            cachedHome = parsed.data;
          }
        } catch {}
      }
    }

    let renderedFromCache = false;
    if (cachedHome) {
      homeData = cachedHome;
      if (Array.isArray(cachedHome.categories) && cachedHome.categories.length) {
        renderMoreCategories(cachedHome.categories);
      }
      renderHomeView();
      renderedFromCache = true;
    } else {
      statusEl.hidden = false;
      statusEl.textContent = "Loading featured movies and dramas…";
    }

    loadSportsPreview(renderedFromCache ? 600 : 1000);
    setTimeout(() => loadReelsPreview(), renderedFromCache ? 2200 : 2800);
    setTimeout(() => loadUpdates24hPreview(), renderedFromCache ? 2600 : 3200);

    if (!window.__cvWatchLinkPrefetchBound) {
      window.__cvWatchLinkPrefetchBound = true;
      const prefetchedWatch = new Set();
      let hoverTimer = 0;
      let prefetchInFlight = false;
      const warmWatchDetails = anchor => {
        if (!anchor || prefetchInFlight || navigator.onLine === false) return;
        const conn = navigator.connection;
        if (conn && (conn.saveData || /(?:^|-)[23]g$/i.test(String(conn.effectiveType || "")))) return;
        const href = anchor.getAttribute("href") || "";
        if (!href.includes("watch.html")) return;
        try {
          const u = new URL(href, location.href);
          const p = u.searchParams.get("path") || "";
          const t = u.searchParams.get("title") || "";
          if (!p || prefetchedWatch.has(p) || prefetchedWatch.size > 12) return;
          prefetchedWatch.add(p);
          prefetchInFlight = true;
          const dUrl = `/api/movie-api/details?path=${encodeURIComponent(p)}&title=${encodeURIComponent(t)}`;
          fetch(dUrl, { priority: "low", cache: "default", headers: { Accept: "application/json" } })
            .catch(() => {})
            .finally(() => { prefetchInFlight = false; });
        } catch {
          prefetchInFlight = false;
        }
      };
      document.addEventListener("pointerenter", ev => {
        if (ev.pointerType !== "mouse") return;
        const a = ev.target?.closest?.('a[href*="watch.html"]');
        if (!a) return;
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => warmWatchDetails(a), 220);
      }, true);
      document.addEventListener("pointerleave", ev => {
        if (ev.pointerType !== "mouse") return;
        if (ev.target?.closest?.('a[href*="watch.html"]')) {
          clearTimeout(hoverTimer);
        }
      }, true);
    }

    try {
      let d = null;
      if (!forceFresh && window.__CV_INITIAL_HOME__) {
        const inlineCand = window.__CV_INITIAL_HOME__;
        window.__CV_INITIAL_HOME__ = null;
        window.__cvHomePreload = null;
        if (inlineCand?.ok === true && hasHomeContent(inlineCand)) {
          d = inlineCand;
        }
      } else if (!forceFresh) {
        const pre = window.__cvHomePreload;
        if (pre) {
          window.__cvHomePreload = null;
          const preCand = await pre.catch(() => null);
          if (preCand?.ok === true && hasHomeContent(preCand)) {
            d = preCand;
          }
        }
      }
      if (!d || d.ok !== true || !hasHomeContent(d)) {
        const retryUrls = [
          homeUrl,
          homeUrl.includes("?") ? `${homeUrl}&fresh=1` : `${homeUrl}?fresh=1`
        ];
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const targetUrl = attempt === 0 ? retryUrls[0] : retryUrls[1];
            const r = await fetchTimed(
              targetUrl,
              {
                headers: { Accept: "application/json" },
                cache: attempt === 0 && !forceFresh ? "default" : "no-store"
              },
              10000
            );
            const cand = await r.json().catch(() => null);
            if (r.ok && cand?.ok === true && hasHomeContent(cand)) {
              d = cand;
              break;
            }
            if (attempt === 0) {
              await new Promise(resolve => setTimeout(resolve, 900));
            } else {
              throw new Error(cand?.error || (r.ok ? "Catalog updating, please retry" : `HTTP ${r.status || 502}`));
            }
          } catch (fetchErr) {
            if (attempt === 1) throw fetchErr;
            await new Promise(resolve => setTimeout(resolve, 900));
          }
        }
      }

      const applyHomePayload = (nextPayload, { allowIfScrolled = false } = {}) => {
        const hadPrev = Boolean(renderedFromCache || homeData);
        const prevRenderedSig = hadPrev ? homeFeedSignature(homeData) : "";
        const nextSig = homeFeedSignature(nextPayload);
        const upgraded = Boolean(
          hadPrev && (
            (!isFullHomeContent(homeData) && isFullHomeContent(nextPayload)) ||
            countHomeShelves(nextPayload) > countHomeShelves(homeData) ||
            (nextPayload.recentlyUploaded?.length || 0) > (homeData?.recentlyUploaded?.length || 0) ||
            (nextSig && prevRenderedSig && nextSig !== prevRenderedSig)
          )
        );
        homeData = nextPayload;
        if (lang === "en") {
          if (!nextPayload.__partialBoot) writeCachedHomeSnapshot(nextPayload);
        } else if (!nextPayload.__partialBoot) {
          try { localStorage.setItem(langCacheKey, JSON.stringify({ savedAt: Date.now(), data: nextPayload })); } catch {}
        }
        if (Array.isArray(nextPayload.categories) && nextPayload.categories.length) {
          try { localStorage.setItem("cv_categories_cache_v1", JSON.stringify({ ts: Date.now(), val: nextPayload.categories })); } catch {}
          renderMoreCategories(nextPayload.categories);
        } else {
          loadAllCategories(true);
        }
        const shouldRepaint = !renderedFromCache || upgraded || (allowIfScrolled && countHomeShelves(nextPayload) >= countHomeShelves(homeData));
        if (isHomeView && shouldRepaint && (upgraded || allowIfScrolled || !renderedFromCache || window.scrollY < 180)) {
          const prevY = window.scrollY;
          renderHomeView();
          if ((upgraded || allowIfScrolled) && prevY > 0) {
            window.scrollTo(0, prevY);
          }
        }
      };

      applyHomePayload(d);

      if (!isFullHomeContent(d)) {
        await new Promise(resolve => setTimeout(resolve, d?.__partialBoot ? 650 : 2200));
        const r2 = await fetchTimed(homeUrl, { headers: { Accept: "application/json" }, cache: d?.__partialBoot ? "default" : "no-store" }, 10000);
        const d2 = await r2.json().catch(() => null);
        if (r2.ok && d2?.ok === true && (isFullHomeContent(d2) || countHomeShelves(d2) > countHomeShelves(homeData))) {
          applyHomePayload(d2, { allowIfScrolled: true });
        }
      }
    } catch (err) {
      loadAllCategories(false);
      if (!renderedFromCache) {
        const offlineSnapshot = readCachedHomeSnapshot(true);
        if (offlineSnapshot) {
          homeData = offlineSnapshot;
          renderHomeView();
          renderedFromCache = true;
        }
      }
      if (!renderedFromCache) {
        const bootSk = $("#cvBootSkeleton");
        if (bootSk) bootSk.remove();
        statusEl.hidden = false;
        const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
        statusEl.innerHTML = isOffline
          ? `আপনি এখন Offline আছেন · সেভ করা ভিডিও দেখুন: <a class="cv-btn-glass" href="saved.html?tab=offline" style="margin-left:8px;padding:6px 14px;font-size:13px;text-decoration:none">📥 Offline Videos</a> <button type="button" id="cvRetryHomeInitBtn" class="cv-btn-glass" style="margin-left:6px;padding:6px 14px;font-size:13px">Retry</button>`
          : `Could not load catalog (${esc(err?.message || "Network error")}). <a class="cv-btn-glass" href="saved.html?tab=offline" style="margin-left:8px;padding:6px 14px;font-size:13px;text-decoration:none">📥 Offline Videos</a> <button type="button" id="cvRetryHomeInitBtn" class="cv-btn-glass" style="margin-left:6px;padding:6px 14px;font-size:13px">Retry</button>`;
        const retryInitBtn = $("#cvRetryHomeInitBtn");
        if (retryInitBtn) {
          retryInitBtn.onclick = () => {
            retryInitBtn.disabled = true;
            retryInitBtn.textContent = "Loading…";
            init({ forceFresh: true });
          };
        }
      }
    }
  }

  homeLangSelect?.addEventListener("change", () => {
    const next = setApiLang(homeLangSelect.value);
    showToast(`Language set to ${next.toUpperCase()}`);
    init({ forceFresh: true });
  });

  window.addEventListener("cv:lang-change", ev => {
    const nextLang = ev?.detail?.lang || getApiLang();
    if (homeLangSelect && homeLangSelect.value !== nextLang) {
      homeLangSelect.value = nextLang;
      init({ forceFresh: true });
    }
  });

  // Fast poster recovery: try direct fallback once, then show clean card title block without network retry loops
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

  // === Live Notifications Bell & Popover ===
  const NOTIF_SEEN_KEY = "cv_notif_seen_at_v1";
  let notifCache = [];
  let notifPopoverEl = null;

  function renderNotifBadge() {
    const badge = $("#cvNotifBadge");
    if (!badge) return;
    let seenTs = 0;
    try { seenTs = Number(localStorage.getItem(NOTIF_SEEN_KEY) || 0); } catch {}
    const unseen = notifCache.filter(n => {
      const ts = Date.parse(n?.createdAt || "") || 0;
      return ts > seenTs;
    }).length;
    const count = unseen || (seenTs === 0 && notifCache.length ? Math.min(9, notifCache.length) : 0);
    badge.hidden = count <= 0;
    badge.textContent = count > 9 ? "9+" : String(count);
  }

  function closeNotifPopover() {
    if (!notifPopoverEl || notifPopoverEl.hidden) return;
    notifPopoverEl.hidden = true;
    $("#cvNotifBtn")?.setAttribute("aria-expanded", "false");
  }

  function renderNotifItemsHtml() {
    if (!notifCache.length) {
      return `<div style="padding:18px 14px;text-align:center;color:#94a3b8;font-size:13px">নতুন কোনো নোটিফিকেশন নেই।</div>`;
    }
    return notifCache
      .slice(0, 16)
      .map(n => {
        const href = n.path
          ? `watch.html?path=${encodeURIComponent(n.path)}&title=${encodeURIComponent(n.title || "")}`
          : "catalog.html?category=%2Fnew";
        const img = safeImg(n.poster);
        return `<a class="cv-notif-item" href="${esc(href)}">
          <div class="cv-notif-thumb">${img ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(img)}" alt="${esc(n.title || "")}">` : "🎬"}</div>
          <div class="cv-notif-copy">
            <strong>${esc(n.message || n.title || "নতুন আপডেট")}</strong>
            <small>${esc([n.quality, n.rating ? `★ ${n.rating}` : "", n.type === "ANNOUNCEMENT" ? "বিশেষ বার্তা" : ""].filter(Boolean).join(" · ") || "MovieStream BD")}</small>
          </div>
        </a>`;
      })
      .join("");
  }

  function ensureNotifPopover() {
    if (notifPopoverEl) return notifPopoverEl;
    notifPopoverEl = document.createElement("div");
    notifPopoverEl.id = "cvNotifPopover";
    notifPopoverEl.className = "cv-notif-popover";
    notifPopoverEl.hidden = true;
    notifPopoverEl.setAttribute("role", "dialog");
    notifPopoverEl.setAttribute("aria-label", "Live Notifications");
    notifPopoverEl.innerHTML = `
      <div class="cv-notif-head">
        <b>🔔 লাইভ আপডেট ও নোটিফিকেশন</b>
        <span>Auto-Sync Active</span>
      </div>
      <div class="cv-notif-list" id="cvNotifList"></div>
    `;
    document.body.appendChild(notifPopoverEl);
    return notifPopoverEl;
  }

  function toggleNotifPopover(trigger) {
    const pop = ensureNotifPopover();
    const listEl = $("#cvNotifList");
    if (!pop.hidden) {
      closeNotifPopover();
      return;
    }
    if (listEl) listEl.innerHTML = renderNotifItemsHtml();
    pop.hidden = false;
    trigger?.setAttribute("aria-expanded", "true");
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(390, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    const top = Math.min(rect.bottom + 8, window.innerHeight - 160);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    try { localStorage.setItem(NOTIF_SEEN_KEY, String(Date.now())); } catch {}
    renderNotifBadge();
    loadNotifications(true);
  }

  async function loadNotifications(refreshUi = false) {
    try {
      const r = await fetchTimed("/api/notifications", { headers: { Accept: "application/json" } }, 7000);
      const d = await r.json();
      if (r.ok && d?.ok && Array.isArray(d.notifications)) {
        notifCache = d.notifications;
        renderNotifBadge();
        if (refreshUi && notifPopoverEl && !notifPopoverEl.hidden) {
          const listEl = $("#cvNotifList");
          if (listEl) listEl.innerHTML = renderNotifItemsHtml();
        }
      }
    } catch {}
  }

  // === User Movie Request Modal ===
  function closeMovieRequestModal() {
    const modal = $("#cvMovieRequestModal");
    if (!modal) return;
    modal.remove();
    document.body.classList.remove("cv-modal-open");
  }

  async function refreshRecentRequestsList(listEl) {
    if (!listEl) return;
    try {
      const r = await fetch("/api/requests?limit=12");
      const d = await r.json();
      const items = Array.isArray(d?.requests) ? d.requests.filter(x => x.type !== "BROKEN_LINK") : [];
      listEl.innerHTML = items.length
        ? items
            .slice(0, 8)
            .map(
              reqItem => `<div class="cv-req-list-item">
                <div style="min-width:0">
                  <strong style="display:block;color:#f8fafc">${esc(reqItem.title)}</strong>
                  <small style="color:#94a3b8">${esc([reqItem.type, reqItem.language].filter(Boolean).join(" · "))}</small>
                </div>
                <span class="cv-req-badge">${esc(reqItem.status || "PENDING")}</span>
              </div>`
            )
            .join("")
        : `<div style="color:#94a3b8;font-size:12.5px">এখনও কোনো মুভি রিকোয়েস্ট জমা হয়নি। প্রথম রিকোয়েস্টটি আপনি পাঠান!</div>`;
    } catch {
      listEl.innerHTML = `<div style="color:#94a3b8;font-size:12.5px">রিকোয়েস্ট তালিকা লোড করা যায়নি।</div>`;
    }
  }

  function openMovieRequestModal() {
    closeMovieRequestModal();
    const modal = document.createElement("div");
    modal.id = "cvMovieRequestModal";
    modal.className = "cv-details-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "cvReqModalHeading");
    modal.innerHTML = `
      <div class="cv-details-backdrop" data-close-req-modal></div>
      <div class="cv-req-sheet">
        <button type="button" class="cv-details-close" data-close-req-modal aria-label="Close request modal">×</button>
        <h2 id="cvReqModalHeading" class="cv-req-title">🎬 Request Movie / Series (মুভি রিকোয়েস্ট)</h2>
        <p class="cv-req-sub">পছন্দের মুভি, ওয়েব সিরিজ বা এনিমে খুঁজে না পেলে নাম লিখে জানান—আমরা দ্রুত যুক্ত করবো।</p>
        <form id="cvReqForm" class="cv-req-form">
          <div class="cv-req-field">
            <label for="cvReqTitleInput">মুভি বা সিরিজের নাম (Title) *</label>
            <input id="cvReqTitleInput" class="cv-req-input" type="text" required minlength="2" maxlength="140" placeholder="যেমন: Pushpa 2, Taandob, Solo Leveling">
          </div>
          <div class="cv-req-row">
            <div class="cv-req-field">
              <label for="cvReqTypeSelect">ধরন (Type)</label>
              <select id="cvReqTypeSelect" class="cv-req-select">
                <option value="MOVIE">Movie (মুভি)</option>
                <option value="SERIES">Web Series / Drama</option>
                <option value="ANIME">Anime (এনিমে)</option>
              </select>
            </div>
            <div class="cv-req-field">
              <label for="cvReqLangInput">ভাষা / ডাবিং (Language)</label>
              <input id="cvReqLangInput" class="cv-req-input" type="text" maxlength="40" placeholder="যেমন: Bangla Dubbed / Hindi / Dual">
            </div>
          </div>
          <div class="cv-req-field">
            <label for="cvReqNotesInput">অতিরিক্ত তথ্য (ঐচ্ছিক)</label>
            <textarea id="cvReqNotesInput" class="cv-req-textarea" maxlength="400" placeholder="সাল, সিজন বা কোনো বিশেষ নোট থাকলে লিখুন…"></textarea>
          </div>
          <button type="submit" id="cvReqSubmitBtn" class="cv-btn-blue-grad" style="width:100%">রিকোয়েস্ট পাঠান</button>
        </form>
        <div class="cv-req-list">
          <div style="font-size:12px;font-weight:700;color:#fca5a5">সাম্প্রতিক রিকোয়েস্টসমূহ</div>
          <div id="cvReqRecentList" style="display:grid;gap:7px">
            <div style="color:#94a3b8;font-size:12.5px">লোড হচ্ছে…</div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    document.body.classList.add("cv-modal-open");

    modal.addEventListener("click", e => {
      if (e.target.closest("[data-close-req-modal]")) closeMovieRequestModal();
    });

    const listEl = $("#cvReqRecentList");
    refreshRecentRequestsList(listEl);

    $("#cvReqForm")?.addEventListener("submit", async e => {
      e.preventDefault();
      const title = $("#cvReqTitleInput")?.value?.trim() || "";
      const type = $("#cvReqTypeSelect")?.value || "MOVIE";
      const language = $("#cvReqLangInput")?.value?.trim() || "Any";
      const notes = $("#cvReqNotesInput")?.value?.trim() || "";
      const btn = $("#cvReqSubmitBtn");
      if (title.length < 2) {
        showToast("সঠিক নাম লিখুন");
        return;
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = "পাঠানো হচ্ছে…";
      }
      try {
        const r = await fetch("/api/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, type, language, notes })
        });
        const d = await r.json();
        if (!r.ok || !d?.ok) throw new Error(d?.error || "Submit failed");
        showToast("আপনার রিকোয়েস্ট সফলভাবে জমা হয়েছে!");
        e.target.reset();
        await refreshRecentRequestsList(listEl);
      } catch (err) {
        showToast(err?.message || "রিকোয়েস্ট পাঠানো যায়নি");
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "রিকোয়েস্ট পাঠান";
        }
      }
    });
    $("#cvReqTitleInput")?.focus();
  }

  // === Real-Time SSE Auto-Sync Listener ===
  let liveEventSource = null;
  let liveEventErrCount = 0;
  function connectLiveEvents() {
    if (typeof EventSource === "undefined" || navigator.onLine === false || liveEventSource) return;
    try {
      const es = new EventSource("/api/v1/events");
      liveEventSource = es;
      es.addEventListener("open", () => {
        liveEventErrCount = 0;
      });
      es.addEventListener("error", () => {
        liveEventErrCount += 1;
        if (liveEventErrCount >= 2 || es.readyState === EventSource.CLOSED) {
          try { es.close(); } catch {}
          if (liveEventSource === es) liveEventSource = null;
        }
      });
      es.addEventListener("catalog_update", ev => {
        try {
          const d = JSON.parse(ev.data || "{}");
          const incoming = Array.isArray(d.newItems) ? d.newItems : [];
          if (!incoming.length) return;
          if (homeData && typeof homeData === "object") {
            homeData.recentlyUploaded = dedupeList([...incoming, ...(homeData.recentlyUploaded || [])]).slice(0, 20);
            if (isHomeView && window.scrollY < 260) {
              renderHomeView();
            }
          }
          loadNotifications(true);
          showToast(`লাইভ আপডেট: ${d.totalAdded || incoming.length}টি নতুন কনটেন্ট যুক্ত হয়েছে!`);
        } catch {}
      });
      es.addEventListener("notification", ev => {
        try {
          const entry = JSON.parse(ev.data || "{}");
          if (entry && entry.id) {
            notifCache = [entry, ...notifCache.filter(x => x.id !== entry.id)].slice(0, 24);
            renderNotifBadge();
            if (notifPopoverEl && !notifPopoverEl.hidden) {
              const listEl = $("#cvNotifList");
              if (listEl) listEl.innerHTML = renderNotifItemsHtml();
            }
            showToast(entry.title || entry.message || "নতুন নোটিফিকেশন!");
          }
        } catch {}
      });
    } catch {}
  }

  window.addEventListener("online", () => {
    connectLiveEvents();
    if (!homeData) init({ forceFresh: true });
  });

  const checkHeroSlotRotation = () => {
    if (!isHomeView || !homeData) return;
    const nextSlot = getHeroRotationSlot();
    if (lastRenderedHeroSlot >= 0 && nextSlot !== lastRenderedHeroSlot) {
      const prevY = window.scrollY;
      renderHomeView();
      if (prevY > 0) window.scrollTo(0, prevY);
      if (navigator.onLine !== false) {
        init({ forceFresh: true });
      }
    }
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkHeroSlotRotation();
  });
  setInterval(checkHeroSlotRotation, 60 * 1000);

  init();
  setTimeout(() => {
    loadNotifications(false);
    connectLiveEvents();
  }, 3400);
})();

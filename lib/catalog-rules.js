const NIGERIAN_COUNTRY_RE = /\b(?:nigeria|nollywood|ghana)\b/i;
const NIGERIAN_SECTION_RE = /\b(?:nollywood|must-watch\s*black\s*shows?|black\s*cinema|black\s*shows?)\b|bet\+/i;
const NIGERIAN_CONTENT_RE = /\b(?:nollywood|nigeria|nigerian|yoruba|igbo|hausa|naija|lagos|abuja|ekiti|enugu|anambra|ibadan|ogun|kano|odunlade|adekola|funke\s+akindele|iyabo\s+ojo|toyi?n\s+abraham|mercy\s+johnson|patience\s+ozokwor|aki\s+and\s+pawpaw|osita\s+iheme|chinedu\s+ikedieze|pete\s+edochie|ramsey\s+nouah|genevieve\s+nnaji|omoni\s+oboli|rini\s+okorie|bimbo\s+ademoye|destiny\s+etiko|yul\s+edochie|zubby\s+michael|frederick\s+leonard|maurice\s+sam|sonia\s+uche|clinton\s+joshua|ruth\s+kadiri|uche\s+nancy|chidi\s+mokeme|kunle\s+afolayan|mo\s+abudu|akotagiri|jagun\s+jagun|anik[uo]lapo|omo\s+ghetto|king\s+of\s+boys|alakada|jenifa|battle\s+on\s+buka\s+street|a\s+tribe\s+called\s+judah|the\s+black\s+book|brotherhood\s+naija|loves?\s+in\s+lagos|chief\s+daddy|sugar\s+rush\s+lagos)\b/i;
const NIGERIAN_KNOWN_SPAM_TITLE_RE = /^(?:akotagiri|save\s+my\s+life\s*2|the\s+wrong\s+boyfriend|love\s+is\s+blind|husband\s+on\s+lease|his\s+unloved\s+wife|unbreakable\s+bonds|to\s+love\s+and\s+cherish|a\s+father'?s\s+love|bound\s+by\s+destiny)$/i;

const SEARCH_STOP_WORDS = new Set([
  "movie", "movies", "film", "films", "video", "videos", "full", "hd",
  "watch", "online", "download", "free", "new", "latest", "best", "top",
  "show", "shows", "part", "season", "episode", "series", "dubbed", "org", "hq"
]);

const NOISE_VIDEO_CLIP_RE = /\b(?:video\s+song|lyrical(?:\s+video)?|full\s+song|audio\s+song|entry\s+song|full\s+naat|naat\s+sharif|lok\s+virsa|one\s+shot\s+revision|jee\s+main|state\s+boards|ncert\s*\d+|cbse\s+course|class\s*\d+\s+(?:maths|science|economics|physics|chemistry|biology|english|history))\b/i;

export function isNoiseVideoClip(item) {
  const title = String(item?.title || item || "").trim();
  if (!title) return false;
  return NOISE_VIDEO_CLIP_RE.test(title);
}

export function getEndOfTodayMs(nowMs = Date.now()) {
  const bdt = new Date(nowMs + 6 * 3600 * 1000);
  return Date.UTC(bdt.getUTCFullYear(), bdt.getUTCMonth(), bdt.getUTCDate(), 23, 59, 59, 999) - 6 * 3600 * 1000;
}

export function isNigerianContent(item, sectionTitle = "") {
  const sec = String(sectionTitle || "").trim();
  if (sec && (NIGERIAN_SECTION_RE.test(sec) || NIGERIAN_COUNTRY_RE.test(sec))) {
    return true;
  }
  if (!item || typeof item !== "object") return false;

  const country = String(item.country || item.countryName || "").trim();
  if (NIGERIAN_COUNTRY_RE.test(country)) return true;

  const title = String(item.title || "").trim();
  const lang = String(item.language || "").trim();
  const genre = String(item.genre || "").trim();
  const platform = String(item.platform || "").trim();
  const desc = String(item.description || item.storyline || "").trim();
  const hay = `${title} ${lang} ${genre} ${platform} ${country} ${desc}`;

  if (NIGERIAN_CONTENT_RE.test(hay)) return true;
  if (NIGERIAN_KNOWN_SPAM_TITLE_RE.test(title) && !/\b(?:india|korean|japan|china|bangla|hindi|united\s+states|uk|turkey)\b/i.test(`${country} ${lang}`)) {
    return true;
  }
  if (/\byoruba\b|\bigbo\b|\bhausa\b/i.test(lang)) return true;
  if (/afri[ck]an?\s+movie|nigerian\s+movie|nollywood/i.test(hay)) return true;
  return false;
}

const BD_INDIA_COUNTRY_RE = /\b(?:bangladesh|india)\b/i;
const BD_INDIA_LANG_RE = /\b(?:bangla|bengali|hindi|tamil|telugu|malayalam|kannada|punjabi|marathi|gujarati|bhojpuri|assamese|odia)\b/i;
const BD_INDIA_META_RE = /\b(?:bangladesh|bangla|bengali|dhallywood|natok|chorki|hoichoi|bongo|toffee|deepto|bioscope|india|indian|bollywood|tollywood|kollywood|mollywood|sandalwood|hindi|dubbed|tamil|telugu|malayalam|kannada|punjabi|marathi|zee5|sonyliv|hotstar|jiohotstar|jiocinema|altbalaji|ullu|mx\s*player|aha|sun\s*nxt|bachelor\s*point|borbaad|taandob|toofan|saiyaara|irumudi|indian\s+idol|sa\s+re\s+ga\s+ma\s+pa|dadagiri|gopal\s+bhar)\b/i;

const FILIPINO_COUNTRY_RE = /\b(?:philippines|pinoy)\b/i;
const FILIPINO_LANG_RE = /\b(?:filipino|tagalog|pinoy|cebuano|bisaya|ilokano)\b/i;
const FILIPINO_SPAM_RE = /\b(?:vivamax|vmx|pinoy|tagalog|tatlong\s+tatay|pakitong|isa,?\s*dalawa,?\s*takbo|milyonaryong\s+mini|divino:\s*the\s*blessed\s*man|batang\s+quiapo)\b/i;
const SUBCONTINENT_DUB_EXEMPT_RE = /\b(?:hindi|bangla|bengali|tamil|telugu|malayalam|kannada|urdu)\b/i;

export function isBdOrIndiaContent(item) {
  if (!item || typeof item !== "object") return false;
  if (item._hindiCatalog === true || item.isHindiDubbed === true) return true;
  const country = String(item.country || item.countryName || "").trim();
  if (BD_INDIA_COUNTRY_RE.test(country)) return true;
  const lang = String(item.language || item.audioLanguage || "").trim();
  if (BD_INDIA_LANG_RE.test(lang)) return true;
  const hay = `${item.title || ""} ${item.genre || ""} ${item.platform || ""} ${item.typeBadge || ""} ${item.path || ""}`;
  return BD_INDIA_META_RE.test(hay);
}

export function isFilipinoOrPinoyContent(item, sectionTitle = "") {
  const sec = String(sectionTitle || "").trim();
  if (sec && /\b(?:filipino|tagalog|pinoy|philippines|vivamax)\b/i.test(sec)) {
    return true;
  }
  if (!item || typeof item !== "object") return false;

  const title = String(item.title || "").trim();
  const lang = String(item.language || item.audioLanguage || "").trim();
  const country = String(item.country || item.countryName || "").trim();
  const genre = String(item.genre || "").trim();
  const platform = String(item.platform || "").trim();
  const desc = String(item.description || item.storyline || "").trim();

  if (
    item._hindiCatalog === true ||
    item.isHindiDubbed === true ||
    SUBCONTINENT_DUB_EXEMPT_RE.test(`${title} ${lang}`)
  ) {
    return false;
  }

  if (FILIPINO_COUNTRY_RE.test(country)) return true;
  if (FILIPINO_LANG_RE.test(lang)) return true;
  const hay = `${title} ${genre} ${platform} ${desc}`;
  return FILIPINO_SPAM_RE.test(hay);
}

export function isUpcomingUnreleased(item, nowMs = Date.now()) {
  if (!item || typeof item !== "object") return false;

  const endToday = getEndOfTodayMs(nowMs);
  const currentYear = new Date(nowMs + 6 * 3600 * 1000).getUTCFullYear();
  const rawDate = String(item.releaseDate || item.appointmentDate || "").trim();
  let hasPastReleaseDate = false;

  if (rawDate) {
    const ts = Date.parse(rawDate);
    if (Number.isFinite(ts) && ts > 0) {
      if (ts > endToday + 2 * 86400 * 1000) {
        return true;
      }
      if (ts > endToday && item.hasResource !== true) {
        return true;
      }
      if (ts <= endToday) {
        hasPastReleaseDate = true;
      }
    }
  }

  // Never mark a title as upcoming/unreleased when its release date has already passed
  if (hasPastReleaseDate) return false;

  const yearNum = Number(String(item.year || "").match(/\b(19\d\d|20\d\d)\b/)?.[1] || 0);
  if (yearNum > currentYear) return true;
  if (yearNum > 0 && yearNum < currentYear && item.isUpcoming !== true) {
    return false;
  }

  if (item.isUpcoming === true) return true;

  const titleBadge = `${item.title || ""} ${item.typeBadge || ""}`;
  if (/\b(?:upcoming|coming\s*soon|unreleased)\b/i.test(titleBadge) && item.hasResource !== true) {
    return true;
  }
  return false;
}

const COMPOUND_QUERY_ALIASES = [
  [/\bspider\s*man\b/gi, "Spider-Man"],
  [/\bspiderman\b/gi, "Spider-Man"],
  [/\biron\s*man\b/gi, "Iron Man"],
  [/\bironman\b/gi, "Iron Man"],
  [/\bant\s*man\b/gi, "Ant-Man"],
  [/\bantman\b/gi, "Ant-Man"],
  [/\bxmen\b/gi, "X-Men"],
  [/\bsuperman\b/gi, "Superman"],
  [/\bbatman\b/gi, "Batman"],
  [/\baquaman\b/gi, "Aquaman"],
  [/\bkdrama\b/gi, "K-Drama"],
  [/\bcdrama\b/gi, "C-Drama"],
  [/\bjdrama\b/gi, "J-Drama"],
  [/\bscifi\b/gi, "Sci-Fi"],
  [/\bonepiece\b/gi, "One Piece"]
];

export function expandSearchQueryVariants(rawQuery = "") {
  const base = String(rawQuery || "").replace(/\s+/g, " ").trim();
  if (!base) return [];
  const out = [];
  const add = val => {
    const clean = String(val || "").replace(/\s+/g, " ").trim();
    if (clean.length >= 2 && !out.some(x => x.toLowerCase() === clean.toLowerCase())) {
      out.push(clean);
    }
  };
  add(base);
  for (const [re, replacement] of COMPOUND_QUERY_ALIASES) {
    if (re.test(base)) {
      re.lastIndex = 0;
      const expanded = base.replace(re, replacement);
      add(expanded);
      add(expanded.replace(/-/g, " "));
    }
  }
  if (/-/.test(base)) {
    add(base.replace(/-/g, " "));
    add(base.replace(/-/g, ""));
  }
  return out;
}

export function cleanSearchTitleText(rawTitle = "") {
  return String(rawTitle || "")
    .replace(/\s*[—–-]\s*Movie(?:Link|Stream)BD.*$/i, "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?:19|20)\d{2}[^)]*\)(?:\s+(?:hindi|bangla|bengali|tamil|telugu|malayalam|korean|english|turkish|indonesian|dubbed|dual|multi|audio|org|hq|hdcam|predvd|camrip|webrip|dvdrip))*/gi, " ")
    .replace(/\((?:hindi|bangla|bengali|english|tamil|telugu|malayalam|korean|turkish|indonesian|dual\s*audio|dubbed|org|hq|uncut)[^)]*\)/gi, " ")
    .replace(/\b(?:S\d{1,2}(?:\s*[-–]\s*S?\d{1,2})?|Season\s*\d+|Ep(?:isode)?\s*\d+(?:\s*[-–]\s*\d+)?|Full\s*HD|HDRip|WEB-?DL|BluRay|HEVC|1080p|720p|480p|4K|ORG|HQ|Uncut|Added|Completed|Complete|Dual\s*Audio|Multi\s*Audio|(?:Hindi|Bangla|Bengali|Tamil|Telugu|Malayalam|Korean|English)\s*(?:HQ|ORG)?\s*Dubbed)\b/gi, " ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/[/_|]+/g, " / ")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitSearchTitleVariants(rawTitle = "") {
  const input = String(rawTitle || "").trim();
  if (!input) return [];

  const out = [];
  const add = val => {
    const clean = String(val || "")
      .replace(/^[\s/|:-]+|[\s/|:-]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (clean.length >= 2 && !out.some(x => x.toLowerCase() === clean.toLowerCase())) {
      out.push(clean);
    }
  };

  // Split around slash / pipe BEFORE concatenation so individual titles are tried first
  const rawParts = input.split(/\s*[\/|]\s*/);
  for (const part of rawParts) {
    add(cleanSearchTitleText(part).replace(/\s*\/\s*/g, " "));
  }

  // Preserve year-split variants when not already split by slash e.g. "Title A (2026) Title B", skipping tag-only suffixes like "Hindi ORG"
  const yrSplit = input.match(/^(.+?)\s*\((?:19|20)\d{2}[^)]*\)\s+(.+)$/);
  const TAG_ONLY_RE = /^(?:hindi|bangla|bengali|tamil|telugu|malayalam|korean|english|turkish|indonesian|dubbed|dual|multi|audio|org|hq|uncut|added|completed|complete|hd|full|hdrip|web-?dl|bluray|hevc|1080p|720p|480p|4k|s\d{1,2}|season\s*\d+|\[[^\]]*\]|\s)+$/i;
  if (yrSplit && !/[\/|]/.test(yrSplit[1])) {
    add(cleanSearchTitleText(yrSplit[1]).replace(/\s*\/\s*/g, " "));
    if (!TAG_ONLY_RE.test(yrSplit[2])) {
      add(cleanSearchTitleText(yrSplit[2]).replace(/\s*\/\s*/g, " "));
    }
  }

  const combined = cleanSearchTitleText(input).replace(/\s*\/\s*/g, " ");
  add(combined);

  // Also try short core title (without subtitle after hyphen/colon)
  const colonSplit = combined.split(/\s*[:–-]\s*/)[0];
  if (colonSplit && colonSplit.length >= 3) add(colonSplit);

  return out;
}

export function normalizeMatchText(s = "") {
  return String(s || "")
    .replace(/\u0131/g, "i")
    .replace(/\u0130/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function scoreSearchMatch(item, rawQuery, options = {}) {
  const qNorm = normalizeMatchText(rawQuery);
  if (!qNorm) return options.allowEmpty ? 10 : 0;

  const title = normalizeMatchText(item?.title || "");
  const cleanTitle = normalizeMatchText(cleanSearchTitleText(item?.title || ""));
  const qCompact = qNorm.replace(/\s+/g, "");
  const titleCompact = title.replace(/\s+/g, "");
  const cleanCompact = cleanTitle.replace(/\s+/g, "");
  const hay = normalizeMatchText([
    item?.title,
    item?.searchTitle,
    item?.genre,
    item?.country,
    item?.countryName,
    item?.language,
    item?.typeBadge,
    item?.platform,
    item?.description
  ].filter(Boolean).join(" "));

  const rawTokens = qNorm.split(" ").filter(Boolean);
  const meaningfulTokens = rawTokens.filter(t => !SEARCH_STOP_WORDS.has(t));
  const tokens = meaningfulTokens.length ? meaningfulTokens : rawTokens;
  if (!tokens.length) return 0;

  const titleWords = (cleanTitle || title).split(" ").filter(Boolean);
  const hayWords = hay.split(" ").filter(Boolean);

  let score = 0;

  if (title === qNorm || cleanTitle === qNorm) {
    score = 220;
  } else if (qCompact.length >= 4 && (titleCompact === qCompact || cleanCompact === qCompact)) {
    score = 212;
  } else if (title.startsWith(qNorm) || cleanTitle.startsWith(qNorm)) {
    score = 185;
  } else if (qCompact.length >= 4 && (titleCompact.startsWith(qCompact) || cleanCompact.startsWith(qCompact))) {
    score = 178;
  } else if (title.includes(qNorm) || cleanTitle.includes(qNorm)) {
    score = 160;
  } else if (qCompact.length >= 5 && (titleCompact.includes(qCompact) || cleanCompact.includes(qCompact))) {
    score = 152;
  } else if (
    tokens.length >= 2 &&
    tokens.every((t, i) => {
      // Allow partial last word / 2-char word prefixes, e.g. "shot bo" -> "Shot Boot Three", "mirz s2" -> "Mirzapur"
      const isLast = i === tokens.length - 1;
      if (title.includes(t)) return true;
      if (isLast || t.length >= 2) {
        return titleWords.some(w => w.startsWith(t));
      }
      return false;
    })
  ) {
    score = 142;
  } else if (
    tokens.length === 1 &&
    tokens[0].length >= 2 &&
    titleWords.some(w => w.startsWith(tokens[0]))
  ) {
    score = 132;
  } else if (tokens.every(t => hay.includes(t))) {
    score = 110;
  } else if (
    tokens.length >= 2 &&
    tokens.filter(t => hay.includes(t) || hayWords.some(w => w.startsWith(t))).length >= Math.ceil(tokens.length * 0.7)
  ) {
    score = 88;
  } else if (tokens.length === 1 && tokens[0].length >= 3 && title.includes(tokens[0])) {
    score = 72;
  } else if (options.allowBroadMatch && tokens.some(t => t.length >= 3 && hay.includes(t))) {
    score = 54;
  }

  // Strictly reject unrelated items! Never assign a fallback score to zero-overlap items.
  if (score <= 0) return 0;

  if (item?.hasResource !== false) score += 14;
  if (item?.poster || item?.previewImage) score += 8;
  if (/\b(?:india|bangladesh)\b/i.test(`${item?.country || ""} ${item?.language || ""}`)) score += 8;

  if (isNoiseVideoClip(item) && !/\b(?:song|lyrical|naat|revision|class|jee|ncert|cbse)\b/i.test(qNorm)) {
    score = Math.max(1, score - 75);
  }

  return score;
}

export function collectTitleSuggestions(query, { suggestWords = [], items = [], extraTitles = [], limit = 10 } = {}) {
  const qNorm = normalizeMatchText(query);
  const qCompact = qNorm.replace(/\s+/g, "");
  const tokens = qNorm.split(" ").filter(Boolean);
  const lastTok = tokens[tokens.length - 1] || "";

  const candidates = [];
  const seen = new Set();

  const add = (rawTitle, baseBoost = 0) => {
    const clean = String(rawTitle || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean || clean.length < 2) return;
    if (NIGERIAN_CONTENT_RE.test(clean) || NIGERIAN_KNOWN_SPAM_TITLE_RE.test(clean)) return;

    const k = clean.toLowerCase();
    if (seen.has(k)) return;

    const norm = normalizeMatchText(clean);
    if (!norm) return;
    const normCompact = norm.replace(/\s+/g, "");
    if (qNorm) {
      const words = norm.split(" ").filter(Boolean);
      const exactStarts = norm.startsWith(qNorm) || (qCompact.length >= 4 && normCompact.startsWith(qCompact));
      const contains = norm.includes(qNorm) || (qCompact.length >= 4 && normCompact.includes(qCompact));
      const tokenPrefixMatch = tokens.length > 0 && tokens.every((t, idx) =>
        norm.includes(t) || ((idx === tokens.length - 1 || t.length >= 2) && words.some(w => w.startsWith(t)))
      );
      const wordStartsLast = lastTok.length >= 2 && words.some(w => w.startsWith(lastTok));
      if (!exactStarts && !contains && !tokenPrefixMatch && !wordStartsLast && baseBoost < 80) {
        return;
      }
      let sc = baseBoost;
      if (exactStarts) sc += 120;
      else if (contains) sc += 95;
      else if (tokenPrefixMatch) sc += 80;
      else if (wordStartsLast) sc += 45;
      if (norm === qNorm) sc -= 5; // prefer fuller title variants slightly alongside exact match
      seen.add(k);
      candidates.push({ title: clean, sc });
    } else {
      seen.add(k);
      candidates.push({ title: clean, sc: baseBoost });
    }
  };

  for (const w of suggestWords) add(w, 60);
  for (const t of extraTitles) add(t, 45);
  for (const it of items) {
    if (!it || isNigerianContent(it)) continue;
    add(it.title, it.hasResource !== false ? 52 : 30);
  }

  return candidates
    .sort((a, b) => b.sc - a.sc || a.title.length - b.title.length)
    .slice(0, limit)
    .map(x => x.title);
}

const STRICT_STOP_WORDS = new Set([
  "the", "a", "an", "of", "and", "in", "on", "to", "from",
  "movie", "movies", "series", "season", "ep", "episode", "episodes",
  "full", "hd", "dubbed", "org", "hq", "added", "bangla", "bengali", "hindi"
]);

const ROMAN_OR_WORD_INSTALLMENT = {
  ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10",
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10"
};

function extractTitleInstallmentMarkers(norm = "") {
  const markers = new Set();
  const s = String(norm || "").trim();
  if (!s) return markers;
  const partRe = /\b(?:part|pt|chapter|vol|volume)\s+(\d+|ii|iii|iv|v|vi|vii|viii|ix|x|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi;
  let m;
  while ((m = partRe.exec(s))) {
    const raw = m[1].toLowerCase();
    const mapped = raw === "one" ? "1" : (ROMAN_OR_WORD_INSTALLMENT[raw] || String(Number(raw) || raw));
    markers.add(mapped);
  }
  const tokens = s.split(" ").filter(Boolean);
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (/^(?:[2-9]|1\d)$/.test(tok)) {
      markers.add(tok);
    } else if (ROMAN_OR_WORD_INSTALLMENT[tok] && !/^(?:two|three|four|five|six|seven|eight|nine|ten)$/.test(tok)) {
      markers.add(ROMAN_OR_WORD_INSTALLMENT[tok]);
    }
  }
  return markers;
}

export function extractTitleYears(raw = "") {
  const maxYr = new Date().getUTCFullYear() + 2;
  return [...String(raw || "").matchAll(/[\(\[]?(19\d\d|20\d\d)[\)\]]?/g)]
    .map(m => Number(m[1]))
    .filter(y => y >= 1900 && y <= maxYr);
}

export function strictTitleMatchScore(queryTitle = "", candidateTitle = "", { queryYear = "", candidateYear = "", isSeries = false } = {}) {
  const qRaw = String(queryTitle || "").trim();
  const cRaw = String(candidateTitle || "").trim();
  if (!qRaw || !cRaw) return 0;

  const qNorm = normalizeMatchText(cleanSearchTitleText(qRaw).replace(/\s*\/\s*/g, " ")) || normalizeMatchText(qRaw);
  const cNorm = normalizeMatchText(cleanSearchTitleText(cRaw).replace(/\s*\/\s*/g, " ")) || normalizeMatchText(cRaw);
  if (!qNorm || !cNorm) return 0;

  const qYears = queryYear && /^\d{4}$/.test(String(queryYear)) ? [Number(queryYear)] : extractTitleYears(qRaw);
  const cYears = candidateYear && /^\d{4}$/.test(String(candidateYear)) ? [Number(candidateYear)] : extractTitleYears(cRaw);
  let yearDelta = null;
  if (qYears.length && cYears.length) {
    let minDiff = Infinity;
    for (const qy of qYears) {
      for (const cy of cYears) {
        minDiff = Math.min(minDiff, Math.abs(qy - cy));
      }
    }
    if (Number.isFinite(minDiff)) {
      yearDelta = minDiff;
    }
  }

  const looksLikeSeries = Boolean(
    isSeries ||
    /\b(?:S\d{1,2}(?:\s*[-–]\s*S?\d{1,2})?|Season\s*\d+)\b/i.test(`${qRaw} ${cRaw}`)
  );
  if (yearDelta !== null && yearDelta >= 2) {
    if (!(looksLikeSeries && qNorm === cNorm && yearDelta <= 12)) {
      return 0;
    }
  }

  const qMarkers = extractTitleInstallmentMarkers(qNorm);
  const cMarkers = extractTitleInstallmentMarkers(cNorm);
  if (qMarkers.size > 0 || cMarkers.size > 0) {
    const hasSharedMarker = [...qMarkers].some(m => cMarkers.has(m));
    if (qMarkers.size > 0 && cMarkers.size > 0 && !hasSharedMarker) {
      return 0;
    }
    const hasSequelAboveOne = [...qMarkers, ...cMarkers].some(m => Number(m) >= 2);
    if (hasSequelAboveOne && qMarkers.size !== cMarkers.size) {
      return 0;
    }
  }

  const yearBonus =
    yearDelta === 0
      ? 0.06
      : yearDelta === 1
        ? -0.04
        : yearDelta !== null && yearDelta >= 2
          ? -0.06
          : 0;

  if (qNorm === cNorm) {
    return Math.min(1, 0.96 + yearBonus);
  }

  const qWordsAll = qNorm.split(" ").filter(Boolean);
  const cWordsAll = cNorm.split(" ").filter(Boolean);
  const qMeaningful = qWordsAll.filter(w => (w.length >= 2 || /^\d+$/.test(w)) && !STRICT_STOP_WORDS.has(w));
  const cMeaningful = cWordsAll.filter(w => (w.length >= 2 || /^\d+$/.test(w)) && !STRICT_STOP_WORDS.has(w));
  const qTokens = qMeaningful.length ? qMeaningful : qWordsAll;
  const cTokens = cMeaningful.length ? cMeaningful : cWordsAll;
  if (!qTokens.length || !cTokens.length) return 0;

  const cSet = new Set(cTokens);
  const qSet = new Set(qTokens);
  let qHits = 0;
  for (const t of qSet) {
    if (cSet.has(t)) qHits++;
  }
  if (qHits === 0) return 0;

  const recall = qHits / qSet.size;
  const precision = qHits / cSet.size;
  let score = (2 * recall * precision) / (recall + precision);

  // Subtitled sequel bridge (e.g. "Pushpa 2" <-> "Pushpa: The Rule - Part 2") when all query tokens & installment markers match
  if (
    recall === 1 &&
    precision >= 0.4 &&
    qMarkers.size > 0 &&
    qMarkers.size === cMarkers.size &&
    [...qMarkers].every(m => cMarkers.has(m)) &&
    qTokens[0] === cTokens[0]
  ) {
    score = Math.max(score, 0.78);
  }

  // Allow strong containment bonus ONLY when lengths & token counts are reasonably comparable (prevents "Premika" hijacking "Premik Premika aar Petnee")
  const lenRatio = Math.min(qNorm.length, cNorm.length) / Math.max(qNorm.length, cNorm.length);
  const tokRatio = Math.min(qSet.size, cSet.size) / Math.max(qSet.size, cSet.size);
  if ((cNorm.includes(qNorm) || qNorm.includes(cNorm)) && lenRatio >= 0.72 && tokRatio >= 0.65) {
    score = Math.max(score, 0.86);
  }

  return Math.max(0, Math.min(1, score + yearBonus));
}

export function cleanYoutubeTrailerTitle(rawTitle = "") {
  return String(rawTitle || "")
    .replace(/\s*[|\-–—:]+\s*(?:[^|]*?\b(?:official|teaser|final|new|main|first|full|imax|hindi|bangla|bengali|english|4k)\b[^|]*?\b(?:trailer|teaser|promo|glimpse|preview)\b.*|\btrailer\b.*|\bteaser\b.*)$/i, "")
    .replace(/\s*\b(?:official|teaser|final|new|main|first|full|imax)\s+(?:(?:new|final|teaser|official|imax|hindi|bangla|english)\s+)*trailer\b.*$/i, "")
    .replace(/\s*\((?:19|20)\d{2}\)\s+.*$/i, m => m.match(/\((?:19|20)\d{2}\)/)?.[0] || "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isMusicOrClipSubject(item) {
  if (!item || typeof item !== "object") return false;
  if (isNoiseVideoClip(item)) return true;
  const genre = String(item.genre || "").trim();
  const typeBadge = String(item.typeBadge || "").trim();
  const desc = String(item.description || item.storyline || "").trim();
  const title = String(item.title || "").trim();
  const st = Number(item.subjectType || 0);
  if (st === 6 && !item.isAnime && !/\banime\b|animation/i.test(`${genre} ${typeBadge} ${title}`)) {
    return true;
  }
  if (/\b(?:pop|music\s*video|lyric\s*video)\b/i.test(genre) && !/\b(?:drama|action|comedy|thriller|horror|crime|romance|documentary|animation|anime|biographical|musical)\b/i.test(genre)) {
    return true;
  }
  if (/\b(?:provided to youtube by|auto-generated by youtube|official music video|official audio)\b/i.test(desc)) {
    return true;
  }
  return false;
}

export function dedupeRepeatedTitleYear(rawTitle = "") {
  const title = String(rawTitle || "").replace(/\s+/g, " ").trim();
  if (!title) return "";
  const m = title.match(/^(.*\b(?:19\d\d|20\d\d)\b.*)\s+\(((?:19|20)\d{2})\)\s*$/);
  if (m && m[1].includes(m[2])) {
    return m[1].trim();
  }
  return title;
}

export function normalizeCatalogTitleKey(rawTitle = "", { preserveSeason = true } = {}) {
  let s = String(rawTitle || "").toLowerCase().trim();
  if (!s) return "";
  const seasonMatch = preserveSeason ? (/\bs(\d{1,2})\b/i.exec(s) || /\bseason\s*(\d{1,2})\b/i.exec(s)) : null;
  const seasonTag = seasonMatch ? `s${Number(seasonMatch[1])}` : "";
  s = s
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\(\s*(?:19|20)\d{2}\s*(?:[-–]\s*(?:19|20)?\d{2})?\s*\)/g, " ")
    .replace(/\b(?:s\d{1,2}(?:\s*e\d{1,5}(?:\s*[-–to]+\s*\d{1,5})?)?|season\s*\d{1,2}|ep(?:isode)?s?\s*\d{1,5}(?:\s*[-–to]+\s*\d{1,5})?)\b/gi, " ")
    .replace(/\b(?:added|complete|hdrip|web-?dl|webrip|hdtc|camrip|bluray|dvdrip|1080p|720p|480p|360p|x264|x265|hevc|10bit|the best quality|full movie|dual audio|hindi org|org|uncut|bangla dubbed|bengali dubbed|hindi dubbed|official)\b/gi, " ")
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, "");
  if (!s) return "";
  return seasonTag ? `${s}:${seasonTag}` : s;
}

export function parseEpisodeRangeFromTitle(rawTitle = "") {
  const s = String(rawTitle || "");
  const seasonMatch = /\bS(\d{1,2})\b/i.exec(s) || /\bSeason\s*(\d{1,2})\b/i.exec(s);
  const rangeMatch =
    /\[[^\]]*\b(?:Ep(?:isode)?s?)\s*0*(\d{1,5})\s*[-–to]+\s*0*(\d{1,5})\b[^\]]*\]/i.exec(s) ||
    /\b(?:Ep(?:isode)?s?)\s*0*(\d{1,5})\s*[-–]\s*0*(\d{1,5})\b/i.exec(s);
  if (rangeMatch) {
    const startEp = Math.max(1, Number(rangeMatch[1]) || 1);
    const rawEnd = Math.max(startEp, Number(rangeMatch[2]) || startEp);
    const endEp = Math.min(startEp + 199, rawEnd);
    const season = seasonMatch ? Math.max(1, Number(seasonMatch[1]) || 1) : 1;
    return { season, startEp, endEp };
  }
  const singleEpMatch = /\bEp(?:isode)?s?\s*0*(\d{1,5})\b/i.exec(s);
  if (singleEpMatch && seasonMatch) {
    const ep = Math.max(1, Number(singleEpMatch[1]) || 1);
    const startEp = ep > 200 ? Math.max(1, ep - 49) : 1;
    const season = Math.max(1, Number(seasonMatch[1]) || 1);
    return { season, startEp, endEp: ep };
  }
  if (seasonMatch) {
    return { season: Math.max(1, Number(seasonMatch[1]) || 1), startEp: 1, endEp: 1 };
  }
  return null;
}

export const CATALOG_PAGE_SIZE = 30;

export function isPlaceholderTotalCount(count) {
  const n = Number(count);
  return !Number.isFinite(n) || n <= 0 || n >= 900000;
}

export const RANKING_CATEGORY_MAP = Object.freeze({
  top: "/mostwatch/7d",
  trending: "/mostwatch/7d",
  movies: "/type/movies",
  hollywood: "/language/english",
  action: "/genre/action",
  series: "/type/series",
  anime: "/anime",
  animation: "/genre/animation",
  kdrama: "/language/korean",
  bollywood: "/bollywood"
});

export function resolveRankingCategoryPath(list = "top") {
  const key = String(list || "top").trim().toLowerCase();
  return RANKING_CATEGORY_MAP[key] || "/mostwatch/7d";
}

export function isGlobalChartRankingList(list = "top") {
  const key = String(list || "top").trim().toLowerCase();
  return key === "top" || key === "trending";
}

export function countBatchUnseenItems(seenKeys, batchItems = [], keyFn = null) {
  const list = Array.isArray(batchItems) ? batchItems : [];
  const getKey = typeof keyFn === "function"
    ? keyFn
    : item => {
        if (!item || typeof item !== "object") return "";
        const rawPath = String(item.path || "").trim();
        if (rawPath) return rawPath;
        const subId = String(item.subjectId || item.id || "").trim();
        if (subId) return `id:${subId}`;
        return normalizeCatalogTitleKey(item.title || "");
      };
  let validCount = 0;
  let unseenCount = 0;
  const localSeen = new Set();
  for (const item of list) {
    const k = getKey(item);
    if (!k || localSeen.has(k)) continue;
    localSeen.add(k);
    validCount++;
    const alreadySeen = seenKeys instanceof Map ? seenKeys.has(k) : seenKeys instanceof Set ? seenKeys.has(k) : false;
    if (!alreadySeen) unseenCount++;
  }
  return {
    validCount,
    unseenCount,
    isDuplicatePage: validCount > 0 && unseenCount === 0
  };
}

export function paginateCatalogItems(allItems = [], page = 1, pageSize = CATALOG_PAGE_SIZE, options = {}) {
  const safePerPage = Math.max(1, Math.min(100, Math.floor(Number(pageSize) || CATALOG_PAGE_SIZE)));
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const list = Array.isArray(allItems) ? allItems : [];
  const bufferedTotal = list.length;
  const start = (safePage - 1) * safePerPage;
  const pageItems = list.slice(start, start + safePerPage);
  const upstreamHasMore = Boolean(options.upstreamHasMore) && pageItems.length > 0;
  const rawEstimated = Math.max(0, Math.floor(Number(options.estimatedTotalCount) || 0));
  const estimatedTotal = isPlaceholderTotalCount(rawEstimated) ? 0 : rawEstimated;

  const totalCount = upstreamHasMore
    ? Math.max(bufferedTotal + 1, estimatedTotal, start + pageItems.length + 1)
    : bufferedTotal;
  const totalPages = Math.max(1, Math.ceil(totalCount / safePerPage));
  const hasMore = pageItems.length > 0 && safePage < totalPages;

  return {
    items: pageItems,
    page: safePage,
    perPage: safePerPage,
    pageSize: safePerPage,
    totalCount,
    totalItems: totalCount,
    totalPages,
    maxPage: totalPages,
    hasMore,
    isExactTotal: !upstreamHasMore
  };
}

export const HERO_ROTATION_INTERVAL_MS = 8 * 60 * 60 * 1000; // 3 rotations per day (every 8 hours)

export function getHeroRotationSlot(nowMs = Date.now()) {
  const safeNow = Number.isFinite(Number(nowMs)) && Number(nowMs) >= 0 ? Number(nowMs) : Date.now();
  const bdOffsetMs = 6 * 3600 * 1000;
  return Math.floor((safeNow + bdOffsetMs) / HERO_ROTATION_INTERVAL_MS);
}

function heroItemKey(item) {
  if (!item || typeof item !== "object") return "";
  const rawPath = String(item.path || "").trim();
  if (rawPath) return rawPath;
  const subId = String(item.subjectId || item.id || "").trim();
  if (subId) return `id:${subId}`;
  const normTitle = normalizeCatalogTitleKey(item.title || "");
  return normTitle || String(item.title || "").trim().toLowerCase();
}

export function interleaveHeroPools(buckets = [], maxPool = 48) {
  const safeBuckets = (Array.isArray(buckets) ? buckets : []).map(b => (Array.isArray(b) ? b : []));
  const cursors = safeBuckets.map(() => 0);
  const seen = new Set();
  const out = [];
  const cap = Math.max(1, Math.floor(Number(maxPool) || 48));

  while (out.length < cap) {
    let addedInPass = false;
    for (let i = 0; i < safeBuckets.length && out.length < cap; i++) {
      const bucket = safeBuckets[i];
      while (cursors[i] < bucket.length) {
        const item = bucket[cursors[i]++];
        const key = heroItemKey(item);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(item);
        addedInPass = true;
        break;
      }
    }
    if (!addedInPass) break;
  }
  return out;
}

function seededShuffleArray(arr, seed) {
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
}

export function selectHeroBannersForSlot(candidates = [], slot = getHeroRotationSlot(), count = 8) {
  const safeCount = Math.max(1, Math.floor(Number(count) || 8));
  const safeSlot = Math.max(0, Math.floor(Number(slot) || 0));
  const seen = new Set();
  const pool = [];
  for (const item of Array.isArray(candidates) ? candidates : []) {
    const key = heroItemKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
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
    const rotated = [...pool.slice(start), ...pool.slice(0, start)];
    return rotated.slice(0, safeCount);
  }

  if (batchCount === 2) {
    let prevKeys = new Set();
    let b0 = [];
    let b1 = [];
    const startCycle = Math.max(0, cycle - 2);
    for (let c = startCycle; c <= cycle; c++) {
      const s = seededShuffleArray(pool, (c + 1) * 2654435761);
      b0 = s.filter(x => !prevKeys.has(heroItemKey(x))).slice(0, safeCount);
      const b0Keys = new Set(b0.map(heroItemKey));
      b1 = s.filter(x => !b0Keys.has(heroItemKey(x))).slice(0, safeCount);
      prevKeys = new Set(b1.map(heroItemKey));
    }
    return batchIdx === 0 ? b0 : b1;
  }

  // batchCount >= 3: keep lastBatch deterministic from cycle shuffle so cycle+1 batch 0 never overlaps it
  const shuffled = seededShuffleArray(pool, (cycle + 1) * 2654435761);
  const restCount = (batchCount - 1) * safeCount;
  const lastBatch = shuffled.slice(restCount, restCount + safeCount);
  if (batchIdx === batchCount - 1) return lastBatch;

  const rest = shuffled.slice(0, restCount);
  if (cycle === 0) {
    return rest.slice(batchIdx * safeCount, batchIdx * safeCount + safeCount);
  }

  const prevShuffled = seededShuffleArray(pool, cycle * 2654435761);
  const prevLastKeys = new Set(prevShuffled.slice(restCount, restCount + safeCount).map(heroItemKey));
  const head = [];
  const tail = [];
  for (const item of rest) {
    if (prevLastKeys.has(heroItemKey(item))) tail.push(item);
    else head.push(item);
  }
  const orderedRest = [...head, ...tail];
  return orderedRest.slice(batchIdx * safeCount, batchIdx * safeCount + safeCount);
}

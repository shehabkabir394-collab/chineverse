(() => {
 "use strict";
 const $=s=>document.querySelector(s);
 const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 const text=v=>typeof v==="string"?v.trim():"";
 const imageValue=value=>{
  if(typeof value==="string")return value;
  if(Array.isArray(value))return imageValue(value[0]);
  if(value&&typeof value==="object")return imageValue(value.url||value.src||value.imageUrl||value.image_url||value.original||value.large||value.medium||value.path);
  return "";
 };
 const posterOf=item=>imageValue(item?.poster||item?.posterUrl||item?.poster_url||item?.previewImage||item?.preview_image||item?.bannerImage||item?.banner_image||item?.cover||item?.coverUrl||item?.coverImage||item?.image||item?.imageUrl||item?.image_url||item?.thumbnail||item?.thumbnailUrl||item?.thumbnail_url||item?.pic||item?.img);
 const norm=v=>text(v).toLowerCase().replace(/[_-]+/g," ").replace(/\s+/g," ").trim();
 const compact=v=>norm(v).replace(/[^a-z0-9\u0980-\u09ff]/g,"");
 const params=new URLSearchParams(location.search);
 const selected=params.get("category")||"", letter=(params.get("letter")||"").toUpperCase(), page=Math.max(1,Number(params.get("page"))||1), viewAllCats=params.get("view")==="categories";
 const rankingParam=text(params.get("ranking")||"");
 const yearParam=text(params.get("year")||"");
 const countryParam=text(params.get("country")||"");
 const sourceParam=text(params.get("source")||"");
 const sortParam=text(params.get("sort")||"");
 const catFilterParam=text(params.get("cat")||"");
 const genreFilterParam=text(params.get("genre")||"");
 const filterMode=params.get("filter")==="1"||Boolean(!selected&&!rankingParam&&(yearParam||countryParam||sourceParam||sortParam||catFilterParam||genreFilterParam));
 const getApiLang=()=>{try{const v=String(localStorage.getItem("cv_api_lang_v1")||"en").trim().toLowerCase();return ["en","bn","hi","ar","fr","id","ur"].includes(v)?v:"en";}catch{return "en";}};
 const root=$("#catalogGrid"),status=$("#catalogStatus"),pager=$("#catalogPager"),nav=$("#catalogCategories"),az=$("#catalogAZ"),search=$("#catalogSearch"),heading=$("#catalogHeading");
 const rankingsBar=$("#catalogRankingsBar");
 const allCatsPanel=$("#catalogAllCatsPanel"),allCatsToggle=$("#catalogAllCatsToggle");
 const pageSize=30;
 const CATS_CACHE_KEY="cv_categories_cache_v1", CATS_TTL=60*60*1000;
 const OPTS_CACHE_KEY="cv_filter_opts_cache_v1", OPTS_TTL=6*60*60*1000;
 const CATALOG_CACHE_KEY="cv_catalog_cache_v2", CATALOG_TTL=15*60*1000;
 let data=null,all=[],apiCatalogMode=false,apiMeta=null,allApiCategories=[],apiSearchQuery="";
 const readLocal=(k,ttl)=>{try{const r=JSON.parse(localStorage.getItem(k)||"null");if(r&&r.ts&&Date.now()-r.ts<ttl)return r.val;}catch{}return null;};
 const writeLocal=(k,val)=>{try{localStorage.setItem(k,JSON.stringify({ts:Date.now(),val}));}catch{}};
 const readCatalogCache=key=>{try{const m=JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY)||"{}");const e=m[key];if(e&&e.ts&&Date.now()-e.ts<CATALOG_TTL&&Array.isArray(e.items))return e;}catch{}return null;};
 const writeCatalogCache=(key,payload)=>{if(!payload||!Array.isArray(payload.items)||!payload.items.length)return;try{const m=JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY)||"{}");delete m[key];const perPage=Math.max(1,Math.min(pageSize,Number(payload.perPage||payload.pageSize)||pageSize));const rawTotal=Number(payload.totalCount||payload.totalItems||0);const safeTotal=rawTotal>0&&rawTotal<900000?rawTotal:0;m[key]={ts:Date.now(),items:payload.items.slice(0,perPage),perPage,pageSize:perPage,totalCount:safeTotal,totalItems:safeTotal,totalPages:Number(payload.totalPages||payload.maxPage||1),maxPage:Number(payload.maxPage||payload.totalPages||1),isExactTotal:Boolean(payload.isExactTotal),hasMore:Boolean(payload.hasMore)};const keys=Object.keys(m);while(keys.length>10)delete m[keys.shift()];localStorage.setItem(CATALOG_CACHE_KEY,JSON.stringify(m));}catch{}};
 const isNigerian=(item,sectionTitle="")=>{
  const sec=String(sectionTitle||"").trim();
  if(sec&&/\b(?:nollywood|must-watch\s*black\s*shows?|black\s*cinema|black\s*shows?|nigeria|nigerian|ghana)\b|bet\+/i.test(sec))return true;
  if(!item||typeof item!=="object")return false;
  const country=String(item.country||item.countryName||"").trim();
  if(/\b(?:nigeria|nollywood|ghana)\b/i.test(country))return true;
  const title=String(item.title||"").trim();
  const hay=`${title} ${item.language||""} ${item.genre||""} ${item.platform||""} ${country} ${item.description||item.storyline||""}`;
  if(/\b(?:nollywood|nigeria|nigerian|yoruba|igbo|hausa|naija|lagos|abuja|ekiti|enugu|anambra|ibadan|ogun|kano|odunlade|funke\s+akindele|iyabo\s+ojo|osita\s+iheme|chinedu\s+ikedieze|pete\s+edochie|ramsey\s+nouah|genevieve\s+nnaji|omoni\s+oboli|destiny\s+etiko|yul\s+edochie|zubby\s+michael|frederick\s+leonard|maurice\s+sam|ruth\s+kadiri|akotagiri|jagun\s+jagun|anik[uo]lapo|omo\s+ghetto|king\s+of\s+boys)\b/i.test(hay))return true;
  if(/^(?:akotagiri|save\s+my\s+life\s*2|the\s+wrong\s+boyfriend|love\s+is\s+blind|husband\s+on\s+lease|his\s+unloved\s+wife|unbreakable\s+bonds)$/i.test(title)&&!/\b(?:india|korean|japan|china|bangla|hindi|united\s+states|uk|turkey)\b/i.test(`${country} ${item.language||""}`))return true;
  return false;
 };
 const isUpcomingUnreleased=item=>{
  if(!item||typeof item!=="object")return false;
  const endToday=getEndOfTodayMs();
  const currentYear=new Date(Date.now()+6*3600*1000).getUTCFullYear();
  const rawDate=String(item.releaseDate||item.appointmentDate||"").trim();
  let hasPastReleaseDate=false;
  if(rawDate){
   const ts=Date.parse(rawDate);
   if(Number.isFinite(ts)&&ts>0){
    if(ts>endToday+2*86400*1000)return true;
    if(ts>endToday&&item.hasResource!==true)return true;
    if(ts<=endToday)hasPastReleaseDate=true;
   }
  }
  if(hasPastReleaseDate)return false;
  const yearNum=Number(String(item.year||"").match(/\b(19\d\d|20\d\d)\b/)?.[1]||0);
  if(yearNum>currentYear)return true;
  if(yearNum>0&&yearNum<currentYear&&item.isUpcoming!==true)return false;
  if(item.isUpcoming===true)return true;
  const titleBadge=`${item.title||""} ${item.typeBadge||""}`;
  if(/\b(?:upcoming|coming\s*soon|unreleased)\b/i.test(titleBadge)&&item.hasResource!==true)return true;
  return false;
 };
 const stripCatBrand=s=>String(s||"").replace(/\bmovie\s*(?:stream|link)\s*bd\b(?:\.com|\.at)?/gi,"").replace(/\s*[—–\-|:]+\s*$/g,"").replace(/^\s*[—–\-|:]+\s*/g,"").replace(/\s+/g," ").trim();
 const getEndOfTodayMs=()=>{const bdt=new Date(Date.now()+6*3600*1000);return Date.UTC(bdt.getUTCFullYear(),bdt.getUTCMonth(),bdt.getUTCDate(),23,59,59,999)-6*3600*1000;};
 const dateValue=value=>{
  if(value==null||value==="")return 0;
  const raw=typeof value==="object"?(value.timestamp||value.date||value.value||""):value;
  if(typeof raw==="number"||(typeof raw==="string"&&/^\d{9,16}$/.test(raw.trim()))){
   const n=Number(raw);
   if(Number.isFinite(n)&&n>0)return n<1e12?n*1000:n;
  }
  const s=String(raw).trim(),lower=s.toLowerCase(),now=Date.now();
  if(/\b(?:just now|now|today)\b/.test(lower))return now;
  if(/\byesterday\b/.test(lower))return now-86400*1000;
  const ago=/(\d+)\s*(sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|years?)\s*ago/i.exec(lower);
  if(ago){
   const n=Number(ago[1])||1,u=ago[2].toLowerCase();
   const mult=u.startsWith("sec")?1000:u.startsWith("min")?60*1000:u.startsWith("h")?3600*1000:u.startsWith("d")?86400*1000:u.startsWith("w")?7*86400*1000:u.startsWith("mo")?30*86400*1000:365*86400*1000;
   return Math.max(1,now-n*mult);
  }
  const parsed=Date.parse(s);
  return Number.isFinite(parsed)&&parsed>0?parsed:0;
 };
 const uploadTime=item=>{
  const fields=[item?.uploadedAtMs,item?.uploadTimestamp,item?.uploadedAt,item?.uploadTime,item?.uploadDate,item?.upload_date,item?.uploaded_on,item?.createdAtMs,item?.created_at,item?.createdAt,item?.dateAdded,item?.addedAt,item?.added_at,item?.publishedAt,item?.published_at,item?.lastUpdated,item?.updatedAt,item?.updated_at,item?.modifiedAt];
  for(const value of fields){const time=dateValue(value);if(time)return time;}
  return 0;
 };
 const releaseTime=item=>{
  const nowLimit=getEndOfTodayMs();
  const up=uploadTime(item);
  const validUp=up&&up<=nowLimit?up:0;
  let rel=0;
  const fields=[item?.releaseTimestamp,item?.releaseTime,item?.release_time,item?.releaseDate,item?.release_date,item?.releaseAt,item?.release_at,item?.firstAirDate,item?.first_air_date,item?.airDate,item?.air_date,item?.premiereDate,item?.premiere_date,item?.theatricalReleaseDate,item?.theatrical_release_date,item?.publishDate,item?.publish_date,item?.date];
  for(const value of fields){const time=dateValue(value);if(time){rel=time;break;}}
  if(!rel&&item?.year&&/^\d{4}$/.test(String(item.year))){const yt=Date.parse(String(item.year)+"-01-01");if(Number.isFinite(yt))rel=yt;}
  if(validUp>0&&rel>nowLimit)return validUp;
  return Math.max(validUp,rel)||up;
 };
 const latestFirst=(a,b)=>{
  const futureCutoff=getEndOfTodayMs(),ta=releaseTime(a),tb=releaseTime(b);
  const aFuture=ta>futureCutoff;
  const bFuture=tb>futureCutoff;
  if(aFuture!==bFuture)return aFuture?1:-1;
  if(aFuture&&bFuture)return ta-tb;
  return tb-ta||popularity(b)-popularity(a);
 };
 const popularity=item=>["views","viewCount","view_count","totalViews","total_views","downloads","downloadCount","popularity","watchCount","watch_count","visits","hits","playCount","play_count","view","watchers"].reduce((best,key)=>Math.max(best,Number(item?.[key])||0),0);
 const isKDramaItem=item=>{
  const textValue=[item?.title,item?.type,item?.typeBadge,item?.category,item?.categoryName,item?.categoryLabel,item?.categoryPath,item?.genre,item?.genres,item?.country,item?.language,...(Array.isArray(item?._sections)?item._sections:[])].flat().map(v=>typeof v==="object"?[v?.name,v?.label,v?.title,v?.path].filter(Boolean).join(" "):String(v||"")).join(" ").toLowerCase();
  return /k[- ]?drama|korean drama|south korea|korea drama/.test(textValue);
 };
 const recentYearCutoff=new Date(Date.now()+6*3600*1000).getUTCFullYear()-1;
 const isRecentTopRated=item=>Number(item?.year||0)>=recentYearCutoff||releaseTime(item)>=Date.UTC(recentYearCutoff,0,1);
 const categoryPriority=(a,b)=>selected==="/top-rated"?((isRecentTopRated(b)?1:0)-(isRecentTopRated(a)?1:0)||Number(b?.rating||0)-Number(a?.rating||0)||latestFirst(a,b)):latestFirst(a,b);
 const vals=item=>{
  const out=[];
  ["categoryPath","category","categoryName","categoryLabel","categorySlug","type","typeBadge","genre","language","country"].forEach(k=>{
   const v=item?.[k]; if(typeof v==="string")out.push(v); else if(v&&typeof v==="object")out.push(v.path,v.label,v.name,v.title);
  });
  ["categories","genres"].forEach(k=>(Array.isArray(item?.[k])?item[k]:[]).forEach(v=>out.push(typeof v==="string"?v:v?.path,v?.label,v?.name,v?.title)));
  return out.filter(Boolean).map(norm);
 };
 const isHindiDubbed=item=>{
  if(item?._hindiCatalog===true)return true;
  const language=norm(item?.language);
  const exact=value=>/^(hindi|hindi dubbed|hindi dub|hindi audio|hi|hin|हिंदी|हिन्दी)$/.test(norm(value));
  const hasHindi=value=>{
   if(Array.isArray(value))return value.some(hasHindi);
   if(value&&typeof value==="object"){
    const code=norm(value.code||value.languageCode||value.lang);
    return /^(hi|hin)$/.test(code)||[value.language,value.name,value.label,value.title].some(exact);
   }
   return exact(value)||/(^|[,;|/])\s*(hindi|hi|hin|हिंदी|हिन्दी)\s*($|[,;|/])/.test(norm(value));
  };
  const audioFields=[item?.audioLanguage,item?.audioLanguages,item?.dubLanguage,item?.dubLanguages,item?.dubbedLanguages,item?.availableAudio,item?.availableLanguages,item?.languages,item?.audio,item?.audioTrack,item?.audioTracks,item?.dubbing,item?.audioInfo,item?.audioOptions];
  const sections=(item?._sections||[]).map(norm);
  const explicitFlag=item?.isHindiDubbed===true||item?.hindiDubbed===true||item?.is_hindi_dubbed===true||item?.dubbed===true&&audioFields.some(hasHindi);
  return explicitFlag||audioFields.some(hasHindi)||sections.some(s=>s.includes("hindi dubbed")||s==="south indian & hindi dubbed"||s==="anime in hindi");
 };
 const badge=item=>isHindiDubbed(item)?"HINDI DUBBED":"";
 const pathOf=item=>{
  if(typeof item.path==="string"&&/^\/(?:mb|mlbd|movie|series|drama|anime|download18plus)\//i.test(item.path))return item.path;
  try{const u=new URL(item.detailsEndpoint,location.origin);const p=u.searchParams.get("path");return p&&/^\/(?:mb|mlbd|movie|series|drama|anime|download18plus)\//i.test(p)?p:"";}catch{return "";}
 };
 async function fetchJsonSafe(url,init){
  const opts={...(init||{})};
  let ac=null,tm=0;
  if(!opts.signal&&typeof AbortController!=="undefined"){
   ac=new AbortController();
   opts.signal=ac.signal;
   tm=setTimeout(()=>ac.abort(),11000);
  }
  try{
   const res=await fetch(url,opts);
   const raw=await res.text();
   const trimmed=String(raw||"").trim();
   if(trimmed.startsWith("<")||/^<!doctype/i.test(trimmed)){
    throw new Error("Server returned an HTML error page (HTTP "+res.status+").");
   }
   try{return{res,data:trimmed?JSON.parse(trimmed):{}};}catch{throw new Error("Invalid JSON response (HTTP "+res.status+").");}
  }finally{
   if(tm)clearTimeout(tm);
  }
 }
 function flatten(d){
  const map=new Map();
  const add=(item,section,source)=>{
   if(!item||typeof item!=="object")return;
   const key=pathOf(item)||norm(item.title);
   if(!key)return;
   if(!map.has(key))map.set(key,{...item,_sections:[],_sources:[]});
   const saved=map.get(key);
   if(section&&!saved._sections.includes(section))saved._sections.push(section);
   if(source&&!saved._sources.includes(source))saved._sources.push(source);
   if(!posterOf(saved)&&posterOf(item))saved.poster=posterOf(item);
  };
  (Array.isArray(d.sections)?d.sections:[]).forEach(s=>(Array.isArray(s.items)?s.items:[]).forEach(x=>add(x,text(s.title),"section")));
  (Array.isArray(d.allOfficialSections)?d.allOfficialSections:[]).forEach(s=>(Array.isArray(s.items)?s.items:[]).forEach(x=>add(x,text(s.title),"officialSection")));
  (Array.isArray(d.trending)?d.trending:[]).forEach(x=>add(x,"Trending Now","trending"));
  (Array.isArray(d.comingSoon)?d.comingSoon:[]).forEach(x=>add(x,"Coming Soon","comingSoon"));
  (Array.isArray(d.banners)?d.banners:[]).forEach(x=>add(x,"Featured","banner"));
  return [...map.values()].filter(item=>!isNigerian(item)).sort(categoryPriority);
 }
 const customLabels={
  "/":"All Releases",
  "cv:movie":"Movie",
  "cv:anime":"Anime",
  "cv:drama":"Drama",
  "cv:kdrama":"K-Drama",
  "cv:cdrama":"C-Drama",
  "cv:south":"South Movies",
  "cv:bollywood":"Bollywood",
  "cv:hollywood":"Hollywood",
  "/language/tamil":"Tamil Movies",
  "/language/telugu":"Telugu Movies",
  "/language/malayalam":"Malayalam Movies",
  "/language/punjabi":"Punjabi Movies",
  "/language/bangla":"Bangla Movies",
  "/language/bangla-dubbed":"Bangla Dubbed",
  "/language/dual-audio":"Dual Audio",
  "/language/kannada":"Kannada Movies",
  "/language/marathi":"Marathi Movies",
  "/language/gujrati":"Gujarati Movies",
  "/language/malaysian":"Malaysian Movies",
  "/language/vietnamese":"Vietnamese Movies",
  "/language/german":"German Movies",
  "/language/italian":"Italian Movies",
  "/language/portuguese":"Portuguese Movies",
  "/language/others":"Other Languages",
  "/language/japanese-drama":"Japanese Drama (J-Drama)",
  "/language/turkish":"Turkish Drama",
  "/indian-series":"Indian Web Series",
  "/bengali-series":"Bengali Series",
  "/language/hindi-dubbed-series":"Hindi Dubbed Web Series",
  "/top-rated":"IMDb Top Rated",
  "/top10":"Top 10 This Week",
  "/popular":"Most Popular",
  "/recently-updated":"Recently Updated",
  "/new":"New & Popular",
  "/mostwatch/7d":"Trending Now",
  "/category/wwe":"WWE & Wrestling",
  "/collection/mcu-marvel-cinematic-universe":"Marvel Cinematic Universe (MCU)",
  "/collection/dc-universe-dceu-dcu":"DC Universe (DCEU & DCU)",
  "/collection/best-bangla-dubbed-movies":"Best Bangla Dubbed Movies",
  "/collection/top-rated-hindi-dubbed-action":"Top Rated Hindi Dubbed Action",
  "/collection/bangla-web-series":"Bangla Web Series",
  "/collection/korean-drama-must-watch":"Korean Drama Must Watch",
  "/collection/south-indian-blockbusters":"South Indian Blockbusters",
  "/collection/horror-night":"Horror Night",
  "/collection/family-animation":"Family Animation",
  "/collection/thriller-mystery":"Thriller & Mystery",
  "/adult18plus":"Midnight (18+)",
  "/midnight":"Midnight (18+)",
  "/updates-24h":"Last 24h Updates",
  "/ott/chorki":"Chorki Originals",
  "/ott/bongo":"Bongo BD",
  "/ott/hoichoi":"Hoichoi Originals",
  "/ott/netflix":"Netflix",
  "/ott/prime-video":"Prime Video",
  "/ott/disney-plus":"Disney+",
  "/ott/zee5":"Zee5",
  "/ott/sonyliv":"SonyLIV",
  "/genre/adult":"Adult",
  "/genre/erotic":"Erotic",
  "/genre/hot":"Hot (18+)"
 };
 const RANKING_PRESETS=[
  {id:"top",label:"🏆 Top"},
  {id:"trending",label:"🔥 Trending"},
  {id:"movies",label:"🎬 Movies"},
  {id:"hollywood",label:"🌍 Hollywood"},
  {id:"action",label:"💥 Action"},
  {id:"series",label:"📺 Series"},
  {id:"anime",label:"🍥 Anime"},
  {id:"animation",label:"🎨 Animation"},
  {id:"kdrama",label:"🇰🇷 K-Drama"},
  {id:"bollywood",label:"🎭 Bollywood"}
 ];
 const bnCatLabels={
  "/":"সব রিলিজ",
  "/type/movies":"মুভি",
  "/type/series":"ওয়েব সিরিজ",
  "/language/bangla":"বাংলা মুভি",
  "/language/bangla-dubbed":"বাংলা ডাবড",
  "/language/dual-audio":"ডুয়াল অডিও",
  "/language/hindi-dubbed":"হিন্দি ডাবড",
  "/language/hindi-dubbed-series":"হিন্দি ডাবড সিরিজ",
  "/bollywood":"বলিউড",
  "/language/english":"হলিউড",
  "/southindian":"সাউথ ইন্ডিয়ান",
  "/language/tamil":"তামিল",
  "/language/telugu":"তেলেগু",
  "/language/malayalam":"মালায়ালাম",
  "/language/kannada":"কন্নড়",
  "/language/punjabi":"পাঞ্জাবি",
  "/language/korean":"কে-ড্রামা",
  "/language/chinese":"সি-ড্রামা",
  "/language/japanese-drama":"জে-ড্রামা",
  "/language/turkish":"টার্কিশ ড্রামা",
  "/indian-series":"ভারতীয় সিরিজ",
  "/bengali-series":"বাংলা সিরিজ",
  "/anime":"এনিমে",
  "/genre/animation":"অ্যানিমেশন",
  "/genre/horror":"হরর",
  "/genre/action":"অ্যাকশন",
  "/genre/thriller":"থ্রিলার",
  "/genre/romance":"রোমান্স",
  "/genre/comedy":"কমেডি",
  "/genre/sci-fi":"সাই-ফাই",
  "/category/wwe":"রেসলিং",
  "/collection/mcu-marvel-cinematic-universe":"মার্ভেল ইউনিভার্স",
  "/collection/dc-universe-dceu-dcu":"ডিসি ইউনিভার্স",
  "/top-rated":"টপ রেটেড",
  "/top10":"টপ ১০",
  "/mostwatch/7d":"ট্রেন্ডিং"
 };
 const getBnCatLabel=(catPath,fallbackLabel)=>{
  const key=String(catPath||"").trim().toLowerCase();
  if(bnCatLabels[key])return bnCatLabels[key];
  const lbl=String(fallbackLabel||"").toLowerCase();
  if(/action/.test(lbl))return "অ্যাকশন";
  if(/thriller|mystery/.test(lbl))return "থ্রিলার";
  if(/horror/.test(lbl))return "হরর";
  if(/comedy/.test(lbl))return "কমেডি";
  if(/romance/.test(lbl))return "রোমান্স";
  if(/drama/.test(lbl))return "ড্রামা";
  if(/crime/.test(lbl))return "ক্রাইম";
  if(/sci-fi|fantasy/.test(lbl))return "সাই-ফাই";
  if(/bangla/.test(lbl))return "বাংলা";
  if(/hindi/.test(lbl))return "হিন্দি";
  return "";
 };
 function groupOf(item){
  const sections=(item._sections||[]).map(norm),type=norm(item.typeBadge||item.type),country=norm(item.country);
  if(sections.some(s=>s.includes("k drama")||s.includes("k-drama")))return "kdrama";
  if(sections.some(s=>s.includes("c drama")||s.includes("c-drama")))return "cdrama";
  if(sections.some(s=>s.includes("south indian")||s.includes("south movie")))return "south";
  if(sections.some(s=>s.includes("bollywood")))return "bollywood";
  if(sections.some(s=>s.includes("hollywood")))return "hollywood";
  if(["united states","usa","us","united kingdom","uk","britain","american","british"].includes(country))return "hollywood";
  if(type==="anime"||sections.some(s=>s.includes("anime")))return "anime";
  if(type==="series"||type==="drama"||sections.some(s=>s.includes("drama")||s.includes("series")))return "drama";
  if(type==="movie")return "movie";
  return "";
 }
 function categoryMatches(item){
  if(!selected)return true;
  if(selected.startsWith("cv:"))return groupOf(item)===selected.slice(3);
  const c=(Array.isArray(data.categories)?data.categories:[]).find(x=>[x.path,x.slug,x.label,x.name,x.title].some(v=>norm(v)===norm(selected)));
  const path=text(c?.path||selected),label=norm(c?.label||c?.name||c?.title||selected);
  const sections=(item._sections||[]).map(norm),language=norm(item.language),type=norm(item.typeBadge);
  const genres=norm(item.sportGenre||item.genre||"").split(/[,/|]/).map(norm);
  if(path==="/"||label==="home")return true;
  if(path==="/mostwatch/7d")return (item._sources||[]).includes("trending");
  if(path==="/upcoming")return (item._sources||[]).includes("comingSoon")||sections.includes("coming soon");
  if(path==="/type/movies")return type==="movie";
  if(path==="/type/series")return type==="series"||type==="drama";
  if(path==="/anime"||path==="/genre/animation")return type==="anime"||genres.includes("animation");
  if(path==="/language/hindi-dubbed")return isHindiDubbed(item);
  if(path==="/language/hindi")return language==="hindi"||language==="hindi original"||language==="hindi dubbed";
  if(path==="/language/bangla")return language.includes("bangla")||language.includes("bengali")||sections.some(s=>s.includes("bangla")||s.includes("bengali"));
  if(path==="/language/bangla-dubbed")return language==="bangla dubbed"||sections.some(s=>s.includes("bangla dubbed"));
  if(path==="/language/dual-audio")return language.includes("dual")||sections.some(s=>s.includes("dual audio"));
  if(path.startsWith("/language/")){
   const wanted=norm(path.split("/").pop()).replace("gujrati","gujarati");
   return language===wanted||language.startsWith(wanted+" ")||sections.some(s=>s===label);
  }
  if(path.startsWith("/genre/")){
   const wanted=norm(path.split("/").pop());
   return genres.includes(wanted);
  }
  if(path==="/bollywood")return sections.includes("bollywood movie");
  if(path==="/southIndian")return sections.some(s=>s.includes("south indian"));
  if(path==="/collections")return sections.some(s=>s.includes("collection"));
  if(path.startsWith("/collection/")||path.startsWith("/category/")||path==="/drama"||path==="/ongoing"||path==="/adult18plus"||path==="/western-tv"){
   return sections.includes(label)||sections.some(s=>s===label||s.includes(label)||label.includes(s));
  }
  return sections.includes(label)||sections.some(s=>s===label);
 }
 function matches(item){
  if(!apiCatalogMode&&!categoryMatches(item))return false;
  if(letter&&letter!=="#"){
   if(!text(item.title).toUpperCase().startsWith(letter))return false;
  }else if(letter==="#"){
   if(/^[A-Z]/i.test(text(item.title)))return false;
  }
  const lang=norm($("#catalogLanguageFilter")?.value||"");
  const kind=norm($("#catalogTypeFilter")?.value||"");
  const genre=norm($("#catalogGenreFilter")?.value||"");
  if(lang&&!norm([item.language,item.audioLanguage,item.title,...(item._sections||[])].join(" ")).includes(lang))return false;
  if(kind&&!norm([item.type,item.typeBadge,item.mediaType].join(" ")).includes(kind))return false;
  if(genre&&!norm([item.genre,item.genres,item.category,item.categoryName].join(" ")).includes(genre))return false;
  const q=norm(search?.value||"");
  const qCompact=compact(q);
  const usingInitialSearch=Boolean(apiSearchQuery&&q&&q===apiSearchQuery);
  if(q&&!usingInitialSearch){
   const hayStr=norm([item.title,item.description,item.language,item.country,item.sportGenre,item.genre,...vals(item),...(item._sections||[])].join(" "));
   const hayCompact=compact(hayStr);
   if(!hayStr.includes(q)&&!(qCompact.length>=3&&hayCompact.includes(qCompact)))return false;
  }
  return true;
 }
 function card(item,idx=99){
  const image=posterOf(item),p=/^(?:https?:\/\/|\/\/|\/api\/)/i.test(image)?image:"";
  const rawP=/^(?:https?:\/\/|\/\/|\/api\/)/i.test(String(item?.rawPoster||""))?String(item.rawPoster):"";
  const fbAttr=rawP&&rawP!==p?' data-fallback-src="'+esc(rawP)+'"':"";
  const loadAttr=(idx<6?'loading="eager"':'loading="lazy"')+(idx<4?' fetchpriority="high"':'');
  const title=text(item.title)||"Untitled",path=pathOf(item),b=badge(item);
  if(selected==="/upcoming"||isUpcomingUnreleased(item)){
   return '<article class="movie-card movie-api-card cv-card-upcoming" aria-label="'+esc(title)+' (Coming Soon)" title="'+esc(title)+' — Coming Soon"><div class="movie-api-poster">'+(p?'<img '+loadAttr+' decoding="async" referrerpolicy="no-referrer" src="'+esc(p)+'"'+fbAttr+' alt="'+esc(title)+'" data-poster-img="1">':'<span class="movie-api-placeholder">MOVIESTREAM BD</span>')+'</div></article>';
  }
  return '<article class="movie-card movie-api-card"><button class="movie-api-poster" type="button" data-path="'+esc(path)+'" data-title="'+esc(title)+'" '+(!path?"disabled":"")+' aria-label="Open '+esc(title)+'">'+(p?'<img '+loadAttr+' decoding="async" referrerpolicy="no-referrer" src="'+esc(p)+'"'+fbAttr+' alt="'+esc(title)+'" data-poster-img="1">':'<span class="movie-api-placeholder">MOVIESTREAM BD</span>')+'<span class="quality">'+esc(item.quality||item.typeBadge||"HD")+'</span>'+(b?'<span class="movie-api-language-badge">'+b+'</span>':"")+'<span class="overlay">▶<small>View details &amp; watch</small></span></button><div class="movie-info"><h3>'+esc(title)+'</h3><p>'+esc(item.language||item.country||item.typeBadge||"")+'</p></div></article>';
 }
 function link(extra){
  const p=new URLSearchParams();
  if(selected)p.set("category",selected);
  if(rankingParam)p.set("ranking",rankingParam);
  if(filterMode)p.set("filter","1");
  if(sourceParam)p.set("source",sourceParam);
  if(yearParam)p.set("year",yearParam);
  if(countryParam)p.set("country",countryParam);
  if(sortParam)p.set("sort",sortParam);
  if(catFilterParam)p.set("cat",catFilterParam);
  if(genreFilterParam)p.set("genre",genreFilterParam);
  if(letter)p.set("letter",letter);
  if(search?.value.trim())p.set("q",search.value.trim());
  Object.entries(extra||{}).forEach(([k,v])=>{if(v)p.set(k,String(v));else p.delete(k)});
  return "catalog.html?"+p.toString();
 }
 function render(){
  if(!data)return;
  const q=norm(search?.value||"");
  const keepSearchOrder=Boolean(apiSearchQuery&&q&&q===apiSearchQuery);
  const hasLocalSubFilter=Boolean(
   letter ||
   norm($("#catalogLanguageFilter")?.value||"") ||
   (!filterMode && norm($("#catalogTypeFilter")?.value||"")) ||
   (!filterMode && norm($("#catalogGenreFilter")?.value||"")) ||
   (q&&!keepSearchOrder)
  );
  const matched=all.filter(item=>!isNigerian(item)&&matches(item));
  const keepServerOrder=keepSearchOrder||(apiCatalogMode&&!hasLocalSubFilter&&selected!=="/top-rated");
  const filtered=keepServerOrder?matched:matched.sort(categoryPriority);
  const effectivePageSize=apiCatalogMode
   ? Math.max(1,Math.min(pageSize,Number(apiMeta?.perPage||apiMeta?.pageSize)||pageSize))
   : pageSize;
  const rawApiTotal=Math.max(0,Number(apiMeta?.totalCount||apiMeta?.totalItems||0));
  const apiTotalCount=rawApiTotal>0&&rawApiTotal<900000?rawApiTotal:0;
  let pages=apiCatalogMode
   ? Math.max(1,Number(apiMeta?.maxPage||apiMeta?.totalPages||apiMeta?.pages)||(apiTotalCount>0?Math.ceil(apiTotalCount/effectivePageSize):1))
   : Math.max(1,Math.ceil(filtered.length/effectivePageSize));
  if(apiCatalogMode){
   if(apiMeta?.hasMore===true&&pages<=page)pages=page+1;
   else if(apiMeta?.hasMore===false&&filtered.length>0&&pages>page)pages=page;
  }
  const safePage=Math.max(1,Math.min(page,pages));
  const start=(safePage-1)*effectivePageSize;
  const items=apiCatalogMode
   ? filtered.slice(0,effectivePageSize)
   : filtered.slice(start,start+effectivePageSize);
  root.innerHTML=items.map((item,idx)=>card(item,idx)).join("")||'<p class="muted">এই Category-তে কোনো title পাওয়া যায়নি। অন্য Category নির্বাচন করো।</p>';
  const c=(data.categories||[]).find(x=>[x.path,x.slug,x.label,x.name,x.title].some(v=>norm(v)===norm(selected)));
  if(rankingParam){
   const rp=RANKING_PRESETS.find(r=>r.id===rankingParam);
   heading.textContent=(rp?rp.label.replace(/^[^\p{L}\p{N}]+/u,"").trim():rankingParam.toUpperCase())+" Ranking";
  }else if(filterMode){
   heading.textContent="Filtered Catalog";
  }else{
   heading.textContent=selected?stripCatBrand(customLabels[selected]||c?.label||c?.name||c?.title||selected)||selected:"All Movies & Dramas A–Z";
  }
  if(apiCatalogMode){
   if(hasLocalSubFilter){
    status.textContent="Page "+safePage+" of "+pages+" · Filtered "+items.length+" titles on this page";
   }else{
    const rangeStr=items.length?(start+1)+"–"+(start+items.length):"0";
    const totalCount=Math.max(items.length,apiTotalCount);
    const totalLabel=totalCount>0?(apiMeta?.isExactTotal===false?totalCount+"+":String(totalCount))+" titles · ":"";
    status.textContent=totalLabel+"Page "+safePage+" of "+pages+" · Showing "+rangeStr;
   }
  }else{
   status.textContent=filtered.length+" titles · Page "+safePage+" of "+pages+" · Showing "+(filtered.length?start+1:0)+"–"+Math.min(start+effectivePageSize,filtered.length);
  }

  const pageNumbers=[...new Set([1,safePage-1,safePage,safePage+1,pages].filter(n=>n>=1&&n<=pages))].sort((a,b)=>a-b);
  let html="";
  if(safePage>1)html+='<a class="btn ghost" href="'+esc(link({page:safePage-1}))+'">‹ Previous</a>';
  let previous=0;
  pageNumbers.forEach(n=>{
   if(previous&&n-previous>1)html+='<span class="catalog-page-gap">…</span>';
   html+='<a class="btn '+(n===safePage?"primary":"ghost")+'" href="'+esc(link({page:n}))+'">'+n+'</a>';
   previous=n;
  });
  if(safePage<pages&&(!apiCatalogMode||apiMeta?.hasMore!==false))html+='<a class="btn ghost" href="'+esc(link({page:safePage+1}))+'">Next ›</a>';
  pager.innerHTML=html;
 }
 function setAllCatsOpen(open){
  if(!allCatsPanel||!allCatsToggle)return;
  allCatsPanel.hidden=!open;
  allCatsToggle.setAttribute("aria-expanded",open?"true":"false");
  const total=allApiCategories.length||(Array.isArray(data?.categories)?data.categories.length:0);
  allCatsToggle.textContent=(open?"Hide Categories ▴":"All Categories"+(total?" ("+total+")":"")+" ▾");
 }
 function renderAllCatsPanel(cats){
  if(!allCatsPanel)return;
  if(!cats.length){allCatsPanel.hidden=true;return;}
  const groupsOrder=["Collections","OTT Platforms","Languages & Regions","Genres"];
  const grouped=new Map();
  cats.forEach(c=>{
   const g=text(c.group)||"Collections";
   if(!grouped.has(g))grouped.set(g,[]);
   grouped.get(g).push(c);
  });
  const orderedGroups=[...new Set([...groupsOrder,...grouped.keys()])].filter(g=>grouped.has(g));
  allCatsPanel.innerHTML=orderedGroups.map(groupName=>{
   const list=grouped.get(groupName)||[];
   return '<div class="cv-all-cats-group"><div class="cv-all-cats-group-title">'+esc(groupName)+' <span>('+list.length+')</span></div><div class="cv-all-cats-grid">'+
    list.map(c=>{
     const value=text(c.path)||text(c.slug)||text(c.label);
     const label=stripCatBrand(text(c.label)||text(c.name)||text(c.title)||value)||value;
     const bnSub=getBnCatLabel(value,label);
     const icon=text(c.icon)||"🎬";
     const active=norm(value)===norm(selected);
     return '<a class="cv-all-cat-item '+(active?"active":"")+'" href="catalog.html?category='+encodeURIComponent(value)+'"><span class="cv-all-cat-ico" aria-hidden="true">'+icon+'</span><span class="cv-all-cat-copy"><b>'+esc(label)+'</b>'+(bnSub?'<small>'+esc(bnSub)+'</small>':"")+'</span></a>';
    }).join("")+
   '</div></div>';
  }).join("");
  const shouldOpen=viewAllCats||allCatsToggle?.getAttribute("aria-expanded")==="true";
  setAllCatsOpen(shouldOpen);
 }
 function renderRankingsBar(){
  if(!rankingsBar)return;
  rankingsBar.innerHTML=RANKING_PRESETS.map(r=>
   '<a class="cv-ranking-chip '+(rankingParam===r.id?"active":"")+'" href="catalog.html?ranking='+encodeURIComponent(r.id)+'">'+esc(r.label)+'</a>'
  ).join("")+
  '<a class="cv-ranking-chip '+(selected==="/updates-24h"?"active":"")+'" href="catalog.html?category=%2Fupdates-24h">⚡ 24h Updates</a>'+
  '<a class="cv-ranking-chip" href="reels.html">🎬 Reels</a>';
 }
 function renderNav(){
  renderRankingsBar();
  const cats=allApiCategories.length?allApiCategories:(Array.isArray(data?.categories)?data.categories:[]);
  const seen=new Set(),items=[];
  cats.forEach(c=>{
   const value=text(c.path)||text(c.slug)||text(c.label)||text(c.name)||text(c.title);
   const rawLabel=text(c.label)||text(c.name)||text(c.title)||text(c.slug)||value;
   const label=stripCatBrand(rawLabel)||rawLabel,key=norm(value);
   if(value&&label&&!seen.has(key)){seen.add(key);items.push({value,label,group:c.group,icon:c.icon});}
  });
  const topQuick=items.filter(c=>c.group!=="Genres");
  const quickList=topQuick.length?topQuick:items;
  nav.innerHTML='<a class="catalog-chip '+(!selected&&!rankingParam&&!filterMode?"active":"")+'" href="catalog.html">ALL A–Z</a>'+quickList.map(c=>'<a class="catalog-chip '+(norm(c.value)===norm(selected)?"active":"")+'" href="catalog.html?category='+encodeURIComponent(c.value)+'">'+esc(c.label)+'</a>').join("");
  renderAllCatsPanel(cats);
  const letters="ABCDEFGHIJKLMNOPQRSTUVWXYZ#".split("");
  az.innerHTML=letters.map(l=>'<a class="catalog-letter '+(letter===l?"active":"")+'" href="'+esc(link({letter:l,page:1}))+'">'+l+'</a>').join("");
 }
 function applyFilterOptions(d){
  if(!d||d.ok!==true)return;
  const fill=(id,values,fallbackVal="")=>{
   const el=$(id);if(!el)return;
   const current=el.value||fallbackVal;
   el.length=1;
   const seen=new Set();
   (Array.isArray(values)?values:[]).forEach(v=>{
    const val=typeof v==="string"?v:String(v?.value??v?.id??v?.code??v?.label??v?.name??v?.title??"");
    const lbl=typeof v==="string"?v:String(v?.label??v?.name??v?.title??v?.value??val);
    if(!val||seen.has(val))return;
    seen.add(val);
    const o=document.createElement("option");
    o.value=val;o.textContent=lbl;
    el.appendChild(o);
   });
   if(current)el.value=current;
  };
  fill("#catalogLanguageFilter",d.languages||d.language||d.audioLanguages);
  fill("#catalogTypeFilter",d.types||d.type||d.mediaTypes,catFilterParam);
  fill("#catalogGenreFilter",d.genres||d.genre,genreFilterParam);
  fill("#catalogYearFilter",d.years||d.year,yearParam);
  fill("#catalogCountryFilter",d.countries||d.country,countryParam);
  if(Array.isArray(d.sortOptions)&&d.sortOptions.length){
   fill("#catalogSortFilter",d.sortOptions,sortParam);
  }else if(sortParam&&$("#catalogSortFilter")){
   $("#catalogSortFilter").value=sortParam;
  }
  if(sourceParam&&$("#catalogSourceFilter"))$("#catalogSourceFilter").value=sourceParam;
 }
 async function loadFilterOptions(){
  const cached=readLocal(OPTS_CACHE_KEY,OPTS_TTL);
  if(cached)applyFilterOptions(cached);
  try{
   const ac=typeof AbortController!=="undefined"?new AbortController():null;
   const tm=ac?setTimeout(()=>ac.abort(),8000):0;
   const r=await fetch("/api/movie-api/filter-options",ac?{signal:ac.signal}:undefined).finally(()=>{if(tm)clearTimeout(tm);});
   const d=await r.json();if(!r.ok||d.ok!==true)return;
   applyFilterOptions(d);writeLocal(OPTS_CACHE_KEY,d);
  }catch{}
 }
 ["#catalogLanguageFilter","#catalogTypeFilter","#catalogGenreFilter"].forEach(id=>$(id)?.addEventListener("change",render));
 async function ensureCategories(){
  if(allApiCategories.length)return allApiCategories;
  const cached=readLocal(CATS_CACHE_KEY,CATS_TTL);
  if(Array.isArray(cached)&&cached.length){
   allApiCategories=cached;
   fetch("/api/movie-api/categories",{headers:{Accept:"application/json"},cache:"default"})
    .then(r=>r.json()).then(d=>{if(d?.ok&&Array.isArray(d.categories)&&d.categories.length){allApiCategories=d.categories;writeLocal(CATS_CACHE_KEY,d.categories);if(data){data.categories=d.categories;renderNav();}}})
    .catch(()=>{});
   return allApiCategories;
  }
  try{
   const ac=typeof AbortController!=="undefined"?new AbortController():null;
   const tm=ac?setTimeout(()=>ac.abort(),8000):0;
   const r=await fetch("/api/movie-api/categories",{headers:{Accept:"application/json"},cache:"default",...(ac?{signal:ac.signal}:{})}).finally(()=>{if(tm)clearTimeout(tm);});
   const d=await r.json();
   if(r.ok&&d?.ok&&Array.isArray(d.categories)){allApiCategories=d.categories;writeLocal(CATS_CACHE_KEY,d.categories);return allApiCategories;}
  }catch{}
  return [];
 }
 const dedupeCatalogItems=(items,isHindi)=> {
  const unique=new Map();
  (Array.isArray(items)?items:[]).forEach(item=>{
   const key=pathOf(item)||norm(item.title);
   if(key&&!unique.has(key))unique.set(key,{...item,_sections:[],_sources:["catalog"]});
  });
  return [...unique.values()].filter(item=>!isNigerian(item)).map(item=>isHindi?({...item,_hindiCatalog:true}):item);
 };
  async function load(){
  const q=params.get("q")||"";
  if(search)search.value=q;
  apiCatalogMode=false;
  apiMeta=null;
  const lang=getApiLang();
  const langQs=lang&&lang!=="en"?"&lang="+encodeURIComponent(lang):"";
  try{
   const catsPromise=ensureCategories();
   if(q){
    const cats=await catsPromise;
    data={categories:cats};
    status.textContent="Searching movies and dramas…";
    let safeQs = "";
    try {
      if (localStorage.getItem("cv_family_safe_v1") === "1") safeQs = "&safe=1";
    } catch {}
    const reqUrl="/api/movie-api/search?q="+encodeURIComponent(q)+"&page="+page+safeQs+langQs;
    const pre=window.__cvCatalogPreload;
    let response,payload;
    if(pre&&pre.url===reqUrl&&pre.promise){
     window.__cvCatalogPreload=null;
     payload=await pre.promise;
     response={ok:Boolean(payload&&payload.ok!==false),status:200};
    }else{
     ({res:response,data:payload}=await fetchJsonSafe(reqUrl,{headers:{Accept:"application/json"},cache:"default"}));
    }
    if(!response.ok||payload.ok!==true)throw new Error(payload.error||"Movie Search API unavailable");
    const unique=new Map();
    (Array.isArray(payload.items)?payload.items:[]).filter(item=>!isNigerian(item)).forEach(item=>{
     const key=pathOf(item)||norm(item.title);
     if(key&&!unique.has(key))unique.set(key,{...item,_sections:[],_sources:["search"],_hindiCatalog:isHindiDubbed(item)});
    });
    all=[...unique.values()];
    apiCatalogMode=true;
    apiMeta=payload;
    apiSearchQuery=norm(q);
    if(!all.length)status.textContent="No matching movies or dramas found.";
   }else if(rankingParam){
    status.textContent="Loading "+rankingParam.toUpperCase()+" ranking…";
    const reqUrl="/api/movie-api/ranking?list="+encodeURIComponent(rankingParam)+"&page="+Math.max(1,Math.min(1000,page))+(sourceParam?"&source="+encodeURIComponent(sourceParam):"")+langQs;
    const pre=window.__cvCatalogPreload;
    const rankPromise=(pre&&pre.url===reqUrl&&pre.promise)
     ? pre.promise.then(d=>{window.__cvCatalogPreload=null;return {res:{ok:Boolean(d&&d.ok===true),status:200},data:d};})
     : fetchJsonSafe(reqUrl,{headers:{Accept:"application/json"},cache:"default"});
    const [{res:rr,data:rankPayload},cats]=await Promise.all([rankPromise,catsPromise]);
    if(!rr.ok||rankPayload.ok!==true)throw new Error(rankPayload.error||"Ranking API unavailable");
    data={categories:cats};
    all=dedupeCatalogItems(rankPayload.items,false);
    apiCatalogMode=true;
    apiMeta=rankPayload;
   }else if(filterMode){
    status.textContent="Applying server filters…";
    const fq=new URLSearchParams({page:String(Math.max(1,Math.min(1000,page)))});
    if(sourceParam)fq.set("source",sourceParam);
    if(catFilterParam)fq.set("cat",catFilterParam);
    if(genreFilterParam)fq.set("genre",genreFilterParam);
    if(yearParam)fq.set("year",yearParam);
    if(countryParam)fq.set("country",countryParam);
    if(sortParam)fq.set("sort",sortParam);
    if(lang&&lang!=="en")fq.set("lang",lang);
    const reqUrl="/api/movie-api/filter?"+fq.toString();
    const pre=window.__cvCatalogPreload;
    const filterPromise=(pre&&pre.url===reqUrl&&pre.promise)
     ? pre.promise.then(d=>{window.__cvCatalogPreload=null;return {res:{ok:Boolean(d&&d.ok===true),status:200},data:d};})
     : fetchJsonSafe(reqUrl,{headers:{Accept:"application/json"},cache:"default"});
    const [{res:fr,data:filterPayload},cats]=await Promise.all([filterPromise,catsPromise]);
    if(!fr.ok||filterPayload.ok!==true)throw new Error(filterPayload.error||"Filter API unavailable");
    data={categories:cats};
    all=dedupeCatalogItems(filterPayload.items,false);
    apiCatalogMode=true;
    apiMeta=filterPayload;
   }else{
    const customPaths={
     "cv:movie":"/type/movies",
     "cv:anime":"/anime",
     "cv:drama":"/drama",
     "cv:kdrama":"/language/korean",
     "cv:cdrama":"/language/chinese",
     "cv:south":"/southIndian",
     "cv:bollywood":"/bollywood",
     "cv:hollywood":"/language/english"
    };
    const directApiPath=!selected?"/all":(customPaths[selected]||(selected.startsWith("/")?selected:""));
    if(directApiPath){
     const safePageNum=Math.max(1,Math.min(1000,page));
     const cacheKey=`${directApiPath.toLowerCase()}:${safePageNum}:${lang}`;
     const cachedPage=readCatalogCache(cacheKey);
     const cachedCats=allApiCategories.length?allApiCategories:(readLocal(CATS_CACHE_KEY,CATS_TTL)||[]);
     let paintedCached=false;
     if(cachedPage){
      allApiCategories=cachedCats;
      data={categories:cachedCats};
      all=dedupeCatalogItems(cachedPage.items,directApiPath==="/language/hindi-dubbed");
      apiCatalogMode=true;
      apiMeta=cachedPage;
      renderNav();
      render();
      paintedCached=true;
     }else{
      status.textContent="Loading "+(stripCatBrand(customLabels[selected]||selected)||"All Movies & Dramas")+" · Page "+page+"…";
     }
     const reqUrl="/api/movie-api/catalog?category="+encodeURIComponent(directApiPath)+"&page="+safePageNum+langQs;
     const pre=window.__cvCatalogPreload;
     const catalogFetchPromise=(pre&&pre.url===reqUrl&&pre.promise)
      ? pre.promise.then(d=>{window.__cvCatalogPreload=null;return {res:{ok:Boolean(d&&d.ok===true),status:200},data:d};})
      : fetchJsonSafe(reqUrl,{headers:{Accept:"application/json"},cache:"default"});
     const [{res:cr,data:pagePayload},cats]=await Promise.all([catalogFetchPromise,catsPromise]);
     if(!cr.ok||pagePayload.ok!==true){if(!paintedCached)throw new Error(pagePayload.error||"Movie Catalog API unavailable");return;}
     writeCatalogCache(cacheKey,pagePayload);
     data={categories:cats};
     all=dedupeCatalogItems(pagePayload.items,directApiPath==="/language/hindi-dubbed");
     apiCatalogMode=true;
     apiMeta=pagePayload;
     if(paintedCached&&window.scrollY>160)return;
    }else{
     status.textContent="Loading Movie API catalog…";
     const [{res:response,data:payload},cats]=await Promise.all([
      fetchJsonSafe("/api/movie-api/home"+(lang&&lang!=="en"?"?lang="+encodeURIComponent(lang):""),{headers:{Accept:"application/json"},cache:"default"}),
      catsPromise
     ]);
     if(!response.ok||payload.ok!==true)throw new Error(payload.error||"Movie API unavailable");
     data=payload;
     if(cats.length)data.categories=cats;
     else if(Array.isArray(payload.categories)&&payload.categories.length)allApiCategories=payload.categories;
     const category=(data.categories||[]).find(x=>[x.path,x.slug,x.label,x.name,x.title].some(v=>norm(v)===norm(selected)));
     const apiPath=text(category?.path)||"/all";
     if(apiPath&&(apiPath!=="/"||selected==="/")){
      const {res:cr,data:pagePayload}=await fetchJsonSafe("/api/movie-api/catalog?category="+encodeURIComponent(apiPath)+"&page="+Math.max(1,Math.min(1000,page))+langQs,{headers:{Accept:"application/json"},cache:"default"});
      if(!cr.ok||pagePayload.ok!==true)throw new Error(pagePayload.error||"Movie Catalog API unavailable");
      all=dedupeCatalogItems(pagePayload.items,apiPath==="/language/hindi-dubbed");
      apiCatalogMode=true;
      apiMeta=pagePayload;
     }else{
      all=flatten(data);
     }
    }
   }
   renderNav();
   render();
  }catch(e){status.textContent="Catalog load failed: "+(e.message||"Unknown error");}
 }
  root.addEventListener("click",e=>{const b=e.target.closest("[data-path]");if(b?.dataset.path)location.href="watch.html?path="+encodeURIComponent(b.dataset.path)+"&title="+encodeURIComponent(b.dataset.title||"");});
  function saveSearchHistory(q){
   const clean=String(q||"").trim();
   if(clean.length<2)return;
   if(window.CineVerseSearch?.saveHistory){window.CineVerseSearch.saveHistory(clean);return;}
   try{
    const list=JSON.parse(localStorage.getItem("cv_recent_searches_v1")||"[]");
    const arr=(Array.isArray(list)?list:[]).filter(x=>(typeof x==="string"?x:x?.q||"").toLowerCase()!==clean.toLowerCase());
    localStorage.setItem("cv_recent_searches_v1",JSON.stringify([{q:clean,type:"0",ts:Date.now()},...arr].slice(0,15)));
   }catch{}
  }
  function renderCatalogHistory(){
   const bar=$("#catalogSearchHistory");if(!bar)return;
   let items=[];
   if(window.CineVerseSearch?.getHistory){items=window.CineVerseSearch.getHistory();}
   else{try{items=(JSON.parse(localStorage.getItem("cv_recent_searches_v1")||"[]")||[]).map(x=>typeof x==="string"?{q:x}:x).filter(x=>x?.q);}catch{items=[];}}
   if(!items.length){bar.hidden=true;bar.innerHTML="";return;}
   bar.hidden=false;
   bar.innerHTML='<span class="cv-catalog-history-label">Recent Searches:</span>'+
    items.slice(0,8).map(item=>'<span class="cv-history-pill"><a class="cv-history-pill-link" href="catalog.html?q='+encodeURIComponent(item.q)+'">'+esc(item.q)+'</a><button type="button" class="cv-history-pill-del" data-cat-del-history="'+esc(item.q)+'" aria-label="Remove '+esc(item.q)+'">×</button></span>').join("")+
    '<button type="button" class="cv-clear-btn" id="catalogHistoryClear" style="margin-left:auto">Clear</button>';
  }
  $("#catalogSearchHistory")?.addEventListener("click",e=>{
   const del=e.target.closest("[data-cat-del-history]");
   if(del){
    const q=del.dataset.catDelHistory||"";
    if(window.CineVerseSearch?.removeHistory)window.CineVerseSearch.removeHistory(q);
    else{try{const list=JSON.parse(localStorage.getItem("cv_recent_searches_v1")||"[]").filter(x=>(typeof x==="string"?x:x?.q||"").toLowerCase()!==q.toLowerCase());localStorage.setItem("cv_recent_searches_v1",JSON.stringify(list));}catch{}}
    renderCatalogHistory();return;
   }
   if(e.target.closest("#catalogHistoryClear")){
    if(window.CineVerseSearch?.clearHistory)window.CineVerseSearch.clearHistory();
    else{try{localStorage.removeItem("cv_recent_searches_v1");}catch{}}
    renderCatalogHistory();
   }
  });
  window.addEventListener("cv:search-history-change",renderCatalogHistory);
  if(params.get("q"))saveSearchHistory(params.get("q"));
  const applyServerFilter=()=>{
   const p=new URLSearchParams({filter:"1",page:"1"});
   const src=$("#catalogSourceFilter")?.value||"";
   const typ=$("#catalogTypeFilter")?.value||"";
   const gen=$("#catalogGenreFilter")?.value||"";
   const yr=$("#catalogYearFilter")?.value||"";
   const ctry=$("#catalogCountryFilter")?.value||"";
   const srt=$("#catalogSortFilter")?.value||"";
   if(src)p.set("source",src);
   if(typ)p.set("cat",typ);
   if(gen)p.set("genre",gen);
   if(yr)p.set("year",yr);
   if(ctry)p.set("country",ctry);
   if(srt)p.set("sort",srt);
   location.href="catalog.html?"+p.toString();
  };
  $("#catalogServerFilterBtn")?.addEventListener("click",applyServerFilter);
  ["#catalogSourceFilter","#catalogYearFilter","#catalogCountryFilter","#catalogSortFilter"].forEach(id=>$(id)?.addEventListener("change",applyServerFilter));
  window.addEventListener("cv:lang-change",load);
  search?.addEventListener("keydown",e=>{if(e.key==="Enter"){saveSearchHistory(search.value);location.href=link({page:1});}});
  $("#catalogSearchButton")?.addEventListener("click",()=>{saveSearchHistory(search?.value);location.href=link({page:1});});
  allCatsToggle?.addEventListener("click",()=>{const isOpen=allCatsToggle.getAttribute("aria-expanded")==="true";setAllCatsOpen(!isOpen);});
  $("#catalogRefresh")?.addEventListener("click",load);
  if(!window.__cvPosterRecoveryInstalled){
   window.__cvPosterRecoveryInstalled=true;
   document.addEventListener("error",e=>{
    const img=e.target;
    if(!(img instanceof HTMLImageElement)||!img.dataset.posterImg)return;
    const fb=img.dataset.fallbackSrc||"";
    if(fb&&!img.dataset.triedFb){img.dataset.triedFb="1";img.src=fb;return;}
    const sib=img.nextElementSibling;
    if(sib&&(sib.classList?.contains("cv-card-fallback")||sib.classList?.contains("cv-rank-thumb-fallback"))){
     img.style.display="none";
     sib.hidden=false;
    }else if(img.parentElement&&!img.parentElement.querySelector(".movie-api-placeholder")){
     img.style.display="none";
     const ph=document.createElement("span");
     ph.className="movie-api-placeholder";
     ph.textContent=img.alt||"MOVIESTREAM BD";
     img.parentElement.insertBefore(ph,img);
    }else{
     img.style.visibility="hidden";
    }
   },true);
  }
  renderCatalogHistory();loadFilterOptions();load();
 })();
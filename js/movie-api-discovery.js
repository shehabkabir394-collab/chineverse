(()=>{"use strict";const g=e=>document.querySelector(e),d=e=>String(e??"").replace(/[&<>"']/g,t=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[t]),U=e=>/^(?:https?:\/\/|\/api\/|favicon\.svg)/i.test(String(e||""))?String(e):"",N=e=>{const t=String(e?.rawPoster||"");return/^(?:https?:\/\/|\/\/|\/api\/)/i.test(t)?t:""},H="cv_recent_searches_v1",X="cv_family_safe_v1";function q(){try{return localStorage.getItem(X)==="1"}catch{return!1}}function B(e){if(!e||typeof e!="object")return!1;if(e.isAdult===!0)return!0;const t=`${e.title||""} ${e.genre||""} ${e.category||""} ${e.platform||""}`;return/\b(?:adult|erotic|18\+|xxx|porn|softcore|vivamax)\b/i.test(t)||/^(?:hot|midnight)$/i.test(String(e.genre||"").trim())}function L(e){if(!e||typeof e!="object")return!1;const t=String(e.country||e.countryName||"").trim();if(/\b(?:nigeria|nollywood|ghana)\b/i.test(t))return!0;const a=String(e.title||"").trim(),c=`${a} ${e.language||""} ${e.genre||""} ${e.platform||""} ${t} ${e.description||e.storyline||""}`;return!!(/\b(?:nollywood|nigeria|nigerian|yoruba|igbo|hausa|naija|lagos|abuja|odunlade|funke\s+akindele|iyabo\s+ojo|osita\s+iheme|pete\s+edochie|ramsey\s+nouah|genevieve\s+nnaji|omoni\s+oboli|akotagiri|jagun\s+jagun|anik[uo]lapo|omo\s+ghetto|king\s+of\s+boys)\b/i.test(c)||/^(?:akotagiri|save\s+my\s+life\s*2|the\s+wrong\s+boyfriend|love\s+is\s+blind|husband\s+on\s+lease)$/i.test(a)&&!/\b(?:india|korean|japan|china|bangla|hindi|united\s+states|uk|turkey)\b/i.test(`${t} ${e.language||""}`))}function G(e){if(typeof e=="string"){const t=e.trim();return t?{q:t,type:"0",ts:0}:null}if(e&&typeof e=="object"){const t=String(e.q||e.query||"").trim();return t?{q:t,type:String(e.type||"0"),ts:Number(e.ts)||0}:null}return null}function T(){try{const e=JSON.parse(localStorage.getItem(H)||"[]");if(!Array.isArray(e))return[];const t=new Set,a=[];for(const c of e){const r=G(c);if(!r)continue;const n=r.q.toLowerCase();if(!t.has(n)&&(t.add(n),a.push(r),a.length>=15))break}return a}catch{return[]}}function F(e){try{localStorage.setItem(H,JSON.stringify(e.slice(0,15)))}catch{}window.dispatchEvent(new CustomEvent("cv:search-history-change"))}function $(e,t=S){const a=String(e||"").trim();if(a.length<1)return;const c=T().filter(n=>n.q.toLowerCase()!==a.toLowerCase()),r=[{q:a,type:String(t||"0"),ts:Date.now()},...c].slice(0,15);F(r)}function Q(e){const t=String(e||"").trim().toLowerCase();if(!t)return;const a=T().filter(c=>c.q.toLowerCase()!==t);F(a)}function z(){try{localStorage.removeItem(H)}catch{}window.dispatchEvent(new CustomEvent("cv:search-history-change"))}function M(e){document.querySelector(".cv-toast")?.remove();const t=document.createElement("div");t.className="cv-toast",t.textContent=e,document.body.appendChild(t),setTimeout(()=>t.remove(),2400)}function V(){let e=g("#cvSearchOverlay");return e||(e=document.createElement("div"),e.id="cvSearchOverlay",e.className="cv-search-overlay",e.hidden=!0,e.setAttribute("role","dialog"),e.setAttribute("aria-modal","true"),e.setAttribute("aria-label","Search movies, series, drama and anime"),e.innerHTML=`
      <div class="cv-search-overlay-head">
        <button type="button" id="cvSearchBack" class="cv-search-back-btn" aria-label="Close search">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
        </button>
        <form id="cvSearchOverlayForm" class="cv-search-overlay-input-box" role="search">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="color:#8b95a7;flex-shrink:0"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input id="cvSearchOverlayInput" type="search" placeholder="Search movies, series, south movie, anime\u2026" autocomplete="off" aria-label="Search titles">
          <button type="button" id="cvSearchOverlayClear" class="cv-search-input-clear" hidden aria-label="Clear input">\xD7</button>
          <button type="submit" class="cv-search-inline-submit">Search</button>
        </form>
        <button type="button" id="cvSearchMicBtn" class="cv-search-mic-btn" aria-label="Voice search" title="Voice search">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 1 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"/></svg>
        </button>
      </div>
      <div id="cvSearchResultsTabs" class="cv-search-overlay-tabs" role="tablist" aria-label="Filter search results" hidden>
        <button type="button" class="cv-search-tab active" data-search-type="0" role="tab" aria-selected="true">All</button>
        <button type="button" class="cv-search-tab" data-search-type="1" role="tab" aria-selected="false">Movie</button>
        <button type="button" class="cv-search-tab" data-search-type="2" role="tab" aria-selected="false">Series</button>
        <button type="button" class="cv-search-tab" data-search-type="6" role="tab" aria-selected="false">Anime</button>
        <button type="button" class="cv-search-tab" data-search-type="2,7" role="tab" aria-selected="false">Drama</button>
      </div>
      <div id="cvSearchOverlayBody" class="cv-search-overlay-body"></div>
    `,document.body.appendChild(e),e)}let S="0",R="movie",w=null,x=[],O={movie:[],series:[],anime:[],drama:[]},Y=0,j=0,C=null,J=null;async function _(e=!1){const t=q();if(!e&&w&&J===t)return w;try{const a=typeof AbortController<"u"?new AbortController:null,c=a?setTimeout(()=>a.abort(),8e3):0,n=await(await fetch(`/api/movie-api/hot-search${t?"?safe=1":""}`,a?{signal:a.signal}:void 0).finally(()=>{c&&clearTimeout(c)})).json();J=t,w=Array.isArray(n?.items)?n.items.filter(s=>typeof s=="string"||s?.title&&!L(s)).slice(0,14):[],x=Array.isArray(n?.subjects)?n.subjects.filter(s=>!L(s)&&(!t||!B(s))).slice(0,12):[];const o=n?.rankings||{},l=s=>(Array.isArray(s)?s:[]).filter(u=>!L(u)&&(!t||!B(u))).slice(0,12);O={movie:l(o.movie?.length?o.movie:x),series:l(o.series),anime:l(o.anime),drama:l(o.drama)}}catch{w=["South Indian Hindi","Bangla Movies","K-Drama","Hindi Dubbed","Anime Hindi Dub","Web Series"],x=[],O={movie:[],series:[],anime:[],drama:[]}}return w}function K(){const e=O[R]||[];if(!e.length)return`<div class="cv-status-banner" style="margin-top:10px">Loading top ${d(R)} charts\u2026</div>`;const t='<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="7" width="20" height="14" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>',a=[];for(let c=0;c<e.length;c+=3)a.push(e.slice(c,c+3));return`
      <div class="cv-rank-scroller" id="cvRankScroller">
        ${a.map((c,r)=>`
            <div class="cv-rank-card">
              ${c.map((n,o)=>{const l=r*3+o+1,s=l===1?"r1":l===2?"r2":l===3?"r3":"rn",u=U(n.poster||n.previewImage||n.cover||n.rawPoster),v=N(n),i=v&&v!==u?` data-fallback-src="${d(v)}"`:"",h=n.path||"",f=h?`watch.html?path=${encodeURIComponent(h)}&title=${encodeURIComponent(n.title||"")}`:`catalog.html?q=${encodeURIComponent(n.title||"")}`,b=String(n.language||"").split("\xB7")[0].trim()||n.typeBadge||"HD",p=n.rating&&Number(n.rating)>0?`<span class="cv-rank-star">\u2605 ${d(n.rating)}</span>`:"",y=[n.year,n.country,n.genre?String(n.genre).split(",")[0].trim():""].filter(Boolean).slice(0,3).map(d),m=[p,...y].filter(Boolean).join('<span class="cv-rank-sep">|</span>');return`
                    <a class="cv-rank-row" href="${d(f)}">
                      <div class="cv-rank-thumb-wrap">
                        ${u?`<img loading="lazy" decoding="async" referrerpolicy="no-referrer" src="${d(u)}"${i} data-poster-img="1" alt="${d(n.title||"")}"><div class="cv-rank-thumb-fallback" hidden>\u25B6</div>`:'<div class="cv-rank-thumb-fallback">\u25B6</div>'}
                        <span class="cv-rank-badge ${s}">${l}</span>
                        <span class="cv-rank-thumb-lang">${d(b)}</span>
                      </div>
                      <div class="cv-rank-copy">
                        <b>${d(n.title||"Untitled")}</b>
                        <div class="cv-rank-meta">
                          <span class="cv-rank-tv">${t}</span>
                          ${m||`<span>${d(n.typeBadge||"Movie")}</span>`}
                        </div>
                      </div>
                    </a>
                  `}).join("")}
            </div>
          `).join("")}
      </div>
    `}function A(e){const t=g("#cvSearchResultsTabs");t&&(t.hidden=!0);const a=T(),c=w||[],r='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',n='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12.5 2C12.5 2 18 6.4 18 12.2a6 6 0 1 1-12 0c0-2.6 1.2-5.1 2.7-6.8 0 0 .2 2.4 1.8 2.9-.2-2.7 1-5 2-6.3z" fill="#f97316"/><path d="M12 10.5c1.8 1.5 2.5 3.1 2.5 4.7a2.5 2.5 0 1 1-5 0c0-1.1.5-2.1 1.3-2.9 0 0 .2 1 1 1.2-.1-1 .1-2 .2-3z" fill="#fde047"/></svg>',o='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="11" width="4.5" height="9" rx="1" fill="#ec4899"/><rect x="9.75" y="5" width="4.5" height="15" rx="1" fill="#f43f5e"/><rect x="16.5" y="14" width="4.5" height="6" rx="1" fill="#ec4899"/></svg>',l=[{key:"movie",label:"Movie"},{key:"series",label:"Series"},{key:"anime",label:"Anime"},{key:"drama",label:"Drama"}];e.innerHTML=`
      ${a.length?`
        <div class="cv-recent-head">
          <h3>Recent</h3>
          <button type="button" id="cvRecentClearBtn" class="cv-search-clear-action">
            ${r}
            <span>Clear</span>
          </button>
        </div>
        <div class="cv-chip-wrap">
          ${a.map(s=>`<button type="button" class="cv-search-chip" data-pick-query="${d(s.q)}">${d(s.q)}</button>`).join("")}
        </div>
      `:""}

      <div class="cv-recent-head cv-hot-head">
        <span class="cv-hot-title-group">
          ${n}
          <h3>Everyone is searching</h3>
        </span>
      </div>
      <div class="cv-chip-wrap">
        ${(c.length?c:["South Indian Hindi","Bangla Movies","K-Drama","Hindi Dubbed","Anime Hindi Dub"]).map(s=>{const u=typeof s=="string"?s:String(s.title||s.word||"");return u?`<button type="button" class="cv-search-chip" data-pick-query="${d(u)}">${d(u)}</button>`:""}).join("")}
      </div>

      <div class="cv-rank-header">
        <span class="cv-rank-chart-icon">${o}</span>
        <div class="cv-rank-tabs" role="tablist" aria-label="Trending rankings">
          ${l.map(s=>`<button type="button" class="cv-rank-tab ${R===s.key?"active":""}" data-rank-tab="${s.key}" role="tab" aria-selected="${R===s.key?"true":"false"}">${s.label}</button>`).join("")}
        </div>
      </div>
      <div id="cvRankPanel">${K()}</div>
    `}function Z(e,t,a,c=[]){const r=g("#cvSearchResultsTabs");r&&(r.hidden=!1);const n=q(),o=(Array.isArray(t)?t:[]).filter(i=>!L(i)&&(!n||!B(i))),l=[...new Set([...Array.isArray(c)?c:[],...o.map(i=>i.title)].map(i=>String(i||"").trim()).filter(i=>i&&i.toLowerCase()!==String(a||"").trim().toLowerCase()))].slice(0,8),s=l.length?`<div class="cv-search-sugg-wrap">
          <div class="cv-search-sugg-label">Suggestions</div>
          <div class="cv-search-sugg-list">
            ${l.map(i=>`<button type="button" class="cv-search-sugg-btn" data-pick-query="${d(i)}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg><span>${d(i)}</span></button>`).join("")}
          </div>
        </div>`:"",u=T().filter(i=>i.q.toLowerCase().includes(a.toLowerCase())&&i.q.toLowerCase()!==a.toLowerCase()).slice(0,4),v=u.length?`<div class="cv-chip-wrap" style="margin-bottom:14px">
          ${u.map(i=>`<button type="button" class="cv-search-chip" data-pick-query="${d(i.q)}">\u21BA ${d(i.q)}</button>`).join("")}
        </div>`:"";if(!o.length){e.innerHTML=`
        ${s}
        ${v}
        <div class="cv-status-banner">
          ${n?`No Family-Safe results found for \u201C${d(a)}\u201D.`:`No results found for \u201C${d(a)}\u201D in this tab. Try tapping a suggestion above or switching to <b>All</b>.`}
        </div>
      `;return}e.innerHTML=`
      ${s}
      ${v}
      <div class="cv-recent-head">
        <h3>Search Results (${o.length})</h3>
        <a class="cv-more-link" data-save-search href="catalog.html?q=${encodeURIComponent(a)}">Full catalog \u203A</a>
      </div>
      <div class="cv-search-result-list">
        ${o.slice(0,50).map(i=>{const h=U(i.poster||i.previewImage||i.cover||i.rawPoster),f=N(i),b=f&&f!==h?` data-fallback-src="${d(f)}"`:"",p=i.path||"",y=p?`watch.html?path=${encodeURIComponent(p)}&title=${encodeURIComponent(i.title||"")}`:`catalog.html?q=${encodeURIComponent(i.title||a)}`,m=i.rating?`<span class="cv-star">\u2605 ${d(i.rating)}</span>`:"",E=[i.year,i.language?String(i.language).split("\xB7")[0].trim():"",i.country,i.genre].filter(Boolean).slice(0,3).map(d),W=[m,...E].filter(Boolean).join('<span aria-hidden="true">\xB7</span>');return`
              <a class="cv-search-result-row" href="${d(y)}">
                ${h?`<img class="cv-search-result-thumb" loading="lazy" decoding="async" referrerpolicy="no-referrer" src="${d(h)}"${b} data-poster-img="1" alt="${d(i.title||"Poster")}">`:'<div class="cv-search-result-thumb"></div>'}
                <div class="cv-search-result-copy">
                  <b>${d(i.title||"Untitled")}</b>
                  <div class="cv-search-result-meta">
                    <span>${d(i.typeBadge||"Movie")}</span>
                    ${W?`<span aria-hidden="true">\xB7</span>${W}`:""}
                  </div>
                </div>
                <span class="cv-search-play-circle" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                </span>
              </a>
            `}).join("")}
      </div>
    `}async function P(e,t){const a=await fetch(e,{headers:{Accept:"application/json"},signal:t}),c=await a.text();let r=null;try{r=JSON.parse(c)}catch{throw new Error(`Invalid search response (${a.status})`)}if(!a.ok||r?.ok===!1)throw new Error(r?.error||`HTTP ${a.status}`);return r}async function k(e,t){const a=String(e||"").trim();if(!a){if(C){try{C.abort()}catch{}C=null}await _(),A(t);return}const c=++j;if(C)try{C.abort()}catch{}const r=typeof AbortController=="function"?new AbortController:null;C=r;const n=g("#cvSearchResultsTabs");n&&(n.hidden=!1),t.innerHTML=`<div class="cv-status-banner">Searching \u201C${d(a)}\u201D\u2026</div>`;const o=q()?"&safe=1":"",l=`&subjectType=${encodeURIComponent(S)}`;try{const[s,u]=await Promise.allSettled([P(`/api/suggest?q=${encodeURIComponent(a)}${l}${o}`,r?.signal),P(`/api/movie-api/search?q=${encodeURIComponent(a)}${l}${o}`,r?.signal)]);if(c!==j)return;const v=new Map,i=y=>{for(const m of Array.isArray(y)?y:[]){if(!m||L(m))continue;const E=m.path||m.subjectId||String(m.title||"").toLowerCase();E&&!v.has(E)&&v.set(E,m)}},h=u.status==="fulfilled"?u.value:null,f=s.status==="fulfilled"?s.value:null;i(h?.items),i(f?.items);let b=[...v.values()];const p=[...Array.isArray(f?.suggestions)?f.suggestions:[],...Array.isArray(h?.suggestions)?h.suggestions:[]];if(!b.length&&!h&&!f){const y=await P(`/api/catalog?path=%2Fsearch&q=${encodeURIComponent(a)}`,r?.signal);if(c!==j)return;i(y?.items),b=[...v.values()]}Z(t,b,a,p)}catch(s){if(s?.name==="AbortError"||c!==j)return;t.innerHTML='<div class="cv-status-banner">Search could not complete right now. Please try again.</div>'}}function I(e=""){const t=V(),a=g("#cvSearchOverlayInput"),c=g("#cvSearchOverlayClear"),r=g("#cvSearchOverlayBody");t.hidden=!1,document.body.style.overflow="hidden",typeof e=="string"&&e.trim()&&(a.value=e),c.hidden=!a.value,setTimeout(()=>a.focus(),40),_().then(()=>{t.hidden||(a.value.trim().length>=1?k(a.value,r):A(r))})}function D(){const e=g("#cvSearchOverlay");e&&(e.hidden=!0,document.body.style.overflow="")}function ee(e,t,a){const c=window.SpeechRecognition||window.webkitSpeechRecognition;if(!c){M("Voice search is not supported in this browser"),e?.focus();return}try{const r=new c;r.lang="en-US",r.interimResults=!1,r.maxAlternatives=1,M("Listening\u2026 Speak movie or drama title"),r.onresult=n=>{const o=String(n?.results?.[0]?.[0]?.transcript||"").trim();o&&(e.value=o,t.hidden=!1,$(o,S),k(o,a))},r.onerror=()=>{M("Could not hear voice input. Try typing.")},r.start()}catch{M("Microphone access unavailable")}}function te(){const e=V(),t=g("#cvSearchOverlayInput"),a=g("#cvSearchOverlayClear"),c=g("#cvSearchOverlayBody");document.querySelectorAll("#movieApiSearch, #siteGlobalSearch, [data-open-search]").forEach(r=>{r.tagName==="INPUT"?(r.addEventListener("focus",()=>I(r.value)),r.addEventListener("click",()=>I(r.value)),r.form?.addEventListener("submit",n=>{n.preventDefault();const o=r.value.trim();o&&$(o),I(o)})):r.addEventListener("click",n=>{n.preventDefault(),I("")})}),g("#cvSearchBack")?.addEventListener("click",D),g("#cvSearchMicBtn")?.addEventListener("click",()=>{ee(t,a,c)}),a?.addEventListener("click",()=>{t.value="",a.hidden=!0,t.focus(),A(c)}),g("#cvSearchOverlayForm")?.addEventListener("submit",r=>{r.preventDefault();const n=t.value.trim();n&&($(n,S),k(n,c))}),t?.addEventListener("input",()=>{a.hidden=!t.value,clearTimeout(Y);const r=t.value.trim();if(!r){A(c);return}Y=setTimeout(()=>{k(r,c)},240)}),e.addEventListener("click",r=>{const n=r.target.closest("[data-rank-tab]");if(n){R=n.dataset.rankTab||"movie",e.querySelectorAll("[data-rank-tab]").forEach(u=>{const v=u===n;u.classList.toggle("active",v),u.setAttribute("aria-selected",String(v))});const s=g("#cvRankPanel");s&&(s.innerHTML=K());return}const o=r.target.closest("[data-search-type]");if(o){S=o.dataset.searchType||"0",e.querySelectorAll("[data-search-type]").forEach(s=>{const u=s===o;s.classList.toggle("active",u),s.setAttribute("aria-selected",String(u))}),k(t.value,c);return}const l=r.target.closest("[data-pick-query]");if(l){const s=l.dataset.pickQuery||"";t.value=s,a.hidden=!s,$(s,S),k(s,c);return}if(r.target.closest("#cvRecentClearBtn")){z(),A(c);return}(r.target.closest(".cv-search-result-row")||r.target.closest("[data-save-search]"))&&t.value.trim()&&$(t.value.trim(),S)}),window.addEventListener("cv:family-safe-change",()=>{w=null,e.hidden||_(!0).then(()=>{t.value.trim()?k(t.value,c):A(c)})}),document.addEventListener("keydown",r=>{r.key==="Escape"&&!e.hidden&&D()})}window.CineVerseSearch={open:I,close:D,getHistory:T,saveHistory:$,removeHistory:Q,clearHistory:z,isFamilySafe:q},window.__cvPosterRecoveryInstalled||(window.__cvPosterRecoveryInstalled=!0,document.addEventListener("error",e=>{const t=e.target;if(!(t instanceof HTMLImageElement)||!t.dataset.posterImg)return;const a=t.dataset.fallbackSrc||"";if(a&&!t.dataset.triedFb){t.dataset.triedFb="1",t.src=a;return}const c=t.nextElementSibling;c&&(c.classList?.contains("cv-card-fallback")||c.classList?.contains("cv-rank-thumb-fallback"))?(t.style.display="none",c.hidden=!1):t.style.visibility="hidden"},!0));function ae(){const e=new Set;let t=0;const a=()=>{try{if(navigator.connection?.saveData||localStorage.getItem("cv_playback_quality_mode_v1")==="data-saver")return!0}catch{}return!1},c=l=>{if(a())return;const s=Date.now();if(s-t<120)return;const u=l?.closest?.("a[href]");if(!u)return;const v=u.getAttribute("href")||"";if(!v||v.startsWith("#")||/^(?:https?:|mailto:|tel:|javascript:)/i.test(v))return;let i;try{i=new URL(v,location.href)}catch{return}if(i.origin===location.origin){if(i.pathname.endsWith("/watch.html")||i.pathname==="/watch.html"){const h=i.searchParams.get("path")||"",f=i.searchParams.get("title")||"";if(!/^\/(?:mb|mlbd|movie|series|drama|anime|download18plus)\//i.test(h))return;const b=`watch:${h}`;if(e.has(b))return;e.add(b),t=s,fetch(`/api/movie-api/details?path=${encodeURIComponent(h)}&title=${encodeURIComponent(f)}`,{priority:"low"}).then(p=>p.ok?p.json():null).then(p=>{if(p?.ok&&p?.detail&&p.detail.hasResource!==!1&&Array.isArray(p.detail.episodes)&&p.detail.episodes.length>0)try{const y=JSON.parse(sessionStorage.getItem("cv_watch_detail_v1")||"{}");delete y[h],y[h]={ts:Date.now(),detail:p.detail};const m=Object.keys(y);for(;m.length>8;)delete y[m.shift()];sessionStorage.setItem("cv_watch_detail_v1",JSON.stringify(y))}catch{}}).catch(()=>{})}else if(i.pathname.endsWith("/catalog.html")||i.pathname==="/catalog.html"){if(i.searchParams.has("q"))return;const h=i.searchParams.get("category")||"/all",f=Math.max(1,Number(i.searchParams.get("page"))||1),b=`cat:${h}:${f}`;if(e.has(b))return;e.add(b),t=s,fetch(`/api/movie-api/catalog?category=${encodeURIComponent(h)}&page=${f}`,{priority:"low"}).catch(()=>{})}}};let r=0,n=null;const o=l=>{e.size>=12||c(l)};document.addEventListener("pointerdown",l=>o(l.target),{passive:!0,capture:!0}),document.addEventListener("pointerover",l=>{const s=l.target?.closest?.("a[href]");!s||s===n||e.size>=12||(n=s,clearTimeout(r),r=setTimeout(()=>{n===s&&o(s)},180))},{passive:!0,capture:!0}),document.addEventListener("pointerout",l=>{if(!n)return;const s=l.target?.closest?.("a[href]");s===n&&!s.contains(l.relatedTarget)&&(clearTimeout(r),n=null)},{passive:!0,capture:!0})}te(),ae()})();

(()=>{"use strict";const l=e=>document.querySelector(e),i=e=>String(e??"").replace(/[&<>"']/g,t=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[t]),ve=e=>/^(?:https?:\/\/|\/api\/|favicon\.svg)/i.test(String(e||""))?String(e):"",ue="cv_watchlist_v1",Q="cv_watch_history_v1",N="cv_recent_searches_v1",J="cv_sports_reminders_v1",Z="cv_family_safe_v1",X="cv_playback_quality_mode_v1",E="cv_scroll_progress_v1",ee="cv_api_lang_v1",C={en:"English",bn:"\u09AC\u09BE\u0982\u09B2\u09BE",hi:"\u0939\u093F\u0928\u094D\u0926\u0940",ar:"\u0627\u0644\u0639\u0631\u0628\u064A\u0629",fr:"Fran\xE7ais",id:"Indonesia",ur:"\u0627\u0631\u062F\u0648"};function te(){try{const e=String(localStorage.getItem(ee)||"en").trim().toLowerCase();return C[e]?e:"en"}catch{return"en"}}function he(e){const t=C[String(e||"").toLowerCase()]?String(e).toLowerCase():"en";try{localStorage.setItem(ee,t)}catch{}return window.dispatchEvent(new CustomEvent("cv:lang-change",{detail:{lang:t}})),t}const H={crimson:{label:"Crimson",bg:"linear-gradient(90deg, #ef4444, #f87171, #fca5a5)",glow:"0 0 12px rgba(248, 113, 113, 0.6)",swatch:"#f87171"},ocean:{label:"Ocean",bg:"linear-gradient(90deg, #0284c7, #38bdf8, #7dd3fc)",glow:"0 0 12px rgba(56, 189, 248, 0.55)",swatch:"#38bdf8"},emerald:{label:"Emerald",bg:"linear-gradient(90deg, #059669, #34d399, #6ee7b7)",glow:"0 0 12px rgba(52, 211, 153, 0.55)",swatch:"#34d399"},amber:{label:"Gold",bg:"linear-gradient(90deg, #d97706, #fbbf24, #fde68a)",glow:"0 0 12px rgba(251, 191, 36, 0.55)",swatch:"#fbbf24"},frost:{label:"Frost",bg:"linear-gradient(90deg, rgba(226, 232, 240, 0.85), #ffffff)",glow:"0 0 10px rgba(255, 255, 255, 0.45)",swatch:"#f8fafc"}},P={enabled:!0,theme:"crimson",customColor:"",height:3,glow:!0,longPagesOnly:!0};let b=null,S="hub",m=null,L=null,R=0;function f(e){document.querySelector(".cv-toast")?.remove();const t=document.createElement("div");t.className="cv-toast",t.textContent=e,document.body.appendChild(t),setTimeout(()=>t.remove(),2400)}function U(){try{return localStorage.getItem(Z)==="1"}catch{return!1}}function ae(e){const t=e?"1":"0";try{localStorage.setItem(Z,t)}catch{}return window.dispatchEvent(new CustomEvent("cv:family-safe-change",{detail:{enabled:!!e}})),!!e}function z(){try{const e=localStorage.getItem(X);if(e==="data-saver"||e==="high-quality")return e}catch{}try{if(navigator.connection?.saveData)return"data-saver"}catch{}return"high-quality"}function q(e){const t=e==="data-saver"?"data-saver":"high-quality";try{localStorage.setItem(X,t)}catch{}return window.dispatchEvent(new CustomEvent("cv:playback-mode-change",{detail:{mode:t}})),t}function M(){try{const e=JSON.parse(localStorage.getItem(E)||"{}");if(!e||typeof e!="object")return{...P};const t=e.theme==="custom"||H[e.theme]?e.theme:"crimson",s=/^#[0-9a-f]{6}$/i.test(String(e.customColor||""))?String(e.customColor):"",r=Number(e.height),o=[2,3,4,5].includes(r)?r:P.height;return{enabled:e.enabled!==!1,theme:t==="custom"&&!s?"crimson":t,customColor:s,height:o,glow:e.glow!==!1,longPagesOnly:e.longPagesOnly!==!1}}catch{return{...P}}}function I(e){return e.theme==="custom"&&e.customColor?{label:"Custom",bg:`linear-gradient(90deg, ${e.customColor}, ${e.customColor}cc)`,glow:`0 0 12px ${e.customColor}99`,swatch:e.customColor}:H[e.theme]||H.crimson}function me(){return m&&document.body?.contains(m)?m:document.body?(m=document.createElement("div"),m.id="cvScrollProgress",m.className="cv-scroll-progress",m.setAttribute("role","progressbar"),m.setAttribute("aria-label","Page scroll progress"),m.setAttribute("aria-valuemin","0"),m.setAttribute("aria-valuemax","100"),m.setAttribute("aria-valuenow","0"),L=document.createElement("div"),L.className="cv-scroll-progress-fill",m.appendChild(L),document.body.appendChild(m),m):null}function be(){R=0;const e=me();if(!e||!L)return;const t=M(),s=I(t);e.style.setProperty("--cv-sp-height",`${t.height}px`),e.style.setProperty("--cv-sp-bg",s.bg),e.style.setProperty("--cv-sp-glow",t.glow?s.glow:"none");const r=Math.max(document.documentElement?.scrollHeight||0,document.body?.scrollHeight||0),o=Math.max(0,r-window.innerHeight),c=t.longPagesOnly?Math.max(240,Math.round(window.innerHeight*.35)):20,g=t.enabled&&o>=c;e.classList.toggle("is-visible",g);const n=o>0?Math.min(1,Math.max(0,(window.scrollY||window.pageYOffset||0)/o)):0;L.style.transform=`scaleX(${n.toFixed(4)})`,e.setAttribute("aria-valuenow",String(Math.round(n*100)))}function w(){R||(R=requestAnimationFrame(be))}function B(e){const t={...M(),...e||{}};try{localStorage.setItem(E,JSON.stringify(t))}catch{}return w(),t}function se(){try{localStorage.removeItem(E)}catch{}return w(),{...P}}if(window.CineVerseScrollProgress={getConfig:M,updateConfig:B,resetConfig:se,refresh:w},window.addEventListener("scroll",w,{passive:!0}),window.addEventListener("resize",w,{passive:!0}),window.addEventListener("storage",e=>{e.key===E&&w()}),typeof ResizeObserver=="function"&&document.body){let e=0;new ResizeObserver(()=>{e&&clearTimeout(e),e=setTimeout(()=>{e=0,w()},180)}).observe(document.body)}document.readyState==="loading"?document.addEventListener("DOMContentLoaded",w,{once:!0}):w();function ne(){try{const e=String(navigator.userAgent||"");return!!(window.Capacitor?.isNativePlatform?.()||window.Capacitor||/; wv\)/i.test(e)||document.referrer?.startsWith?.("android-app://"))}catch{return!1}}function x(){try{return window.matchMedia?.("(display-mode: standalone)")?.matches||window.navigator.standalone===!0||ne()}catch{return!1}}function T(){const e=x();ne()&&document.documentElement.classList.add("cv-android-app"),document.querySelectorAll("[data-open-app-install], #cvInstallAppBtn").forEach(t=>{t.dataset.keepVisibleInApp!=="1"&&(t.hidden=e)})}function ge(){if(!("serviceWorker"in navigator))return;const e=()=>{navigator.serviceWorker.register("/service-worker.js",{scope:"/",updateViaCache:"none"}).then(s=>{document.addEventListener("visibilitychange",()=>{document.visibilityState==="visible"&&navigator.onLine!==!1&&s.update().catch(()=>{})})}).catch(()=>{})},t=()=>{setTimeout(()=>{typeof window.requestIdleCallback=="function"?window.requestIdleCallback(()=>e(),{timeout:5e3}):setTimeout(e,2500)},navigator.serviceWorker.controller?600:2500)};document.readyState==="complete"?t():window.addEventListener("load",t,{once:!0})}ge(),window.addEventListener("beforeinstallprompt",e=>{e.preventDefault(),b=e,T();const t=l("#cvAppModalInstallBtn");t&&(t.hidden=!1)}),window.addEventListener("appinstalled",()=>{b=null,T(),f("MovieStream BD App installed!"),F()});function D(e){try{const t=JSON.parse(localStorage.getItem(e)||"[]");return Array.isArray(t)?t:[]}catch{return[]}}function oe(){return window.CineVerseSearch?.getHistory?window.CineVerseSearch.getHistory():D(N).map(e=>typeof e=="string"?{q:e.trim(),ts:0}:{q:String(e?.q||"").trim(),ts:Number(e?.ts)||0}).filter(e=>e.q)}function fe(e){return e.length?`
      <div class="cv-history-strip">
        ${e.slice(0,12).map(t=>{const s=t.duration>0&&t.currentTime>0?Math.min(100,Math.max(8,Math.round(t.currentTime/t.duration*100))):22,r=ve(t.poster),o=t.path?`watch.html?path=${encodeURIComponent(t.path)}&title=${encodeURIComponent(t.title||"")}`:"./";return`
              <a class="cv-history-card" href="${i(o)}">
                <div class="cv-history-thumb">
                  ${r?`<img loading="lazy" referrerpolicy="no-referrer" src="${i(r)}" alt="${i(t.title||"")}">`:'<div class="cv-history-fallback">\u25B6</div>'}
                  <span class="cv-history-type-badge" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="2" y="6" width="20" height="14" rx="2"/><polyline points="17 2 12 6 7 2"/></svg></span>
                  <div class="cv-history-progress"><span style="width:${s}%"></span></div>
                </div>
                <b>${i(t.title||"Untitled")}</b>
              </a>
            `}).join("")}
      </div>
    `:'<p class="cv-me-empty-note">Movies and episodes you watch will appear here automatically.</p>'}async function we(){const e={title:"MovieStream BD \u2014 HD Streaming & Offline Cinema",text:"Watch movies, K-Dramas, web series, anime & live sports on MovieStream BD.",url:location.origin};if(navigator.share)try{await navigator.share(e);return}catch{}try{await navigator.clipboard.writeText(location.origin),f("MovieStream BD link copied!")}catch{f("Copy link: "+location.origin)}}function p(){const e=l("#cvMeContent");if(!e)return;const t=D(ue),s=D(Q),r=oe(),o=D(J),c=U(),n=z()==="data-saver";if(S==="history"){e.innerHTML=`
        <div class="cv-me-subhead">
          <button type="button" class="cv-me-back-btn" data-me-view="hub">\u2039 Watch History (${s.length})</button>
          ${s.length?'<button type="button" id="cvClearHistoryBtn" class="cv-clear-btn">Clear All</button>':""}
        </div>
        ${s.length?`<div class="cv-me-history-list">
                ${s.map(a=>{const d=a.duration>0?Math.min(100,Math.round(a.currentTime/a.duration*100)):0,h=`watch.html?path=${encodeURIComponent(a.path||"")}&title=${encodeURIComponent(a.title||"")}`;return`<a class="cv-me-history-item" href="${i(h)}">
                      <span>${i(a.title||"Untitled")}${a.isSeries&&a.ep?` \xB7 S${a.se||1}E${a.ep}`:""}</span>
                      <b>${d?d+"%":"Resume"} \u203A</b>
                    </a>`}).join("")}
              </div>`:'<p class="cv-me-empty-note">Your watch history is empty.</p>'}
      `;return}if(S==="reminders"){e.innerHTML=`
        <div class="cv-me-subhead">
          <button type="button" class="cv-me-back-btn" data-me-view="hub">\u2039 Release Reminders (${o.length})</button>
          ${o.length?'<button type="button" id="cvClearRemindersBtn" class="cv-clear-btn">Clear All</button>':""}
        </div>
        ${o.length?`<div class="cv-me-history-list">
                ${o.map(a=>`<div class="cv-me-history-item">
                      <span>${i(a.title||a.name||"Scheduled Event")}</span>
                      <b>${i(a.time||a.date||"Reminder Set")}</b>
                    </div>`).join("")}
              </div>`:'<p class="cv-me-empty-note">No upcoming release or match reminders saved yet.</p>'}
        <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
          <a class="cv-util-pill" href="catalog.html?category=%2Fnew">Upcoming &amp; New Releases \u203A</a>
          <a class="cv-util-pill" href="sports.html">Live Sports Schedule \u203A</a>
        </div>
      `;return}if(S==="settings"){const a=M(),d=te();e.innerHTML=`
        <div class="cv-me-subhead">
          <button type="button" class="cv-me-back-btn" data-me-view="hub">\u2039 Settings</button>
        </div>
        <div class="cv-me-hub-card">
          <div class="cv-me-hub-row" style="cursor:default">
            <span class="cv-me-row-left">
              <span>App Language</span>
            </span>
            <span class="cv-me-row-right">
              <select id="cvMeLangSelect" class="cv-lang-select" aria-label="App Content Language">
                ${Object.entries(C).map(([h,A])=>`<option value="${h}" ${d===h?"selected":""}>${i(A)} (${h.toUpperCase()})</option>`).join("")}
              </select>
            </span>
          </div>
          <div class="cv-me-hub-row cv-me-switch-row" style="flex-direction:column;align-items:stretch;gap:10px;padding:14px 16px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
              <span style="font-size:15px;font-weight:600">Playback Quality Mode</span>
              <span style="font-size:12px;color:${n?"#34d399":"#fda4af"};font-weight:700">${n?"Data Saver":"High Quality"}</span>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <button type="button" class="cv-sp-chip ${n?"active":""}" data-set-playback-mode="data-saver" style="min-height:40px;border-radius:10px;border:1px solid ${n?"#10b981":"rgba(255,255,255,.12)"};background:${n?"rgba(16,185,129,.2)":"rgba(255,255,255,.04)"};color:${n?"#a7f3d0":"#e2e8f0"};font-weight:700;cursor:pointer">\u26A1 Data Saver</button>
              <button type="button" class="cv-sp-chip ${n?"":"active"}" data-set-playback-mode="high-quality" style="min-height:40px;border-radius:10px;border:1px solid ${n?"rgba(255,255,255,.12)":"#ef4444"};background:${n?"rgba(255,255,255,.04)":"rgba(239,68,68,.2)"};color:${n?"#e2e8f0":"#fecaca"};font-weight:700;cursor:pointer">\u2728 High Quality</button>
            </div>
            <small style="font-size:12px;color:#94a3b8;line-height:1.4">${n?"Caps bitrate (\u2264480p) and limits background buffering to save mobile data.":"Uses highest available HD bitrate and full adaptive streaming."}</small>
          </div>
          <button type="button" class="cv-me-hub-row" data-me-view="search-history">
            <span class="cv-me-row-left"><span>Search History</span></span>
            <span class="cv-me-row-right"><span>${r.length}</span><span class="cv-me-chevron">\u203A</span></span>
          </button>
          <button type="button" class="cv-me-hub-row" data-me-view="scroll-progress">
            <span class="cv-me-row-left"><span>Scroll Progress Bar</span></span>
            <span class="cv-me-row-right"><span>${a.enabled?`${I(a).label} \xB7 ${a.height}px`:"Off"}</span><span class="cv-me-chevron">\u203A</span></span>
          </button>
          <button type="button" class="cv-me-hub-row" data-me-view="install">
            <span class="cv-me-row-left"><span>Install App &amp; TV Setup</span></span>
            <span class="cv-me-row-right"><span class="cv-me-chevron">\u203A</span></span>
          </button>
        </div>
      `;return}if(S==="search-history"){e.innerHTML=`
        <div class="cv-me-subhead">
          <button type="button" class="cv-me-back-btn" data-me-view="settings">\u2039 Search History (${r.length})</button>
          ${r.length?'<button type="button" id="cvClearSearchHistoryBtn" class="cv-clear-btn">Clear All</button>':""}
        </div>
        ${r.length?`<div class="cv-me-history-list">
                ${r.map(a=>`
                    <div class="cv-history-search-row">
                      <a class="cv-history-search-pick" href="catalog.html?q=${encodeURIComponent(a.q)}">
                        <span class="cv-history-search-text">${i(a.q)}</span>
                      </a>
                      <button type="button" class="cv-history-search-remove" data-me-del-search="${i(a.q)}" aria-label="Remove ${i(a.q)}">\xD7</button>
                    </div>
                  `).join("")}
              </div>`:'<p class="cv-me-empty-note">Your search history is empty.</p>'}
      `;return}if(S==="scroll-progress"){const a=M(),d=I(a);e.innerHTML=`
        <div class="cv-me-subhead">
          <button type="button" class="cv-me-back-btn" data-me-view="settings">\u2039 Scroll Progress Bar</button>
          <button type="button" id="cvSpResetBtn" class="cv-clear-btn">Reset</button>
        </div>
        <div class="cv-sp-settings">
          <div class="cv-sp-preview-box">
            <div class="cv-sp-preview-head">
              <span>Live Top Bar Preview</span>
              <span>${a.enabled?`${i(d.label)} \xB7 ${a.height}px`:"Hidden"}</span>
            </div>
            <div class="cv-sp-preview-track" style="height:${a.height}px">
              <div class="cv-sp-preview-fill" style="background:${i(d.bg)};box-shadow:${i(a.glow?d.glow:"none")};opacity:${a.enabled?1:.25}"></div>
            </div>
          </div>

          <div class="cv-sp-card">
            <div class="cv-sp-row">
              <div class="cv-sp-row-copy">
                <b>Show Progress Bar</b>
                <small>Tracks scroll depth at the top of the screen</small>
              </div>
              <button type="button" class="cv-sp-toggle ${a.enabled?"active":""}" data-sp-toggle="enabled" aria-pressed="${a.enabled?"true":"false"}">${a.enabled?"ON":"OFF"}</button>
            </div>
            <div class="cv-sp-row">
              <div class="cv-sp-row-copy">
                <b>Long Listing Pages Only</b>
                <small>Auto-hide on short non-scrollable pages</small>
              </div>
              <button type="button" class="cv-sp-toggle ${a.longPagesOnly?"active":""}" data-sp-toggle="longPagesOnly" aria-pressed="${a.longPagesOnly?"true":"false"}">${a.longPagesOnly?"ON":"OFF"}</button>
            </div>
            <div class="cv-sp-row">
              <div class="cv-sp-row-copy">
                <b>Soft Glow Effect</b>
                <small>Adds subtle ambient glow under the bar</small>
              </div>
              <button type="button" class="cv-sp-toggle ${a.glow?"active":""}" data-sp-toggle="glow" aria-pressed="${a.glow?"true":"false"}">${a.glow?"ON":"OFF"}</button>
            </div>
          </div>

          <div class="cv-sp-card">
            <span class="cv-sp-label">Accent Color</span>
            <div class="cv-sp-swatches">
              ${Object.entries(H).map(([h,A])=>`
                    <button type="button" class="cv-sp-swatch ${a.theme===h?"active":""}" data-sp-theme="${h}">
                      <span class="cv-sp-swatch-dot" style="background:${A.swatch}"></span>
                      <span>${i(A.label)}</span>
                    </button>
                  `).join("")}
              <input id="cvSpCustomColor" class="cv-sp-color-input" type="color" value="${i(a.customColor||d.swatch)}" title="Custom bar color" aria-label="Custom progress bar color">
            </div>
          </div>

          <div class="cv-sp-card">
            <span class="cv-sp-label">Thickness</span>
            <div class="cv-sp-chips">
              ${[2,3,4,5].map(h=>`<button type="button" class="cv-sp-chip ${a.height===h?"active":""}" data-sp-height="${h}">${h}px</button>`).join("")}
            </div>
          </div>
        </div>
      `;return}if(S==="install"){const a=x();e.innerHTML=`
        <div class="cv-me-subhead">
          <button type="button" class="cv-me-back-btn" data-me-view="hub">\u2039 Android App &amp; Updates</button>
        </div>
        <div class="cv-me-install-box">
          <div id="cvUpdateStatusBox" class="cv-me-install-step">
            <b>MovieStream BD App \xB7 Live Sync</b>
            <p>${a?"Running as installed app \xB7 Auto-syncs with website \u2713":"Install on Android for full-screen playback, auto-updates & offline saved videos."}</p>
          </div>
          ${a?"":'<button type="button" id="cvMeOpenAppInstaller" class="cv-discover-cta" style="width:100%;margin:4px 0">\u2B07 Download / Install Android App</button>'}
          <a class="cv-util-pill" href="saved.html?tab=offline" style="justify-content:center;width:100%">\u{1F4E5} Open Offline Downloaded Videos</a>
          <div class="cv-me-install-step">
            <b>Android / Chrome</b>
            <p>Tap <b>Install App</b> or Chrome menu (\u22EE) \u2192 <b>Install app</b> / <b>Add to Home screen</b>. Updates automatically whenever the website updates.</p>
          </div>
          <div class="cv-me-install-step">
            <b>iPhone / iPad Safari</b>
            <p>Tap Share icon \u2192 scroll down \u2192 <b>Add to Home Screen</b>.</p>
          </div>
        </div>
      `,l("#cvMeOpenAppInstaller")?.addEventListener("click",()=>{const d=l("#cvMePanel");d&&(d.hidden=!0),W()}),Promise.allSettled([fetch("/api/app-download-config").then(d=>d.json()),fetch("/api/movie-api/status").then(d=>d.json())]).then(([d,h])=>{const A=l("#cvUpdateStatusBox");if(!A)return;const O=d.status==="fulfilled"?d.value:{},Ae=h.status==="fulfilled"?h.value:{},ce=String(O?.apkUrl||"").trim(),de=/^(?:https?:\/\/|\/(?!\/))/i.test(ce)?ce:"",$e=String(O?.apkFileName||"MovieStreamBD.apk").trim()||"MovieStreamBD.apk",pe=[O?.apkSizeBytes>0?`${(O.apkSizeBytes/(1024*1024)).toFixed(1)} MB`:"",O?.apkBuildNumber].filter(Boolean).join(" \xB7 "),Ce=Ae?.cinepulseConfigured?"CinePulse Active":"Live Network";A.innerHTML=`<b>MovieStream BD \xB7 ${a?"App Installed \u2713":"Up to date \u2713"}</b>
            <p>${i(Ce)} \xB7 Auto-syncs live with website &amp; supports offline video playback.</p>
            ${de?`<p style="margin-top:8px"><a class="cv-util-pill" href="${i(de)}" download="${i($e)}" rel="noopener">\u2B07 Download Android APK${pe?` (${i(pe)})`:""} \u203A</a></p>`:""}`}).catch(()=>{});return}const v='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>',y='<svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" opacity="0.9"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/></svg>',u='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',k='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="14" rx="2"/><polyline points="17 2 12 6 7 2"/><polygon points="10 10 16 13 10 16 10 10" fill="currentColor"/></svg>',$='<svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" opacity="0.9"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>',Y='<svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" opacity="0.9"><path d="M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3z"/></svg>',G='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 8v7"/><path d="m9 12 3 3 3-3"/></svg>',Me='<svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" opacity="0.9"><path d="M14 9V5l7 7-7 7v-4.1c-5 0-8.5 1.6-11 5.1 1-5 4-10 11-11z"/></svg>';e.innerHTML=`
      <div class="cv-me-hub-card">
        <div class="cv-me-hub-block">
          <button type="button" class="cv-me-hub-row cv-me-hub-head-row" data-me-view="history">
            <span class="cv-me-row-left">
              ${v}
              <span>Watch History</span>
            </span>
            <span class="cv-me-chevron">\u203A</span>
          </button>
          ${fe(s)}
        </div>

        <a class="cv-me-hub-row" href="saved.html">
          <span class="cv-me-row-left">
            ${y}
            <span>My List</span>
          </span>
          <span class="cv-me-row-right"><span>${t.length}</span><span class="cv-me-chevron">\u203A</span></span>
        </a>

        <button type="button" class="cv-me-hub-row" data-me-view="reminders">
          <span class="cv-me-row-left">
            ${u}
            <span>Release Reminders</span>
          </span>
          <span class="cv-me-row-right"><span>${o.length}</span><span class="cv-me-chevron">\u203A</span></span>
        </button>

        <a class="cv-me-hub-row" href="saved.html?tab=offline">
          <span class="cv-me-row-left">
            ${k}
            <span>Offline Downloads</span>
          </span>
          <span class="cv-me-row-right"><span class="cv-me-offline-pill">OFFLINE</span><span class="cv-me-chevron">\u203A</span></span>
        </a>
      </div>

      <div class="cv-me-hub-card" style="margin-top:12px">
        <button type="button" class="cv-me-hub-row" data-me-view="history">
          <span class="cv-me-row-left">
            ${v}
            <span>Watched Titles</span>
          </span>
          <span class="cv-me-row-right"><span>${s.length}</span><span class="cv-me-chevron">\u203A</span></span>
        </button>
      </div>

      <div class="cv-me-hub-card" style="margin-top:12px">
        <button type="button" class="cv-me-hub-row" data-me-view="settings">
          <span class="cv-me-row-left">
            ${$}
            <span>Settings</span>
          </span>
          <span class="cv-me-row-right"><span>${i(C[te()]||"English")}</span><span class="cv-me-chevron">\u203A</span></span>
        </button>

        <div class="cv-me-hub-row cv-me-switch-row">
          <span class="cv-me-row-left">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>
            <span style="display:flex;flex-direction:column;gap:2px">
              <span>Data Saver Playback</span>
              <small style="font-size:11.5px;font-weight:500;color:#94a3b8">${n?"Active \xB7 Limits bitrate & background data":"Off \xB7 High Quality HD playback"}</small>
            </span>
          </span>
          <button type="button" id="cvDataSaverSwitch" class="cv-ios-switch ${n?"is-on":""}" role="switch" aria-checked="${n?"true":"false"}" aria-label="Toggle Data Saver Playback">
            <span class="cv-ios-switch-thumb"></span>
          </button>
        </div>

        <div class="cv-me-hub-row cv-me-switch-row">
          <span class="cv-me-row-left">
            ${Y}
            <span>Family-Safe Mode</span>
          </span>
          <button type="button" id="cvFamilySafeSwitch" class="cv-ios-switch ${c?"is-on":""}" role="switch" aria-checked="${c?"true":"false"}" aria-label="Toggle Family-Safe Mode">
            <span class="cv-ios-switch-thumb"></span>
          </button>
        </div>

        <button type="button" class="cv-me-hub-row" data-me-view="install">
          <span class="cv-me-row-left">
            ${G}
            <span>Android App &amp; Updates</span>
          </span>
          <span class="cv-me-row-right"><span>${x()?"Installed":"Get App"}</span><span class="cv-me-chevron">\u203A</span></span>
        </button>

        <button type="button" id="cvMeShareAppBtn" class="cv-me-hub-row">
          <span class="cv-me-row-left">
            ${Me}
            <span>Share MovieStream BD</span>
          </span>
          <span class="cv-me-row-right"><span class="cv-me-chevron">\u203A</span></span>
        </button>
      </div>
    `}function ie(){let e=l("#cvMePanel");e||(e=document.createElement("div"),e.id="cvMePanel",e.className="cv-me-panel",e.hidden=!0,e.innerHTML=`
        <div class="cv-me-card cv-me-hub-shell" role="dialog" aria-modal="true" aria-label="MovieStream BD Profile & Settings">
          <div class="cv-me-brand-head">
            <div class="cv-me-brand-left">
              <div class="cv-me-app-badge" aria-hidden="true">
                <svg width="26" height="22" viewBox="0 0 40 34" fill="none">
                  <path d="M5 25C2 22 2 13 8 7C13 2 24 1 32 4C36 6 37 13 35 20C32 27 25 31 16 31C10 31 7 28 5 25Z" stroke="#f87171" stroke-width="2.4" stroke-linecap="round"/>
                  <rect x="11" y="8" width="18" height="17" rx="4" fill="#070b14" stroke="#fca5a5" stroke-width="1.8"/>
                  <path d="M17 12.2L25.5 16.5L17 20.8Z" fill="#00c882"/>
                </svg>
              </div>
              <div class="cv-me-brand-copy">
                <b>MovieStream BD</b>
                <small>HD Streaming &amp; Offline Cinema</small>
              </div>
            </div>
            <div class="cv-me-brand-actions">
              <button type="button" class="cv-me-head-icon-btn" data-me-view="settings" aria-label="Settings" title="Settings">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>
              </button>
              <button type="button" class="cv-me-close" aria-label="Close">\xD7</button>
            </div>
          </div>
          <div id="cvMeContent"></div>
        </div>
      `,document.body.appendChild(e),e.addEventListener("click",async t=>{if(t.target===e||t.target.closest(".cv-me-close")){e.hidden=!0;return}if(t.target.closest("#cvFamilySafeSwitch")){const u=ae(!U());p(),f(u?"Family-Safe Mode ON (18+ hidden)":"Family-Safe Mode OFF (Unrestricted search)");return}if(t.target.closest("#cvDataSaverSwitch")){const u=q(z()==="data-saver"?"high-quality":"data-saver");p(),f(u==="data-saver"?"Data Saver ON (\u2264480p & low background buffer)":"High Quality Playback ON (Max HD)");return}const o=t.target.closest("[data-set-playback-mode]");if(o){const u=q(o.dataset.setPlaybackMode);p(),f(u==="data-saver"?"Data Saver ON (\u2264480p & low background buffer)":"High Quality Playback ON (Max HD)");return}if(t.target.closest("#cvMeShareAppBtn")){await we();return}const c=t.target.closest("[data-me-view]");if(c){S=c.dataset.meView||"hub",p();return}const g=t.target.closest("[data-me-del-search]");if(g){const u=g.dataset.meDelSearch||"";if(window.CineVerseSearch?.removeHistory)window.CineVerseSearch.removeHistory(u);else{const k=oe().filter($=>$.q.toLowerCase()!==u.toLowerCase());try{localStorage.setItem(N,JSON.stringify(k))}catch{}}p();return}if(t.target.closest("#cvClearSearchHistoryBtn")){if(window.CineVerseSearch?.clearHistory)window.CineVerseSearch.clearHistory();else try{localStorage.removeItem(N)}catch{}p();return}if(t.target.closest("#cvClearRemindersBtn")){try{localStorage.removeItem(J)}catch{}p();return}if(t.target.closest("#cvClearHistoryBtn")){try{localStorage.removeItem(Q)}catch{}p();return}const n=t.target.closest("[data-sp-toggle]");if(n){const u=n.dataset.spToggle,k=M();B({[u]:!k[u]}),p();return}const v=t.target.closest("[data-sp-theme]");if(v){B({theme:v.dataset.spTheme||"crimson"}),p();return}const y=t.target.closest("[data-sp-height]");if(y){B({height:Number(y.dataset.spHeight)||3}),p();return}if(t.target.closest("#cvSpResetBtn")){se(),p();return}if(t.target.closest("#cvTriggerPwaInstall")&&b){b.prompt();try{await b.userChoice}catch{}b=null,p()}}),e.addEventListener("change",t=>{if(t.target?.id==="cvMeLangSelect"){const s=he(t.target.value);f(`Content language: ${C[s]||s.toUpperCase()}`),p()}}),e.addEventListener("input",t=>{if(t.target?.id==="cvSpCustomColor"){B({theme:"custom",customColor:t.target.value});const s=e.querySelector(".cv-sp-preview-fill"),r=e.querySelector(".cv-sp-preview-head span:last-child"),o=M(),c=I(o);s&&(s.style.background=c.bg,s.style.boxShadow=o.glow?c.glow:"none"),r&&(r.textContent=o.enabled?`${c.label} \xB7 ${o.height}px`:"Hidden")}})),S="hub",e.hidden=!1,p()}const V="https://www.facebook.com/moviestreamBd",j="cv_fb_entered_session_v3";function _(){const e=l("#cvFbFollowModal");!e||e.hidden||(e.hidden=!0)}function le(){let e=l("#cvFbFollowModal");e||(e=document.createElement("div"),e.id="cvFbFollowModal",e.className="cv-fb-backdrop",e.hidden=!0,e.innerHTML=`
        <div class="cv-fb-card" role="dialog" aria-modal="true" aria-labelledby="cvFbTitle">
          <button type="button" class="cv-fb-close" aria-label="Close popup">\xD7</button>
          <div class="cv-fb-icon-wrap" aria-hidden="true">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor">
              <path d="M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5z"/>
            </svg>
          </div>
          <div class="cv-fb-badge">MovieStream BD \xB7 Facebook</div>
          <h2 id="cvFbTitle" class="cv-fb-title">\u09A8\u09BF\u09DF\u09AE\u09BF\u09A4 \u0986\u09AA\u09A1\u09C7\u099F \u09AA\u09C7\u09A4\u09C7 \u09AB\u09B2\u09CB \u0995\u09B0\u09C1\u09A8</h2>
          <a class="cv-fb-link-box" href="${V}" target="_blank" rel="noopener noreferrer" data-fb-follow-link>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="#60a5fa" aria-hidden="true"><path d="M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5z"/></svg>
            <span>${V}</span>
          </a>
          <div class="cv-fb-actions">
            <a class="cv-fb-follow-btn" href="${V}" target="_blank" rel="noopener noreferrer" data-fb-follow-link>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5z"/></svg>
              <span>FOLLOW NOW</span>
            </a>
            <button type="button" class="cv-fb-later-btn">Maybe Later</button>
          </div>
        </div>
      `,document.body.appendChild(e),e.addEventListener("click",t=>{if(t.target===e||t.target.closest(".cv-fb-close")||t.target.closest(".cv-fb-later-btn")){_();return}t.target.closest("[data-fb-follow-link]")&&(_(),f("Thanks for following MovieStream BD!"))})),e.hidden=!1}function ye(){const e=String(window.location.pathname||"/").toLowerCase();if(/\/(?:admin|community-admin|upload)\.html$/i.test(e))return;if(/\/(?:watch|download)\.html$/i.test(e)){try{sessionStorage.setItem(j,"1")}catch{}return}let s="";try{s=performance.getEntriesByType?.("navigation")?.[0]?.type||""}catch{}const r=!!(document.referrer&&document.referrer.startsWith(window.location.origin));let o=!1;try{o=sessionStorage.getItem(j)==="1"}catch{}if(!(s!=="reload"&&(s==="back_forward"||r||o))){try{sessionStorage.setItem(j,"1")}catch{}setTimeout(()=>{const c=l("#cvMePanel")&&!l("#cvMePanel").hidden,g=l("#cvSearchOverlay")&&!l("#cvSearchOverlay").hidden,n=l("#cvAppInstallModal")&&!l("#cvAppInstallModal").hidden;c||g||n||le()},650)}}function F(){const e=l("#cvAppInstallModal");e&&(e.hidden=!0)}async function Se(e){if(!b)return!1;e&&(e.disabled=!0);try{if(await b.prompt(),(await b.userChoice.catch(()=>({outcome:"dismissed"})))?.outcome==="accepted")return b=null,T(),F(),f("Installing MovieStream BD Android App\u2026"),!0}catch{}return e&&(e.disabled=!1),!1}function W(){let e=l("#cvAppInstallModal");const t=/iphone|ipad|ipod/i.test(navigator.userAgent||""),s=/\b(?:fban|fbav|fb_iab|instagram|line|wv)\b/i.test(navigator.userAgent||""),r=(()=>{try{return window.self!==window.top}catch{return!0}})(),o=x();e||(e=document.createElement("div"),e.id="cvAppInstallModal",e.className="cv-app-modal-backdrop",e.hidden=!0,e.innerHTML=`
        <div class="cv-app-modal-card" role="dialog" aria-modal="true" aria-labelledby="cvAppModalTitle">
          <button type="button" class="cv-app-modal-close" aria-label="Close">\xD7</button>
          <div class="cv-app-modal-head">
            <img class="cv-app-modal-icon" src="/images/pwa-192x192.png" alt="MovieStream BD App">
            <div>
              <span class="cv-app-modal-badge">Official Android &amp; Mobile App</span>
              <h2 id="cvAppModalTitle" class="cv-app-modal-title">MovieStream BD App</h2>
              <p class="cv-app-modal-sub">\u0993\u09DF\u09C7\u09AC\u09B8\u09BE\u0987\u099F\u09C7\u09B0 \u09B8\u09BE\u09A5\u09C7 \u09B2\u09BE\u0987\u09AD \u0986\u09AA\u09A1\u09C7\u099F \xB7 \u0985\u09AB\u09B2\u09BE\u0987\u09A8 \u09AD\u09BF\u09A1\u09BF\u0993 \u09AA\u09CD\u09B2\u09C7\u09DF\u09BE\u09B0</p>
            </div>
          </div>

          <div class="cv-app-modal-features">
            <div class="cv-app-feat"><b>\u{1F504} Live Auto-Update</b><span>\u0993\u09DF\u09C7\u09AC\u09B8\u09BE\u0987\u099F \u0986\u09AA\u09A1\u09C7\u099F \u09B9\u09B2\u09C7 \u0985\u09CD\u09AF\u09BE\u09AA\u0993 \u09B8\u09BE\u09A5\u09C7 \u09B8\u09BE\u09A5\u09C7 \u0986\u09AA\u09A1\u09C7\u099F \u09B9\u09AC\u09C7</span></div>
            <div class="cv-app-feat"><b>\u{1F4E5} Offline Video</b><span>\u09B8\u09C7\u09AD \u0995\u09B0\u09BE \u09AE\u09C1\u09AD\u09BF \u0993 \u09B8\u09BF\u09B0\u09BF\u099C \u0987\u09A8\u09CD\u099F\u09BE\u09B0\u09A8\u09C7\u099F \u099B\u09BE\u09DC\u09BE\u0987 \u099A\u09B2\u09AC\u09C7</span></div>
            <div class="cv-app-feat"><b>\u26A1 Full-Screen App</b><span>\u09AC\u09CD\u09B0\u09BE\u0989\u099C\u09BE\u09B0 \u09AC\u09BE\u09B0 \u099B\u09BE\u09DC\u09BE\u0987 \u09AB\u09BE\u09B8\u09CD\u099F \u0985\u09CD\u09AF\u09BE\u09A8\u09CD\u09A1\u09CD\u09B0\u09DF\u09C7\u09A1 \u0985\u09CD\u09AF\u09BE\u09AA \u0985\u09AD\u09BF\u099C\u09CD\u099E\u09A4\u09BE</span></div>
          </div>

          <div id="cvAppModalActions" class="cv-app-modal-actions"></div>
          <div id="cvAppModalGuide" class="cv-app-modal-guide"></div>

          <div class="cv-app-modal-foot">
            <a class="cv-app-modal-offline-link" href="saved.html?tab=offline">\u{1F4E5} Offline Downloads \u09A6\u09C7\u0996\u09C1\u09A8 \u203A</a>
          </div>
        </div>
      `,document.body.appendChild(e),e.addEventListener("click",async n=>{if(n.target===e||n.target.closest(".cv-app-modal-close")){F();return}const v=n.target.closest("#cvAppModalInstallBtn");if(v){!await Se(v)&&!b&&f("Chrome \u09AE\u09C7\u09A8\u09C1 (\u22EE) \u2192 Install app / Add to Home screen \u099A\u09BE\u09AA\u09C1\u09A8");return}if(n.target.closest("#cvAppCopyUrlBtn"))try{await navigator.clipboard.writeText(location.origin),f("Website link copied! Open in Chrome to install.")}catch{f(location.origin)}}));const c=l("#cvAppModalActions"),g=l("#cvAppModalGuide");if(c&&(o?c.innerHTML='<div class="cv-app-installed-pill">\u2713 MovieStream BD App \u0987\u09A4\u09BF\u09AE\u09A7\u09CD\u09AF\u09C7 \u0987\u09A8\u09B8\u09CD\u099F\u09B2 \u0995\u09B0\u09BE \u0986\u099B\u09C7 (Live Sync Active)</div>':t?c.innerHTML=`
          <button type="button" id="cvAppModalInstallBtn" class="cv-app-install-cta" ${b?"":"hidden"}>
            <span>\u2B07 Add Web App to Home Screen</span>
          </button>
          <div id="cvAppApkSlot"></div>
        `:r?c.innerHTML=`
          <div id="cvAppApkSlot"></div>
          <a class="cv-app-copy-btn" href="${i(location.href)}" target="_blank" rel="noopener noreferrer" style="text-align:center;text-decoration:none">
            <span>\u2197 Open Website in Browser</span>
          </a>
        `:c.innerHTML=`
          <div id="cvAppApkSlot"></div>
          <button type="button" id="cvAppModalInstallBtn" class="cv-app-install-cta" ${b?"":"hidden"}>
            <span>\u{1F4F2} Install Web Shortcut (PWA)</span>
          </button>
        `),g&&(o?g.innerHTML="<p>\u0986\u09AA\u09A8\u09BF \u09B8\u09B0\u09BE\u09B8\u09B0\u09BF \u0985\u09AB\u09BF\u09B6\u09BF\u09DF\u09BE\u09B2 \u0985\u09CD\u09AF\u09BE\u09AA \u09A5\u09C7\u0995\u09C7 \u09AC\u09CD\u09AF\u09AC\u09B9\u09BE\u09B0 \u0995\u09B0\u099B\u09C7\u09A8\u0964 \u0993\u09DF\u09C7\u09AC\u09B8\u09BE\u0987\u099F\u09C7 \u09A8\u09A4\u09C1\u09A8 \u0995\u09BF\u099B\u09C1 \u098F\u09B2\u09C7 \u0985\u09CD\u09AF\u09BE\u09AA\u09C7 \u09B8\u09BE\u09A5\u09C7 \u09B8\u09BE\u09A5\u09C7 \u0986\u09AA\u09A1\u09C7\u099F \u09AA\u09BE\u09AC\u09C7\u09A8 \u098F\u09AC\u0982 Offline tab-\u098F \u09B8\u09C7\u09AD \u0995\u09B0\u09BE \u09AD\u09BF\u09A1\u09BF\u0993 \u0987\u09A8\u09CD\u099F\u09BE\u09B0\u09A8\u09C7\u099F \u099B\u09BE\u09DC\u09BE\u0987 \u099A\u09BE\u09B2\u09BE\u09A4\u09C7 \u09AA\u09BE\u09B0\u09AC\u09C7\u09A8\u0964</p>":t?g.innerHTML=`
          <b>iPhone / iPad Safari-\u09A4\u09C7 \u0987\u09A8\u09B8\u09CD\u099F\u09B2 \u0995\u09B0\u09A4\u09C7:</b>
          <p>\u09E7. \u09A8\u09BF\u099A\u09C7\u09B0 <b>Share</b> \u0986\u0987\u0995\u09A8\u09C7 \u099A\u09BE\u09AA\u09C1\u09A8\u0964<br>\u09E8. <b>Add to Home Screen</b> \u09B8\u09BF\u09B2\u09C7\u0995\u09CD\u099F \u0995\u09B0\u09C7 <b>Add</b> \u099A\u09BE\u09AA\u09C1\u09A8\u0964</p>
        `:s?g.innerHTML=`
          <b>Android APK \u0987\u09A8\u09B8\u09CD\u099F\u09B2 \u0995\u09B0\u09BE\u09B0 \u09A8\u09BF\u09DF\u09AE:</b>
          <p>\u09E7. \u0989\u09AA\u09B0\u09C7\u09B0 <b>Download Android APK</b> \u09AC\u09BE\u099F\u09A8\u09C7 \u099A\u09BE\u09AA \u09A6\u09BF\u09A8 (\u09A1\u09BE\u0989\u09A8\u09B2\u09CB\u09A1 \u09A8\u09BE \u09B9\u09B2\u09C7 \u09A1\u09BE\u09A8 \u0995\u09CB\u09A3\u09BE\u09B0 <b>\u22EE</b> \u09AE\u09C7\u09A8\u09C1 \u09A5\u09C7\u0995\u09C7 <b>Open in Chrome</b> \u099A\u09BE\u09AA\u09C1\u09A8)\u0964<br>\u09E8. \u09A1\u09BE\u0989\u09A8\u09B2\u09CB\u09A1 \u09B6\u09C7\u09B7\u09C7 \u09AB\u09BE\u0987\u09B2\u099F\u09BF\u09A4\u09C7 \u099F\u09CD\u09AF\u09BE\u09AA \u0995\u09B0\u09C7 <b>Install</b> \u0995\u09B0\u09C1\u09A8\u0964</p>
          <button type="button" id="cvAppCopyUrlBtn" class="cv-app-copy-btn">\u{1F4CB} Copy Website Link</button>
        `:g.innerHTML=`
          <b>Android APK \u09A1\u09BE\u0989\u09A8\u09B2\u09CB\u09A1 \u0993 \u0987\u09A8\u09B8\u09CD\u099F\u09B2 \u0995\u09B0\u09BE\u09B0 \u09A8\u09BF\u09DF\u09AE:</b>
          <p>\u09E7. \u0989\u09AA\u09B0\u09C7\u09B0 <b>Download Android APK</b> \u09AC\u09BE\u099F\u09A8\u09C7 \u099A\u09BE\u09AA \u09A6\u09BF\u09DF\u09C7 <code>MovieStreamBD.apk</code> \u09AB\u09BE\u0987\u09B2\u099F\u09BF \u09A1\u09BE\u0989\u09A8\u09B2\u09CB\u09A1 \u0995\u09B0\u09C1\u09A8\u0964<br>\u09E8. \u09A1\u09BE\u0989\u09A8\u09B2\u09CB\u09A1 \u09B6\u09C7\u09B7\u09C7 \u09AB\u09BE\u0987\u09B2\u099F\u09BF\u09A4\u09C7 \u099F\u09CD\u09AF\u09BE\u09AA \u0995\u09B0\u09C7 <b>Install</b> \u0995\u09B0\u09C1\u09A8 (\u09AA\u09CD\u09B0\u09DF\u09CB\u099C\u09A8\u09C7 <i>Install unknown apps</i> allow \u0995\u09B0\u09C1\u09A8)\u0964</p>
        `),e.hidden=!1,!o&&!t){const n=l("#cvAppApkSlot");n&&(n.innerHTML='<a class="cv-app-apk-link" href="/api/download-apk/MovieStreamBD.apk" download="MovieStreamBD.apk" rel="noopener">\u2B07 Download Android APK (MovieStreamBD.apk)</a>'),fetch("/api/app-download-config",{cache:"no-store"}).then(v=>v.json()).then(v=>{const y=l("#cvAppApkSlot"),u=String(v?.apkUrl||"").trim(),k=/^(?:https?:\/\/|\/(?!\/))/i.test(u)?u:"";if(!y)return;if(!k){y.innerHTML='<div class="cv-app-installed-pill" style="background:rgba(244,63,94,.12);border-color:rgba(253,164,175,.3);color:#fda4af">Android APK \u098F\u0996\u09A8\u09CB \u0986\u09AA\u09B2\u09CB\u09A1 \u0995\u09B0\u09BE \u09B9\u09DF\u09A8\u09BF \u2014 \u09B8\u09BE\u0987\u099F\u09C7 .apk \u09AC\u09BE ANDROID_APK_URL \u09AF\u09C1\u0995\u09CD\u09A4 \u0995\u09B0\u09C1\u09A8\u0964</div>';return}const $=String(v?.apkFileName||"MovieStreamBD.apk").trim()||"MovieStreamBD.apk",Y=v?.apkSizeBytes>0?`${(v.apkSizeBytes/(1024*1024)).toFixed(1)} MB`:"",G=[$,Y,v?.apkBuildNumber?`Build ${v.apkBuildNumber}`:""].filter(Boolean).join(" \xB7 ");y.innerHTML=`<a class="cv-app-apk-link" href="${i(k)}" download="${i($)}" rel="noopener">\u2B07 Download Android APK (${i(G)})</a>`}).catch(()=>{})}}function ke(){let e=l("#cvOfflineBanner");return!e&&document.body&&(e=document.createElement("div"),e.id="cvOfflineBanner",e.className="cv-offline-banner",e.hidden=!0,e.setAttribute("role","status"),e.innerHTML=`
        <span class="cv-offline-dot" aria-hidden="true"></span>
        <span class="cv-offline-text">Offline Mode \xB7 \u0987\u09A8\u09CD\u099F\u09BE\u09B0\u09A8\u09C7\u099F \u09A8\u09C7\u0987</span>
        <a class="cv-offline-btn" href="saved.html?tab=offline">\u25B6 Offline Videos</a>
      `,document.body.appendChild(e)),e}function K(){const e=typeof navigator<"u"&&navigator.onLine===!1,t=ke();t&&(t.hidden=!e)}window.CineVerseAccount={open:ie,openFacebookPopup:le,openAppDownloadModal:W,isStandalone:x,getFamilySafe:U,setFamilySafe:ae,getPlaybackMode:z,setPlaybackMode:q},window.addEventListener("cv:search-history-change",()=>{const e=l("#cvMePanel");e&&!e.hidden&&p()}),window.addEventListener("cv:playback-mode-change",()=>{const e=l("#cvMePanel");e&&!e.hidden&&p()}),window.addEventListener("online",K),window.addEventListener("offline",K),window.addEventListener("pagehide",()=>{_()}),document.addEventListener("keydown",e=>{e.key==="Escape"&&(_(),F())}),document.addEventListener("click",e=>{if(e.target.closest("#cvMeOpen, [data-open-me]")){e.preventDefault(),ie();return}e.target.closest("[data-open-app-install], #cvInstallAppBtn")&&(e.preventDefault(),W())});const re=()=>{T(),K(),ye()};document.readyState==="loading"?document.addEventListener("DOMContentLoaded",re,{once:!0}):re()})();

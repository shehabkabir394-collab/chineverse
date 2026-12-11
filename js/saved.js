(()=>{"use strict";const p=e=>document.querySelector(e),o=e=>String(e??"").replace(/[&<>"']/g,t=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[t]),M=e=>{const t=String(e||"");return/^(?:https?:\/\/|\/api\/)/i.test(t)||/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(t)?t:""},C="cv_watchlist_v1",L="cv_watch_history_v1";let h=new URLSearchParams(location.search).get("tab")==="offline"?"offline":"all",D=[],S={count:0,completeCount:0,offlineBytes:0,quota:0,usage:0},T=null;function d(e){document.querySelector(".cv-toast")?.remove();const t=document.createElement("div");t.className="cv-toast",t.textContent=e,document.body.appendChild(t),setTimeout(()=>t.remove(),2500)}function R(e){try{const t=JSON.parse(localStorage.getItem(e)||"[]");return Array.isArray(t)?t:[]}catch{return[]}}function B(e,t){try{localStorage.setItem(e,JSON.stringify(t))}catch{}}function y(){return R(C).map(e=>({...e,folder:e.folder==="favorites"?"favorites":"watchLater"}))}function m(e){if(window.CineVerseOffline?.formatBytes)return window.CineVerseOffline.formatBytes(e);const t=Number(e)||0;return t>=1024*1024*1024?`${(t/(1024*1024*1024)).toFixed(2)} GB`:t>=1024*1024?`${(t/(1024*1024)).toFixed(1)} MB`:t>=1024?`${Math.round(t/1024)} KB`:`${t} B`}function E(e,t){if(!e.length)return`
        <div class="cv-saved-empty" style="margin-bottom:18px">
          <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><rect x="4" y="18" width="16" height="3" rx="1"/></svg>
          <p>\u0995\u09CB\u09A8\u09CB \u09AD\u09BF\u09A1\u09BF\u0993 \u0985\u09AB\u09B2\u09BE\u0987\u09A8\u09C7\u09B0 \u099C\u09A8\u09CD\u09AF \u09B8\u09C7\u09AD \u0995\u09B0\u09BE \u09A8\u09C7\u0987</p>
          <small style="color:#94a3b8;display:block;margin-bottom:12px">\u09AF\u09C7\u0995\u09CB\u09A8\u09CB \u09AE\u09C1\u09AD\u09BF \u09AC\u09BE \u09B8\u09BF\u09B0\u09BF\u099C\u09C7\u09B0 Watch \u09AC\u09BE Download \u09AA\u09C7\u099C\u09C7 \u0997\u09BF\u09DF\u09C7 "Save Offline" \u099A\u09BE\u09AA\u09B2\u09C7 \u0987\u09A8\u09CD\u099F\u09BE\u09B0\u09A8\u09C7\u099F \u099B\u09BE\u09DC\u09BE\u0987 \u098F\u0996\u09BE\u09A8\u09C7 \u09AA\u09CD\u09B2\u09C7 \u0995\u09B0\u09A4\u09C7 \u09AA\u09BE\u09B0\u09AC\u09C7\u09A8\u0964</small>
          <a class="cv-discover-cta" href="./">Discover Movies</a>
        </div>
      `;const r=m(t.offlineBytes||0),s=t.quota>0?` / ${m(t.quota)} available`:"",g=e.map((n,f)=>{const l=M(n.posterDataUrl||n.rawPoster),i=/^(?:https?:\/\/|\/\/|\/api\/)/i.test(String(n.rawPoster||""))?String(n.rawPoster):"",v=i&&i!==l?` data-fallback-src="${o(i)}"`:"",a=(f<6?'loading="eager"':'loading="lazy"')+(f<4?' fetchpriority="high"':""),c=n.status==="complete",b=n.status==="downloading"||!!window.CineVerseOffline?.isActive?.(n.id),u=Number(n.totalBytes||0),$=Number(n.downloadedBytes||0),x=c?100:u>0?Math.min(100,Math.round($/u*100)):0,A=c?"Offline Ready":b?`Saving ${x}%`:`Paused ${x}%`,O=c?"#86efac":b?"#fda4af":"#fcd34d",P=c?`watch.html?offline=${encodeURIComponent(n.id)}`:n.path?`watch.html?path=${encodeURIComponent(n.path)}&title=${encodeURIComponent(n.title||"")}`:"#",V=u>0&&!c?`${m($)} / ${m(u)}`:m($||u);return`
          <article class="cv-saved-item">
            <a class="cv-card" href="${o(P)}">
              <div class="cv-card-thumb">
                ${l?`<img ${a} decoding="async" src="${o(l)}"${v} data-poster-img="1" alt="${o(n.title||"")}"><div class="cv-card-fallback" hidden>${o(n.title||"")}</div>`:`<div class="cv-card-fallback">${o(n.title||"")}</div>`}
                <div class="cv-card-top">
                  <span class="cv-card-lang" style="color:${O}">${o(A)}</span>
                  ${n.quality?`<span class="cv-card-rate">${o(n.quality)}</span>`:""}
                </div>
              </div>
              <h3 class="cv-card-title">${o(n.title||"Offline Video")}</h3>
              <div style="font-size:11px;color:#94a3b8;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                ${o([n.episodeLabel||"Movie",V].filter(Boolean).join(" \xB7 "))}
              </div>
              ${c?"":`<div style="height:4px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;margin-top:6px"><i style="display:block;width:${x}%;height:100%;background:linear-gradient(90deg,#fb7185,#ef4444)"></i></div>`}
            </a>
            <div class="cv-saved-item-bar">
              ${c?`<a class="cv-saved-mini-btn fav" href="${o(P)}" style="text-decoration:none;text-align:center">\u25B6 Play</a>
                     <button type="button" class="cv-saved-mini-btn" data-offline-export="${o(n.id)}" title="Save MP4 file to device">\u2B07 MP4</button>`:b?`<button type="button" class="cv-saved-mini-btn" data-offline-pause="${o(n.id)}">\u23F8 Pause</button>`:`<button type="button" class="cv-saved-mini-btn fav" data-offline-resume="${o(n.id)}">\u25B6 Resume</button>`}
              <button type="button" class="cv-saved-mini-btn remove" data-offline-delete="${o(n.id)}" title="Delete offline copy">Delete</button>
            </div>
          </article>
        `}).join("");return`
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:11px 14px;margin-bottom:14px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);font-size:12px;color:#cbd5e1">
        <span>\u{1F4E5} <b>Offline Library:</b> ${t.completeCount} ready \xB7 ${e.length} total (${o(r)}${o(s)})</span>
        <div style="display:flex;align-items:center;gap:10px">
          <span style="color:#86efac">Works offline without internet</span>
          <button type="button" class="cv-saved-mini-btn remove" data-offline-clear-all="1" style="padding:4px 10px">Clear Storage</button>
        </div>
      </div>
      <div class="cv-poster-grid" style="margin-bottom:22px">${g}</div>
    `}function w(){const e=y(),t=D,r=e.filter(a=>a.folder==="favorites").length,s=e.filter(a=>a.folder==="watchLater").length,g=p("#cvSavedHeading");g&&(g.textContent=`My List & Saved Downloads (${e.length+t.length})`);const n=p("#cvFolderTabs");if(n){const a=[{id:"all",label:`All (${e.length+t.length})`},{id:"offline",label:`Offline (${t.length})`},{id:"favorites",label:`Favorites (${r})`},{id:"watchLater",label:`Watch Later (${s})`}];n.innerHTML=a.map(c=>`<button type="button" class="cv-folder-pill ${h===c.id?"active":""}" data-folder="${c.id}" role="tab" aria-selected="${h===c.id}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>
            <span>${o(c.label)}</span>
          </button>`).join("")}const f=p("#cvSavedBody");if(!f)return;if(h==="offline"){f.innerHTML=E(t,S);return}const l=h==="all"?e:e.filter(a=>a.folder===h),i=h==="all"&&t.length?E(t,S):"";if(!l.length&&!i){f.innerHTML=`
        <div class="cv-saved-empty">
          <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
          <p>No movies saved in this folder yet</p>
          <a class="cv-discover-cta" href="./">Discover Movies</a>
        </div>
      `;return}const v=l.length?`<div class="cv-poster-grid">
          ${l.map((a,c)=>{const b=M(a.poster||a.rawPoster),u=/^(?:https?:\/\/|\/\/|\/api\/)/i.test(String(a.rawPoster||""))?String(a.rawPoster):"",$=u&&u!==b?` data-fallback-src="${o(u)}"`:"",x=(c<6?'loading="eager"':'loading="lazy"')+(c<4?' fetchpriority="high"':""),A=a.path?`watch.html?path=${encodeURIComponent(a.path)}&title=${encodeURIComponent(a.title||"")}`:"./",O=a.folder==="favorites";return`
                <article class="cv-saved-item">
                  <a class="cv-card" href="${o(A)}">
                    <div class="cv-card-thumb">
                      ${b?`<img ${x} decoding="async" referrerpolicy="no-referrer" src="${o(b)}"${$} data-poster-img="1" alt="${o(a.title||"")}"><div class="cv-card-fallback" hidden>${o(a.title||"")}</div>`:`<div class="cv-card-fallback">${o(a.title||"")}</div>`}
                      <div class="cv-card-top">
                        ${a.typeBadge?`<span class="cv-card-lang">${o(a.typeBadge)}</span>`:""}
                        ${a.rating?`<span class="cv-card-rate">\u2605 ${o(a.rating)}</span>`:""}
                      </div>
                    </div>
                    <h3 class="cv-card-title">${o(a.title||"Untitled")}</h3>
                  </a>
                  <div class="cv-saved-item-bar">
                    <button type="button" class="cv-saved-mini-btn ${O?"fav":""}" data-toggle-fav="${o(a.path||"")}" title="Move to Favorites">
                      ${O?"\u2665 Fav":"\u2661 Fav"}
                    </button>
                    <button type="button" class="cv-saved-mini-btn remove" data-remove-saved="${o(a.path||"")}" title="Remove from list">Remove</button>
                  </div>
                </article>
              `}).join("")}
        </div>`:"";f.innerHTML=i+v}async function k(){if(w(),window.CineVerseOffline)try{const[e,t]=await Promise.all([window.CineVerseOffline.listDownloads(),window.CineVerseOffline.getStorageEstimate()]);D=Array.isArray(e)?e:[],S=t||S,w()}catch{}}p("#cvFolderTabs")?.addEventListener("click",e=>{const t=e.target.closest("[data-folder]");t&&(h=t.dataset.folder||"all",w())}),p("#cvSavedBody")?.addEventListener("click",async e=>{const t=e.target.closest("[data-offline-pause]");if(t&&window.CineVerseOffline){window.CineVerseOffline.pauseDownload(t.dataset.offlinePause),d("Download paused");return}const r=e.target.closest("[data-offline-resume]");if(r&&window.CineVerseOffline){const i=r.dataset.offlineResume;d("Resuming offline download\u2026"),window.CineVerseOffline.resumeDownload(i).catch(v=>{v?.name!=="AbortError"&&d(v?.message||"Resume failed")});return}const s=e.target.closest("[data-offline-export]");if(s&&window.CineVerseOffline){try{d("Preparing MP4 download\u2026");const i=await window.CineVerseOffline.exportToDevice(s.dataset.offlineExport);d(`Saved: ${i}`)}catch(i){d(i?.message||"Export failed")}return}if(e.target.closest("[data-offline-clear-all]")&&window.CineVerseOffline?.clearAllDownloads){await window.CineVerseOffline.clearAllDownloads(),d("Cleared all offline storage"),k();return}const n=e.target.closest("[data-offline-delete]");if(n&&window.CineVerseOffline){await window.CineVerseOffline.deleteDownload(n.dataset.offlineDelete),d("Deleted offline download"),k();return}const f=e.target.closest("[data-toggle-fav]");if(f){const i=f.dataset.toggleFav,v=y().map(a=>a.path===i?{...a,folder:a.folder==="favorites"?"watchLater":"favorites"}:a);B(C,v),w(),d("Updated folder");return}const l=e.target.closest("[data-remove-saved]");if(l){const i=l.dataset.removeSaved,v=y().filter(a=>a.path!==i);B(C,v),w(),d("Removed from saved list")}}),window.addEventListener("cv:offline-change",()=>{clearTimeout(T),T=setTimeout(()=>{k()},180)}),p("#cvBackupBtn")?.addEventListener("click",()=>{const e={app:"MovieStream BD",exportedAt:new Date().toISOString(),watchlist:y(),watchHistory:R(L)},t=new Blob([JSON.stringify(e,null,2)],{type:"application/json"}),r=URL.createObjectURL(t),s=document.createElement("a");s.href=r,s.download=`moviestream-backup-${new Date().toISOString().slice(0,10)}.json`,document.body.appendChild(s),s.click(),s.remove(),setTimeout(()=>URL.revokeObjectURL(r),5e3),d("Backup JSON downloaded")}),p("#cvRestoreBtn")?.addEventListener("click",()=>{p("#cvRestoreFile")?.click()}),p("#cvRestoreFile")?.addEventListener("change",async e=>{const t=e.target.files?.[0];if(t)try{const r=JSON.parse(await t.text()),s=Array.isArray(r?.watchlist)?r.watchlist:Array.isArray(r)?r:[],g=Array.isArray(r?.watchHistory)?r.watchHistory:[],n=y(),f=new Map;if([...n,...s].forEach(l=>{l?.path&&f.set(l.path,{...l,folder:l.folder==="favorites"?"favorites":"watchLater"})}),B(C,[...f.values()].slice(0,100)),g.length){const l=new Map;[...R(L),...g].forEach(i=>{i?.path&&l.set(i.path,i)}),B(L,[...l.values()].slice(0,40))}w(),d(`Restored ${s.length} saved titles`)}catch{d("Invalid backup JSON file")}finally{e.target.value=""}}),window.__cvPosterRecoveryInstalled||(window.__cvPosterRecoveryInstalled=!0,document.addEventListener("error",e=>{const t=e.target;if(!(t instanceof HTMLImageElement)||!t.dataset.posterImg)return;const r=t.dataset.fallbackSrc||"";if(r&&!t.dataset.triedFb){t.dataset.triedFb="1",t.src=r;return}const s=t.nextElementSibling;s&&(s.classList?.contains("cv-card-fallback")||s.classList?.contains("cv-rank-thumb-fallback"))?(t.style.display="none",s.hidden=!1):t.style.visibility="hidden"},!0)),k()})();

import { SplashLogoImg } from "./splash-logo-img";

/**
 * P265: a short logo screen on a cold app open.
 * - The overlay is in the server HTML but hidden (display: none). The small inline script right after it runs while
 *   the page is parsed, before the first paint, and shows it only for a cold open of the installed app: standalone
 *   display mode (or iOS home-screen mode) and the first load of this browser session (sessionStorage). So it never
 *   shows in a normal browser tab, and never on a client-side navigation (the script runs once per document load).
 * - It never shows on the reader routes, the offline shell, the offline copy of Kid Home or the reader (the service
 *   worker serves the shell at those addresses, marked by <meta name="litloot-offline-shell">), or money pages.
 * - It fades out at the first paint of the page (two animation frames), with a hard maximum of 1.2 s, so it never
 *   adds a wait when the page is ready. With prefers-reduced-motion it just disappears, with no fade.
 * - ?splash=1 forces it (for checks); ?splash=0 never shows it.
 * - The logo is inlined (data: URL) and the CSS is inline: no new request, no CSP change, works offline.
 * - P375: the logo <img> is a client component (splash-logo-img.tsx) so the data: URL is in the HTML once, not twice.
 */
const CSS = `#ll-splash{display:none;position:fixed;inset:0;z-index:2147483000;background:#d91c22;align-items:center;justify-content:center}
html.ll-splash-on #ll-splash{display:flex}
#ll-splash img{width:min(60vmin,340px);height:min(60vmin,340px)}
html.ll-splash-out #ll-splash{opacity:0;transition:opacity .25s ease-out}
@media (prefers-reduced-motion:reduce){html.ll-splash-out #ll-splash{transition:none}}`;

const JS = `(function(){try{
var d=document.documentElement,q=new URLSearchParams(location.search).get("splash");
if(q==="0")return;
var standalone=false;try{standalone=(window.matchMedia&&(matchMedia("(display-mode: standalone)").matches||matchMedia("(display-mode: fullscreen)").matches))||navigator.standalone===true}catch(e){}
var first=false;try{first=!sessionStorage.getItem("ll-splash-seen")}catch(e){}
if(!(q==="1"||(standalone&&first)))return;
var p=location.pathname;
if(document.querySelector('meta[name="litloot-offline-shell"]'))return;
if(/^\\/kid\\/offline(\\/|$)/.test(p))return;
if(/^\\/kid\\/[^/]+\\/book\\//.test(p)||/^\\/parent\\/read\\//.test(p))return;
if(/^\\/(parent\\/(funds|shop)|kid\\/[^/]+\\/shop)(\\/|$)/.test(p))return;
d.classList.add("ll-splash-on");
try{sessionStorage.setItem("ll-splash-seen","1")}catch(e){}
var hidden=false;
function hide(){if(hidden)return;hidden=true;d.classList.add("ll-splash-out");setTimeout(function(){d.classList.remove("ll-splash-on","ll-splash-out")},300)}
var hard=setTimeout(hide,1200);
function painted(){clearTimeout(hard);hide()}
if(window.requestAnimationFrame)requestAnimationFrame(function(){requestAnimationFrame(painted)});else setTimeout(painted,50);
}catch(e){}})();`;

export function Splash() {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div id="ll-splash" aria-hidden="true">
        <SplashLogoImg />
      </div>
      <script dangerouslySetInnerHTML={{ __html: JS }} />
    </>
  );
}

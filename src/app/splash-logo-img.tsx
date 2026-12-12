"use client";

import { SPLASH_LOGO } from "./splash-logo";

/**
 * P375: the launch-screen logo. It is its own client component on purpose. The logo is a ~16 KB data: URL; when it was
 * inlined in the server component (splash.tsx) it was sent twice with every page: once in the HTML and once more in the
 * page's React server data (RSC payload). Here the page's server data holds only a reference, so the logo is in the HTML
 * once, and the string itself comes from a cached script file. Same markup as before: <img src alt="" width height>.
 */
export function SplashLogoImg() {
  return <img src={SPLASH_LOGO} alt="" width={640} height={640} />;
}

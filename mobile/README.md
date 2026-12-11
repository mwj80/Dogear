# LitLoot mobile shell (Capacitor 8)

A thin native wrapper that loads the live web app, **https://app.litloot.us**, in a WebView. There is no copy of the
web app in this folder: whatever is deployed at app.litloot.us is what the phone shows.

- iOS project: `ios/` (Swift Package Manager, no CocoaPods). iPhone only, iOS 15+, bundle id `us.litloot.app`.
- Android project: `android/` (Capacitor 8: compileSdk/targetSdk 36, minSdk 24, Gradle 8.14.3, needs JDK 21).
- The web app is recognised by its user agent: this shell adds `LitLootApp/1`.

## Put the app on your iPhone (free Apple account, "Personal Team")

You need a Mac with **Xcode 26 or newer** (Mac App Store) and **Node.js 22 or newer** (https://nodejs.org, the LTS
installer is fine). No paid Apple Developer membership is needed for this; TestFlight and the App Store do need one.

1. Open Terminal and get the code (skip the clone if you already have it, run `git pull` instead):
   ```bash
   git clone https://github.com/mwj80/Dogear.git
   cd Dogear/mobile
   ```
2. Install the packages (this folder only, it does not touch the website):
   ```bash
   npm install
   ```
3. Make the app icon and launch screen. The finished pictures are not stored in git: this builds them from
   `assets/icon.png` (red background, cream L with the gold star) and writes them into the iOS and Android projects.
   Run it once after `npm install` (and again only if `assets/icon.png` changes):
   ```bash
   npm run assets
   ```
4. Copy the web files and settings into the iOS project. **Run this every time before you open Xcode**, it creates
   files Xcode needs (`ios/App/App/public` and `ios/App/App/capacitor.config.json`) that are not stored in git:
   ```bash
   npx cap sync ios
   ```
5. Open the project in Xcode:
   ```bash
   npx cap open ios
   ```
   The first time, Xcode downloads the Capacitor package (needs internet) and shows "Resolving Package Graph".
   Wait for it to finish. If it shows a package error, choose File > Packages > Resolve Package Versions.
6. Sign in to Xcode with your Apple Account: Xcode > Settings > Accounts > "+" > Apple ID. This creates your free
   **Personal Team**.
7. In the left sidebar click the blue **App** project, then the **App** target > **Signing & Capabilities**.
   Keep "Automatically manage signing" ticked and set **Team** to your name (Personal Team).
   - If Xcode says the bundle identifier `us.litloot.app` is not available, change it to something unique such as
     `us.litloot.app.matt` for testing, and change it back before the real release.
8. Plug your iPhone into the Mac with a cable and unlock it. Tap **Trust** on the phone if asked. In the Xcode toolbar,
   pick your iPhone as the run destination (instead of a simulator).
9. First time only: turn on Developer Mode on the phone (Settings > Privacy & Security > Developer Mode > On, then the
   phone restarts and asks you to confirm).
10. Press the **Run** button (the play triangle, or Cmd-R). Xcode builds and installs LitLoot on the phone.
11. First time only: if the phone says "Untrusted Developer", open Settings > General > VPN & Device Management > your
    Apple ID > Trust, then open LitLoot again.

**A free Personal Team build stops opening after 7 days.** The app icon stays but it will not launch. To renew it, plug
the phone in and press Run again (`git pull` and `npm install` first if the code changed, then `npx cap sync ios` and Run, steps 4 and 10). Reinstalling
keeps nothing important on the phone: all data lives on the server. A paid membership removes the 7-day limit and is
required for TestFlight.

### What you should see
LitLoot's red launch screen, then the normal LitLoot sign-in page. Sign in (or use the kid sign-in). Things worth
checking on the phone: the page is not hidden under the notch or the home bar; the keyboard does not cover the PIN pad;
the reader works; turning on airplane mode and reopening the app shows the "LitLoot can't connect" screen; links to
other sites (for example a gift-card link) open in Safari and not inside the app.

## How it is set up (capacitor.config.ts)

- `server.url` is the live site. Capacitor documents this option as meant for live-reload and not for production;
  the app is a wrapper by design for now.
- `server.allowNavigation` lists only `app.litloot.us`, `clerk.litloot.us` (Clerk's handshake redirects the page there
  and back during sign-in) and `accounts.litloot.us`. In the main frame, Capacitor cancels any other navigation and opens it
  in the system browser instead. That covers Stripe Checkout, Tremendous gift-card pages, litloot.us and mailto: links.
  Pages inside iframes (Cloudflare bot check, Stripe.js) are not affected.
- `server.errorPath` = `www/offline.html`, a local page shown when the first page cannot load (no connection).
- `appendUserAgent` = `LitLootApp/1`.
- iOS: `contentInset: always`, brand-red background, no link previews, web debugging off.
- **App-Bound Domains.** `ios/App/App/Info.plist` has `WKAppBoundDomains` (`app.litloot.us`, `clerk.litloot.us`,
  `accounts.litloot.us`, `litloot.us`, `localhost`) and the config has `ios.limitsNavigationsToAppBoundDomains: true`.
  These two always go together. They let the web app's service worker run in the iOS WebView (offline reading).
  Every host the main frame may visit must be in `WKAppBoundDomains` (max 10 entries); if you ever add a host to
  `allowNavigation`, add it there too. If sign-in or the reader ever misbehaves on the iPhone and you suspect this, the
  fallback is to remove the `WKAppBoundDomains` key from Info.plist AND set `limitsNavigationsToAppBoundDomains` to
  `false`, then `npx cap sync ios`; offline reading will not work in the app until it is back.
- Info.plist has `ITSAppUsesNonExemptEncryption = NO` (HTTPS only) and **no usage-description strings** (the app asks
  for no camera, microphone, photos, location or contacts). Do not add any that are not used.

## Icons and splash screens

The only source picture is `assets/icon.png` (1500 px, no transparency, red `#d91c22`). `npm run assets`
(`scripts/prepare-assets.mjs` + `@capacitor/assets`) builds a red launch screen with the logo in `.assets-build/`
and writes the iOS icon and launch images into `ios/App/App/Assets.xcassets` and the Android icons/splash into
`android/app/src/main/res`. The generated PNGs are git-ignored on iOS; on Android they overwrite the committed default
images, so `git status` will show them as modified: leave them out of commits unless you mean to commit them.
(`assets/splash.png` is the old cream splash and is no longer used.)

## Android (not the focus right now)

```bash
cd mobile
npm install
npx cap sync android
npx cap open android      # Android Studio
# or from the command line, with JDK 21 and the Android SDK (platform 36) installed:
cd android && ./gradlew assembleDebug
```

## Updating Capacitor later

`npx cap migrate` (from the old major to the next). The web app (repo root) also depends on `@capacitor/core` and
`@capacitor/browser` for the "Open" button on gift-card links. **Known mismatch:** the web app currently has major
version 9 of those two packages while this shell is on 8. It only uses `Capacitor.isNativePlatform()` and
`Browser.open()`, which should work across the two, but the plan is to pin the web app to 8 as well (a web change,
planned for the next batch).

## Files you should not commit

`node_modules/`, `.assets-build/`, anything under `ios/App/Pods` or `DerivedData`, `ios/App/App/public`,
`ios/App/App/capacitor.config.json`, signing files (`*.p12`, `*.mobileprovision`, keystores). `.gitignore` covers these.

## Still to do (later batches)

- Parental gate and hiding the funding / book-buying screens when the user agent contains `LitLootApp` (web changes).
- External links (gift cards) through the Browser plugin behind the gate (web changes).
- Native extras (haptics, local reminders), TestFlight and App Store Connect once the paid membership exists.

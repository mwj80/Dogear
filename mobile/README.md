# LitLoot mobile shell

Thin Capacitor wrapper that loads the live web app in a WebView.

## First-time setup

```bash
cd mobile
npm install
npx cap add ios
npx cap add android
npx cap sync
```

## Open in native IDEs

```bash
npx cap open ios      # Xcode
npx cap open android  # Android Studio
```

## Run on a device / simulator

```bash
npx cap run ios
npx cap run android
```

## Reward links

The web app’s “Open” button currently uses `window.open`. Once the shell is running, replace that with the Capacitor Browser plugin so links open in SFSafariViewController (iOS) or Chrome Custom Tabs (Android):

```ts
import { Browser } from "@capacitor/browser";
await Browser.open({ url: link });
```

## Notes

- The app loads `https://dogear-iota.vercel.app` by default. Update `server.url` in `capacitor.config.ts` when `litloot.us` is the primary domain.
- Auth, Stripe, and Tremendous flows stay on the web; the native shell only provides the WebView and (later) the in-app browser.
- App icons and splash screens can be added under `ios/App/App/Assets.xcassets` and `android/app/src/main/res` after the platforms are generated.

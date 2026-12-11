// Builds the inputs for @capacitor/assets in .assets-build/ (git-ignored):
//   icon.png          copy of assets/icon.png (1500 px, no transparency)
//   splash.png        brand red #d91c22 with the logo from the icon, centred (2732 x 2732)
//   splash-dark.png   same (the launch screen is red in light and dark mode)
// The generated PNGs are not stored in git on purpose; `npm run assets` makes them from assets/icon.png.
import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, ".assets-build");
const icon = path.join(root, "assets", "icon.png");
const RED = { r: 217, g: 28, b: 34 }; // #d91c22, the same red as the icon background and the web launch screen
const SIZE = 2732;
const LOGO_HEIGHT = Math.round(SIZE * 0.26); // small enough to survive the aspect-fill crop on a tall phone screen

await mkdir(out, { recursive: true });
await copyFile(icon, path.join(out, "icon.png"));

// Cut the logo out of the icon: trim the red border away.
const logo = await sharp(icon).trim({ background: RED, threshold: 20 }).resize({ height: LOGO_HEIGHT }).toBuffer();

for (const name of ["splash.png", "splash-dark.png"]) {
  await sharp({ create: { width: SIZE, height: SIZE, channels: 3, background: RED } })
    .composite([{ input: logo, gravity: "centre" }])
    .png()
    .toFile(path.join(out, name));
}
console.log("assets prepared in", out);

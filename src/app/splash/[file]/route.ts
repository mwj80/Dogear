import sharp from "sharp";
import { LOGO_SOURCE_B64 } from "../../logo-source";
import { SPLASH_IMAGES } from "../../splash-images";

// P265: iOS launch images (the logo centred on the brand red), made on request from the existing logo so no binary
// files are committed. Only the sizes listed in splash-images.ts are served. Cached for a year by browsers/CDN.
export const runtime = "nodejs";
const BRAND = { r: 0xd9, g: 0x1c, b: 0x22 };
const ALLOWED = new Set(SPLASH_IMAGES.map((s) => s.url.replace("/splash/", "")));
const made = new Map<string, Buffer>();

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const m = /^apple-splash-(\d{3,4})x(\d{3,4})\.png$/.exec(file);
  if (!m || !ALLOWED.has(file)) return new Response("Not found", { status: 404 });
  let out = made.get(file);
  if (!out) {
    const w = Number(m[1]), h = Number(m[2]);
    // P266: logo = 60% of the short side, capped at 340 CSS px (the device pixel ratio is read from the size list).
    const dpr = Number(SPLASH_IMAGES.find((i) => i.url === `/splash/${file}`)?.media.match(/pixel-ratio: (\d)/)?.[1] ?? 2);
    const side = Math.round(Math.min(Math.min(w, h) * 0.6, 340 * dpr));
    const logo = await sharp(Buffer.from(LOGO_SOURCE_B64, "base64")).resize(side, side).toBuffer();
    out = await sharp({ create: { width: w, height: h, channels: 3, background: BRAND } })
      .composite([{ input: logo, gravity: "centre" }])
      .png({ palette: true, colors: 128, compressionLevel: 9 })
      .toBuffer();
    made.set(file, out);
  }
  return new Response(new Uint8Array(out), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
}

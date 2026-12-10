import sharp from "sharp";
import { LOGO_SOURCE_B64 } from "../../logo-source";

// P265: PWA icons 192/512, plain and maskable, made on request from the existing logo (no binary files committed).
export const runtime = "nodejs";
const BRAND = { r: 0xd9, g: 0x1c, b: 0x22 };
const made = new Map<string, Buffer>();

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const m = /^icon-(maskable-)?(192|512)\.png$/.exec(file);
  if (!m) return new Response("Not found", { status: 404 });
  let out = made.get(file);
  if (!out) {
    const s = Number(m[2]);
    const src = Buffer.from(LOGO_SOURCE_B64, "base64");
    if (m[1]) {
      // Maskable: the artwork must sit inside the central 80% circle; scale the logo to 96% and pad with the same red.
      const inner = Math.round(s * 0.96);
      const logo = await sharp(src).resize(inner, inner).toBuffer();
      out = await sharp({ create: { width: s, height: s, channels: 3, background: BRAND } }).composite([{ input: logo, gravity: "centre" }]).png({ palette: true, colors: 128, compressionLevel: 9 }).toBuffer();
    } else {
      out = await sharp(src).resize(s, s).png({ palette: true, colors: 128, compressionLevel: 9 }).toBuffer();
    }
    made.set(file, out);
  }
  return new Response(new Uint8Array(out), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
}

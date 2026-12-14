"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { requireAdmin } from "@/lib/admin";
import { fail } from "@/lib/form-error";

export async function addCatalogBook(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  await requireAdmin();

  const { email, verified } = await clerkIdentity();
  await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  const title = String(formData.get("title") ?? "").trim();
  const author = String(formData.get("author") ?? "").trim();
  const slug = String(formData.get("slug") ?? "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const epubPath = String(formData.get("epub_path") ?? "").trim();
  const genre = String(formData.get("genre") ?? "").trim() || null;
  const publisher = String(formData.get("publisher") ?? "").trim() || null;
  const source = String(formData.get("source") ?? "manual").trim() || "manual";
  const teaser = String(formData.get("teaser") ?? "").trim() || null;
  const coverUrl = String(formData.get("cover_url") ?? "").trim() || null;
  const priceRaw = String(formData.get("price_cents") ?? "").trim();
  const priceCents = priceRaw ? Number(priceRaw) : 0;
  const ageMin = formData.get("age_min") ? Number(formData.get("age_min")) : null;
  const ageMax = formData.get("age_max") ? Number(formData.get("age_max")) : null;
  const drmRequired = formData.get("drm_required") === "on";
  const series = String(formData.get("series") ?? "").trim() || null;
  const seriesNumber = formData.get("series_number") ? Number(formData.get("series_number")) : null;

  if (!title || !author || !slug || !epubPath) {
    fail("/parent/shop", "Title, author, slug, and epub path are required.");
  }

  // P367: the add-book form checks its numbers and text lengths and says what is wrong, instead of a
  // non-number (or a decimal price) reaching the integer columns and failing with a server error.
  for (const [label, value, max] of [
    ["Title", title, 200], ["Author", author, 200], ["Slug", slug, 100], ["EPUB path", epubPath, 300],
    ["Genre", genre, 60], ["Publisher", publisher, 120], ["Source", source, 30], ["Teaser", teaser, 500],
    ["Cover image URL", coverUrl, 500], ["Series name", series, 120],
  ] as [string, string | null, number][]) {
    if (value && value.length > max) fail("/parent/shop", `${label} can be at most ${max} characters.`);
  }
  const wholeIn = (n: number | null, lo: number, hi: number) => n === null || (Number.isInteger(n) && n >= lo && n <= hi);
  if (!wholeIn(priceCents, 0, 100000)) fail("/parent/shop", "Price must be a whole number of cents from 0 to 100000.");
  if (!wholeIn(ageMin, 0, 18) || !wholeIn(ageMax, 0, 18)) fail("/parent/shop", "Ages must be whole numbers from 0 to 18.");
  if (ageMin !== null && ageMax !== null && ageMin > ageMax) fail("/parent/shop", "Min age can't be more than max age.");
  if (!wholeIn(seriesNumber, 1, 1000)) fail("/parent/shop", "Series # must be a whole number from 1 to 1000.");

  // P447 (Matt, Dec 14): go back to the admin page with the book id, so it can say "Added <title> to the catalog."
  // (the old /parent/shop?added=1 showed nothing, because the shop only reads a book id there since P197).
  const saved = (await db`
    INSERT INTO books (
      title, author, slug, epub_path, price_cents, genre, publisher, source,
      teaser, cover_url, age_min, age_max, drm_required, series, series_number
    )
    VALUES (
      ${title}, ${author}, ${slug}, ${epubPath}, ${priceCents}, ${genre}, ${publisher}, ${source},
      ${teaser}, ${coverUrl}, ${ageMin}, ${ageMax}, ${drmRequired}, ${series}, ${seriesNumber}
    )
    ON CONFLICT (slug) DO UPDATE SET
      title = EXCLUDED.title,
      author = EXCLUDED.author,
      epub_path = EXCLUDED.epub_path,
      price_cents = EXCLUDED.price_cents,
      genre = EXCLUDED.genre,
      publisher = EXCLUDED.publisher,
      source = EXCLUDED.source,
      teaser = EXCLUDED.teaser,
      cover_url = EXCLUDED.cover_url,
      age_min = EXCLUDED.age_min,
      age_max = EXCLUDED.age_max,
      drm_required = EXCLUDED.drm_required,
      series = EXCLUDED.series,
      series_number = EXCLUDED.series_number
    RETURNING id::text AS id
  `) as { id: string }[];

  revalidatePath("/parent/shop");
  revalidatePath("/admin");
  redirect(saved[0]?.id ? `/admin?added=${saved[0].id}` : "/admin");
}

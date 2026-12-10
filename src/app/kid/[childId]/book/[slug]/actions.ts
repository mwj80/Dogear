"use server";

import { saveProgressCore } from "@/lib/progress";
import { assertKidAccess } from "@/lib/kid-auth";
import { safeCfi } from "@/lib/reader-position";
import { allowProgressSave } from "@/lib/progress-limit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveProgress(input: {
  childId: string;
  bookId: string;
  maxLocation: number;
  totalLocations: number;
  currentCfi?: string;
}) {
  if (!UUID.test(input.childId) || !UUID.test(input.bookId)) return [];
  await assertKidAccess(input.childId);
  // P251: per-kid cap on save requests (see progress-limit.ts). Over it: nothing saved, no unlocks, no error.
  if (!(await allowProgressSave(input.childId))) return [];
  return saveProgressCore({ ...input, currentCfi: safeCfi(input.currentCfi) });
}

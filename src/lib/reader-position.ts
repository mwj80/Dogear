/**
 * P217: the reading position the reader sends with each save ("epubcfi(...)", a few dozen to a few hundred
 * characters) is stored per kid and book and handed back to the reader to open on. Anything that is not
 * a plain epubcfi string of sane size is dropped (the save itself still counts), so a script cannot park
 * megabytes or odd values in that column.
 */
const MAX_CFI_LENGTH = 1000;
const CFI = /^epubcfi\([^\u0000-\u001f\u007f]*\)$/;

export function safeCfi(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.length === 0 || value.length > MAX_CFI_LENGTH) return undefined;
  return CFI.test(value) ? value : undefined;
}

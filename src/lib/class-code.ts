import { randomBytes } from "crypto";

/** Short, readable class code. Avoids ambiguous characters. */
export function newClassCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(6);
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return code;
}

/**
 * P366: what a person typed as a class code, made comparable to stored codes. Codes are only A-Z and 2-9,
 * so spaces, dashes and lower case ("abc 123", "ABC-123") are dropped instead of counting as a wrong code.
 */
export function normalizeClassCode(raw: unknown): string {
  return String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

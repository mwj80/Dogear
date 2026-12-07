/**
 * P150: every new PIN is exactly 4 digits, and the easy ones (all the same, a straight
 * run, or a short list of common choices) are refused. Existing PINs are not changed
 * and still work at sign-in. Used by teen sign-up, forgot-PIN reset, Add a kid, and
 * a parent setting a PIN. There is no separate teen "change my PIN" path today.
 */
export const PIN_RE = /^\d{4}$/;

const COMMON_EASY_PINS = new Set([
  "1212",
  "2580",
  "6969",
  "1004",
  "2000",
  "1122"
]);

function isAllSame(pin: string) {
  return pin[0] === pin[1] && pin[1] === pin[2] && pin[2] === pin[3];
}

/** A straight run of four digits, up or down, without wrapping (1234, 4321, 0123, 9876). */
function isStraight(pin: string) {
  const d = [...pin].map(Number);
  const step = d[1] - d[0];
  if (step !== 1 && step !== -1) return false;
  return d[2] - d[1] === step && d[3] - d[2] === step;
}

export type PinProblem = "digits" | "easy";

export const PIN_MESSAGES: Record<PinProblem, string> = {
  digits: "PIN must be 4 digits",
  easy: "Please pick a less obvious PIN (not 0000, 1234 or other easy ones)."
};

export function pinProblem(pin: string): PinProblem | null {
  if (!PIN_RE.test(pin)) return "digits";
  if (isAllSame(pin) || isStraight(pin) || COMMON_EASY_PINS.has(pin)) return "easy";
  return null;
}

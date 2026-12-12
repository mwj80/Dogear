/**
 * P348: the rude-word check for usernames and kids' display names. No imports, so it is easy to test on its own.
 *
 * The old check was a plain "contains" test, which refused harmless names (grape, peacock, class, Scunthorpe,
 * Dickens) and missed easy disguises (sh1t, f_u_c_k, fuuuck). This one:
 *  - folds case and accents, and turns look-alike characters into letters (0 o, 1 i, 3 e, 4 a, 5 s, 7 t, @ a, $ s, ! i, + t);
 *  - splits a name into words at spaces, dots, dashes and underscores, and joins single letters that follow each other
 *    (f_u_c_k, f.u.c.k, f u c k);
 *  - lets a letter repeat (fuuuck, shiiit);
 *  - strong words are refused anywhere inside a word (unless the word is a known harmless one, like Scunthorpe or shiitake);
 *  - short words that sit inside many harmless words (sex, dick, ass, rape, anal, cum, fag, nazi, ...) are refused only
 *    when they are a whole word (a word ending in digits counts: dick69), so grape, class, canal, Essex and Dickens pass.
 * It runs only when a name is created or edited. Names that already exist are never re-checked, renamed or removed.
 */
const LOOKALIKE: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i", "+": "t" };

/** Refused anywhere inside a word. */
const STRONG = [
  "fuck", "phuck", "shit", "bitch", "cunt", "nigg", "pussy", "whore", "slut", "porn", "penis", "vagina", "dildo",
  "asshole", "faggot", "cocksuck", "dickhead", "cumshot", "blowjob", "handjob", "hitler", "retard"
];
/** Refused only as a whole word (so they cannot hide inside grape, class, canal, Essex, Dickens ...). */
const WHOLE = [
  "sex", "sexy", "sexxx", "sexting", "sexual", "dick", "dicks", "cock", "cocks", "fag", "fags", "rape", "raped", "rapes", "raper", "rapist",
  "anal", "cum", "cums", "cumming", "ass", "asses", "tit", "tits", "boob", "boobs", "nazi", "nazis", "wank", "wanker", "twat",
  "kkk", "horny", "nude", "nudes", "fuk", "fck", "fuq", "shyt", "bastard"
];
/** Strong words that stay refused even when a space or underscore splits them (fu ck, fu_ck). */
const STRONGEST = ["fuck", "bitch", "cunt", "nigger", "nigga", "whore", "pussy"];
/** Harmless words that contain a strong word. They are blanked out before the strong-word test. */
const HARMLESS = [
  "scunthorpe", "cunthorpe", "shiitake", "shitake", "shittah", "shittim", "penistone", "niggle", "niggling", "niggly", "snigger", "sniggers",
  "sniggered", "slutsky", "retardant", "retardants", "pussycat", "pussywillow"
];

/** P395: real first names and surnames that contain "shit" (Ishita, Harshita, Akshita, Nishita, Shital, Kinoshita ...) were
 *  refused. Unlike HARMLESS, these count only when the name starts the word and no letter follows it (digits are fine:
 *  ishita2012), so they cannot hide a rude word next to them (fuckishita, ishitashit, penishita stay refused). */
const NAME_OK = [
  "ishita", "nishita", "nishitha", "rishita", "rishitha", "dishita", "vishita", "yashita", "mishita", "kishita", "anishita", "tanishita", "kanishita", "harshita", "harshitha", "akshita", "akshitha", "sakshita", "prakshita", "lakshita", "dakshita", "abhishita", "mahishita", "pushita", "sushita", "ashita", "kashita", "hershita", "kinoshita", "takeshita", "matsushita", "yoshita", "shital", "shitij", "shitanshu", "shitala"
];

/** P396 (Matt, Dec 12): Thai given names that start with "Porn" (Pornthip, Pornpimol, Pornchai ...) were refused
 *  because they start with "porn". Same rule as NAME_OK: the name must start the word and no letter may follow it
 *  (digits are fine: pornthip2012), so pornhub, xporn, pornporn and pornthipporn stay refused. */
const THAI_PORN_OK = [
  "pornthip", "pornpimol", "pornchai", "pornsak", "pornpan", "pornwan", "pornsiri", "pornthep", "pornthida", "pornnapa", "pornpimon", "pornpim", "pornpen", "pornpat", "pornpipat", "pornprom", "pornpun", "pornrat", "pornruthai", "pornphat", "pornpailin", "pornpas", "pornphan", "pornpawee", "pornprapa", "pornchanok", "pornchita", "pornlapas", "pornpisut"
];
/** P396 (Matt, Dec 12): the surnames Cumming(s), Raper and Cuntz were refused. These count only as a whole word with
 *  nothing after it, not even digits, so cumming69, raper69 and cuntz69 stay refused. */
const SURNAME_OK = ["cumming", "cummings", "raper", "cuntz"];

const rx = (w: string) => w.split("").map((c) => c.replace(/[^a-z]/g, "") + "+").join("");
const STRONG_RE = STRONG.map((w) => new RegExp(rx(w)));
const WHOLE_RE = new RegExp("^(?:" + WHOLE.map(rx).join("|") + ")$");
const STRONGEST_RE = STRONGEST.map((w) => new RegExp(rx(w)));
const HARMLESS_RE = new RegExp(HARMLESS.join("|"), "g");
const NAME_OK_RE = new RegExp("^(?:" + NAME_OK.join("|") + ")(?![a-z])");
const THAI_PORN_OK_RE = new RegExp("^(?:" + THAI_PORN_OK.join("|") + ")(?![a-z])");
const SURNAME_OK_RE = new RegExp("^(?:" + SURNAME_OK.join("|") + ")$");

function fold(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

/** Words of a name: runs of letters, digits and look-alike symbols. Pieces of one or two characters that follow each
 *  other are joined (f_u_c_k, sh_1_t, sl_ut). "Moby Dick" is the book, so that pair is not read as a rude word.
 *  P398: `joined` is true for a word rebuilt from two or more such pieces (c u n t z, i_s_h_i_t_a). The real-name allow
 *  lists (NAME_OK, THAI_PORN_OK, SURNAME_OK) never apply to a joined word, only to a word as it was typed. */
type Word = { w: string; joined: boolean };
function words(s: string): Word[] {
  const raw = fold(s).replace(/moby[^a-z0-9]*dick/g, "moby").split(/[^a-z0-9@$!+]+/).filter(Boolean);
  const out: Word[] = [];
  let run = "";
  let pieces = 0;
  for (const w of raw) {
    if (w.length <= 2) { run += w; pieces += 1; continue; }
    if (run) { out.push({ w: run, joined: pieces > 1 }); run = ""; pieces = 0; }
    out.push({ w, joined: false });
  }
  if (run) out.push({ w: run, joined: pieces > 1 });
  return out;
}

const lookalike = (w: string) => w.replace(/[013457@$!+]/g, (c) => LOOKALIKE[c]);
const noDigits = (w: string) => lookalike(w.replace(/[0-9]/g, ""));
// P396: blanking runs on the look-alike and the no-digit forms of a word, so an allowed surname is blanked only when the
// word as typed (w, passed as typed) has no digits either: cuntz69 and raper69 stay refused.
// P398: a word rebuilt from spaced pieces (joined) gets only the harmless-word blanking it always had.
const blank = (w: string, typed = w, joined = false) =>
  joined
    ? w.replace(HARMLESS_RE, "#")
    : w.replace(NAME_OK_RE, "#").replace(THAI_PORN_OK_RE, "#").replace(SURNAME_OK_RE.test(typed) ? SURNAME_OK_RE : /$^/, "#").replace(HARMLESS_RE, "#");

/** True when the text contains a word that should not be in a username or a kid's name. */
export function hasBlockedWord(text: string): boolean {
  const ws = words(text);
  for (const { w, joined } of ws) {
    for (const v of new Set([lookalike(w), noDigits(w)])) {
      if (!v) continue;
      // P396: an allowed surname (Cumming, Raper) is also on the whole-word rude list, so it skips that test (P398: unless
      // it was rebuilt from spaced letters).
      if (WHOLE_RE.test(v) && (joined || !SURNAME_OK_RE.test(w))) return true;
      const b = blank(v, w, joined);
      if (STRONG_RE.some((r) => r.test(b))) return true;
    }
  }
  if (ws.length > 1) {
    // P396: an allowed surname is blanked as its own word before the words are joined, so "Ann Cuntz" passes while a split
    // "cunt z" (joined "cuntz") is still refused.
    const all = blank(lookalike(ws.map((x) => (!x.joined && SURNAME_OK_RE.test(x.w) ? "#" : x.w)).join("")), "", true);
    if (STRONGEST_RE.some((r) => r.test(all))) return true;
  }
  return false;
}

/** Words nobody may use as a username (checked as typed and with look-alikes and underscores removed: adm1n, ad_min). */
export function isReservedName(u: string, reserved: ReadonlySet<string>): boolean {
  const plain = fold(u);
  return reserved.has(plain) || reserved.has(lookalike(plain.replace(/_/g, "")));
}

export const NAME_BLOCKED_MESSAGE = "That name can't be used here. Please use the kid's first name or a nickname.";

/** Words that, right after "Dick", turn a given name into something else ("Dick Pic", "Dick Head"). */
const AFTER_DICK = /^(?:p+i+c+s?|p+i+x+|h+e+a+d+s?|s+u+c+k+\w*|l+i+c+k+\w*|l+o+v+e+r+s?|h+o+l+e+s?|s+i+z+e+|s+e+x+\w*|c+u+m+\w*|b+u+t+t+\w*|a+s+s+\w*|f+a+c+e+|t+i+p+|n+o+s+e+)$/;

/** P353: "Dick" is a real given name. As a display name it is allowed when it is the FIRST word, typed as plain letters,
 *  and what follows is checked as usual and is not one of the AFTER_DICK words ("Dick", "Dick Smith", "Dick Van Dyke").
 *  "Big Dick", "Mr. Dick", "d1ck", "Dick69", "Dick Pic" and "Dick Dick" are still refused. Usernames stay strict. */
function dickAsGivenName(name: string): boolean {
  const parts = fold(name).trim().split(/[^a-z0-9@$!+]+/).filter(Boolean);
  if (parts[0] !== "dick") return false;
  const rest = parts.slice(1);
  if (rest.some((w) => AFTER_DICK.test(w))) return false;
  return !hasBlockedWord(rest.join(" "));
}

/** A kid's display name (create or rename). null = fine. */
export function displayNameProblem(name: string): "nameblocked" | null {
  if (dickAsGivenName(name)) return null;
  return hasBlockedWord(name) ? "nameblocked" : null;
}

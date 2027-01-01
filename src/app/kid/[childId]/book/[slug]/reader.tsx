"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { saveProgress } from "./actions";
import { countText, pagesText } from "@/lib/goal-pages";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import { HINT_ALREADY_READ, REREAD_AFTER_MS, aheadHint, alreadyReadPart, kidCountedText, pickHint, rereadStalled, type HintKind } from "@/lib/reader-hints";

type RewardInfo = {
  id: string;
  face_value: string;
  cost_cents?: number;
  status: string;
  criteria_type?: string;
  scope?: string;
  mode?: string | null;
  pages?: number | null;
  days?: number | null;
  streak?: number;
  todayPages?: number;
  pages_at_create?: number | null;
};

type AssignmentInfo = {
  id: string;
  class_name: string;
  title: string;
  criteria_type: string;
  pages: number | null;
  due_date: string | null;
};

type Props = {
  childId: string;
  bookId: string;
  title: string;
  author: string;
  epubPath: string;
  startLocation: number;
  startCfi?: string | null;
  initialTotal?: number;
  readThis: number;
  readAcross: number;
  todayPages?: number;
  /** P589: display only. Daily goal pages and the streak of days before today. */
  dailyGoal?: number;
  streakBefore?: number;
  rewards: RewardInfo[];
  assignments: AssignmentInfo[];
  today: string;
  coverUrl?: string | null;
  teaser?: string | null;
};

declare global {
  interface Window {
    ePub?: ((source: string | ArrayBuffer) => EpubBook) & { CFI?: new () => { compare: (a: string, b: string) => number } };
  }
}

// P548: the parts of JSZip (put on window by its script tag) that the title-page step below uses.
type ZipEntry = { async(type: "string"): Promise<string>; _data?: { uncompressedSize?: number } };
type ZipArchive = {
  files: Record<string, ZipEntry>;
  file(name: string): ZipEntry | null;
  file(name: string, data: string): ZipArchive;
  generateAsync(options: { type: "arraybuffer" }): Promise<ArrayBuffer>;
};
type JSZipStatic = { loadAsync(data: ArrayBuffer): Promise<ZipArchive> };

type EpubBook = {
  ready: Promise<unknown>;
  locations: {
    generate: (chars: number) => Promise<unknown>;
    length: () => number;
    cfiFromLocation: (n: number) => string;
    locationFromCfi: (cfi: string) => number;
  };
  renderTo: (
    el: HTMLElement,
    opts: Record<string, unknown>
  ) => EpubRendition;
};

type EpubRendition = {
  display: (target?: string) => Promise<unknown>;
  next: () => Promise<unknown>;
  prev: () => Promise<unknown>;
  on: (event: string, fn: (loc: { start?: { cfi?: string } }) => void) => void;
  currentLocation: () => { start?: { cfi?: string }; end?: { cfi?: string } };
  themes: {
    default: (obj: Record<string, Record<string, string>>) => void;
    override: (name: string, value: string, priority?: boolean) => void;
  };
  resize: (w: number, h: number) => void;
  hooks: {
    content: {
      register: (fn: (contents: { document: Document }) => void) => void;
    };
  };
};

const SIZES = [80, 100, 110, 130, 150];

// M8: these two files come from public CDNs and run with the kid's or parent's session. Each load
// carries the file's SHA-384 hash, so the browser refuses a changed file. Both CDNs send
// Access-Control-Allow-Origin: *, which the integrity check needs. The versions are pinned in the
// URLs. To upgrade one, change the URL and its hash together, and the matching script-src entry in next.config.ts (P260).
const JSZIP_URL = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
const JSZIP_SRI = "sha384-+mbV2IY1Zk/X1p/nWllGySJSUN8uMs+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG";
const EPUBJS_URL = "https://cdn.jsdelivr.net/npm/epubjs@0.3.93/dist/epub.min.js";
const EPUBJS_SRI = "sha384-ZqmkDa/1AGF4SKdSmXgEG+3G+Gsb6yNqUSq2Mqp0jDf1GWk+UY5eNbEd7hgwiywI";

function loadScript(src: string, integrity?: string) {
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    if (integrity) {
      s.integrity = integrity;
      s.crossOrigin = "anonymous";
    }
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.body.appendChild(s);
  });
}

function themeFor(size: number, night: boolean) {
  return {
    body: {
      "font-family": "Georgia, serif",
      "font-size": `${size}%`,
      "line-height": "1.55",
      color: night ? "#f5f0e8" : "#1c1916",
      background: night ? "#1c1916" : "#fff"
    }
  };
}

// P162: outside Focus the book box fills the space between the tools and the fixed Previous/Next
// bar (CSS), so the book is sized to its box instead of 60% of the screen.
function boxHeight(host: HTMLElement) {
  return host.clientHeight > 0 ? host.clientHeight : Math.max(420, Math.floor(window.innerHeight * 0.6));
}

function applyTheme(rendition: EpubRendition | null, size: number, night: boolean) {
  if (!rendition) return;
  const theme = themeFor(size, night);
  rendition.themes.default(theme);
  rendition.themes.override("color", theme.body.color, true);
  rendition.themes.override("background", theme.body.background, true);
  rendition.themes.override("font-size", theme.body["font-size"], true);
}

// P168: true when CFI a is before CFI b in the book (epub.js's own comparer). False if unknown.
function cfiBefore(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return false;
  try {
    const C = window.ePub?.CFI;
    return C ? new C().compare(a, b) < 0 : false;
  } catch {
    return false;
  }
}

// P168: epub.js shows the screen before the one asked for when that screen starts mid-paragraph
// (display(start cfi) lands where the paragraph's line wraps). True when the screen now shown ends
// before `target`, so `target` is not on screen. Display only.
function landedBefore(rendition: EpubRendition, target: string | null | undefined) {
  if (!target) return false;
  try {
    return cfiBefore(rendition.currentLocation()?.end?.cfi, target);
  } catch {
    return false;
  }
}

function isRead(reward: RewardInfo) {
  return reward.scope === "any" || reward.mode === "read";
}

function readBase(reward: RewardInfo) {
  return Number(reward.pages_at_create ?? 0) || 0;
}

function goalLabel(reward: RewardInfo) {
  if (reward.criteria_type === "daily_streak") {
    const where = reward.scope === "any" ? " in any book" : "";
    return `Read ${countText(reward.pages, "page")} a day for ${countText(reward.days, "day")}${where}`;
  }
  if (reward.scope === "any") {
    return `Read ${pagesText(reward.pages ?? 0)} in any book`;
  }
  if (reward.criteria_type === "finish_book") return "Finish this book";
  if (reward.mode === "read") return `Read ${pagesText(Number(reward.pages))}`;
  return `Reach page ${reward.pages}`;
}

function targetOf(reward: RewardInfo, bookTotal: number) {
  if (reward.criteria_type === "daily_streak") return reward.days || 0;
  if (reward.criteria_type === "total_pages" && reward.pages) return reward.pages;
  return bookTotal || 0;
}

function streakNow(reward: RewardInfo, readDelta: number) {
  const perDay = reward.pages || 0;
  const already = (reward.todayPages ?? 0) >= perDay;
  const todayNow = (reward.todayPages ?? 0) + readDelta;
  const base = reward.streak ?? 0;
  if (already || perDay < 1) return base;
  return todayNow >= perDay ? base + 1 : base;
}

function daysUntil(due: string, today: string) {
  return Math.round(
    (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000
  );
}

function dueLabel(due: string | null, today: string, done: boolean) {
  if (!due) return "";
  const days = daysUntil(due, today);
  if (done) return `due ${due}`;
  if (days < 0) return `due ${due} · overdue`;
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow · 1 day left";
  return `due ${due} · ${days} days left`;
}

export default function Reader({
  childId,
  bookId,
  title,
  author,
  epubPath,
  startLocation,
  startCfi,
  initialTotal = 0,
  readThis,
  readAcross,
  todayPages = 0,
  dailyGoal = 0,
  streakBefore = 0,
  rewards,
  assignments,
  today
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const turnRef = useRef<(dir: "next" | "prev") => void>(() => {});
  const renditionRef = useRef<EpubRendition | null>(null);
  const bookRef = useRef<EpubBook | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // P183: set once the Kid Home link has saved and started the move to Kid Home.
  const leftRef = useRef(false);
  const [page, setPage] = useState(startLocation + 1);
  const viewRef = useRef(startLocation + 1);
  const lastCfiRef = useRef<string | null>(null);
  // P168 (display only): the spot the kid is reading from: the start of the screen they turned to,
  // or the saved spot this visit opened at. Re-fits (box height change, resize, Focus) re-land on it.
  // Unlike lastCfiRef it is not moved by a re-fit, so the start of a screen drawn at the old size
  // cannot pull the book one screen back.
  const anchorRef = useRef<string | null>(null);
  // P168 (display only): the end of the anchor's screen and the book size it was drawn at. epub.js
  // can report a screen's start as the start of a paragraph that began on the screen before, so
  // display(start) lands one screen early with the start still on screen. At the same size the
  // screen boundaries are the same, so the saved end tells the two screens apart.
  // P176: fs = the font size it was drawn at; a saved end from another font size is ignored.
  const anchorEndRef = useRef<{ cfi: string; end: string; w: number; h: number; fs?: number } | null>(null);
  // P176: the font size the book was last drawn at, to tell an A+/A- change from the first draw.
  const drawnSizeRef = useRef<number | null>(null);
  const shownCfiRef = useRef<string | null>(null);
  const lastLocRef = useRef(-1);
  const primedRef = useRef(false);
  // P157: CFIs of page turns the kid made before the book's locations were ready. Those turns used
  // to be ignored, so the distance they covered never earned reading-time allowance.
  const earlyTurnCfisRef = useRef<string[]>([]);
  const visitOpenCfiRef = useRef<string | null>(null);
  // P157: true once locations are ready and the opening spot is set. The status line says
  // "Loading pages…" until then, so kids know when turns start counting.
  const [pagesReady, setPagesReady] = useState(false);
  const movedRef = useRef(false);
  // P241: true once this tab turned a page since it was last shown (opened, or became visible again).
  // The saves that are not a page turn (leaving, hiding, closing, the credit tick) send the saved
  // spot only while it is true, so an old background tab can no longer put a stale spot back over a
  // newer one saved from another tab. A page turn's own save always sends its spot, as before.
  const turnedSinceShownRef = useRef(false);
  // P242: the saved spot (the cfi in this browser's shared "ll-pos" entry) this tab last wrote or read. The
  // entry is shared by every tab of the same browser, so a different value later means another tab has
  // moved on since; this tab then sends no spot except for its own page turns.
  const seenPosRef = useRef<string | null | undefined>(undefined);
  const dirRef = useRef<1 | -1>(1);
  const turningRef = useRef(false);
  const layoutUntilRef = useRef(0);
  const strayRestoreAtRef = useRef(0);
  const focusToggledRef = useRef(false);
  const pageRef = useRef(1);
  const turnsFwdRef = useRef(0);
  const locsFwdRef = useRef(0);
  // P168: back turns and locations moved back this visit (display only, for the Page re-estimate).
  const turnsBackRef = useRef(0);
  const locsBackRef = useRef(0);
  // P168: unrounded page number while paging back (display only), so a slow glide still moves.
  const backPageRef = useRef<number | null>(null);
  const splRef = useRef(3.2);
  const displaySplRef = useRef(3.2);
  const totalRef = useRef(1);
  const pendingDirRef = useRef<1 | -1 | 0>(0);
  const turnChainRef = useRef<Promise<void>>(Promise.resolve());
  const turnQueuedRef = useRef(0);
  const turnDoneRef = useRef<(() => void) | null>(null);
  const locTotalRef = useRef(0);
  const readMsRef = useRef(0);
  const sessionMsRef = useRef(0);
  const creditedMaxRef = useRef(startLocation);
  const furthestRef = useRef(startLocation);
  const sessionStartRef = useRef(startLocation);
  const visibleFromRef = useRef(0);
  const hintShownRef = useRef(false);
  const lastActivityRef = useRef(Date.now());
  // Reading time that may still be banked on the current screen. Only reaching a new furthest
  // location refills it, so sitting on one screen (or paging back and forth) stops earning.
  const allowanceMsRef = useRef(0);
  const newPagesRef = useRef(0);
  const budgetTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const creditRef = useRef<() => void>(() => {});
  const [hint, setHint] = useState(false);
  // P96: which of the "ahead" / "re-reading" hints applies. Set on the existing credit tick only.
  const [hintKind, setHintKind] = useState<HintKind>("");
  // P165: pages to go back for the far-ahead hint (null: not known, the hint keeps its old wording).
  const [hintBack, setHintBack] = useState<number | null>(null);
  // P165: the first reader page seen at each location since the last re-flow, so the far-ahead hint
  // can count pages back exactly. Display only; credit never reads it.
  const firstPageAtLocRef = useRef(new Map<number, number>());
  // P165: true when this book's screens per location was learned on an earlier visit.
  const splLearnedRef = useRef(false);
  const stallSinceRef = useRef(0);
  // P166: true once this visit has been far ahead, so the go-back count stays on screen while the
  // kid pages back. Display only; credit never reads it. Cleared when the book opens.
  const aheadVisitRef = useRef(false);
  // P168: the size the book was last laid out at, so a box height change can re-fit it.
  const fittedRef = useRef({ w: 0, h: 0 });
  // P168: one restore correction at a time (see fixLanding).
  const fixingRef = useRef(false);
  // P168: locsFwd value already saved to ll-spl this visit, so one measurement is blended once.
  const splSavedAtRef = useRef(0);
  const [, setTotal] = useState(0); // P548: only the setter is used; kept so updates re-render exactly as before
  // The page total is only shown once it rests on a measurement (see the relocated handler),
  // so the unmeasured first guess is never put on screen.
  const [, setTotalKnown] = useState(false); // P548: same as above
  const [locTotal, setLocTotal] = useState(0);
  const [status, setStatus] = useState("Loading book\u2026");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [items, setItems] = useState(rewards);
  const itemsRef = useRef(rewards);
  itemsRef.current = items;
  const [justUnlocked, setJustUnlocked] = useState<string[]>([]);
  // P601: focus moves to the celebration dialog when it opens, and back to the reader when it closes.
  const unlockDialogRef = useRef<HTMLDivElement>(null);
  const unlockReturnFocus = useRef<HTMLElement | null>(null);
  const celebrationOpen = justUnlocked.length > 0;
  useEffect(() => {
    if (!celebrationOpen) return;
    unlockReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    unlockDialogRef.current?.focus({ preventScroll: true });
    // P601: Escape closes the celebration even if focus has moved on. Capture phase runs before the
    // reader's own Escape handling, and the key is stopped so it only closes the celebration.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setJustUnlocked([]);
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      const back = unlockReturnFocus.current;
      unlockReturnFocus.current = null;
      if (back && back.isConnected) back.focus({ preventScroll: true });
    };
  }, [celebrationOpen]);
  // P589: display only. "Daily goal met!" celebration, shown at most once per kid per day.
  const [goalCheer, setGoalCheer] = useState<number | null>(null);
  // P593: remember that this visit already showed the card, even when localStorage is blocked.
  const goalCheerShownRef = useRef(false);
  // P168: a page goal finished during this visit. Its full count stays on screen until the next
  // page turn a few seconds later, then the Counted line says it moved on. Display only.
  const [goalDone, setGoalDone] = useState<{ target: number; at: number; face?: string } | null>(null);
  const goalDoneRef = useRef<{ target: number; at: number; face?: string } | null>(null);
  const [goalDoneThisVisit, setGoalDoneThisVisit] = useState(false);
  const [highest, setHighest] = useState(startLocation);
  // Current location, for the visible percent bar only. Does not affect credit or saves.
  const [atLoc, setAtLoc] = useState(startLocation);
  const [size, setSize] = useState(110);
  const [night, setNight] = useState(false);
  const [focus, setFocus] = useState(false);
  const maxRef = useRef(startLocation);
  const startRef = useRef({ location: startLocation, cfi: startCfi ?? null });
  const prefs = useRef({ size: 110, night: false });
  const router = useRouter();

  function applyUnlocks(unlocked: { id: string; face_value: string }[]) {
    if (!unlocked?.length) return;
    // P168: display only. Remember the finished page goal so the Counted line does not jump.
    const doneGoal = itemsRef.current.find(
      (item) => item.criteria_type === "total_pages" && item.status === "active" && Number(item.pages) > 0 && unlocked.some((u) => u.id === item.id)
    );
    if (doneGoal) {
      // P593: keep the reward name so the finished line can say "toward <reward>", as its wording describes.
      const d = { target: Number(doneGoal.pages), at: Date.now(), face: doneGoal.face_value };
      goalDoneRef.current = d;
      setGoalDone(d);
      setGoalDoneThisVisit(true);
    }
    setItems((prev) =>
      prev.map((item) =>
        unlocked.some((u) => u.id === item.id)
          ? { ...item, status: "unlocked" }
          : item
      )
    );
    setJustUnlocked(unlocked.map((u) => u.face_value));
  }

  useEffect(() => {
    const savedSize = Number(localStorage.getItem("litloot-font") ?? 110);
    const savedNight = localStorage.getItem("litloot-night") === "1";
    if (SIZES.includes(savedSize)) {
      prefs.current.size = savedSize;
      setSize(savedSize);
    }
    prefs.current.night = savedNight;
    setNight(savedNight);
  }, []);

  function enterFocus() {
    setFocus(true);
    try { void document.documentElement.requestFullscreen?.(); } catch { /* iOS Safari */ }
  }
  function exitFocus() {
    setFocus(false);
    if (document.fullscreenElement) {
      try { void document.exitFullscreen?.(); } catch { /* already exited */ }
    }
  }

  // P168: after a re-display that is not a page turn (Focus, resize, box re-fit), step forward until
  // `anchor` is on screen again: epub.js can land one screen early (mid-paragraph start) or further
  // back (a chapter's last screen). Each step happens inside the re-flow window, so the relocated
  // handler skips it: no page number change and no credit input changes. Display only.
  async function fixLanding(anchor: string | null | undefined) {
    const rendition = renditionRef.current;
    if (!rendition || !anchor || fixingRef.current) return;
    fixingRef.current = true;
    try {
      for (let i = 0; i < 12; i++) {
        if (turningRef.current || turnQueuedRef.current > 0) return;
        if (!landedBefore(rendition, anchor) && !shortOfSavedScreen(rendition, anchor)) return;
        layoutUntilRef.current = Math.max(layoutUntilRef.current, Date.now() + 1500);
        const before = rendition.currentLocation()?.start?.cfi;
        await rendition.next();
        const after = rendition.currentLocation()?.start?.cfi;
        if (!after || after === before || cfiBefore(anchor, after)) return;
      }
    } catch {
      /* keep the current screen */
    } finally {
      fixingRef.current = false;
    }
  }

  // P168: at the size the anchor's screen was drawn at, this screen starts at or before the anchor
  // and ends before that screen ended, so it is a screen before it.
  function shortOfSavedScreen(rendition: EpubRendition, anchor: string) {
    const a = anchorEndRef.current;
    if (!a || a.cfi !== anchor || a.w !== fittedRef.current.w || a.h !== fittedRef.current.h) return false;
    if ((a.fs ?? prefs.current.size) !== prefs.current.size) return false;
    try {
      const cl = rendition.currentLocation();
      const start = cl?.start?.cfi;
      // Two screens can report the same start (a paragraph that runs over both), so "not after".
      return !!start && !cfiBefore(anchor, start) && cfiBefore(cl?.end?.cfi, a.end);
    } catch {
      return false;
    }
  }

  // P242: the spot saved in this browser's shared entry for this book (null when none or unreadable).
  function readPosCfi(): string | null {
    try {
      const saved = JSON.parse(localStorage.getItem(`ll-pos:${childId || "parent"}:${bookId}`) || "null");
      return typeof saved?.cfi === "string" && saved.cfi ? saved.cfi : null;
    } catch {
      return null;
    }
  }

  // P242: true when another tab of this browser has saved a different spot than the one this tab last
  // wrote or read. Used only to hold back this tab's spot from saves that are not its own page turn.
  function otherTabMovedOn() {
    const seen = seenPosRef.current;
    if (seen === undefined) return false;
    const now = readPosCfi();
    return now !== null && now !== seen;
  }

  // P168: save this book's screens per location only after 8 measured locations, blended with the
  // value already saved, so a short visit cannot swing it (it only feeds the page number display).
  // On a chapter's last screen the end epub.js reports in the relocated event can name the screen
  // before (same start). When leaving, store the live end of the screen for the reopen check.
  function storeLiveEnd() {
    try {
      const rendition = renditionRef.current;
      const anchor = anchorRef.current;
      const liveEnd = rendition?.currentLocation()?.end?.cfi;
      if (!rendition || !anchor || !liveEnd || liveEnd === anchorEndRef.current?.end) return;
      if (rendition.currentLocation()?.start?.cfi !== anchor) return;
      const { w, h } = fittedRef.current;
      const fs = prefs.current.size;
      anchorEndRef.current = { cfi: anchor, end: liveEnd, w, h, fs };
      const key = `ll-pos:${childId || "parent"}:${bookId}`;
      const prev = JSON.parse(localStorage.getItem(key) || "null");
      if (prev?.cfi === anchor) localStorage.setItem(key, JSON.stringify({ ...prev, end: liveEnd, w, h, fs }));
    } catch { /* private mode */ }
  }

  function storeSpl() {
    storeLiveEnd();
    const n = locsFwdRef.current;
    if (n < 8 || n === splSavedAtRef.current) return;
    splSavedAtRef.current = n;
    const key = `ll-spl:${childId || "parent"}:${bookId}`;
    try {
      const old = Number(localStorage.getItem(key));
      const v = Number.isFinite(old) && old > 0.5 && old < 20 ? (old + splRef.current) / 2 : splRef.current;
      localStorage.setItem(key, String(v));
    } catch { /* private mode */ }
  }

  // P548 (lint only, no behavior change): the effects below take these helpers and props from this ref at the
  // moment they run. The layout effect refreshes it on every commit before any effect of that commit runs, so
  // each effect gets the same values from its own render that it used to capture directly.
  const renderValuesRef = useRef({ fixLanding, readPosCfi, otherTabMovedOn, storeLiveEnd, storeSpl, title, author });
  useLayoutEffect(() => {
    renderValuesRef.current = { fixLanding, readPosCfi, otherTabMovedOn, storeLiveEnd, storeSpl, title, author };
  });

  useEffect(() => {
    function onFullscreen() {
      if (!document.fullscreenElement) setFocus(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        // Leave fullscreen too, the same as the Exit focus button. Otherwise the page leaves
        // Focus while the browser stays fullscreen, and the reader is sized for the wrong window.
        setFocus(false);
        if (document.fullscreenElement) {
          try { void document.exitFullscreen?.(); } catch { /* already exited */ }
        }
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || target?.isContentEditable) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        turnRef.current("next");
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        turnRef.current("prev");
      }
    }
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      document.removeEventListener("keydown", onKey);
      if (document.fullscreenElement) {
        try { void document.exitFullscreen?.(); } catch { /* already exited */ }
      }
    };
  }, []);

  useEffect(() => {
    const { fixLanding } = renderValuesRef.current;
    let cancelled = false;
    let lastWidth = 0;
    let restoreTimer: number | undefined;
    if (focusToggledRef.current) {
      layoutUntilRef.current = Date.now() + 1500;
      restoreTimer = window.setTimeout(() => {
        const rendition = renditionRef.current;
        const anchor = anchorRef.current ?? lastCfiRef.current;
        if (cancelled || !rendition || !anchor) return;
        try { void rendition.display(anchor).then(() => fixLanding(anchor)); } catch { /* invalid cfi */ }
      }, 1100);
    }
    focusToggledRef.current = true;
    function fit() {
      const host = hostRef.current;
      const rendition = renditionRef.current;
      if (!host || !rendition) return;
      const cfi = anchorRef.current ?? lastCfiRef.current ?? rendition.currentLocation()?.start?.cfi;
      const stage = host.parentElement;
      const h = focus
        ? (stage?.clientHeight || Math.max(420, Math.floor(window.innerHeight * 0.6)))
        : boxHeight(host);
      if (focus) host.style.height = `${h}px`;
      // A re-flow can land well after Focus was switched (a slow fullscreen change). Its page
      // reports are not reading, so skip them from now, not only from the moment of the switch.
      layoutUntilRef.current = Math.max(layoutUntilRef.current, Date.now() + 1500);
      rendition.resize(host.clientWidth, h);
      fittedRef.current = { w: host.clientWidth, h };
      if (!focus) lastWidth = host.clientWidth;
      if (cfi) {
        try { void rendition.display(cfi).then(() => fixLanding(cfi)); } catch { /* invalid cfi */ }
      }
    }
    const frame = requestAnimationFrame(() => {
      requestAnimationFrame(() => { if (!cancelled) fit(); });
    });
    function onResize() { fit(); }
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    // After Exit focus, the overlay may still be closing, so re-measure once.
    let settled = false;
    let settleTimer: number | undefined;
    let hardStop: number | undefined;
    const settleFrames: number[] = [];
    function remeasure() {
      if (cancelled || settled) return;
      settled = true;
      document.removeEventListener("fullscreenchange", onFullscreen);
      if (settleTimer) clearTimeout(settleTimer);
      if (hardStop) clearTimeout(hardStop);
      const a = requestAnimationFrame(() => {
        const b = requestAnimationFrame(() => {
          if (cancelled) return;
          const host = hostRef.current;
          const rendition = renditionRef.current;
          // Only after fit() has sized the book in this run. On first load this timer can fire
          // while epub.js is still starting, and resizing then throws inside epub.min.js.
          if (!host || !rendition || !lastWidth) return;
          const w = host.clientWidth;
          if (Math.abs(w - lastWidth) >= 2) {
            const h = boxHeight(host);
            layoutUntilRef.current = Math.max(layoutUntilRef.current, Date.now() + 1500);
            rendition.resize(w, h);
            fittedRef.current = { w, h };
            lastWidth = w;
          }
        });
        settleFrames.push(b);
      });
      settleFrames.push(a);
    }
    function onFullscreen() {
      if (!document.fullscreenElement) remeasure();
    }
    // P168: outside Focus the book box changes height when the rows above it change ("Loading
    // pages…" becoming the page line, the reward line, the progress panel). Re-fit the book to the
    // box so no blank band is left and no lines are cut off. The re-flow window keeps these reports
    // from moving the page number or any credit input.
    let observer: ResizeObserver | undefined;
    let refitTimer: number | undefined;
    if (!focus && typeof ResizeObserver !== "undefined" && hostRef.current) {
      const refit = () => {
          if (cancelled) return;
          const host = hostRef.current;
          const rendition = renditionRef.current;
          if (!host || !rendition || !fittedRef.current.w) return;
          // Let a page turn (or the opening Next) finish first, so the re-fit lands on its screen.
          if (turningRef.current || turnQueuedRef.current > 0) {
            refitTimer = window.setTimeout(refit, 120);
            return;
          }
          const w = host.clientWidth;
          const h = boxHeight(host);
          // Any height change re-fits: one pixel is enough to move a line to another screen, which
          // made a reopen show the screen before the one the kid left (the kid's first line at the
          // bottom). Width keeps a 2 px tolerance.
          if (Math.abs(w - fittedRef.current.w) < 2 && h === fittedRef.current.h) return;
          const cfi = anchorRef.current ?? lastCfiRef.current ?? rendition.currentLocation()?.start?.cfi;
          layoutUntilRef.current = Math.max(layoutUntilRef.current, Date.now() + 1500);
          rendition.resize(w, h);
          fittedRef.current = { w, h };
          lastWidth = w;
          if (cfi) {
            try { void rendition.display(cfi).then(() => fixLanding(cfi)); } catch { /* invalid cfi */ }
          }
      };
      observer = new ResizeObserver(() => {
        if (refitTimer) clearTimeout(refitTimer);
        refitTimer = window.setTimeout(refit, 120);
      });
      observer.observe(hostRef.current);
    }
    if (!focus) {
      document.addEventListener("fullscreenchange", onFullscreen);
      settleTimer = window.setTimeout(remeasure, 300);
      hardStop = window.setTimeout(() => { settled = true; }, 1000);
    }
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      settleFrames.forEach((id) => cancelAnimationFrame(id));
      if (restoreTimer) clearTimeout(restoreTimer);
      observer?.disconnect();
      if (refitTimer) clearTimeout(refitTimer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      if (settleTimer) clearTimeout(settleTimer);
      if (hardStop) clearTimeout(hardStop);
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, [focus]);

  useEffect(() => {
    const { fixLanding } = renderValuesRef.current;
    prefs.current = { size, night };
    const rendition = renditionRef.current;
    // P176 (display only): epub.js keeps the screen's place in the chapter when the font size
    // changes, so the text under it moves (smaller text: onto unread text). Put the screen back on
    // the text the kid was reading. The re-flow window keeps these reports out of the page number
    // and every credit input, the same as a Focus or resize re-fit.
    const resized = !!rendition && drawnSizeRef.current !== null && drawnSizeRef.current !== size;
    const anchor = resized ? anchorRef.current ?? lastCfiRef.current : null;
    if (resized) layoutUntilRef.current = Math.max(layoutUntilRef.current, Date.now() + 1500);
    applyTheme(rendition, size, night);
    if (rendition) drawnSizeRef.current = size;
    let fontTimer: number | undefined;
    if (rendition && anchor) {
      const back = () => {
        if (renditionRef.current !== rendition) return;
        // Let a page turn in progress finish first; it moves the anchor itself.
        if (turningRef.current || turnQueuedRef.current > 0) return;
        layoutUntilRef.current = Math.max(layoutUntilRef.current, Date.now() + 1500);
        try { void rendition.display(anchor).then(() => fixLanding(anchor)); } catch { /* invalid cfi */ }
      };
      fontTimer = window.setTimeout(back, 0);
    }
    localStorage.setItem("litloot-font", String(size));
    localStorage.setItem("litloot-night", night ? "1" : "0");
    document.body.classList.toggle("night", night);
    return () => {
      if (fontTimer) clearTimeout(fontTimer);
      document.body.classList.remove("night");
    };
  }, [size, night]);

  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(false), 6000);
    return () => clearTimeout(timer);
  }, [hint]);

  useEffect(() => {
    const { readPosCfi, otherTabMovedOn, title, author } = renderValuesRef.current;
    const startLocationAtOpen = startRef.current.location;
    const startCfiAtOpen = startRef.current.cfi;
    let cancelled = false;

    async function boot() {
      try {
        const stored = Number(localStorage.getItem(`ll-spl:${childId || "parent"}:${bookId}`));
        if (Number.isFinite(stored) && stored > 0.5 && stored < 20) {
          splRef.current = stored;
          splLearnedRef.current = true;
          setTotalKnown(true);
        }
        displaySplRef.current = splRef.current;
        await loadScript(JSZIP_URL, JSZIP_SRI);
        await loadScript(EPUBJS_URL, EPUBJS_SRI);
        if (cancelled || !hostRef.current || !window.ePub) return;

        let res = await fetch(epubPath);
        if (!res.ok) {
          res = await fetch(epubPath, { cache: "reload" });
        }
        // Local classics fall back to the Gutenberg proxy
        if (!res.ok && epubPath.startsWith("/books/")) {
          const slug = epubPath.split("/").pop()?.replace(".epub", "") ?? "";
          const map: Record<string, number> = { alice: 11, oz: 55, peterpan: 16 };
          const id = map[slug];
          if (id) {
            const proxy = `/api/epub?url=${encodeURIComponent(`https://www.gutenberg.org/cache/epub/${id}/pg${id}.epub`)}`;
            res = await fetch(proxy);
          }
        }
        if (!res.ok) throw new Error(`Could not download the book (${res.status})`);
        let buffer = await res.arrayBuffer();
        // Basic EPUB check (ZIP starts with PK)
        if (buffer.byteLength < 4 || new Uint8Array(buffer)[0] !== 0x50) {
          throw new Error("Downloaded file is not a valid book");
        }
        if (cancelled || !hostRef.current) return;

        // Inject a LitLoot title page as the first page of the book
        const JSZip = (window as unknown as { JSZip?: JSZipStatic }).JSZip;
        // Set when the file is not a readable zip. epub.js uses the same JSZip, so it would hang on
        // it too: a cut-off download or a damaged file should fail at once with a clear message.
        let zipDamaged = false;
        // Set when the zip unpacks far larger than any real book (a zip bomb). Same limits as
        // book-locations.ts: 100 MB in all, or 10 MB in one page file. Sizes come from the zip
        // directory, so nothing is unpacked to check them.
        let bookTooBig = false;
        if (JSZip) {
          try {
            const zip = await JSZip.loadAsync(buffer).catch((e: unknown) => {
              zipDamaged = true;
              throw e;
            });
            let unpacked = 0;
            for (const [entryName, entry] of Object.entries(zip.files)) {
              const size = (entry as ZipEntry)._data?.uncompressedSize ?? 0;
              unpacked += size;
              if (size > 10 * 1024 * 1024 && /\.(x?html?)$/i.test(entryName)) bookTooBig = true;
            }
            if (unpacked > 100 * 1024 * 1024) bookTooBig = true;
            if (bookTooBig) throw new Error("too large");
            // Escape the title and author for the XHTML title page. A raw "&" or "<" (for example
            // "Romance & Adventure") makes the page invalid XHTML or lets markup through. Numeric
            // character references are built from char codes so this file never holds entity text.
            const esc = (s: string) =>
              String(s ?? "").replace(/[&<>"']/g, (c) => String.fromCharCode(38) + "#" + c.charCodeAt(0) + ";");
            const titleHtml = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body { display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; font-family: Georgia, serif; text-align: center; }
  h1 { font-size: 2rem; margin: 0 0 0.5rem; }
  p { font-size: 1.1rem; color: inherit; margin: 0; }
</style></head>
<body>
  <div>
    <h1>${esc(title)}</h1>
    <p>by ${esc(author)}</p>
  </div>
</body></html>`;
            // Find the OPF and put title.html next to it
            const opfName = Object.keys(zip.files).find((n) => n.endsWith(".opf"));
            if (opfName) {
              const dir = opfName.includes("/") ? opfName.slice(0, opfName.lastIndexOf("/") + 1) : "";
              const titlePath = dir + "litloot-title.html";
              zip.file(titlePath, titleHtml);
              let opf = await zip.file(opfName)!.async("string");
              if (!opf.includes('id="litloot-title"')) {
                // Drop a final spine file that holds only the Project Gutenberg license. The content
                // hook removes #pg-footer, so that file would render as a blank last page.
                try {
                  const refs = Array.from(opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"[^>]*>/g)) as RegExpMatchArray[];
                  const lastRef = refs[refs.length - 1];
                  if (refs.length > 2 && lastRef) {
                    const lastId = lastRef[1];
                    const itemTag = Array.from(opf.matchAll(/<item\b[^>]*>/g))
                      .map((m) => (m as RegExpMatchArray)[0])
                      .find((t) => t.includes(`id="${lastId}"`));
                    const href = itemTag?.match(/href="([^"]+)"/)?.[1];
                    const file = href ? zip.file(dir + decodeURIComponent(href)) : null;
                    if (file) {
                      const html: string = await file.async("string");
                      const bodyAt = html.search(/<body\b/i);
                      const text = (bodyAt >= 0 ? html.slice(bodyAt) : html)
                        .replace(/<[^>]*>/g, " ")
                        .replace(/\s+/g, " ");
                      const marker = text.search(/\*\*\*\s*END OF TH(E|IS) PROJECT GUTENBERG/i);
                      if (html.includes('id="pg-footer"') && marker >= 0 && marker < 200) {
                        opf = opf.replace(lastRef[0], "");
                      }
                    }
                  }
                } catch {
                  // Keep the spine as it is
                }
                // Remove the Project Gutenberg license header and footer from the book files themselves,
                // so epub.js does not count them as pages a kid can never reach. book-locations.ts
                // skips the same text when it counts the book on the server.
                try {
                  const names = Object.keys(zip.files).filter((n) => /\.(x?html?)$/i.test(n));
                  for (const name of names) {
                    const f = zip.file(name);
                    if (!f) continue;
                    const src: string = await f.async("string");
                    if (!src.includes('id="pg-header"') && !src.includes('id="pg-footer"')) continue;
                    const doc = new DOMParser().parseFromString(src, "application/xhtml+xml");
                    if (doc.getElementsByTagName("parsererror").length) continue;
                    doc.querySelectorAll("#pg-header, #pg-footer").forEach((el) => el.remove());
                    zip.file(name, new XMLSerializer().serializeToString(doc));
                  }
                } catch {
                  // Keep the files as they are
                }
                // Add the title page only when both the manifest and the spine can take it. A spine
                // entry with no manifest item makes epub.js stall, so skip the title page instead.
                if (/<\/manifest>/.test(opf) && /<spine[^>]*>/.test(opf)) {
                  opf = opf.replace(
                    /<\/manifest>/,
                    '  <item id="litloot-title" href="litloot-title.html" media-type="application/xhtml+xml"/>\n</manifest>'
                  );
                  opf = opf.replace(
                    /<spine[^>]*>/,
                    (m: string) => m + '\n    <itemref idref="litloot-title"/>'
                  );
                }
                zip.file(opfName, opf);
              }
            }
            const newBuffer = await zip.generateAsync({ type: "arraybuffer" });
            buffer = newBuffer as ArrayBuffer;
          } catch {
            // If injection fails, open the original book
          }
        }


        if (zipDamaged) throw new Error("the book file is damaged or incomplete");
        if (bookTooBig) throw new Error("this book file is too large to open");

        const book = window.ePub(buffer);
        bookRef.current = book;
        // For some damaged books (no spine, a bad link, a wrong file name) epub.js never finishes
        // or fails, and the reader sat on "Loading pages" forever. Opening a book only reads the
        // file already downloaded, so 20 s is far longer than any real book needs.
        let readyTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            book.ready,
            new Promise<never>((_, reject) => {
              readyTimer = setTimeout(() => {
                if (!cancelled) reject(new Error("the book file is damaged or incomplete"));
              }, 20000);
            })
          ]);
        } finally {
          clearTimeout(readyTimer);
        }
        if (cancelled || !hostRef.current) return;

        const w = hostRef.current.clientWidth || 720;
        const h = boxHeight(hostRef.current);

        hostRef.current.replaceChildren();
        const rendition = book.renderTo(hostRef.current, {
          width: w,
          height: h,
          flow: "paginated",
          spread: "none",
          allowScriptedContent: false
        });
        renditionRef.current = rendition;
        fittedRef.current = { w, h };
        applyTheme(rendition, prefs.current.size, prefs.current.night);
        drawnSizeRef.current = prefs.current.size;

        // Strip Project Gutenberg license header and footer from display
        rendition.hooks.content.register((contents) => {
          const doc = contents.document;
          if (!doc) return;
          // Hide, don't remove: removing nodes shifts every position (CFI) after them, so the
          // reader could not tell how far a kid had read in that file and credit stalled.
          doc.querySelectorAll("#pg-header, #pg-footer, .pg-boilerplate, .pgheader").forEach((el) => {
            (el as HTMLElement).style.setProperty("display", "none", "important");
          });
          // Swipe inside the iframe (touches here do not reach the outer stage)
          let sx = 0, sy = 0;
          doc.addEventListener("touchstart", (ev: TouchEvent) => {
            const t = ev.changedTouches[0];
            if (!t) return;
            sx = t.clientX;
            sy = t.clientY;
          }, { passive: true });
          doc.addEventListener("touchend", (ev: TouchEvent) => {
            const t = ev.changedTouches[0];
            if (!t) return;
            const dx = t.clientX - sx;
            const dy = t.clientY - sy;
            if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
            turnRef.current(dx < 0 ? "next" : "prev");
          }, { passive: true });
          doc.addEventListener("keydown", (ev: KeyboardEvent) => {
            if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
            if (ev.key === "ArrowRight") {
              ev.preventDefault();
              turnRef.current("next");
            } else if (ev.key === "ArrowLeft") {
              ev.preventDefault();
              turnRef.current("prev");
            }
          });

          // Disable internal links so chapter jumps don't break the reader
          doc.querySelectorAll("a").forEach((a) => {
            a.removeAttribute("href");
            a.style.pointerEvents = "none";
            a.style.color = "inherit";
            a.style.textDecoration = "none";
          });

          // Drop short license markers and PG cross-edition notices.
          // Length guard prevents matching a large parent that merely contains a notice.
          doc.querySelectorAll("div, p, section, h4, table").forEach((el) => {
            const t = (el.textContent || "").trim();
            if (t.length > 600) return;
            if (
              /\*\*\*\s*(START|END)\s+OF\s+THE\s+PROJECT\s+GUTENBERG/i.test(t) ||
              /^The Project Gutenberg eBook of/i.test(t) ||
              /THE FULL PROJECT GUTENBERG.{0,10}LICENSE/i.test(t) ||
              /There are several editions of this ebook in the Project Gutenberg/i.test(t) ||
              /ILLUSTRATED EDITION OF THIS TITLE/i.test(t) ||
              /may be viewed at ebook/i.test(t) ||
              /Click on any of the filenumbers/i.test(t) ||
              /Cover of .*First Edition/i.test(t) ||
              /Title Page of .*First Edition/i.test(t)
            ) {
              (el as HTMLElement).style.setProperty("display", "none", "important");
            }
          });
          return new Promise<void>((resolve) => {
            const imgs = Array.from(doc.images);
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(finish, 3000);
            const waiting = imgs.filter((img) => !img.complete);
            if (waiting.length === 0) {
              finish();
              return;
            }
            let left = waiting.length;
            const one = () => {
              left -= 1;
              if (left <= 0) finish();
            };
            waiting.forEach((img) => {
              img.addEventListener("load", one, { once: true });
              img.addEventListener("error", one, { once: true });
            });
          });
        });

        try {
          await rendition.display(startCfiAtOpen ?? undefined);
        } catch {
          await rendition.display();
        }
        if (cancelled) return;
        setStatus("");
        // P157: the spot this visit opened at, before the kid could turn a page.
        visitOpenCfiRef.current = rendition.currentLocation()?.start?.cfi ?? startCfiAtOpen ?? null;

        rendition.on("relocated", (loc: { start?: { cfi?: string }; end?: { cfi?: string }; atEnd?: boolean; atStart?: boolean }) => {
          const cfi = loc?.start?.cfi;
          // A turn is finished once its location has been reported, even when the page did not
          // change (Previous on the first page), so the next queued turn can start at once.
          turnDoneRef.current?.();
          if (!cfi || !bookRef.current) return;
          // The page epub.js reported last time. Re-flows skipped below (Focus on/off) still move
          // the text without updating lastCfiRef, so a repeat is judged against this page instead.
          const prevShown = shownCfiRef.current;
          shownCfiRef.current = cfi;
          if (!primedRef.current) {
            // P157: keep the stops of user page turns made while locations load. Only runTurn sets
            // turningRef, so the opening display and re-flows are not recorded.
            if (turningRef.current) earlyTurnCfisRef.current.push(cfi);
            return;
          }
          if (cfi === prevShown) return;
          // Focus on/off re-flows the page. Those relocations are not reading.
          if (!turningRef.current && Date.now() < layoutUntilRef.current) return;
          // P252: the text moved more than 3 locations with no page turn and no re-flow of ours (something
          // scrolled epub.js's own container: an automation click on the book frame, find-in-page, focus moving into
          // the frame). That is not reading. Put the kid back on the screen they were on instead of showing and
          // saving the new spot (which also turned their furthest page into "re-reading" until they reopened).
          if (!turningRef.current && lastCfiRef.current && cfi !== lastCfiRef.current) {
            const jumped = bookRef.current.locations.locationFromCfi(cfi);
            if (Number.isFinite(jumped) && Math.abs(jumped - lastLocRef.current) > 3 && Date.now() - strayRestoreAtRef.current > 3000) {
              strayRestoreAtRef.current = Date.now();
              layoutUntilRef.current = Date.now() + 1500;
              shownCfiRef.current = lastCfiRef.current;
              void rendition.display(lastCfiRef.current);
              return;
            }
          }
          movedRef.current = true;
          if (turningRef.current) turnedSinceShownRef.current = true;
          // P242: a relocation this tab did not cause (a re-flow report, a link in the book) while another tab of
          // this browser has saved a different spot: this tab's report is old news. It keeps its own screen
          // but writes no saved spot, local or server. A page turn always saves its spot, as before.
          const holdSpot = !turningRef.current && otherTabMovedOn();
          const idx = bookRef.current.locations.locationFromCfi(cfi);
          const at = Number.isFinite(idx) ? Math.max(0, idx) : 0;
          const length = bookRef.current.locations.length() || 1;
          let pageNow: number;
          if (turningRef.current) {
            if (dirRef.current === 1) {
              turnsFwdRef.current += 1;
              locsFwdRef.current += Math.max(0, at - lastLocRef.current);
              if (locsFwdRef.current >= 2) splRef.current = turnsFwdRef.current / locsFwdRef.current;
            } else {
              turnsBackRef.current += 1;
              locsBackRef.current += Math.max(0, lastLocRef.current - at);
            }
            pageNow = pageRef.current + dirRef.current;
            // P168: display only. Paging back from a page number that was estimated too low (opened
            // on a new device, no saved page) used to stick at "Page 1" for many screens. Paging back
            // now never raises the number: when the screens still before this one (estimated from the
            // location) outnumber the pages left to count down, the number glides down in smaller
            // steps so it reaches 1 at the book's real first screen instead of too early.
            if (dirRef.current === -1 && !loc?.atStart) {
              const spl = locsBackRef.current >= 2 ? turnsBackRef.current / locsBackRef.current
                : locsFwdRef.current >= 2 || splLearnedRef.current ? splRef.current : displaySplRef.current;
              const left = Math.max(1, Math.round(at * spl));
              const cur = backPageRef.current ?? pageRef.current;
              const f = Math.max(cur - 1, 1 + ((cur - 1) * left) / (left + 1));
              backPageRef.current = f;
              pageNow = Math.min(pageRef.current, Math.max(2, Math.ceil(f - 1e-9)));
            }
            // P168: a finished goal's count stays until a turn at least 3 s later.
            if (goalDoneRef.current && Date.now() - goalDoneRef.current.at >= 3000) {
              goalDoneRef.current = null;
              setGoalDone(null);
            }
          } else {
            // Not a page turn (a re-flow or resize). Keep the number the reader saw and move it
            // only by how far the text moved, the same rule boot uses when it restores a position.
            pageNow = pageRef.current + Math.round((at - lastLocRef.current) * displaySplRef.current);
            // P165: pages per location changed, so the recorded first pages no longer line up.
            firstPageAtLocRef.current.clear();
          }
          // Until epub.js says this is the book's real last screen, keep the total at least one
          // above the page, so it never reads "13 of 13" and then grows to "14 of 14".
          let visualTotal = Math.max(totalRef.current, loc?.atEnd ? pageNow : pageNow + 1);
          // Let the total follow this session's measured screens per location when it is clearly
          // off, in damped steps so a noisy estimate cannot make it bounce, and snap it on the
          // book's real last screen (epub.js atEnd), so it can't stay inflated.
          if (turningRef.current && dirRef.current === 1) {
            if (loc?.atEnd) {
              visualTotal = pageNow;
            } else if (at < length - 1 && locsFwdRef.current >= 3) {
              const est = pageNow + Math.round((length - 1 - at) * splRef.current);
              if (Math.abs(est - totalRef.current) > Math.max(3, totalRef.current * 0.2)) {
                // A total far above the estimate (the unmeasured guess) drops to it at once; after
                // that each correction moves only halfway.
                const target = totalRef.current > est * 1.5 ? est : Math.round((totalRef.current + est) / 2);
                visualTotal = Math.max(pageNow + 1, target);
              }
            }
          }
          if (visualTotal !== totalRef.current) {
            totalRef.current = visualTotal;
            setTotal(visualTotal);
          }
          // Show the total once 3 locations have been measured, when a turn lands on the real last
          // screen, or (set in boot) when this book already has a learned screens-per-location.
          if (locsFwdRef.current >= 3 || (turningRef.current && dirRef.current === 1 && loc?.atEnd)) setTotalKnown(true);
          // P168: display only. The book's first screen is always Page 1.
          if (loc?.atStart) pageNow = 1;
          if (!(turningRef.current && dirRef.current === -1) || loc?.atStart) backPageRef.current = null;
          pageNow = Math.max(1, Math.min(visualTotal, pageNow));
          pageRef.current = pageNow;
          viewRef.current = pageNow;
          setPage(pageNow);
          // P165: display only (the far-ahead hint's page count).
          const firstSeenPage = firstPageAtLocRef.current.get(at);
          if (firstSeenPage === undefined || pageNow < firstSeenPage) firstPageAtLocRef.current.set(at, pageNow);
          lastCfiRef.current = cfi;
          anchorRef.current = cfi;
          const endCfi = loc?.end?.cfi;
          const { w: fw, h: fh } = fittedRef.current;
          const fs = prefs.current.size;
          anchorEndRef.current = endCfi ? { cfi, end: endCfi, w: fw, h: fh, fs } : null;
          lastLocRef.current = at;
          setAtLoc(at);
          if (!holdSpot) {
            try {
              localStorage.setItem(`ll-pos:${childId || "parent"}:${bookId}`, JSON.stringify({ cfi, loc: at, page: pageRef.current, total: totalRef.current, end: endCfi, w: fw, h: fh, fs }));
              seenPosRef.current = cfi;
            } catch { /* private mode */ }
          }
          turningRef.current = false;
          dirRef.current = 1;
          if (at > furthestRef.current) {
            // 60 s of reading time for each new location this turn reached (a refill, not a sum).
            allowanceMsRef.current = Math.max(allowanceMsRef.current, 60000 * (at - furthestRef.current));
            furthestRef.current = at;
            newPagesRef.current = furthestRef.current - sessionStartRef.current;
          }
          lastActivityRef.current = Date.now();
          if (childId && saveTimer.current) clearTimeout(saveTimer.current);
          if (childId) {
            saveTimer.current = setTimeout(() => {
              void saveProgress({
                childId,
                bookId,
                maxLocation: creditedMaxRef.current,
                totalLocations: bookRef.current?.locations.length() || 1,
                currentCfi: holdSpot ? undefined : cfi
              }).then((unlocked) => applyUnlocks(unlocked ?? []));
            }, 400);
            creditRef.current();
          }
        });

        try {
          await book.locations.generate(1600);
          if (cancelled) return;
          const length = book.locations.length() || 1;
          locTotalRef.current = length;
          setLocTotal(length);
          // P157: where this visit opened, before any turn. Turns made while locations loaded are
          // measured from here.
          const locOf = (c: string | null | undefined) => {
            if (!c) return NaN;
            const i = book.locations.locationFromCfi(c);
            return Number.isFinite(i) ? Math.max(0, i) : NaN;
          };
          const openShown = visitOpenCfiRef.current ?? startCfiAtOpen ?? null;
          const openShownIdx = locOf(openShown);
          const openIdx = Number.isFinite(openShownIdx) ? openShownIdx : startLocationAtOpen;
          const earlyTurns = earlyTurnCfisRef.current.length > 0;
          // P177 (display only): this device's saved spot wins only when it is at or ahead of the
          // spot saved on the server. A spot left here before the kid read further on another
          // device is older, so the book opens at the server's spot instead.
          const localSpot = (): string | null => {
            try {
              const savedPos = JSON.parse(localStorage.getItem(`ll-pos:${childId || "parent"}:${bookId}`) || "null");
              const c = typeof savedPos?.cfi === "string" && savedPos.cfi ? savedPos.cfi : null;
              if (c && startCfiAtOpen && cfiBefore(c, startCfiAtOpen)) return null;
              return c;
            } catch {
              return null;
            }
          };
          // P157: if the kid turned pages while locations loaded, keep the spot they reached instead
          // of jumping back to the saved position from an earlier visit.
          if (!earlyTurns) {
            if (startCfiAtOpen) {
              try { await rendition.display(startCfiAtOpen); } catch { /* keep current spot */ }
            }
            const local = localSpot();
            if (local) {
              try { await rendition.display(local); } catch { /* fall back to current spot */ }
            }
          }
          // P168: the spot this visit meant to open at. When epub.js lands one screen early (a screen that
          // starts mid-paragraph), the kid saw an already-read screen and had to tap Next once. That tap
          // is now made for them right after loading (see below), through the normal turn path, so
          // credit, saves and the far-ahead window are exactly what the kid's own tap produced.
          let restoreTarget: string | null = null;
          if (!earlyTurns) {
            restoreTarget = localSpot() ?? startCfiAtOpen ?? null;
          }
          anchorEndRef.current = null;
          try {
            const sp = JSON.parse(localStorage.getItem(`ll-pos:${childId || "parent"}:${bookId}`) || "null");
            if (restoreTarget && sp?.cfi === restoreTarget && typeof sp.end === "string" && Number.isFinite(sp.w) && Number.isFinite(sp.h)) {
              anchorEndRef.current = { cfi: restoreTarget, end: sp.end, w: sp.w, h: sp.h, fs: Number.isFinite(sp.fs) ? sp.fs : undefined };
            }
          } catch { /* private mode */ }
          const landedEarly = !!restoreTarget
            && (landedBefore(rendition, restoreTarget) || shortOfSavedScreen(rendition, restoreTarget));
          const shown = rendition.currentLocation()?.start?.cfi
            ?? startCfiAtOpen
            ?? null;
          const fromCfi = shown ? book.locations.locationFromCfi(shown) : startLocationAtOpen;
          const resumeIdx = Number.isFinite(fromCfi) ? Math.max(0, fromCfi) : startLocationAtOpen;
          // P157: turns made while locations loaded happened during this visit, so the far-ahead
          // window is still measured from where the visit opened, not from where those turns landed.
          sessionStartRef.current = earlyTurns ? Math.min(openIdx, resumeIdx) : resumeIdx;
          furthestRef.current = Math.max(startLocationAtOpen, resumeIdx);
          if (earlyTurns) {
            // P157: the furthest spot reached by turns during loading, this visit only.
            let earlyFurthest = openIdx;
            for (const c of earlyTurnCfisRef.current) {
              const i = locOf(c);
              if (Number.isFinite(i) && i > earlyFurthest) earlyFurthest = i;
            }
            if (resumeIdx > earlyFurthest) earlyFurthest = resumeIdx;
            if (earlyFurthest > furthestRef.current) furthestRef.current = earlyFurthest;
            if (earlyFurthest > openIdx) {
              // 60 s of reading time per new location, the same refill a turn after loading gives.
              allowanceMsRef.current = Math.max(allowanceMsRef.current, 60000 * (earlyFurthest - openIdx));
            }
            movedRef.current = true;
            turnedSinceShownRef.current = true;
          }
          creditedMaxRef.current = startLocationAtOpen;
          newPagesRef.current = 0;
          aheadVisitRef.current = false;
          lastCfiRef.current = shown;
          // P168: re-fits after opening (the box shrinks once "Loading pages…" becomes the page line)
          // must land on the spot the kid left, not on the start of the screen drawn at the old size.
          anchorRef.current = restoreTarget ?? shown;
          lastLocRef.current = resumeIdx;
          setAtLoc(resumeIdx);
          let seed = Math.max(1, Math.round(resumeIdx * displaySplRef.current));
          let restored = false;
          try {
            const saved = JSON.parse(localStorage.getItem(`ll-pos:${childId || "parent"}:${bookId}`) || "null");
            if (saved && Number.isFinite(saved.page) && Number.isFinite(saved.total)) {
              const storedLoc = Number.isFinite(saved.loc)
                ? saved.loc
                : (saved.cfi ? book.locations.locationFromCfi(saved.cfi) : NaN);
              // P168: same spot as last time: show the page number the kid left on, never rescaled.
              let sameSpot = false;
              if (Number.isFinite(storedLoc) && Math.abs(resumeIdx - storedLoc) <= 1) {
                seed = Math.max(1, saved.page);
                sameSpot = true;
              } else if (Number.isFinite(storedLoc)) {
                seed = Math.max(1, Math.round(saved.page + (resumeIdx - storedLoc) * displaySplRef.current));
              } else {
                seed = Math.max(1, saved.page);
              }
              const est = Math.max(1, Math.round(length * displaySplRef.current));
              const learned = localStorage.getItem(`ll-spl:${childId || "parent"}:${bookId}`) !== null;
              if (!sameSpot && learned && saved.total > 0 && (saved.total > est * 1.25 || saved.total < est * 0.8)) {
                // The saved numbers came from an estimate that was clearly off. Rescale them once.
                seed = Math.max(1, Math.round(seed * est / saved.total));
                totalRef.current = Math.max(est, seed);
              } else {
                totalRef.current = Math.max(saved.total, seed);
              }
              setTotal(totalRef.current);
              restored = true;
            }
          } catch { /* private mode */ }
          if (!restored) {
            totalRef.current = Math.max(1, Math.round(length * displaySplRef.current));
            setTotal(totalRef.current);
          }
          // P168: landed one screen early: number this screen one lower; the automatic Next below
          // brings the kid to the screen (and page number) they left on.
          const earlyFix = landedEarly && seed > 1;
          if (earlyFix) seed -= 1;
          pageRef.current = seed;
          viewRef.current = seed;
          // P182: display only. The automatic Next below lands on the page the kid left on (seed + 1),
          // so show that number straight away instead of flashing the one-lower number first. The
          // counters (pageRef, viewRef) keep the lower value, so that Next moves them exactly as before.
          // If that Next brings no new screen, the shown number goes back to the counter shortly after.
          setPage(earlyFix ? seed + 1 : seed);
          if (earlyFix) window.setTimeout(() => setPage(pageRef.current), 3000);
          primedRef.current = true;
          seenPosRef.current = readPosCfi();
          setPagesReady(true);
          if (landedEarly) turnRef.current("next");
          let unlocked: { id: string; face_value: string }[] = [];
          if (childId) {
            unlocked = await saveProgress({
              childId,
              bookId,
              maxLocation: creditedMaxRef.current,
              totalLocations: length
            }) ?? [];
          }
          applyUnlocks(unlocked);
        } catch {
          // Book is open; page counts can fail on some catalog EPUBs.
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not open the book";
        setLoadError(msg);
        setStatus("");
      }
    }

    void boot();
    return () => {
      cancelled = true;
      creditRef.current();
    };
  }, [bookId, childId, epubPath]);

  useEffect(() => {
    const { otherTabMovedOn, storeLiveEnd, storeSpl } = renderValuesRef.current;
    const LOCATION_MS = 20000;
    const ACTIVITY_MS = 90000;
    // Reading time only earns credit while the kid is within this many locations of the credited
    // spot. Skimming far ahead and waiting there earns nothing.
    const CREDIT_WINDOW = 10;

    function markActivity() {
      lastActivityRef.current = Date.now();
    }

    function accumulate() {
      const now = Date.now();
      const active = now - lastActivityRef.current <= ACTIVITY_MS;
      const focused = document.visibilityState === "visible" && (document.hasFocus() || document.activeElement?.tagName === "IFRAME") && active;
      if (focused && visibleFromRef.current) {
        const delta = Math.min(60000, now - visibleFromRef.current);
        const counted = Math.min(delta, allowanceMsRef.current);
        allowanceMsRef.current -= counted;
        readMsRef.current += counted;
        sessionMsRef.current += delta;
      }
      visibleFromRef.current = focused ? now : 0;
      readMsRef.current = Math.min(readMsRef.current, LOCATION_MS * 2);
    }

    function payload() {
      return {
        childId,
        bookId,
        maxLocation: creditedMaxRef.current,
        totalLocations: bookRef.current?.locations.length() || 1,
        currentCfi: movedRef.current && turnedSinceShownRef.current && !otherTabMovedOn() ? lastCfiRef.current ?? undefined : undefined
      };
    }

    function credit() {
      accumulate();
      // Credit follows where the kid is actually reading: never past the location on screen, and
      // only while that is close to the credited spot. Time spent far ahead is not banked.
      const viewLoc = lastLocRef.current;
      // The window is measured from the credited spot, or from where this visit opened when that is
      // further on. A book reopened ahead of its credit (the saved position is saved on every turn,
      // the credit lags behind it) would otherwise count as far ahead before the first page turn,
      // and could never earn again. Skimming ahead during a visit is still far ahead.
      const windowFrom = Math.max(creditedMaxRef.current, sessionStartRef.current);
      const farAhead = viewLoc - windowFrom > CREDIT_WINDOW;
      if (farAhead) readMsRef.current = 0;
      const affordable = Math.floor(readMsRef.current / LOCATION_MS);
      const gap = farAhead ? 0 : Math.min(furthestRef.current, viewLoc) - creditedMaxRef.current;
      const sessionAffordable = sessionMsRef.current / LOCATION_MS;
      if (newPagesRef.current <= sessionAffordable) {
        setHint(false);
      } else if (newPagesRef.current >= 5 && newPagesRef.current > sessionAffordable + 2 && !hintShownRef.current) {
        hintShownRef.current = true;
        setHint(true);
      }
      // P96: hints only read the values above. They change no credit input and make no request.
      const stalled = !farAhead && rereadStalled({ viewLoc, furthest: furthestRef.current, allowanceMs: allowanceMsRef.current, affordable });
      if (!stalled) stallSinceRef.current = 0;
      else if (!stallSinceRef.current) stallSinceRef.current = Date.now();
      // P165: the far-ahead hints say how many pages to go back, and "far enough" once in range.
      // Read-only, like the line above: nothing here is a credit input.
      const measured = locsFwdRef.current >= 2 || splLearnedRef.current;
      if (farAhead) aheadVisitRef.current = true;
      const ahead = aheadHint({
        farAhead,
        stalled,
        wasAhead: aheadVisitRef.current,
        viewLoc,
        credited: creditedMaxRef.current,
        windowFrom,
        furthest: furthestRef.current,
        window: CREDIT_WINDOW,
        page: pageRef.current,
        firstPageOutside: firstPageAtLocRef.current.get(creditedMaxRef.current + CREDIT_WINDOW + 1) ?? null,
        spl: measured ? splRef.current : null
      });
      setHintBack(ahead.pagesBack);
      setHintKind(ahead.kind || (stalled && Date.now() - stallSinceRef.current >= REREAD_AFTER_MS ? "reread" : ""));
      if (gap > 0 && affordable > 0) {
        const advance = Math.min(gap, affordable);
        // P166: display only. Earning again within range of the counted spot: drop "far enough".
        if (ahead.kind === "back") aheadVisitRef.current = false;
        creditedMaxRef.current += advance;
        readMsRef.current -= advance * LOCATION_MS;
        readMsRef.current = Math.min(readMsRef.current, LOCATION_MS * 2);
        maxRef.current = creditedMaxRef.current;
        setHighest(creditedMaxRef.current);
        if (childId) {
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => {
            void saveProgress(payload()).then((unlocked) => applyUnlocks(unlocked ?? []));
          }, 1000);
        }
      }
    }

    function flush() {
      credit();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (!childId) return;
      const body = JSON.stringify(payload());
      navigator.sendBeacon("/api/progress", new Blob([body], { type: "application/json" }));
      // P241: this tab's spot has now been sent; it is not sent again until the tab turns another page.
      turnedSinceShownRef.current = false;
    }

    creditRef.current = credit;
    visibleFromRef.current = document.visibilityState === "visible" && (document.hasFocus() || document.activeElement?.tagName === "IFRAME") ? Date.now() : 0;

    function onVisibility() {
      if (document.visibilityState === "hidden") { storeLiveEnd(); flush(); }
      else {
        visibleFromRef.current = Date.now();
        turnedSinceShownRef.current = false;
      }
    }
    function persistSpl() {
      storeSpl();
    }
    function onPageHide() {
      persistSpl();
      flush();
    }

    budgetTimer.current = setInterval(credit, 2000);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("pointerdown", markActivity);
    document.addEventListener("keydown", markActivity);
    document.addEventListener("scroll", markActivity, true);
    const onResize = () => {
      turnsFwdRef.current = 0;
      locsFwdRef.current = 0;
      turnsBackRef.current = 0;
      locsBackRef.current = 0;
    };
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      if (budgetTimer.current) clearInterval(budgetTimer.current);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("pointerdown", markActivity);
      document.removeEventListener("keydown", markActivity);
      document.removeEventListener("scroll", markActivity, true);
      // Unmount: credit and save immediately, not on the debounce timer.
      storeSpl();
      credit();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      // P183: after the Kid Home link (leave below) has saved, this unmount runs once Kid Home is
      // already the page, so a save sent from here goes to Kid Home's address, where the server does
      // not run it and answers with a non-action reply ("An unexpected response was received from the
      // server" in the console). That save never reached the database, so skipping it changes nothing.
      if (childId && !leftRef.current) void saveProgress(payload());
    };
  }, [bookId, childId]);

  useEffect(() => {
    const { otherTabMovedOn, storeSpl } = renderValuesRef.current;
    async function leave(href: string) {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      storeSpl();
      try {
        if (childId) {
          await saveProgress({
            childId,
            bookId,
            maxLocation: creditedMaxRef.current,
            totalLocations: bookRef.current?.locations.length() || initialTotal || 1,
            currentCfi: movedRef.current && turnedSinceShownRef.current && !otherTabMovedOn() ? lastCfiRef.current ?? undefined : undefined
          });
        }
      } finally {
        leftRef.current = true;
        router.push(href);
      }
    }
    function onClick(e: MouseEvent) {
      const anchor = (e.target as HTMLElement | null)?.closest?.("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      if (href !== `/kid/${childId}`) return;
      e.preventDefault();
      e.stopPropagation();
      void leave(href);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [bookId, childId, initialTotal, router]);

  function retry() {
    setLoadError(null);
    setStatus("Loading book…");
    // Force re-run by toggling a key would be cleaner, but we re-trigger via location
    window.location.reload();
  }


  async function runTurn(direction: "next" | "prev") {
    const rendition = renditionRef.current;
    const book = bookRef.current;
    if (!rendition || !book) return;
    dirRef.current = direction === "next" ? 1 : -1;
    turningRef.current = true;
    pendingDirRef.current = dirRef.current;
    if (direction === "next") await rendition.next();
    else await rendition.prev();
    const loc = rendition.currentLocation();
    const cfi = loc?.start?.cfi;
    if (!cfi) return;
    const idx = book.locations.locationFromCfi(cfi);
    const safe = Number.isFinite(idx) ? Math.max(0, idx) : 0;
    // High-water mark is raised by the dwell timer in the relocated handler.
    void safe;
    // Hold the next turn until this one has been reported. The timer is only a safety net for
    // a report that never comes; it must stay longer than a slow device needs to draw a page.
    if (!turningRef.current) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, 1500);
      function done() {
        clearTimeout(timer);
        if (turnDoneRef.current === done) turnDoneRef.current = null;
        resolve();
      }
      turnDoneRef.current = done;
    });
    if (turningRef.current) {
      turningRef.current = false;
      dirRef.current = 1;
    }
  }

  function updateFromRendition(direction: "next" | "prev"): Promise<void> {
    // Turns run one at a time. epub.js reads the location only after every queued turn has
    // run, so overlapping turns would all report the final page and most would not be counted.
    // Quick taps wait their turn; if more than 8 are waiting the extra taps are dropped.
    if (turnQueuedRef.current >= 8) return Promise.resolve();
    turnQueuedRef.current += 1;
    const run = turnChainRef.current
      .then(() => runTurn(direction))
      .catch(() => {})
      .then(() => {
        turnQueuedRef.current -= 1;
      });
    turnChainRef.current = run;
    return run;
  }

  turnRef.current = (dir) => void updateFromRendition(dir);

  function onTouchStart(e: React.TouchEvent) {
    const t = e.changedTouches[0];
    if (!t) return;
    swipeRef.current = { x: t.clientX, y: t.clientY };
  }

  function onTouchEnd(e: React.TouchEvent) {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
    void updateFromRendition(dx < 0 ? "next" : "prev");
  }

  function stepSize(dir: -1 | 1) {
    const idx = SIZES.indexOf(size);
    const next = SIZES[idx + dir];
    if (next === undefined) return;
    turnsFwdRef.current = 0;
    locsFwdRef.current = 0;
    turnsBackRef.current = 0;
    locsBackRef.current = 0;
    setSize(next);
  }

  // The server's book length, the same number kid home and the parent page show. The count
  // this browser makes with epub.js differs by a few locations, so it is only the fallback.
  const pctBase = initialTotal || locTotal;
  // Display only: current place in the book, using the same bookPercent as the home cards.
  // pctBase is the stored (or generated) location count, not the visual "of M" page total.
  const bookPct = bookPercent(atLoc, pctBase);
  const readDelta = Math.max(0, highest - startLocation);

  // P589: display only. When today's pages reach the daily goal during this visit, celebrate once per kid per day.
  // Reads display state only; nothing here saves, credits or calls the server.
  const goalMetAtOpen = useRef(dailyGoal > 0 && todayPages >= dailyGoal);
  useEffect(() => {
    if (!childId || !(dailyGoal > 0) || goalMetAtOpen.current) return;
    if (todayPages + readDelta < dailyGoal) return;
    if (goalCheerShownRef.current) return;
    const key = "ll-goal-met:" + childId + ":" + today;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      // Storage blocked: still show it once for this visit.
      if (goalCheer !== null) return;
    }
    goalCheerShownRef.current = true;
    setGoalCheer(Math.max(0, streakBefore) + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readDelta, todayPages, dailyGoal, childId, today]);
  useEffect(() => {
    if (goalCheer === null) return;
    const t = setTimeout(() => setGoalCheer(null), 6000);
    return () => clearTimeout(t);
  }, [goalCheer]);

  const active = items.filter((r) => r.status === "active");
  const unlocked = items.filter((r) => r.status === "unlocked");

  let rewardAhead = "";
  // P96: the nearest active page goal, for the "Counted: X of Y" line.
  let countedGoal: { left: number; current: number; target: number; face: string } | null = null;
  {
    let best: { left: number; face: string; type: string } | null = null;
    for (const r of active) {
      const target = targetOf(r, pctBase);
      const raw =
        r.criteria_type === "daily_streak"
          ? streakNow(r, readDelta)
          : isRead(r)
            ? Math.max(0, (r.scope === "any" ? readAcross : readThis) - readBase(r)) + readDelta
            : highest;
      const current = target > 0 ? Math.min(Math.max(raw, 0), target) : 0;
      // A finish-book goal is met at the last location (index total - 1), one before the count.
      const left = target > 0 ? Math.max(0, target - (r.criteria_type === "finish_book" ? 1 : 0) - current) : 0;
      if (target <= 0) continue;
      if (!best || left < best.left) best = { left, face: r.face_value, type: r.criteria_type ?? "" };
      if (r.criteria_type === "total_pages" && (!countedGoal || left < countedGoal.left)) countedGoal = { left, current, target, face: r.face_value };
    }
    if (best) {
      const { left, face, type } = best;
      if (left === 0) rewardAhead = `Ready to unlock ${face}`;
      else if (type === "daily_streak")
        rewardAhead = left === 1 ? `1 more day to ${face}` : `${left} more days to ${face}`;
      else if (type === "finish_book")
        rewardAhead = `${pagesText(left)} to finish and unlock ${face}`;
      else rewardAhead = `${pagesText(left)} to ${face}`;
    }
  }

  // P590: display only. When the line above already names this reward ("32 of 50 pages toward Movie night"),
  // the separate "18 pages to Movie night" line would repeat it, so it is hidden.
  const aheadInCounted =
    !!countedGoal && !goalDone && !goalDoneThisVisit && rewardAhead === pagesText(countedGoal.left) + " to " + countedGoal.face;

  const overdueCount = assignments.filter((assignment) => {
    const target =
      assignment.criteria_type === "finish_book"
        ? pctBase
        : Number(assignment.pages ?? 0);
    const done = target > 0 && highest >= target - (assignment.criteria_type === "finish_book" ? 1 : 0);
    return !done && !!assignment.due_date && assignment.due_date < today;
  }).length;

  const allDone = assignments.length > 0 && assignments.every((assignment) => {
    const target =
      assignment.criteria_type === "finish_book"
        ? pctBase
        : Number(assignment.pages ?? 0);
    return target > 0 && highest >= target - (assignment.criteria_type === "finish_book" ? 1 : 0);
  });

  const pageStatus = overdueCount > 0 ? "overdue" : allDone ? "unlocked" : "";
  const sizeIdx = SIZES.indexOf(size);

  return (
    <div className={["reader-shell", focus && "reader-focus", night && "night"].filter(Boolean).join(" ")}>
      {/* P97: the hint slot is always there (outside Focus), so a hint appearing or clearing moves nothing.
          4rem holds three lines of the muted text (3 x 1.5 x 0.875rem), the longest hint at a 370px column. */}
      {!focus && (
        <div role="status" data-hint-slot="" style={{ margin: "0.25rem 0" }}>
          {pickHint(hintKind, hint, hintBack) && (
            <p className="muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
              {pickHint(hintKind, hint, hintBack)}
            </p>
          )}
          {/* P437: only when no other hint is showing. Reads display state only; credit never reads it. */}
          {!pickHint(hintKind, hint, hintBack) && alreadyReadPart({ atLoc, credited: highest, locTotal, pagesReady }) && (
            <p className="muted" style={{ margin: 0, overflowWrap: "anywhere" }} data-already-read="">
              {HINT_ALREADY_READ}
            </p>
          )}
        </div>
      )}

      {!focus && (
        <div className="reader-status">
          <div>
            {locTotal === 0 || !pagesReady ? (
              <p>Loading pages…</p>
            ) : (
              <>
              <p className={pageStatus}>
                Page {page}
              </p>
              <p className="muted" style={{ margin: "0.1rem 0", overflowWrap: "anywhere" }}>
                {/* P590: display only. Friendlier wording; same numbers as countedText. */}
                {kidCountedText(countedGoal, todayPages + readDelta, { done: goalDone, afterGoal: goalDoneThisVisit })}
              </p>
              {pctBase > 0 && (
                <div
                  className="progress-bar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={bookPct}
                  aria-label="Book progress"
                  style={{ height: 6, margin: "0.25rem 0 0" }}
                >
                  <div className="progress-fill" style={{ width: `${bookPct}%` }} />
                </div>
              )}
              </>
            )}
            {rewardAhead && !aheadInCounted ? (
              <p className="muted">{rewardAhead}</p>
            ) : unlocked.length > 0 && active.length === 0 ? (
              <p className="unlocked">Unlocked: {unlocked.map((r) => r.face_value).join(", ")}</p>
            ) : null}
          </div>
          {(assignments.length > 0 || active.length > 0) && (
            <button type="button" className="btn secondary btn-sm"
              onClick={() => setShowDetails((v) => !v)}>
              {showDetails ? "Hide" : "Show"} progress & rewards
            </button>
          )}
        </div>
      )}
      {!focus && showDetails && assignments.length > 0 && (
        <div className="banner">
          <p className="muted">
            {countText(assignments.length, "assignment")}{" · "}
            <span className={overdueCount > 0 ? "overdue" : "unlocked"}>
              {overdueCount} overdue
            </span>
          </p>
          {assignments.map((assignment) => {
            const target =
              assignment.criteria_type === "finish_book"
                ? pctBase
                : Number(assignment.pages ?? 0);
            const current = target > 0 ? Math.min(highest, target) : highest;
            const done = target > 0 && highest >= target - (assignment.criteria_type === "finish_book" ? 1 : 0);
            const overdue = !done && !!assignment.due_date && assignment.due_date < today;
            const fill = assignment.criteria_type === "finish_book"
              ? bookPercent(current, target)
              : target > 0 ? Math.round((current / target) * 100) : 0;
            const goal =
              assignment.criteria_type === "finish_book"
                ? "Finish this book"
                : `Read ${countText(assignment.pages, "page")}`;
            const due = dueLabel(assignment.due_date, today, done);
            const statusClass = done ? "unlocked" : overdue ? "overdue" : "";
            return (
              <div key={assignment.id} className="reward-track">
                <p className={statusClass}>
                  {assignment.class_name}: {assignment.title} · {goal}
                  {due ? ` · ${due}` : ""}
                </p>
                <div style={{ display: "block" }}>
                  <span className={statusClass}>
                    {done ? "done" : goalProgressLabel(assignment.criteria_type, current, target)}
                  </span>
                  {!done && target > 0 && (
                    <div style={{ display: "block", marginTop: "0.2rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                  )}
                </div>
                {!done && target > 0 && (
                  <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={fill} aria-label="Assignment progress">
                    <div className="progress-fill" style={{ width: `${fill}%` }} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!focus && showDetails && active.length > 0 && (
        <div className="banner">
          {active.map((r) => {
            const target = targetOf(r, pctBase);
            const raw =
              r.criteria_type === "daily_streak"
                ? streakNow(r, readDelta)
                : isRead(r)
                  ? Math.max(0, (r.scope === "any" ? readAcross : readThis) - readBase(r)) + readDelta
                  : highest;
            const current = target > 0 ? Math.min(Math.max(raw, 0), target) : 0;
            const fill = r.criteria_type === "finish_book"
              ? bookPercent(current, target)
              : target > 0 ? Math.round((current / target) * 100) : 0;
            return (
              <div key={r.id} className="reward-track">
                <p>
                  {goalLabel(r)} → <strong>{r.face_value}</strong>
                </p>
                {target > 0 && (
                  <>
                    <div style={{ display: "block" }}>
                      <span>
                        {goalProgressLabel(r.criteria_type ?? "", current, target)}
                        {r.criteria_type === "daily_streak" ? " days" : ""}
                      </span>
                      <div style={{ display: "block", marginTop: "0.2rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                    </div>
                    <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={fill} aria-label={r.face_value + " progress"}>
                      <div className="progress-fill" style={{ width: `${fill}%` }} />
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {loadError ? (
        <div className="banner" style={{ borderColor: "var(--bad)" }}>
          <p>Could not open the book: {loadError}</p>
          <p className="muted" style={{ margin: "0.35rem 0" }}>
            The book source may be temporarily unavailable. You can try again, or pick a different book.
          </p>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.4rem" }}>
            <button type="button" className="btn" onClick={retry}>Try again</button>
            <a href={`/kid/${childId}`} className="btn secondary">Try a different book</a>
          </div>
        </div>
      ) : !focus && status ? <p>{status}</p> : null}
      {!focus && (
      <div className="reader-tools">
        <button type="button" className="btn secondary btn-sm" onClick={() => stepSize(-1)} disabled={sizeIdx <= 0}>
          A−
        </button>
        <span className="size">{size}%</span>
        <button type="button" className="btn secondary btn-sm" onClick={() => stepSize(1)} disabled={sizeIdx >= SIZES.length - 1}>
          A+
        </button>
        <button type="button" className="btn secondary btn-sm" onClick={() => setNight((on) => !on)}>
          {night ? "Light" : "Night"}
        </button>
        <button type="button" className="btn secondary btn-sm" onClick={enterFocus}>Focus</button>
      </div>
      )}
      {focus && (
        <>
          <div className="exit-focus-spacer" />
          <button type="button" className="exit-focus" onClick={(e) => { e.stopPropagation(); exitFocus(); }}>
            Exit focus
          </button>
        </>
      )}
      <div className="reader-stage">
        <div ref={hostRef} className={night ? "reader night" : "reader"} />
        <div
          className="gesture-layer"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onClick={(e) => {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (x < rect.width * 0.28) void updateFromRendition("prev");
            else if (x > rect.width * 0.72) void updateFromRendition("next");
          }}
          aria-hidden="true"
        />
      </div>
      {focus && (
        <div className="focus-bar">
          <button type="button" className="btn secondary btn-sm" onClick={() => void updateFromRendition("prev")}>
            Previous
          </button>
          <button type="button" className="btn secondary btn-sm" onClick={() => void updateFromRendition("next")}>
            Next
          </button>
        </div>
      )}
      {!focus && (
      <div className="nav">
        <button type="button" className="btn btn-lg" onClick={() => void updateFromRendition("prev")}>
          Previous
        </button>
        <button type="button" className="btn btn-lg" onClick={() => void updateFromRendition("next")}>
          Next
        </button>
      </div>
      )}
      {goalCheer !== null && justUnlocked.length === 0 && (
        <div className="goal-cheer" role="status" data-goal-cheer="">
          <div className="goal-cheer-card">
            <p className="goal-cheer-emoji" aria-hidden="true">🎉</p>
            <p className="goal-cheer-title">Daily goal met!</p>
            <p className="goal-cheer-streak">{goalCheer === 1 ? "1-day streak" : goalCheer + "-day streak"}</p>
            <button type="button" className="btn secondary btn-sm" onClick={() => setGoalCheer(null)}>
              Keep reading
            </button>
          </div>
        </div>
      )}
      {justUnlocked.length > 0 && (
        <div className="modal" onClick={() => setJustUnlocked([])}>
          <div
            className="modal-card"
            role="dialog"
            aria-labelledby="reward-unlocked-title"
            tabIndex={-1}
            ref={unlockDialogRef}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              // P601: Escape closes the celebration. It does not trap focus, so Tab can still reach the reader.
              if (e.key === "Escape") {
                e.stopPropagation();
                setJustUnlocked([]);
              }
            }}
          >
            <p aria-hidden="true" style={{ fontSize: "2rem", margin: "0 0 0.25rem" }}>🎉</p>
            <h2 id="reward-unlocked-title">Reward unlocked!</h2>
            {justUnlocked.map((value) => (
              <p key={value} style={{ color: "var(--ink)", fontWeight: 600 }}>
                {value}
              </p>
            ))}
            <p className="muted">
              {items.some((r) => justUnlocked.includes(r.face_value) && Number(r.cost_cents) > 0)
                ? "Charged to the family balance. Nice work."
                : "Nice work."}
            </p>
            <button type="button" className="btn" onClick={() => setJustUnlocked([])}>
              Keep reading
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

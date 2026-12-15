"use client";

import { useEffect, type RefObject } from "react";

type Draft = { title?: string; book_id?: string; goal?: string; pages?: string; due_date?: string; at?: number };
const MAX_AGE_MS = 30 * 60 * 1000;

function read(key: string): Draft | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    if (!d || typeof d !== "object" || typeof d.at !== "number" || Date.now() - d.at > MAX_AGE_MS) return null;
    return d;
  } catch {
    return null;
  }
}

function field(form: HTMLFormElement, name: string) {
  const el = form.elements.namedItem(name);
  return el instanceof HTMLInputElement || el instanceof HTMLSelectElement ? el : null;
}

/**
 * P524: the Project Gutenberg search above the assignment form is a plain GET form, so searching (or clicking Clear)
 * reloads the page and wiped whatever the teacher had already typed in the assignment form (title, book, goal, goal
 * pages, due date). The form now keeps a draft in this tab's sessionStorage while it is edited, and puts it back after
 * a reload caused by that search or by its Clear link. Just before such a reload the page leaves a "keep" marker, and
 * the draft is put back only when that marker is there. The draft is dropped when the form is sent, after a failed
 * save (the error page keeps its old behavior of clearing the form), after a successful save (?saved=1), and on any
 * other visit to the page.
 */
export function useAssignmentDraft(
  key: string,
  formRef: RefObject<HTMLFormElement | null>,
  goal: string,
  setGoal: (g: string) => void
) {
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const params = new URLSearchParams(window.location.search);
    let keep = false;
    try { keep = sessionStorage.getItem(key + ":keep") === "1"; sessionStorage.removeItem(key + ":keep"); } catch {}
    if (!keep || params.has("error") || params.get("saved") === "1") {
      try { sessionStorage.removeItem(key); sessionStorage.removeItem(key + ":pages"); } catch {}
    } else {
      const d = read(key);
      if (d) {
        const title = field(form, "title");
        if (title && typeof d.title === "string") title.value = d.title;
        const book = field(form, "book_id") as HTMLSelectElement | null;
        if (book && typeof d.book_id === "string" && [...book.options].some((o) => o.value === d.book_id)) {
          book.value = d.book_id;
        }
        const due = field(form, "due_date");
        if (due && typeof d.due_date === "string") due.value = d.due_date;
        if (typeof d.pages === "string") {
          // The Goal pages box only exists while the goal is "pages"; it appears on the next render.
          try { sessionStorage.setItem(key + ":pages", d.pages); } catch {}
        }
        if (d.goal === "pages" || d.goal === "finish") setGoal(d.goal);
      }
    }
    const save = () => {
      const draft: Draft = { at: Date.now() };
      for (const name of ["title", "book_id", "goal", "pages", "due_date"] as const) {
        const el = field(form, name);
        if (el) draft[name] = el.value;
      }
      try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch {}
    };
    const drop = () => {
      try { sessionStorage.removeItem(key); sessionStorage.removeItem(key + ":pages"); sessionStorage.removeItem(key + ":keep"); } catch {}
    };
    form.addEventListener("input", save);
    form.addEventListener("change", save);
    form.addEventListener("submit", drop);
    const mark = () => { try { sessionStorage.setItem(key + ":keep", "1"); } catch {} };
    // The Gutenberg search is a GET form on this same page: its reload should keep the draft.
    const onSearch = (e: Event) => {
      const f = e.target as HTMLFormElement | null;
      if (f && f !== form && (f.getAttribute("method") || "get").toLowerCase() === "get") mark();
    };
    // Clear (a link to this same page) keeps the draft; leaving for another page drops it.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin === window.location.origin && url.pathname === window.location.pathname) mark();
      else drop();
    };
    document.addEventListener("submit", onSearch, true);
    document.addEventListener("click", onClick, true);
    return () => {
      form.removeEventListener("input", save);
      form.removeEventListener("change", save);
      form.removeEventListener("submit", drop);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSearch, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Put the saved Goal pages back once that box is on the page.
  useEffect(() => {
    if (goal !== "pages") return;
    const form = formRef.current;
    if (!form) return;
    try {
      const p = sessionStorage.getItem(key + ":pages");
      const pages = field(form, "pages");
      if (p !== null && pages) pages.value = p;
      sessionStorage.removeItem(key + ":pages");
    } catch {}
  }, [goal, key, formRef]);
}

"use client";

import { useEffect } from "react";
import { useClerk } from "@clerk/nextjs";
import { clearOfflineBooks } from "../clear-offline-books";

/** P331: ends the browser's leftover sign-in for an account that no longer exists, and removes the books stored on this
 *  device. Stays on the page (no redirect), so the "Account deleted" note remains visible. Rendered only after the server
 *  confirmed the sign-in's Clerk user is gone. */
export function SignOutNow() {
  const { signOut } = useClerk();
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await clearOfflineBooks();
      } catch {
        // nothing stored, or storage unavailable
      }
      try {
        await signOut(() => {}); // the callback replaces the default redirect, so this page stays put
      } catch {
        // The sign-in belongs to a deleted account, so ending it can fail; the leftover session is useless either way.
      }
      if (!cancelled) {
        // Whatever Clerk said, drop its readable session cookies so the next request arrives signed out.
        for (const part of document.cookie.split(";")) {
          const name = part.split("=")[0]?.trim() ?? "";
          if (name.startsWith("__session") || name.startsWith("__client_uat")) {
            document.cookie = `${name}=; path=/; max-age=0`;
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [signOut]);
  return null;
}

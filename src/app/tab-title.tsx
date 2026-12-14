"use client";

import { useEffect } from "react";

/** P501 (Matt, Dec 14): sets the browser tab title to "<title> · LitLoot", like the metadata titles on other
 *  pages, for pages whose heading depends on the data (the class name) or on which message is shown. */
export function TabTitle({ title }: { title: string }) {
  useEffect(() => {
    document.title = title + " · LitLoot";
  }, [title]);
  return null;
}

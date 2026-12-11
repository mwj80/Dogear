import { headers } from "next/headers";
import { isAppUserAgent } from "./nine-plus";

/** P321 (server side): true when the request comes from the LitLoot iPhone app (user agent carries LitLootApp/<n>). */
export async function requestFromApp(): Promise<boolean> {
  try {
    return isAppUserAgent((await headers()).get("user-agent"));
  } catch {
    return false;
  }
}

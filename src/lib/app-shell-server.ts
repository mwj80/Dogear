import { headers } from "next/headers";
import { isAppUserAgent } from "@/lib/app-shell";

/** Server side: true when the request comes from the LitLoot app (user agent carries "LitLootApp/<n>"). */
export async function requestFromApp(): Promise<boolean> {
  const h = await headers();
  return isAppUserAgent(h.get("user-agent"));
}

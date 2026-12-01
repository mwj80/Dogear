import { redirect } from "next/navigation";

/** Send the user back to the form with an inline message instead of the crash page. */
export function fail(path: string, message: string): never {
  redirect(`${path}?error=${encodeURIComponent(message)}`);
}

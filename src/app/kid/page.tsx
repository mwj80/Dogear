import { redirect } from "next/navigation";

/** P352: /kid on its own was a 404. A kid who types it (or follows an old link) lands on the kid sign-in page, which
 *  sends a kid who is already signed in on to their own page. Nothing is read or changed here. */
export default function KidIndexPage() {
  redirect("/kid/sign-in");
}

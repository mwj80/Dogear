import { redirect } from "next/navigation";
import { clearKidSession } from "@/lib/kid-auth";

export async function GET() {
  await clearKidSession();
  redirect("/kid/sign-in");
}

import { Resend } from "resend";

/**
 * P334: like sendEmail (same Resend account, same EMAIL_FROM), but it says whether the message was accepted for
 * delivery, for the one email that must not be lost: the gift cards a parent is about to lose by deleting the account.
 * sendEmail swallows every failure (and does nothing without a key), which is right for notices but not here.
 * Never logs the body (it holds gift card links). The caller decides who it goes to.
 */
function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export async function sendEmailChecked(opts: { to: string; subject: string; text: string; html?: string }): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  const to = (opts.to ?? "").trim();
  if (!key || !to || !to.includes("@") || to.endsWith("@users.invalid")) return false;
  try {
    const resend = new Resend(key);
    const result = await resend.emails.send({
      from: process.env.EMAIL_FROM ?? "LitLoot <onboarding@resend.dev>",
      to,
      subject: opts.subject,
      text: opts.text,
      html: opts.html ?? `<p>${escapeHtml(opts.text).replace(/\n/g, "<br>")}</p>`
    });
    if (result.error) {
      console.error("checked email send failed", result.error.name ?? "error");
      return false;
    }
    return true;
  } catch (err) {
    console.error("checked email send threw", err instanceof Error ? err.name : "error");
    return false;
  }
}

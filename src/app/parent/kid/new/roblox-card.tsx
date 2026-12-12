import Link from "next/link";
import { sql } from "@/lib/db";
import { SubmitButton } from "@/app/submit-button";
import { lookupRobloxUserId, robloxUserId } from "@/lib/roblox-perks";
import { findRobloxAccount, linkRobloxAccount, unlinkRobloxAccount } from "../roblox-actions";

/** Roblox perks card for one kid. Rendered by the Kids page ONLY when ROBLOX_PERKS_ENABLED=1. Parent-only page. */
export async function RobloxPerksCard({
  childId,
  kidName,
  confirmId,
  notice
}: {
  childId: string;
  kidName: string;
  confirmId?: string;
  notice?: string;
}) {
  let link: { roblox_username: string | null } | undefined;
  try {
    const rows = (await sql()`
      SELECT roblox_username FROM kid_roblox_links WHERE child_id = ${childId}::uuid LIMIT 1
    `) as { roblox_username: string | null }[];
    link = rows[0];
  } catch (err) {
    console.error("roblox link read failed", err instanceof Error ? err.message : err);
    return null;
  }
  const head = <p className="section-head">Roblox perks</p>;
  const about = (
    <p className="muted" style={{ margin: "0 0 0.35rem" }}>
      Link {kidName}&apos;s Roblox account to unlock the pirate hat and bonus levels in the LitLoot obby. We keep only
      the Roblox account number and username. The game only learns that this account gets the perks.
    </p>
  );
  const shown = notice === "linked" ? "Linked. The perks show up the next time they join the game." : notice === "unlinked" ? "Unlinked. The perks are removed from the game." : null;

  if (link) {
    return (
      <div className="stack">
        {head}
        {shown && <p role="status">{shown}</p>}
        <p style={{ margin: "0 0 0.35rem" }}>Linked to Roblox account @{link.roblox_username ?? "unknown"}.</p>
        <form action={unlinkRobloxAccount}>
          <input type="hidden" name="child_id" value={childId} />
          <SubmitButton className="btn secondary" pendingLabel="Unlinking…">Unlink Roblox account</SubmitButton>
        </form>
      </div>
    );
  }

  const id = robloxUserId(confirmId);
  if (id) {
    const found = await lookupRobloxUserId(id);
    if (found.ok && found.user) {
      return (
        <div className="stack">
          {head}
          <p style={{ margin: "0 0 0.35rem" }}>
            Is this {kidName}&apos;s Roblox account? <strong>{found.user.displayName}</strong> (@{found.user.name})
          </p>
          <form action={linkRobloxAccount} className="stack">
            <input type="hidden" name="child_id" value={childId} />
            <input type="hidden" name="roblox_user_id" value={found.user.id} />
            <label style={{ display: "block" }}>
              <input type="checkbox" name="consent" value="yes" required /> I am {kidName}&apos;s parent or guardian. I
              agree that LitLoot may store this Roblox account number and username and share with the LitLoot Roblox game
              only that this account gets the perks. I can unlink at any time, which deletes it.
            </label>
            <SubmitButton className="btn" pendingLabel="Linking…">Yes, link this account</SubmitButton>
          </form>
          <p className="muted"><Link href="/parent/kid/new">Not this one</Link></p>
        </div>
      );
    }
  }

  return (
    <div className="stack">
      {head}
      {shown && <p role="status">{shown}</p>}
      {about}
      <form action={findRobloxAccount} className="stack">
        <input type="hidden" name="child_id" value={childId} />
        <input name="roblox_username" placeholder="Roblox username" aria-label="Roblox username" required maxLength={20} autoComplete="off" autoCapitalize="none" spellCheck={false} />
        <SubmitButton className="btn secondary" pendingLabel="Looking up…">Find Roblox account</SubmitButton>
      </form>
    </div>
  );
}

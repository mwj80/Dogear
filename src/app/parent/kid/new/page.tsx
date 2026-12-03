import Link from "next/link";
import { ParentHeader } from "@/app/parent/header";
import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { createChild } from "../../actions";
import { removeKid, addGameAccount, removeGameAccount, approveGameRequest, rejectGameRequest, toggleShowRewardCodes, renameKid, setDailyGoal } from "../actions";
import { toggleSelfPurchase, toggleFullCatalog } from "../../purchase-actions";
import { setKidPin } from "../pin-actions";
import { RemoveKidForm } from "./remove-kid-form";
import { PinForm } from "./pin-form";

export const metadata = { title: "Kids" };

export default async function FamilyAdminPage({
  searchParams
}: {
  searchParams: Promise<{ permission?: string; name?: string; account?: string; game?: string; catalog?: string; pin?: string; join?: string; class?: string; codes?: string; claim?: string; error?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const formError = String(params.error ?? "").trim();
  const permission = params.permission;
  const changedName = params.name ? decodeURIComponent(params.name) : "";
  const accountNotice = params.account;
  const accountGame = params.game ? decodeURIComponent(params.game) : "";
  const catalog = params.catalog;
  const join = params.join;
  const claim = params.claim;
  const joinedClass = params.class ? decodeURIComponent(params.class) : "";
  const codes = params.codes;

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();
  const enrollments = (await db`
    SELECT e.child_id::text AS child_id, cl.name AS class_name, cl.code
    FROM enrollments e
    JOIN classes cl ON cl.id = e.class_id
    WHERE e.child_id IN (SELECT id FROM children WHERE household_id = ${household.household_id}::uuid)
    ORDER BY cl.name
  `) as { child_id: string; class_name: string; code: string | null }[];


  const kids = (await db`
    SELECT id, display_name, COALESCE(daily_goal_pages, 5) AS daily_goal_pages,
           COALESCE(can_self_purchase, false) AS can_self_purchase,
           COALESCE(can_browse_adult, false) AS can_browse_adult,
           COALESCE(show_reward_codes, false) AS show_reward_codes,
           (pin_hash IS NOT NULL) AS has_pin
    FROM children
    WHERE household_id = ${household.household_id}::uuid
    ORDER BY created_at
  `) as { id: string; display_name: string; daily_goal_pages: number; can_self_purchase: boolean; can_browse_adult: boolean; show_reward_codes: boolean; has_pin: boolean }[];

  const accounts = (await db`
    SELECT a.id::text AS id, a.child_id::text AS child_id, a.provider, a.identifier
    FROM kid_game_accounts a
    JOIN children c ON c.id = a.child_id
    WHERE c.household_id = ${household.household_id}::uuid
    ORDER BY a.provider
  `) as { id: string; child_id: string; provider: string; identifier: string }[];

  const requests = (await db`
    SELECT r.id::text AS id, r.child_id::text AS child_id, r.provider, r.identifier
    FROM kid_game_requests r
    JOIN children c ON c.id = r.child_id
    WHERE c.household_id = ${household.household_id}::uuid
      AND r.status = 'pending'
    ORDER BY r.created_at
  `) as { id: string; child_id: string; provider: string; identifier: string }[];

  const banner =
    params.pin === "set"
      ? `Set a PIN for ${changedName || "kid"}. They can sign in on their own device.`
      : permission === "allowed"
        ? `${changedName || "Kid"} can now buy books.`
        : permission === "removed"
          ? `${changedName || "Kid"} can no longer buy books.`
          : catalog === "on"
            ? `${changedName || "Kid"} can now search the full catalog.`
            : catalog === "off"
              ? `${changedName || "Kid"} can no longer search the full catalog.`
              : accountNotice === "saved"
                ? `Saved ${accountGame || "account"} for ${changedName || "kid"}.`
                : accountNotice === "approved"
                  ? `Approved ${accountGame || "account"} for ${changedName || "kid"}.`
                  : accountNotice === "rejected"
                    ? "Rejected a game account request."
                    : join === "ok"
                      ? `Enrolled ${changedName || "kid"} in ${joinedClass || "the class"}.`
                      : join === "bad"
                        ? "That class code was not found."
                        : join === "missing"
                          ? "Enter a class code and pick a kid."
                          : codes === "on"
                            ? `${changedName || "Kid"} can now see reward codes.`
                            : codes === "off"
                              ? `${changedName || "Kid"} can no longer see reward codes.`
                              : null;

  return (
    <main>
      <ParentHeader back />
      {formError && <div className="warning">{formError}</div>}
      <h1>Kids</h1>
      <p>Add kids, set a PIN so they can sign in on their own device, and control who can buy books.</p>
      <p>
        <Link href="/parent/settings">Family code is in Settings</Link>
        {" · "}
        <Link href="/parent/classes">Classes</Link>
      </p>
      {banner && (
        <div className="card" style={{ borderColor: join === "bad" || join === "missing" ? "#c62828" : "#2e7d32" }}>
          <p className={join === "bad" || join === "missing" ? "overdue" : "unlocked"}>{banner}</p>
        </div>
      )}

      <div className="card">
        <h2>Add a kid</h2>
        <form action={createChild} className="stack">
          <label>
            Name
            <input name="display_name" type="text" required maxLength={40} />
          </label>
          <button type="submit" className="btn">
            Add kid
          </button>
        </form>
      </div>


      <div className="card">
        <h2>Kids</h2>
        {kids.length === 0 ? (
          <p>No kids yet.</p>
        ) : (
          kids.map((kid) => (
            <div key={kid.id} className="kid-block">
              <p className="kid-name">{kid.display_name}</p>
              <p className="muted">{kid.has_pin ? "PIN is set." : "No PIN yet."}</p>
              <details style={{ marginTop: "0.4rem" }}>
                <summary style={{ cursor: "pointer", minHeight: "44px", display: "inline-flex", alignItems: "center" }}>Edit</summary>

              <p className="section-head">Sign-in PIN</p>
              <p className="muted">
                {kid.has_pin
                  ? "PIN is set. They sign in at the home page with their name and this PIN."
                  : "No PIN yet. Set a 4-digit PIN so they can sign in on their own device."}
              </p>
              <PinForm childId={kid.id} hasPin={!!kid.has_pin} action={setKidPin} />

              <p className="section-head">Name</p>
              <form action={renameKid} className="inline-form">
                <input type="hidden" name="child_id" value={kid.id} />
                <label>
                  Name
                  <input name="display_name" required maxLength={40} defaultValue={kid.display_name} />
                </label>
                <button type="submit" className="btn">
                  Rename
                </button>
              </form>

              <p className="section-head">Daily reading goal</p>
              <form action={setDailyGoal} className="inline-form">
                <input type="hidden" name="child_id" value={kid.id} />
                <label>
                  Pages a day
                  <input name="pages" type="number" min="1" step="1" defaultValue={Number(kid.daily_goal_pages) || 5} />
                </label>
                <button type="submit" className="btn">
                  Save goal
                </button>
              </form>

              <p className="section-head">Permissions</p>

              <form action={toggleSelfPurchase} className="stack">
                <input type="hidden" name="child_id" value={kid.id} />
                {kid.can_self_purchase && <input type="hidden" name="can_self_purchase" value="" />}
                {!kid.can_self_purchase && <input type="hidden" name="can_self_purchase" value="on" />}
                <p className="muted" style={{ margin: "0 0 0.35rem" }}>
                  {kid.can_self_purchase
                    ? "This kid is permitted to purchase books."
                    : "This kid is not permitted to purchase books."}
                </p>
                <button type="submit" className="btn secondary">
                  {kid.can_self_purchase ? "Can buy books" : "Can't buy books"}
                </button>
              </form>

              <form action={toggleFullCatalog} className="stack">
                <input type="hidden" name="child_id" value={kid.id} />
                {kid.can_browse_adult && <input type="hidden" name="can_browse_adult" value="" />}
                {!kid.can_browse_adult && <input type="hidden" name="can_browse_adult" value="on" />}
                <p className="muted" style={{ margin: "0 0 0.35rem" }}>
                  {kid.can_browse_adult
                    ? "This kid can search the full catalog."
                    : "This kid cannot search the full catalog."}
                </p>
                <button type="submit" className="btn secondary">
                  {kid.can_browse_adult ? "Can search the full catalog" : "Can search the full catalog"}
                </button>
              </form>

              <form action={toggleShowRewardCodes} className="stack">
                <input type="hidden" name="child_id" value={kid.id} />
                {kid.show_reward_codes && <input type="hidden" name="show_reward_codes" value="" />}
                {!kid.show_reward_codes && <input type="hidden" name="show_reward_codes" value="on" />}
                <p className="muted" style={{ margin: "0 0 0.35rem" }}>
                  {kid.show_reward_codes
                    ? "This kid can see gift card links and codes."
                    : "Gift card links are hidden from this kid."}
                  {" "}Older kids can open their own gift cards. Leave off for younger kids; you'll see the link on your dashboard.
                </p>
                <button type="submit" className="btn secondary">
                  {kid.show_reward_codes ? "Can see gift card links" : "Can see gift card links"}
                </button>
              </form>

              {/* Game accounts mothballed — re-enable when automated payouts are ready
              <p className="section-head">Game accounts</p>
              <p className="muted">Usernames and player IDs for future automated reward delivery.</p>
              */}
              <RemoveKidForm
                childId={kid.id}
                displayName={kid.display_name}
                action={removeKid}
              />
              </details>
            </div>
          ))
        )}
      </div>
    </main>
  );
}

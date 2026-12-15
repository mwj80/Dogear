import Link from "next/link";
import { ParentHeader } from "@/app/parent/header";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { createChild } from "../../actions";
import { removeKid, toggleShowRewardCodes, renameKid, setDailyGoal, setKidAge } from "../actions";
import { toggleSelfPurchase, toggleFullCatalog } from "../../purchase-actions";
import { MAX_KID_AGE, MIN_KID_AGE, kidIsUnder13 } from "@/lib/nine-plus";
import { requestFromApp } from "@/lib/nine-plus-server";
import { setKidPin, setKidUsername, changeKidUsername, setKidAvatarByParent } from "../pin-actions";
import { Avatar, AvatarPicker } from "@/app/avatar";
import { RemoveKidForm } from "./remove-kid-form";
import { ErrorBanner } from "./error-banner";
import { SubmitButton } from "@/app/submit-button";
import { PinForm } from "./pin-form";
import { rememberDevice, forgetDevice } from "../../device-actions";
import { pruneRevokedDevices, readFamilyDevice } from "@/lib/family-device";
import { MAX_DAILY_GOAL_PAGES, MIN_DAILY_GOAL_PAGES, dailyGoalPages } from "@/lib/goal-pages";
import { shownError } from "@/lib/form-error";
import { isUuid } from "@/lib/ids";
import { robloxPerksEnabled } from "@/lib/roblox-perks";
import { RobloxPerksCard } from "./roblox-card";

export const metadata = { title: "Kids" };

export default async function FamilyAdminPage({
  searchParams
}: {
  searchParams: Promise<{ permission?: string; kid?: string; account?: string; acct?: string; catalog?: string; pin?: string; codes?: string; error?: string; es?: string; uname?: string; device?: string; avatar?: string; age?: string; game?: string; rbx?: string; rbx_kid?: string; rbx_id?: string; gone?: string; goal?: string; renamed?: string; kidadded?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const formError = shownError(params.error, params.es);
  const permission = params.permission;
  const accountNotice = params.account;
  const catalog = params.catalog;
  const codes = params.codes;

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  // P201: success notices name the kid and game from ids (?kid=<kid id>, ?acct=<game account id>), looked up
  // only inside this family. No name or game text is taken from the URL; a failed lookup says "kid" / "account".
  let changedName = "";
  let accountGame = "";
  try {
    if (isUuid(String(params.acct ?? ""))) {
      const rows = (await db`
        SELECT a.provider, c.display_name FROM kid_game_accounts a JOIN children c ON c.id = a.child_id
        WHERE a.id = ${String(params.acct)}::uuid AND c.household_id = ${household.household_id}::uuid LIMIT 1
      `) as { provider: string; display_name: string }[];
      if (rows[0]) { changedName = String(rows[0].display_name ?? ""); accountGame = String(rows[0].provider ?? ""); }
    } else if (isUuid(String(params.kidadded ?? ""))) {
      // P466: the new kid's name, only if it is in this family.
      const rows = (await db`
        SELECT display_name FROM children WHERE id = ${String(params.kidadded)}::uuid AND household_id = ${household.household_id}::uuid LIMIT 1
      `) as { display_name: string }[];
      if (rows[0]) changedName = String(rows[0].display_name ?? "");
    } else if (isUuid(String(params.kid ?? ""))) {
      const rows = (await db`
        SELECT display_name FROM children WHERE id = ${String(params.kid)}::uuid AND household_id = ${household.household_id}::uuid LIMIT 1
      `) as { display_name: string }[];
      if (rows[0]) changedName = String(rows[0].display_name ?? "");
    }
  } catch {
    // generic wording below
  }

  const kids = (await db`
    SELECT id, display_name, COALESCE(daily_goal_pages, 5) AS daily_goal_pages,
           COALESCE(can_self_purchase, false) AS can_self_purchase,
           COALESCE(can_browse_adult, false) AS can_browse_adult,
           COALESCE(show_reward_codes, false) AS show_reward_codes,
           (pin_hash IS NOT NULL) AS has_pin, username, avatar, age, (linked_at IS NOT NULL) AS linked
    FROM children
    WHERE household_id = ${household.household_id}::uuid
    ORDER BY created_at
  `) as { id: string; display_name: string; daily_goal_pages: number; can_self_purchase: boolean; can_browse_adult: boolean; show_reward_codes: boolean; has_pin: boolean; username: string | null; avatar: string | null; age: number | null; linked: boolean }[];

  // P321: full-catalog search is not offered in the iPhone app, nor to kids under 13 (a kid with no stored age counts as under 13).
  const inApp = await requestFromApp();
  await pruneRevokedDevices();
  const thisDevice = await readFamilyDevice();
  const thisDeviceIsOurs = !!thisDevice && thisDevice.householdId === household.household_id;
  let devices: { id: string; label: string | null; created_at: string; last_used_at: string | null }[] = [];
  try {
    devices = (await db`
      SELECT id::text AS id, label, created_at::text AS created_at, last_used_at::text AS last_used_at
      FROM family_devices
      WHERE household_id = ${household.household_id}::uuid AND revoked_at IS NULL
      ORDER BY created_at
    `) as typeof devices;
  } catch {}
  const etDay = (v: string | null) =>
    v ? new Date(v).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET" : "never";


  const banner =
    params.gone === "unlinked"
      ? "Teen unlinked. They keep their own account, books and reading progress, and your balance and history are unchanged."
      : params.gone === "removed"
      ? "Kid removed."
      : isUuid(String(params.kidadded ?? "")) && changedName
      ? `Added ${changedName}.`
      : params.age === "saved"
      ? `Saved ${changedName || "Kid"}'s age.`
      : params.avatar === "set"
      ? `Saved ${changedName || "Kid"}'s avatar.`
      : params.uname === "changed"
      ? `Changed ${changedName || "Kid"}'s username. Their old username is held for 30 days. They'll see a note on their page.`
      : params.device === "on"
      ? "This device is remembered. Kids can now tap their picture at Kid sign in and enter their PIN."
      : params.device === "off"
      ? "Device forgotten."
      : params.uname === "set"
      ? `Saved a username for ${changedName || "Kid"}. They now sign in with their username and PIN.`
      : params.pin === "set"
      ? `Set a PIN for ${changedName || "Kid"}. They can sign in on their own device.`
      : permission === "allowed"
        ? `${changedName || "Kid"} can now buy books.`
        : permission === "removed"
          ? `${changedName || "Kid"} can no longer buy books.`
          : catalog === "on"
            ? `${changedName || "Kid"} can now search the full catalog.`
            : catalog === "off"
              ? `${changedName || "Kid"} can no longer search the full catalog.`
              : accountNotice === "saved"
                ? `Saved ${accountGame || "account"} for ${changedName || "Kid"}.`
                : accountNotice === "approved"
                  ? `Approved ${accountGame || "account"} for ${changedName || "Kid"}.`
                  : accountNotice === "removed"
                    // P464 (Matt, Dec 14): name the removed game account. The row is gone, so the game name comes
                    // from the link the remove action wrote; it is shown as text only (React escapes it).
                    ? `${String(params.game ?? "").trim().slice(0, 40) || "Account"} removed.`
                  : accountNotice === "rejected"
                    ? "Rejected a game account request."
                    : codes === "on"
                            ? `${changedName || "Kid"} can now see reward codes.`
                            : codes === "off"
                              ? `${changedName || "Kid"} can no longer see reward codes.`
                              : null;

  return (
    <main>
      <ParentHeader back />
      {formError && <ErrorBanner message={formError} />}
      <h1>Kids</h1>
      <p>Add kids, pick a username and set a PIN so they can sign in on their own device, and control who can buy books.</p>
      <p>
        <Link href="/parent/settings">Family code is in Settings</Link>
        {" · "}
        <Link href="/parent/classes">Classes</Link>
      </p>
      {banner && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">{banner}</p>
        </div>
      )}

      {kids.some((k) => !k.username) && (
        <div className="card" style={{ borderColor: "#f9a825" }}>
          <h2>Pick usernames</h2>
          <p>
            Kids now sign in with a username and their PIN instead of the family code. Make up a nickname, not
            their real name (like bookfox_27): 3-20 letters, numbers or _. Until you pick one, they can still
            use the family code.
          </p>
          {kids
            .filter((k) => !k.username)
            .map((k) => (
              <form key={k.id} action={setKidUsername} className="inline-form" style={{ marginBottom: "0.5rem" }}>
                <input type="hidden" name="child_id" value={k.id} />
                <label>
                  Username for {k.display_name}
                  <input name="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" autoComplete="off" autoCapitalize="none" />
                </label>
                <SubmitButton pendingLabel="Saving…">
                  Save username
                </SubmitButton>
              </form>
            ))}
        </div>
      )}

      <div className="card">
        <h2>Shared family device</h2>
        {thisDeviceIsOurs ? (
          <p>
            This device is remembered: at Kid sign in your kids tap their picture and enter their PIN (wrong PINs
            still lock an account after 10 tries).
          </p>
        ) : (
          <>
            <p>
              On a tablet or computer your family shares at home, remember this device so kids can sign in by
              tapping their picture and entering their PIN. Don&apos;t do this on a school or public device.
            </p>
            <form action={rememberDevice} className="inline-form">
              <label>
                Name this device
                <input name="label" maxLength={40} placeholder="Family iPad" />
              </label>
              <SubmitButton pendingLabel="Remembering…">
                Remember this device
              </SubmitButton>
            </form>
          </>
        )}
        {devices.length > 0 && (
          <ul className="reward-list" style={{ marginTop: "0.5rem" }}>
            {devices.map((d) => (
              <li key={d.id}>
                <strong>{d.label || "Family device"}</strong>
                {thisDevice?.deviceId === d.id ? " (this device)" : ""} · added {etDay(d.created_at)} · last kid sign-in {etDay(d.last_used_at)}
                <form action={forgetDevice} style={{ display: "inline", marginLeft: "0.5rem" }}>
                  <input type="hidden" name="device_id" value={d.id} />
                  <button type="submit" className="btn btn-sm secondary">
                    Forget
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <h2>Add a kid</h2>
        <form action={createChild} className="stack">
          <label>
            Name
            <input name="display_name" type="text" required maxLength={40} />
          </label>
          <label>
            Username
            <input name="username" type="text" required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" autoComplete="off" autoCapitalize="none" />
          </label>
          <p className="muted" style={{ margin: 0 }}>
            They sign in with this and a PIN. Make up a nickname, not their real name (like bookfox_27).
          </p>
          <label>
            Age (optional)
            <input name="age" type="number" inputMode="numeric" min={MIN_KID_AGE} max={MAX_KID_AGE} step={1} />
          </label>
          <p className="muted" style={{ margin: 0 }}>
            Kids under 13 see the curated classics, without full-catalog search. Leave this blank if you&apos;d rather not say; the shop then
            treats the kid as under 13. You can change it any time.
          </p>
          <label>
            PIN (4 digits)
            <input name="pin" type="password" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="new-password" placeholder="4 digits" />
          </label>
          <label>
            PIN again
            <input name="pin2" type="password" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="new-password" placeholder="4 digits" />
          </label>
          <SubmitButton pendingLabel="Adding…">
            Add kid
          </SubmitButton>
        </form>
      </div>


      <div className="card">
        <h2>Kids</h2>
        {kids.length === 0 ? (
          <p>No kids yet.</p>
        ) : (
          kids.map((kid) => (
            <div key={kid.id} className="kid-block">
              <p className="kid-name" style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <Avatar id={kid.id} name={kid.display_name} avatar={kid.avatar} size={32} />
                <span>{kid.display_name}</span>
              </p>
              <p className="muted">
                {kid.username ? `Username: ${kid.username}` : "No username yet."} {kid.has_pin ? "PIN is set." : "No PIN yet."}
              </p>
              {/* P522: the "Renamed to ..." (P453) and "Daily goal saved." (P452) confirmations sit inside this kid's
                  Edit section. After a save the section came back closed, so the parent saw no confirmation unless the
                  browser opened it for the #name-/#goal- anchor. Open it for this kid after either save. */}
              <details
                style={{ marginTop: "0.4rem" }}
                open={params.renamed === kid.id || (params.goal === "saved" && params.kid === kid.id) ? true : undefined}
              >
                <summary style={{ cursor: "pointer", minHeight: "44px", display: "inline-flex", alignItems: "center" }}>Edit</summary>

              <p className="section-head">Sign-in PIN</p>
              <p className="muted">
                {kid.has_pin
                  ? kid.username
                    ? "PIN is set. They sign in at Kid sign in with their username and this PIN."
                    : "PIN is set. They sign in with the family code, their name and this PIN until you pick a username."
                  : "No PIN yet. Set a 4-digit PIN so they can sign in on their own device."}
              </p>
              <PinForm childId={kid.id} hasPin={!!kid.has_pin} action={setKidPin} />

              <p className="section-head">Avatar</p>
              <p className="muted">The picture shown on &quot;Who&apos;s reading?&quot;. Kids can also pick their own on their page.</p>
              <AvatarPicker childId={kid.id} current={kid.avatar} action={setKidAvatarByParent} />

              {kid.username && (
                <>
                  <p className="section-head">Username</p>
                  <p className="muted">
                    Now: {kid.username}. A new one must be a nickname, not their real name. You can change it up to 3
                    times in 30 days; the old one can&apos;t be taken by anyone else for 30 days.
                  </p>
                  <form action={changeKidUsername} className="inline-form">
                    <input type="hidden" name="child_id" value={kid.id} />
                    <label>
                      New username
                      <input name="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" autoComplete="off" autoCapitalize="none" />
                    </label>
                    <SubmitButton className="btn secondary" pendingLabel="Saving…">
                      Change username
                    </SubmitButton>
                  </form>
                </>
              )}

              <p className="section-head">Name</p>
              <form action={renameKid} className="inline-form">
                <input type="hidden" name="child_id" value={kid.id} />
                <label>
                  Name
                  <input name="display_name" required maxLength={40} defaultValue={kid.display_name} />
                </label>
                <SubmitButton pendingLabel="Saving…">
                  Rename
                </SubmitButton>
              </form>
              {/* P453 (Matt, Dec 14): confirm a rename next to this kid's Name form, naming the kid by its saved name (kid id from the URL, only if it is this family's kid). */}
              {params.renamed === kid.id && (
                <p className="unlocked" role="status" id={`name-${kid.id}`} style={{ margin: "0.35rem 0 0" }}>Renamed to {kid.display_name}.</p>
              )}

              <p className="section-head">Age</p>
              <p className="muted">
                {kid.age != null ? `Age ${kid.age}. ` : "No age saved. "}
                Kids under 13 (or with no age) see the curated classics, without full-catalog search. Kids 13 and older can get
                full-catalog search on the web. The iPhone app never offers full-catalog search.
              </p>
              <form action={setKidAge} className="inline-form">
                <input type="hidden" name="child_id" value={kid.id} />
                <label>
                  Age (blank = not saved)
                  <input name="age" type="number" inputMode="numeric" min={MIN_KID_AGE} max={MAX_KID_AGE} step={1} defaultValue={kid.age ?? ""} />
                </label>
                <SubmitButton pendingLabel="Saving…">
                  Save age
                </SubmitButton>
              </form>

              <p className="section-head">Daily reading goal</p>
              <form action={setDailyGoal} className="inline-form">
                <input type="hidden" name="child_id" value={kid.id} />
                <label>
                  Pages a day
                  <input name="pages" type="number" min={MIN_DAILY_GOAL_PAGES} max={MAX_DAILY_GOAL_PAGES} step="1" defaultValue={dailyGoalPages(kid.daily_goal_pages)} required />
                </label>
                <SubmitButton pendingLabel="Saving…">
                  Save goal
                </SubmitButton>
              </form>
              {/* P452 (Matt, Dec 14): confirm a saved daily goal next to this kid's goal form (kid id from the URL, only if it is this family's kid). */}
              {params.goal === "saved" && params.kid === kid.id && (
                <p className="unlocked" role="status" id={`goal-${kid.id}`} style={{ margin: "0.35rem 0 0" }}>Daily goal saved.</p>
              )}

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
                  {kid.can_self_purchase ? "Can buy books: On (tap to turn off)" : "Can buy books: Off (tap to turn on)"}
                </button>
              </form>

              {inApp || kidIsUnder13(kid.age) ? (
                <p className="muted" style={{ margin: "0 0 0.35rem" }}>
                  {inApp
                    ? "The app shows the curated classics. Full-catalog search is not offered here."
                    : "Full-catalog search is only for kids 13 and older. This kid sees the curated classics. Save an age of 13 or more under Age (above) to change that."}
                </p>
              ) : (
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
                    {kid.can_browse_adult ? "Full catalog: On (tap to turn off)" : "Full catalog: Off (tap to turn on)"}
                  </button>
                </form>
              )}

              <form action={toggleShowRewardCodes} className="stack">
                <input type="hidden" name="child_id" value={kid.id} />
                {kid.show_reward_codes && <input type="hidden" name="show_reward_codes" value="" />}
                {!kid.show_reward_codes && <input type="hidden" name="show_reward_codes" value="on" />}
                <p className="muted" style={{ margin: "0 0 0.35rem" }}>
                  {kid.show_reward_codes
                    ? "This kid can see gift card links and codes."
                    : "Gift card links are hidden from this kid."}
                  {" "}Older kids can open their own gift cards. Leave off for younger kids; you&apos;ll see the link on your dashboard.
                </p>
                <button type="submit" className="btn secondary">
                  {kid.show_reward_codes ? "Gift card links: On (tap to turn off)" : "Gift card links: Off (tap to turn on)"}
                </button>
              </form>

              {robloxPerksEnabled() && (
                <RobloxPerksCard
                  childId={kid.id}
                  kidName={kid.display_name}
                  confirmId={params.rbx_kid === kid.id ? params.rbx_id : undefined}
                  notice={params.kid === kid.id ? params.rbx : undefined}
                />
              )}
              {/* Game accounts mothballed — re-enable when automated payouts are ready
              <p className="section-head">Game accounts</p>
              <p className="muted">Usernames and player IDs for future automated reward delivery.</p>
              */}
              <RemoveKidForm
                childId={kid.id}
                displayName={kid.display_name}
                linked={kid.linked}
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

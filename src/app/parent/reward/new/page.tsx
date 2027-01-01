import Link from "next/link";
import { ParentHeader } from "@/app/parent/header";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { sql } from "@/lib/db";
import RewardForm from "../../reward-form";
import RewardEditor from "../../reward-editor";
import { pagesText } from "@/lib/goal-pages";
import { ensurePageLog } from "@/lib/page-log";
import { parseRewardEditDefaults, parseRewardFormDefaults } from "@/lib/reward-form-state";
import { assignmentRewardDefaults } from "@/lib/assignment-reward";
import { shownError } from "@/lib/form-error";
import { isUuid } from "@/lib/ids";
import { criteriaLabel, rewardDisplayName } from "@/lib/reward-text";
import { clearingFunds, clearingLine } from "@/lib/clearing-funds";

export const metadata = { title: "Rewards" };

function progressText(reward: {
  status: string;
  criteria_type: string;
  scope: string;
  mode: string | null;
  pages: number | null;
  pages_at_create: number | null;
  read_this: number;
  read_across: number;
  current_page: number;
}) {
  if (reward.status !== "active" || !reward.pages) return "";
  if (reward.criteria_type === "daily_streak") return "";
  const goal = Number(reward.pages);
  const base = Number(reward.pages_at_create ?? 0) || 0;
  const raw =
    reward.scope === "any"
      ? Number(reward.read_across) - base
      : reward.mode === "read"
        ? Number(reward.read_this) - base
        : Number(reward.current_page);
  const shown = Math.min(Math.max(0, raw), goal);
  return `${shown} of ${pagesText(goal)} · `;
}

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

// P469 (Matt, Dec 14): friendly reward status labels instead of the raw status words.
function rewardStatusLabel(status: string, usedAt?: string | null) {
  if (status === "active") return "Waiting";
  // P602: a reward the parent marked used is "Used". A kid hiding a reward only sets kid_hidden_at, so it stays "Unlocked" here.
  if (status === "unlocked") return usedAt ? "Used" : "Unlocked";
  const words = String(status ?? "").replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "";
}

export default async function RewardAdminPage({
  searchParams
}: {
  searchParams: Promise<{ added?: string; saved?: string; status?: string; error?: string; src?: string; n?: string; [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const added = params.added === "1";
  const removed = params.removed === "1";
  // P448 (Matt, Dec 14): "Reward saved." next to the reward just saved with "Save changes" (?saved=<reward id>).
  const savedId = typeof params.saved === "string" && isUuid(params.saved) ? params.saved : "";
  // P194: only a message LitLoot signed is shown; made-up ?error= text is ignored.
  const rawError = shownError(params.error, params.es);
  // P99: a failed "Set a reward" save (src=new) shows its message in the form, beside Save, with the
  // parent's choices put back. Errors from other forms (editing a reward) keep the banner at the top.
  const fromCreate = params.src === "new";
  // P179: a failed "Save changes" (src=edit) reopens that reward's editor with the message and the
  // parent's values. If that reward is no longer active, the message falls back to the top banner.
  const editState = parseRewardEditDefaults(params);
  const createError = fromCreate ? rawError : "";
  const formDefaults = fromCreate ? parseRewardFormDefaults(params) : {};
  const statusFilter = params.status === "unlocked" ? "unlocked" : params.status === "all" ? "all" : "active";
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensurePageLog();

  const kids = (await db`
    SELECT id, display_name
    FROM children
    WHERE household_id = ${household.household_id}::uuid
    ORDER BY display_name
  `) as { id: string; display_name: string }[];
  const rates = (await db`SELECT gift_multiplier FROM admin_rates LIMIT 1`) as { gift_multiplier: string }[];
  const markup = Number(rates[0]?.gift_multiplier || 1.2);
  const books = (await db`
    SELECT id, title FROM books
    WHERE books.slug NOT LIKE 'gutenberg-%'
       OR EXISTS (
         SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
         WHERE kb.book_id = books.id AND c.household_id = ${household.household_id}::uuid)
    ORDER BY title
  `) as {
    id: string;
    title: string;
  }[];
  const shelfRows = (await db`
    SELECT kb.child_id::text AS child_id, b.id::text AS id, b.title
    FROM kid_books kb
    JOIN books b ON b.id = kb.book_id
    JOIN children c ON c.id = kb.child_id
    WHERE c.household_id = ${household.household_id}::uuid
    ORDER BY b.title
  `) as { child_id: string; id: string; title: string }[];
  const shelves: Record<string, { id: string; title: string }[]> = {};
  for (const row of shelfRows) {
    (shelves[row.child_id] ??= []).push({ id: row.id, title: row.title });
  }

  const rewards = (await db`
    SELECT r.id, r.face_value, r.reward_type, r.status, r.used_at::text AS used_at, r.cost_cents,
           r.shortfall_cents, r.child_id, r.criteria_type, r.scope,
           r.book_id::text AS book_id,
           (r.criteria_json->>'pages')::int AS pages,
           (r.criteria_json->>'days')::int AS days,
           r.criteria_json->>'mode' AS mode,
           (r.criteria_json->>'pages_at_create')::int AS pages_at_create,
           COALESCE((SELECT SUM(pl.pages) FROM page_log pl WHERE pl.child_id = r.child_id AND pl.book_id = r.book_id), 0)::int AS read_this,
           COALESCE((SELECT SUM(pl.pages) FROM page_log pl WHERE pl.child_id = r.child_id), 0)::int AS read_across,
           r.criteria_json->>'tremendous_product_id' AS product_id,
           (r.criteria_json->>'tremendous_amount')::int AS product_amount,
           c.display_name, b.title,
           COALESCE(p.max_location, 0) AS current_page
    FROM rewards r
    JOIN children c ON c.id = r.child_id
    LEFT JOIN books b ON b.id = r.book_id
    LEFT JOIN progress p ON p.child_id = r.child_id AND p.book_id = r.book_id
    WHERE r.household_id = ${household.household_id}::uuid
    ORDER BY r.created_at DESC
  `) as {
    id: string;
    face_value: string;
    reward_type: string;
    status: string;
    used_at: string | null;
    cost_cents: number;
    shortfall_cents: number;
    child_id: string;
    criteria_type: string;
    scope: string;
    pages: number | null;
    days: number | null;
    mode: string | null;
    pages_at_create: number | null;
    read_this: number;
    read_across: number;
    product_id: string | null;
    product_amount: number | null;
    display_name: string;
    title: string | null;
    book_id: string | null;
    current_page: number;
  }[];

  const editTarget = editState && rawError
    ? rewards.find((r) => r.id === editState.rewardId && r.status === "active")
    : undefined;
  const formError = fromCreate || editTarget ? "" : rawError;

  const availableCents = Number((household as { pot_available_cents?: number }).pot_available_cents ?? 0);
  const allocatedCents = rewards
    .filter((r) => r.status === "active")
    .reduce((n, r) => n + Number(r.cost_cents), 0);
  // P535: display only, same line as the dashboard: how much can pay for gift cards now vs. still clearing.
  let clearingText: string | null = null;
  try {
    clearingText = clearingLine(availableCents, await clearingFunds(household.household_id));
  } catch {
    clearingText = null;
  }
  // P591: errors from a failed save restore the parent's own choices; otherwise an assignment link can prefill the form.
  const assignmentDefaults = fromCreate ? {} : assignmentRewardDefaults(params, kids);
  const fromAssignment = !!assignmentDefaults.kid;
  const filtered = statusFilter === "all" ? rewards : rewards.filter((r) => r.status === statusFilter);
  // P441: group by the kid's id, not the name, so two kids in the family with the same name each get
  // their own heading and their rewards are not mixed together (same idea as P363/P364 for classes).
  const byKid = new Map<string, typeof filtered>();
  for (const r of filtered) {
    const list = byKid.get(r.child_id) ?? [];
    list.push(r);
    byKid.set(r.child_id, list);
  }

  return (
    <main>
      <ParentHeader back />
      {formError && <div className="warning" role="alert">{formError}</div>}
      <h1>Rewards</h1>
      {added && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">Reward added.</p>
        </div>
      )}
      {/* P455 (Matt, Dec 14): confirm a removed reward. */}
      {removed && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">Reward removed.</p>
        </div>
      )}

      <div className="card">
        <h2 style={{ fontWeight: 700 }}>Set a reward</h2>
        {kids.length === 0 ? (
          <p><Link href="/parent/kid/new">Add a kid first.</Link></p>
        ) : (
          <>
            {clearingText && <p className="muted" style={{ fontSize: "0.85rem" }}>{clearingText}</p>}
            <RewardForm
              key={createError ? `err-${String(params.n ?? "")}` : fromAssignment ? JSON.stringify(assignmentDefaults) : "new"}
              kids={kids}
              books={books}
              shelves={shelves}
              markup={markup}
              availableCents={availableCents}
              allocatedCents={allocatedCents}
              error={createError}
              defaults={fromAssignment ? assignmentDefaults : formDefaults}
              fromAssignment={fromAssignment}
              assignmentPagesOverLimit={fromAssignment && assignmentDefaults.goal === "reach" && assignmentDefaults.pages === ""}
            />
          </>
        )}
      </div>

      <div className="card">
        <h2 style={{ fontWeight: 700 }}>Existing rewards</h2>
        <p style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", margin: "0.4rem 0 0.8rem" }}>
          <Link href="/parent/reward/new?status=active" className={statusFilter === "active" ? "btn btn-sm" : "btn secondary btn-sm"}>Waiting</Link>
          <Link href="/parent/reward/new?status=unlocked" className={statusFilter === "unlocked" ? "btn btn-sm" : "btn secondary btn-sm"}>Unlocked</Link>
          <Link href="/parent/reward/new?status=all" className={statusFilter === "all" ? "btn btn-sm" : "btn secondary btn-sm"}>All</Link>
        </p>
        {filtered.length === 0 ? (
          <p>{statusFilter === "unlocked" ? "No unlocked rewards." : statusFilter === "all" ? "No rewards yet." : "No waiting rewards."}</p>
        ) : (
          Array.from(byKid.entries()).map(([kidId, list]) => (
            <div key={kidId} style={{ marginBottom: "1.25rem" }}>
              <h3 style={{ fontWeight: 700, margin: "0.75rem 0 0.4rem", color: "var(--ink)" }}>{list[0].display_name}</h3>
              {list.map((reward) => (
                <div key={reward.id} id={`reward-${reward.id}`} className="reward-item" style={{ marginBottom: "0.6rem" }}>
                  <div>
                    <span>{rewardDisplayName(reward.face_value, reward.reward_type)}</span>
                    {" for "}
                    {criteriaLabel(
                      reward.criteria_type,
                      reward.pages,
                      reward.title,
                      reward.scope,
                      reward.mode,
                      reward.days
                    )}
                    {" "}
                    <span
                      style={{
                        fontSize: "0.8rem",
                        padding: "0.1rem 0.4rem",
                        borderRadius: "4px",
                        background: reward.status === "unlocked" ? "#e8f5e9" : "#f5f5f5",
                        color: reward.status === "unlocked" ? "#2e7d32" : "var(--muted)"
                      }}
                    >
                      {rewardStatusLabel(reward.status, reward.used_at)}
                    </span>
                  </div>
                  <div style={{ fontSize: "0.85rem", color: "var(--muted)", marginTop: "0.15rem" }}>
                    {progressText(reward)}
                    {money(Number(reward.cost_cents))} from balance
                    {Number(reward.shortfall_cents) > 0
                      ? ` · short ${money(Number(reward.shortfall_cents))}`
                      : ""}
                  </div>
                  {editTarget?.id === reward.id ? (
                    <RewardEditor
                      key={`err-${String(params.n ?? "")}`}
                      reward={reward}
                      markup={markup}
                      error={rawError}
                      defaults={editState?.values}
                    />
                  ) : (
                    <RewardEditor key={reward.id} reward={reward} markup={markup} />
                  )}
                  {savedId && savedId === reward.id && reward.status === "active" && (
                    <p className="unlocked" role="status" style={{ margin: "0.3rem 0 0" }}>Reward saved.</p>
                  )}
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    </main>
  );
}

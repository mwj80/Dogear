import { tremendousFundingSource } from "./config-safety";

const SANDBOX = "https://testflight.tremendous.com/api/v2";
const PROD = "https://api.tremendous.com/api/v2";

function baseUrl(key: string) {
  return key.startsWith("TEST_") ? SANDBOX : PROD;
}

type OrderPayload = {
  order?: {
    rewards?: {
      id?: string;
      delivery?: { link?: string; method?: string; status?: string };
    }[];
  };
};

function linkFrom(data: OrderPayload): string | null {
  return data.order?.rewards?.[0]?.delivery?.link ?? null;
}

/** P229: time limits on every call to Tremendous, so a stalled call cannot hold a request open. */
const ORDER_TIMEOUT_MS = 20_000;
const LOOKUP_TIMEOUT_MS = 10_000;

/** P229: thrown by createTremendousLink when we cannot tell whether Tremendous created the order (the call timed
 *  out, the network failed, or Tremendous answered with a server error) and a lookup by external_id did not find it
 *  either. The caller must not refund and must not order again under a new id: the card stays retry-able, and a
 *  retry or the dashboard check looks the order up first (and a repeat POST with the same external_id returns the
 *  original order, never a second one). */
export class TremendousUnknownOutcome extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TremendousUnknownOutcome";
  }
}

type Found = { state: "found"; link: string } | { state: "not_found" } | { state: "unknown" };

/** Look up an order by our external_id. "found" with a delivery link; "not_found" only when Tremendous says there is
 *  no such order (404); "unknown" for anything else (timeout, network error, server error, an order without a link).
 *  GET /orders omits the link; if the order exists we recover one with generate_link (issues a new link, does not
 *  create a second paid order). Never POST /orders. */
export async function findTremendousOrder(externalId: string): Promise<Found> {
  const key = process.env.TREMENDOUS_API_KEY;
  if (!key || !externalId) return { state: "not_found" };
  try {
    const res = await fetch(`${baseUrl(key)}/orders/${encodeURIComponent(externalId)}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    });
    if (res.status === 404) return { state: "not_found" };
    if (!res.ok) return { state: "unknown" };
    const data = (await res.json()) as OrderPayload;
    const direct = linkFrom(data);
    if (direct) return { state: "found", link: direct };
    const reward = data.order?.rewards?.[0];
    const method = reward?.delivery?.method;
    if (!reward?.id) return { state: "unknown" };
    if (method && method !== "LINK") return { state: "unknown" };
    const gen = await fetch(`${baseUrl(key)}/rewards/${encodeURIComponent(reward.id)}/generate_link`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    });
    if (!gen.ok) return { state: "unknown" };
    const body = (await gen.json()) as { reward?: { link?: string } };
    return body.reward?.link ? { state: "found", link: body.reward.link } : { state: "unknown" };
  } catch (err) {
    console.error("Tremendous lookup error", err instanceof Error ? err.message : err);
    return { state: "unknown" };
  }
}

/** Look up an existing order by the customer external_id. Returns a delivery link, or null. Never POST /orders. */
export async function getTremendousOrderLink(externalId: string): Promise<string | null> {
  const found = await findTremendousOrder(externalId);
  return found.state === "found" ? found.link : null;
}

export async function createTremendousLink(opts: {
  amount: number;
  productId: string;
  recipientName: string;
  recipientEmail: string;
  externalId: string;
}): Promise<string | null> {
  const key = process.env.TREMENDOUS_API_KEY;
  if (!key) return null;

  // P346: a sandbox key may use the built-in sandbox funding source (unchanged). A live key must bring its own
  // TREMENDOUS_FUNDING_SOURCE: without it no order is placed, nothing is charged, and the card takes the normal
  // failed path (the caller returns the money / keeps the card retry-able). Only the setting NAME is logged.
  const fs = tremendousFundingSource(key);
  if (!fs.ok) {
    console.error("[config] LIVE Tremendous order refused:", fs.reason, "(no order placed)", opts.externalId);
    return null;
  }
  const funding = fs.id;

  const body = {
    external_id: opts.externalId,
    payment: { funding_source_id: funding },
    reward: {
      value: { denomination: opts.amount, currency_code: "USD" },
      delivery: { method: "LINK" },
      recipient: {
        name: opts.recipientName,
        email: opts.recipientEmail
      },
      products: [opts.productId]
    }
  };

  let res: Response;
  try {
    res = await fetch(`${baseUrl(key)}/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ORDER_TIMEOUT_MS)
    });
  } catch (err) {
    // Timed out or the network failed: Tremendous may or may not have the order. Look it up before anything else.
    console.error("Tremendous request error", err instanceof Error ? err.message : err);
    return await linkOrUnknown(opts.externalId, "order call did not finish");
  }
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    console.error("Tremendous order failed", res.status, err.slice(0, 300));
    // A 4xx answer (bad product, not enough funds, bad request) means no order was made: the normal failure path.
    // A server error, a rate limit, a request timeout or a conflict may still have an order behind it.
    if (res.status >= 500 || res.status === 408 || res.status === 409 || res.status === 429) {
      return await linkOrUnknown(opts.externalId, `order call answered ${res.status}`);
    }
    return null;
  }
  try {
    const data = (await res.json()) as OrderPayload;
    const link = linkFrom(data);
    if (link) return link;
  } catch {
    // fall through: the order was created (2xx) but the answer could not be read
  }
  // 2xx with no parseable link: the order exists under this external_id.
  return await linkOrUnknown(opts.externalId, "order created without a readable link");
}

/** P229: after a call whose outcome is not known, look the order up by external_id; give its link, or throw
 *  TremendousUnknownOutcome so the caller neither refunds nor orders again. */
async function linkOrUnknown(externalId: string, why: string): Promise<string> {
  const found = await findTremendousOrder(externalId);
  if (found.state === "found") return found.link;
  throw new TremendousUnknownOutcome(`${why}; order ${found.state === "not_found" ? "not found yet" : "state unknown"}`);
}

/**
 * Cancel the reward of an order found by external_id. Returns "canceled",
 * "not_found" (no such order, or no API key) or "refused" (Tremendous would not
 * cancel it, e.g. already redeemed). Never creates an order.
 */
export async function cancelTremendousReward(
  externalId: string
): Promise<"canceled" | "not_found" | "refused"> {
  const key = process.env.TREMENDOUS_API_KEY;
  if (!key || !externalId) return "not_found";
  try {
    const res = await fetch(`${baseUrl(key)}/orders/${encodeURIComponent(externalId)}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    });
    if (res.status === 404) return "not_found";
    if (!res.ok) return "refused";
    const data = (await res.json()) as OrderPayload;
    const rewardId = data.order?.rewards?.[0]?.id;
    if (!rewardId) return "not_found";
    const cancel = await fetch(`${baseUrl(key)}/rewards/${encodeURIComponent(rewardId)}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    });
    if (cancel.ok) return "canceled";
    console.log("Tremendous cancel refused", externalId, cancel.status);
    return "refused";
  } catch (err) {
    console.error("Tremendous cancel error", err instanceof Error ? err.message : err);
    return "refused";
  }
}

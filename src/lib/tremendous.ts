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

/** Look up an existing order by the customer external_id. Returns a delivery link, or null.
 *  GET /orders omits the link; if the order exists we recover one with generate_link
 *  (issues a new link, does not create a second paid order). Never POST /orders. */
export async function getTremendousOrderLink(externalId: string): Promise<string | null> {
  const key = process.env.TREMENDOUS_API_KEY;
  if (!key || !externalId) return null;
  try {
    const res = await fetch(
      `${baseUrl(key)}/orders/${encodeURIComponent(externalId)}`,
      { headers: { Authorization: `Bearer ${key}` } }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as OrderPayload;
    const direct = linkFrom(data);
    if (direct) return direct;
    const reward = data.order?.rewards?.[0];
    const method = reward?.delivery?.method;
    if (!reward?.id) return null;
    if (method && method !== "LINK") return null;
    const gen = await fetch(
      `${baseUrl(key)}/rewards/${encodeURIComponent(reward.id)}/generate_link`,
      { method: "POST", headers: { Authorization: `Bearer ${key}` } }
    );
    if (!gen.ok) return null;
    const body = (await gen.json()) as { reward?: { link?: string } };
    return body.reward?.link ?? null;
  } catch (err) {
    console.error("Tremendous lookup error", err instanceof Error ? err.message : err);
    return null;
  }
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

  const funding = process.env.TREMENDOUS_FUNDING_SOURCE || "422B4WJW7GT7";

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

  try {
    const res = await fetch(`${baseUrl(key)}/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const err = await res.text();
      console.error("Tremendous order failed", res.status, err.slice(0, 300));
      return null;
    }
    const data = (await res.json()) as OrderPayload;
    const link = linkFrom(data);
    if (link) return link;
    // 201 with no parseable link: the order may still exist under this external_id.
    return await getTremendousOrderLink(opts.externalId);
  } catch (err) {
    console.error("Tremendous request error", err);
    return null;
  }
}

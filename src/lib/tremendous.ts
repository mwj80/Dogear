const SANDBOX = "https://testflight.tremendous.com/api/v2";
const PROD = "https://api.tremendous.com/api/v2";

function baseUrl(key: string) {
  return key.startsWith("TEST_") ? SANDBOX : PROD;
}

type OrderPayload = {
  order?: { rewards?: { delivery?: { link?: string } }[] };
};

function linkFrom(data: OrderPayload): string | null {
  return data.order?.rewards?.[0]?.delivery?.link ?? null;
}

/** Look up an existing order by the customer external_id. Returns the delivery link, or null. */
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
    return linkFrom(data);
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

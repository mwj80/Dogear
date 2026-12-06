import type { Review, Flag } from "@/lib/review-signals";

const BADGE: Record<Flag, { text: string; color: string }> = {
  ok: { text: "✓ Looks normal", color: "#2e7d32" },
  check: { text: "⚠ Check this", color: "#c62828" },
  info: { text: "–", color: "#666" }
};

/** One held card's decision signals: a summary line, then four short sections. */
export function ReviewSignals({ review }: { review: Review | undefined }) {
  if (!review) {
    return <p className="muted" style={{ margin: "0.3rem 0" }}>Review details could not be loaded. Check this family in Stripe before approving.</p>;
  }
  return (
    <div style={{ margin: "0.4rem 0", padding: "0.5rem 0.7rem", background: "#f7f7f7", borderRadius: 6 }}>
      <p style={{ margin: 0, fontWeight: 600, color: review.checks === 0 ? "#2e7d32" : "#c62828" }}>
        {review.checks === 0 ? "✓ " : "⚠ "}{review.summary}
      </p>
      {review.sections.map((s) => (
        <div key={s.key} style={{ marginTop: "0.35rem" }}>
          <div style={{ fontWeight: 600 }}>{s.title}</div>
          <ul style={{ margin: "0.1rem 0 0", paddingLeft: "1.1rem" }}>
            {s.signals.map((sig, n) => (
              <li key={n} style={{ margin: "0.1rem 0" }}>
                <span style={{ color: BADGE[sig.flag].color, fontWeight: sig.flag === "info" ? 400 : 600 }}>{BADGE[sig.flag].text}</span>{" "}
                <strong>{sig.label}:</strong> {sig.text}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

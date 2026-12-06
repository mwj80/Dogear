import { FROZEN_PARENT_NOTICE } from "@/lib/fraud";

/** Banner at the top of parent pages when the household is frozen. */
export function FrozenNotice() {
  return (
    <div className="card" style={{ borderColor: "#d32f2f" }} role="status">
      <p className="overdue">{FROZEN_PARENT_NOTICE}</p>
    </div>
  );
}

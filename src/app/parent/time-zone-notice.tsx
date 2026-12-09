"use client";

import { useEffect, useState } from "react";
import { saveFamilyTimeZone } from "./actions";

/**
 * P186: reading days follow the family's time zone. When this device's zone differs from the one
 * saved for the family, offer to save it. Nothing changes until the parent presses the button.
 */
export function TimeZoneNotice({ zones, changeAllowedOn = null }: { zones: string[]; changeAllowedOn?: string | null }) {
  const [device, setDevice] = useState("");
  useEffect(() => {
    try {
      setDevice(Intl.DateTimeFormat().resolvedOptions().timeZone || "");
    } catch {
      setDevice("");
    }
  }, []);
  if (!device || zones.length === 0) return null;
  if (zones.length === 1 && zones[0] === device) return null;
  const current = zones.length === 1 ? zones[0].replace(/_/g, " ") : "more than one time zone";
  return (
    <div className="card" style={{ borderColor: "#f9a825" }}>
      <p style={{ margin: 0 }}>
        Reading days for your kids follow {current}. This device is set to {device.replace(/_/g, " ")}.
      </p>
      {changeAllowedOn ? (
        // P204: a change is locked (30-day limit), so no button; say when it opens up instead.
        <p style={{ margin: "0.5rem 0 0" }}>
          The family time zone was changed recently, so it can&apos;t be changed again yet. You can change it again on {changeAllowedOn}.
        </p>
      ) : (
        <form action={saveFamilyTimeZone} style={{ marginTop: "0.5rem" }}>
          <input type="hidden" name="time_zone" value={device} />
          <button type="submit" className="btn secondary">Use {device.replace(/_/g, " ")} for reading days</button>
        </form>
      )}
      <p className="muted" style={{ margin: "0.4rem 0 0", fontSize: "0.85rem" }}>
        Days already read stay as they were. Gift card daily limits still use New York time.
      </p>
    </div>
  );
}

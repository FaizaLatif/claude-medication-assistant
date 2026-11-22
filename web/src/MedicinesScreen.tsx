// Screen 3: my medicines (current or stopped), and a backup download.
// Uses GET /api/medications: no Claude call.
import { useEffect, useState } from "react";
import { ApiError, FOOD_LABEL, SLOT_LABEL, getMedications, type Medication } from "./api";

type Filter = "current" | "stopped";

// "2026-11-22" -> "22 Nov 2026"
const niceDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function whenToTake(m: Medication): string {
  if (m.timing_type === "times_of_day") return (m.times_of_day ?? []).map((s) => SLOT_LABEL[s]).join(", ");
  if (m.timing_type === "every_x_hours") {
    return `Every ${m.every_hours} hours${m.first_dose_time ? `, from ${m.first_dose_time}` : ""}`;
  }
  return "When needed";
}

export function MedicinesScreen() {
  const [filter, setFilter] = useState<Filter>("current");
  const [medicines, setMedicines] = useState<Medication[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    setMedicines(undefined);
    setError(undefined);
    getMedications(filter)
      .then((list) => !cancelled && setMedicines(list))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : String(e)));
    return () => { cancelled = true; };
  }, [filter]);

  return (
    <>
      <h1>Medicines</h1>

      <div className="segmented" role="group" aria-label="Show">
        {(["current", "stopped"] as const).map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === "current" ? "Current" : "Stopped"}
          </button>
        ))}
      </div>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {!error && !medicines && <p className="muted">Loading…</p>}
      {medicines?.length === 0 && (
        <p className="muted">{filter === "current" ? "No current medicines. Add one in Chat." : "No stopped medicines."}</p>
      )}

      <ul className="card-list">
        {medicines?.map((m) => (
          <li key={m.id} className="card">
            <h2 className="card-title">
              {m.name} <span className="card-dose">{m.dose}</span>
            </h2>
            <dl className="facts">
              <dt>When</dt><dd>{whenToTake(m)}</dd>
              {FOOD_LABEL[m.with_food] && (<><dt>Food</dt><dd>{FOOD_LABEL[m.with_food]}</dd></>)}
              {m.status === "current" ? (
                <><dt>Until</dt><dd>{m.end_date ? niceDate(m.end_date) : "Ongoing"}</dd></>
              ) : (
                <>
                  <dt>Stopped</dt><dd>{m.stop_date ? niceDate(m.stop_date) : "—"}</dd>
                  {m.stop_reason && (<><dt>Why</dt><dd>{m.stop_reason}</dd></>)}
                </>
              )}
              {m.reason && (<><dt>For</dt><dd>{m.reason}</dd></>)}
              {m.prescribed_by && (<><dt>By</dt><dd>{m.prescribed_by}</dd></>)}
            </dl>
          </li>
        ))}
      </ul>

      <section className="backup">
        <h2>Backup</h2>
        <p className="muted">All your medicines, profile and settings in one file. Keep it somewhere safe.</p>
        {/* A plain link: the server sends it as a download (GET /api/backup). */}
        <a className="button button-secondary" href="/api/backup" download>
          Download backup
        </a>
      </section>
    </>
  );
}

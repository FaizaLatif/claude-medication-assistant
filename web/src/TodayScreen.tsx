// Screen 1: Today. My doses for today in time order, with "Now" highlighted
// and the next dose at the top. Uses GET /api/schedule/today: no Claude call,
// so it's instant and free.
import { useEffect, useState, type ReactNode } from "react";
import { ApiError, FOOD_LABEL, SLOT_LABEL, getTodaySchedule, type Schedule, type ScheduledMedicine } from "./api";

// A dose counts as "Now" from 60 minutes before to 60 minutes after its time:
// the same "within about an hour" the assistant uses for "what do I take now?".
const NOW_WINDOW_MINUTES = 60;

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const names = (meds: ScheduledMedicine[]) => meds.map((m) => `${m.name} ${m.dose}`).join(", ");

// The current time, updated every 30 seconds, so "Now" moves along by itself.
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function TodayScreen({ onOpenChat }: { onOpenChat: () => void }) {
  const now = useNow();
  const today = localDate(now);
  const [schedule, setSchedule] = useState<Schedule>();
  const [error, setError] = useState<string>();

  // Load the schedule when the screen opens, and again after midnight (`today` changes).
  useEffect(() => {
    let cancelled = false;
    setError(undefined);
    getTodaySchedule()
      .then((s) => !cancelled && setSchedule(s))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : String(e)));
    return () => { cancelled = true; };
  }, [today]);

  const heading = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

  if (error) {
    return (
      <>
        <h1>{heading}</h1>
        <p className="notice notice-error" role="alert">{error}</p>
      </>
    );
  }
  if (!schedule) {
    return (
      <>
        <h1>{heading}</h1>
        <p className="muted">Loading…</p>
      </>
    );
  }

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const doses = schedule.doses.map((dose) => {
    const diff = toMinutes(dose.time) - nowMinutes; // minutes from now (negative = earlier)
    const state = Math.abs(diff) <= NOW_WINDOW_MINUTES ? "now" : diff < 0 ? "past" : "later";
    return { ...dose, diff, state };
  });
  const next = doses.find((d) => d.diff > 0); // the first dose still to come
  // Where the "Now" line goes: before the first dose that is later than now.
  const nowLineAt = next ? doses.indexOf(next) : doses.length;

  return (
    <>
      <h1>{heading}</h1>

      <section className="next-card" aria-live="polite">
        {next ? (
          <>
            <span className="next-label">Next</span>
            <span className="next-text">
              {names(next.medicines)} <span className="nowrap">at {next.time}</span>
            </span>
          </>
        ) : (
          <span className="next-text">
            {doses.length ? "No more doses today." : "Nothing scheduled for today."}
          </span>
        )}
      </section>

      {schedule.first_dose_time_unknown.length > 0 && (
        <section className="notice">
          <p>
            <strong>Time of the first dose not set:</strong>{" "}
            {schedule.first_dose_time_unknown
              .map((m) => `${m.name} ${m.dose}${m.every_hours ? ` (every ${m.every_hours} hours)` : ""}`)
              .join(", ")}
            .
          </p>
          <button className="button button-secondary" onClick={onOpenChat}>Tell the assistant</button>
        </section>
      )}

      {doses.length > 0 && (
        <ol className="timeline" aria-label="Today's doses">
          {doses.map((dose, i) => (
            <WithNowLine key={dose.time} showNowLine={i === nowLineAt} nowText={clock(now)}>
              <li className={`dose dose-${dose.state}`}>
                <div className="dose-time">
                  <span className="time">{dose.time}</span>
                  {dose.state === "now" && <span className="badge">Now</span>}
                </div>
                <div className="dose-body">
                  {/* Morning / Lunch / ... or, for "every X hours" medicines, no part of the day */}
                  <span className="slot">{dose.slot ? SLOT_LABEL[dose.slot] : "Interval dose"}</span>
                  <ul className="dose-meds">
                    {dose.medicines.map((m) => (
                      <li key={m.id}>
                        <span className="med-name">{m.name}</span> {m.dose}
                        {FOOD_LABEL[m.with_food] && <span className="food"> · {FOOD_LABEL[m.with_food]}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            </WithNowLine>
          ))}
          {nowLineAt === doses.length && <NowLine text={clock(now)} />}
        </ol>
      )}

      {schedule.if_needed.length > 0 && (
        <section>
          <h2>If needed</h2>
          <ul className="card-list">
            {schedule.if_needed.map((m) => (
              <li key={m.id} className="card">
                <span className="med-name">{m.name}</span> {m.dose}
                {FOOD_LABEL[m.with_food] && <span className="food"> · {FOOD_LABEL[m.with_food]}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// The thin "Now 14:05" line between the earlier and the later doses.
function NowLine({ text }: { text: string }) {
  return (
    <li className="now-line" aria-label={`Now, ${text}`}>
      <span>Now · {text}</span>
    </li>
  );
}

// A dose row, with the Now line in front of it when it's the first later dose.
function WithNowLine({ showNowLine, nowText, children }: { showNowLine: boolean; nowText: string; children: ReactNode }) {
  return (
    <>
      {showNowLine && <NowLine text={nowText} />}
      {children}
    </>
  );
}

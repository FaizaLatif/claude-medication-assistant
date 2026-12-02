// Reads and writes my data: medications, profile and settings.
//
// Two places it can live, with the SAME functions for the rest of the app:
//   - DATABASE_URL set (e.g. a Neon database): Postgres, see db.ts
//   - not set: JSON files data/medications.json, data/profile.json and
//     data/settings.json (plain JSON, so I can open them in VS Code)
// The tests call setDataFolders(), which always means JSON files in a
// temporary folder, so they never touch my real data or my database.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, db } from "./db.js";

// ---------------------------------------------------------------------------
// Where the data lives. Normally data/ and exports/ in the project (worked out
// from this file's location, so it works from any folder). The tests switch to
// a temporary folder with setDataFolders(), so they never touch my real data.
// ---------------------------------------------------------------------------
let dataDir = fileURLToPath(new URL("../data/", import.meta.url));
let exportsDir = fileURLToPath(new URL("../exports/", import.meta.url));
let forceJsonFiles = false;

export function setDataFolders(newDataDir: string, newExportsDir: string): void {
  dataDir = newDataDir;
  exportsDir = newExportsDir;
  forceJsonFiles = true; // the tests: JSON files, even if DATABASE_URL is set
}
export const getExportsDir = () => exportsDir;

const usePostgres = () => !forceJsonFiles && Boolean(process.env.DATABASE_URL);

// For the start-up line, e.g. "Postgres (DATABASE_URL)". Also connects (and
// creates the tables), so a wrong DATABASE_URL shows up at start, not later.
export async function initStorage(): Promise<string> {
  if (!usePostgres()) return `JSON files in ${dataDir}`;
  await db();
  return "Postgres (DATABASE_URL)";
}

// Close the database connections (the terminal chat and scripts call this
// before exiting; otherwise Node waits for idle connections to time out).
export async function closeStorage(): Promise<void> {
  if (usePostgres()) await closeDb();
}

// When my data last changed (any save). An export made AFTER this is still
// up to date, so it can be sent again instead of made again (export.ts).
// Starts at "now": after a restart nothing older is trusted.
let lastChange = Date.now();
export const getLastChange = () => lastChange;

const medicationsFile = () => join(dataDir, "medications.json");
const profileFile = () => join(dataDir, "profile.json");
const settingsFile = () => join(dataDir, "settings.json");

// One saved medication: what Claude sent, plus the fields our code adds.
export interface Medication {
  id: string;
  status: "current" | "stopped"; // never deleted: stopping only changes the status
  name: string;
  dose: string;
  timing_type: "times_of_day" | "every_x_hours" | "when_needed";
  times_of_day: ("morning" | "lunch" | "evening" | "bedtime")[] | null;
  every_hours: number | null;
  // "HH:MM" of the first dose on start_date, for every_x_hours medicines.
  // Optional (?) because entries saved before Step 5 don't have it.
  first_dose_time?: string | null;
  with_food: "with_food" | "without_food" | "not_specified";
  start_date: string; // "YYYY-MM-DD"
  duration_days: number | null; // null = ongoing
  end_date: string | null; // last day to take it; null = ongoing
  reason: string | null;
  // Who prescribed it, e.g. "Dentist" or "Self / over the counter".
  // Optional (?) because entries saved before Step 6 don't have it.
  prescribed_by?: string | null;
  // Only filled in when stopped. Optional (?) so older saved entries still fit.
  stop_date?: string; // "YYYY-MM-DD"
  stop_reason?: string;
}

export async function loadMedications(): Promise<Medication[]> {
  if (usePostgres()) {
    const { rows } = await (await db()).query<{ data: Medication }>(
      "SELECT data FROM medications ORDER BY position, id",
    );
    return rows.map((row) => row.data);
  }
  try {
    const text = await readFile(medicationsFile(), "utf8");
    return JSON.parse(text) as Medication[];
  } catch (err) {
    // First run: the file doesn't exist yet, so create it with an empty list.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      await saveMedications([]);
      return [];
    }
    throw err; // any other problem (e.g. broken JSON) should be shown, not hidden
  }
}

export async function saveMedications(medications: Medication[]): Promise<void> {
  lastChange = Date.now();
  if (usePostgres()) {
    // ONE statement for the whole list: each medicine becomes a row (insert),
    // or replaces its row (same id). It never deletes rows: medicines are never
    // deleted (stopping only changes the status), so even a bug that passed a
    // shorter list couldn't lose any.
    await (await db()).query(
      `INSERT INTO medications (id, position, data)
       SELECT m->>'id', (n - 1)::integer, m
       FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS list(m, n)
       ON CONFLICT (id) DO UPDATE
         SET position = EXCLUDED.position, data = EXCLUDED.data, updated_at = now()
         WHERE medications.data IS DISTINCT FROM EXCLUDED.data
            OR medications.position IS DISTINCT FROM EXCLUDED.position`,
      [JSON.stringify(medications)],
    );
    return;
  }
  await mkdir(dirname(medicationsFile()), { recursive: true }); // create data/ if missing
  await writeFile(medicationsFile(), JSON.stringify(medications, null, 2) + "\n", "utf8");
}

// ---------------------------------------------------------------------------
// Profile: my name, allergies and notes.
// Empty until something is saved; changed with the update_profile tool.
// ---------------------------------------------------------------------------
export interface Profile {
  name: string | null;
  allergies: string[];
  // "unknown" = never asked, "none_known" = the user said they have no known
  // allergies, "has_allergies" = the list above is not empty.
  // (An empty list alone can't tell "none" apart from "never asked".)
  allergy_status: "unknown" | "none_known" | "has_allergies";
  notes: string[];
}

const emptyProfile = (): Profile => ({ name: null, allergies: [], allergy_status: "unknown", notes: [] });

// Profiles saved before allergy_status existed: work it out from the list.
function withAllergyStatus(profile: Profile): Profile {
  profile.allergy_status ??= profile.allergies.length > 0 ? "has_allergies" : "unknown";
  return profile;
}

export async function loadProfile(): Promise<Profile> {
  if (usePostgres()) {
    // No row yet = empty profile. It isn't written until something is saved,
    // so `npm run import-json` can still copy my real profile in.
    const { rows } = await (await db()).query<{ data: Profile }>("SELECT data FROM profile WHERE id = 1");
    return rows[0] ? withAllergyStatus(rows[0].data) : emptyProfile();
  }
  try {
    return withAllergyStatus(JSON.parse(await readFile(profileFile(), "utf8")) as Profile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      const empty = emptyProfile();
      await saveProfile(empty);
      return empty;
    }
    throw err;
  }
}

export async function saveProfile(profile: Profile): Promise<void> {
  lastChange = Date.now();
  if (usePostgres()) {
    await (await db()).query(
      `INSERT INTO profile (id, data) VALUES (1, $1)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [JSON.stringify(profile)],
    );
    return;
  }
  await mkdir(dirname(profileFile()), { recursive: true });
  await writeFile(profileFile(), JSON.stringify(profile, null, 2) + "\n", "utf8");
}

// ---------------------------------------------------------------------------
// Settings: my usual clock time for each part of the day.
// JSON files: created with these defaults on the first run; edit the file to
// change them. Postgres: the defaults until a row is imported or added.
// ---------------------------------------------------------------------------
export interface Settings {
  slot_times: { morning: string; lunch: string; evening: string; bedtime: string }; // "HH:MM"
}

const DEFAULT_SETTINGS: Settings = {
  slot_times: { morning: "08:00", lunch: "13:00", evening: "20:00", bedtime: "23:00" },
};

// Settings are edited by hand, so check the times are really "HH:MM".
function checkedSettings(settings: Settings, where: string): Settings {
  for (const slot of ["morning", "lunch", "evening", "bedtime"] as const) {
    const time = settings.slot_times?.[slot];
    if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new Error(`${where}: ${slot} time "${time}" is not HH:MM (e.g. "08:00")`);
    }
  }
  return settings;
}

export async function loadSettings(): Promise<Settings> {
  if (usePostgres()) {
    const { rows } = await (await db()).query<{ data: Settings }>("SELECT data FROM settings WHERE id = 1");
    return rows[0] ? checkedSettings(rows[0].data, "settings table") : DEFAULT_SETTINGS;
  }
  try {
    return checkedSettings(JSON.parse(await readFile(settingsFile(), "utf8")) as Settings, "data/settings.json");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      await mkdir(dirname(settingsFile()), { recursive: true });
      await writeFile(settingsFile(), JSON.stringify(DEFAULT_SETTINGS, null, 2) + "\n", "utf8");
      return DEFAULT_SETTINGS;
    }
    throw err;
  }
}

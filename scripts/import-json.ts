// Copies my existing data/*.json into the Postgres database (DATABASE_URL).
//   npm run import-json
//
// Safe to run more than once: nothing is duplicated or overwritten.
//   - medicines: each one is copied only if its id isn't in the database yet
//   - profile, settings: copied only if the database doesn't have one yet
// So changes made in the app after the first import are kept.
// The JSON files are only read, never changed.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { closeDb, db } from "../src/db.js";
import type { Medication } from "../src/storage.js";

const DATA_DIR = fileURLToPath(new URL("../data/", import.meta.url));

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set in .env. Add your Neon connection string first.");
  process.exit(1);
}

// The file's contents, or undefined if it doesn't exist.
async function readJson<T>(name: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(DATA_DIR + name, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`data/${name}: ${err instanceof Error ? err.message : err}`);
  }
}

try {
  const pool = await db(); // also creates the tables if needed

  // Medicines: new ones go after any already in the database, in file order.
  const medications = (await readJson<Medication[]>("medications.json")) ?? [];
  const added = await pool.query<{ id: string }>(
    `INSERT INTO medications (id, position, data)
     SELECT m->>'id',
            (SELECT COALESCE(MAX(position) + 1, 0) FROM medications) + (n - 1)::integer,
            m
     FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS list(m, n)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [JSON.stringify(medications)],
  );
  console.log(`Medicines: ${added.rowCount} copied, ${medications.length - (added.rowCount ?? 0)} already there.`);

  // Profile and settings: one row each.
  for (const [table, file] of [["profile", "profile.json"], ["settings", "settings.json"]] as const) {
    const data = await readJson<object>(file);
    if (data === undefined) {
      console.log(`${table}: no data/${file}, nothing to copy.`);
      continue;
    }
    const result = await pool.query(
      `INSERT INTO ${table} (id, data) VALUES (1, $1) ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(data)],
    );
    console.log(`${table}: ${result.rowCount ? "copied" : "already there (not changed)"}.`);
  }
} catch (err) {
  console.error(`Import failed: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}

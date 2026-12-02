// The Postgres connection (used by storage.ts when DATABASE_URL is set, e.g.
// a Neon database). One "pool" of a few connections, shared by everything.
//
// The tables are made on first use if they don't exist yet. Each row keeps the
// whole object as jsonb (JSON stored by Postgres), so a new optional field
// works without changing the table, just like the JSON files.
//   medications  one row per medicine (id = the medicine's id)
//   profile      one row (id = 1)
//   settings     one row (id = 1)

import pg from "pg";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS medications (
  id         text PRIMARY KEY,
  position   integer NOT NULL,            -- keeps the list in the order it was saved
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS profile (
  id         integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),  -- only ever one row
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS settings (
  id         integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;

let pool: pg.Pool | undefined;
let ready: Promise<void> | undefined;

// The pool, with the tables made. Only the first call talks to the database
// to create them; later calls reuse that.
export async function db(): Promise<pg.Pool> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  pool ??= new pg.Pool({ connectionString: url, max: 5 });
  ready ??= pool.query(SCHEMA).then(
    () => undefined,
    (err: unknown) => {
      ready = undefined; // try again next time (e.g. the database was asleep)
      throw err;
    },
  );
  await ready;
  return pool;
}

// Close the connections, so a script or the terminal chat can exit straight away.
export async function closeDb(): Promise<void> {
  const open = pool;
  pool = undefined;
  ready = undefined;
  await open?.end();
}

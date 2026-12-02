// Checks the access code lock (src/auth.ts) through the real server routes.
//   npm run test:auth
// Free: no Claude call. It uses its own access code and an empty temporary
// data folder, so my real .env code and data/ are never used.

process.env.APP_ACCESS_CODE = "test-code-1234";
delete process.env.EXPORT_SKILL_ID; // exports as Markdown: free, no Claude call

import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localToday } from "../src/export.js";
import { saveProfile, setDataFolders } from "../src/storage.js";

const folder = await mkdtemp(join(tmpdir(), "med-auth-test-"));
setDataFolders(join(folder, "data"), join(folder, "exports"));
const { app } = await import("../src/server.js"); // after the env var is set

const server = app.listen(0, "127.0.0.1"); // 0 = any free port
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function post(path: string, body?: unknown, cookie?: string) {
  return fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const get = (path: string, cookie?: string) => fetch(base + path, { headers: cookie ? { Cookie: cookie } : {} });
// Pretend to be a given device (the Vite proxy sends this header; the server trusts it from 127.0.0.1).
const loginFrom = (device: string, code: string) =>
  fetch(base + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": device },
    body: JSON.stringify({ code }),
  });

let passed = 0;
let total = 0;
async function check(name: string, test: () => Promise<void>) {
  total++;
  try {
    await test();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
}

let cookie = "";

await check("no cookie -> 401 on every API route", async () => {
  for (const path of ["/api/schedule/today", "/api/medications", "/api/backup", "/api/nothing-here"]) {
    assert.equal((await get(path)).status, 401, path);
  }
  assert.equal((await post("/api/chat", { message: "hi" })).status, 401, "/api/chat");
});

await check("wrong code -> 401", async () => {
  const res = await loginFrom("10.0.0.1", "wrong");
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("set-cookie"), null);
});

await check("right code -> cookie (httpOnly, SameSite=Strict, 90 days, not Secure over http)", async () => {
  const res = await loginFrom("10.0.0.2", "  test-code-1234 "); // spaces around it are fine
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /^med_session=v1\./);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  assert.match(setCookie, /Max-Age=7776000/); // 90 days in seconds
  assert.doesNotMatch(setCookie, /Secure/i);
  cookie = setCookie.split(";")[0]!;
});

await check("valid cookie -> data routes work", async () => {
  assert.equal((await get("/api/schedule/today", cookie)).status, 200);
  assert.equal((await get("/api/medications", cookie)).status, 200);
});

await check("over HTTPS (X-Forwarded-Proto: https) the cookie is Secure", async () => {
  const res = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.0.0.3", "X-Forwarded-Proto": "https" },
    body: JSON.stringify({ code: "test-code-1234" }),
  });
  assert.match(res.headers.get("set-cookie") ?? "", /Secure/i);
});

await check("forged or changed cookie -> 401", async () => {
  const [, expiry, sig] = cookie.split("=")[1]!.split(".");
  const longer = `med_session=v1.${Number(expiry) + 1e12}.${sig}`; // later expiry, old signature
  assert.equal((await get("/api/medications", longer)).status, 401, "changed expiry");
  assert.equal((await get("/api/medications", "med_session=v1.9999999999999.abc")).status, 401, "made up");
});

await check("5 wrong codes -> 429 for that device, even with the right code; other devices unaffected", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await loginFrom("10.0.0.9", "nope")).status, 401, `attempt ${i + 1}`);
  const blocked = await loginFrom("10.0.0.9", "test-code-1234");
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0, "Retry-After header");
  assert.match((await blocked.json()).error, /Try again in \d+ minutes?/);
  assert.equal((await loginFrom("10.0.0.10", "test-code-1234")).status, 200, "another device");
});

// --- Exports made on demand (GET /api/exports/:audience/:language) ---
const exportFile = join(folder, "exports", `family-en-${localToday()}.md`);

await check("export on demand: no cookie -> 401; wrong kind -> 400", async () => {
  assert.equal((await get("/api/exports/family/en")).status, 401);
  assert.equal((await get("/api/exports/friends/en", cookie)).status, 400, "audience");
  assert.equal((await get("/api/exports/family/fr", cookie)).status, 400, "language");
});

await check("export on demand: made now, sent as a download with today's name", async () => {
  const res = await get("/api/exports/family/en", cookie);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") ?? "", new RegExp(`filename="?family-en-${localToday()}\\.md`));
  assert.match(await res.text(), /Medication summary/);
});

await check("export on demand: reused while my data hasn't changed, made again after a change", async () => {
  const first = (await stat(exportFile)).mtimeMs;
  await get("/api/exports/family/en", cookie).then((r) => r.text());
  assert.equal((await stat(exportFile)).mtimeMs, first, "same file reused");
  await new Promise((r) => setTimeout(r, 20));
  await saveProfile({ name: "Changed", allergies: [], allergy_status: "unknown", notes: [] });
  const res = await get("/api/exports/family/en", cookie);
  assert.match(await res.text(), /Changed/);
  assert.ok((await stat(exportFile)).mtimeMs > first, "made again");
});

await check("logout clears the cookie", async () => {
  const res = await post("/api/logout", undefined, cookie);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie") ?? "", /med_session=;.*Expires=Thu, 01 Jan 1970/i);
});

server.close();
await rm(folder, { recursive: true, force: true });
console.log(`\n${passed}/${total} passed`);

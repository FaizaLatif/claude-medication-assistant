// The backend API for my agent. Run it with:  npm run server   (port 3001)
//
// It reuses everything the terminal chat uses (agent.ts, tools.ts,
// storage.ts): nothing is copied. Only the "outer loop" is different:
// instead of reading the keyboard, it answers HTTP requests.
//
//   POST /api/login         { code }     -> session cookie (see auth.ts); open to all
//   POST /api/logout                     -> clears the cookie and the chat
//   (all the routes below need the cookie: 401 without it)
//   POST /api/chat          { message }  -> { reply, language, toolCalls, sources }
//                                           (language = the reply's, e.g. "pt"; null if Claude didn't say)
//   POST /api/chat/reset                 -> starts a new conversation
//   GET  /api/schedule/today             -> today's schedule (no Claude call)
//   GET  /api/medications?status=current|stopped|all  (no Claude call)
//   GET  /api/exports/:audience/:language -> an up-to-date export (made now if needed)
//   GET  /api/backup                     -> all my data as one JSON file
//
// Production (npm run build, then npm run start:prod): this server also serves
// the built web app, on ONE port (PORT), to the whole network.
//
// Development: listens only on THIS computer (127.0.0.1). During `npm run dev`, the Vite
// dev server shares the app on my Wi-Fi and forwards /api here, so devices on
// the same network reach it through Vite (see web/vite.config.ts). That's why
// everything except login needs the access code (APP_ACCESS_CODE in .env).

import express, { type ErrorRequestHandler } from "express";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { MODEL, sendMessage, type Message } from "./agent.js";
import { accessCodeProblem, login, logout, requireLogin } from "./auth.js";
import { freshExport, localToday } from "./export.js";
import { initStorage, loadMedications, loadProfile, loadSettings } from "./storage.js";
import { getSchedule, listMedications } from "./tools.js";

// ONE conversation, kept in memory (it's just me for now). Like in the
// terminal version, Claude "remembers" because I resend this every time.
// Restarting the server (also tsx watch after an edit) starts a new one.
let messages: Message[] = [];

// Chat requests run ONE AT A TIME. Two at once (e.g. two browser tabs) would
// both add to the same conversation at the same moment and mix it up.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {}); // a failed task must not block the next one
  return run;
}

const ChatBody = z.object({ message: z.string().trim().min(1, "message must not be empty") });
const StatusQuery = z.object({ status: z.enum(["current", "stopped", "all"]).default("current") });

export const app = express();
// Every request comes through the Vite proxy on this computer. Trust what it
// says (X-Forwarded-For / -Proto) ONLY from this computer, so req.ip is the
// real device (for rate limiting) and req.secure is true over HTTPS.
app.set("trust proxy", "loopback");
app.use(express.json());

// --- The lock (auth.ts): login/logout are open, everything else needs the cookie ---

app.post("/api/login", login);
app.post("/api/logout", async (req, res) => {
  // Also forget the chat, so whoever logs in next can't continue my conversation.
  await oneAtATime(async () => { messages = []; });
  logout(req, res);
});
app.use("/api", requireLogin);

// --- Chat (calls Claude) -----------------------------------------------------

app.post("/api/chat", async (req, res) => {
  const body = ChatBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: z.prettifyError(body.error) });
    return;
  }
  // Same as the terminal: sendMessage adds the "[Now: ...]" prefix and runs
  // the Tool Runner (tools, web search, max 5 requests).
  const result = await oneAtATime(() => sendMessage(messages, body.data.message));
  const answer = {
    reply: result.replies.join("\n\n"),
    language: result.language ?? null, // the web app reads the reply aloud in this language
    toolCalls: result.toolCalls,
    sources: result.sources,
    ...(result.problem ? { problem: result.problem } : {}),
  };
  // ok = false: it broke and my message was NOT kept (e.g. an API error).
  res.status(result.ok ? 200 : 502).json(result.ok ? answer : { error: result.problem, ...answer });
});

app.post("/api/chat/reset", async (_req, res) => {
  await oneAtATime(async () => { messages = []; }); // waits for a chat that's still running
  res.json({ ok: true });
});

// --- My data (no Claude call: the same code the tools use) ------------------

app.get("/api/schedule/today", async (_req, res) => {
  res.json(await getSchedule({ date: localToday() }));
});

app.get("/api/medications", async (req, res) => {
  const query = StatusQuery.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "status must be current, stopped or all" });
    return;
  }
  res.json(await listMedications(query.data));
});

// An export, made on demand: e.g. /api/exports/doctor/pt -> doctor-pt-2026-12-02.pdf.
// Online, the disk is wiped on every restart, so old files can't be relied on:
// freshExport() sends one made after my data last changed, or makes a new one
// (a PDF can take up to a minute, and calls Claude).
const ExportParams = z.object({ audience: z.enum(["family", "doctor"]), language: z.enum(["en", "pt"]) });

app.get("/api/exports/:audience/:language", async (req, res) => {
  const params = ExportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Use /api/exports/family|doctor/en|pt" });
    return;
  }
  const file = await freshExport(params.data.audience, params.data.language);
  res.download(file, basename(file), { headers: { "Cache-Control": "no-store" } });
});

app.get("/api/backup", async (_req, res) => {
  const backup = {
    created_at: new Date().toISOString(),
    medications: await loadMedications(),
    profile: await loadProfile(),
    settings: await loadSettings(),
  };
  res.attachment(`medication-backup-${localToday()}.json`); // = download, with this file name
  res.type("application/json").send(JSON.stringify(backup, null, 2) + "\n");
});

// --- Errors --------------------------------------------------------------------

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// --- Production: also serve the built web app (one port for everything) ---------
// In development, Vite serves the page (port 5173) and forwards /api here.
// In production (NODE_ENV=production, after `npm run build`), this server
// serves web/dist/ too: the page, the manifest, the icons.
const PRODUCTION = process.env.NODE_ENV === "production";
const WEB_DIST = fileURLToPath(new URL("../web/dist/", import.meta.url)); // same from src/ and dist/

if (PRODUCTION) {
  app.use(
    express.static(WEB_DIST, {
      index: false, // "/" is answered below, with the same rules as other pages
      setHeaders(res, path) {
        // Files in assets/ have a hash in their name (index-3fa9c1.js): a new
        // build = a new name, so the phone can keep them for a year. Everything
        // else (manifest, icons) is checked again each time.
        res.set("Cache-Control", /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    }),
  );
  // Any other page address (not /api) gets the app itself: index.html.
  app.get(/^(?!\/api(\/|$)).*/, (_req, res) => {
    res.sendFile("index.html", { root: WEB_DIST, headers: { "Cache-Control": "no-cache" } });
  });
}

// Anything that throws (e.g. a broken data/*.json) ends up here: answer with
// JSON, and print the details only in MY terminal.
const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if ((err as { type?: string }).type === "entity.parse.failed") {
    res.status(400).json({ error: "The request body is not valid JSON" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: err instanceof Error ? err.message : "Server error" });
};
app.use(onError);

// --- Start -----------------------------------------------------------------------

// Only when this file is run directly (npm run server), so a test script can
// import `app` without starting a server on port 3001.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const problem = accessCodeProblem();
  if (problem?.fatal) {
    console.error(problem.message);
    process.exit(1);
  }
  if (problem) console.warn(`Warning: ${problem.message}`);
  if (PRODUCTION && !existsSync(join(WEB_DIST, "index.html"))) {
    console.error("The web app isn't built yet (web/dist/ is missing). Run: npm run build");
    process.exit(1);
  }

  // Connect to the data now (Postgres: also creates the tables), so a wrong
  // DATABASE_URL shows up here, not at the first request.
  let storage: string;
  try {
    storage = await initStorage();
  } catch (err) {
    console.error(`Can't open the database (DATABASE_URL): ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }

  const port = Number(process.env.PORT) || 3001;
  // Development: only this computer (the phone goes through Vite).
  // Production: the whole network, so the phone reaches this one port directly.
  const host = process.env.HOST ?? (PRODUCTION ? "0.0.0.0" : "127.0.0.1");
  app.listen(port, host, () => {
    if (PRODUCTION) {
      console.log(`Medication assistant (production) on http://localhost:${port} (model: ${MODEL})`);
      if (host === "0.0.0.0") console.log(`On the phone: http://<this computer's IP>:${port} (same Wi-Fi)`);
    } else {
      console.log(`Medication assistant API on http://localhost:${port} (model: ${MODEL})`);
    }
    console.log(`Data: ${storage}`);
  });
}

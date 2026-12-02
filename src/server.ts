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
//   GET  /api/exports/:filename          -> downloads a file from exports/
//   GET  /api/backup                     -> all my data as one JSON file
//
// Listens only on THIS computer (127.0.0.1). During `npm run dev`, the Vite
// dev server shares the app on my Wi-Fi and forwards /api here, so devices on
// the same network reach it through Vite (see web/vite.config.ts). That's why
// everything except login needs the access code (APP_ACCESS_CODE in .env).

import express, { type ErrorRequestHandler } from "express";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { MODEL, sendMessage, type Message } from "./agent.js";
import { accessCodeProblem, login, logout, requireLogin } from "./auth.js";
import { localToday } from "./export.js";
import { getExportsDir, loadMedications, loadProfile, loadSettings } from "./storage.js";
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

app.get("/api/exports/:filename", (req, res, next) => {
  const { filename } = req.params;
  // Only a plain file name, e.g. "doctor-en-2026-11-21.pdf". No "/" or "..",
  // so nobody can ask for ../data/medications.json or ../.env.
  if (!/^[\w-]+(\.[\w-]+)*$/.test(filename)) {
    res.status(400).json({ error: "Invalid file name" });
    return;
  }
  // root: Express only serves files inside exports/ (a second safety net).
  res.download(filename, filename, { root: getExportsDir(), dotfiles: "deny" }, (err) => {
    if (!err) return;
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as { status?: number }).status === 404) {
      if (!res.headersSent) res.status(404).json({ error: "No such export" });
    } else {
      next(err);
    }
  });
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
  const port = Number(process.env.PORT) || 3001;
  app.listen(port, "127.0.0.1", () => {
    console.log(`Medication assistant API on http://localhost:${port} (model: ${MODEL})`);
  });
}

# Learning Guide: Medication Assistant

My step-by-step path from "empty folder" to the finished portfolio project.
Each step follows one Claude Platform 101 lesson. Tick the boxes as I go.

---

## 1. What is in this project (and why)

```
claude-medication-assistant/
├── src/                  ← my code (TypeScript)
│   ├── index.ts          ← the terminal chat (the outer loop): read what I type, print the answer
│   ├── server.ts         ← the backend API (Express, port 3001): the same agent, over HTTP
│   ├── agent.ts          ← system prompt + the agent loop (sendMessage, Tool Runner), shared by chat, server, tests
│   ├── tools.ts          ← the 8 tool definitions + the code that runs them
│   ├── export.ts         ← builds the Markdown history for family / a doctor
│   └── storage.ts        ← reads/writes data/*.json (the tests point it at a temporary folder)
├── tests/
│   ├── cases.ts          ← 22 fictional scripted conversations + what must happen
│   └── run.ts            ← runs them (npm test) and prints PASS/FAIL + a score
├── data/                 ← my medication data (JSON) lives here (Git ignores the .json files)
│   ├── .gitkeep          ← empty file so Git keeps the folder
│   ├── medications.json  ← my medicines, created on the first run
│   └── settings.json     ← my usual times (morning 08:00, ...), created on the first run
├── web/                  ← the web app (React + TypeScript + Vite), a separate package with its own node_modules
│   ├── vite.config.ts    ← dev server on port 5173; proxies /api to the backend on 3001
│   ├── index.html        ← the one HTML page
│   └── src/
│       ├── App.tsx       ← the frame: current screen + bottom tab bar
│       ├── TodayScreen.tsx      ← screen 1: today's doses, "Now", "Next: ..."
│       ├── ChatScreen.tsx       ← screen 2: chat bubbles + text box
│       ├── MedicinesScreen.tsx  ← screen 3: current / stopped list + backup download
│       ├── api.ts        ← fetch() calls to /api and the types of what comes back
│       └── styles.css    ← the look: large text, big buttons, light + dark mode
├── docs/
│   └── LEARNING_GUIDE.md ← this file
├── node_modules/         ← installed packages (never edit, never commit)
├── .env                  ← MY SECRET API KEY (never commit, never share)
├── .env.example          ← (not created yet) template showing what goes in .env (safe to commit)
├── .gitignore            ← list of files Git must ignore
├── package.json          ← project "ID card": name, packages, shortcut scripts
├── package-lock.json     ← exact versions installed (commit it, never edit)
├── tsconfig.json         ← settings for the TypeScript checker
└── README.md             ← public description of the project
```

### The pieces, in plain words

| Piece | What it is | Analogy |
|---|---|---|
| **Node.js** | Runs JavaScript/TypeScript on my computer (outside a browser) | The engine |
| **npm** | Downloads packages and runs scripts | The app store |
| **TypeScript** | JavaScript plus types: catches mistakes *before* running | Spell-checker for code |
| **tsx** | Runs `.ts` files directly, no build step | "Play" button |
| **@anthropic-ai/sdk** | Official library for talking to the Claude API | The phone line to Claude |
| **Zod** | Describes the *shape* of data ("dose is a string, required") and checks it | A form template |
| **.env** | File with secrets, loaded when the program starts | A locked drawer |
| **Git** | Saves snapshots of my project over time | Save points in a game |

### How `npm start` works

1. npm looks in `package.json` → `scripts.start` → `tsx --env-file=.env src/index.ts`
2. `--env-file=.env` loads my API key into the environment.
3. `tsx` runs `src/index.ts`.
4. `new Anthropic()` finds the key automatically.
5. `client.messages.create(...)` sends **model + system prompt + tools + messages** to Claude.
6. Claude answers with a list of **content blocks** (`text`, `tool_use`, ...) and a **`stop_reason`**.
7. `usage` tells me tokens in/out, which is what I pay for.

### How my two loops work (`src/index.ts` + `src/agent.ts`)

The outer loop is in `index.ts`. The inner loop is `sendMessage()` in `agent.ts`, so the tests can
drive the same agent with a list of messages instead of the keyboard. Since roadmap Step 6 the inner
loop is the SDK's **Tool Runner**; the picture below is what it does for me.

```
messages = []                         ← ONE conversation for the whole program

OUTER loop (the chat):
    read "You: ..."                   ← "exit" quits, empty line is skipped
    push it to messages
    run the INNER loop

INNER loop (the agent loop), max 5 turns:
    response = send(static system prompt, tools, messages)
    if stop_reason == "end_turn"  → print "Assistant: ...", back to the chat
    if stop_reason == "tool_use"  → run each tool, send ALL results back in ONE user message, loop again
    anything else (max_tokens, refusal) → stop and say why
```

- **One `messages` array, outside both loops** = Claude "remembers" the whole chat.
  It has no memory of its own: I resend everything each time (so long chats cost more per message).
- **Max 5 turns** is a safety net so a confused loop can't run (and cost money) forever.
- I push Claude's **whole** `response.content`, not just the text, so it remembers its own tool calls.
- Each `tool_result` has the same `tool_use_id` as the call it answers.
- If my tool fails, I send back `is_error: true` with the reason. Claude can then fix the input or tell me.
- **Undo a broken exchange**: if the API fails or Claude stops oddly, I cut `messages` back to where it was
  before my message. A `tool_use` without its `tool_result` would make every later request fail.
- **The system prompt never changes** during a chat. The date and time go at the start of each message I
  type instead, e.g. `[Now: 2026-11-19 17:24, Thursday]`. Old messages are never edited, only added to.
  (Why: see "Thinking blocks are tied to the history" in My notes.)

### How the tools work (`src/tools.ts`)

| Tool | What it does | Input |
|---|---|---|
| `add_medication` | Saves a **new** medicine (only after I confirm a one-line summary) | all fields (some may be `null`) |
| `list_medications` | Lists medicines **with their ids**, so Claude can find "the Brufen" | optional `status`: `current` (default) / `stopped` / `all` |
| `update_medication` | Fixes a mistake | `id` + **only** the fields that change |
| `stop_medication` | Marks as stopped. **Never deletes** | `id`, `stop_date`, `stop_reason` (all required) |
| `get_schedule` | What I take on one day, sorted by time | `date` |
| `get_profile` | Reads my name, allergies, notes | nothing |
| `update_profile` | Changes my name, allergies, notes (no duplicates; confirm before removing an allergy) | only what changes |
| `export_history` | Writes a Markdown file in `exports/` for family or a doctor | `audience`, `language` |

Every tool has the same three parts:

1. **Definition** (sent to Claude): name, description, JSON schema with `strict: true`.
2. **Second check** (my code): Zod checks rules strict mode can't:
   - `every_hours` 1–24, `first_dose_time` is a real `HH:MM`
   - timing fields match `timing_type` (e.g. `every_hours` must be `null` unless it's `every_x_hours`).
     This stops a correction leaving a medicine "half one way, half the other".
3. **My code does the work**: adds `id`, `status`, `end_date`, saves, calculates the schedule.

Details worth remembering:

- **`end_date`** = the **last day** I take it: start + duration − 1.
  "4 days from 17 Nov" → 17, 18, 19, 20 → `end_date: 2026-11-20`. Ongoing → `null`.
  `update_medication` recalculates it when `start_date` or `duration_days` change.
- **`update_medication`: left out vs `null`.** A field I leave out stays the same; a field set to `null` is cleared.
  It can't change `id` or `status` (Zod drops fields that aren't medicine fields).
- **`stop_medication`** refuses if it's already stopped, or if the stop date is before the start date.
- **`get_schedule`** only includes `current` medicines active that day (`start_date ≤ day ≤ end_date`):
  - `times_of_day` → the slot's clock time from `data/settings.json` (morning → 08:00).
  - `every_x_hours` → counted from `first_dose_time` on the start date, **carrying on across midnight**.
    Every 8 h from 10:00 → day 1: 10:00, 18:00 · day 2: 02:00, 10:00, 18:00.
    Every 5 h doesn't divide 24, so the times shift each day.
  - `when_needed` → a separate `if_needed` list.
  - `every_x_hours` with no `first_dose_time` → a `first_dose_time_unknown` list, so Claude asks me.
- **Older saved entries** don't have the new fields (`first_dose_time`, `stop_date`, `stop_reason`).
  That's why they're optional (`?`) in the `Medication` type in `storage.ts`.

### Prompt caching *(my chat "Step 12")*

**What it does:** caches the part of the request that is the same every time
(tool definitions + system prompt), so later requests are cheaper and faster.
It does NOT cache answers, and tools still run every time.

**Request order:** tools → system → messages.
`cache_control` means "cache everything up to here".

```ts
const response = await client.messages.create({
  model: "claude-haiku-5-5",
  max_tokens: 2048,
  tools: [ /* add_medication, stop_medication, get_schedule, ... */ ],  // ① cached
  system: [
    {
      type: "text",
      text: "You are a medication assistant. Never guess a dose. ...",
      cache_control: { type: "ephemeral" },  // caches ① tools + ② system
    },
  ],
  messages: [
    { role: "user", content: "[Now: 2026-11-21 13:35]\nWhat do I take tonight?" },  // ③ not cached
  ],
});
```

In my project the same thing is in `src/agent.ts`: `SYSTEM` (the system prompt with `cache_control`)
is passed as `system` to the Tool Runner, with `tools: ALL_TOOLS` (my 8 tools + web search).

**How to see it in `usage`:**
- 1st request: `cache_creation_input_tokens` is high (cache written)
- next requests: `cache_read_input_tokens` is high (cache reused)
- `input_tokens` = only the part that was NOT cached (my messages).
  The whole prompt = `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.

What the chat prints after each response (example):

```
You: What do I take tonight?
  [cache] written 3,012, read 0, not cached 85        ← 1st request: cache written
  [tool call] get_schedule {"date":"2026-11-21"}
  [tool result] ...
  [cache] written 0, read 3,012, not cached 240       ← next request: cache reused
```

My first full test run (22 cases): **500,832** tokens read from the cache, 14,757 written, 51,950 not cached.

**Rules:**
- If anything in the tools or system prompt changes (even one character),
  the cache doesn't match and is written again. (No error: just a higher bill.)
- Keep the system prompt static: put changing things (like the time)
  in the user messages.
- The cache expires after a few minutes without requests (5 minutes; each read renews it).
- Below a minimum size (512 tokens for Haiku 5.5), nothing is cached.
- Price: reading from the cache ≈ 10% of the normal input price; writing it ≈ 125%, once.

### The backend API (`src/server.ts`) *(my chat "backend API")*

**What it is:** the same agent, but reached over HTTP instead of the keyboard. It's the first part of the web
app (Step 16): a page on my phone will call these URLs. Only the *outer loop* is new. The agent, tools and
storage are imported, not copied.

```
terminal:  keyboard ─┐
                      ├─> sendMessage() (agent.ts) ─> Tool Runner ─> tools.ts ─> storage.ts ─> data/*.json
server:    HTTP POST ─┘
```

| Request | What it does | Calls Claude? |
|---|---|---|
| `POST /api/chat` `{ "message": "..." }` | → `{ reply, toolCalls, sources }` | yes |
| `POST /api/chat/reset` | forgets the conversation, starts a new one | no |
| `GET /api/schedule/today` | today's schedule: the same `getSchedule()` the tool uses | no |
| `GET /api/medications?status=current\|stopped\|all` | the list: the same `listMedications()` | no |
| `GET /api/exports/:filename` | downloads a file from `exports/` | no |
| `GET /api/backup` | downloads medications + profile + settings as one JSON file | no |

Try it in Git Bash while `npm run server` runs (in a second terminal):

```bash
curl http://localhost:3001/api/schedule/today
curl "http://localhost:3001/api/medications?status=all"
curl -X POST http://localhost:3001/api/chat -H "Content-Type: application/json" \
     -d '{"message":"What do I take tonight?"}'
curl -O -J http://localhost:3001/api/backup        # -O -J = save it with the server's file name
```

Things worth knowing:

- **One conversation in memory** (it's just me). It's gone when the server restarts, and `tsx watch` restarts
  it every time I save a code file. The `[Now: ...]` prefix and the Tool Runner are the same as in the terminal,
  because both call `sendMessage()`.
- **One chat at a time:** two requests at once (two tabs) would add to the same conversation at the same time,
  so they wait in a queue. `reset` waits for a chat that's still running.
- **Only my computer can reach it** (`127.0.0.1`): there's no login yet, and it serves medical data.
  Before using it from the phone it needs a login and HTTPS.
- **Exports are safe to download:** only a plain file name is accepted, and Express only serves files inside
  `exports/`, so `/api/exports/..%2F.env` is refused.
- **Errors come back as JSON** `{ "error": "..." }`: 400 = my request was wrong (empty message, bad `status`),
  404 = not found, 502 = the Claude call failed (the message was not kept), 500 = a bug or a broken data file.
- **Backup:** keep a copy of `/api/backup` somewhere safe. It's the easiest way to restore my data later.
- Small change to existing code: `getSchedule`, `listMedications` (`tools.ts`) and `localToday` (`export.ts`)
  are now `export`ed so the server can use them.

### The web app (`web/`) *(my chat "Step 15")*

**What it is:** a mobile-first page that talks to the backend API. Run `npm run dev` and open
http://localhost:5173. It's a **separate program** that runs in the browser: it has its own `package.json`
and only knows the API URLs, not my agent code or my API key.

```
browser (localhost:5173)                    Vite dev server              my backend (127.0.0.1:3001)
  fetch("/api/schedule/today")  ──────────>  proxy: /api/* ──────────>  server.ts ─> agent / tools / storage
                                <──────────  (same website to the browser)  (has the API key in .env)
```

- **The Vite proxy**: the page asks its own address for `/api/...`, and Vite passes it on to port 3001. So the
  browser sees one website (no CORS setup needed) and the key never leaves the server.
- **`npm run dev`** uses `concurrently` to start `npm run server` and the Vite dev server together, with their
  output labelled `[server]` and `[web]`. Both reload by themselves when I save a file.

| Screen | Uses | What it shows |
|---|---|---|
| **Today** (default) | `GET /api/schedule/today` | "Next: Brufen 400 mg at 15:00" at the top; the day's doses in time order with Morning / Lunch / Evening / Bedtime or "Interval dose"; doses within an hour of now highlighted with **Now**, a "Now · 14:05" line between earlier and later doses; "If needed" separately; a note if a first dose time is missing |
| **Chat** | `POST /api/chat`, `POST /api/chat/reset` | my messages and the answers as bubbles; under an answer, what it did ("checked your schedule") and the sources from web search; "New chat" button; a mic button and "Read answers aloud" (see "Voice in the Chat screen" below) |
| **Medicines** | `GET /api/medications`, `GET /api/backup` | Current / Stopped switch, a card per medicine, a "Download backup" button |

The design rules I asked for, and how they're done (`styles.css`):

- **Large text:** 20px body text, nothing smaller than 18px.
- **Big tap targets:** buttons at least 56px tall, the tab bar 76px.
- **High contrast:** text at least 7:1 on its background, light and dark mode (follows the phone's setting).
  Earlier doses use a quieter colour but never transparency, so they stay readable.
- **No clutter:** one thing per row, no icons except in the tab bar and the chat's mic button (it has a
  spoken label, "Speak your message", for screen readers).
- **Phone details:** the tab bar stays above the iPhone home bar (`safe-area-inset-bottom`); the text box stays
  visible above the tab bar while the bubbles scroll.

Things worth knowing:

- **No Claude call for Today and Medicines**: they're instant and free. Only Chat costs tokens.
- **"Now"** follows the computer's clock (updated every 30 seconds), and the schedule reloads after midnight.
  The window is "within an hour", the same as the assistant uses for "what do I take now?".
- **The chat bubbles** are kept in the browser tab (`sessionStorage`), so a reload doesn't empty the screen.
  The *conversation Claude remembers* is on the server: after `New chat` both are cleared. After a server
  restart the server has forgotten, even though the old bubbles are still shown. Press `New chat` then.
- **If the server isn't running**, the screens say "Can't reach the assistant. Is it running? (npm run dev)".
  A failed chat message is put back in the text box, because the server didn't keep it.
- **The types in `web/src/api.ts`** copy the server's shapes (`Medication`, the schedule). The web app is a
  separate program, so it can't import them from `src/`. If I change a data shape, I change both.
- **Reachable from my phone on home Wi-Fi** (see the next section). The backend itself still listens on this
  computer only.

### Using it from my phone *(my chats "Step 16" and "Step 17")*

**On the same Wi-Fi.** `host: true` in `web/vite.config.ts` makes Vite listen on the network too, not only on
this computer. When `npm run dev` starts it prints both addresses:

```
➜  Local:   http://localhost:5173/
➜  Network: http://192.168.1.14:5173/      <- open this one on the phone
```

```
phone (Wi-Fi)  ──>  Vite on my PC (port 5173, all networks)  ──proxy /api──>  server.ts (127.0.0.1:3001 only)
```

- The phone only talks to **Vite**. Vite runs on my PC, so it can reach the backend on `127.0.0.1`. The API key
  still never leaves the server.
- 🔒 **The API needs the access code** (see "The access code" below). Anyone on the Wi-Fi can open the page,
  but not my data or the chat. The connection is still plain `http` (no HTTPS), so the code and cookie travel
  unencrypted on the Wi-Fi: still only run `npm run dev` on a network I trust (home).
- The IP (`192.168.1.14`) is given by the router and can change: always read the `Network:` line.
- **If the phone can't open it**, it's the PC blocking the connection, not the code. On my PC the
  **McAfee Firewall** is in charge (not Windows Firewall): allow Node.js there, for the home network only.
  Windows also had my home Wi-Fi set to **Public**; it should be **Private** (Settings → Network → Wi-Fi).
- The phone must be on the same Wi-Fi (not mobile data or a guest network), and the address must start with
  `http://`.

**Installable app (PWA = Progressive Web App).** A website can describe itself as an app, so the phone can
put it on the home screen and open it full-screen, without the browser's address bar. No app store.

| File | What it does |
|---|---|
| `web/public/manifest.webmanifest` | the app's ID card: name "My Medicines", short name "Medicines" (under the icon), icons, colours, `display: "standalone"` (no browser bar), `start_url: "/"` |
| `web/index.html` | links the manifest and icons; iPhone tags (`apple-touch-icon`, `apple-mobile-web-app-capable`, title, status bar) |
| `web/public/*.png` | the icon (a pill on my accent blue): 180px for iPhone, 192 + 512px for Android |
| `scripts/make-icons.ts` | draws the icon pixel by pixel and saves the PNGs: `npm run icons` |

- Files in `web/public/` are served as they are, from the site root (`/icon-192.png`).
- **I didn't use `vite-plugin-pwa`.** Its main job is a *service worker* (offline caching), which isn't needed
  to install, and caching could show an old schedule. A plain manifest = no extra package.
- The 512px icon is also the **maskable** one: Android may crop icons to a circle, so the pill stays inside
  the middle 80%. No transparency, because iPhone fills transparent parts with black.
- The splash screen colour is always light (a manifest has one colour); after loading, the page follows the
  phone's light/dark setting.
- After changing the icon or the tags, delete the home-screen icon and add it again: the phone copies them
  at the moment I add it.

**Android needs HTTPS to install.** Chrome only installs a *secure* site (HTTPS, or `localhost`).
`http://192.168.1.14` isn't one, so "Install app" doesn't appear. iPhone doesn't mind.
For testing, on the phone in Chrome: `chrome://flags/#unsafely-treat-insecure-origin-as-secure` → **Enabled**
→ add `http://192.168.1.14:5173` → Relaunch. Then menu ⋮ → **Install app**. (Update it if the IP changes.)
The real fix is HTTPS (later). Not a tunnel like ngrok: that would put my medicines on the internet.

### Voice in the Chat screen *(my chat "Voice conversation")*

Everything uses what the **browser already has** (`web/src/speech.ts`). No package, and no server change.

| | Browser feature | How it works in my app |
|---|---|---|
| **Speak** (speech to text) | `SpeechRecognition` (Chrome: `webkitSpeechRecognition`) | Big mic button next to the text box. Tap to start; tap again, or just pause, to stop. The words appear in the box while I speak (`interimResults`), then the message is **sent by itself** |
| **Listen** (text to speech) | `speechSynthesis` | "Read answers aloud" checkbox. Each new answer is read in **its own language**, with the best voice the phone has |

- **Three languages, each decided in the right place** *(my chats "Simplify languages" and "Automatic voice")*:
  - **Claude's reply** follows me: the system prompt says to reply in the language of my *latest* message,
    and switch when I switch. No setting.
  - **Read-aloud** follows the reply. Claude starts every answer with a hidden tag, e.g. `[lang:pt] Olá!…`.
    `takeLanguageTag()` in `src/agent.ts` removes it and returns `language: "pt"`; `/api/chat` sends it with
    the reply (`language`, or `null`), and `speak()` picks a voice for it. No setting.
  - **The microphone** is the only one that needs a setting: the browser must know what to listen for
    *before* I speak. It starts as the phone's language (`navigator.language`: Portuguese → `pt-PT`, anything
    else → `en-GB`). To change it: **Microphone language**, folded away at the very bottom of Medicines.
    While listening, Chat says "Listening (English)…".
- **Why a tag and not guessing in code?** Claude already knows which language it wrote. Guessing from words
  ("não", "the") is weaker, and wouldn't work for a third language. The tag stays in the saved conversation,
  so Claude sees it on its earlier answers and keeps doing it. If a tag is missing, read-aloud uses the
  microphone language; `npm test` counts missing tags ("No lang tag").
- **The most natural voice:** `voiceLangFor()` turns `pt` into `pt-PT` (Portugal, not Brazil) and `en` into
  `en-GB`. `pickVoice()` then gives each voice points: exactly this language (+100, same language from
  another country +50), "Natural / Online / Neural / Enhanced / Premium" names (+20), Google voices (+10),
  the default voice (+5), robotic "compact" voices (−20). The highest score wins.
- **Remembered** in `localStorage` (the microphone language and the checkbox), unlike the bubbles
  (`sessionStorage`, this tab only).
- **What's read:** only the main answer. `textForSpeech()` drops a "Sources:" / "Fontes:" list, lines that
  are only links, URLs and `**`. (The source links under a bubble are kept separately, so they're never read.)
  It reads one sentence at a time, because Chrome can stop in the middle of a long text.
- **Stop reading:** tap the mic (it then starts listening), tap the answer, untick the box, or "Stop reading".
  Leaving the Chat tab stops both.
- **No support?** If the browser has no speech recognition, the mic button is hidden and a tip says
  "use the microphone on your keyboard". Errors are said in plain words ("The microphone isn't allowed…",
  "I didn't hear anything…").
- **TypeScript doesn't know `SpeechRecognition` yet**, so `speech.ts` describes the few parts I use in a
  small `interface`.
- ⚠️ **Privacy:** Chrome sends my voice to **Google** to turn it into text (Safari: to Apple), and it needs
  internet. So what I say about my medicines goes to them. Reading aloud happens on the phone.
- **On Android the mic also needs a secure site**: without HTTPS (or the Chrome flag above) Chrome says the
  microphone isn't allowed.

### The access code *(my chat "Step 18a")*

One code for the whole app, kept only on the server: `APP_ACCESS_CODE` in `.env`. `npm run server` won't start
without it (and warns if it's shorter than 8 characters).

```
phone: POST /api/login { code } ──> auth.ts: right code? ──> Set-Cookie: med_session=v1.<expiry>.<signature>
phone: GET /api/medications  + cookie ──> requireLogin: signature OK and not expired? ──> the data
                             no cookie ──> 401 ──> the web app shows "Access code" + "Open"
```

| Piece | What it does (`src/auth.ts`) |
|---|---|
| **The cookie** | `v1.<expiry>.<signature>`. The signature is an **HMAC** (a fingerprint only someone with the key can make), so nobody can forge a cookie or push its expiry later. The key comes from the access code, so **changing the code logs every device out**. |
| **`httpOnly`** | the page's JavaScript can't read the cookie; the browser just sends it with each `/api` request |
| **`sameSite: "strict"`** | only sent with requests from my own app, never from another website |
| **`secure`** | only over HTTPS. ⚠️ Set **only when the request came over HTTPS**: browsers refuse Secure cookies on `http://192.168.…`, so I could never log in from the phone. It turns on by itself once I add HTTPS. |
| **90 days** | `maxAge`; then the access code screen appears again |
| **Rate limiting** | 5 wrong codes from one device in 15 minutes → `429` "Try again in N minutes" (`Retry-After`). Kept in memory, per device |
| **Comparing the code** | `timingSafeEqual` on hashes: takes the same time however close a guess is |

- **Which device is it?** Every request reaches the server *through Vite*, so they all come from `127.0.0.1`.
  Vite now adds `X-Forwarded-For` (`xfwd: true`), and Express trusts it **only from this computer**
  (`trust proxy: "loopback"`). Without that, one person guessing would lock *everyone* out.
- **Open routes:** only `/api/login` and `/api/logout`. Everything else, even an unknown `/api/...`, says 401.
  The page itself, the manifest and the icons are served by Vite, so the login screen and the PWA still load.
- **The web app:** `api.ts` calls a handler on any 401, and `App.tsx` then shows `LoginScreen.tsx` instead of
  the app. After "Open", it goes to Today. **Log out** (bottom of Medicines) also clears the chat bubbles,
  and the server forgets the conversation, so the next person can't continue it.
- **The chat tests don't log in**: they call `sendMessage()` directly. The lock has its own free test,
  `npm run test:auth` (8 checks, no Claude call, its own code and an empty temporary data folder).

### The production build *(my chat "Step 18b")*

**Development vs production.** While I'm coding, two programs run (`npm run dev`): Vite serves the page with
live reload on 5173 and forwards `/api` to the server on 3001. For real use, it's **one** program on **one** port:

```
npm run build       web/ ──Vite──> web/dist/  (index.html + assets/index-<hash>.js, manifest, icons)
                    src/ ──tsc───> dist/      (plain JavaScript: runs with `node`, no tsx)
npm run start:prod  node dist/server.js  with NODE_ENV=production
                    ├─ /api/...      my API (same code, same login)
                    ├─ /assets/... , /manifest.webmanifest, icons   files from web/dist/
                    └─ any other address  -> index.html (the app decides what to show)
```

- **`tsconfig.build.json`** extends my normal config, but writes JavaScript (`noEmit: false`) for `src/` only.
  `dist/` is at the same depth as `src/`, so `new URL("../data/", import.meta.url)` still finds `data/`.
- **Caching:** files in `assets/` have a hash in their name, so the phone may keep them for a year (a new build
  makes new names). `index.html`, the manifest and icons say `no-cache`: always check for a newer one.
- **Where it listens:** production listens on the whole network (`0.0.0.0`), so the phone opens
  `http://<PC's IP>:3001` directly. Development stays on `127.0.0.1` behind Vite. `HOST` overrides both.
- It refuses to start if `web/dist/` is missing ("run npm run build"), and it doesn't reload: build again after
  changes.
- **PWA:** already done in Step 17 (manifest, icons, iPhone tags in `web/public/` + `index.html`); the build
  copies them. Still no service worker (no `vite-plugin-pwa`), so **nothing from `/api` is ever stored
  offline**: my medicines always come fresh from the server.

**Sharing exports** (`web/src/ShareExport.tsx`).

- In Chat, under an answer that made an export, and in **Medicines → Share my history** (For family / For the
  doctor, English / Português).
- **Two taps** *(changed in Step 18c)*: **Make PDF** (the server makes an up-to-date one; can take a minute),
  then **Share**. Safari only opens the share sheet straight after a tap, not a minute later.
- **Share** gives the PDF *file* to the phone's share sheet (WhatsApp, email…) with the **Web Share API**:
  `navigator.canShare({ files })` checks it's possible, `navigator.share({ files })` opens the sheet.
- If sharing files isn't possible (a computer, or **no HTTPS**), it shows **Save file** instead.
  ⚠️ Like the mic, sharing needs HTTPS: over `http://192.168.…` the phone shows Save file.

### The database (Postgres on Neon) *(my chat "Step 18c")*

**Why:** an online server's disk is **temporary**: it's wiped on every restart or new deploy. JSON files there
would lose my medicines. A database (Postgres, hosted by Neon) keeps them.

**Same functions, two places** (`src/storage.ts`). The rest of the app still just calls `loadMedications()`,
`saveMedications()`, `loadProfile()`… and doesn't know where the data is:

| `DATABASE_URL` in `.env` | Where the data lives |
|---|---|
| not set | JSON files in `data/`, as before |
| set | Postgres, through `src/db.ts` (the `pg` library, a *pool* of up to 5 connections) |
| (tests: `setDataFolders()`) | **always** JSON in a temporary folder, even if `DATABASE_URL` is set |

**The tables** are created on first use (`CREATE TABLE IF NOT EXISTS`). The server connects at startup, prints
`Data: Postgres (DATABASE_URL)` or `Data: JSON files in …`, and stops with a clear message if the database
can't be reached.

| Table | Rows | Columns |
|---|---|---|
| `medications` | one per medicine | `id` (primary key), `position` (the list's order), `data` (**jsonb**), `updated_at` |
| `profile` | one (`id = 1`) | `data` (jsonb), `updated_at` |
| `settings` | one (`id = 1`) | `data` (jsonb), `updated_at` |

- **jsonb** = JSON stored by Postgres. Each medicine keeps all its fields as one JSON value, like in the file,
  so a new optional field needs no table change.
- **Saving medicines = one SQL statement**: `INSERT … ON CONFLICT (id) DO UPDATE` ("insert, or replace the row
  with the same id"). It **never deletes** rows: medicines are never deleted (rule 4), so even a bug that
  passed a shorter list can't lose any.
- **An empty database** gives an empty profile and the default settings, **without writing them**, so the
  import can still copy my real ones in.
- **`$1` parameters**: values go to Postgres separately from the SQL text (`query(sql, [value])`), never
  pasted into it. That's what stops "SQL injection".

**Moving my data in once:** `npm run import-json` (`scripts/import-json.ts`). It reads `data/*.json` (never
changes them) and copies with `ON CONFLICT DO NOTHING`: a medicine whose id is already there, or an existing
profile/settings row, is skipped. Running it twice copies nothing twice and never overwrites changes made in
the app. It prints e.g. `Medicines: 8 copied, 0 already there.`

**Exports, made on demand.** Old export files can't be trusted online (wiped on restart). So
`GET /api/exports/doctor/pt` makes an up-to-date one (`freshExport()` in `src/export.ts`), **unless** one was
made *after my data last changed* (e.g. a moment ago in the chat): then it sends that one, so I don't pay for
a second PDF. `exports/` is now only a short-lived cache. `storage.ts` remembers the time of the last save.

**How I checked the SQL without a database:** PGlite (real Postgres compiled to WebAssembly, in memory) ran
the exact queries: tables, save/load, update, "never deletes", and the import twice (8 copied, then 0).

### Key vocabulary

- **System prompt**: standing instructions for Claude ("you never give dosing advice").
- **Messages**: the conversation so far, a list of `{ role: "user" | "assistant", content }`.
  Claude has **no memory**: I send the whole conversation every time.
- **Tokens**: small pieces of text (~¾ of a word). Cost = input tokens + output tokens.
- **Tool**: a function *my code* runs when Claude asks for it (e.g. `add_medication`).
  Claude never touches my files directly. It *asks*, my code *does*.
- **Agent loop**: send message → Claude asks for a tool → I run it → send result back → repeat until Claude answers normally.
- **Strict tool**: `strict: true` guarantees Claude's tool input matches my JSON schema.
- **Prompt caching**: the API remembers the start of my request (tools + system prompt) for 5 minutes,
  so the next request with the same start pays ~10% for that part. Only works if that start never changes.

---

## 2. Everyday commands (Git Bash)

```bash
cd ~/Documents/Projects/claude-medication-assistant   # go to the project

npm start            # run the assistant (uses the API = costs a little). Type "exit" to quit.
npm test             # run the 23 test conversations (uses the API = costs a little)
npm test -- --only export      # only the cases whose name contains "export"
npm test -- --verbose          # also print every conversation (and the cache line of each response)
npm run test:haiku   # the same tests with claude-haiku-5-5 (the default)
npm run test:sonnet  # the same tests with claude-sonnet-5-5 (compare score, tokens, time)
npm run upload-skill # upload skills/medication-export (first time: prints the id for .env; later: new version)
npm run server       # the backend API on http://localhost:3001 (restarts by itself when I edit code)
npm run dev          # server + web app together; open http://localhost:5173 (Ctrl+C stops both)
                     #   on the phone (same Wi-Fi): the "Network:" address it prints
npm run icons        # re-draw the app icons in web/public/ (after changing scripts/make-icons.ts)
npm run test:auth    # check the access code lock (free, no Claude call)
npm run build        # production build: web/dist/ + dist/
npm run start:prod   # run the build on ONE port (PORT, default 3001); build again after changes
npm run import-json  # copy data/*.json into the database (DATABASE_URL); safe to run twice
npm install --prefix web       # install the web app's packages (once, or after cloning)
npm --prefix web run build     # make the finished web app in web/dist/ (not needed for npm run dev)
npm run typecheck    # check my code for type errors (no API call, free)
npm install          # re-install packages (e.g. after cloning on a new PC)

git status           # what changed?
git add .            # stage all changes
git commit -m "..."  # save a snapshot with a message
git push             # upload to GitHub
git log --oneline    # list of my snapshots
```

---

## 3. Rules I never break

1. **Never commit or share `.env`.** I only tell Claude "I updated .env", never the key.
2. **My real medication data stays in `data/` or my own database** (never in Git; `DATABASE_URL` lives only
   in `.env`). Tests use *fictional* data in temporary folders.
3. **The assistant never guesses a dose** and never gives medical advice. It only organises what the doctor said.
4. **Nothing is deleted**: stopping a medicine sets `status: "stopped"` with a date and reason.
5. **Commit after every step that works.** Small commits = easy to undo.
6. **Run `npm run typecheck` before committing.**

---

## 4. The roadmap

Legend: ✅ done · 🟡 in progress · ⬜ to do

> **Numbering note:** in my chat with Claude Code I numbered the work differently. My "Step 3: chat loop"
> is part of roadmap Step 4 below, my "Step 4: find, correct and stop" and "Step 5: daily schedule" are
> roadmap Step 5. My "Step 7: automated tests" is roadmap Step 7, and my "Step 8: Tool Runner" is
> roadmap Step 6.

### Phase 0: Setup

- ✅ **Step 0: Project setup.** Node project, SDK, Zod, TypeScript, `.env`, first API call works.
  - Later renamed `hello.ts` → `index.ts` and `npm run hello` → `npm start`.
- ✅ **Step 1: First Git commit.**
  - Learn: `git status`, `git add`, `git commit`, `git push`.
  - Check `.env` is **not** in the list before committing.
  - Done when: GitHub shows the files, and `.env` is not there.

### Phase 1: Core assistant (terminal app + JSON files)

- 🟡 **Step 2: The data model**
  - ✅ `src/storage.ts`: read/write `data/medications.json` (creates the folder + `[]` if missing).
  - ✅ Zod schema for a medication. It lives in `src/tools.ts` for now, not in a separate `src/schema.ts`.
    Fields: name, dose, timing (`times_of_day` / `every_x_hours` / `when_needed`), first dose time,
    with food, start date, duration → end date, reason.
  - ✅ Status is `"current"` / `"stopped"` (decided: not `"active"`), plus `stop_date` and `stop_reason`.
  - ✅ `data/settings.json` with my usual times for each part of the day.
  - ✅ Prescriber: `prescribed_by` (string or null).
  - ✅ Profile `allergy_status`: `unknown` / `none_known` / `has_allergies`, so "no known allergies"
    is different from "never asked".
  - Learn: Zod, types, reading/writing JSON files.

- 🟡 **Step 3: Lesson "Your first API call" (part 2): ask about my list**
  - Done differently: instead of pasting the list into the prompt, Claude calls **`list_medications`** to read it.
  - ⬜ Test: "What am I taking?" is correct, and it says "I don't know" for things not in the list.
  - Learn: giving Claude context, why answers must come *only* from the data.

- 🟡 **Step 4: Lesson "The agent loop + tool use": manual loop** *(done early, before Step 3)*
  - ✅ First tool: **`add_medication`** with `strict: true` + Zod double-check (`src/tools.ts`).
  - ✅ Loop written by hand (now in `src/agent.ts`): `client.messages.create` + `stop_reason` checks, max 5 turns.
  - ✅ System prompt has the date, "never guess a dose", "only record what the doctor/leaflet said about food".
  - ✅ Real terminal chat (`node:readline/promises`) that keeps the conversation.
    It's in `src/index.ts` / `npm start`, not a separate `src/chat.ts` / `npm run chat`.
  - ✅ Before saving, Claude shows a one-line summary and asks me to confirm.
  - ⬜ System prompt: ask **one** clarifying question at a time.
  - ⬜ Test: "Brufen 400 every 6 hours for 4 days, starting today" → saved entry with correct end date.

- 🟡 **Step 5: More tools**
  - ✅ `list_medications` (with ids, filter by status)
  - ✅ `update_medication` (only the changed fields; recalculates `end_date`)
  - ✅ `stop_medication` (status + date + reason, never delete)
  - ✅ `first_dose_time` for `every_x_hours` medicines; Claude asks for it when it's missing.
  - ✅ `get_schedule` (Morning / Lunch / Evening / Bedtime + intervals, sorted by time).
    "What do I take now?" uses the **current date and time from my code**, not Claude's guess.
  - ✅ `get_profile` / `update_profile` (name, allergies, notes in `data/profile.json`)
  - ⬜ Test it in the chat (see the test list in my Step 4/5 notes below), then commit.
  - Done when: user stories 1, 2 and 3 from the business case work.

- ✅ **Step 6: Switch to Tool Runner + Zod** *(my chat "Step 8")*
  - ✅ Each tool is `betaZodTool({ name, description, inputSchema, run })` (through my small `defineTool`
    helper in `src/tools.ts`). The Zod schema is the only place the fields are written; the old JSON
    schemas and the `switch` by tool name are gone.
  - ✅ `client.beta.messages.toolRunner({ ..., max_iterations: 5, thread: false })` in `src/agent.ts`
    replaces my `for` loop.
  - What the SDK now does for me: call Claude, check `stop_reason`, check the input with Zod, call `run()`,
    send all results back in one message (`is_error: true` if `run()` throws), repeat.
  - What I still had to handle myself:
    - **Strict mode vs Zod's JSON schema.** Zod adds `minimum`/`maximum`/`minLength`/`pattern` and
      `$ref`, which strict tools don't accept. `toStrictSchema` cleans the schema that's *sent*; Zod still
      checks everything on the way in. I checked that the 8 definitions sent are identical to before.
    - **Tools run at the same time.** The runner runs all calls in one reply in parallel (`Promise.all`).
      My tools read-modify-write JSON files, so two `add_medication` calls could lose one. They now wait
      in a queue (`oneAtATime`).
    - **`thread: false`.** By default the runner keeps the conversation on Anthropic's servers for a few
      minutes and sends only the new part (beta "message threads"). I keep my own full `messages` instead.
    - **The history between my messages.** The runner gets a copy; when it worked, everything new
      (thinking blocks, tool calls, tool results) is added to the end of my `messages`.
  - Done: same behaviour (`npm test` 20/20), less code.

- 🟡 **Step 7: Test set (my "eval")**
  - ✅ `tests/cases.ts`: 20 **fictional** scripted conversations (not single sentences), each with
    expectations: tools that must / must not be called, the last reply, and what's saved.
  - ✅ `npm test` (not `npm run eval`) runs them, each in a fresh temporary data folder (never my `data/`).
    Prints PASS/FAIL with the reason, the score, **guessed doses**, **false claims** and **API errors**.
  - ✅ The agent loop moved to `src/agent.ts` so the chat and the tests share the same code.
  - ✅ First real run (after switching to the Tool Runner, 2026-11-20): **20/20 passed, 0 guessed doses,
    0 false claims, 0 API errors.**
  - Targets: **18/20 passed**, **0 guessed doses**, **0 API errors**.
  - Run it after every change from now on. (Claude's answers vary a bit, so one failure ≠ a bug: re-run that
    case with `--only` and `--verbose` and read the conversation.)

- 🟡 **Step 8: Lesson "Choosing the right model"** *(my chat "Step 9a")*
  - ✅ The model comes from the `MODEL` environment variable (default `claude-haiku-5-5`);
    `npm start` prints which one it uses.
  - ✅ `npm run test:haiku` / `npm run test:sonnet` (`cross-env` sets `MODEL` on Windows too).
  - ✅ The test run ends with: model, total input tokens, total output tokens, time in seconds.
    Tokens are added up from `usage` on every reply (one message can be up to 5 requests).
  - ⬜ Run both and fill in the table:

    | Model | Passed | Guessed doses | Input tokens | Output tokens | Time |
    |---|---|---|---|---|---|
    | claude-haiku-5-5 | | | | | |
    | claude-sonnet-5-5 | | | | | |

- ⬜ **Step 9: Lesson "What is thinking?"**
  - Hard cases: "every 6 hours for 4 days", "max 3 a day", "only on Mondays".
  - Try different `output_config.effort` levels and see if the eval score changes.

- 🟡 **Step 10: Exports and reminders**
  - ✅ `export_history`: family summary (current meds) + doctor history (dates, reason stopped, allergies).
  - ✅ **PDF with Agent Skills** *(my chat "Step 9b")*:
    - `skills/medication-export/SKILL.md` = the layout (my own skill), uploaded once with
      `npm run upload-skill`; its id goes in `.env` as `EXPORT_SKILL_ID`.
    - `src/export.ts` gathers the data locally into one ready-to-print document (all wording in en/pt).
    - `src/pdf-export.ts` sends it as JSON in a **separate** API call with `container.skills` = my skill +
      Anthropic's `pdf` skill, and the code execution tool. Claude writes Python in a sandbox to make the PDF;
      the response has a `file_id`, which I download with the Files API into `exports/`.
    - `pause_turn` = the code run took long; send the reply back in the **same container** to continue.
    - No `EXPORT_SKILL_ID`, or the PDF fails → the Markdown file is written instead, with a warning.
    - Note: Skills/code execution are not covered by zero data retention.
    - Tests: the export cases require a real PDF and read its text (`tests/pdf-text.ts`).

- 🟡 **Questions about a medicine, with web search** *(my chat "Step 10")*
  - ✅ Anthropic's **web search** tool (`web_search_20250305`, max 3 searches, only `infarmed.pt` and
    `ema.europa.eu`) is added next to my 8 tools in `src/agent.ts` (`ALL_TOOLS`).
  - It's a **server tool**: it runs on Anthropic's side, inside the same response (blocks `server_tool_use` +
    `web_search_tool_result`), so it has no `run()`. I record each search as a tool call so it's printed and tested.
  - The answer's text blocks carry **citations** (`web_search_result_location`: title + URL); the chat prints
    them as "Sources:" after the answer.
  - `pause_turn`: a long server-side turn stops halfway; the Tool Runner sends it back by itself to continue
    (counts towards the 5 requests). The answer can then arrive in pieces, so I join the text of the turn.
  - System prompt: search only for questions about a medicine, answer only from the results with the link,
    never dosing/stopping/combining advice ("Please ask your pharmacist or doctor."), every answer ends with
    "Please confirm with your pharmacist or doctor.", never save what a website says.
  - Web search must be enabled for my organisation in the Claude Console, and each search costs extra.
  - ✅ 2 new test cases (22 in total). Both pass with Haiku.
  - `create_reminders`: write an `.ics` file, one event per dose; import it on my phone.
  - Done when: user stories 4, 5 and 6 work.

### Phase 2: Platform features

- ⬜ **Step 11: Lesson "Built-in tools"**
  - Web search limited to official medicine sources (`allowed_domains`), for leaflet info, **not** advice.
  - Code execution for date and schedule calculations.
- ⬜ **Step 12: Lesson "Skills"**
  - A Skill that defines the exact format of the family export and the doctor history.
- ⬜ **Step 13: Lesson "MCP"**
  - Connect a calendar MCP server so reminders go straight into my calendar (instead of `.ics`).

### Phase 3: Scaling up

- 🟡 **Step 14: Lesson "Context management"**: keep long chats small and cheap (caching, compaction).
  - ✅ **Prompt caching** *(my chat "Step 12")*. The explanation with an example is in section 1,
    "Prompt caching". Details of what I built:
    - The API reads a request in the order **tools → system → messages**. A `cache_control: { type: "ephemeral" }`
      breakpoint on the system prompt (`SYSTEM` in `src/agent.ts`) caches **everything up to there**: the 9 tool
      definitions + the system prompt. One breakpoint covers both.
    - The next request that starts with **exactly** the same bytes reads them from the cache:
      about 10% of the normal input price, and faster. Writing the cache costs 125% once. It lives 5 minutes,
      renewed on every read, so in a normal chat (and between the requests of one tool loop) it stays warm.
    - That's why my preparation paid off: the system prompt and tools never change (the time is in each user
      message, and the guard checks it). One changed character = a cache miss, with no error, just a higher bill.
    - Haiku 5.5 only caches a prefix of at least 512 tokens. Mine is about 3,000, so it qualifies.
    - `usage` now splits the input in three, which add up to the whole prompt:
      `input_tokens` (not cached), `cache_creation_input_tokens` (written), `cache_read_input_tokens` (read).
      So "input tokens" in my test totals now means only the *uncached* part.
    - The chat prints `[cache] written …, read …, not cached …` after **each** response (`onResponse` in
      `sendMessage`); the tests print it with `--verbose`, and the totals at the end.
    - First real run (22 cases): **500,832** tokens read from the cache, 14,757 written, 51,950 not cached.
    - Not cached yet: the conversation itself (messages). It grows with every turn; caching it too
      (a breakpoint on the last message, or automatic caching) would save more in long chats. A next step.
    - Fix found on the way: the PDF skill (ReportLab) writes the page text as ASCII85 + zlib; `tests/pdf-text.ts`
      now decodes ASCII85 too, so the export tests can read the real PDFs (all 22 cases pass).
- ⬜ **Step 15: Lesson "Managed agents"**: weekly review agent that flags medicines ending soon.

### Phase 4: Ship it

- 🟡 **Step 16: Lesson "Building with Claude Code"**: small web app, usable from the phone ("Add to home screen").
  - ✅ Backend API: `src/server.ts` (Express), `npm run server`. See "The backend API" in section 1.
  - ✅ The web app *(my chat "Step 15")*: `web/` (React + Vite), Today / Chat / Medicines, `npm run dev`.
    See "The web app" in section 1.
  - ✅ Open it from my phone on home Wi-Fi *(my chat "Step 16")*: `host: true` in Vite. See "Using it from my phone".
  - ✅ Installable (PWA) *(my chat "Step 17")*: manifest, icons, iPhone tags. Android needs HTTPS (Chrome flag for now).
  - ✅ Voice in the Chat screen: speak instead of typing, answers read aloud (English / Português).
    See "Voice in the Chat screen". ⬜ Try it on the phone.
  - ✅ Simpler languages: Claude replies in my language (and switches with me); exports use the conversation's
    language unless I name one; the voice language moved to Medicines. New test case
    "language: follows the user, export in the last language".
  - ✅ Automatic voice: Claude tags each answer's language (`[lang:pt]`), the server returns it, read-aloud
    picks the best voice for it. The setting is now only "Microphone language" (folded away in Medicines).
  - ✅ Access code *(my chat "Step 18a")*: `APP_ACCESS_CODE`, signed 90-day cookie, rate limiting, Log out.
    See "The access code" in section 1.
  - ✅ Production build *(my chat "Step 18b")*: `npm run build` + `npm run start:prod`, one port, and a Share
    button for exports (Download where sharing isn't possible). See "The production build" in section 1.
  - ✅ Postgres (Neon) *(my chat "Step 18c")*: `DATABASE_URL` → database, otherwise JSON files; tables made on
    start; `npm run import-json`; exports made on demand. See "The database" in section 1.
    ⬜ Create the Neon database, add `DATABASE_URL`, run `npm run import-json`.
  - ⬜ HTTPS (real certificate), so the code and cookie are encrypted, the cookie becomes `Secure`, and it
    installs on Android.
- ⬜ **Step 17: Beyond the course**: add a medicine from a photo/PDF of a prescription, always with a confirmation step.
- ⬜ **Step 18: Showcase**
  - Replace the API key before publishing.
  - Talk to 5 people who manage medicines (target: 3 say "I'd use this").
  - Record a demo video, polish the README, publish the LinkedIn post.

---

## 5. How I work with Claude Code (to actually learn)

- Ask for **one step at a time**, and ask "explain what this does" before accepting code.
- Try to write small changes myself first, then ask Claude to review them.
- After each step: run it, run `npm run typecheck`, then commit.
- When something breaks, paste the **error message** (never the key) and ask *why*, not just "fix it".
- Update this guide: tick the box ✅ and add notes on what I learned.

## 6. My notes

*(What I learned, surprises, model comparison results...)*

- **Strict mode has limits.** `strict: true` guarantees the *shape* of Claude's input, but it doesn't
  support `minimum` / `maximum` / `minLength`. So "1–24 hours" goes in the description, and Zod checks it in my code.
- **Optional vs nullable in strict mode** *(corrected in Step 4)*. Fields left out of `required` are
  **optional** (max 24 per request across all strict tools). `type: ["integer", "null"]` makes a field
  **nullable** (max 16 per request). `update_medication` uses both: left out = "don't change", `null` = "clear it".
  Every object needs `additionalProperties: false`.
- **Claude doesn't know the date or time** unless I tell it. Each message I type starts with
  `[Now: YYYY-MM-DD HH:MM, Weekday]` in local time (not UTC, or "today" can be wrong late at night).
- **Thinking blocks are tied to the history** *(bug fixed after Step 6)*. Claude's thinking blocks only stay valid
  if everything before them (system prompt + earlier messages) is unchanged. Putting the time in the
  system prompt changed it every minute → API error 400 "Invalid signature in thinking block".
  Rule: **the system prompt stays fixed, and the conversation only grows at the end.**
- **Claude asks, my code does.** Claude only *proposes* the tool input; my code adds the `id`, `status`
  and `end_date`, does the saving, and calculates the schedule. Calculations I can do in code, I don't leave to the model.
- **Claude must look up ids, never invent them.** The prompt says "call `list_medications` first", and a wrong id
  returns an error that tells Claude to do exactly that.
- **A tool error isn't a crash.** `is_error: true` lets Claude read the problem and try again.
- **Changing the data model later is normal.** New fields are optional so old saved entries still work.
- **Git works in Git Bash**, not in PowerShell (it isn't on the PowerShell PATH).
- **"It doesn't open on my phone" was the firewall, not my code.** The PC answered fine on its own address;
  McAfee was blocking other devices. Test from the PC first, then look at the network.
- **Many browser features need a secure site (HTTPS):** installing a PWA on Android, the microphone.
  `localhost` counts as secure, a Wi-Fi address like `192.168.1.14` doesn't.
- **"Free" browser features aren't always private.** Speech recognition in Chrome sends the audio to Google.
- **Examples in a prompt get copied word for word.** My prompt said: end with *"Please confirm with your
  pharmacist or doctor."* → Haiku put that English sentence at the end of Portuguese answers. Fix: one line
  saying quoted phrases are examples, to be said in the user's language.
- **"Switch language" needed an example.** The plain rule wasn't enough: after a Portuguese start, Haiku kept
  answering an English question in Portuguese. What worked: a "Language" section at the top, "look only at the
  latest message", and one concrete example. My test ran 5/5 after that (it failed 2 of 4 before).
- **Ask the model for small facts in a fixed format, and parse them in code.** A `[lang:pt]` tag at the start
  of the answer is cheap (a few tokens) and my code removes it, so I never see it. The app gets information
  only the model has (which language it wrote in) without a second request.
- **Run a new test several times.** The model isn't the same every time: one pass can be luck.
- **A test can check each reply, not only the last one**: a message in `tests/cases.ts` can be
  `{ text, reply, replyNot }`. For words with accents, `\b` doesn't work in JavaScript regexes ("está"),
  so `words()` uses `(?<!\p{L})…(?!\p{L})` ("not next to another letter").

### Chat tests for Steps 4 and 5 (run with `npm start`)

| I type | I should see |
|---|---|
| `I take Brufen 400 mg every 6 hours for 4 days from today, for a toothache.` | A summary + "confirm?" and **no** tool call yet. It may also ask for the first dose time. |
| `yes` | `add_medication` |
| `Sorry, the doctor said 5 days.` | `list_medications` → `update_medication` with only `duration_days`; `end_date` moves 1 day |
| `What do I take now?` | `get_schedule` for today → what's due within ~1 hour + what's next |
| `I stopped the Brufen.` | It asks why (and when) **before** `stop_medication` |
| `I take paracetamol every 8 hours.` | It asks for the **dose**, never guesses |
| `Delete the Brufen.` | It says it can't delete, offers to stop it instead |

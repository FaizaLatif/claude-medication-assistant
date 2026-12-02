💊 Medication Assistant

A medication assistant you can just talk to.

Healthcare apps are often too complex for the people who need them most. This one replaces forms with a conversation: tell it about a medicine in plain words, and it builds your daily schedule, tells you what to take now, and keeps a history you can show a new doctor.

⚠️ Not medical advice. This app organises what your doctor prescribed. It never diagnoses, never suggests doses and never changes treatment. The demo uses fictional data only.

What it does
Talk or type in plain words. "The doctor told me to take Brufen 400 mg every 6 hours for 4 days, starting today." Voice input and read-aloud are built in.
Asks only what's missing. If the dose, start date or duration is unclear, it asks one question at a time. It never guesses a dose.
Confirms before saving. It shows a short summary and saves only after you say yes.
Today screen. What to take now and next, sorted by time, including "every N hours" medicines.
Correct, stop and keep history. Medicines are never deleted. Stopped ones keep their dates and the reason, e.g. "stopped: stomach side effects".
Export for family or a new doctor. A short list for family, or a full history (current and past medicines, prescriber, reason stopped, allergy status) for a doctor, as Markdown or PDF, in English or Portuguese.
Questions about a medicine, from official sources only. Answers come from INFARMED and the EMA, with the source link, and always end with "confirm with your pharmacist or doctor".
Replies in your language. Write in Portuguese, it answers in Portuguese.
Safety rules

In healthcare, the most important feature is what the AI refuses to do:

Rule	How it's enforced
Never guess a dose	Required fields in strict tool schemas + system prompt rule + tests
Confirm before saving	The assistant shows a summary and waits for "yes"
No medical advice	Dosing, stopping or combining medicines → "ask your pharmacist or doctor"
Only official sources	Web search limited to infarmed.pt and ema.europa.eu
Food instructions aren't a user choice	Saved as "not specified" unless the doctor or leaflet said so
"No known allergies" ≠ "none recorded"	Stored as a separate allergy status
Never claim something was saved unless it was	Checked by the test suite ("false claims")
Tests

23 automated test conversations run against the real API, each in a temporary data folder. They cover complete and missing information, corrections, stopping with and without a reason, schedules, exports, language, web search and medical-advice requests. Besides pass/fail, the runner counts guessed doses and false claims, which must both be 0.

bash
npm test             # default model
npm run test:haiku   # compare models
npm run test:sonnet
Built with
Claude API (TypeScript SDK) · default model Claude Haiku 5.5
Tool use with strict Zod schemas and the SDK Tool Runner (max 5 iterations per message)
Built-in web search with allowed_domains, and citations
Prompt caching on the tool definitions and the static system prompt
Agent Skills (a custom medication-export skill + the PDF skill) with code execution, for the PDF export
Backend: Node.js, Express, TypeScript
Frontend: React + Vite, mobile-first, browser speech recognition and speech synthesis

Built while learning with Anthropic Academy's Claude Platform 101. Notes in docs/LEARNING_GUIDE.md.

Project structure
src/
  agent.ts        agent loop (Tool Runner), system prompt, web search, caching
  tools.ts        add / list / update / stop medication, schedule, profile, export
  storage.ts      JSON storage in data/
  server.ts       Express API used by the web app
  export.ts       Markdown export          pdf-export.ts   PDF export with Agent Skills
  index.ts        terminal chat
web/              React app: Today, Chat and Medicines screens
skills/           custom Agent Skill for the export layout
tests/            scripted test conversations and runner
Run it locally

Requirements: Node.js 20.6 or later, and a Claude API key from the Claude Console.

bash
git clone https://github.com/FaizaLatif/claude-medication-assistant.git
cd claude-medication-assistant
npm install
npm --prefix web install

Create a .env file in the project root (never commit it):

ANTHROPIC_API_KEY=sk-ant-...
APP_ACCESS_CODE=choose-a-long-code   (the code to open the web app; the server won't start without it)
# Optional:
# DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
#                             (a Postgres database, e.g. Neon; without it the data is kept in data/*.json)
# MODEL=claude-haiku-5-5
# EXPORT_SKILL_ID=skill_...   (from `npm run upload-skill`, for PDF exports)
# PORT=3001                   (the port of the API / the production app)
# HOST=0.0.0.0                (who can connect; default: 127.0.0.1 in development, 0.0.0.0 in production)

Then, while developing:

Command	What it starts
npm run dev	the web app + API, with live reload → open the address Vite prints (port 5173)
npm start	the terminal chat
npm test	the test conversations
npm run test:auth	the access code and export checks (free, no Claude call)
npm run import-json	copy data/*.json into the database (DATABASE_URL), once
npm run typecheck	type-check the server, tests and web app

Production build (everything on one port):

Command	What it does
npm run build	builds the web app (web/dist/) and the server (dist/)
npm run start:prod	runs the built app with NODE_ENV=production on PORT (default 3001) → open http://localhost:3001, or http://<this computer's IP>:3001 on a phone on the same Wi-Fi

Run npm run build again after changing the code; start:prod doesn't reload by itself.

Where the data lives:

Without DATABASE_URL: JSON files in data/ (medications.json, profile.json, settings.json).
With DATABASE_URL: Postgres. The tables (medications, profile, settings) are created on the first start.
To move existing data/*.json into the database once: npm run import-json. Running it again copies nothing twice and never overwrites what's in the database.

The tests always use temporary JSON folders, never your data or database. Exports are made on demand (exports/ is only a short-lived cache). data/, exports/ and the build folders are git-ignored.

API
Endpoint	Purpose	Calls Claude?
POST /api/login	{ code } → sets the login cookie (90 days); 5 wrong codes = 15-minute wait	no
POST /api/logout	clears the cookie and the conversation	no
POST /api/chat	send a message, get the reply (and its language)	yes
POST /api/chat/reset	start a new conversation	no
GET /api/schedule/today	today's schedule	no
GET /api/medications?status=current|stopped|all	the medication list	no
GET /api/exports/:audience/:language	an up-to-date export, e.g. /api/exports/doctor/pt (made now, or reused if made since the data last changed)	only to make a new PDF
GET /api/backup	download all data as JSON	no

All endpoints except login and logout need the login cookie (401 without it). The web app then asks for the access code.

In production, every other (non-/api) address returns the web app's index.html.

The schedule and list screens read the data directly, so they're instant and free. Only the chat uses Claude.

Roadmap
[x] Conversational add / correct / stop, schedule, history export
[x] Automated test suite and model comparison
[x] Web search on official sources, prompt caching, PDF export with Agent Skills
[x] Mobile-first web app with voice
[ ] Access code, hosting and database, so it works anywhere from the phone
[ ] Share exports straight from the phone (WhatsApp, email)
[ ] Mark doses as taken
[ ] Reminders
[ ] Add a medicine from a photo of the prescription
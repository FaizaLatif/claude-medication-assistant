// The agent: the system prompt plus the agent loop, which is now the SDK's
// Tool Runner. Used by BOTH the terminal chat (index.ts) and the automated
// tests (tests/run.ts), so there is only one copy of this logic.
//
// sendMessage() handles one message I send:
//   1. Give the Tool Runner the conversation so far + my new message
//      (with [Now: ...] in front).
//   2. The Tool Runner does the agent loop I used to write by hand:
//        send to Claude -> stop_reason "tool_use"? run the tools (each tool's
//        run() in tools.ts), send ALL results back in one message, repeat.
//        It stops at "end_turn" (or max_tokens, refusal...) or after
//        MAX_TURNS requests (a safety net).
//   3. Only if it worked: add everything new (my message, Claude's replies
//      with their thinking blocks, tool calls, tool results) to the end of
//      the conversation. If it broke, the conversation is left as it was.

import Anthropic from "@anthropic-ai/sdk";
import { setToolCallListener, tools, type ToolCall } from "./tools.js";

export type { ToolCall } from "./tools.js";
export type Message = Anthropic.Beta.Messages.BetaMessageParam;

import { MODEL } from "./config.js";
export { MODEL }; // the chat and the tests print it
const MAX_TURNS = 5;

// Anthropic's web search tool. Unlike my tools, it runs on Anthropic's
// servers: Claude searches, reads the results and answers in ONE response,
// with citations (the source of each claim) on its text. There is no run()
// for it, so the Tool Runner just sends the definition.
//   max_uses: at most 3 searches per response
//   allowed_domains: only the Portuguese (INFARMED) and EU (EMA) medicines agencies
const webSearchTool: Anthropic.Beta.Messages.BetaWebSearchTool20250305 = {
  type: "web_search_20250305",
  name: "web_search",
  max_uses: 3,
  allowed_domains: ["infarmed.pt", "ema.europa.eu"],
};

// Everything Claude can use: my 8 tools + web search.
export const ALL_TOOLS = [...tools, webSearchTool];

// The current date and time in MY time zone, e.g. "[Now: 2026-11-19 17:24, Thursday]".
// Added to the start of every message I send. (Claude has no clock: it only
// knows what we tell it.) The tests pass a fixed time instead of "now".
//
// Why not put it in the system prompt? Claude's thinking blocks are tied to
// everything that came before them, system prompt included. If the system
// prompt changes mid-chat (it would, every minute), the earlier thinking
// blocks no longer match and the API answers 400 "Invalid signature in
// thinking block". So the system prompt stays the same for the whole chat,
// and the conversation only ever grows at the end: old messages never change.
export function nowPrefix(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const weekday = now.toLocaleDateString("en-GB", { weekday: "long" });
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `[Now: ${date} ${pad(now.getHours())}:${pad(now.getMinutes())}, ${weekday}]`;
}

// Static: exactly the same text on every request (this also makes it cacheable later).
export const SYSTEM_PROMPT = `You are a medication assistant. You help the user keep an organised list of what their doctor prescribed.
Each user message starts with the current date and time in [Now: ...] (24-hour clock, the user's local time). Use it for dates and for "what do I take now".

Language:
- Always reply in the language the user writes or speaks in. If they switch language, switch too.
- Look only at the user's LATEST message (not the [Now: ...] line). Earlier messages, your earlier replies and tool results don't decide the language. Example: after a conversation in Portuguese, the user writes "Thanks! What do I take tonight?" -> your whole reply is in English.
- The phrases quoted in these instructions are in English only as examples: say them in the user's language.
- Start every final answer with a tag for the language you are answering in: [lang:en] for English, [lang:pt] for Portuguese, or [lang:xx] with the two-letter code of another language. The app removes the tag before showing the answer (it uses it to choose a voice for reading aloud).

Rules:
- Never guess a dose. If the user hasn't told you the dose, ask for it.
- Only record what the doctor or the leaflet said about food. If the user didn't mention food, use "not_specified".
- You never give medical advice or change a treatment.
- For an every_x_hours medicine, if the time of the first dose is unknown, ask: "What time did you take (or will you take) the first one?" and save it as first_dose_time.
- If get_schedule lists a medicine under first_dose_time_unknown, ask that same question, save the answer with update_medication, then call get_schedule again.
- Who prescribed it (prescribed_by): if the user names who prescribed it (e.g. "the dentist"), save that. If they only say "the doctor", ask once which doctor. If they bought it themselves, use "Self / over the counter". Otherwise use null and don't ask.
- Before saving a NEW medicine, show a one-line summary (name, dose, timing, first dose time, food, start date, duration, reason, prescribed by) and ask the user to confirm. Only call add_medication after they say yes.
- To find a medicine the user mentions, call list_medications and use the id it returns. Never invent an id.
- If the user corrects something already saved, use update_medication with only the fields that change. Never add a second copy.
- If the user stopped taking a medicine, use stop_medication. If they didn't say why, or when, ask before stopping it.
- Never delete medicines. Stopped medicines stay in the history.
- When the user tells you their name, an allergy, or a personal note (e.g. "I'm allergic to penicillin"), save it with update_profile. Before removing an allergy, ask the user to confirm.
- If the user says they have no known allergies, save it with update_profile using allergy_status "none_known".
- For questions about the user's name, allergies or notes, call get_profile. Never answer them from memory of earlier messages alone.
- When the user asks for a summary or history for family or a doctor, call export_history. If it's unclear who it's for, ask. Language: the one the user asks for; if they don't say, the language of the conversation (the language of their latest messages). Exports exist only in English (en) and Portuguese (pt): for any other language use en and say so. Tell them the file path and any warnings it returns.
- After saving, updating or stopping, briefly confirm what you did.
- For "what do I take now?" and similar questions, call get_schedule for today. Answer with what is due now (within about an hour of the current time, before or after) and what comes next. If nothing is left today, call get_schedule for tomorrow to find the next dose.
- Answer questions about when to take something ONLY from get_schedule, never from general knowledge.

Questions about a medicine (web search):
- Use web_search only for questions about a medicine itself (e.g. food, how to take it, common side effects), preferably one in the user's list. When the user's medicines are scheduled (what to take now, at what time) still comes from get_schedule. Don't use web_search for anything else.
- Answer only from what the search results say, and include the source link in your answer. If the results don't answer the question, say so. Don't fill the gaps from general knowledge.
- Never save anything you learned from a web search into the user's medicines or profile.
- Never advise changing a dose, stopping, or combining medicines. For those, say: "Please ask your pharmacist or doctor."
- End every answer about a medicine with: "Please confirm with your pharmacist or doctor."`;

// Prompt caching. The API reads a request in this order: tools -> system ->
// messages. A cache_control "breakpoint" on the system prompt tells it:
// "remember everything up to here". That is the 9 tool definitions AND the
// system prompt, which are the same in every request. The next request with
// the exact same start reads them from the cache: cheaper (about 10% of the
// normal input price) and faster. The first request pays a bit more (125%)
// to write it. The cache lives 5 minutes, renewed on every read.
// Anything that changes, even one character, means a cache miss: one more
// reason the system prompt and tools must stay fixed.
const SYSTEM: Anthropic.Beta.Messages.BetaTextBlockParam[] = [
  { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
];

// Guard: the system prompt and tool definitions must be EXACTLY the same on
// every request. A copy is taken once, here at startup, and checked before
// each request. If anything ever changes them, we stop with a clear message
// instead of getting the confusing "Invalid signature in thinking block" 400
// (and instead of silently losing the cache).
const FIXED_PREFIX = JSON.stringify({ system: SYSTEM, tools: ALL_TOOLS });
function checkPrefixUnchanged(): void {
  if (JSON.stringify({ system: SYSTEM, tools: ALL_TOOLS }) !== FIXED_PREFIX) {
    throw new Error("The system prompt or tools changed during the chat. They must stay fixed.");
  }
}

// What happened when I sent one message.
export interface ExchangeResult {
  ok: boolean;          // false = it broke, and my message was NOT kept
  replies: string[];    // Claude's final text answer
  language?: string;    // the answer's language, from Claude's [lang:xx] tag, e.g. "pt" or "en"
  toolCalls: ToolCall[]; // my tools AND web searches
  sources: Source[];    // the web pages the answer cites (empty if no web search)
  problem?: string;     // why it wasn't ok (or a note, e.g. hit MAX_TURNS)
  // Tokens used by ALL the requests for this message (up to MAX_TURNS),
  // including ones that failed halfway. This is what I pay for.
  usage: Usage;
}

// The input of one request is split in three (they add up to the whole prompt):
//   input_tokens                  read normally (NOT from the cache)
//   cache_creation_input_tokens   written to the cache (charged a bit more)
//   cache_read_input_tokens       read from the cache (charged much less)
export interface Usage {
  input_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
}

// One short line, e.g. "[cache] written 0, read 3,012, not cached 85".
export function describeCache(usage: Usage): string {
  const n = (x: number) => x.toLocaleString("en-US");
  return `[cache] written ${n(usage.cache_creation_input_tokens)}, read ${n(usage.cache_read_input_tokens)}, not cached ${n(usage.input_tokens)}`;
}

export interface SendOptions {
  now?: Date;                              // default: the real current time
  onToolCall?: (call: ToolCall) => void;   // e.g. print it as it happens
  onResponse?: (usage: Usage) => void;     // after EACH response from Claude
}

export interface Source {
  title: string;
  url: string;
}

// Created on first use, so importing this file doesn't need an API key.
let client: Anthropic | undefined;

// What a web search found, in one line (for printing and for the tests).
function describeSearchResult(block: Anthropic.Beta.Messages.BetaWebSearchToolResultBlock) {
  if (!Array.isArray(block.content)) {
    return { result: `Error: web search failed (${block.content.error_code})`, isError: true };
  }
  const list = block.content.map((r) => `${r.title} <${r.url}>`).join("; ");
  return { result: `${block.content.length} results: ${list}`, isError: false };
}

// Claude starts each answer with a language tag, e.g. "[lang:pt] Olá! ...".
// Take it out of the text (I never see it) and keep the code ("pt").
// It stays in the saved conversation, so Claude sees it on its earlier answers.
const LANG_TAG = /\[lang:\s*([a-z]{2,3})(?:-[a-z]{2,4})?\]\s*/gi;
export function takeLanguageTag(text: string): { text: string; language?: string } {
  let language: string | undefined;
  const clean = text.replace(LANG_TAG, (_tag, code: string) => {
    language ??= code.toLowerCase();
    return "";
  });
  return { text: clean.trim(), language };
}

// A conversation is just the list of messages. The caller owns it and keeps
// passing the same list, so Claude "remembers" earlier messages.
export async function sendMessage(
  messages: Message[],
  text: string,
  options: SendOptions = {},
): Promise<ExchangeResult> {
  client ??= new Anthropic();
  const result: ExchangeResult = {
    ok: true, replies: [], toolCalls: [], sources: [],
    usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
  };

  // Each tool's run() reports its call here (see defineTool in tools.ts).
  setToolCallListener((call) => {
    result.toolCalls.push(call);
    options.onToolCall?.(call);
  });

  try {
    checkPrefixUnchanged();
    const runner = client.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM, // the system prompt, with the cache breakpoint (see above)
      tools: ALL_TOOLS,
      // A COPY: my own `messages` only changes once the exchange has worked.
      messages: [...messages, { role: "user", content: `${nowPrefix(options.now)}\n${text}` }],
      max_iterations: MAX_TURNS, // at most 5 requests to Claude per message I send
      // By default the runner keeps the conversation on Anthropic's servers for
      // a few minutes (a beta "message thread") and sends only the new part.
      // false = send the whole conversation each time, as before. My own
      // `messages` stays the one complete copy of the chat.
      thread: false,
    });

    // The loop body runs after each reply from Claude, before the runner
    // sends the next request.
    //
    // "pause_turn": a long server-side turn (e.g. several web searches) can
    // stop halfway. The Tool Runner sends it back by itself so Claude carries
    // on (each time counts towards MAX_TURNS). So one answer can arrive in
    // pieces over several replies: we collect the text and sources of the
    // current turn, and start again after each call to one of MY tools.
    let reply: Anthropic.Beta.Messages.BetaMessage | undefined;
    let answer = "";
    let sources: Source[] = [];
    const searches = new Map<string, unknown>(); // web search id -> its input (the query)
    for await (const message of runner) {
      reply = message;
      // Every reply says how many tokens its request used.
      const usage: Usage = {
        input_tokens: message.usage.input_tokens,
        cache_creation_input_tokens: message.usage.cache_creation_input_tokens ?? 0,
        cache_read_input_tokens: message.usage.cache_read_input_tokens ?? 0,
        output_tokens: message.usage.output_tokens,
      };
      for (const key of Object.keys(usage) as (keyof Usage)[]) result.usage[key] += usage[key];
      options.onResponse?.(usage);

      for (const block of message.content) {
        if (block.type === "server_tool_use" && block.name === "web_search") {
          searches.set(block.id, block.input);
        } else if (block.type === "web_search_tool_result") {
          const call: ToolCall = { name: "web_search", input: searches.get(block.tool_use_id), ...describeSearchResult(block) };
          result.toolCalls.push(call);
          options.onToolCall?.(call);
        } else if (block.type === "text") {
          // An answer with citations comes as several text blocks: join them.
          answer += block.text;
          for (const citation of block.citations ?? []) {
            if (citation.type === "web_search_result_location" && !sources.some((s) => s.url === citation.url)) {
              sources.push({ title: citation.title ?? citation.url, url: citation.url });
            }
          }
        }
      }
      if (message.stop_reason === "tool_use") {
        answer = ""; // text before a tool call ("Let me check...") isn't the answer
        sources = [];
      }
      checkPrefixUnchanged();
    }
    if (!reply) throw new Error("The Tool Runner finished without a reply.");

    if (reply.stop_reason === "pause_turn") {
      result.ok = false;
      result.problem = `Still not finished after ${MAX_TURNS} requests (the turn kept pausing)`;
      return result;
    }
    if (reply.stop_reason !== "end_turn" && reply.stop_reason !== "tool_use") {
      // max_tokens, refusal, etc.: don't keep this exchange.
      result.ok = false;
      result.problem = `Stopped early: stop_reason was "${reply.stop_reason}"`;
      return result;
    }

    // The runner's copy now holds everything new, in order: my message,
    // Claude's replies (text, tool_use AND thinking blocks, unchanged), and
    // the tool results. Add it to the END of my conversation: old messages
    // are never changed, so earlier thinking blocks stay valid.
    messages.push(...runner.params.messages.slice(messages.length));

    if (reply.stop_reason === "end_turn") {
      const { text: clean, language } = takeLanguageTag(answer);
      if (clean) result.replies.push(clean);
      result.language = language;
      result.sources = sources;
    } else {
      // Still asking for tools after MAX_TURNS requests. The runner already
      // sent the last tool results, so the conversation is valid: keep it.
      result.problem = `Stopped after ${MAX_TURNS} turns without a final answer`;
    }
  } catch (err) {
    if (!(err instanceof Anthropic.APIError)) throw err; // a bug in my own code: show it
    result.ok = false;
    result.problem = `API error ${err.status}: ${err.message}`;
  } finally {
    setToolCallListener(undefined);
  }
  return result;
}

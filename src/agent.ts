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

export const MODEL = "claude-haiku-5-5";
const MAX_TURNS = 5;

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
- When the user asks for a summary or history for family or a doctor, call export_history. If it's unclear who it's for, ask. Use the language the user is writing in (en or pt) unless they ask for another. Tell them the file path and any warnings it returns.
- After saving, updating or stopping, briefly confirm what you did.
- For "what do I take now?" and similar questions, call get_schedule for today. Answer with what is due now (within about an hour of the current time, before or after) and what comes next. If nothing is left today, call get_schedule for tomorrow to find the next dose.
- Answer questions about when to take something ONLY from get_schedule, never from general knowledge.`;

// Guard: the system prompt and tool definitions must be EXACTLY the same on
// every request. A copy is taken once, here at startup, and checked before
// each request. If anything ever changes them, we stop with a clear message
// instead of getting the confusing "Invalid signature in thinking block" 400.
const FIXED_PREFIX = JSON.stringify({ system: SYSTEM_PROMPT, tools });
function checkPrefixUnchanged(): void {
  if (JSON.stringify({ system: SYSTEM_PROMPT, tools }) !== FIXED_PREFIX) {
    throw new Error("The system prompt or tools changed during the chat. They must stay fixed.");
  }
}

// What happened when I sent one message.
export interface ExchangeResult {
  ok: boolean;          // false = it broke, and my message was NOT kept
  replies: string[];    // Claude's final text answer(s)
  toolCalls: ToolCall[];
  problem?: string;     // why it wasn't ok (or a note, e.g. hit MAX_TURNS)
}

export interface SendOptions {
  now?: Date;                              // default: the real current time
  onToolCall?: (call: ToolCall) => void;   // e.g. print it as it happens
}

// Created on first use, so importing this file doesn't need an API key.
let client: Anthropic | undefined;

// A conversation is just the list of messages. The caller owns it and keeps
// passing the same list, so Claude "remembers" earlier messages.
export async function sendMessage(
  messages: Message[],
  text: string,
  options: SendOptions = {},
): Promise<ExchangeResult> {
  client ??= new Anthropic();
  const result: ExchangeResult = { ok: true, replies: [], toolCalls: [] };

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
      system: SYSTEM_PROMPT,
      tools,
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
    let reply: Anthropic.Beta.Messages.BetaMessage | undefined;
    for await (const message of runner) {
      reply = message;
      checkPrefixUnchanged();
    }
    if (!reply) throw new Error("The Tool Runner finished without a reply.");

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
      for (const block of reply.content) {
        if (block.type === "text") result.replies.push(block.text);
      }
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

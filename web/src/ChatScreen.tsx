// Screen 2: Chat with the assistant. POST /api/chat sends my message; the
// server keeps the conversation and runs the same agent as `npm start`.
// Voice (speech.ts): a mic button to speak instead of typing, and an option
// to read the answers aloud. Both use the browser, not the server.
import { Fragment, useEffect, useRef, useState, type Dispatch, type FormEvent, type KeyboardEvent, type SetStateAction } from "react";
import { ApiError, exportKindOf, resetChat, sendChat, type ChatAnswer, type ExportKind } from "./api";
import { ShareExport } from "./ShareExport";
import {
  canListen,
  canSpeak,
  listen,
  loadReadAloud,
  loadMicLang,
  micLangLabel,
  saveReadAloud,
  speak,
  stopSpeaking,
  type Listener,
} from "./speech";

export interface Bubble {
  role: "user" | "assistant" | "error";
  text: string;
  toolCalls?: ChatAnswer["toolCalls"];
  sources?: ChatAnswer["sources"];
}

// What each tool did, in plain words (shown small under the answer).
const TOOL_WORDS: Record<string, string> = {
  add_medication: "saved a medicine",
  update_medication: "updated a medicine",
  stop_medication: "stopped a medicine",
  list_medications: "checked your medicines",
  get_schedule: "checked your schedule",
  get_profile: "checked your profile",
  update_profile: "updated your profile",
  export_history: "made an export",
  web_search: "searched INFARMED / EMA",
};

// The bubbles are kept for this browser tab (sessionStorage), so a page
// reload doesn't empty the chat. If storage is blocked, the chat still works.
const STORAGE_KEY = "chat-bubbles";
export function loadBubbles(): Bubble[] {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]") as Bubble[];
  } catch {
    return [];
  }
}
export function saveBubbles(bubbles: Bubble[]): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(bubbles));
  } catch {
    /* storage blocked: fine, it just won't survive a reload */
  }
}

// Claude sometimes writes **bold**. Show it as bold; everything else as plain text.
function withBold(text: string) {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>));
}

// What was already in the box + what I said, with one space between.
function joinText(before: string, said: string): string {
  return [before.trim(), said.trim()].filter(Boolean).join(" ");
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

export function ChatScreen({ bubbles, setBubbles }: { bubbles: Bubble[]; setBubbles: Dispatch<SetStateAction<Bubble[]>> }) {
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  // Voice settings (remembered in this browser) and what's happening now.
  // The microphone language is chosen at the bottom of Medicines; this screen is
  // re-created each time I open the Chat tab, so it always reads the latest one.
  // Read-aloud doesn't use it: it follows each answer's own language.
  const [micLang] = useState(loadMicLang);
  const [readAloud, setReadAloud] = useState(loadReadAloud);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceNote, setVoiceNote] = useState(""); // e.g. "I didn't hear anything"
  const listenerRef = useRef<Listener | null>(null);

  // Scroll to the newest bubble.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [bubbles, waiting]);

  // Leaving the Chat tab: stop listening and stop reading.
  useEffect(
    () => () => {
      listenerRef.current?.cancel();
      stopSpeaking();
    },
    [],
  );

  async function sendText(raw: string) {
    const text = raw.trim();
    if (!text || waiting) return;
    setDraft("");
    setBubbles((b) => [...b, { role: "user", text }]);
    setWaiting(true);
    try {
      const answer = await sendChat(text);
      const reply = answer.reply || "(No answer)";
      setBubbles((b) => [
        ...b,
        { role: "assistant", text: reply, toolCalls: answer.toolCalls, sources: answer.sources },
        ...(answer.problem ? [{ role: "error" as const, text: answer.problem }] : []),
      ]);
      if (readAloud && canSpeak && answer.reply) {
        setSpeaking(true);
        // In the answer's own language; if the server didn't say, the mic language.
        speak(answer.reply, answer.language ?? micLang, () => setSpeaking(false));
      }
    } catch (e) {
      // The server did NOT keep my message: say so, and put it back in the box.
      const why = e instanceof ApiError ? e.message : String(e);
      setBubbles((b) => [...b, { role: "error", text: `${why}\nYour message was not kept. Please try again.` }]);
      setDraft(text);
    } finally {
      setWaiting(false);
    }
  }

  function send(event?: FormEvent) {
    event?.preventDefault();
    // Pressed Send while still listening: use what's in the box, don't send twice.
    listenerRef.current?.cancel();
    listenerRef.current = null;
    setListening(false);
    void sendText(draft);
  }

  function stopReading() {
    stopSpeaking();
    setSpeaking(false);
  }

  // The mic button: tap to start, tap again to stop. It also stops when I pause,
  // and then the message is sent by itself.
  function toggleMic() {
    stopReading();
    if (listenerRef.current) {
      listenerRef.current.stop(); // onDone below still sends what was heard
      return;
    }
    const before = draft;
    setVoiceNote("");
    try {
      listenerRef.current = listen(micLang, {
        onWords: (said) => setDraft(joinText(before, said)),
        onDone: (said) => {
          listenerRef.current = null;
          setListening(false);
          if (said) void sendText(joinText(before, said));
        },
        onError: setVoiceNote,
      });
      setListening(true);
    } catch {
      setVoiceNote("Speech recognition didn't start. Use the mic on your keyboard instead.");
    }
  }

  function toggleReadAloud(on: boolean) {
    setReadAloud(on);
    saveReadAloud(on);
    if (!on) stopReading();
  }

  async function newChat() {
    if (waiting) return;
    stopReading();
    try {
      await resetChat();
      setBubbles([]);
    } catch (e) {
      setBubbles((b) => [...b, { role: "error", text: e instanceof ApiError ? e.message : String(e) }]);
    }
  }

  // On a computer: Enter sends, Shift+Enter is a new line. (On a phone, use the Send button.)
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }

  return (
    <div className="chat">
      <header className="chat-header">
        <h1>Chat</h1>
        {bubbles.length > 0 && (
          <button className="button button-secondary button-small" onClick={newChat} disabled={waiting}>
            New chat
          </button>
        )}
      </header>

      {(canListen || canSpeak) && (
        <div className="voice-settings">
          {canSpeak && (
            <div className="voice-row">
              <label className="toggle">
                <input type="checkbox" checked={readAloud} onChange={(e) => toggleReadAloud(e.target.checked)} />
                Read answers aloud
              </label>
              {speaking && (
                <button type="button" className="button button-secondary button-small" onClick={stopReading}>
                  Stop reading
                </button>
              )}
            </div>
          )}        </div>
      )}

      <div className="bubbles" aria-live="polite">
        {bubbles.length === 0 && (
          <p className="muted chat-hint">
            Ask about your medicines, e.g. “What do I take tonight?” or tell me about a new prescription.
          </p>
        )}
        {bubbles.map((bubble, i) => (
          <div
            key={i}
            className={`bubble bubble-${bubble.role}`}
            role={bubble.role === "error" ? "alert" : undefined}
            onClick={bubble.role === "assistant" && speaking ? stopReading : undefined}
          >
            <p className="bubble-text">{withBold(bubble.text)}</p>
            {bubble.toolCalls && bubble.toolCalls.length > 0 && (
              <p className="bubble-tools">
                {[...new Set(bubble.toolCalls.map((c) => TOOL_WORDS[c.name] ?? c.name))].join(" · ")}
              </p>
            )}
            {/* An export made in this answer: get it and share it right here. */}
            {bubble.toolCalls?.map(exportKindOf).filter((k): k is ExportKind => !!k)
              .filter((k, j, all) => all.findIndex((o) => o.audience === k.audience && o.language === k.language) === j)
              .map((kind) => <ShareExport key={`${kind.audience}-${kind.language}`} kind={kind} />)}
            {bubble.sources && bubble.sources.length > 0 && (
              <ul className="bubble-sources" aria-label="Sources">
                {bubble.sources.map((s) => (
                  <li key={s.url}>
                    <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {waiting && (
          <div className="bubble bubble-assistant bubble-waiting">
            <p className="bubble-text">Thinking…</p>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form className="composer" onSubmit={send}>
        <div className="composer-row">
          <label htmlFor="message" className="visually-hidden">Your message</label>
          <textarea
            id="message"
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={listening ? "Listening…" : "Type a message…"}
            enterKeyHint="send"
          />
          {canListen && (
            <button
              type="button"
              className="button button-secondary mic"
              aria-pressed={listening}
              aria-label={listening ? "Stop listening" : "Speak your message"}
              onClick={toggleMic}
              disabled={waiting}
            >
              <MicIcon />
            </button>
          )}
          <button className="button" type="submit" disabled={waiting || !draft.trim()}>
            Send
          </button>
        </div>
        <p className="voice-note muted" aria-live="polite">
          {listening
            ? `Listening (${micLangLabel(micLang)})… Tap the microphone to stop.`
            : voiceNote || (!canListen && "Tip: to speak instead of typing, use the microphone on your keyboard.")}
        </p>
      </form>
    </div>
  );
}

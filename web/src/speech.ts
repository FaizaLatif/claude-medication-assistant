// Voice in the Chat screen, using what the browser already has (no package):
//   - speech to text: SpeechRecognition (Chrome calls it webkitSpeechRecognition),
//     in the microphone language I chose
//   - text to speech: speechSynthesis, in each answer's own language (the
//     server sends it with the reply), with the best voice the phone has
// Privacy: Chrome sends the recorded audio to Google to turn it into text,
// and Safari sends it to Apple. Reading aloud happens on the phone.

export type MicLang = "en-GB" | "pt-PT";
export const MIC_LANGS: { id: MicLang; label: string }[] = [
  { id: "en-GB", label: "English" },
  { id: "pt-PT", label: "Português" },
];

// --- Remembered settings (localStorage: kept after closing the app) ---------

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked: use the default
  }
}
function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: fine, it just won't be remembered */
  }
}

// The microphone language (bottom of the Medicines screen): what the browser
// listens for. Until I choose one, it follows the phone/browser language:
// Portuguese -> pt-PT, anything else -> English. Read-aloud doesn't use it: it
// follows each answer's own language (from the server).
// (Saved under the old key "voice-lang", so an earlier choice is kept.)
export function loadMicLang(): MicLang {
  const saved = load("voice-lang");
  if (saved === "en-GB" || saved === "pt-PT") return saved;
  return navigator.language.toLowerCase().startsWith("pt") ? "pt-PT" : "en-GB";
}
export const micLangLabel = (lang: MicLang) => MIC_LANGS.find((l) => l.id === lang)?.label ?? lang;
export const saveMicLang = (lang: MicLang) => save("voice-lang", lang);
export const loadReadAloud = (): boolean => load("read-aloud") === "on";
export const saveReadAloud = (on: boolean) => save("read-aloud", on ? "on" : "off");

// --- Speech to text ------------------------------------------------------------

// TypeScript doesn't know SpeechRecognition yet, so I describe the parts I use.
interface RecognitionEvent {
  results: { length: number; [i: number]: { 0: { transcript: string } } };
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => Recognition;

const Recognition: RecognitionConstructor | undefined =
  (window as unknown as { SpeechRecognition?: RecognitionConstructor }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: RecognitionConstructor }).webkitSpeechRecognition;

export const canListen = Recognition !== undefined;
export const canSpeak = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

export interface Listener {
  stop(): void; // stop listening; what was heard so far is still used
  cancel(): void; // stop listening and throw away what was heard
}

// Starts listening. While I speak, onWords gets everything heard so far
// (it changes as the browser gets more sure). When I pause or tap stop,
// onDone gets the final words ("" if nothing was heard).
export function listen(
  lang: MicLang,
  handlers: { onWords: (said: string) => void; onDone: (said: string) => void; onError: (message: string) => void },
): Listener {
  if (!Recognition) throw new Error("Speech recognition is not supported");
  const recognition = new Recognition();
  recognition.lang = lang;
  recognition.interimResults = true; // show the words while I speak
  recognition.continuous = false; // stop by itself when I pause

  let said = "";
  recognition.onresult = (event) => {
    said = "";
    for (let i = 0; i < event.results.length; i++) said += event.results[i][0].transcript;
    handlers.onWords(said);
  };
  recognition.onerror = (event) => {
    const message = ERROR_WORDS[event.error];
    if (message) handlers.onError(message);
  };
  recognition.onend = () => handlers.onDone(said.trim());
  recognition.start();

  return {
    stop: () => recognition.stop(),
    cancel: () => {
      recognition.onend = null;
      recognition.onerror = null;
      recognition.abort();
    },
  };
}

// The browser's error codes, in plain words. "aborted" isn't listed: that's me stopping it.
const ERROR_WORDS: Record<string, string> = {
  "not-allowed": "The microphone isn't allowed. Allow it for this site in the browser settings, or use the mic on your keyboard.",
  "service-not-allowed": "Speech recognition isn't allowed here. Use the mic on your keyboard instead.",
  "audio-capture": "No microphone was found. Use the mic on your keyboard instead.",
  "no-speech": "I didn't hear anything. Tap the microphone and try again.",
  network: "Speech recognition needs an internet connection. You can type instead.",
  "language-not-supported": "This language isn't available for speech recognition here.",
};

// --- Text to speech ----------------------------------------------------------

// Only the main answer is read: no "Sources:" list, no links, no ** marks.
export function textForSpeech(text: string): string {
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const plain = line.replace(/\*/g, "").trim();
    // A "Sources:" / "Fontes:" heading: the rest is the list of sources.
    if (/^(sources?|fontes?|references?|referências|links?)\s*:?$/i.test(plain)) break;
    // A line that is only a link, e.g. "- https://..." or "- [EMA](https://...)".
    if (/^(?:[-•]|\d+[.)])?\s*(?:\[[^\]]*\]\()?https?:\/\/\S+$/.test(plain)) continue;
    kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1") // [label](url) -> label
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\*\*/g, "")
    .trim();
}

// The answer's language from the server ("pt", "en", "es"...) -> the voice
// language to look for. Portuguese means Portugal's (pt-PT), not Brazil's.
const PREFERRED: Record<string, string> = { pt: "pt-PT", en: "en-GB" };
export function voiceLangFor(code: string): string {
  const base = code.toLowerCase().slice(0, 2);
  return PREFERRED[base] ?? code;
}

// The most natural voice the phone has for this language. Each voice gets points:
//   exactly this language (pt-PT, not pt-BR)    +100   (same language, other country: +50)
//   "Natural", "Online", "Neural", "Enhanced",
//   "Premium" (the newer, human-sounding voices) +20
//   a Google voice                                +10   (better than old system voices in Chrome)
//   the phone's default voice                     +5
//   "compact" / eSpeak (robotic)                  -20
function pickVoice(lang: string): SpeechSynthesisVoice | undefined {
  const want = lang.toLowerCase();
  const score = (v: SpeechSynthesisVoice) => {
    const l = v.lang.replace("_", "-").toLowerCase();
    let points = l === want ? 100 : l.startsWith(want.slice(0, 2)) ? 50 : -1000;
    if (/natural|neural|enhanced|premium|online/i.test(v.name)) points += 20;
    if (/google/i.test(v.name)) points += 10;
    if (v.default) points += 5;
    if (/compact|espeak/i.test(v.name)) points -= 20;
    return points;
  };
  const best = speechSynthesis.getVoices().reduce<SpeechSynthesisVoice | undefined>(
    (top, v) => (!top || score(v) > score(top) ? v : top),
    undefined,
  );
  return best && score(best) > 0 ? best : undefined; // none for this language: the browser chooses
}

// Chrome loads its voice list in the background: ask for it early, so it's
// ready by the first answer.
if (canSpeak) speechSynthesis.getVoices();

// Each speak() gets a number, so a reply that was stopped can't report
// "finished" while the next one is being read.
let current = 0;

// Reads the text aloud, one sentence at a time (Chrome can cut off long text).
// language = the answer's language, e.g. "pt" (the best voice for it is chosen).
// onDone runs when it finishes or fails, not when stopSpeaking() stops it.
export function speak(text: string, language: string, onDone: () => void): void {
  const lang = voiceLangFor(language);
  speechSynthesis.cancel();
  const id = ++current;
  const sentences = textForSpeech(text)
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return onDone();

  const voice = pickVoice(lang);
  const finish = () => {
    if (id === current) onDone();
  };
  sentences.forEach((sentence, i) => {
    const utterance = new SpeechSynthesisUtterance(sentence);
    utterance.lang = lang;
    if (voice) utterance.voice = voice;
    if (i === sentences.length - 1) utterance.onend = finish;
    utterance.onerror = finish;
    speechSynthesis.speak(utterance);
  });
}

export function stopSpeaking(): void {
  current++;
  if (canSpeak) speechSynthesis.cancel();
}

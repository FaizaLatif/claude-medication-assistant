// Talking to my backend (src/server.ts). Every URL starts with /api, which
// Vite's proxy sends on to http://127.0.0.1:3001 (see vite.config.ts).
//
// These types describe what the server sends back. They mirror the server's
// own types (storage.ts, tools.ts), written again here because the web app
// is a separate program that runs in the browser.

export type Slot = "morning" | "lunch" | "evening" | "bedtime";

export interface ScheduledMedicine {
  id: string;
  name: string;
  dose: string;
  with_food: "with_food" | "without_food" | "not_specified";
}

export interface Schedule {
  date: string; // "YYYY-MM-DD"
  doses: { time: string; slot: Slot | null; medicines: ScheduledMedicine[] }[]; // in time order
  if_needed: ScheduledMedicine[];
  first_dose_time_unknown: (ScheduledMedicine & { every_hours: number | null })[];
}

export interface Medication {
  id: string;
  status: "current" | "stopped";
  name: string;
  dose: string;
  timing_type: "times_of_day" | "every_x_hours" | "when_needed";
  times_of_day: Slot[] | null;
  every_hours: number | null;
  first_dose_time?: string | null;
  with_food: "with_food" | "without_food" | "not_specified";
  start_date: string;
  duration_days: number | null;
  end_date: string | null;
  reason: string | null;
  prescribed_by?: string | null;
  stop_date?: string;
  stop_reason?: string;
}

export interface ToolCall {
  name: string;
  input: unknown;
  result: string;
  isError: boolean;
}

export interface ChatAnswer {
  reply: string;
  language: string | null; // the reply's language, e.g. "pt" or "en" (null if unknown)
  toolCalls: ToolCall[];
  sources: { title: string; url: string }[];
  problem?: string;
}

// A problem worth showing to me, in plain words.
export class ApiError extends Error {}

// The server said 401: no valid login cookie. App.tsx registers what to do
// (show the access code screen), so every screen gets it for free.
let onLoginNeeded: (() => void) | undefined;
export function whenLoginNeeded(handler: () => void): void {
  onLoginNeeded = handler;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError("Can't reach the assistant. Is it running? (npm run dev)");
  }
  // The server answers errors as { "error": "..." }; the Vite proxy answers
  // with 502/504 and no JSON when the server isn't running.
  const body = await response.json().catch(() => undefined);
  if (response.status === 401 && url !== "/api/login") onLoginNeeded?.();
  if (!response.ok) {
    throw new ApiError(body?.error ?? "Can't reach the assistant. Is it running? (npm run dev)");
  }
  return body as T;
}

export const getTodaySchedule = () => request<Schedule>("/api/schedule/today");

export const getMedications = (status: "current" | "stopped" | "all") =>
  request<Medication[]>(`/api/medications?status=${status}`);

export const sendChat = (message: string) =>
  request<ChatAnswer>("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });

export const resetChat = () => request<{ ok: true }>("/api/chat/reset", { method: "POST" });

// The server checks the code and sets the login cookie (the page never sees it).
export const login = (code: string) =>
  request<{ ok: true }>("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });

export const logout = () => request<{ ok: true }>("/api/logout", { method: "POST" });

// --- Exports (the PDFs for family / the doctor) ---------------------------------

export type Audience = "family" | "doctor";
export type ExportLanguage = "en" | "pt";
export interface ExportKind {
  audience: Audience;
  language: ExportLanguage;
}

// Exports are made ON DEMAND by the server (an up-to-date file each time;
// it reuses one made since my data last changed).
export const exportUrl = ({ audience, language }: ExportKind) => `/api/exports/${audience}/${language}`;

// Gets the export as a File (named by the server, e.g. "doctor-pt-2026-12-02.pdf").
// Can take up to a minute when a new PDF has to be made.
export async function fetchExport(kind: ExportKind): Promise<File> {
  let response: Response;
  try {
    response = await fetch(exportUrl(kind));
  } catch {
    throw new ApiError("Can't reach the assistant. Is it running?");
  }
  if (response.status === 401) onLoginNeeded?.();
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new ApiError(body?.error ?? "The export couldn't be made. Please try again.");
  }
  const blob = await response.blob();
  // Content-Disposition: attachment; filename="doctor-pt-2026-12-02.pdf"
  const name =
    /filename="?([^";]+)"?/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ??
    `${kind.audience}-${kind.language}.pdf`;
  const type = blob.type || (name.endsWith(".pdf") ? "application/pdf" : "text/markdown");
  return new File([blob], name, { type });
}

// What an export_history tool call in the chat made (its input), or undefined.
export function exportKindOf(call: ToolCall): ExportKind | undefined {
  if (call.name !== "export_history" || call.isError) return undefined;
  const input = call.input as Partial<ExportKind> | null;
  const audience = input?.audience;
  const language = input?.language;
  if ((audience === "family" || audience === "doctor") && (language === "en" || language === "pt")) {
    return { audience, language };
  }
  return undefined;
}

// --- Words shared by the screens ---------------------------------------------

export const SLOT_LABEL: Record<Slot, string> = {
  morning: "Morning", lunch: "Lunch", evening: "Evening", bedtime: "Bedtime",
};

export const FOOD_LABEL: Record<ScheduledMedicine["with_food"], string | null> = {
  with_food: "With food", without_food: "Without food", not_specified: null,
};

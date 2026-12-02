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

// --- Words shared by the screens ---------------------------------------------

export const SLOT_LABEL: Record<Slot, string> = {
  morning: "Morning", lunch: "Lunch", evening: "Evening", bedtime: "Bedtime",
};

export const FOOD_LABEL: Record<ScheduledMedicine["with_food"], string | null> = {
  with_food: "With food", without_food: "Without food", not_specified: null,
};

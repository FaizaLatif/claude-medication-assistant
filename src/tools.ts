// The tools Claude can use:
//   add_medication     save a new medicine
//   list_medications   find medicines (and their ids)
//   update_medication  fix a mistake in a saved medicine
//   stop_medication    mark a medicine as stopped (never deletes it)
//   get_schedule       what to take on a given day, sorted by time
//   get_profile        read my name, allergies and notes
//   update_profile     change my name, allergies and notes
//   export_history     write a Markdown summary for family or a doctor
//
// Each tool is made with betaZodTool() from the SDK, which bundles:
//   - name + description           -> sent to Claude
//   - inputSchema (a Zod schema)   -> turned into the JSON schema sent to Claude,
//                                     AND used to check Claude's input before run()
//   - run(input)                   -> the code that runs on my computer
// The SDK's Tool Runner (in agent.ts) calls run() for me: no switch by tool name.

import { randomUUID } from "node:crypto";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import {
  loadMedications, loadProfile, loadSettings, saveMedications, saveProfile,
  type Medication, type Profile,
} from "./storage.js";
import { exportHistory } from "./export.js";

// ===========================================================================
// 1. The input schemas (Zod): the ONE place each tool's fields are written
// ===========================================================================
// .describe() = the field description Claude sees.
// Checks like .min(1), .max(24), .regex() and .refine() are NOT sent to Claude
// (strict mode doesn't support them, see toStrictSchema below). Zod still
// checks them when Claude's input arrives; if one fails, Claude gets an error
// result and can fix the input.

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/; // "00:00" to "23:59"
const isoDate = () => z.iso.date().describe("YYYY-MM-DD");

// The medicine fields, written once and shared by add_medication (all
// required) and update_medication (all optional).
const MedicationFields = z.object({
  name: z.string().min(1).describe("Medication name, e.g. \"Brufen\""),
  dose: z.string().min(1).describe("Dose exactly as prescribed, e.g. \"400 mg\""),
  timing_type: z.enum(["times_of_day", "every_x_hours", "when_needed"]),
  times_of_day: z.array(z.enum(["morning", "lunch", "evening", "bedtime"])).nullable()
    .describe("Use when timing_type is times_of_day, otherwise null"),
  every_hours: z.int().min(1).max(24).nullable()
    .describe("1 to 24. Use when timing_type is every_x_hours, otherwise null"),
  first_dose_time: z.string().regex(HH_MM, "must be HH:MM, e.g. \"09:00\"").nullable()
    .describe(
      "HH:MM (24-hour) of the first dose on start_date. Use when timing_type is " +
      "every_x_hours; null if not known yet, or if timing_type is something else",
    ),
  with_food: z.enum(["with_food", "without_food", "not_specified"])
    .describe("Only what the doctor or leaflet said. If nothing was said, not_specified"),
  start_date: isoDate(),
  duration_days: z.int().min(1).nullable().describe("Number of days to take it, or null if ongoing"),
  reason: z.string().nullable().describe("What it is for, or null if unknown"),
  prescribed_by: z.string().min(1).nullable().describe(
    "Who prescribed it, e.g. \"Dentist\", \"Dr. Silva (cardiologist)\" or " +
    "\"Self / over the counter\". null if the user didn't say",
  ),
});

// The timing fields must match timing_type. Used for new AND updated medicines,
// so a correction can't leave a medicine half one way, half the other.
const CheckedMedicationFields = MedicationFields
  .refine((m) => m.timing_type !== "times_of_day" || (m.times_of_day?.length ?? 0) > 0, {
    message: "times_of_day is required when timing_type is times_of_day",
  })
  .refine((m) => m.timing_type === "times_of_day" || m.times_of_day === null, {
    message: "times_of_day must be null unless timing_type is times_of_day",
  })
  .refine((m) => m.timing_type !== "every_x_hours" || m.every_hours !== null, {
    message: "every_hours is required when timing_type is every_x_hours",
  })
  .refine((m) => m.timing_type === "every_x_hours" || m.every_hours === null, {
    message: "every_hours must be null unless timing_type is every_x_hours",
  })
  .refine((m) => m.timing_type === "every_x_hours" || m.first_dose_time === null, {
    message: "first_dose_time must be null unless timing_type is every_x_hours",
  });

const idField = () => z.string().describe("The id from list_medications");

const ListInput = z.object({
  status: z.enum(["current", "stopped", "all"]).optional()
    .describe("Which medicines to list. Defaults to current."),
});

// id first, then every medicine field made optional: Claude sends only what changes.
// (The timing rules are checked in updateMedication, on the merged result.)
const UpdateInput = z.object({ id: idField() }).extend(MedicationFields.partial().shape);

const StopInput = z.object({
  id: idField(),
  stop_date: isoDate(),
  stop_reason: z.string().min(1).describe("Why it was stopped, in the user's words"),
});

const ScheduleInput = z.object({ date: isoDate() });

const ProfileInput = z.object({});

const profileList = (description: string) =>
  z.array(z.string().trim().min(1)).optional().describe(description);
const UpdateProfileInput = z.object({
  name: z.string().trim().min(1).optional().describe("The user's name"),
  add_allergies: profileList("Allergies to add, e.g. [\"penicillin\"]"),
  remove_allergies: profileList("Allergies to remove, exactly as listed in the profile"),
  allergy_status: z.enum(["none_known", "unknown"]).optional().describe(
    "none_known when the user says they have no known allergies (only allowed " +
    "when no allergies are listed). Adding an allergy sets the status automatically.",
  ),
  add_notes: profileList("Notes to add, e.g. [\"Has trouble swallowing large tablets\"]"),
  remove_notes: profileList("Notes to remove, exactly as listed in the profile"),
});

const ExportInput = z.object({
  audience: z.enum(["family", "doctor"]),
  language: z.enum(["en", "pt"]).describe(
    "en = English, pt = Portuguese. The language the user asked for; if they didn't say, " +
    "the language of the conversation (the user's latest messages).",
  ),
});

// ===========================================================================
// 2. The functions that run when Claude calls a tool
// ===========================================================================
// The input arrives already checked by Zod, with the right types.

// end_date = the LAST day you take it. "4 days starting 17 Nov" means the
// 17th, 18th, 19th and 20th, so we add (duration_days - 1).
function calculateEndDate(startDate: string, durationDays: number | null): string | null {
  if (durationDays === null) return null; // ongoing
  const date = new Date(`${startDate}T00:00:00Z`); // UTC avoids daylight-saving surprises
  date.setUTCDate(date.getUTCDate() + durationDays - 1);
  return date.toISOString().slice(0, 10);
}

// Finds a medicine by id, or throws an error Claude can act on.
function findById(all: Medication[], id: string): Medication {
  const medication = all.find((m) => m.id === id);
  if (!medication) {
    throw new Error(`No medication with id "${id}". Call list_medications to get the right id.`);
  }
  return medication;
}

async function addMedication(input: z.infer<typeof CheckedMedicationFields>): Promise<Medication> {
  const medication: Medication = {
    id: randomUUID(),
    status: "current",
    ...input,
    end_date: calculateEndDate(input.start_date, input.duration_days),
  };
  const all = await loadMedications();
  all.push(medication);
  await saveMedications(all);
  return medication;
}

export async function listMedications({ status = "current" }: z.infer<typeof ListInput>): Promise<Medication[]> {
  const all = await loadMedications();
  return status === "all" ? all : all.filter((m) => m.status === status);
}

async function updateMedication({ id, ...changes }: z.infer<typeof UpdateInput>): Promise<Medication> {
  const all = await loadMedications();
  const existing = findById(all, id);

  // Put the changes on top of the saved entry, then check the WHOLE result
  // with the same rules as add_medication. (Zod keeps only the medicine
  // fields here, so id/status/stop info can't be changed by this tool.)
  // (The nulls first are for older entries that don't have these fields yet.)
  const merged = CheckedMedicationFields.parse({
    first_dose_time: null, prescribed_by: null, ...existing, ...changes,
  });

  const updated: Medication = { ...existing, ...merged };
  if ("start_date" in changes || "duration_days" in changes) {
    updated.end_date = calculateEndDate(updated.start_date, updated.duration_days);
  }

  all[all.indexOf(existing)] = updated;
  await saveMedications(all);
  return updated;
}

async function stopMedication({ id, stop_date, stop_reason }: z.infer<typeof StopInput>): Promise<Medication> {
  const all = await loadMedications();
  const existing = findById(all, id);

  if (existing.status === "stopped") {
    throw new Error(`${existing.name} was already stopped on ${existing.stop_date}.`);
  }
  // "YYYY-MM-DD" strings sort like dates, so < works here.
  if (stop_date < existing.start_date) {
    throw new Error(`stop_date ${stop_date} is before the start date ${existing.start_date}.`);
  }

  const stopped: Medication = { ...existing, status: "stopped", stop_date, stop_reason };
  all[all.indexOf(existing)] = stopped;
  await saveMedications(all);
  return stopped;
}

// --- get_schedule ----------------------------------------------------------

// What get_schedule says about each medicine (only what Claude needs).
type ScheduledMedicine = Pick<Medication, "id" | "name" | "dose" | "with_food">;
const short = (m: Medication): ScheduledMedicine =>
  ({ id: m.id, name: m.name, dose: m.dose, with_food: m.with_food });

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHHMM = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

// Whole days from one "YYYY-MM-DD" to another (UTC, so no daylight-saving surprises).
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

// Dose times on `date` for an every_x_hours medicine. Doses are counted from
// the first dose on start_date and carry on across midnight, so "every 8 h
// from 10:00" gives 10:00, 18:00, then 02:00 the next day, and so on.
function intervalDoseTimes(m: Medication, date: string): string[] {
  const dayStart = daysBetween(m.start_date, date) * 24 * 60; // minutes since start_date 00:00
  const dayEnd = dayStart + 24 * 60;
  const first = toMinutes(m.first_dose_time!);
  const step = m.every_hours! * 60;

  // Jump straight to the first dose on or after the start of `date`.
  let t = first + Math.max(0, Math.ceil((dayStart - first) / step)) * step;
  const times: string[] = [];
  for (; t < dayEnd; t += step) times.push(toHHMM(t - dayStart));
  return times;
}

export async function getSchedule({ date }: z.infer<typeof ScheduleInput>) {
  const settings = await loadSettings();

  // Only current medicines that are active on this day.
  const active = (await loadMedications()).filter(
    (m) =>
      m.status === "current" &&
      m.start_date <= date &&
      (m.end_date === null || date <= m.end_date),
  );

  // Collect doses by clock time: "08:00" -> { slot, medicines }.
  const byTime = new Map<string, { time: string; slot: string | null; medicines: ScheduledMedicine[] }>();
  const addDose = (time: string, slot: string | null, m: Medication) => {
    const entry = byTime.get(time) ?? { time, slot: null, medicines: [] };
    entry.slot ??= slot;
    entry.medicines.push(short(m));
    byTime.set(time, entry);
  };

  const ifNeeded: ScheduledMedicine[] = [];
  const firstDoseTimeUnknown: (ScheduledMedicine & { every_hours: number | null })[] = [];

  for (const m of active) {
    if (m.timing_type === "times_of_day") {
      for (const slot of m.times_of_day ?? []) addDose(settings.slot_times[slot], slot, m);
    } else if (m.timing_type === "every_x_hours") {
      if (!m.first_dose_time || !m.every_hours) {
        firstDoseTimeUnknown.push({ ...short(m), every_hours: m.every_hours });
      } else {
        for (const time of intervalDoseTimes(m, date)) addDose(time, null, m);
      }
    } else {
      ifNeeded.push(short(m));
    }
  }

  return {
    date,
    doses: [...byTime.values()].sort((a, b) => a.time.localeCompare(b.time)),
    if_needed: ifNeeded,
    first_dose_time_unknown: firstDoseTimeUnknown,
  };
}

// --- update_profile --------------------------------------------------------

// Compare ignoring upper/lower case: "Penicillin" and "penicillin" are the same.
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function updateProfile(
  changes: z.infer<typeof UpdateProfileInput>,
): Promise<{ profile: Profile; not_found: string[] }> {
  const profile = await loadProfile();
  const notFound: string[] = [];

  // Adds items that aren't already in the list (no duplicates).
  const addTo = (items: string[], toAdd: string[] = []) => {
    for (const item of toAdd) if (!items.some((i) => same(i, item))) items.push(item);
  };
  // Removes items; remembers any that weren't there, so Claude can say so.
  const removeFrom = (items: string[], toRemove: string[] = []) => {
    for (const r of toRemove) if (!items.some((i) => same(i, r))) notFound.push(r);
    return items.filter((i) => !toRemove.some((r) => same(r, i)));
  };

  if (changes.name) profile.name = changes.name;
  addTo(profile.allergies, changes.add_allergies);
  addTo(profile.notes, changes.add_notes);
  profile.allergies = removeFrom(profile.allergies, changes.remove_allergies);
  profile.notes = removeFrom(profile.notes, changes.remove_notes);

  // allergy_status follows the list; "none_known" only makes sense if it's empty.
  if (profile.allergies.length > 0) {
    if (changes.allergy_status === "none_known") {
      throw new Error(
        `Can't set "none_known": the profile still lists ${profile.allergies.join(", ")}. ` +
        "Ask the user to confirm, then remove those first. Nothing was changed.",
      );
    }
    profile.allergy_status = "has_allergies";
  } else if (changes.allergy_status) {
    profile.allergy_status = changes.allergy_status;
  } else if (profile.allergy_status === "has_allergies") {
    profile.allergy_status = "unknown"; // the last allergy was removed: we no longer know
  }

  await saveProfile(profile);
  return { profile, not_found: notFound };
}

// ===========================================================================
// 3. The tool definitions
// ===========================================================================

// Every tool call and its result is reported here, so the chat can print it
// and the tests can record it. agent.ts sets it for each message I send.
export interface ToolCall {
  name: string;
  input: unknown;
  result: string;
  isError: boolean;
}
let reportToolCall: ((call: ToolCall) => void) | undefined;
export function setToolCallListener(listener: ((call: ToolCall) => void) | undefined): void {
  reportToolCall = listener;
}

// The JSON schema Zod makes is not quite what strict mode accepts, so we clean it:
//   - drop the checks strict mode doesn't support (minimum, maximum, minLength,
//     pattern). Zod still checks them on the way in.
//   - write "string or null" as type: ["string", "null"] (Zod writes anyOf: [...])
//   - every object gets additionalProperties: false and a required list
// The result is exactly the JSON schema these tools had before the Tool Runner.
const UNSUPPORTED = ["$schema", "minimum", "maximum", "minLength", "maxLength", "pattern"];
type JsonSchema = Record<string, unknown>;
function toStrictSchema(schema: JsonSchema): JsonSchema {
  const anyOf = schema.anyOf as JsonSchema[] | undefined;
  if (anyOf?.length === 2 && anyOf.some((s) => s.type === "null")) {
    const { anyOf: _, ...rest } = schema;
    const other = toStrictSchema(anyOf.find((s) => s.type !== "null")!);
    return { ...other, ...rest, type: [other.type, "null"] };
  }
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED.includes(key)) continue;
    if (key === "properties") {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, JsonSchema>).map(([k, v]) => [k, toStrictSchema(v)]),
      );
    } else if (key === "items") {
      out.items = toStrictSchema(value as JsonSchema);
    } else {
      out[key] = value;
    }
  }
  if (out.type === "object") {
    out.required ??= [];
    out.additionalProperties = false;
  }
  return out;
}

// The Tool Runner runs all the tool calls in one reply AT THE SAME TIME.
// My tools read a JSON file, change it and write it back, so two at once
// could lose a change (two add_medication calls would both read the old
// list, and the second save would wipe out the first). So they wait in a
// queue and run one at a time, in the order Claude asked for them.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.catch(() => {}); // a failed tool must not block the next one
  return result;
}

// Our version of betaZodTool: the same, plus strict mode, the cleaned schema,
// readable Zod errors, one-at-a-time, and reporting each call. run() returns
// any value; it's sent to Claude as JSON. If run() throws, the Tool Runner
// sends Claude an is_error result with the message, so it can fix the input
// or tell me.
function defineTool<Schema extends z.ZodType<object>>(options: {
  name: string;
  description: string;
  inputSchema: Schema;
  run: (input: z.infer<Schema>) => Promise<unknown>;
}) {
  const { name, inputSchema, run } = options;
  const tool = betaZodTool({
    name,
    description: options.description,
    strict: true,
    inputSchema,
    run: (input) => oneAtATime(async () => {
      try {
        const result = JSON.stringify(await run(input));
        reportToolCall?.({ name, input, result, isError: false });
        return result;
      } catch (err) {
        const message =
          err instanceof z.ZodError ? z.prettifyError(err) : err instanceof Error ? err.message : String(err);
        reportToolCall?.({ name, input, result: `Error: ${message}`, isError: true });
        throw new Error(message); // the Tool Runner sends Claude "Error: <message>"
      }
    }),
  });
  return {
    ...tool,
    // The cleaned schema (see toStrictSchema) instead of Zod's raw one.
    input_schema: toStrictSchema(z.toJSONSchema(inputSchema, { reused: "inline" })),
    // Zod checks the input BEFORE run(). Make those errors readable too, and report them.
    parse: (input: unknown) => {
      const parsed = inputSchema.safeParse(input);
      if (parsed.success) return parsed.data;
      const message = z.prettifyError(parsed.error);
      reportToolCall?.({ name, input, result: `Error: ${message}`, isError: true });
      throw new Error(message);
    },
  } as typeof tool;
}

export const tools = [
  defineTool({
    name: "add_medication",
    description:
      "Save a NEW medication to the user's list. Only call this when the name, dose, " +
      "timing and start date are all known, and the user has confirmed the summary. " +
      "Never guess a dose: if the user did not say it, ask them instead of calling this tool.",
    inputSchema: CheckedMedicationFields,
    run: addMedication,
  }),
  defineTool({
    name: "list_medications",
    description:
      "List the user's saved medications with their ids. Call this to find the id of " +
      "the medicine the user means before updating or stopping it.",
    inputSchema: ListInput,
    run: listMedications,
  }),
  defineTool({
    name: "update_medication",
    description:
      "Fix a mistake in a saved medication. Send the id and ONLY the fields that change. " +
      "A field left out stays as it is; a field set to null is cleared. " +
      "Get the id from list_medications. Never guess a dose.",
    inputSchema: UpdateInput,
    run: updateMedication,
  }),
  defineTool({
    name: "stop_medication",
    description:
      "Mark a medication as stopped. It stays in the history; nothing is deleted. " +
      "Only call this when you know the date it was stopped and the reason. " +
      "Get the id from list_medications.",
    inputSchema: StopInput,
    run: stopMedication,
  }),
  defineTool({
    name: "get_schedule",
    description:
      "Get what the user takes on one day: doses sorted by clock time, medicines taken " +
      "only if needed, and every_x_hours medicines whose first dose time is unknown. " +
      "Only current medicines active on that day are included. Use this for any " +
      "question about when to take something.",
    inputSchema: ScheduleInput,
    run: getSchedule,
  }),
  defineTool({
    name: "get_profile",
    description:
      "Read the user's profile: their name, allergies and personal notes. Call this " +
      "for any question about who the user is or what they are allergic to.",
    inputSchema: ProfileInput,
    run: loadProfile,
  }),
  defineTool({
    name: "update_profile",
    description:
      "Change the user's profile: their name, allergies and personal notes. Send only " +
      "what changes. Returns the whole updated profile. " +
      "Only remove an allergy after the user has confirmed it.",
    inputSchema: UpdateProfileInput,
    run: updateProfile,
  }),
  defineTool({
    name: "export_history",
    description:
      "Write the user's medication history to a PDF file (or a Markdown file if the PDF " +
      "can't be made) and return its path, its format and any warnings. This can take a minute. " +
      "family: name, allergies, current medicines and when to take them. " +
      "doctor: profile, allergies, current medicines with start date and prescriber, " +
      "then past medicines with dates and why they were stopped.",
    inputSchema: ExportInput,
    run: ({ audience, language }) => exportHistory(audience, language),
  }),
];

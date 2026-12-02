// Builds the history export for family or a doctor, in English or Portuguese.
// Used by the export_history tool in tools.ts.
//   1. Gather my saved data HERE, in plain code, into one ready-to-print
//      document (so nothing is made up: Claude only picks audience + language).
//   2. Turn it into a PDF with my medication-export skill (pdf-export.ts),
//      or, if that isn't set up or fails, into a Markdown file.

import { mkdir, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getExportsDir, getLastChange, loadMedications, loadProfile, loadSettings,
  type Medication, type Profile, type Settings,
} from "./storage.js";
import { makePdf } from "./pdf-export.js";

export type Audience = "family" | "doctor";
export type Language = "en" | "pt";

const PROJECT_DIR = fileURLToPath(new URL("../", import.meta.url));

// ---------------------------------------------------------------------------
// The wording, in both languages. Medicine names, doses and my own reasons are
// NOT translated: they are written exactly as I entered them.
// ---------------------------------------------------------------------------
const TEXT = {
  en: {
    titleFamily: "Medication summary",
    titleDoctor: "Medication history",
    generatedOn: "Generated on",
    name: "Name",
    notRecorded: "(not recorded)",
    allergies: "Allergies",
    noKnownAllergies: "No known allergies",
    allergiesNotRecorded: "Not recorded (ask the patient)",
    noneRecorded: "None recorded",
    notes: "Notes",
    current: "Current medicines",
    noCurrent: "No current medicines recorded.",
    past: "Past medicines",
    noPast: "No past medicines recorded.",
    medicine: "Medicine",
    dose: "Dose",
    whenToTake: "When to take",
    food: "Food",
    start: "Start",
    end: "End",
    until: "Until",
    ongoing: "Ongoing",
    prescribedBy: "Prescribed by",
    reason: "Reason",
    whyStopped: "Why stopped",
    courseCompleted: "Course completed",
    slots: { morning: "Morning", lunch: "Lunch", evening: "Evening", bedtime: "Bedtime" },
    everyHours: (h: number) => `Every ${h} hours`,
    firstDose: (t: string) => `first dose at ${t}`,
    firstDoseUnknown: "first dose time not recorded",
    whenNeeded: "Only if needed",
    withFood: { with_food: "With food", without_food: "Without food", not_specified: "—" },
    disclaimer: "Generated from the patient's own records. Please confirm with the patient.",
  },
  pt: {
    titleFamily: "Resumo da medicação",
    titleDoctor: "Histórico de medicação",
    generatedOn: "Gerado em",
    name: "Nome",
    notRecorded: "(não registado)",
    allergies: "Alergias",
    noKnownAllergies: "Sem alergias conhecidas",
    allergiesNotRecorded: "Não registado (perguntar ao doente)",
    noneRecorded: "Nenhuma registada",
    notes: "Notas",
    current: "Medicação atual",
    noCurrent: "Nenhuma medicação atual registada.",
    past: "Medicação anterior",
    noPast: "Nenhuma medicação anterior registada.",
    medicine: "Medicamento",
    dose: "Dose",
    whenToTake: "Quando tomar",
    food: "Refeições",
    start: "Início",
    end: "Fim",
    until: "Até",
    ongoing: "Contínuo",
    prescribedBy: "Prescrito por",
    reason: "Motivo",
    whyStopped: "Motivo da paragem",
    courseCompleted: "Tratamento concluído",
    slots: { morning: "Manhã", lunch: "Almoço", evening: "Noite", bedtime: "Ao deitar" },
    everyHours: (h: number) => `De ${h} em ${h} horas`,
    firstDose: (t: string) => `primeira toma às ${t}`,
    firstDoseUnknown: "hora da primeira toma não registada",
    whenNeeded: "Só se necessário",
    withFood: { with_food: "Com alimentos", without_food: "Sem alimentos", not_specified: "—" },
    disclaimer: "Gerado a partir dos registos do próprio doente. Por favor, confirme com o doente.",
  },
};
type Text = (typeof TEXT)["en"];

// ---------------------------------------------------------------------------
// The export DOCUMENT: everything that goes on the page, ready to print.
// Both outputs are made from this same object:
//   - the PDF (sent as JSON to Claude, laid out by my medication-export skill)
//   - the Markdown fallback (written here, no API call)
// So both always say exactly the same thing.
// ---------------------------------------------------------------------------
export interface ExportTable {
  heading: string;
  columns: string[];
  rows: string[][];       // every cell is text; empty values are "—"
  empty_text: string;     // shown instead of the table when there are no rows
}
export interface ExportDocument {
  audience: Audience;
  language: Language;
  title: string;
  name_label: string;
  patient_name: string;
  generated_on_label: string;
  generated_on: string;   // YYYY-MM-DD
  allergies: { heading: string; items: string[] };     // "No known allergies" etc. when empty
  notes: { heading: string; items: string[] } | null;  // doctor only
  current_medicines: ExportTable;
  past_medicines: ExportTable | null;                  // doctor only
  closing_note: string | null;                         // doctor only
}

// Today in MY time zone, as "YYYY-MM-DD".
export function localToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const orDash = (value: string | null | undefined) => (value && value.trim() ? value.trim() : "—");

// "No known allergies" (the user said so) is different from "never asked".
function allergyItems(profile: Profile, t: Text): string[] {
  if (profile.allergies.length > 0) return profile.allergies;
  return [profile.allergy_status === "none_known" ? t.noKnownAllergies : t.allergiesNotRecorded];
}

// "Morning (08:00), Bedtime (23:00)" / "Every 6 hours, first dose at 09:00" / "Only if needed"
function whenToTake(m: Medication, t: Text, settings: Settings): string {
  if (m.timing_type === "times_of_day") {
    return (m.times_of_day ?? [])
      .map((slot) => `${t.slots[slot]} (${settings.slot_times[slot]})`)
      .join(", ");
  }
  if (m.timing_type === "every_x_hours") {
    const first = m.first_dose_time ? t.firstDose(m.first_dose_time) : t.firstDoseUnknown;
    return `${t.everyHours(m.every_hours ?? 0)}, ${first}`;
  }
  return t.whenNeeded;
}

// A medicine is "past" if it was stopped, or if its course has finished.
const isPast = (m: Medication, today: string) =>
  m.status === "stopped" || (m.end_date !== null && m.end_date < today);

// The day a past medicine ended: the stop date, or the planned last day.
const endedOn = (m: Medication) => m.stop_date ?? m.end_date ?? "";

async function buildDocument(audience: Audience, language: Language) {
  const t = TEXT[language];
  const today = localToday();
  const [profile, medications, settings] =
    await Promise.all([loadProfile(), loadMedications(), loadSettings()]);
  const doctor = audience === "doctor";

  const current = medications.filter((m) => !isPast(m, today));
  const past = medications
    .filter((m) => isPast(m, today))
    .sort((a, b) => endedOn(b).localeCompare(endedOn(a))); // newest first

  const currentTable: ExportTable = doctor
    ? {
      heading: t.current,
      columns: [t.medicine, t.dose, t.whenToTake, t.food, t.start, t.until, t.prescribedBy, t.reason],
      rows: current.map((m) => [
        m.name, m.dose, whenToTake(m, t, settings), t.withFood[m.with_food],
        m.start_date, m.end_date ?? t.ongoing, orDash(m.prescribed_by), orDash(m.reason),
      ]),
      empty_text: t.noCurrent,
    }
    : {
      heading: t.current,
      columns: [t.medicine, t.dose, t.whenToTake, t.food, t.until],
      rows: current.map((m) => [
        m.name, m.dose, whenToTake(m, t, settings), t.withFood[m.with_food], m.end_date ?? t.ongoing,
      ]),
      empty_text: t.noCurrent,
    };

  const document: ExportDocument = {
    audience,
    language,
    title: doctor ? t.titleDoctor : t.titleFamily,
    name_label: t.name,
    patient_name: profile.name ?? t.notRecorded,
    generated_on_label: t.generatedOn,
    generated_on: today,
    allergies: { heading: t.allergies, items: allergyItems(profile, t) },
    notes: doctor
      ? { heading: t.notes, items: profile.notes.length ? profile.notes : [t.noneRecorded] }
      : null,
    current_medicines: currentTable,
    past_medicines: doctor
      ? {
        heading: t.past,
        columns: [t.medicine, t.dose, t.start, t.end, t.whyStopped, t.prescribedBy, t.reason],
        rows: past.map((m) => [
          m.name, m.dose, m.start_date, orDash(endedOn(m)),
          m.stop_reason ?? t.courseCompleted, orDash(m.prescribed_by), orDash(m.reason),
        ]),
        empty_text: t.noPast,
      }
      : null,
    closing_note: doctor ? t.disclaimer : null,
  };

  // Things Claude should mention to me, so the export isn't silently incomplete.
  const warnings: string[] = [];
  if (!profile.name) warnings.push("The profile has no name. Ask the user for it and save it with update_profile.");
  if (profile.allergy_status === "unknown") {
    warnings.push(
      "Allergies have not been recorded. Ask the user; if they have none, " +
      "save allergy_status \"none_known\" with update_profile.",
    );
  }
  return { document, warnings };
}

// ---------------------------------------------------------------------------
// The Markdown version (the fallback)
// ---------------------------------------------------------------------------

// Text inside a Markdown table cell can't contain "|" or line breaks.
const cell = (value: string) => value.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

function markdownTable(table: ExportTable): string {
  if (table.rows.length === 0) return table.empty_text;
  return [
    `| ${table.columns.join(" | ")} |`,
    `| ${table.columns.map(() => "---").join(" | ")} |`,
    ...table.rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

function toMarkdown(doc: ExportDocument): string {
  const lines: string[] = [];
  lines.push(`# ${doc.title}`, "");
  lines.push(`**${doc.name_label}:** ${doc.patient_name}  `);
  lines.push(`**${doc.generated_on_label}:** ${doc.generated_on}`, "");
  lines.push(`## ${doc.allergies.heading}`, "", ...doc.allergies.items.map((i) => `- ${i}`), "");
  if (doc.notes) lines.push(`## ${doc.notes.heading}`, "", ...doc.notes.items.map((i) => `- ${i}`), "");
  lines.push(`## ${doc.current_medicines.heading}`, "", markdownTable(doc.current_medicines), "");
  if (doc.past_medicines) {
    lines.push(`## ${doc.past_medicines.heading}`, "", markdownTable(doc.past_medicines), "");
  }
  if (doc.closing_note) lines.push("---", "", `*${doc.closing_note}*`);
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// export_history: try the PDF, fall back to Markdown
// ---------------------------------------------------------------------------

// "exports/doctor-en-2026-11-19.pdf" normally; the full path during tests.
function displayPath(file: string): string {
  const fromProject = relative(PROJECT_DIR, file);
  return fromProject.startsWith("..") ? file : fromProject.replace(/\\/g, "/");
}

// The export_history tool: what Claude gets back (a short path, not my full folder).
export async function exportHistory(audience: Audience, language: Language) {
  const { file, format, warnings } = await writeExport(audience, language);
  return { path: displayPath(file), format, warnings };
}

// For the web app's Share / Save file buttons (GET /api/exports/:audience/:language):
// the full path of an UP-TO-DATE export file, made now if needed.
// Old files can't be trusted online (the disk is wiped on a restart), and my
// data may have changed since. But an export made AFTER the last change (e.g.
// a moment ago in the chat) is still right: send that one, don't pay for a new PDF.
const inProgress = new Map<string, Promise<string>>(); // two taps at once = one PDF
export async function freshExport(audience: Audience, language: Language): Promise<string> {
  const baseName = `${audience}-${language}-${localToday()}`;
  // With the PDF skill set up, only a PDF counts (a .md would be from a failed attempt).
  for (const ext of process.env.EXPORT_SKILL_ID ? ["pdf"] : ["pdf", "md"]) {
    const file = join(getExportsDir(), `${baseName}.${ext}`);
    const info = await stat(file).catch(() => undefined);
    if (info && info.mtimeMs > getLastChange()) return file;
  }
  let job = inProgress.get(baseName);
  if (!job) {
    job = writeExport(audience, language)
      .then((made) => made.file)
      .finally(() => inProgress.delete(baseName));
    inProgress.set(baseName, job);
  }
  return job;
}

async function writeExport(audience: Audience, language: Language) {
  const { document, warnings } = await buildDocument(audience, language);
  // e.g. doctor-en-2026-11-19 (same day + same type = replaced)
  const baseName = `${audience}-${language}-${document.generated_on}`;
  await mkdir(getExportsDir(), { recursive: true });

  const skillId = process.env.EXPORT_SKILL_ID;
  if (skillId) {
    try {
      const file = join(getExportsDir(), `${baseName}.pdf`);
      await makePdf(document, skillId, file);
      return { file, format: "pdf", warnings };
    } catch (err) {
      // Don't leave the user with nothing: write the Markdown version instead.
      warnings.push(
        `The PDF could not be made (${err instanceof Error ? err.message : String(err)}), ` +
        "so a Markdown file was written instead. Tell the user.",
      );
    }
  } else {
    warnings.push(
      "EXPORT_SKILL_ID is not set, so a Markdown file was written instead of a PDF " +
      "(the user can run npm run upload-skill once to set up PDFs).",
    );
  }

  const file = join(getExportsDir(), `${baseName}.md`);
  await writeFile(file, toMarkdown(document), "utf8");
  return { file, format: "markdown", warnings };
}

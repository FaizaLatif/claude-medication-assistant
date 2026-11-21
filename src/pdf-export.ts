// Turns the export document (built in export.ts) into a PDF, using Agent Skills.
//
// This is a SEPARATE API call from the chat, with its own small prompt:
//   - container.skills = my "medication-export" skill (the layout, uploaded
//     once with npm run upload-skill) + Anthropic's ready-made "pdf" skill
//   - the code execution tool: Claude writes and runs Python in a sandbox
//     ("container") on Anthropic's side, following the skills, to make the PDF
//   - the data goes in the message as JSON, so Claude only lays it out
// The PDF stays in the container; the response gives its file_id, and we
// download it with the Files API.

import Anthropic from "@anthropic-ai/sdk";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { MODEL } from "./config.js";
import type { ExportDocument } from "./export.js";

// A long code run can stop with "pause_turn"; we then send it back so it can carry on.
const MAX_CONTINUES = 5;

const SYSTEM_PROMPT =
  "You turn a medication export document (JSON) into a PDF file. Follow the " +
  "medication-export skill for the layout and use the pdf skill to create the file. " +
  "Use only the data in the document. Never add, remove, change or translate any value. " +
  "Do not give any medical advice. When the file is saved, reply with one short sentence.";

let client: Anthropic | undefined;

// Every file the code created, from anywhere in the response: the output
// blocks inside code execution results carry a file_id.
function collectFileIds(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectFileIds(item, found);
  } else if (value && typeof value === "object") {
    const block = value as Record<string, unknown>;
    if (typeof block.file_id === "string" && !found.includes(block.file_id)) found.push(block.file_id);
    for (const child of Object.values(block)) collectFileIds(child, found);
  }
  return found;
}

export async function makePdf(document: ExportDocument, skillId: string, file: string): Promise<void> {
  client ??= new Anthropic();
  const filename = basename(file);

  const skills: Anthropic.SkillParams[] = [
    { type: "custom", skill_id: skillId, version: "latest" },
    { type: "anthropic", skill_id: "pdf", version: "latest" },
  ];
  const tools: Anthropic.ToolUnion[] = [{ type: "code_execution_20250825", name: "code_execution" }];
  const messages: Anthropic.MessageParam[] = [{
    role: "user",
    content:
      `Make the PDF described by the medication-export skill from this export document. ` +
      `Save it as ${filename}.\n\n<export_document>\n${JSON.stringify(document, null, 2)}\n</export_document>`,
  }];

  let response = await client.messages.create({
    model: MODEL, max_tokens: 16000, system: SYSTEM_PROMPT, container: { skills }, tools, messages,
  });
  const fileIds = collectFileIds(response.content);

  // Paused halfway: send the reply back, in the SAME container (so the files
  // made so far are still there), and let it carry on.
  for (let i = 0; response.stop_reason === "pause_turn" && i < MAX_CONTINUES; i++) {
    messages.push({ role: "assistant", content: response.content as Anthropic.ContentBlockParam[] });
    response = await client.messages.create({
      model: MODEL, max_tokens: 16000, system: SYSTEM_PROMPT,
      container: { id: response.container?.id, skills }, tools, messages,
    });
    collectFileIds(response.content, fileIds);
  }
  if (response.stop_reason !== "end_turn") {
    throw new Error(`the PDF request stopped with "${response.stop_reason}"`);
  }

  // Find the PDF among the files (there could be others, e.g. a script).
  const pdfs: { id: string; name: string }[] = [];
  for (const id of fileIds) {
    const meta = await client.files.retrieveMetadata(id);
    if (meta.mime_type === "application/pdf" || meta.filename.toLowerCase().endsWith(".pdf")) {
      pdfs.push({ id, name: meta.filename });
    }
  }
  const pdf = pdfs.find((p) => p.name === filename) ?? pdfs.at(-1);
  if (!pdf) throw new Error("no PDF file came back from the code execution");

  const bytes = Buffer.from(await (await client.files.download(pdf.id)).arrayBuffer());
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new Error(`the file "${pdf.name}" that came back is not a PDF`);
  }
  await writeFile(file, bytes);
}

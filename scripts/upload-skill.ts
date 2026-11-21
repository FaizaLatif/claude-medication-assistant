// Uploads my skill (skills/medication-export/) with the Skills API.
//   npm run upload-skill
//
// First time (EXPORT_SKILL_ID not in .env): creates the skill and prints its id.
//   -> add it to .env as  EXPORT_SKILL_ID=skill_...
// After that (EXPORT_SKILL_ID set): uploads the changed files as a NEW VERSION
// of the same skill, so the id stays the same. The export uses version
// "latest", so it picks up the new version straight away.

import Anthropic, { toFile } from "@anthropic-ai/sdk";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_NAME = "medication-export";
const SKILL_DIR = fileURLToPath(new URL(`../skills/${SKILL_NAME}/`, import.meta.url));

// Every file in the skill folder. Each upload's name is its path INSIDE the
// skill, starting with the folder name, e.g. "medication-export/SKILL.md".
async function skillFiles() {
  const entries = await readdir(SKILL_DIR, { recursive: true, withFileTypes: true });
  return Promise.all(entries.filter((e) => e.isFile()).map(async (e) => {
    const fullPath = join(e.parentPath, e.name);
    const uploadName = `${SKILL_NAME}/${relative(SKILL_DIR, fullPath).replace(/\\/g, "/")}`;
    const type = uploadName.endsWith(".md") ? "text/markdown" : "application/octet-stream";
    return toFile(await readFile(fullPath), uploadName, { type });
  }));
}

const client = new Anthropic();
const files = await skillFiles();
console.log(`Uploading ${files.map((f) => f.name).join(", ")}...`);

const existingId = process.env.EXPORT_SKILL_ID;
if (existingId) {
  const version = await client.skills.versions.create(existingId, { files });
  console.log(`\nNew version of ${existingId} uploaded: ${version.id}`);
  console.log("Nothing to change in .env: the export always uses the latest version.");
} else {
  const skill = await client.skills.create({ files });
  console.log(`\nSkill created: "${skill.display_name}"`);
  console.log(`Skill id: ${skill.id}`);
  console.log(`\nAdd this line to your .env file:\nEXPORT_SKILL_ID=${skill.id}`);
}

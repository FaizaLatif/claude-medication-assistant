// Gets the text out of a PDF, roughly, so the tests can check what's in it.
// Works for PDFs written with the built-in fonts (like Helvetica, which the
// medication-export skill asks for): their text is stored as plain strings
// like (Metformin) Tj inside the (usually zlib-compressed) page streams.
// Not a full PDF reader. Good enough to check that names and medicines are there.

import { inflateSync } from "node:zlib";

// The bytes of every stream in the file, decompressed where possible.
function streams(pdf: Buffer): string[] {
  const out: string[] = [];
  const raw = pdf.toString("latin1");
  const re = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw))) {
    const start = match.index + match[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    const data = pdf.subarray(start, end);
    try {
      out.push(inflateSync(data).toString("latin1"));
    } catch {
      out.push(data.toString("latin1")); // not compressed
    }
    re.lastIndex = end;
  }
  return out;
}

// Undo the escapes inside a PDF (string): \( \) \\ \n and octal like \343.
function unescapePdfString(s: string): string {
  return s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e: string) => {
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[e] ?? e;
  });
}

// All the (text) strings shown with Tj / TJ / ' / " operators, joined with spaces.
export function pdfText(pdf: Buffer): string {
  const parts: string[] = [];
  for (const content of streams(pdf)) {
    if (!/T[jJ]/.test(content)) continue; // not a page content stream
    for (const m of content.matchAll(/\((?:\\.|[^\\)])*\)/g)) {
      parts.push(unescapePdfString(m[0].slice(1, -1)));
    }
  }
  return parts.join(" ").replace(/\s+/g, " ");
}

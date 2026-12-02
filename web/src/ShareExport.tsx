// One export (family or doctor, English or Portuguese), in two taps:
//   1. "Make PDF": the server makes an up-to-date one (or reuses one made since
//      my data last changed). This can take up to a minute, so it only happens
//      when I ask: a new PDF is a Claude call.
//   2. "Share": hands the PDF file itself to the phone's share sheet (WhatsApp,
//      email...) with the Web Share API. Where sharing files isn't possible (a
//      computer, or a site without HTTPS): "Save file" instead.
// Two taps because Safari only opens the share sheet straight after a tap,
// not a minute later when the PDF is ready.
import { useState } from "react";
import { ApiError, fetchExport, type ExportKind } from "./api";

export function exportLabel({ audience, language }: ExportKind): string {
  return `${audience === "doctor" ? "For the doctor" : "For family"} · ${language === "pt" ? "Português" : "English"}`;
}

// Can this browser share this file? (Needs HTTPS, or localhost.)
function canShare(file: File): boolean {
  return typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
}

// Saves the file with the browser's normal download.
function saveFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ShareExport({ kind, showLabel = true }: { kind: ExportKind; showLabel?: boolean }) {
  const [state, setState] = useState<"idle" | "making" | File>("idle");
  const [note, setNote] = useState("");

  async function make() {
    setNote("");
    setState("making");
    try {
      setState(await fetchExport(kind));
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : String(e));
      setState("idle");
    }
  }

  async function share(file: File) {
    setNote("");
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (e) {
      // AbortError = I closed the share sheet: not a problem.
      if ((e as Error).name !== "AbortError") setNote("Sharing didn't work. Try “Save file” instead.");
    }
  }

  const isPdf = state instanceof File && state.name.endsWith(".pdf");
  return (
    <div className="export-file">
      {showLabel && <span className="export-name">{exportLabel(kind)}</span>}
      {state === "idle" && (
        <button type="button" className="button button-small" onClick={make}>
          Make PDF
        </button>
      )}
      {state === "making" && (
        <button type="button" className="button button-small" disabled>
          Making… (up to a minute)
        </button>
      )}
      {state instanceof File && (
        <>
          <span className="export-ready muted">{isPdf ? "PDF ready" : "Ready (text file)"}</span>
          {canShare(state) ? (
            <button type="button" className="button button-small" onClick={() => share(state)}>
              Share
            </button>
          ) : (
            <button type="button" className="button button-secondary button-small" onClick={() => saveFile(state)}>
              Save file
            </button>
          )}
        </>
      )}
      {note && <p className="export-note" role="alert">{note}</p>}
    </div>
  );
}

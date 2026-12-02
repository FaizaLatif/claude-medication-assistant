// Shown instead of the app when the server says 401 (not logged in, or the
// 90-day login ran out). One field, one button.
import { useState, type FormEvent } from "react";
import { ApiError, login } from "./api";

export function LoginScreen({ onOpen }: { onOpen: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function open(event: FormEvent) {
    event.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await login(code.trim());
      onOpen();
    } catch (e) {
      // "That access code isn't right." / "Too many wrong codes. Try again in 12 minutes."
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <main className="screen login">
      <h1>My Medicines</h1>
      <form className="login-form" onSubmit={open}>
        <label htmlFor="access-code">Access code</label>
        <input
          id="access-code"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <button className="button" type="submit" disabled={busy || !code.trim()}>
          {busy ? "Opening…" : "Open"}
        </button>
      </form>
    </main>
  );
}

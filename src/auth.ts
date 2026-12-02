// The app's lock: one access code for everyone (it's just me and my family).
//
//   POST /api/login  { code }  right code -> a session cookie (90 days)
//                               wrong code -> 401; 5 wrong in 15 min -> 429
//   POST /api/logout           clears the cookie (server.ts also resets the chat)
//   every other /api route     401 without a valid cookie
//
// The code lives only on the server, in .env as APP_ACCESS_CODE.
// No packages: Node's own crypto does the hashing and signing.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { CookieOptions, NextFunction, Request, Response } from "express";
import { z } from "zod";

const COOKIE = "med_session";
const SESSION_DAYS = 90;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

// Rate limiting: after this many wrong codes from one device, wait until the window is over.
const MAX_WRONG = 5;
const WINDOW_MS = 15 * 60 * 1000;

function accessCode(): string | undefined {
  return process.env.APP_ACCESS_CODE?.trim() || undefined;
}

// For the start-up check in server.ts: a problem to show, or undefined if fine.
export function accessCodeProblem(): { fatal: boolean; message: string } | undefined {
  const code = accessCode();
  if (!code) return { fatal: true, message: "APP_ACCESS_CODE is not set in .env. Add a line like APP_ACCESS_CODE=... and start again." };
  if (code.length < 8) return { fatal: false, message: "APP_ACCESS_CODE is shorter than 8 characters: easy to guess. Consider a longer one." };
  return undefined;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest();

// Compares in constant time (hashing first makes both the same length), so the
// time it takes doesn't reveal how much of a guess was right.
function isRightCode(given: string, real: string): boolean {
  return timingSafeEqual(sha256(given), sha256(real));
}

// --- The session cookie ----------------------------------------------------------
// Its value is "v1.<expiry time>.<signature>". The signature is an HMAC: only
// someone who knows the key can make one, so the cookie can't be forged, and
// changing the expiry breaks it. The key comes from the access code, so
// changing APP_ACCESS_CODE logs every device out.

function signature(payload: string, code: string): string {
  return createHmac("sha256", sha256(`session-key:${code}`)).update(payload).digest("base64url");
}

function newSession(code: string): string {
  const payload = `v1.${Date.now() + SESSION_MS}`;
  return `${payload}.${signature(payload, code)}`;
}

export function isValidSession(value: string | undefined, code: string): boolean {
  const parts = value?.split(".") ?? [];
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const payload = `${parts[0]}.${parts[1]}`;
  const given = Buffer.from(parts[2]!);
  const expected = Buffer.from(signature(payload, code));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  return Number(parts[1]) > Date.now(); // not expired
}

// "a=1; med_session=v1...; b=2" -> the value of one cookie.
function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

function cookieOptions(req: Request): CookieOptions {
  return {
    httpOnly: true,      // the page's JavaScript can't read it (safer if a script is ever injected)
    sameSite: "strict",  // only sent with requests from my own app, never from another website
    // Secure = only sent over HTTPS. Browsers refuse Secure cookies on plain
    // http://, so on my Wi-Fi address it would make logging in impossible.
    // It turns on by itself once the app is served over HTTPS.
    secure: req.secure,
    path: "/api",        // only the API needs it
  };
}

// --- Rate limiting -------------------------------------------------------------------
// Wrong attempts per device (its IP address), kept in memory. A server
// restart forgets them, which is fine for a small app.
const wrongAttempts = new Map<string, { count: number; since: number }>();

function waitMs(ip: string): number {
  const entry = wrongAttempts.get(ip);
  if (!entry) return 0;
  const left = entry.since + WINDOW_MS - Date.now();
  if (left <= 0) {
    wrongAttempts.delete(ip);
    return 0;
  }
  return entry.count >= MAX_WRONG ? left : 0;
}

function noteWrongAttempt(ip: string): void {
  const entry = wrongAttempts.get(ip);
  if (entry && Date.now() - entry.since < WINDOW_MS) entry.count++;
  else wrongAttempts.set(ip, { count: 1, since: Date.now() });
}

// --- Routes --------------------------------------------------------------------------

const LoginBody = z.object({ code: z.string() });
const NOT_SET = { error: "The server has no access code set (APP_ACCESS_CODE in .env)." };

export function login(req: Request, res: Response): void {
  const code = accessCode();
  if (!code) {
    res.status(503).json(NOT_SET);
    return;
  }
  const ip = req.ip ?? "unknown";
  const wait = waitMs(ip);
  if (wait > 0) {
    const minutes = Math.ceil(wait / 60000);
    res.set("Retry-After", String(Math.ceil(wait / 1000)));
    res.status(429).json({ error: `Too many wrong codes. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` });
    return;
  }
  const body = LoginBody.safeParse(req.body);
  if (!body.success || !isRightCode(body.data.code.trim(), code)) {
    noteWrongAttempt(ip);
    res.status(401).json({ error: "That access code isn't right." });
    return;
  }
  wrongAttempts.delete(ip);
  res.cookie(COOKIE, newSession(code), { ...cookieOptions(req), maxAge: SESSION_MS });
  res.json({ ok: true });
}

export function logout(req: Request, res: Response): void {
  res.clearCookie(COOKIE, cookieOptions(req));
  res.json({ ok: true });
}

// Put in front of every other /api route.
export function requireLogin(req: Request, res: Response, next: NextFunction): void {
  const code = accessCode();
  if (!code) {
    res.status(503).json(NOT_SET);
    return;
  }
  if (isValidSession(readCookie(req, COOKIE), code)) {
    next();
    return;
  }
  res.status(401).json({ error: "Please enter the access code." });
}

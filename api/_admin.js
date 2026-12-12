// Shared code for the admin sign-in (api/login.js, api/logout.js, api/session.js) and the
// GitHub proxy (api/github.js). Files starting with "_" are not exposed as routes by Vercel.
//
// One administrator account, configured only through environment variables:
//   ADMIN_USERNAME        – the login name
//   ADMIN_PASSWORD_HASH   – an Argon2id hash made with `npm run hash-password`
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//                         – the Supabase project that holds sessions and login attempts
//                           (schema: supabase/admin-auth.sql). Used only on the server.
//   SITE_URL              – optional, e.g. https://www.example.rs (defaults to the Vercel production domain)
//
// Sessions are server-side: the browser only gets a random id in an HttpOnly cookie, and the
// database stores just a SHA-256 of it. Anything missing or malformed, or the database being
// unreachable, turns the admin off (fail closed).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "__Host-profarb_admin";
export const SESSION_MAX_AGE = 8 * 60 * 60; // absolute lifetime of a session, in seconds
export const SESSION_IDLE = 2 * 60 * 60; // a session ends after this long without any request
export const LOGIN_LIMITS = {
  ip: { max: 5, window: 15 * 60 }, // attempts per IP address
  all: { max: 50, window: 60 * 60 }, // attempts from all addresses together
};
const STORE_TIMEOUT_MS = 5_000;

// Argon2id with at least the OWASP minimum cost (19 MiB memory, 2 passes). Weaker or other
// hashes are refused, so a mistake in the variable cannot quietly weaken the login.
const HASH_RE = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$[A-Za-z0-9+/]{16,}\$[A-Za-z0-9+/]{32,}$/;

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export class StoreError extends Error {}

// ---------- configuration ----------

export function siteOrigin() {
  const raw =
    process.env.SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" || u.hostname === "localhost") return u.origin;
  } catch {}
  return "";
}

export function validPasswordHash(hash) {
  const m = HASH_RE.exec(hash);
  return !!m && Number(m[1]) >= 19456 && Number(m[2]) >= 2 && Number(m[3]) >= 1;
}

export function adminConfig() {
  const username = (process.env.ADMIN_USERNAME || "").trim();
  const passwordHash = (process.env.ADMIN_PASSWORD_HASH || "").trim();
  const origin = siteOrigin();
  const store = sessionStore();
  if (!username || username.length > 100 || !validPasswordHash(passwordHash) || !origin || !store) return null;
  return {
    username,
    passwordHash,
    origin,
    store,
    // stored with each session: changing the username or password ends every existing session
    credentialTag: sha256(`${username}\n${passwordHash}`).slice(0, 32),
  };
}

// ---------- session store (Supabase) ----------
//
// Every store has the same five operations. Expiry is decided by the store's own clock.
//   createSession(tokenHash, { username, credentialTag }, idleSeconds)
//   touchSession(tokenHash, idleSeconds, maxAgeSeconds) → { username, credentialTag } | null
//       (a live session gets its idle time extended, never past maxAge from its creation)
//   deleteSession(tokenHash)
//   countAttempt(key, windowSeconds) → { count, retryAfter }   (atomic)
//   clearAttempts(key)

/** The headers that authenticate as service_role, or null if the key is not a service-role key. */
export function supabaseAuthHeaders(key) {
  key = String(key || "").trim();
  if (/^sb_secret_[A-Za-z0-9_-]{16,}$/.test(key)) return { apikey: key }; // new-style secret key
  const parts = key.split(".");
  if (parts.length === 3 && key.startsWith("eyJ")) {
    // legacy JWT key: refuse the anon key if it was pasted by mistake
    try {
      if (JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).role !== "service_role") return null;
    } catch {
      return null;
    }
    return { apikey: key, Authorization: `Bearer ${key}` };
  }
  return null;
}

function supabaseStore(url, authHeaders) {
  /** Calls one of the functions from supabase/admin-auth.sql through the REST API. */
  async function rpc(fn, args) {
    let r;
    try {
      r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
      });
    } catch (e) {
      throw new StoreError(`session store unreachable: ${e.name}`);
    }
    const text = await r.text().catch(() => "");
    if (!r.ok) throw new StoreError(`session store answered ${r.status}`);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new StoreError("session store sent an unreadable answer");
    }
  }

  return {
    async createSession(tokenHash, { username, credentialTag }, idle) {
      await rpc("admin_auth_session_create", {
        p_token_hash: tokenHash,
        p_username: username,
        p_credential_tag: credentialTag,
        p_idle_seconds: idle,
      });
    },
    async touchSession(tokenHash, idle, maxAge) {
      const s = await rpc("admin_auth_session_touch", {
        p_token_hash: tokenHash,
        p_idle_seconds: idle,
        p_max_age_seconds: maxAge,
      });
      if (s === null) return null;
      if (!s || typeof s.username !== "string" || typeof s.credential_tag !== "string") {
        throw new StoreError("session store sent an unexpected answer");
      }
      return { username: s.username, credentialTag: s.credential_tag };
    },
    async deleteSession(tokenHash) {
      await rpc("admin_auth_session_delete", { p_token_hash: tokenHash });
    },
    async countAttempt(key, window) {
      const a = await rpc("admin_auth_login_attempt", { p_key: key, p_window_seconds: window });
      if (!a || !Number.isInteger(a.attempts) || !Number.isInteger(a.retry_after)) {
        throw new StoreError("session store sent an unexpected answer");
      }
      return { count: a.attempts, retryAfter: Math.max(1, a.retry_after) };
    },
    async clearAttempts(key) {
      await rpc("admin_auth_login_attempts_clear", { p_key: key });
    },
  };
}

/** In-process store for local development and tests only. Refused on Vercel. Same rules as the SQL. */
function memoryStore() {
  const sessions = new Map(); // tokenHash → { username, credentialTag, created, expires } (ms)
  const attempts = new Map(); // key → { count, reset } (ms)
  return {
    async createSession(tokenHash, { username, credentialTag }, idle) {
      const now = Date.now();
      sessions.set(tokenHash, { username, credentialTag, created: now, expires: now + idle * 1000 });
    },
    async touchSession(tokenHash, idle, maxAge) {
      const now = Date.now();
      const s = sessions.get(tokenHash);
      if (!s || s.expires <= now || s.created + maxAge * 1000 <= now) {
        sessions.delete(tokenHash);
        return null;
      }
      s.expires = Math.min(now + idle * 1000, s.created + maxAge * 1000);
      return { username: s.username, credentialTag: s.credentialTag };
    },
    async deleteSession(tokenHash) {
      sessions.delete(tokenHash);
    },
    async countAttempt(key, window) {
      const now = Date.now();
      let a = attempts.get(key);
      if (!a || a.reset <= now) a = { count: 0, reset: now + window * 1000 };
      a.count += 1;
      attempts.set(key, a);
      return { count: a.count, retryAfter: Math.max(1, Math.ceil((a.reset - now) / 1000)) };
    },
    async clearAttempts(key) {
      attempts.delete(key);
    },
  };
}

let devStore;
export function sessionStore() {
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (url || key) {
    // a half-configured database is an error, never a reason to fall back to something else
    const auth = supabaseAuthHeaders(key);
    let u;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    const local = ["localhost", "127.0.0.1"].includes(u.hostname); // `supabase start` on this computer
    if (!auth || (u.protocol !== "https:" && !local) || u.pathname !== "/" || u.search) return null;
    return supabaseStore(u.origin, auth);
  }
  if (process.env.ADMIN_DEV_MEMORY_STORE === "1" && !process.env.VERCEL) {
    devStore ??= memoryStore();
    return devStore;
  }
  return null;
}

/** For tests: forget everything in the development store. */
export const resetDevStore = () => {
  devStore = undefined;
};

// ---------- HTTP helpers ----------

export function baseHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
}

export function sendJson(res, status, body, headers = {}) {
  baseHeaders(res);
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

export function methodNotAllowed(res, allowed) {
  res.setHeader("Allow", allowed.join(", "));
  return sendJson(res, 405, { error: "Method not allowed" });
}

export class BodyTooLarge extends Error {}

/** Reads the raw request body, refusing anything over `limit` bytes. */
export async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * True only for requests sent by this site's own pages. Browsers always send Origin on
 * POST/PUT/PATCH/DELETE; a request without it (or from elsewhere) is refused.
 */
export function isSameOrigin(req, origin) {
  const o = req.headers.origin;
  if (o) return o === origin;
  return req.headers["sec-fetch-site"] === "same-origin";
}

export function clientIp(req) {
  // On Vercel x-real-ip / x-forwarded-for are set by the platform, not by the client.
  const ip =
    req.headers["x-real-ip"] ||
    String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "unknown";
  return String(ip).slice(0, 100);
}

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}

// ---------- sessions ----------

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const sessionCookie = (token, maxAge = SESSION_MAX_AGE) =>
  `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
export const clearSessionCookie = () => sessionCookie("", 0);

export async function createSession(cfg) {
  const token = randomBytes(32).toString("base64url");
  // only the SHA-256 of the token is stored
  await cfg.store.createSession(sha256(token), { username: cfg.username, credentialTag: cfg.credentialTag }, SESSION_IDLE);
  return token;
}

/** Returns { username } for a valid session (and extends its idle time), otherwise null. */
export async function getSession(req, cfg) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token || !TOKEN_RE.test(token)) return null;
  const hash = sha256(token);
  const s = await cfg.store.touchSession(hash, SESSION_IDLE, SESSION_MAX_AGE);
  if (!s) return null;
  if (s.username !== cfg.username || s.credentialTag !== cfg.credentialTag) {
    // made before the username or password changed
    await cfg.store.deleteSession(hash);
    return null;
  }
  return { username: s.username };
}

export async function destroySession(req, cfg) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token && TOKEN_RE.test(token)) await cfg.store.deleteSession(sha256(token));
}

// ---------- login rate limiting ----------

// IP addresses are stored only as hashes
const ipKey = (ip) => `ip:${sha256(ip)}`;
const ALL_KEY = "all";

/**
 * Counts a login attempt before the password is checked, so parallel requests cannot slip past
 * the limit. Returns the seconds to wait if the attempt is over a limit, otherwise 0.
 */
export async function countLoginAttempt(cfg, ip) {
  const perIp = await cfg.store.countAttempt(ipKey(ip), LOGIN_LIMITS.ip.window);
  if (perIp.count > LOGIN_LIMITS.ip.max) return perIp.retryAfter;
  const all = await cfg.store.countAttempt(ALL_KEY, LOGIN_LIMITS.all.window);
  if (all.count > LOGIN_LIMITS.all.max) return all.retryAfter;
  return 0;
}

/** After a successful login, earlier attempts are no longer held against the address. */
export async function clearLoginAttempts(cfg, ip) {
  await cfg.store.clearAttempts(ipKey(ip));
}

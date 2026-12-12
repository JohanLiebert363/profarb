// Shared code for the admin sign-in (api/login.js, api/logout.js, api/session.js) and the
// GitHub proxy (api/github.js). Files starting with "_" are not exposed as routes by Vercel.
//
// One administrator account, configured only through environment variables:
//   ADMIN_USERNAME        – the login name
//   ADMIN_PASSWORD_HASH   – an Argon2id hash made with `npm run hash-password`
//   KV_REST_API_URL, KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN)
//                         – the Upstash Redis database that holds sessions and login attempts
//   SITE_URL              – optional, e.g. https://www.example.rs (defaults to the Vercel production domain)
//
// Sessions are server-side: the browser only gets a random id in an HttpOnly cookie, and Redis
// stores just a SHA-256 of it. Anything missing or malformed turns the admin off (fail closed).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "__Host-profarb_admin";
export const SESSION_MAX_AGE = 8 * 60 * 60; // absolute lifetime of a session, in seconds
export const SESSION_IDLE = 2 * 60 * 60; // a session ends after this long without any request
export const LOGIN_LIMITS = {
  ip: { max: 5, window: 15 * 60 }, // attempts per IP address
  all: { max: 50, window: 60 * 60 }, // attempts from all addresses together
};
const KEY = "profarb:admin:";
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

// ---------- session store (Upstash Redis over HTTPS) ----------

function upstashStore(url, token) {
  return {
    /** Runs Redis commands in one request and returns their results in order. */
    async run(commands) {
      let r;
      try {
        r = await fetch(`${url}/pipeline`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(commands),
          signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
        });
      } catch (e) {
        throw new StoreError(`session store unreachable: ${e.name}`);
      }
      const data = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(data) || data.length !== commands.length) {
        throw new StoreError(`session store answered ${r.status}`);
      }
      return data.map((d) => {
        if (d && d.error) throw new StoreError(`session store error: ${d.error}`);
        return d ? d.result : null;
      });
    },
  };
}

/** In-process store for local development and tests only. Refused on Vercel. */
function memoryStore() {
  const data = new Map(); // key → { value, expires (ms) | 0 }
  const live = (k) => {
    const e = data.get(k);
    if (e && e.expires && e.expires <= Date.now()) data.delete(k);
    return data.get(k);
  };
  const ops = {
    GET: (k) => live(k)?.value ?? null,
    SET: (k, v, ...opts) => {
      const nx = opts.includes("NX");
      if (nx && live(k)) return null;
      const ex = opts.indexOf("EX");
      data.set(k, { value: String(v), expires: ex >= 0 ? Date.now() + Number(opts[ex + 1]) * 1000 : 0 });
      return "OK";
    },
    DEL: (...ks) => ks.filter((k) => live(k) && data.delete(k)).length,
    INCR: (k) => {
      const e = live(k) || { value: "0", expires: 0 };
      e.value = String(Number(e.value) + 1);
      data.set(k, e);
      return Number(e.value);
    },
    EXPIRE: (k, s) => {
      const e = live(k);
      if (!e) return 0;
      e.expires = Date.now() + Number(s) * 1000;
      return 1;
    },
    TTL: (k) => {
      const e = live(k);
      if (!e) return -2;
      return e.expires ? Math.ceil((e.expires - Date.now()) / 1000) : -1;
    },
  };
  return { run: async (commands) => commands.map(([cmd, ...args]) => ops[cmd](...args)) };
}

let devStore;
export function sessionStore() {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  if (url && token) {
    try {
      if (new URL(url).protocol !== "https:") return null;
    } catch {
      return null;
    }
    return upstashStore(url, token);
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
const sessionKey = (token) => `${KEY}session:${sha256(token)}`;

export const sessionCookie = (token, maxAge = SESSION_MAX_AGE) =>
  `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
export const clearSessionCookie = () => sessionCookie("", 0);

export async function createSession(cfg) {
  const token = randomBytes(32).toString("base64url");
  const value = JSON.stringify({ u: cfg.username, c: cfg.credentialTag, iat: Date.now() });
  await cfg.store.run([["SET", sessionKey(token), value, "EX", String(SESSION_IDLE)]]);
  return token;
}

/** Returns { username } for a valid session (and extends its idle time), otherwise null. */
export async function getSession(req, cfg) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token || !TOKEN_RE.test(token)) return null;
  const key = sessionKey(token);
  const [raw] = await cfg.store.run([["GET", key]]);
  let s;
  try {
    s = JSON.parse(raw);
  } catch {
    return null;
  }
  const valid =
    s &&
    s.u === cfg.username &&
    s.c === cfg.credentialTag &&
    typeof s.iat === "number" &&
    Date.now() - s.iat < SESSION_MAX_AGE * 1000;
  if (!valid) {
    await cfg.store.run([["DEL", key]]);
    return null;
  }
  await cfg.store.run([["EXPIRE", key, String(SESSION_IDLE)]]);
  return { username: s.u };
}

export async function destroySession(req, cfg) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token && TOKEN_RE.test(token)) await cfg.store.run([["DEL", sessionKey(token)]]);
}

// ---------- login rate limiting ----------

const ipKey = (ip) => `${KEY}login:ip:${sha256(ip)}`;
const allKey = `${KEY}login:all`;

async function bump(store, key, window) {
  const [, count, ttl] = await store.run([
    ["SET", key, "0", "EX", String(window), "NX"],
    ["INCR", key],
    ["TTL", key],
  ]);
  return { count: Number(count), retryAfter: Math.max(1, Number(ttl) > 0 ? Number(ttl) : window) };
}

/**
 * Counts a login attempt before the password is checked, so parallel requests cannot slip past
 * the limit. Returns the seconds to wait if the attempt is over a limit, otherwise 0.
 */
export async function countLoginAttempt(cfg, ip) {
  const perIp = await bump(cfg.store, ipKey(ip), LOGIN_LIMITS.ip.window);
  if (perIp.count > LOGIN_LIMITS.ip.max) return perIp.retryAfter;
  const all = await bump(cfg.store, allKey, LOGIN_LIMITS.all.window);
  if (all.count > LOGIN_LIMITS.all.max) return all.retryAfter;
  return 0;
}

/** After a successful login, earlier attempts are no longer held against the address. */
export async function clearLoginAttempts(cfg, ip) {
  await cfg.store.run([["DEL", ipKey(ip)]]);
}

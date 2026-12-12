// Shared code for the admin panel's GitHub sign-in (api/auth.js, api/callback.js).
// Files starting with "_" are not exposed as routes by Vercel.
//
// Flow: /admin opens a popup at /api/auth → GitHub → /api/callback, which swaps
// the one-time code for a token, checks the user against ALLOWED_GITHUB_USERS and
// hands the token to the admin page with postMessage, restricted to this origin.
//
// Required environment variables (Vercel → Project → Settings → Environment Variables):
//   GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET  – from the GitHub App (or OAuth App)
//   ALLOWED_GITHUB_USERS                    – comma-separated GitHub usernames
// Optional:
//   SITE_URL      – e.g. https://www.example.rs (defaults to the Vercel production domain)
//   GITHUB_SCOPE  – only for a classic OAuth App (default "public_repo"); GitHub Apps ignore it

import { randomBytes, timingSafeEqual } from "node:crypto";

export const STATE_COOKIE = "__Host-cms_oauth_state";
const TIMEOUT_MS = 10_000;

export function config() {
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const allowed = (process.env.ALLOWED_GITHUB_USERS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const raw =
    process.env.SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  let origin = "";
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" || u.hostname === "localhost") origin = u.origin;
  } catch {}
  // fail closed: without every setting, nobody can sign in
  if (!clientId || !clientSecret || !allowed.length || !origin) return null;
  return {
    clientId,
    clientSecret,
    allowed,
    origin,
    redirectUri: `${origin}/api/callback`,
    scope: process.env.GITHUB_SCOPE || "public_repo",
  };
}

export const newState = () => randomBytes(32).toString("base64url");

export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export const stateCookie = (value, maxAge) =>
  `${STATE_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

export function baseHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
}

/** Plain-text error with no reflected input. */
export function sendError(res, status, message) {
  baseHeaders(res);
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(message);
}

/** JSON for embedding in <script>: no way to close the tag or break the string. */
export const scriptJson = (v) =>
  JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/[\u2028]/g, "\\u2028")
    .replace(/[\u2029]/g, "\\u2029");

/** The page shown in the popup: hands the result to the admin page on our own origin only. */
export function sendResult(res, origin, result) {
  const nonce = randomBytes(16).toString("base64");
  const ok = !result.error;
  const message = `authorization:github:${ok ? "success" : "error"}:${JSON.stringify(
    ok ? { provider: "github", token: result.token } : { provider: "github", error: result.error },
  )}`;
  baseHeaders(res);
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  );
  res.statusCode = ok ? 200 : 403;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(`<!doctype html>
<html lang="sr-Latn"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<title>Prijava</title>
<style nonce="${nonce}">body{font:16px/1.5 system-ui,sans-serif;margin:3rem;color:#1d1a17}</style></head>
<body><p id="m">${ok ? "Prijava uspešna, možete zatvoriti ovaj prozor." : "Prijava nije uspela."}</p>
<script nonce="${nonce}">
(function () {
  var origin = ${scriptJson(origin)};
  var message = ${scriptJson(message)};
  var opener = window.opener;
  if (!opener) return;
  window.addEventListener("message", function (e) {
    if (e.origin !== origin || e.source !== opener || e.data !== "authorizing:github") return;
    opener.postMessage(message, origin);
  });
  opener.postMessage("authorizing:github", origin);
})();
</script></body></html>`);
}

const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

export async function exchangeCode(cfg, code) {
  const r = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "profarb-admin" },
    body: JSON.stringify({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: cfg.redirectUri,
    }),
    signal: timeout(),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || typeof data.access_token !== "string" || !data.access_token) return null;
  return data.access_token;
}

export async function githubLogin(token) {
  const r = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "profarb-admin",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: timeout(),
  });
  if (!r.ok) return null;
  const u = await r.json().catch(() => ({}));
  return typeof u.login === "string" ? u.login : null;
}

/** Best effort: invalidate a token we refuse to hand out. */
export async function revokeToken(cfg, token) {
  try {
    await fetch(`https://api.github.com/applications/${encodeURIComponent(cfg.clientId)}/token`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Basic " + Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64"),
        "User-Agent": "profarb-admin",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ access_token: token }),
      signal: timeout(),
    });
  } catch {}
}

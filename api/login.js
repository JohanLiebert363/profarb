// POST /api/login  { "username": "...", "password": "..." }
// Checks the single admin account against ADMIN_USERNAME / ADMIN_PASSWORD_HASH (Argon2id) and
// starts a server-side session in an HttpOnly cookie. Rate limited per IP address and overall.
import { verify } from "@node-rs/argon2";
import {
  BodyTooLarge,
  adminConfig,
  clearLoginAttempts,
  clientIp,
  countLoginAttempt,
  createSession,
  destroySession,
  isSameOrigin,
  methodNotAllowed,
  readBody,
  safeEqual,
  sendJson,
  sessionCookie,
} from "./_admin.js";

const WRONG = "Pogrešno korisničko ime ili lozinka.";

export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  const cfg = adminConfig();
  if (!cfg) return sendJson(res, 503, { error: "Prijava nije podešena na serveru." });
  if (!isSameOrigin(req, cfg.origin)) return sendJson(res, 403, { error: "Zahtev nije poslat sa ovog sajta." });
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) {
    return sendJson(res, 415, { error: "Neispravan zahtev." });
  }

  let username, password;
  try {
    ({ username, password } = JSON.parse((await readBody(req, 4096)).toString("utf8")));
  } catch (e) {
    if (e instanceof BodyTooLarge) return sendJson(res, 413, { error: "Neispravan zahtev." });
    return sendJson(res, 400, { error: "Neispravan zahtev." });
  }
  if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
    return sendJson(res, 400, { error: "Unesite korisničko ime i lozinku." });
  }
  // a very long password would only make the hash check slow
  if (username.length > 100 || password.length > 1024) return sendJson(res, 401, { error: WRONG });

  const ip = clientIp(req);
  try {
    const wait = await countLoginAttempt(cfg, ip);
    if (wait) {
      const min = Math.ceil(wait / 60);
      return sendJson(
        res,
        429,
        { error: `Previše neuspelih pokušaja. Pokušajte ponovo za ${min} min.`, retryAfter: wait },
        { "Retry-After": String(wait) },
      );
    }

    // the password is always checked, so a wrong username takes as long as a wrong password
    const userOk = safeEqual(username.trim(), cfg.username);
    const passOk = await verify(cfg.passwordHash, password).catch(() => false);
    if (!userOk || !passOk) return sendJson(res, 401, { error: WRONG });

    await clearLoginAttempts(cfg, ip);
    await destroySession(req, cfg); // a new session id on every login
    const token = await createSession(cfg);
    return sendJson(res, 200, { ok: true, username: cfg.username }, { "Set-Cookie": sessionCookie(token) });
  } catch (e) {
    console.error("login failed:", e.message);
    return sendJson(res, 503, { error: "Prijava trenutno nije dostupna. Pokušajte ponovo za nekoliko minuta." });
  }
}

// POST /api/logout – deletes the server-side session and clears the cookie.
import {
  adminConfig,
  clearSessionCookie,
  destroySession,
  isSameOrigin,
  methodNotAllowed,
  sendJson,
  siteOrigin,
} from "./_admin.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  const origin = siteOrigin();
  if (!origin || !isSameOrigin(req, origin)) return sendJson(res, 403, { error: "Zahtev nije poslat sa ovog sajta." });

  const headers = { "Set-Cookie": clearSessionCookie() };
  const cfg = adminConfig();
  try {
    if (cfg) await destroySession(req, cfg);
  } catch (e) {
    console.error("logout failed:", e.message);
    return sendJson(res, 503, { error: "Odjava trenutno nije moguća. Pokušajte ponovo." }, headers);
  }
  return sendJson(res, 200, { ok: true }, headers);
}

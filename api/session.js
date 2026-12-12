// GET /api/session – tells the admin pages whether the admin is signed in.
// Returns only the username, never anything secret.
import { adminConfig, getSession, methodNotAllowed, sendJson } from "./_admin.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
  const cfg = adminConfig();
  if (!cfg) return sendJson(res, 503, { authenticated: false, error: "Prijava nije podešena na serveru." });
  try {
    const session = await getSession(req, cfg);
    if (!session) return sendJson(res, 401, { authenticated: false });
    return sendJson(res, 200, { authenticated: true, username: session.username });
  } catch (e) {
    console.error("session check failed:", e.message);
    return sendJson(res, 503, { authenticated: false, error: "Prijava trenutno nije dostupna." });
  }
}

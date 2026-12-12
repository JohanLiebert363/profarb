// Step 1 of the admin sign-in: send the popup to GitHub with a one-time state value.
import { baseHeaders, config, newState, sendError, stateCookie } from "./_oauth.js";

export default function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendError(res, 405, "Method not allowed");
  }
  const cfg = config();
  if (!cfg) return sendError(res, 503, "Prijava nije podešena.");

  const url = new URL(req.url, cfg.origin);
  if (url.searchParams.get("provider") !== "github") return sendError(res, 400, "Nepoznat provajder.");

  const state = newState();
  const target = new URL("https://github.com/login/oauth/authorize");
  target.searchParams.set("client_id", cfg.clientId);
  target.searchParams.set("redirect_uri", cfg.redirectUri);
  target.searchParams.set("scope", cfg.scope); // the client's requested scope is ignored on purpose
  target.searchParams.set("state", state);
  target.searchParams.set("allow_signup", "false");

  baseHeaders(res);
  res.setHeader("Set-Cookie", stateCookie(state, 600));
  res.statusCode = 302;
  res.setHeader("Location", target.toString());
  res.end();
}

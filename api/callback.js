// Step 2 of the admin sign-in: GitHub sends the popup back here with a one-time code.
import {
  STATE_COOKIE,
  config,
  exchangeCode,
  githubLogin,
  readCookie,
  revokeToken,
  safeEqual,
  sendError,
  sendResult,
  stateCookie,
} from "./_oauth.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendError(res, 405, "Method not allowed");
  }
  const cfg = config();
  if (!cfg) return sendError(res, 503, "Prijava nije podešena.");

  const url = new URL(req.url, cfg.origin);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expected = readCookie(req, STATE_COOKIE);
  // the state value is single-use
  res.setHeader("Set-Cookie", stateCookie("", 0));

  if (!safeEqual(state, expected)) {
    return sendResult(res, cfg.origin, { error: "Prijava je istekla ili nije počela sa ovog sajta. Pokušajte ponovo." });
  }
  if (!code || code.length > 100 || !/^[A-Za-z0-9_-]+$/.test(code)) {
    return sendResult(res, cfg.origin, { error: "GitHub nije potvrdio prijavu." });
  }

  try {
    const token = await exchangeCode(cfg, code);
    if (!token) return sendResult(res, cfg.origin, { error: "GitHub nije potvrdio prijavu." });

    const login = await githubLogin(token);
    if (!login || !cfg.allowed.includes(login.toLowerCase())) {
      await revokeToken(cfg, token);
      return sendResult(res, cfg.origin, { error: "Ovaj GitHub nalog nema pristup administraciji." });
    }
    return sendResult(res, cfg.origin, { token });
  } catch {
    return sendResult(res, cfg.origin, { error: "GitHub trenutno nije dostupan. Pokušajte ponovo." });
  }
}

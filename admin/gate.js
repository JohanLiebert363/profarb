// Loads the CMS only for a signed-in administrator; everyone else is sent to /admin/login/.
//
// The real credential is the HttpOnly session cookie, which JavaScript cannot read. Sveltia CMS
// still wants a "token" for its GitHub backend, so it gets the placeholder "session": the
// /api/github proxy ignores it and authenticates the request by the cookie instead.
//
// Before the CMS starts, the gate asks the proxy for the repository once. If the server cannot
// reach GitHub (GitHub App not configured, not installed, GitHub down), the admin sees a clear
// message here. Without this check Sveltia would fall back to its own "Sign In Using Access
// Token" screen, which is never the right thing to do on this site.
(function () {
  "use strict";

  var KEY = "sveltia-cms.user";
  var LOGIN = "/admin/login/";
  var PLACEHOLDER = "session";
  var REPO = "JohanLiebert363/profarb"; // keep in step with REPO in api/_github.js (checked by the tests)

  function stored() {
    try {
      return JSON.parse(localStorage.getItem(KEY) || "null");
    } catch (e) {
      return null;
    }
  }

  function dark() {
    try {
      var t = localStorage.getItem("theme");
      return t === "dark" || (!t && matchMedia("(prefers-color-scheme: dark)").matches);
    } catch (e) {
      return false;
    }
  }

  // A small panel in the site's style (the admin page has no stylesheet of its own; its CSP
  // allows inline styles for the CMS). Text is set with textContent only.
  function message(title, text) {
    var c = dark()
      ? { bg: "#171513", paper: "#1f1c19", ink: "#efe6da", soft: "#d2c7b9", line: "rgba(239,230,218,.16)", accent: "#8fc2a2" }
      : { bg: "#f6ece2", paper: "#fbf6ef", ink: "#1d1a17", soft: "#4b423b", line: "rgba(29,26,23,.16)", accent: "#2f5d46" };
    document.body.style.cssText =
      "margin:0;min-height:100vh;display:grid;place-items:center;padding:1.25rem;box-sizing:border-box;" +
      "background:" + c.bg + ";color:" + c.ink + ";font:400 17px/1.6 'Hanken Grotesk',system-ui,sans-serif";

    var card = document.createElement("main");
    card.setAttribute("role", "alert");
    card.style.cssText =
      "max-width:27rem;width:100%;box-sizing:border-box;padding:2.25rem;background:" + c.paper +
      ";border:1px solid " + c.line + ";border-left:3px solid " + c.accent;

    var h = document.createElement("h1");
    h.textContent = title;
    h.style.cssText = "margin:0 0 .75rem;font:500 1.75rem/1.15 Lora,Georgia,serif";

    var p = document.createElement("p");
    p.textContent = text;
    p.style.cssText = "margin:0 0 1.5rem;color:" + c.soft;

    var actions = document.createElement("p");
    actions.style.cssText = "margin:0;display:flex;flex-wrap:wrap;gap:.75rem 1.5rem;align-items:center";
    var retry = document.createElement("a");
    retry.href = "/admin/";
    retry.textContent = "Pokušaj ponovo";
    retry.style.cssText =
      "display:inline-flex;align-items:center;min-height:44px;padding:0 1.25rem;text-decoration:none;font-weight:600;" +
      "background:" + c.accent + ";color:" + c.paper;
    var home = document.createElement("a");
    home.href = "/";
    home.textContent = "Nazad na sajt";
    home.style.cssText = "display:inline-flex;align-items:center;min-height:44px;color:" + c.soft;
    actions.appendChild(retry);
    actions.appendChild(home);

    card.appendChild(h);
    card.appendChild(p);
    card.appendChild(actions);
    document.body.appendChild(card);
  }

  var UNAVAILABLE = "Administracija trenutno nije dostupna";

  function toLogin(reason) {
    try {
      localStorage.removeItem(KEY);
    } catch (e) {}
    location.replace(LOGIN + (reason ? "?" + reason : ""));
  }

  function getJson(url) {
    return fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } }).then(
      function (r) {
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (body) {
            return { status: r.status, ok: r.ok, body: body || {} };
          });
      },
    );
  }

  getJson("/api/session")
    .then(function (s) {
      if (s.status === 401) return toLogin("");
      if (!s.ok || !s.body.authenticated) {
        return message(UNAVAILABLE, s.body.error || "Prijava trenutno ne radi. Pokušajte ponovo za nekoliko minuta.");
      }
      return getJson("/api/github/api/v3/repos/" + REPO).then(function (g) {
        if (g.status === 401) return toLogin("istekla");
        if (!g.ok) {
          return message(
            UNAVAILABLE,
            g.status === 503
              ? "Server nije povezan sa GitHub-om, pa izmene ne mogu da se sačuvaju. Sajt i fotografije rade normalno. Javite osobi koja održava sajt."
              : "Veza sa GitHub-om trenutno ne radi. Sajt radi normalno; pokušajte ponovo za nekoliko minuta.",
          );
        }
        start(s.body.username);
      });
    })
    .catch(function () {
      message("Nema veze sa serverom", "Proverite internet vezu i pokušajte ponovo.");
    });

  function start(username) {
    var u = stored();
    // Also replaces a real GitHub token left in storage by the old GitHub sign-in.
    if (!u || u.backendName !== "github" || u.token !== PLACEHOLDER || u.login !== username) {
      localStorage.setItem(KEY, JSON.stringify({ backendName: "github", token: PLACEHOLDER, login: username }));
    }

    var script = document.createElement("script");
    script.src = "/admin/sveltia-cms.js";
    document.body.appendChild(script);

    // Sveltia empties its stored user when the admin clicks "Sign Out", and when a request comes
    // back 401 (the session has expired). Either way: end the server session, go to the login page.
    var signedIn = false;
    var timer = setInterval(function () {
      var cur = stored();
      var hasToken = !!(cur && cur.token);
      if (hasToken && cur.id) signedIn = true; // Sveltia has finished signing in
      if (signedIn && !hasToken) {
        clearInterval(timer);
        fetch("/api/logout", { method: "POST", credentials: "same-origin", cache: "no-store" })
          .catch(function () {})
          .then(function () {
            toLogin("odjava");
          });
      }
    }, 1000);
  }
})();

// Loads the CMS only for a signed-in administrator; everyone else is sent to /admin/login/.
//
// The real credential is the HttpOnly session cookie, which JavaScript cannot read. Sveltia CMS
// still wants a "token" for its GitHub backend, so it gets the placeholder "session": the
// /api/github proxy ignores it and authenticates the request by the cookie instead.
(function () {
  "use strict";

  var KEY = "sveltia-cms.user";
  var LOGIN = "/admin/login/";
  var PLACEHOLDER = "session";

  function stored() {
    try {
      return JSON.parse(localStorage.getItem(KEY) || "null");
    } catch (e) {
      return null;
    }
  }

  function message(text) {
    var p = document.createElement("p");
    p.style.cssText = "font:16px/1.5 system-ui,sans-serif;margin:3rem;color:#1d1a17";
    p.textContent = text;
    document.body.appendChild(p);
  }

  function toLogin(reason) {
    try {
      localStorage.removeItem(KEY);
    } catch (e) {}
    location.replace(LOGIN + (reason ? "?" + reason : ""));
  }

  fetch("/api/session", { credentials: "same-origin", cache: "no-store" })
    .then(function (r) {
      return r
        .json()
        .catch(function () {
          return {};
        })
        .then(function (s) {
          if (r.status === 401) return toLogin("");
          if (!r.ok || !s.authenticated) {
            return message((s && s.error) || "Administracija trenutno nije dostupna. Pokušajte ponovo kasnije.");
          }
          start(s.username);
        });
    })
    .catch(function () {
      message("Nema veze sa serverom. Proverite internet vezu i osvežite stranicu.");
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

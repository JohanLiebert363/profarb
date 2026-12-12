// Admin sign-in form. The password goes only to /api/login over HTTPS; on success the server
// sets an HttpOnly session cookie, which this script never sees.
(function () {
  "use strict";

  // same rule as the public site: the visitor's choice, otherwise the system setting
  try {
    var theme = localStorage.getItem("theme");
    if (theme === "dark" || (!theme && matchMedia("(prefers-color-scheme: dark)").matches)) {
      document.documentElement.dataset.theme = "dark";
    }
  } catch (e) {}

  var ADMIN = "/admin/";

  function ready(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
  }

  // Already signed in? Go straight to the admin panel.
  fetch("/api/session", { credentials: "same-origin", cache: "no-store" })
    .then(function (r) {
      if (r.ok) location.replace(ADMIN);
    })
    .catch(function () {});

  ready(function () {
    var form = document.getElementById("prijava");
    var user = document.getElementById("korisnik");
    var pass = document.getElementById("lozinka");
    var toggle = document.getElementById("prikazi");
    var button = document.getElementById("dugme");
    var buttonText = document.getElementById("dugme-tekst");
    var formError = document.getElementById("greska");
    var notice = document.getElementById("obavestenje");

    var params = new URLSearchParams(location.search);
    var notices = {
      odjava: "Odjavili ste se.",
      istekla: "Sesija je istekla. Prijavite se ponovo.",
    };
    for (var key in notices) {
      if (params.has(key)) {
        notice.textContent = notices[key];
        notice.hidden = false;
      }
    }
    if (params.toString()) history.replaceState(null, "", location.pathname);

    user.focus();

    toggle.addEventListener("click", function () {
      var show = pass.type === "password";
      pass.type = show ? "text" : "password";
      toggle.textContent = show ? "Sakrij" : "Prikaži";
      toggle.setAttribute("aria-pressed", String(show));
      toggle.setAttribute("aria-label", show ? "Sakrij lozinku" : "Prikaži lozinku");
      pass.focus();
    });
    toggle.setAttribute("aria-label", "Prikaži lozinku");

    // warn about Caps Lock while typing the password
    var caps = document.getElementById("caps");
    function checkCaps(e) {
      if (typeof e.getModifierState === "function") caps.hidden = !e.getModifierState("CapsLock");
    }
    pass.addEventListener("keydown", checkCaps);
    pass.addEventListener("keyup", checkCaps);
    pass.addEventListener("blur", function () {
      caps.hidden = true;
    });

    function fieldError(input, message) {
      var field = input.closest(".field");
      field.classList.toggle("has-error", !!message);
      document.getElementById(input.getAttribute("aria-describedby")).textContent = message || "";
      if (message) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }

    [user, pass].forEach(function (input) {
      input.addEventListener("input", function () {
        fieldError(input, "");
        formError.textContent = "";
      });
    });

    function busy(on) {
      button.disabled = on;
      button.setAttribute("aria-busy", String(on));
      buttonText.textContent = on ? "Prijavljivanje…" : "Prijavi se";
    }

    var MESSAGES = {
      400: "Unesite korisničko ime i lozinku.",
      401: "Pogrešno korisničko ime ili lozinka.",
      403: "Zahtev je odbijen. Otvorite ovu stranicu direktno na adresi sajta i pokušajte ponovo.",
      429: "Previše neuspelih pokušaja. Sačekajte malo pa pokušajte ponovo.",
      503: "Prijava trenutno nije dostupna. Pokušajte ponovo za nekoliko minuta.",
    };

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (button.disabled) return;
      formError.textContent = "";
      notice.hidden = true;

      var username = user.value.trim();
      var password = pass.value;
      fieldError(user, username ? "" : "Unesite korisničko ime.");
      fieldError(pass, password ? "" : "Unesite lozinku.");
      if (!username) return user.focus();
      if (!password) return pass.focus();

      busy(true);
      fetch("/api/login", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username, password: password }),
      })
        .then(function (r) {
          return r
            .json()
            .catch(function () {
              return {};
            })
            .then(function (data) {
              if (r.ok && data.ok) {
                buttonText.textContent = "Otvaranje administracije…";
                location.replace(ADMIN);
                return;
              }
              busy(false);
              formError.textContent =
                (r.status === 429 || r.status === 503) && data.error
                  ? data.error
                  : MESSAGES[r.status] || "Prijava nije uspela. Pokušajte ponovo.";
              if (r.status === 401) {
                pass.value = "";
                pass.focus();
              }
            });
        })
        .catch(function () {
          busy(false);
          formError.textContent = "Nema veze sa serverom. Proverite internet vezu i pokušajte ponovo.";
        });
    });
  });
})();

(function () {
  "use strict";

  var header = document.querySelector(".site-header");
  var nav = document.getElementById("nav");
  var menuBtn = document.querySelector(".menu-btn");
  var label = menuBtn.querySelector(".menu-btn__label");

  /* header state */
  function onScroll() {
    header.classList.toggle("is-scrolled", window.scrollY > 24);
  }
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  /* mobile menu */
  function setMenu(open) {
    nav.classList.toggle("is-open", open);
    document.body.classList.toggle("menu-open", open);
    document.body.style.overflow = open ? "hidden" : "";
    menuBtn.setAttribute("aria-expanded", String(open));
    label.textContent = open ? "Zatvori" : "Meni";
  }
  menuBtn.addEventListener("click", function () {
    setMenu(!nav.classList.contains("is-open"));
  });
  nav.addEventListener("click", function (e) {
    if (e.target.closest("a")) setMenu(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") setMenu(false);
  });
  window
    .matchMedia("(min-width: 861px)")
    .addEventListener("change", function () {
      setMenu(false);
    });

  /* scroll reveal */
  var items = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            en.target.classList.add("is-in");
            io.unobserve(en.target);
          }
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    items.forEach(function (el) {
      io.observe(el);
    });
  } else {
    items.forEach(function (el) {
      el.classList.add("is-in");
    });
  }

  /* lightbox */
  var box = document.getElementById("lightbox");
  var boxImg = box.querySelector("img");
  document.querySelectorAll(".work-item__btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      boxImg.src = btn.dataset.full;
      boxImg.alt = btn.dataset.alt || "";
      if (typeof box.showModal === "function") box.showModal();
      else box.setAttribute("open", "");
    });
  });
  box.querySelector(".lightbox__close").addEventListener("click", function () {
    box.close();
  });
  box.addEventListener("click", function (e) {
    if (e.target === box) box.close();
  });

  document.getElementById("year").textContent = new Date().getFullYear();

  /* contact form */
  var form = document.getElementById("contact-form");
  var status = document.getElementById("form-status");
  var submitBtn = form.querySelector(".form__submit");
  var sending = false;

  var rules = {
    name: function (v) {
      return v.trim().length >= 2 ? "" : "Unesite ime i prezime.";
    },
    email: function (v) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim())
        ? ""
        : "Unesite ispravnu email adresu.";
    },
    phone: function (v) {
      return /^[+\d][\d\s()\/.-]{5,}$/.test(v.trim())
        ? ""
        : "Unesite ispravan broj telefona.";
    },
    service: function (v) {
      return v ? "" : "Izaberite vrstu usluge.";
    },
    message: function (v) {
      return v.trim().length >= 10
        ? ""
        : "Poruka treba da ima bar 10 karaktera.";
    },
  };

  function validateField(name) {
    var input = form.elements[name];
    var msg = rules[name](input.value);
    var err = document.getElementById("e-" + name);
    err.textContent = msg;
    input.closest(".field").classList.toggle("has-error", !!msg);
    input.setAttribute("aria-invalid", msg ? "true" : "false");
    if (msg) input.setAttribute("aria-describedby", err.id);
    else input.removeAttribute("aria-describedby");
    return !msg;
  }

  Object.keys(rules).forEach(function (n) {
    form.elements[n].addEventListener("blur", function () {
      validateField(n);
    });
    form.elements[n].addEventListener("input", function () {
      if (form.elements[n].closest(".field").classList.contains("has-error"))
        validateField(n);
    });
  });

  function setStatus(text, kind) {
    status.textContent = text;
    status.className = "form__status" + (kind ? " is-" + kind : "");
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (sending) return;
    setStatus("", "");

    var firstInvalid = null;
    Object.keys(rules).forEach(function (n) {
      if (!validateField(n) && !firstInvalid) firstInvalid = form.elements[n];
    });
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    /* honeypot: bots fill it, humans never see it. Pretend nothing happened, send nothing. */
    if (form.elements.botcheck.checked) {
      form.reset();
      return;
    }

    sending = true;
    submitBtn.disabled = true;
    form.classList.add("is-sending");

    var payload = {};
    new FormData(form).forEach(function (v, k) {
      if (k !== "botcheck") payload[k] = v;
    });

    var ctrl = new AbortController();
    var timer = setTimeout(function () {
      ctrl.abort();
    }, 15000);

    fetch("https://api.web3forms.com/submit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    })
      .then(function (res) {
        return res.json().then(function (d) {
          return { ok: res.ok, d: d };
        });
      })
      .then(function (r) {
        if (r.ok && r.d && r.d.success === true) {
          form.reset();
          Object.keys(rules).forEach(function (n) {
            form.elements[n].closest(".field").classList.remove("has-error");
            document.getElementById("e-" + n).textContent = "";
          });
          setStatus(
            "Hvala! Vaša poruka je poslata. Javićemo vam se uskoro.",
            "ok",
          );
        } else {
          throw new Error("rejected");
        }
      })
      .catch(function () {
        setStatus(
          "Poruka nije poslata. Pokušajte ponovo za nekoliko minuta ili nas kontaktirajte putem Instagrama.",
          "error",
        );
      })
      .finally(function () {
        clearTimeout(timer);
        sending = false;
        submitBtn.disabled = false;
        form.classList.remove("is-sending");
      });
  });
})();

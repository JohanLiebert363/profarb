(function () {
  "use strict";

  /* ---------- header state ---------- */
  var header = document.querySelector(".site-header");
  if (header) {
    var onScroll = function () {
      header.classList.toggle("is-scrolled", window.scrollY > 24);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  /* ---------- mobile menu ---------- */
  var nav = document.getElementById("nav");
  var menuBtn = document.querySelector(".menu-btn");
  if (nav && menuBtn) {
    var label = menuBtn.querySelector(".menu-btn__label");
    var setMenu = function (open) {
      nav.classList.toggle("is-open", open);
      document.body.classList.toggle("menu-open", open);
      document.body.style.overflow = open ? "hidden" : "";
      menuBtn.setAttribute("aria-expanded", String(open));
      if (label) label.textContent = open ? "Zatvori" : "Meni";
    };
    menuBtn.addEventListener("click", function () {
      setMenu(!nav.classList.contains("is-open"));
    });
    nav.addEventListener("click", function (e) {
      if (e.target.closest("a")) setMenu(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && nav.classList.contains("is-open")) {
        setMenu(false);
        menuBtn.focus();
      }
    });
    window.matchMedia("(min-width: 901px)").addEventListener("change", function () {
      setMenu(false);
    });
  }

  /* ---------- scroll reveal ---------- */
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

  /* ---------- lightbox (with previous / next) ---------- */
  var box = document.getElementById("lightbox");
  var triggers = Array.prototype.slice.call(document.querySelectorAll("[data-full]"));
  if (box && triggers.length) {
    var boxImg = box.querySelector(".lightbox__stage img");
    var caption = box.querySelector(".lightbox__caption");
    var count = box.querySelector(".lightbox__count");
    var prevBtn = box.querySelector(".lightbox__nav--prev");
    var nextBtn = box.querySelector(".lightbox__nav--next");
    var current = 0;

    var altOf = function (btn) {
      var im = btn.querySelector("img");
      return (im && im.alt) || "";
    };
    var preload = function (i) {
      var t = triggers[(i + triggers.length) % triggers.length];
      if (t) new Image().src = t.dataset.full;
    };
    var show = function (i) {
      current = (i + triggers.length) % triggers.length;
      var btn = triggers[current];
      boxImg.src = btn.dataset.full;
      boxImg.alt = altOf(btn);
      caption.textContent = altOf(btn);
      count.textContent = current + 1 + " / " + triggers.length;
      preload(current + 1);
      preload(current - 1);
    };
    var single = triggers.length < 2;
    prevBtn.hidden = single;
    nextBtn.hidden = single;

    triggers.forEach(function (btn, i) {
      btn.addEventListener("click", function () {
        show(i);
        if (typeof box.showModal === "function") box.showModal();
        else box.setAttribute("open", "");
      });
    });
    prevBtn.addEventListener("click", function () {
      show(current - 1);
    });
    nextBtn.addEventListener("click", function () {
      show(current + 1);
    });
    box.querySelector(".lightbox__close").addEventListener("click", function () {
      box.close();
    });
    box.addEventListener("click", function (e) {
      if (e.target === box || e.target.classList.contains("lightbox__stage")) box.close();
    });
    box.addEventListener("keydown", function (e) {
      if (single) return;
      if (e.key === "ArrowRight") show(current + 1);
      else if (e.key === "ArrowLeft") show(current - 1);
    });
    box.addEventListener("close", function () {
      boxImg.removeAttribute("src");
    });

    /* swipe on touch screens */
    var startX = null;
    box.addEventListener(
      "touchstart",
      function (e) {
        startX = e.touches[0].clientX;
      },
      { passive: true },
    );
    box.addEventListener("touchend", function (e) {
      if (startX === null || single) return;
      var dx = e.changedTouches[0].clientX - startX;
      if (Math.abs(dx) > 50) show(current + (dx < 0 ? 1 : -1));
      startX = null;
    });
  }

  /* ---------- footer year ---------- */
  document.querySelectorAll(".js-year").forEach(function (el) {
    el.textContent = new Date().getFullYear();
  });

  /* ---------- contact form (Web3Forms) ---------- */
  var form = document.getElementById("contact-form");
  if (!form) return;

  var status = document.getElementById("form-status");
  var submitBtn = form.querySelector(".form__submit");
  var sending = false;

  var rules = {
    name: function (v) {
      return v.trim().length >= 2 ? "" : "Unesite ime i prezime.";
    },
    email: function (v) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? "" : "Unesite ispravnu email adresu.";
    },
    phone: function (v) {
      return /^[+\d][\d\s()\/.-]{5,}$/.test(v.trim()) ? "" : "Unesite ispravan broj telefona.";
    },
    service: function (v) {
      return v ? "" : "Izaberite vrstu usluge.";
    },
    message: function (v) {
      return v.trim().length >= 10 ? "" : "Poruka treba da ima bar 10 karaktera.";
    },
  };

  /* keep any static aria-describedby (e.g. the hint) and add/remove the error id */
  function setDescribedBy(input, errId, on) {
    var ids = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(function (id) {
      return id && id !== errId;
    });
    if (on) ids.push(errId);
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
  }

  function validateField(name) {
    var input = form.elements[name];
    var msg = rules[name](input.value);
    var err = document.getElementById("e-" + name);
    err.textContent = msg;
    input.closest(".field").classList.toggle("has-error", !!msg);
    input.setAttribute("aria-invalid", msg ? "true" : "false");
    setDescribedBy(input, err.id, !!msg);
    return !msg;
  }

  function clearErrors() {
    Object.keys(rules).forEach(function (n) {
      var input = form.elements[n];
      input.closest(".field").classList.remove("has-error");
      input.removeAttribute("aria-invalid");
      setDescribedBy(input, "e-" + n, false);
      document.getElementById("e-" + n).textContent = "";
    });
  }

  Object.keys(rules).forEach(function (n) {
    form.elements[n].addEventListener("blur", function () {
      if (form.elements[n].value) validateField(n);
    });
    form.elements[n].addEventListener("input", function () {
      if (form.elements[n].closest(".field").classList.contains("has-error")) validateField(n);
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
      headers: { "Content-Type": "application/json", Accept: "application/json" },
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
          clearErrors();
          setStatus("Hvala! Vaša poruka je poslata. Javićemo vam se uskoro.", "ok");
        } else {
          throw new Error("rejected");
        }
      })
      .catch(function () {
        setStatus(
          "Poruka nije poslata. Pokušajte ponovo za nekoliko minuta ili nas pozovite na +381 61 6115 567.",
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

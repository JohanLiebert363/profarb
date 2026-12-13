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

  /* ---------- dark mode toggle ---------- */
  var root = document.documentElement;
  var themeBtn = document.querySelector(".theme-toggle");
  var themeMeta = document.querySelector('meta[name="theme-color"]');
  var applyTheme = function (dark) {
    if (dark) root.dataset.theme = "dark";
    else delete root.dataset.theme;
    if (themeMeta) themeMeta.setAttribute("content", dark ? "#171513" : "#f6ece2");
    if (themeBtn) {
      var text = dark ? "Svetli režim" : "Tamni režim";
      themeBtn.setAttribute("aria-pressed", String(dark));
      themeBtn.setAttribute("aria-label", text);
      themeBtn.title = text;
    }
  };
  applyTheme(root.dataset.theme === "dark");
  /* until the visitor picks a theme with the button, follow the system setting */
  var systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  var chosen = function () {
    try {
      return !!localStorage.getItem("theme");
    } catch (e) {
      return false;
    }
  };
  systemDark.addEventListener("change", function (e) {
    if (!chosen()) applyTheme(e.matches);
  });
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var dark = root.dataset.theme !== "dark";
      applyTheme(dark);
      try {
        localStorage.setItem("theme", dark ? "dark" : "light");
      } catch (e) {}
    });
  }

  /* ---------- mobile menu ---------- */
  var nav = document.getElementById("nav");
  var menuBtn = document.querySelector(".menu-btn");
  if (nav && menuBtn) {
    var label = menuBtn.querySelector(".menu-btn__label");
    /* while the full-screen menu is open, the page behind it can't be reached with Tab */
    var behind = document.querySelectorAll("main, footer, .skip");
    var setMenu = function (open) {
      nav.classList.toggle("is-open", open);
      document.body.classList.toggle("menu-open", open);
      document.body.style.overflow = open ? "hidden" : "";
      behind.forEach(function (el) {
        el.inert = open;
      });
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

  var finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");

  /* ---------- animate in on every page ----------
     Blocks the HTML doesn't mark (gallery photos, service pages, footer…) get .reveal here,
     so the CMS-generated markup stays untouched. */
  document
    .querySelectorAll(
      ".gal-item, .gal-chapter__head, .gal-head > *, .gal-index, .gal-cta > *, .page-head > *, " +
        ".prose__body > *, .faq > *, .compare, .legal__body > *, .wizard__intro, .footer__top > *, .footer__bottom",
    )
    .forEach(function (el) {
      if (!el.classList.contains("reveal") && !el.parentElement.closest(".reveal")) el.classList.add("reveal");
    });
  /* a short stagger between neighbours that come into view together */
  document.querySelectorAll(".reveal").forEach(function (el) {
    var i = 0;
    for (var s = el.previousElementSibling; s; s = s.previousElementSibling) {
      if (s.classList.contains("reveal")) i++;
    }
    el.style.setProperty("--i", i % 5);
  });

  /* ---------- hero: slow parallax on the background photo ---------- */
  var heroMedia = document.querySelector(".hero__media");
  if (heroMedia) {
    var ticking = false;
    var parallax = function () {
      ticking = false;
      var y = Math.min(window.scrollY, window.innerHeight * 1.2);
      heroMedia.style.transform = "translate3d(0," + (y * 0.28).toFixed(1) + "px,0)";
    };
    window.addEventListener(
      "scroll",
      function () {
        if (!ticking) {
          ticking = true;
          requestAnimationFrame(parallax);
        }
      },
      { passive: true },
    );
    parallax();
  }

  /* ---------- photos tilt slightly toward the pointer ---------- */
  document.querySelectorAll(".photo-btn").forEach(function (btn) {
    btn.addEventListener("pointermove", function (e) {
      if (!finePointer.matches) return;
      var r = btn.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - 0.5;
      var y = (e.clientY - r.top) / r.height - 0.5;
      btn.style.setProperty("--ry", (x * 6).toFixed(2) + "deg");
      btn.style.setProperty("--rx", (-y * 6).toFixed(2) + "deg");
      btn.style.setProperty("--mx", ((x + 0.5) * 100).toFixed(1) + "%");
      btn.style.setProperty("--my", ((y + 0.5) * 100).toFixed(1) + "%");
    });
    btn.addEventListener("pointerleave", function () {
      btn.style.removeProperty("--rx");
      btn.style.removeProperty("--ry");
    });
  });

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

  /* ---------- before / after sliders ---------- */
  document.querySelectorAll(".ba").forEach(function (ba) {
    var range = ba.querySelector(".ba__range");
    if (!range) return;
    var set = function (v) {
      ba.style.setProperty("--pos", v + "%");
    };
    range.addEventListener("input", function () {
      set(range.value);
    });
    set(range.value);
    /* the first time it comes into view, the handle sweeps once to show it can be moved */
    if (!("IntersectionObserver" in window)) return;
    var seen = new IntersectionObserver(
      function (entries) {
        if (!entries[0].isIntersecting) return;
        seen.disconnect();
        var start = null;
        var touched = false;
        range.addEventListener("pointerdown", function () {
          touched = true;
        });
        var step = function (t) {
          if (touched) return;
          if (start === null) start = t;
          var p = Math.min((t - start) / 1800, 1);
          var v = 50 + Math.sin(p * Math.PI * 2) * 22 * (1 - p);
          set(v.toFixed(1));
          if (p < 1) requestAnimationFrame(step);
          else set(range.value);
        };
        setTimeout(function () {
          requestAnimationFrame(step);
        }, 700);
      },
      { threshold: 0.6 },
    );
    seen.observe(ba);
  });

  /* ---------- finish picker: name the colour, bounce the cabinet on a change ---------- */
  var finish = document.querySelector(".finish__form");
  if (finish) {
    var colorName = finish.querySelector(".finish__color-name");
    var cabinet = document.querySelector(".cabinet");
    finish.addEventListener("submit", function (e) {
      e.preventDefault();
    });
    finish.addEventListener("change", function (e) {
      if (e.target.name === "boja" && colorName) colorName.textContent = e.target.getAttribute("data-naziv");
      if (cabinet) {
        cabinet.classList.remove("is-changing");
        void cabinet.offsetWidth;
        cabinet.classList.add("is-changing");
      }
    });
  }

  /* ---------- call button on phones (not on the enquiry form, where it would cover the buttons) ---------- */
  if (!document.getElementById("contact-form")) {
    var phoneIcon =
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z" fill="currentColor"/></svg>';
    /* a chat bubble with a small phone inside, for the two messaging apps */
    var chatIcon =
      '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M12 2.5a9.5 9.5 0 0 0-8.2 14.3L2.5 21.5l4.8-1.3A9.5 9.5 0 1 0 12 2.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9.2 7.6c.3-.3.8-.3 1 .1l.8 1.5c.2.3.1.7-.1 1l-.5.5a6.3 6.3 0 0 0 2.9 2.9l.5-.5c.3-.3.7-.3 1-.1l1.5.8c.4.2.4.7.1 1l-.6.7c-.5.5-1.3.6-2 .3a9.4 9.4 0 0 1-5-5c-.3-.7-.2-1.5.3-2z" fill="currentColor"/></svg>';
    var fab = document.createElement("div");
    fab.className = "call-fab is-hidden";
    fab.innerHTML =
      '<a class="call-fab__app call-fab__app--viber" href="viber://chat?number=%2B381616115567" aria-label="Pišite nam na Viberu" title="Viber">' + chatIcon + "</a>" +
      '<a class="call-fab__app call-fab__app--whatsapp" href="https://wa.me/381616115567" target="_blank" rel="noopener" aria-label="Pišite nam na WhatsAppu" title="WhatsApp">' + chatIcon + "</a>" +
      '<a class="call-fab__call" href="tel:+381616115567" aria-label="Pozovite nas: +381 61 6115 567">' + phoneIcon + "<span>Pozovite</span></a>";
    document.body.appendChild(fab);
    /* shows once the visitor starts scrolling, so it doesn't sit over the hero */
    var toggleFab = function () {
      fab.classList.toggle("is-hidden", window.scrollY < 240);
    };
    toggleFab();
    window.addEventListener("scroll", toggleFab, { passive: true });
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
      /* slide the new photo in from the side it comes from */
      boxImg.classList.remove("is-from-left", "is-from-right", "is-entering");
      void boxImg.offsetWidth;
      boxImg.classList.add(i > current ? "is-from-right" : i < current ? "is-from-left" : "is-entering");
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
        current = i; /* opening zooms in instead of sliding */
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

  /* ---------- step-by-step enquiry form (Web3Forms) ---------- */
  var form = document.getElementById("contact-form");
  if (!form) return;

  /* links from the service pages (upit.html?usluga=frontovi) preselect the matching choice */
  try {
    var wanted = new URLSearchParams(location.search).get("usluga");
    var choice = wanted && form.querySelector('input[name="service"][data-usluga="' + wanted.replace(/[^a-z]/g, "") + '"]');
    if (choice) choice.checked = true;
  } catch (e) {}

  var status = document.getElementById("form-status");
  var submitBtn = form.querySelector(".form__submit");
  var nextBtn = form.querySelector(".wizard__next");
  var backBtn = form.querySelector(".wizard__back");
  var countEl = document.getElementById("step-count");
  var bar = form.querySelector(".wizard__bar span");
  var steps = Array.prototype.slice.call(form.querySelectorAll(".wizard__step"));
  var current = 0;
  var sending = false;

  var rules = {
    service: function (v) {
      return v ? "" : "Izaberite vrstu usluge.";
    },
    message: function (v) {
      return v.trim().length >= 10 ? "" : "Poruka treba da ima bar 10 karaktera.";
    },
    name: function (v) {
      return v.trim().length >= 2 ? "" : "Unesite ime i prezime.";
    },
    email: function (v) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? "" : "Unesite ispravnu email adresu.";
    },
    /* optional: checked only when a number is entered */
    phone: function (v) {
      v = v.trim();
      return !v || /^[+\d][\d\s()\/.-]{5,}$/.test(v) ? "" : "Unesite ispravan broj telefona ili ostavite polje prazno.";
    },
  };

  function fieldsOf(step) {
    return step.getAttribute("data-fields").split(" ");
  }
  function valueOf(name) {
    return form.elements[name].value || "";
  }
  /* the element that carries error state: the radio group, or the input itself */
  function targetOf(name) {
    return name === "service" ? document.getElementById("f-service") : form.elements[name];
  }
  function focusTarget(name) {
    if (name === "service") {
      var picked = form.querySelector('input[name="service"]:checked');
      return picked || form.querySelector('input[name="service"]');
    }
    return form.elements[name];
  }
  function wrapOf(name) {
    return name === "service" ? targetOf(name) : form.elements[name].closest(".field");
  }

  /* keep any static aria-describedby (e.g. the hint) and add/remove the error id */
  function setDescribedBy(el, errId, on) {
    var ids = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter(function (id) {
      return id && id !== errId;
    });
    if (on) ids.push(errId);
    if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
    else el.removeAttribute("aria-describedby");
  }

  function validateField(name) {
    var msg = rules[name](valueOf(name));
    var err = document.getElementById("e-" + name);
    var el = targetOf(name);
    err.textContent = msg;
    wrapOf(name).classList.toggle("has-error", !!msg);
    el.setAttribute("aria-invalid", msg ? "true" : "false");
    setDescribedBy(el, err.id, !!msg);
    return !msg;
  }

  function clearErrors() {
    Object.keys(rules).forEach(function (n) {
      var el = targetOf(n);
      wrapOf(n).classList.remove("has-error");
      el.removeAttribute("aria-invalid");
      setDescribedBy(el, "e-" + n, false);
      document.getElementById("e-" + n).textContent = "";
    });
  }

  /* validate one step; returns the first invalid field name, or "" */
  function checkStep(i) {
    var bad = "";
    fieldsOf(steps[i]).forEach(function (n) {
      if (!validateField(n) && !bad) bad = n;
    });
    return bad;
  }

  function showStep(i, focus) {
    current = i;
    steps.forEach(function (step, k) {
      step.hidden = k !== i;
    });
    var last = i === steps.length - 1;
    backBtn.hidden = i === 0;
    nextBtn.hidden = last;
    submitBtn.hidden = !last;
    countEl.textContent = "Korak " + (i + 1) + " od " + steps.length;
    bar.style.width = ((i + 1) / steps.length) * 100 + "%";
    if (focus) focusTarget(fieldsOf(steps[i])[0]).focus();
  }

  function goNext() {
    var bad = checkStep(current);
    if (bad) {
      focusTarget(bad).focus();
      return;
    }
    showStep(current + 1, true);
  }

  nextBtn.addEventListener("click", goNext);
  backBtn.addEventListener("click", function () {
    showStep(current - 1, true);
  });

  /* Enter in a one-line field moves to the next step instead of submitting early */
  form.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.target.tagName === "TEXTAREA" || e.target.tagName === "BUTTON") return;
    if (current < steps.length - 1) {
      e.preventDefault();
      goNext();
    }
  });

  Object.keys(rules).forEach(function (n) {
    var el = n === "service" ? targetOf(n) : form.elements[n];
    el.addEventListener("change", function () {
      if (wrapOf(n).classList.contains("has-error")) validateField(n);
    });
    el.addEventListener("input", function () {
      if (wrapOf(n).classList.contains("has-error")) validateField(n);
    });
    if (n !== "service") {
      el.addEventListener("blur", function () {
        if (el.value) validateField(n);
      });
    }
  });

  function setStatus(text, kind) {
    status.textContent = text;
    status.className = "form__status" + (kind ? " is-" + kind : "");
  }

  showStep(0, false);

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (sending) return;
    if (current < steps.length - 1) {
      goNext();
      return;
    }
    setStatus("", "");

    /* re-check every step; jump back to the first one with a problem */
    for (var i = 0; i < steps.length; i++) {
      var bad = checkStep(i);
      if (bad) {
        if (i !== current) showStep(i, false);
        focusTarget(bad).focus();
        return;
      }
    }

    /* honeypot: bots fill it, humans never see it. Pretend nothing happened, send nothing. */
    if (form.elements.botcheck.checked) {
      form.reset();
      showStep(0, false);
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
          form.classList.add("is-done");
          setStatus("Hvala! Vaša poruka je poslata. Javićemo vam se uskoro.", "ok");
          status.setAttribute("tabindex", "-1");
          status.focus();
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

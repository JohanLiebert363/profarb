// Google Analytics 4, only with the visitor's consent (opt-in).
//
// The build adds <script src="consent.js" data-ga-id="G-…" defer> to the public pages only when
// the GA_MEASUREMENT_ID environment variable is set. Without it this file is never loaded.
//
// Until the visitor clicks "Prihvatam", no Google script is loaded and no cookie is set.
// The choice is kept in localStorage for 12 months, then asked again. The "Kolačići" button in
// the footer reopens the notice; withdrawing consent stops tracking and deletes the _ga cookies.
(function () {
  "use strict";

  var me = document.currentScript;
  var id = me && me.getAttribute("data-ga-id");
  if (!id || !/^G-[A-Z0-9]{4,15}$/.test(id)) return;

  var KEY = "analytics-consent";
  var MAX_AGE = 365 * 24 * 60 * 60 * 1000;
  var loaded = false;
  var notice = null;

  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "null");
      if (v && (v.c === "granted" || v.c === "denied") && Date.now() - v.t < MAX_AGE) return v.c;
    } catch (e) {}
    return null;
  }

  function save(choice) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ c: choice, t: Date.now() }));
    } catch (e) {}
  }

  function load() {
    window["ga-disable-" + id] = false;
    if (loaded) {
      window.gtag("consent", "update", { analytics_storage: "granted" });
      return;
    }
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () {
      window.dataLayer.push(arguments);
    };
    // advertising stays off whatever happens; analytics only because the visitor agreed
    window.gtag("consent", "default", {
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
      analytics_storage: "granted",
    });
    window.gtag("js", new Date());
    window.gtag("config", id, { allow_google_signals: false, allow_ad_personalization_signals: false });
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
    document.head.appendChild(s);
  }

  function revoke() {
    window["ga-disable-" + id] = true;
    if (loaded) window.gtag("consent", "update", { analytics_storage: "denied" });
    // delete _ga, _ga_<id>, on this host and on its parent domains
    var parts = location.hostname.split(".");
    document.cookie.split(";").forEach(function (c) {
      var name = c.split("=")[0].trim();
      if (!/^_ga(_|$)/.test(name)) return;
      for (var i = 0; i < parts.length; i++) {
        var domain = parts.slice(i).join(".");
        document.cookie = name + "=; Max-Age=0; path=/; domain=" + domain;
      }
      document.cookie = name + "=; Max-Age=0; path=/";
    });
  }

  function choose(choice) {
    save(choice);
    if (choice === "granted") load();
    else revoke();
    hide();
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  function show() {
    if (notice) {
      notice.hidden = false;
      return;
    }
    notice = el("section", "consent");
    notice.setAttribute("aria-label", "Kolačići");
    var p = el("p", "consent__text", "Uz vašu saglasnost koristimo Google Analytics da bismo videli koliko ljudi posećuje sajt. ");
    var more = el("a", null, "Više u politici privatnosti");
    more.href = "/politika-privatnosti.html";
    p.appendChild(more);
    p.appendChild(document.createTextNode("."));
    var actions = el("div", "consent__actions");
    // equal weight: refusing is as easy as accepting
    var no = el("button", "btn btn--ghost", "Odbijam");
    var yes = el("button", "btn btn--ghost", "Prihvatam");
    no.type = yes.type = "button";
    no.addEventListener("click", function () {
      choose("denied");
    });
    yes.addEventListener("click", function () {
      choose("granted");
    });
    actions.appendChild(no);
    actions.appendChild(yes);
    notice.appendChild(p);
    notice.appendChild(actions);
    document.body.appendChild(notice);
  }

  function hide() {
    if (notice) notice.hidden = true;
  }

  function addFooterButton() {
    var links = document.querySelector(".footer__links");
    if (!links) return;
    var b = el("button", "footer__consent", "Kolačići");
    b.type = "button";
    b.addEventListener("click", show);
    links.insertBefore(b, links.firstChild ? links.firstChild.nextSibling : null);
  }

  var choice = read();
  if (choice === "granted") load();
  if (choice === "denied") revoke();

  function ready() {
    addFooterButton();
    if (!choice) show();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();
})();

(function () {
  "use strict";

  var cfg = window.CECAMPO_CONFIG || {};
  var apiBase = String(cfg.apiBase || "").replace(/\/+$/, "");

  function all(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  /* ---------- dati dinamici ---------- */

  function deriveMid(name) {
    var m = /^(il|lo|la|i|gli|le)\s+/i.exec(name);
    if (m || /^l[’']/i.test(name)) return name.charAt(0).toLowerCase() + name.slice(1);
    return name;
  }

  function daysText(n) {
    return n === 1 ? "1 giorno" : n + " giorni";
  }

  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function formatPrice(n) {
    return new Intl.NumberFormat("it-IT", {
      style: "currency",
      currency: "EUR",
      minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(n);
  }

  function applyConfig(data) {
    var plans = data.plans || {};

    if (typeof data.appUrl === "string" && data.appUrl) {
      var base = data.appUrl.replace(/\/+$/, "");
      all("[data-app-path]").forEach(function (a) {
        a.setAttribute("href", base + a.getAttribute("data-app-path"));
      });
    }

    if (typeof data.agentName === "string" && data.agentName.trim()) {
      var name = data.agentName.trim();
      var mid = typeof data.agentNameMid === "string" && data.agentNameMid.trim()
        ? data.agentNameMid.trim()
        : deriveMid(name);
      all('[data-agent="name"]').forEach(function (el) { el.textContent = name; });
      all('[data-agent="mid"]').forEach(function (el) { el.textContent = mid; });
      all("[data-label-template]").forEach(function (el) {
        el.setAttribute("aria-label", el.getAttribute("data-label-template").replace("{mid}", mid));
      });
    }

    var trial = {
      player: plans.player && isNum(plans.player.trialDays) ? plans.player.trialDays : 0,
      gestore: plans.gestore && isNum(plans.gestore.trialDays) ? plans.gestore.trialDays : 0,
    };
    ["player", "gestore"].forEach(function (key) {
      if (trial[key] > 0) {
        all('[data-days="' + key + '"]').forEach(function (el) { el.textContent = daysText(trial[key]); });
      }
    });
    var conds = { "player-trial": trial.player > 0, "gestore-trial": trial.gestore > 0 };
    all("[data-if]").forEach(function (el) { el.hidden = !conds[el.getAttribute("data-if")]; });
    all("[data-unless]").forEach(function (el) { el.hidden = !!conds[el.getAttribute("data-unless")]; });

    ["player", "gestore"].forEach(function (key) {
      var plan = plans[key];
      var li = document.querySelector('[data-plan="' + key + '"]');
      if (!li || !plan || !isNum(plan.priceEur) || plan.priceEur < 0) return;
      var state = plan.priceEur === 0 ? "zero" : "price";
      if (state === "price") {
        li.querySelector("[data-price]").textContent = formatPrice(plan.priceEur);
      }
      all("[data-state]", li).forEach(function (el) { el.hidden = el.getAttribute("data-state") !== state; });
      if (state === "zero") {
        // senza costi la prova non ha senso: la CTA torna quella semplice
        all("[data-if]", li).forEach(function (el) { el.hidden = true; });
        all("[data-unless]", li).forEach(function (el) { el.hidden = false; });
      }
    });
  }

  function setLoading(on) {
    all("[data-plan]").forEach(function (li) {
      if (li.getAttribute("data-plan") !== "free") li.classList.toggle("is-loading", on);
    });
    var grid = document.querySelector(".plans-grid");
    if (grid) {
      if (on) grid.setAttribute("aria-busy", "true");
      else grid.removeAttribute("aria-busy");
    }
  }

  function loadConfig() {
    if (!apiBase || typeof fetch !== "function") return;
    setLoading(true);
    fetch(apiBase + "/api/landing/config", { credentials: "omit" })
      .then(function (res) {
        if (!res.ok) throw new Error("config " + res.status);
        return res.json();
      })
      .then(function (data) {
        if (data && typeof data === "object") applyConfig(data);
      })
      .catch(function () { /* resta l'HTML statico */ })
      .then(function () { setLoading(false); });
  }

  /* ---------- modulo di adesione ---------- */

  var form = document.getElementById("join-form");

  var MSG = {
    firstName: "Scrivi il tuo nome.",
    lastName: "Scrivi il tuo cognome.",
    emailEmpty: "Scrivi la tua email.",
    emailInvalid: "Controlla l’email: l’indirizzo non è valido.",
    messageLong: "Il messaggio è troppo lungo: al massimo 1000 caratteri.",
    consent: "Per inviare la richiesta conferma di aver letto l’informativa privacy.",
    generic: "Invio non riuscito. Controlla la connessione e riprova tra poco.",
    tooMany: "Hai inviato troppe richieste. Riprova più tardi.",
  };
  var ORDER = ["firstName", "lastName", "email", "message", "consent"];
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function controlOf(name) {
    var wrap = form.querySelector('[data-field="' + name + '"]');
    return wrap.querySelector("input, textarea");
  }

  function setError(name, text) {
    var wrap = form.querySelector('[data-field="' + name + '"]');
    var control = controlOf(name);
    var err = wrap.querySelector(".field-error");
    var field = wrap.classList.contains("field") ? wrap : null;
    if (text) {
      err.textContent = text;
      err.hidden = false;
      control.setAttribute("aria-invalid", "true");
      var ids = (control.getAttribute("data-base-describedby") || "") + " " + err.id;
      control.setAttribute("aria-describedby", ids.trim());
      if (field) field.classList.add("is-invalid");
    } else {
      err.textContent = "";
      err.hidden = true;
      control.removeAttribute("aria-invalid");
      var base = control.getAttribute("data-base-describedby");
      if (base) control.setAttribute("aria-describedby", base);
      else control.removeAttribute("aria-describedby");
      if (field) field.classList.remove("is-invalid");
    }
  }

  function check(name) {
    var c = controlOf(name);
    var v = c.value.trim();
    switch (name) {
      case "firstName": return v ? "" : MSG.firstName;
      case "lastName": return v ? "" : MSG.lastName;
      case "email": return !v ? MSG.emailEmpty : EMAIL_RE.test(v) ? "" : MSG.emailInvalid;
      case "message": return c.value.length > 1000 ? MSG.messageLong : "";
      case "consent": return c.checked ? "" : MSG.consent;
    }
    return "";
  }

  function validateAll() {
    var first = null;
    ORDER.forEach(function (name) {
      var text = check(name);
      setError(name, text);
      if (text && !first) first = name;
    });
    return first;
  }

  function showStatus(text) {
    document.getElementById("join-status").textContent = text || "";
  }

  function setSending(on) {
    var btn = form.querySelector(".form-submit");
    form.querySelector("fieldset").disabled = on;
    btn.disabled = on;
    if (on) {
      btn.setAttribute("aria-busy", "true");
      btn.textContent = "Invio in corso…";
    } else {
      btn.removeAttribute("aria-busy");
      btn.textContent = "Invia la richiesta";
    }
  }

  function showSuccess() {
    form.hidden = true;
    var card = document.getElementById("join-card");
    card.querySelector(".form-title").hidden = true;
    card.querySelector(".form-lede").hidden = true;
    var ok = document.getElementById("join-success");
    ok.hidden = false;
    ok.querySelector("h3").focus();
  }

  function onFieldErrors(fields) {
    var first = null;
    fields.forEach(function (name) {
      if (ORDER.indexOf(name) === -1) return;
      var text = check(name);
      if (!text) {
        text = name === "email" ? MSG.emailInvalid : name === "message" ? MSG.messageLong : MSG[name];
      }
      setError(name, text);
    });
    ORDER.forEach(function (n) { if (!first && fields.indexOf(n) !== -1) first = n; });
    if (first) controlOf(first).focus();
    else showStatus(MSG.generic);
  }

  function submit() {
    var body = {
      firstName: controlOf("firstName").value.trim(),
      lastName: controlOf("lastName").value.trim(),
      email: controlOf("email").value.trim(),
      message: controlOf("message").value.trim(),
      consent: true,
      website: form.querySelector('[name="website"]').value,
    };
    showStatus("");
    setSending(true);
    fetch(apiBase + "/api/landing/adesione", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      body: JSON.stringify(body),
    })
      .then(function (res) {
        if (res.status === 204 || res.status === 200 || res.status === 201) {
          showSuccess();
          return;
        }
        if (res.status === 429) {
          setSending(false);
          showStatus(MSG.tooMany);
          return;
        }
        if (res.status === 400) {
          return res.json().then(
            function (data) { return data; },
            function () { return null; }
          ).then(function (data) {
            setSending(false);
            if (data && Array.isArray(data.fields) && data.fields.length) onFieldErrors(data.fields);
            else showStatus(MSG.generic);
          });
        }
        setSending(false);
        showStatus(MSG.generic);
      })
      .catch(function () {
        setSending(false);
        showStatus(MSG.generic);
      });
  }

  if (form) {
    ORDER.forEach(function (name) {
      var c = controlOf(name);
      var base = c.getAttribute("aria-describedby");
      if (base) c.setAttribute("data-base-describedby", base);
      var recheck = function () {
        var wrap = form.querySelector('[data-field="' + name + '"]');
        if (!wrap.querySelector(".field-error").hidden) setError(name, check(name));
      };
      c.addEventListener("input", recheck);
      c.addEventListener("change", recheck);
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var first = validateAll();
      if (first) {
        controlOf(first).focus();
        return;
      }
      submit();
    });
  }

  // la imposta il video dell'hero, la chiama l'ombra: più è scuro, più l'audio è basso
  var heroFade = function () {};

  // video dell'hero: muto in loop, fermo fuori schermo; con «riduci movimento» o risparmio dati parte solo dal pulsante
  (function () {
    var video = document.querySelector(".hero-video");
    var toggle = document.querySelector(".hero-toggle");
    if (!video || !toggle) return;
    var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var saver = navigator.connection && navigator.connection.saveData;
    var wanted = !calm && !saver;
    var visible = true;
    var sound = document.querySelector(".hero-sound");
    // con l'audio acceso il video fa un solo giro, poi torna muto e in loop
    function setSound(on) {
      video.muted = !on;
      video.loop = !on;
      sound.setAttribute("aria-label", on ? "Disattiva l’audio del video" : "Attiva l’audio del video");
      sound.querySelector("use").setAttribute("href", on ? "#i-volume" : "#i-volume-off");
    }
    function paint() {
      toggle.setAttribute("aria-label", video.paused ? "Riproduci il video" : "Metti in pausa il video");
      toggle.querySelector("use").setAttribute("href", video.paused ? "#i-play" : "#i-pause");
    }
    function sync() {
      if (!wanted || !visible) { video.pause(); return; }
      var started = video.play();
      // autoplay negato dal browser: resta la copertina con il pulsante
      if (started) started.catch(paint);
    }
    setSound(false);
    sound.addEventListener("click", function () {
      var on = video.muted;
      setSound(on);
      if (!on) return;
      video.currentTime = 0;
      wanted = true;
      sync();
    });
    video.addEventListener("ended", function () { setSound(false); sync(); });
    heroFade = function (shade) {
      var volume = 1 - shade;
      video.volume = volume;
      // iPhone ignora il volume deciso dalla pagina: a video scuro si spegne
      if (shade === 1 && !video.muted && video.volume !== volume) setSound(false);
    };
    sound.hidden = false;
    video.addEventListener("play", paint);
    video.addEventListener("pause", paint);
    toggle.addEventListener("click", function () { wanted = video.paused; sync(); });
    toggle.hidden = false;
    paint();
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[entries.length - 1].isIntersecting;
        sync();
      }).observe(video);
    } else {
      sync();
    }
  })();

  // l'entrata del campo (pallone, segnaposto, etichette) parte quando il campo si vede
  (function () {
    var visual = document.querySelector(".hero-visual");
    if (!visual || !("IntersectionObserver" in window)) return;
    visual.classList.add("is-waiting");
    var seen = new IntersectionObserver(function (entries) {
      if (!entries[entries.length - 1].isIntersecting) return;
      visual.classList.remove("is-waiting");
      seen.disconnect();
    }, { threshold: 0.3 });
    seen.observe(visual);
  })();

  // il video va in ombra man mano che si scorre: piena dopo il 60% della sua altezza, tutta sotto i 1200px dove il testo lo copre per intero
  (function () {
    var media = document.querySelector(".hero-media");
    if (!media) return;
    var wide = window.matchMedia("(min-width: 1200px)");
    var frame = 0;
    function shade() {
      frame = 0;
      var progress = window.scrollY / (media.offsetHeight * (wide.matches ? 0.6 : 1));
      progress = Math.min(1, Math.max(0, progress));
      media.style.setProperty("--shade", progress.toFixed(3));
      heroFade(progress);
    }
    function queue() { if (!frame) frame = requestAnimationFrame(shade); }
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    shade();
  })();

  // la freccia sparisce appena la scheda del titolo entra nello schermo: dopo spunterebbe da dietro il campo
  (function () {
    var cue = document.querySelector(".hero-cue");
    var intro = document.querySelector(".hero-intro");
    if (!cue || !intro || !("IntersectionObserver" in window)) return;
    new IntersectionObserver(function (entries) {
      cue.classList.toggle("is-done", entries[entries.length - 1].isIntersecting);
    }).observe(intro);
  })();

  // campo dell'hero: leggera inclinazione che segue il puntatore (solo con hover e senza «riduci movimento»)
  (function () {
    var visual = document.querySelector(".hero-visual");
    if (!visual || !window.matchMedia) return;
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    var calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    var frame = 0;
    function set(x, y) {
      visual.style.setProperty("--tx", x.toFixed(3));
      visual.style.setProperty("--ty", y.toFixed(3));
    }
    visual.addEventListener("pointermove", function (e) {
      if (calm.matches || frame) return;
      frame = requestAnimationFrame(function () {
        frame = 0;
        var r = visual.getBoundingClientRect();
        set(((e.clientX - r.left) / r.width - 0.5) * 2, ((e.clientY - r.top) / r.height - 0.5) * 2);
      });
    });
    visual.addEventListener("pointerleave", function () {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      set(0, 0);
    });
  })();

  loadConfig();
})();

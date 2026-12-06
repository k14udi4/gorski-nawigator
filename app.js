/* Górski Nawigator: logika interfejsu (czysty JavaScript, bez bibliotek i bez zasobów zewnętrznych).
   Cała logika tras, czasów i plecaka jest w Pythonie (API pod /api/...). Tutaj tylko wybory
   użytkownika i rysowanie wyników. Elementy budowane są przez DOM (textContent), nie innerHTML. */
(() => {
  "use strict";

  // ============================== narzędzia ==============================
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "value") node.value = value;
      else if (key === "hidden" || key === "disabled" || key === "checked") node[key] = !!value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const kid of kids.flat()) {
      if (kid === undefined || kid === null || kid === false) continue;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return node;
  }

  function svg(tag, attrs, ...kids) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
    for (const kid of kids.flat()) if (kid) node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return node;
  }

  const POLISH = { "ą": "a", "ć": "c", "ę": "e", "ł": "l", "ń": "n", "ó": "o", "ś": "s", "ź": "z", "ż": "z" };
  const normalize = (text) => text.toLowerCase().replace(/[ąćęłńóśźż]/g, (c) => POLISH[c]).replace(/\s+/g, " ").trim();

  function fmtMinutes(total) {
    const minutes = Math.round(total);
    const h = Math.floor(minutes / 60), m = minutes % 60;
    if (h && m) return `${h} h ${m} min`;
    if (h) return `${h} h`;
    return `${m} min`;
  }
  const fmtHours = (hours) => fmtMinutes(hours * 60);
  const fmtNumber = (value, digits = 0) => value.toFixed(digits).replace(".", ",").replace(/,0+$/, "");
  function fmtWeight(grams) {
    return grams < 1000 ? `${grams} g` : `${(grams / 1000).toFixed(2).replace(".", ",")} kg`;
  }
  const KIND_ICON = { skrzyzowanie: "📍", schronisko: "🏠", punkt_medyczny: "🚑" };
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  let toastTimer = null;
  function toast(message) {
    const node = $("#toast");
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 3200);
  }

  // ================================ API ================================
  async function offlineFallback(path, body) {
    const engine = window.GorskiEngine;
    if (!engine || typeof engine.handle !== "function") {
      throw new Error("Nie załadowano lokalnego silnika. Odśwież aplikację przy połączeniu z internetem.");
    }
    const method = body === undefined ? "GET" : "POST";
    const result = engine.handle(method, path, body);
    if (result.status >= 400) {
      const err = new Error(result.data?.error || "Błąd lokalnego silnika.");
      err.details = result.data?.details || {};
      throw err;
    }
    return result.data;
  }

  async function api(path, body) {
    // Wersja PWA jest samodzielna: zawsze korzysta z lokalnego silnika JS.
    // Dzięki temu aplikacja z GitHub Pages nie zależy od Pythona ani od laptopa.
    // Serwerowe API jest używane wyłącznie w wariancie, w którym engine.js nie został dołączony.
    if (window.GorskiEngine && typeof window.GorskiEngine.handle === "function") {
      return await offlineFallback(path, body);
    }

    let response;
    try {
      response = await fetch(path, body === undefined ? {} : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (_e) {
      return await offlineFallback(path, body);
    }

    if (response.status === 404 && path.startsWith("/api/")) {
      return await offlineFallback(path, body);
    }

    let data = null;
    try { data = await response.json(); } catch (_e) { /* brak treści JSON */ }
    if (!response.ok) {
      const err = new Error((data && data.error) || "Błąd serwera.");
      err.details = (data && data.details) || {};
      throw err;
    }
    return data;
  }

  function registerOfflineSupport() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js", { scope: "./" })
        .catch(() => toast("Nie udało się aktywować trybu offline. Otwórz aplikację przez HTTPS."));
    }
    const status = $("#network-status");
    const updateStatus = () => {
      const offline = !navigator.onLine;
      status.textContent = offline ? "Offline" : "Online";
      status.dataset.offline = String(offline);
    };
    window.addEventListener("online", updateStatus);
    window.addEventListener("offline", updateStatus);
    updateStatus();
  }

  let installPrompt = null;
  function setupInstallButton() {
    const button = $("#install-app");
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event;
      button.hidden = false;
    });
    button.addEventListener("click", async () => {
      if (!installPrompt) return;
      installPrompt.prompt();
      await installPrompt.userChoice;
      installPrompt = null;
      button.hidden = true;
    });
    window.addEventListener("appinstalled", () => {
      button.hidden = true;
      toast("Górski Nawigator został dodany do ekranu głównego.");
    });
  }

  async function withLoading(button, task) {
    const label = button.textContent;
    button.classList.add("is-loading");
    button.disabled = true;
    button.textContent = "Liczę…";
    try { await task(); }
    finally {
      button.classList.remove("is-loading");
      button.textContent = label;
      button.disabled = false;
      button.dispatchEvent(new CustomEvent("recheck"));
    }
  }
  

  function showResult(slot, node) {
    slot.replaceChildren(node);
    node.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }

  // =========================== wykres profilu ===========================
  let uid = 0;
  const shorten = (text, n = 20) => (text.length > n ? text.slice(0, n - 1) + "…" : text);

  function profileChart(stops, caption) {
    const total = stops[stops.length - 1].cumulative_minutes;
    if (stops.length < 2 || total <= 0) return null;
    const W = 680, H = 236, left = 50, right = 20, top = 30, bottom = 34;
    const elevations = stops.map((s) => s.elevation);
    let lo = Math.min(...elevations), hi = Math.max(...elevations);
    const pad = Math.max(40, (hi - lo) * 0.18);
    const span = hi - lo + 2 * pad;
    const tick = [50, 100, 150, 200, 250, 300, 500].find((t) => span / t <= 4) || 500;   // równe kroki osi
    lo = Math.floor((lo - pad) / tick) * tick;
    hi = Math.ceil((hi + pad) / tick) * tick;
    const rows = Math.round((hi - lo) / tick);
    const x = (m) => left + (m / total) * (W - left - right);
    const y = (e) => top + (1 - (e - lo) / (hi - lo)) * (H - top - bottom);
    const gid = `pg${++uid}`;

    const chart = svg("svg", { class: "profile", viewBox: `0 0 ${W} ${H}`, role: "img",
      "aria-label": `Profil wysokościowy: ${stops.map((s) => `${s.name} ${s.elevation} m`).join(", ")}` });
    chart.append(svg("defs", {}, svg("linearGradient", { id: gid, x1: "0", y1: "0", x2: "0", y2: "1" },
      svg("stop", { offset: "0", style: "stop-color:var(--accent);stop-opacity:.45" }),
      svg("stop", { offset: "1", style: "stop-color:var(--accent);stop-opacity:.02" }))));

    for (let i = 0; i <= rows; i++) {                    // poziome linie i opisy wysokości
      const value = lo + tick * i;
      chart.append(svg("line", { class: i === 0 ? "p-axis" : "p-grid", x1: left, x2: W - right, y1: y(value), y2: y(value) }),
        svg("text", { x: left - 8, y: y(value) + 4, "text-anchor": "end" }, `${Math.round(value)} m`));
    }
    const step = [15, 30, 60, 120, 180, 240, 360].find((s) => total / s <= 7) || 360;
    for (let m = 0; m <= total + 0.1; m += step) {       // opisy czasu na osi poziomej
      chart.append(svg("text", { x: x(m), y: H - 10, "text-anchor": m === 0 ? "start" : "middle" }, m === 0 ? "start" : fmtMinutes(m)));
    }

    const points = stops.map((s) => [x(s.cumulative_minutes), y(s.elevation)]);
    const line = points.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)} ${py.toFixed(1)}`).join(" ");
    const base = y(lo);
    chart.append(svg("path", { d: `${line} L${points[points.length - 1][0].toFixed(1)} ${base} L${points[0][0].toFixed(1)} ${base} Z`, fill: `url(#${gid})` }),
      svg("path", { class: "p-line", d: line }));

    // etykiety: pierwszy, ostatni, najwyższy punkt, potem kolejne, o ile jest miejsce
    const peak = elevations.indexOf(Math.max(...elevations));
    const order = [0, stops.length - 1, peak, ...stops.map((_, i) => i).sort((a, b) => elevations[b] - elevations[a])];
    const placed = [];
    for (const i of order) {
      if (placed.includes(i) || placed.some((j) => Math.abs(points[i][0] - points[j][0]) < 92)) continue;
      placed.push(i);
    }
    stops.forEach((s, i) => {
      const [px, py] = points[i];
      const dot = svg("circle", { class: "p-dot" + (s.safe ? " p-dot-safe" : ""), cx: px, cy: py, r: 6 },
        svg("title", {}, `${s.name}, ${s.elevation} m n.p.m., po ${fmtMinutes(s.cumulative_minutes)}`));
      chart.append(dot);
      if (placed.includes(i)) {
        const anchor = px < left + 40 ? "start" : px > W - right - 40 ? "end" : "middle";
        const below = py < top + 6;
        chart.append(svg("text", { class: "p-label", x: px, y: below ? py + 22 : py - 11, "text-anchor": anchor }, shorten(s.name)));
      }
    });
    return el("figure", { class: "profile-fig" }, chart,
      el("figcaption", {}, caption || "Profil wysokości między kolejnymi punktami trasy (oś pozioma: czas marszu)."));
  }

  // ============================ składniki wyników ============================
  function timeline(stops) {
    const list = el("ol", { class: "timeline" });
    stops.forEach((s, i) => {
      if (i > 0) {
        const diff = s.elevation - stops[i - 1].elevation;
        const arrow = diff > 15 ? "↗" : diff < -15 ? "↘" : "→";
        list.append(el("li", { class: "tl-leg" }, el("span", {}, `${arrow} ${fmtMinutes(s.leg_minutes)}`)));
      }
      const cls = "tl-stop" + (i === 0 ? " is-start" : "") + (i === stops.length - 1 ? " is-end" : "");
      list.append(el("li", { class: cls },
        el("span", { class: "tl-marker", "aria-hidden": "true" }, KIND_ICON[s.kind] || "📍"),
        el("div", {},
          el("div", { class: "tl-name" }, s.name),
          el("div", { class: "tl-meta" }, `${s.range} · ${s.elevation} m n.p.m. · ${s.kind_label}`)),
        el("span", { class: "tl-total" }, i === 0 ? "start" : `po ${fmtMinutes(s.cumulative_minutes)}`)));
    });
    return list;
  }

  const tipsList = (tips) => el("ul", { class: "tips" }, tips.map((t) => el("li", {}, t)));
  const stat = (value, label) => el("div", { class: "stat" }, el("strong", {}, value), el("span", {}, label));

  // =========================== wybór miejsca (combobox) ===========================
  let places = [];            // wszystkie miejsca z API
  const keyOf = new Map();    // id -> znormalizowana nazwa + pasmo do wyszukiwania

  function createPicker(mount, { label, placeholder, onChange }) {
    const id = `picker-${++uid}`;
    let pool = places, selected = null, active = -1, shown = [];

    const input = el("input", { id, type: "text", role: "combobox", autocomplete: "off", spellcheck: "false",
      placeholder, "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": `${id}-list` });
    const clear = el("button", { class: "picker-clear", type: "button", "aria-label": "Wyczyść wybór", hidden: true }, "×");
    const list = el("ul", { class: "picker-list", id: `${id}-list`, role: "listbox", "aria-label": label, hidden: true });
    const chosen = el("div", { class: "picker-chosen", hidden: true });
    mount.replaceChildren(el("div", { class: "picker" },
      el("label", { class: "picker-label", for: id }, label),
      el("div", { class: "picker-box" }, el("span", { "aria-hidden": "true" }, "🔎"), input, clear),
      list, chosen));

    // Ocena dopasowania słowa zapytania do słów: 0 = początek słowa, 1 = fragment słowa,
    // 2 = początek słowa po odcięciu końcówki odmiany ("Śnieżce" ~ "Śnieżka"), null = brak.
    function tokenScore(token, words) {
      let best = null;
      const stem = token.length >= 5 ? token.slice(0, -2) : null;
      for (const word of words) {
        const score = word.startsWith(token) ? 0 : word.includes(token) ? 1 : stem && word.startsWith(stem) ? 2 : null;
        if (score !== null && (best === null || score < best)) best = score;
      }
      return best;
    }

    // Nazwa miejsca liczy się bardziej niż nazwa pasma (kara 10 za dopasowanie tylko po paśmie),
    // a trafienie w pierwsze słowo nazwy dostaje niewielki bonus.
    function placeScore(place, tokens) {
      const nameWords = normalize(place.name).split(" ");
      const rangeWords = normalize(place.range).split(" ");
      let total = 0;
      for (const token of tokens) {
        const inName = tokenScore(token, nameWords);
        if (inName !== null) {
          total += inName - (tokenScore(token, nameWords.slice(0, 1)) !== null ? 0.5 : 0);
          continue;
        }
        const inRange = tokenScore(token, rangeWords);
        if (inRange === null) return null;
        total += 10 + inRange;
      }
      return total;
    }

    function search(query) {
      const tokens = normalize(query).split(" ").filter(Boolean);
      if (!tokens.length) return pool;
      const scored = [];
      for (const place of pool) {
        const score = placeScore(place, tokens);
        if (score !== null) scored.push([score, place]);
      }
      return scored
        .sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length || a[1].name.localeCompare(b[1].name, "pl"))
        .map(([, place]) => place);
    }

    function render() {
      const query = input.value;
      const useGroups = !normalize(query);
      const results = selected && query === selected.name ? pool : search(query);
      shown = results.slice(0, useGroups || results === pool ? 400 : 40);
      list.replaceChildren();
      if (!shown.length) list.append(el("li", { class: "picker-empty", role: "presentation" }, "Brak pasujących miejsc. Spróbuj innej nazwy."));
      let group = null;
      shown.forEach((p, i) => {
        if ((useGroups || results === pool) && p.range !== group) {
          group = p.range;
          list.append(el("li", { class: "picker-group", role: "presentation" }, group));
        }
        list.append(el("li", { class: "picker-option", id: `${id}-o${i}`, role: "option", "aria-selected": String(i === active),
          onMousedown: (e) => { e.preventDefault(); choose(p); } },
          el("span", { class: "picker-option-icon", "aria-hidden": "true" }, KIND_ICON[p.kind]),
          el("span", { class: "picker-option-main" },
            el("span", { class: "picker-option-name" }, p.name),
            el("span", { class: "picker-option-meta" }, `${p.range} · ${p.elevation} m · ${p.kind_label}`))));
      });
      if (active >= 0) input.setAttribute("aria-activedescendant", `${id}-o${active}`);
      else input.removeAttribute("aria-activedescendant");
    }

    function open() {
      if (!list.hidden) return;
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      render();
    }
    function close() {
      list.hidden = true;
      active = -1;
      input.setAttribute("aria-expanded", "false");
    }
    function move(delta) {
      if (list.hidden) open();
      if (!shown.length) return;
      active = (active + delta + shown.length) % shown.length;
      render();
      const node = $(`#${id}-o${active}`, list);
      if (node) node.scrollIntoView({ block: "nearest" });
    }

    function choose(place) {
      selected = place;
      input.value = place.name;
      clear.hidden = false;
      chosen.hidden = false;
      chosen.replaceChildren(
        el("span", { class: "picker-chosen-icon", "aria-hidden": "true" }, KIND_ICON[place.kind]),
        el("div", {}, el("div", { class: "picker-chosen-name" }, place.name),
          el("div", { class: "picker-chosen-meta" }, `${place.range} · ${place.elevation} m n.p.m. · ${place.kind_label}`)));
      close();
      onChange(place);
    }
    function reset(notify = true) {
      const had = selected !== null;
      selected = null;
      input.value = "";
      clear.hidden = true;
      chosen.hidden = true;
      chosen.replaceChildren();
      if (!list.hidden) render();
      if (had && notify) onChange(null);
    }

    input.addEventListener("focus", open);
    input.addEventListener("click", open);
    input.addEventListener("blur", close);
    input.addEventListener("input", () => {
      if (selected) { selected = null; chosen.hidden = true; clear.hidden = !input.value; onChange(null); }
      clear.hidden = !input.value;
      active = -1;
      open();
      render();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
      else if (e.key === "Enter") {
        if (!list.hidden && shown.length) {
          e.preventDefault();
          choose(shown[active >= 0 ? active : 0]);
        }
      } else if (e.key === "Escape") close();
    });
    clear.addEventListener("click", () => { reset(); input.focus(); });

    return {
      get value() { return selected; },
      set(place) { place ? choose(place) : reset(); },
      restrictTo(rangeName) {
        pool = rangeName ? places.filter((p) => p.range === rangeName) : places;
        if (selected && rangeName && selected.range !== rangeName) reset();
        else if (!list.hidden) render();
      },
      reset,
    };
  }

  // ================================ suwaki ================================
  function bindSlider(input, output, format, note) {
    const update = () => {
      const value = Number(input.value);
      const pct = ((value - input.min) / (input.max - input.min)) * 100;
      input.style.setProperty("--fill", `${pct}%`);
      output.textContent = format(value);
      if (note) note(value);
      input.dispatchEvent(new CustomEvent("recheck"));
    };
    input.addEventListener("input", update);
    update();
    return update;
  }

  const lengthBand = (hours) => (hours <= 3 ? "krótka trasa" : hours <= 7 ? "średnia trasa" : "długa trasa");
  const GRADIENT = [[0, [47, 109, 240]], [.25, [56, 169, 245]], [.42, [111, 224, 180]], [.6, [246, 224, 75]], [.8, [251, 154, 60]], [1, [234, 59, 46]]];
  function temperatureColor(fraction) {
    for (let i = 1; i < GRADIENT.length; i++) {
      if (fraction <= GRADIENT[i][0]) {
        const [f0, c0] = GRADIENT[i - 1], [f1, c1] = GRADIENT[i];
        const t = (fraction - f0) / (f1 - f0);
        return `rgb(${c0.map((c, k) => Math.round(c + (c1[k] - c) * t)).join(",")})`;
      }
    }
    return "rgb(234,59,46)";
  }
  function temperatureNote(value) {
    if (value < 5) return "🥶 zimno";
    if (value <= 15) return "🙂 umiarkowanie";
    return "🥵 ciepło";
  }

  // ================================ widoki ================================
  const state = { incident: null, season: null, via: [] };
  let crisisPicker, planStart, planFinish, planVia;

  // ---------- KRYZYS ----------
  function setupCrisis(meta) {
    $("#sos-numbers").replaceChildren(...meta.emergency.map((e) => el("div", { class: "sos-card" },
      el("a", { class: "sos-number", href: `tel:${e.tel}` }, e.number),
      el("span", { class: "sos-label" }, e.label),
      el("span", { class: "sos-desc" }, e.description),
      el("div", { class: "sos-actions" },
        el("a", { class: "btn btn-ghost", href: `tel:${e.tel}` }, "📞 Zadzwoń"),
        el("button", { class: "btn btn-ghost", type: "button", onClick: () => copyNumber(e.number) }, "📋 Kopiuj")))));

    const grid = $("#incident-grid");
    grid.replaceChildren(...meta.incidents.map((i) => el("button", {
      class: "choice", type: "button", role: "radio", "aria-checked": "false", dataset: { id: i.id },
      onClick: () => {
        state.incident = state.incident === i.id ? null : i.id;           // ponowne kliknięcie odznacza
        $$(".choice", grid).forEach((b) => b.setAttribute("aria-checked", String(b.dataset.id === state.incident)));
      },
    }, el("span", { class: "choice-icon", "aria-hidden": "true" }, i.icon),
      el("span", { class: "choice-title" }, i.label), el("span", { class: "choice-hint" }, i.hint))));

    const go = $("#crisis-go");
    crisisPicker = createPicker($("#crisis-place"), {
      label: "Miejsce, w którym jesteś", placeholder: "Wpisz nazwę, np. Śnieżka, Murowaniec, Karpacz…",
      onChange: () => go.dispatchEvent(new CustomEvent("recheck")),
    });
    go.addEventListener("recheck", () => { if (!go.classList.contains("is-loading")) go.disabled = !crisisPicker.value; });
    go.addEventListener("click", () => withLoading(go, async () => {
      const slot = $("#crisis-result");
      try {
        const data = await api("/api/crisis", { start: crisisPicker.value.id, incident: state.incident });
        showResult(slot, renderCrisis(data));
      } catch (e) { showResult(slot, errorCard(e)); }
    }));
  }

  async function copyNumber(number) {
    try { await navigator.clipboard.writeText(number); toast(`Skopiowano numer ${number}`); }
    catch (e) { toast("Nie udało się skopiować. Przepisz numer ręcznie."); }
  }

  function renderCrisis(data) {
    const box = el("div", { class: "result" });
    if (!data.found) {
      box.append(el("div", { class: "notice notice-danger", role: "alert" },
        el("span", { class: "notice-icon", "aria-hidden": "true" }, "⚠️"),
        el("div", {}, el("p", {}, el("strong", {}, `Brak trasy z miejsca „${data.start.name}” do bezpiecznego miejsca. `),
          "Możliwe, że szlaki są zamknięte albo w pobliżu nie ma schroniska. Zadzwoń po pomoc i podaj, gdzie jesteś."))));
    } else {
      const dest = data.destination;
      box.append(el("div", { class: "result-head" },
        el("span", { class: "result-head-icon", "aria-hidden": "true" }, data.already_safe ? "✅" : KIND_ICON[dest.kind]),
        el("div", { class: "result-head-text" },
          el("div", { class: "result-eyebrow" }, data.already_safe ? "Jesteś już w bezpiecznym miejscu" : "Najbliższe bezpieczne miejsce"),
          el("div", { class: "result-name" }, dest.name),
          el("div", { class: "result-sub" }, `${dest.range} · ${dest.elevation} m n.p.m. · ${dest.kind_label}`)),
        data.already_safe ? null : el("div", { class: "time-badge" }, el("strong", {}, fmtMinutes(data.total_minutes)), el("span", {}, "czas marszu"))));
    }
    if (data.walk_warning) {
      box.append(el("div", { class: "notice notice-danger", role: "note" },
        el("span", { class: "notice-icon", "aria-hidden": "true" }, "🚑"), el("p", {}, data.walk_warning)));
    }
    if (data.found && !data.already_safe) {
      const chart = profileChart(data.stops);
      box.append(el("div", { class: "card" }, el("h3", {}, "🥾 Trasa do schronienia"), timeline(data.stops),
        el("div", { class: "stats", style: "margin-top:16px" },
          stat(fmtMinutes(data.total_minutes), "łączny czas"), stat(String(data.stops.length), "punktów"),
          stat(`${data.ascent} m`, "podejścia"), stat(`${data.descent} m`, "zejścia"))));
      if (chart) box.append(el("div", { class: "card" }, el("h3", {}, "⛰️ Profil wysokości"), chart));
    }
    box.append(el("div", { class: "card" },
      el("h3", {}, `${data.incident ? data.incident.icon : "ℹ️"} ${data.incident ? "Co robić: " + data.incident.label.toLowerCase() : "Ogólne wskazówki"}`),
      tipsList(data.tips),
      el("p", { class: "tips-note" }, "To ogólne wskazówki. Nie zastępują szkolenia ani poleceń ratowników.")));
    return box;
  }

  // ---------- TRASA ----------
  const PLAN_CHIPS = [2, 4, 6, 8, 10];
  function setupPlan(meta) {
    const go = $("#plan-go"), loop = $("#plan-loop"), time = $("#plan-time");
    $("#plan-via-max").textContent = meta.limits.max_via;

    planStart = createPicker($("#plan-start"), {
      label: "Skąd wyruszasz?", placeholder: "Wpisz nazwę lub wybierz z listy pasm…",
      onChange: (place) => {
        const range = place ? place.range : null;
        planFinish.restrictTo(range);
        planVia.restrictTo(range);
        state.via = state.via.filter((p) => !range || p.range === range);
        renderVia();
        go.dispatchEvent(new CustomEvent("recheck"));
      },
    });
    planFinish = createPicker($("#plan-finish"), {
      label: "Meta trasy", placeholder: "Wpisz nazwę mety…", onChange: () => go.dispatchEvent(new CustomEvent("recheck")),
    });
    planVia = createPicker($("#plan-via-picker"), {
      label: "Dodaj punkt obowiązkowy", placeholder: "Wpisz nazwę punktu…",
      onChange: (place) => {
        if (!place) return;
        const dup = state.via.some((p) => p.id === place.id) || (planStart.value && planStart.value.id === place.id);
        if (dup) toast("Ten punkt już jest na trasie.");
        else if (state.via.length >= meta.limits.max_via) toast(`Najwyżej ${meta.limits.max_via} punktów obowiązkowych.`);
        else { state.via.push(place); renderVia(); }
        planVia.reset(false);
      },
    });

    loop.addEventListener("change", () => {
      $("#plan-finish-wrap").hidden = loop.checked;
      go.dispatchEvent(new CustomEvent("recheck"));
    });

    const noteFor = (h) => { $("#plan-time-note").textContent = lengthBand(h); chips.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.h) === h))); };
    const chips = PLAN_CHIPS.map((h) => el("button", { type: "button", dataset: { h }, "aria-pressed": "false",
      onClick: () => { time.value = h; time.dispatchEvent(new Event("input")); } }, `${h} h`));
    $("#plan-time-chips").replaceChildren(...chips);
    bindSlider(time, $("#plan-time-out"), fmtHours, noteFor);

    go.addEventListener("recheck", () => {
      if (go.classList.contains("is-loading")) return;
      go.disabled = !(planStart.value && (loop.checked || planFinish.value));
    });
    go.addEventListener("click", () => withLoading(go, async () => {
      const slot = $("#plan-result");
      try {
        const data = await api("/api/plan", {
          start: planStart.value.id,
          finish: loop.checked ? null : planFinish.value.id,
          minutes: Math.round(Number(time.value) * 60),
          via: state.via.map((p) => p.id),
          max_results: 5,
        });
        showResult(slot, renderPlan(data));
      } catch (e) { showResult(slot, errorCard(e)); }
    }));
  }

  function renderVia() {
    const list = $("#plan-via-list");
    list.replaceChildren(...state.via.map((p) => el("li", {}, p.name,
      el("button", { type: "button", "aria-label": `Usuń punkt ${p.name}`,
        onClick: () => { state.via = state.via.filter((v) => v.id !== p.id); renderVia(); } }, "×"))));
  }

  function renderPlan(data) {
    const box = el("div", { class: "result" });
    const whereText = data.is_loop ? `pętle z „${data.start.name}”` : `trasy z „${data.start.name}” do „${data.finish.name}”`;
    const viaText = data.via.length ? ` przez: ${data.via.map((p) => p.name).join(", ")}` : "";

    if (!data.routes.length) {
      const hint = data.shortest_minutes !== null
        ? `Najkrótsza taka trasa trwa ${fmtMinutes(data.shortest_minutes)}. Zwiększ limit czasu co najmniej do tej wartości.`
        : (data.is_loop
          ? "Z tego punktu nie da się ułożyć pętli bez powtarzania miejsc (np. szlak jest odnogą bez zamknięcia w pętlę). Spróbuj wybrać metę w innym miejscu."
          : "Między tymi miejscami nie ma połączenia szlakami w danych albo trasa musiałaby powtarzać miejsca.");
      box.append(el("div", { class: "card empty" }, el("div", { class: "empty-icon", "aria-hidden": "true" }, "🧭"),
        el("h3", {}, `Nie znaleziono tras w limicie ${fmtMinutes(data.limit_minutes)}`),
        el("p", {}, `Szukano: ${whereText}${viaText}.`), el("p", {}, hint),
        data.shortest_minutes !== null && data.shortest_minutes <= 12 * 60
          ? el("div", { class: "actions" }, el("button", { class: "btn btn-primary", type: "button",
            onClick: () => { const t = $("#plan-time"); t.value = Math.ceil((data.shortest_minutes / 60) * 4) / 4; t.dispatchEvent(new Event("input")); $("#plan-go").click(); } },
            `Ustaw czas na ${fmtMinutes(Math.ceil(data.shortest_minutes / 15) * 15)} i szukaj`)) : null));
      return box;
    }

    const shown = data.routes.length;
    box.append(el("div", { class: "results-title" }, el("h2", {}, `Znaleziono ${data.found_total} ${pluralRoute(data.found_total)}`),
      el("span", {}, shown < data.found_total ? `Pokazuję ${shown} najlepszych (najpełniej wykorzystują Twój czas)` : "od najdłuższej, czyli najpełniej wykorzystującej Twój czas")));
    if (!data.complete) {
      box.append(el("div", { class: "notice" }, el("span", { class: "notice-icon", "aria-hidden": "true" }, "ℹ️"),
        el("p", {}, "Przeszukiwanie przerwano po osiągnięciu limitu kroków, więc mogą istnieć lepsze trasy.")));
    }
    data.routes.forEach((route, i) => box.append(routeCard(route, i, data)));
    return box;
  }

  const pluralRoute = (n) => (n === 1 ? "trasę" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "trasy" : "tras");

  function routeCard(route, index, data) {
    const pct = Math.round((route.minutes / data.limit_minutes) * 100);
    const chips = el("div", { class: "path-chips" });
    route.stops.forEach((s, i) => {
      if (i) chips.append(el("span", { class: "arrow", "aria-hidden": "true" }, "→"));
      chips.append(el("span", { class: "pc" + (s.safe ? " pc-safe" : "") }, `${s.safe ? KIND_ICON[s.kind] + " " : ""}${s.name}`));
    });
    const chart = profileChart(route.stops);
    return el("article", { class: "card route-card", style: `--i:${index}` },
      el("div", { class: "route-head" },
        el("span", { class: "rank" + (index === 0 ? " rank-best" : ""), "aria-label": `Trasa numer ${index + 1}` }, String(index + 1)),
        el("span", { class: "route-time" }, fmtMinutes(route.minutes)),
        el("span", { class: "route-badges" },
          index === 0 ? el("span", { class: "badge" }, "najpełniej wykorzystuje czas") : null,
          el("span", { class: "badge" }, route.is_loop ? "pętla" : "trasa do mety"))),
      el("div", { class: "usage", role: "img", "aria-label": `${pct}% limitu czasu` }, el("span", { style: `width:${clamp(pct, 2, 100)}%` })),
      chips,
      el("div", { class: "stats" }, stat(fmtMinutes(route.minutes), `${pct}% limitu`), stat(String(route.num_places), "miejsc"),
        stat(`${route.ascent} m`, "podejścia"), stat(`${route.descent} m`, "zejścia")),
      chart,
      el("details", { class: "fold" }, el("summary", {}, "Etapy trasy z czasem"), timeline(route.stops)),
      el("div", { class: "route-actions" },
        el("button", { class: "btn btn-ghost", type: "button", onClick: () => packForRoute(route.minutes) }, "🎒 Dobierz plecak na tę trasę")));
  }

  function packForRoute(minutes) {
    const hours = clamp(Math.round((minutes / 60) * 2) / 2, 0.5, 14);
    const slider = $("#pack-hours");
    slider.value = hours;
    slider.dispatchEvent(new Event("input"));
    location.hash = "#/plecak";
    toast(`Ustawiono długość trasy: ${fmtHours(hours)}. Dobierz resztę warunków.`);
  }

  // ---------- PLECAK ----------
  const ITEM_EMOJI = {
    apteczka: "⛑️", mapa: "🗺️", czolowka: "🔦", folia_nrc: "✨", woda_1l: "💧", woda_dodatkowa: "🚰",
    kurtka_przeciwdeszczowa: "🧥", spodnie_przeciwdeszczowe: "👖", polar: "🧶", kurtka_puchowa: "🧥",
    czapka_rekawiczki: "🧤", czapka_z_daszkiem: "🧢", krem_z_filtrem: "🧴", okulary_sloneczne: "🕶️",
    raki: "⛓️", kijki: "📏", koszulka_zapasowa: "👕", skarpety_zapasowe: "🧦", jedzenie: "🥪", termos: "☕",
    powerbank: "🔋", gwizdek: "📣", elektrolity: "💊", pokrowiec_plecaka: "☂️", aparat: "📷", ksiazka: "📖",
    plastry_pecherze: "🩹", baterie_zapasowe: "🔋",
  };

  function setupPack(meta) {
    const go = $("#pack-go");
    const grid = $("#season-grid");
    const month = new Date().getMonth();                        // 0 = styczeń; domyślna pora roku z kalendarza
    const current = month <= 1 || month === 11 ? "zima" : month <= 4 ? "wiosna" : month <= 7 ? "lato" : "jesien";
    state.season = current;
    grid.replaceChildren(...meta.seasons.map((s) => el("button", {
      class: "choice", type: "button", role: "radio", "aria-checked": String(s.id === current), dataset: { id: s.id },
      onClick: () => {
        state.season = s.id;
        $$(".choice", grid).forEach((b) => b.setAttribute("aria-checked", String(b.dataset.id === s.id)));
        go.dispatchEvent(new CustomEvent("recheck"));
      },
    }, el("span", { class: "choice-icon", "aria-hidden": "true" }, s.icon),
      el("span", { class: "choice-title" }, s.label), el("span", { class: "choice-hint" }, s.hint))));

    const temp = $("#pack-temp");
    bindSlider(temp, $("#pack-temp-out"), (v) => `${v < 0 ? "−" + Math.abs(v) : v} °C`, (v) => {
      $("#pack-temp-note").textContent = temperatureNote(v);
      temp.style.setProperty("--temp-thumb", temperatureColor((v - temp.min) / (temp.max - temp.min)));
    });
    bindSlider($("#pack-hours"), $("#pack-hours-out"), fmtHours, (h) => { $("#pack-hours-note").textContent = lengthBand(h); });
    bindSlider($("#pack-limit"), $("#pack-limit-out"), (v) => `${fmtNumber(v, 1)} kg`);

    go.addEventListener("recheck", () => { if (!go.classList.contains("is-loading")) go.disabled = !state.season; });
    go.dispatchEvent(new CustomEvent("recheck"));
    go.addEventListener("click", () => withLoading(go, async () => {
      const slot = $("#pack-result");
      try {
        const data = await api("/api/pack", {
          season: state.season, hours: Number($("#pack-hours").value),
          temperature: Number(temp.value), limit_kg: Number($("#pack-limit").value),
        });
        showResult(slot, renderPack(data));
      } catch (e) {
        const extra = e.details && e.details.min_limit_kg
          ? el("div", { class: "actions" }, el("button", { class: "btn btn-ghost", type: "button", onClick: () => {
            const l = $("#pack-limit"); l.value = Math.min(Number(l.max), Math.ceil(e.details.min_limit_kg * 2) / 2); l.dispatchEvent(new Event("input")); $("#pack-go").click();
          } }, `Ustaw limit ${fmtNumber(Math.ceil(e.details.min_limit_kg * 2) / 2, 1)} kg`)) : null;
        showResult(slot, errorCard(e, extra));
      }
    }));
  }

  function renderPack(data) {
    const all = [...data.mandatory, ...data.chosen];
    const maxUtility = Math.max(1, ...all.map((i) => i.utility));
    const p = data.profile;
    const box = el("div", { class: "result" });

    box.append(el("div", { class: "result-head" },
      el("span", { class: "result-head-icon", "aria-hidden": "true" }, "🎒"),
      el("div", { class: "result-head-text" },
        el("div", { class: "result-eyebrow" }, "Twój zestaw"),
        el("div", { class: "result-name" }, `${all.length} ${all.length === 1 ? "przedmiot" : all.length % 10 >= 2 && all.length % 10 <= 4 && (all.length % 100 < 10 || all.length % 100 >= 20) ? "przedmioty" : "przedmiotów"}, ${fmtWeight(data.total_weight_g)}`),
        el("div", { class: "result-sub" }, `Limit plecaka: ${fmtWeight(data.limit_g)}`)),
      el("div", { class: "time-badge" }, el("strong", {}, `${data.used_percent}%`), el("span", {}, "wykorzystanego limitu"))));

    // wskaźnik wagi + kafelki
    const C = 2 * Math.PI * 70;
    const arc = svg("circle", { class: "g-fg", cx: 85, cy: 85, r: 70,
      "stroke-dasharray": C.toFixed(1), "stroke-dashoffset": C.toFixed(1) });
    requestAnimationFrame(() => requestAnimationFrame(() => arc.setAttribute("stroke-dashoffset", (C * (1 - clamp(data.used_percent, 0, 100) / 100)).toFixed(1))));
    box.append(el("div", { class: "card" }, el("div", { class: "pack-summary" },
      el("div", { class: "gauge", role: "img", "aria-label": `Wykorzystano ${data.used_percent}% limitu wagi` },
        svg("svg", { viewBox: "0 0 170 170" }, svg("circle", { class: "g-bg", cx: 85, cy: 85, r: 70 }), arc),
        el("div", { class: "gauge-center" }, el("strong", {}, `${data.used_percent}%`), el("span", {}, "limitu wagi"))),
      el("div", { class: "stat-grid" },
        el("div", { class: "cond-line" },
          el("span", { class: "badge" }, `${p.season_label}`), el("span", { class: "badge" }, `${fmtNumber(p.celsius)} °C: ${p.temperature_label}`),
          el("span", { class: "badge" }, `${fmtHours(p.hours)}: ${p.length_label} trasa`)),
        stat(fmtWeight(data.total_weight_g), "waga zestawu"), stat(fmtWeight(data.limit_g - data.total_weight_g), "zostało miejsca"),
        stat(`${data.total_utility}`, "punktów przydatności")))));

    let order = 0;
    const itemCard = (item, extra) => el("div", { class: "item" + (item.critical ? " item-critical" : "") + (extra ? " item-left" : ""), style: `--i:${order++}` },
      el("span", { class: "item-emoji", "aria-hidden": "true" }, ITEM_EMOJI[item.id] || "🎒"),
      el("div", {}, el("div", { class: "item-name" }, item.name),
        el("div", { class: "item-meta" }, fmtWeight(item.weight_g),
          item.critical ? el("span", { class: "item-tag" }, "obowiązkowe") : null,
          extra ? el("span", { class: "reason" }, item.reason === "useless" ? "niepotrzebne w tych warunkach" : "nie zmieściło się") : null)),
      extra ? null : el("div", { class: "item-bar", role: "img", "aria-label": `Przydatność ${item.utility} pkt` }, el("span", { style: `width:${Math.round((item.utility / maxUtility) * 100)}%` })));

    box.append(el("div", { class: "card" }, el("h3", {}, "🛡️ Obowiązkowe (zawsze w plecaku)"),
      el("div", { class: "item-grid" }, data.mandatory.map((i) => itemCard(i)))));
    box.append(el("div", { class: "card" }, el("h3", {}, "✅ Dobrane dodatkowo (od najbardziej przydatnych)"),
      data.chosen.length ? el("div", { class: "item-grid" }, data.chosen.map((i) => itemCard(i)))
        : el("p", { class: "hint" }, "Limit wagi mieści tylko przedmioty obowiązkowe. Zwiększ pojemność plecaka, żeby dodać więcej.")));
    if (data.left_out.length) {
      box.append(el("div", { class: "card" }, el("details", { class: "fold", style: "margin:0;border:0;padding:0" },
        el("summary", {}, `Pominięte (${data.left_out.length})`),
        el("div", { class: "item-grid" }, data.left_out.map((i) => itemCard(i, true))))));
    }
    return box;
  }

  // ================================ router ================================
  const ROUTES = { "": "home", kryzys: "crisis", trasa: "plan", plecak: "pack" };
  function show() {
    const name = ROUTES[location.hash.replace(/^#\/?/, "")] || "home";
    document.body.dataset.view = name;
    $$(".view").forEach((v) => { v.hidden = v.id !== `view-${name}`; });
    const view = $(`#view-${name}`);
    $("#page-title").textContent = view.dataset.title;
    $("#page-lead").textContent = view.dataset.lead;
    document.title = (name === "home" ? "" : `${view.dataset.title} · `) + "Górski Nawigator";
    $$(".tabs a").forEach((a) => (a.dataset.nav === name ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    view.style.animation = "none"; void view.offsetWidth; view.style.animation = "";
    window.scrollTo(0, 0);
  }

  // ================================ start ================================
  async function init() {
    registerOfflineSupport();
    setupInstallButton();
    window.addEventListener("hashchange", show);
    show();
    try {
      const meta = await api("/api/meta");
      places = meta.places;
      places.forEach((p) => keyOf.set(p.id, normalize(`${p.name} ${p.range}`)));
      setupCrisis(meta);
      setupPlan(meta);
      setupPack(meta);
    } catch (e) {
      const banner = el("div", { class: "notice notice-danger", role: "alert" },
        el("span", { class: "notice-icon", "aria-hidden": "true" }, "⚠️"), el("p", {}, e.message));
      $("#main").prepend(banner);
    }
  }
  init();
})();

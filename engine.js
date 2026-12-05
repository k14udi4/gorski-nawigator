/* Górski Nawigator: silnik offline (przeniesienie logiki z Pythona do JavaScriptu).

   Ten plik liczy dokładnie to samo co moduły Pythona (gorski/dijkstra.py, planner.py, packing.py,
   service.py), na tych samych danych (bundle.js generowany z data/*.json), dzięki czemu aplikacja
   działa w telefonie bez internetu i bez serwera. Zgodność z Pythonem pilnują testy, które
   porównują wyniki tysięcy zapytań (tests/test_js_engine.py). Przy zmianie algorytmu w Pythonie
   trzeba odpowiednio zmienić tutaj, inaczej test się nie powiedzie.

   Interfejs: GorskiEngine.handle(metoda, ścieżka, dane) -> { status, data }, taki sam jak API
   serwera Pythona (GET /api/meta, POST /api/crisis, /api/plan, /api/pack). */
(function (root, factory) {
  "use strict";
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  root.GorskiEngine = exported;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  // =============================== narzędzia ===============================
  const POLISH = { "ą": "a", "ć": "c", "ę": "e", "ł": "l", "ń": "n", "ó": "o", "ś": "s", "ź": "z", "ż": "z" };
  const normalize = (text) => String(text).toLowerCase().replace(/[ąćęłńóśźż]/g, (c) => POLISH[c])
    .split(/\s+/).filter(Boolean).join(" ");

  /** Zaokrąglanie jak `round()` w Pythonie: przy dokładnie .5 do liczby parzystej. */
  function pyRound(x) {
    const f = Math.floor(x);
    const d = x - f;
    if (d < 0.5) return f;
    if (d > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
  }

  /** Formatowanie jak f"{x:g}" w Pythonie (6 cyfr znaczących, bez zbędnych zer). */
  function fmtG(x) {
    if (x === 0) return "0";
    const exp = Math.floor(Math.log10(Math.abs(x)));
    if (exp < -4 || exp >= 6) {
      const [mantissa, e] = x.toExponential(5).split("e");
      const digits = e.slice(1).padStart(2, "0");
      return `${mantissa.replace(/\.?0+$/, "")}e${e[0]}${digits}`;
    }
    return String(Number(x.toPrecision(6)));
  }

  /** Porównanie jak krotek w Pythonie: liczby, napisy i tablice (leksykograficznie). */
  function compare(a, b) {
    if (Array.isArray(a)) {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) {
        const c = compare(a[i], b[i]);
        if (c) return c;
      }
      return a.length - b.length;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  class ServiceError extends Error {
    constructor(message, details) {
      super(message);
      this.details = details || {};
    }
  }

  // ================================ kopiec min ================================
  /** Kolejka priorytetowa jak gorski/heap.py: wpis (priorytet, numer kolejny, element). */
  class MinHeap {
    constructor() { this.data = []; this.counter = 0; }
    get size() { return this.data.length; }
    isEmpty() { return this.data.length === 0; }
    static less(a, b) { return compare(a[0], b[0]) < 0 || (compare(a[0], b[0]) === 0 && a[1] < b[1]); }
    push(priority, item) {
      this.data.push([priority, this.counter++, item]);
      let i = this.data.length - 1;
      const d = this.data;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (MinHeap.less(d[i], d[parent])) { [d[i], d[parent]] = [d[parent], d[i]]; i = parent; } else break;
      }
    }
    peek() {
      if (!this.data.length) throw new Error("peek z pustego kopca");
      return [this.data[0][0], this.data[0][2]];
    }
    pop() {
      if (!this.data.length) throw new Error("pop z pustego kopca");
      const d = this.data;
      const top = d[0];
      const last = d.pop();
      if (d.length) {
        d[0] = last;
        let i = 0;
        const n = d.length;
        for (;;) {
          const left = 2 * i + 1, right = left + 1;
          let smallest = i;
          if (left < n && MinHeap.less(d[left], d[smallest])) smallest = left;
          if (right < n && MinHeap.less(d[right], d[smallest])) smallest = right;
          if (smallest === i) break;
          [d[i], d[smallest]] = [d[smallest], d[i]];
          i = smallest;
        }
      }
      return [top[0], top[2]];
    }
  }

  // ================================== graf ==================================
  /** Graf skierowany; kolejność krawędzi taka sama jak w Pythonie (z pakietu danych). */
  class Graph {
    constructor(nodes, adjacency) {
      this.nodes = new Map(nodes.map((n) => [n.id, n]));
      this.adj = new Map();
      for (const n of nodes) this.adj.set(n.id, (adjacency[n.id] || []).map(([t, w]) => [t, w]));
    }
    getNode(id) {
      const node = this.nodes.get(id);
      if (!node) throw new ServiceError(`Nieznany wierzchołek: '${id}'`);
      return node;
    }
    has(id) { return typeof id === "string" && this.nodes.has(id); }
    neighbors(id) { return this.adj.get(id) || []; }
    getEdge(a, b) {
      for (const [t, w] of this.neighbors(a)) if (t === b) return w;
      return null;
    }
    /** Graf z odwróconymi krawędziami: Dijkstra z celu daje czasy DO celu. */
    reversed() {
      const rev = Object.create(Graph.prototype);
      rev.nodes = this.nodes;
      rev.adj = new Map([...this.nodes.keys()].map((id) => [id, []]));
      for (const [source, edges] of this.adj) for (const [target, time] of edges) rev.adj.get(target).push([source, time]);
      return rev;
    }
  }

  // =============================== Dijkstra ===============================
  function dijkstra(graph, source, isGoal) {
    graph.getNode(source);
    const best = new Map([[source, 0]]);
    const prev = new Map();
    const settled = new Map();
    const heap = new MinHeap();
    heap.push(0, source);
    while (!heap.isEmpty()) {
      const [d, u] = heap.pop();
      if (settled.has(u)) continue;                       // nieaktualny wpis (leniwe usuwanie)
      settled.set(u, d);
      if (isGoal && isGoal(graph.getNode(u))) return { source, dist: settled, prev, goal: u };
      for (const [v, w] of graph.neighbors(u)) {
        if (settled.has(v)) continue;
        const candidate = d + w;
        if (candidate < (best.has(v) ? best.get(v) : Infinity)) {
          best.set(v, candidate);
          prev.set(v, u);
          heap.push(candidate, v);
        }
      }
    }
    return { source, dist: settled, prev, goal: null };
  }

  function pathTo(result, target) {
    if (!result.dist.has(target)) return null;
    const path = [target];
    while (path[path.length - 1] !== result.source) path.push(result.prev.get(path[path.length - 1]));
    return path.reverse();
  }

  // ============================ planowanie tras ============================
  const rankKey = (route, prefer) => (prefer === "longest"
    ? [route.totalTime, route.numVertices, route.path]
    : [-route.totalTime, route.numVertices, route.path]);

  function makeRoute(path, totalTime) {
    return { path, totalTime, numVertices: new Set(path).size, isLoop: path.length > 1 && path[0] === path[path.length - 1] };
  }

  /** Backtracking z przycinaniem: ta sama kolejność przeszukiwania co w gorski/planner.py. */
  function planRoutes(graph, startId, maxMinutes, required, opts) {
    const o = Object.assign({ finishId: null, maxResults: 10, prefer: "longest", allowOutAndBack: true,
      pruneReturn: true, pruneRequired: true, maxSteps: 1000000 }, opts || {});
    graph.getNode(startId);
    const targetId = o.finishId === null ? startId : o.finishId;
    graph.getNode(targetId);
    const isLoop = targetId === startId;
    const limit = maxMinutes;

    const requiredIds = [];
    for (const id of required || []) {
      graph.getNode(id);
      if (id !== startId && id !== targetId && !requiredIds.includes(id)) requiredIds.push(id);
    }
    const requiredSet = new Set(requiredIds);
    const nRequired = requiredIds.length;
    const emptyResult = () => ({ start: startId, maxMinutes: limit, required: requiredIds, routes: [], complete: true,
      stats: { expanded: 0, prunedTime: 0, prunedReturn: 0, prunedRequired: 0, loopsFound: 0 }, finish: targetId });

    let toTarget = new Map();
    const toRequired = new Map();
    if (o.pruneReturn || o.pruneRequired) {
      const reverse = graph.reversed();
      toTarget = dijkstra(reverse, targetId).dist;
      if (!isLoop) {                                       // czy da się w ogóle dojść do mety w limicie?
        const direct = toTarget.get(startId);
        if (direct === undefined || direct > limit) return emptyResult();
      }
      if (o.pruneRequired) {
        for (const r of requiredIds) toRequired.set(r, dijkstra(reverse, r).dist);
        for (const r of requiredIds) {
          const there = toRequired.get(r).get(startId);
          const onward = toTarget.get(r);
          if (there === undefined || onward === undefined || there + onward > limit) return emptyResult();
        }
      }
    }

    const best = new MinHeap();                            // najlepsze N tras (na wierzchu najgorsza)
    const offer = (route) => {
      const key = rankKey(route, o.prefer);
      if (best.size < o.maxResults) best.push(key, route);
      else if (compare(key, best.peek()[0]) > 0) { best.pop(); best.push(key, route); }
    };

    let expanded = 0, prunedTime = 0, prunedReturn = 0, prunedRequired = 0, loopsFound = 0;
    let complete = true;
    const path = [startId];
    const onPath = new Set([startId]);
    const elapsed = [0];
    let visitedRequired = 0;
    const stack = [{ edges: graph.neighbors(startId), i: 0 }];

    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.i >= top.edges.length) {                     // wszystkie krawędzie sprawdzone: cofamy się
        stack.pop();
        const node = path.pop();
        onPath.delete(node);
        elapsed.pop();
        if (requiredSet.has(node)) visitedRequired -= 1;
        continue;
      }
      const [v, w] = top.edges[top.i++];
      const t = elapsed[elapsed.length - 1] + w;

      if (v === targetId) {                                // meta (przy pętli: zamknięcie pętli w starcie)
        if (t <= limit && visitedRequired === nRequired && (!isLoop || o.allowOutAndBack || path.length > 2)) {
          loopsFound += 1;
          offer(makeRoute([...path, targetId], t));
        }
        continue;
      }
      if (onPath.has(v)) continue;                         // wierzchołki pośrednie się nie powtarzają

      if (t > limit) { prunedTime += 1; continue; }        // przycięcie 1: czas
      if (o.pruneReturn) {                                 // przycięcie 2: czas bieżący + najkrótszy powrót
        const back = toTarget.get(v);
        if (back === undefined || t + back > limit) { prunedReturn += 1; continue; }
      }
      if (o.pruneRequired) {                               // przycięcie 3: zdążymy odwiedzić obowiązkowe?
        let doomed = false;
        for (const r of requiredIds) {
          if (r === v || onPath.has(r)) continue;
          const dToR = toRequired.get(r).get(v);
          const dBack = toTarget.get(r);
          if (dToR === undefined || dBack === undefined || t + dToR + dBack > limit) { doomed = true; break; }
        }
        if (doomed) { prunedRequired += 1; continue; }
      }

      if (o.maxSteps !== null && expanded >= o.maxSteps) { complete = false; break; }
      expanded += 1;
      path.push(v);
      onPath.add(v);
      elapsed.push(t);
      if (requiredSet.has(v)) visitedRequired += 1;
      stack.push({ edges: graph.neighbors(v), i: 0 });
    }

    const routes = [];
    while (!best.isEmpty()) routes.push(best.pop()[1]);
    routes.reverse();                                      // z kopca wychodzą od najgorszej
    return { start: startId, maxMinutes: limit, required: requiredIds, routes, complete,
      stats: { expanded, prunedTime, prunedReturn, prunedRequired, loopsFound }, finish: targetId };
  }

  // ================================ plecak ================================
  /** Problem plecakowy 0/1, programowanie dynamiczne bottom-up (jak gorski/packing.py). */
  function knapsack(weights, values, capacity) {
    const n = weights.length;
    const rows = [];
    for (let i = 0; i <= n; i++) rows.push(new Float64Array(capacity + 1));
    for (let i = 1; i <= n; i++) {
      const weight = weights[i - 1], value = values[i - 1];
      const prev = rows[i - 1], cur = rows[i];
      for (let c = 0; c <= capacity; c++) {
        let bestValue = prev[c];                           // bez przedmiotu i
        if (weight <= c) {
          const withItem = prev[c - weight] + value;       // z przedmiotem i
          if (withItem > bestValue) bestValue = withItem;
        }
        cur[c] = bestValue;
      }
    }
    const chosen = [];
    let c = capacity;
    for (let i = n; i > 0; i--) {
      if (rows[i][c] !== rows[i - 1][c]) { chosen.push(i - 1); c -= weights[i - 1]; }
    }
    chosen.reverse();
    return { value: rows[n][capacity], chosen };
  }

  function lengthBand(minutes) { return minutes <= 180 ? "krotka" : minutes <= 420 ? "srednia" : "dluga"; }
  function temperatureBand(celsius) { return celsius < 5 ? "zimno" : celsius <= 15 ? "umiarkowanie" : "cieplo"; }

  function itemUtility(item, profile) {
    const pick = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : 1.0);
    const coefficient = pick(item.season, profile.season) * pick(item.length, profile.length) * pick(item.temperature, profile.temperature);
    return pyRound(item.base_utility * coefficient * 10);
  }

  // =========================== warstwa usług (jak service.py) ===========================
  function createEngine(bundle) {
    const graph = new Graph(bundle.nodes, bundle.adjacency);
    const lim = bundle.limits;
    const MAX_MINUTES = lim.max_minutes, MAX_WEIGHT_G = lim.max_weight_g;
    const incidentsById = new Map(bundle.incidents.map((i) => [i.id, i]));
    const categoryIds = new Set(bundle.categories.map((c) => c.id));
    const seasonIds = new Set(bundle.seasons.map((s) => s.id));
    const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
    const isNull = (x) => x === null || x === undefined;
    const place = (id) => ({ ...graph.getNode(id) });

    function requirePlace(id, what) {
      if (!graph.has(id)) throw new ServiceError(`Nie znam miejsca: ${what}. Wybierz je z listy.`);
      return id;
    }
    function number(value, name, low, high, lowOpen) {
      if (typeof value !== "number" || Number.isNaN(value)) throw new ServiceError(`${name}: oczekiwano liczby.`);
      const tooLow = lowOpen ? value <= low : value < low;
      if (tooLow || value > high) throw new ServiceError(`${name}: wartość spoza dozwolonego zakresu.`);
      return value;
    }
    function stopsOf(path) {
      const stops = [];
      let cumulative = 0, ascent = 0, descent = 0, previous = null;
      for (const id of path) {
        const p = place(id);
        let leg = 0;
        if (previous !== null) {
          leg = graph.getEdge(previous.id, id);
          const diff = p.elevation - previous.elevation;
          ascent += Math.max(diff, 0);
          descent += Math.max(-diff, 0);
        }
        cumulative += leg;
        stops.push({ ...p, leg_minutes: leg, cumulative_minutes: cumulative });
        previous = p;
      }
      return { stops, ascent, descent };
    }
    function importance(utility) { return utility >= 100 ? 4 : utility >= 60 ? 3 : utility >= 30 ? 2 : 1; }

    function crisis(startId, incidentId) {
      startId = requirePlace(startId, "miejsce, w którym jesteś");
      let incident = null;
      if (!(isNull(incidentId) || incidentId === "")) {
        incident = typeof incidentId === "string" ? incidentsById.get(incidentId) || null : null;
        if (incident === null) throw new ServiceError("Nieznany rodzaj zdarzenia.");
      }
      const result = dijkstra(graph, startId, (node) => node.safe);
      const found = result.goal !== null;
      const path = found ? pathTo(result, result.goal) : [];
      const built = found ? stopsOf(path) : { stops: [], ascent: 0, descent: 0 };
      return {
        found,
        start: place(startId),
        destination: found ? place(result.goal) : null,
        total_minutes: found ? result.dist.get(result.goal) : null,
        already_safe: found && path.length === 1,
        stops: built.stops,
        ascent: built.ascent,
        descent: built.descent,
        incident: incident ? { id: incident.id, label: incident.label, icon: incident.icon } : null,
        tips: incident ? incident.tips : bundle.general_tips,
        walk_warning: incident ? incident.walk_warning : null,
        emergency: bundle.emergency,
      };
    }

    function plan(startId, finishId, minutes, viaIds, maxResults, prefer) {
      startId = requirePlace(startId, "punkt startu");
      finishId = isNull(finishId) || finishId === "" ? startId : requirePlace(finishId, "meta");
      minutes = number(minutes, "Czas", 0, MAX_MINUTES, true);
      if (isNull(viaIds) || viaIds === "") viaIds = [];
      if (!Array.isArray(viaIds) || viaIds.length > lim.max_via) {
        throw new ServiceError(`Punktów obowiązkowych może być najwyżej ${lim.max_via}.`);
      }
      const via = [];
      for (let v of viaIds) {
        v = requirePlace(v, "punkt obowiązkowy");
        if (!via.includes(v) && v !== startId && v !== finishId) via.push(v);
      }
      if (typeof maxResults !== "number" || !Number.isInteger(maxResults) || maxResults < 1 || maxResults > lim.max_routes) {
        throw new ServiceError(`Liczba tras musi być od 1 do ${lim.max_routes}.`);
      }
      if (prefer !== "longest" && prefer !== "shortest") {
        throw new ServiceError("Kolejność tras: wybierz najdłuższe lub najkrótsze.");
      }
      const ranges = [...new Set([startId, finishId, ...via].map((id) => graph.getNode(id).range))];
      if (ranges.length > 1) {
        throw new ServiceError("Wybrane miejsca leżą w różnych pasmach (" + ranges.map((r) => r || "?").sort().join(", ")
          + "), a w danych nie ma szlaków łączących pasma. Wybierz miejsca z jednego pasma.");
      }

      const result = planRoutes(graph, startId, minutes, via, { finishId, maxResults, prefer });
      const routes = result.routes.map((route) => {
        const built = stopsOf(route.path);
        return { minutes: route.totalTime, num_places: route.numVertices, is_loop: route.isLoop,
          stops: built.stops, ascent: built.ascent, descent: built.descent };
      });
      let shortestMinutes = null;
      if (!routes.length) {                                // podpowiedź: ile czasu trzeba w ogóle
        const hint = planRoutes(graph, startId, MAX_MINUTES, via, { finishId, maxResults: 1, prefer: "shortest" });
        if (hint.routes.length) shortestMinutes = hint.routes[0].totalTime;
      }
      return {
        start: place(startId),
        finish: place(finishId),
        is_loop: finishId === startId,
        limit_minutes: minutes,
        via: via.map(place),
        complete: result.complete,
        prefer,
        found_total: result.stats.loopsFound,
        routes,
        shortest_minutes: shortestMinutes,
      };
    }

    function packItems(season, hours, temperature, limitKg) {
      if (typeof season !== "string") throw new ServiceError("Wybierz porę roku.");
      const seasonId = normalize(season);
      if (!seasonIds.has(seasonId)) throw new ServiceError("Nieznana pora roku.");
      hours = number(hours, "Długość trasy", 0, MAX_MINUTES / 60, true);
      temperature = number(temperature, "Temperatura", lim.temperature[0], lim.temperature[1], false);
      limitKg = number(limitKg, "Limit wagi plecaka", 0, MAX_WEIGHT_G / 1000, true);
      const limitG = pyRound(limitKg * 1000);

      const items = bundle.items;
      if (!items.length) throw new ServiceError("Brak tabeli przedmiotów do plecaka.");
      const mandatoryWeight = items.filter((i) => i.critical).reduce((sum, i) => sum + i.weight, 0);
      if (limitG < mandatoryWeight) {
        throw new ServiceError(`Limit ${fmtG(limitKg)} kg nie mieści przedmiotów obowiązkowych `
          + `(${(mandatoryWeight / 1000).toFixed(2)} kg). Zwiększ pojemność plecaka.`,
        { min_limit_kg: mandatoryWeight / 1000 });
      }

      const profile = { season: seasonId, length: lengthBand(hours * 60), temperature: temperatureBand(temperature) };
      const mandatory = items.filter((i) => i.critical);
      const optional = items.filter((i) => !i.critical);
      const remaining = limitG - mandatoryWeight;
      // Pojemność większa niż suma wag przedmiotów niczego nie zmienia, a tablica DP rośnie z pojemnością.
      const capacity = Math.min(remaining, optional.reduce((sum, i) => sum + i.weight, 0));
      const { chosen: indices } = knapsack(optional.map((i) => i.weight), optional.map((i) => itemUtility(i, profile)), capacity);
      const chosenSet = new Set(indices);
      const chosenItems = indices.map((k) => optional[k]);
      const leftOutItems = optional.filter((_, k) => !chosenSet.has(k));

      const itemDict = (item) => {
        const utility = itemUtility(item, profile);
        const level = importance(utility);
        return { id: item.id, name: item.name, weight_g: item.weight, utility, critical: item.critical,
          category: categoryIds.has(item.category) ? item.category : "other",
          importance: level, importance_label: bundle.importance_labels[String(level)] };
      };
      const byUtilityThenName = (a, b) => (b.utility - a.utility) || compareStrings(a.name, b.name);
      const chosen = chosenItems.map(itemDict).sort(byUtilityThenName);
      const leftOut = leftOutItems.map(itemDict).sort(byUtilityThenName);
      for (const entry of leftOut) entry.reason = entry.utility === 0 ? "useless" : "no_room";

      const mandatoryDicts = mandatory.map(itemDict);
      const packed = [...mandatoryDicts, ...chosen];
      const groups = [];
      for (const category of bundle.categories) {
        const members = packed.filter((i) => i.category === category.id).sort((a, b) =>
          (a.critical === b.critical ? 0 : a.critical ? -1 : 1) || (b.importance - a.importance)
          || (b.utility - a.utility) || compareStrings(a.name, b.name));
        if (members.length) {
          groups.push({ ...category, count: members.length, weight_g: members.reduce((s, i) => s + i.weight_g, 0), items: members });
        }
      }
      const totalWeight = packed.reduce((s, i) => s + i.weight_g, 0);
      const seasonInfo = bundle.seasons.find((s) => s.id === seasonId);
      return {
        profile: {
          season: seasonId, season_label: seasonInfo.label,
          length: profile.length, length_label: bundle.labels.length[profile.length],
          temperature: profile.temperature, temperature_label: bundle.labels.temperature[profile.temperature],
          hours, celsius: temperature,
        },
        limit_g: limitG,
        total_weight_g: totalWeight,
        used_percent: limitG ? pyRound((100 * totalWeight) / limitG) : 0,
        total_utility: packed.reduce((s, i) => s + i.utility, 0),
        mandatory: mandatoryDicts,
        chosen,
        groups,
        left_out: leftOut,
      };
    }

    function post(path, body) {
      const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
      const get = (key, fallback) => (has(key) ? body[key] : fallback);
      if (path === "/api/crisis") return crisis(get("start", null), get("incident", null));
      if (path === "/api/plan") {
        const via = get("via", null);
        return plan(get("start", null), get("finish", null), get("minutes", null), via ? via : [],
          get("max_results", 5), get("prefer", "longest"));
      }
      return packItems(get("season", null), get("hours", null), get("temperature", null), get("limit_kg", null));
    }

    /** Odpowiednik Api.handle z serwera Pythona: (metoda, ścieżka, dane) -> { status, data }. */
    function handle(method, path, body) {
      try {
        if (method === "GET" && path === "/api/meta") return { status: 200, data: bundle.meta };
        if (method === "POST" && (path === "/api/crisis" || path === "/api/plan" || path === "/api/pack")) {
          if (!isObject(body)) throw new ServiceError("Oczekiwano obiektu JSON.");
          return { status: 200, data: post(path, body) };
        }
        if (path.startsWith("/api/")) return { status: 404, data: { error: "Nieznany adres API." } };
        return { status: 404, data: { error: "Nie znaleziono." } };
      } catch (e) {
        if (e instanceof ServiceError) return { status: 400, data: { error: e.message, details: e.details } };
        throw e;
      }
    }

    return { handle, version: bundle.version, graph };
  }

  const engine = { createEngine, ServiceError, MinHeap, Graph, dijkstra, planRoutes, knapsack, pyRound, normalize, fmtG };
  if (typeof GORSKI_BUNDLE !== "undefined") {
    const instance = createEngine(GORSKI_BUNDLE);
    engine.handle = instance.handle;
    engine.version = instance.version;
  }
  return engine;
});

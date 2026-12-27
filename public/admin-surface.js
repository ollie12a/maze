// The surface map and editor on the admin page. Uses $() and call() from admin.html.
(() => {
  const DIRS = { n: [0, 1, "s"], e: [1, 0, "w"], s: [0, -1, "n"], w: [-1, 0, "e"] };
  const NAMES = { n: "North", e: "East", s: "South", w: "West" };
  const CHOICES = { open: "Open grass", trees: "Trees", sea: "Large sea", cliff: "Cliff", house: "Houses" };
  const COLORS = { trees: "#1f5c2e", sea: "#0b5fa5", cliff: "#6f665c", house: "#c0392b" };
  let squares = {}, springs = {}, stairs = [], chosen = null, size = 28, centred = false;
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const shape = (tag, attrs) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

  const msg = el("p", { className: "error" }), editor = el("div", { className: "room", hidden: true });
  const view = el("div", { style: "overflow:auto;max-height:65vh;border:2px solid var(--line)" });
  const zoomIn = el("button", { type: "button", textContent: "Zoom in", onclick: () => zoom(8) });
  const zoomOut = el("button", { type: "button", textContent: "Zoom out", onclick: () => zoom(-8) });
  const refresh = el("button", { type: "button", textContent: "Refresh", onclick: () => load() });
  const section = el("section", {}, el("h2", { textContent: "Surface map" }),
    el("p", { className: "muted", textContent: "Click any square to edit it. North is up. Light green is open grass, darker green has been built on, blue is sea yellow dots are staircases and red circles are springs. The position matches the label shown in the game." }),
    el("div", { className: "row" }, zoomIn, zoomOut, refresh), view, msg, editor);
  $("list").before(section);
  $("list").before(el("h2", { textContent: "Dungeon rooms" }));

  const seaCells = () => { // the same flooding rule as the game
    const wet = new Set();
    for (const k in squares) {
      const [x, y] = k.split(",").map(Number);
      for (const d in DIRS) {
        if (squares[k][d] !== "sea") continue;
        const [dx, dy] = DIRS[d];
        for (let out = 1; out <= 10; out++) for (let across = -4; across <= 5; across++) {
          const c = (x + dx * out + dy * across) + "," + (y + dy * out + dx * across);
          if (!squares[c]) wet.add(c);
        }
      }
    }
    for (const r of stairs) wet.delete(r.x + "," + r.y);
    return wet;
  };
  const sideAt = (x, y, d) => {
    const [dx, dy, back] = DIRS[d];
    return (squares[x + "," + y] || {})[d] || (squares[(x + dx) + "," + (y + dy)] || {})[back] || "open";
  };

  let bounds;
  function draw() {
    const wet = seaCells();
    const points = [[0, 0], ...[...Object.keys(squares), ...Object.keys(springs), ...wet].map(k => k.split(",").map(Number)), ...stairs.map(r => [r.x, r.y])];
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    bounds = { x0: Math.min(...xs) - 3, x1: Math.max(...xs) + 3, y0: Math.min(...ys) - 3, y1: Math.max(...ys) + 3 };
    const w = bounds.x1 - bounds.x0 + 1, h = bounds.y1 - bounds.y0 + 1;
    const svg = shape("svg", { width: w * size, height: h * size, viewBox: `0 0 ${w * 10} ${h * 10}`, style: "display:block;cursor:pointer" });
    const lines = [];
    for (let x = bounds.x0; x <= bounds.x1; x++) for (let y = bounds.y0; y <= bounds.y1; y++) {
      const px = (x - bounds.x0) * 10, py = (bounds.y1 - y) * 10, k = x + "," + y;
      const cell = shape("rect", { x: px, y: py, width: 10, height: 10, fill: wet.has(k) ? "#1e8fd5" : squares[k] ? "#3f9e2f" : "#8fdc6a", stroke: "rgba(0,0,0,.15)", "stroke-width": 0.3 });
      const title = shape("title", {}); title.textContent = `(${x}, ${y})`; cell.append(title);
      cell.onclick = () => { chosen = [x, y]; draw(); edit(); };
      svg.append(cell);
      for (const [d, a] of [["n", [px, py, px + 10, py]], ["e", [px + 10, py, px + 10, py + 10]]]) {
        const kind = sideAt(x, y, d);
        if (kind !== "open") lines.push(shape("line", { x1: a[0], y1: a[1], x2: a[2], y2: a[3], stroke: COLORS[kind], "stroke-width": 2, "pointer-events": "none" }));
      }
    }
    svg.append(...lines);
    for (const r of stairs) svg.append(shape("circle", { cx: (r.x - bounds.x0) * 10 + 5, cy: (bounds.y1 - r.y) * 10 + 5, r: 2.5, fill: "#f0c040", stroke: "#333", "stroke-width": 0.8, "pointer-events": "none" }));
    for (const k in springs) {
      const [x, y] = k.split(",").map(Number);
      svg.append(shape("circle", { cx: (x - bounds.x0) * 10 + 5, cy: (bounds.y1 - y) * 10 + 5, r: 3.2, fill: "#e8483f", stroke: "#fff", "stroke-width": 1, "pointer-events": "none" }));
    }
    if (chosen) svg.append(shape("rect", { x: (chosen[0] - bounds.x0) * 10, y: (bounds.y1 - chosen[1]) * 10, width: 10, height: 10, fill: "none", stroke: "#fff", "stroke-width": 1.5, "pointer-events": "none" }));
    const left = view.scrollLeft, top = view.scrollTop;
    view.replaceChildren(svg);
    view.scrollLeft = left; view.scrollTop = top;
    if (!centred) { centred = true; view.scrollLeft = (chosen ? 0 : -bounds.x0) * size - view.clientWidth / 2; view.scrollTop = bounds.y1 * size - view.clientHeight / 2; }
  }
  function zoom(by) { size = Math.max(12, Math.min(60, size + by)); centred = false; draw(); }

  async function save(method, sides, names) {
    msg.textContent = "";
    const [x, y] = chosen;
    const { res, data } = await call(method, "/api/admin/surface", { x, y, sides, ...names });
    if (!res.ok) { msg.textContent = data.error || "Couldn't save."; return; }
    squares = data.squares; draw(); edit();
  }
  // which shore squares' sea sides flood this square
  function seaSources(x, y) {
    if (!seaCells().has(x + "," + y)) return [];
    const found = [];
    for (const k in squares) {
      const [sx, sy] = k.split(",").map(Number);
      for (const d in DIRS) {
        const [dx, dy] = DIRS[d], out = (x - sx) * dx + (y - sy) * dy, across = (x - sx) * dy + (y - sy) * dx;
        if (squares[k][d] === "sea" && out >= 1 && out <= 10 && across >= -4 && across <= 5) found.push({ x: sx, y: sy, d });
      }
    }
    return found;
  }
  async function drain(sources) {
    msg.textContent = "";
    for (const { x, y, d } of sources) {
      const sides = Object.fromEntries(Object.keys(DIRS).map(s => [s, sideAt(x, y, s)]));
      sides[d] = "open";
      const { res, data } = await call("PUT", "/api/admin/surface", { x, y, sides });
      if (!res.ok) { msg.textContent = data.error || "Couldn't drain the sea."; break; }
      squares = data.squares;
    }
    draw(); edit();
  }
  function edit() {
    const [x, y] = chosen, picks = {};
    const grid = el("div", { className: "styles" });
    for (const d in DIRS) {
      const select = el("select", {}, ...Object.entries(CHOICES).map(([value, text]) => el("option", { value, textContent: text })));
      select.value = sideAt(x, y, d); picks[d] = select;
      grid.append(el("div", {}, el("label", { textContent: NAMES[d] }), select));
    }
    const village = el("input", { type: "text", maxLength: 40, value: squares[x + "," + y]?.village || "" });
    const seaName = el("input", { type: "text", maxLength: 40, value: squares[x + "," + y]?.seaName || "" });
    grid.append(el("div", {}, el("label", { textContent: "Village name" }), village), el("div", {}, el("label", { textContent: "Sea name" }), seaName));
    const ok = el("button", { type: "button", className: "primary", textContent: "Save square",
      onclick: () => save("PUT", Object.fromEntries(Object.entries(picks).map(([d, s]) => [d, s.value])), { village: village.value, seaName: seaName.value }) });
    const reset = el("button", { type: "button", className: "danger", textContent: "Reset to open grass",
      onclick: () => { if (confirm("Remove everything on all four sides of this square?")) save("DELETE"); } });
    editor.hidden = false;
    editor.replaceChildren(el("h3", { textContent: `Square (${x}, ${y})` }), grid, el("div", { className: "row" }, ok, reset));
    if (springs[x + "," + y]) editor.append(el("p", { textContent: "There is a spring here." }),
      el("button", { type: "button", className: "danger", textContent: "Remove spring", onclick: async () => {
        msg.textContent = "";
        const { res, data } = await call("POST", "/api/admin/sky/cloud", { x, y, action: "nospring" });
        if (!res.ok) { msg.textContent = data.error || "Couldn't remove the spring."; return; }
        springs = data.springs; draw(); edit();
      } }));
    const sources = seaSources(x, y);
    if (sources.length) { // a sea square has nothing of its own: offer to remove the sea that covers it
      const from = sources.map(s => `the ${NAMES[s.d].toLowerCase()} side of (${s.x}, ${s.y})`).join(" and ");
      editor.replaceChildren(el("h3", { textContent: `Square (${x}, ${y}): sea` }),
        el("p", { textContent: `This water comes from ${from}. Draining removes the whole of that sea, not just this square.` }),
        el("div", { className: "row" }, el("button", { type: "button", className: "danger", textContent: "Drain this sea", onclick: () => drain(sources) })));
    }
  }

  async function load() {
    msg.textContent = "";
    try {
      const [a, b, c] = await Promise.all(["/api/surface", "/api/staircases", "/api/sky"].map(async u => { const r = await fetch(u); if (!r.ok) throw 0; return r.json(); }));
      squares = a.squares; stairs = b.rooms; springs = c.springs; draw();
    } catch { msg.textContent = "Couldn't load the surface."; }
  }
  // load the map once the password has been accepted
  new MutationObserver(() => { if (!$("panel").hidden) { centred = false; load(); } }).observe($("panel"), { attributes: true, attributeFilter: ["hidden"] });
})();

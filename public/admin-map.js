// The dungeon map on the admin page. Uses $, rooms, call(), load(), limits, editCard() and act() from admin.html.
(() => {
  const STEP = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] };
  const shape = (tag, attrs) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const SIDES = { wall: "Wall", door: "Door", open: "Open path (unbuilt)" };
  let chosen = null, spot = null, size = 36, centred = false, bounds;
  const view = el("div", { style: "overflow:auto;max-height:65vh;border:2px solid var(--line);background:#23292b" });
  const panel = el("div");
  const zoom = by => { size = Math.max(16, Math.min(72, size + by)); centred = false; draw_(); };
  const button = (textContent, onclick, className = "") => el("button", { type: "button", textContent, onclick, className });
  $("list").before(el("section", {}, el("h2", { textContent: "Dungeon map" }),
    el("p", { className: "muted", textContent: "Click a room to edit it, or any empty square to build there. Blue rooms are only reached from the surface; red rooms can't be reached yet and need a staircase. North is up. Lines are doors, dashed amber stubs are unbuilt paths, yellow dots are staircases and the green square is the entrance." }),
    el("div", { className: "row" }, button("Zoom in", () => zoom(8)), button("Zoom out", () => zoom(-8))), view, panel));

  const at_ = (x, y) => rooms.find(r => r.x === x && r.y === y);
  // Choosers for the four sides of a square, for building a room or changing its doors
  function sidesForm(x, y, room) {
    const picks = {}, grid = el("div", { className: "styles" }), msg = el("div", { className: "error" });
    let doored = false;
    for (const [d, [dx, dy]] of Object.entries(STEP)) {
      const n = at_(x + dx, y + dy), values = n ? ["wall", "door"] : ["wall", "open"];
      const select = el("select", {}, ...values.map(v => el("option", { value: v, textContent: SIDES[v] })));
      const exit = room && room.exits[d];
      select.value = !room ? (n && !doored ? "door" : "wall") : exit === null ? (n ? "wall" : "open") : exit ? "door" : "wall";
      if (n) doored = true;
      picks[d] = select;
      grid.append(el("div", {}, el("label", { textContent: d[0].toUpperCase() + d.slice(1) + (n ? ` (${n.name})` : "") }), select));
    }
    const name = el("input", { type: "text", maxLength: limits.name }), desc = el("textarea", { maxLength: limits.description });
    const save = button(room ? "Save doors and walls" : "Build room", async () => {
      msg.textContent = "";
      const { res, data } = await call("PUT", "/api/admin/dungeon", { x, y, name: name.value, description: desc.value,
        sides: Object.fromEntries(Object.entries(picks).map(([d, s]) => [d, s.value])) });
      if (!res.ok) { msg.textContent = data.error || "Couldn't save."; return; }
      chosen = data.id; spot = null; load();
    }, "primary");
    const fields = room ? [] : [el("label", { textContent: "Name" }), name, el("label", { textContent: "Description (optional)" }), desc];
    return [...fields, grid, msg, el("div", { className: "row" }, save)];
  }
  function card() { // the chosen room, or a form for the chosen empty square
    const r = rooms.find(r => r.id === chosen);
    if (!r && spot) {
      const [x, y] = spot;
      return panel.replaceChildren(el("div", { className: "room" }, el("h3", { textContent: `Empty square (${x}, ${y})` }),
        ...sidesForm(x, y),
        el("p", { className: "muted", textContent: "For a room on its own, set every side to Wall or Open path. After building, press Edit and put a spiral staircase in the middle so players can get there from the surface." })));
    }
    if (!r) return panel.replaceChildren();
    const box = el("div", { className: "room" });
    const actions = el("div", { className: "actions" }, button("Edit", () => { editCard(r, box); [...box.querySelectorAll("button")].find(b => b.textContent === "Cancel")?.addEventListener("click", card); }), button("Clear name and picture", () => act(r, "clear")));
    if (!r.isStart) actions.append(button("Delete room", () => act(r, "delete"), "danger"));
    box.append(el("h3", { textContent: r.name }),
      el("div", { className: "meta", textContent: `(${r.x}, ${r.y})` + (r.isStart ? " (entrance)" : "") + (r.style.run ? " · part of a corridor" : "") + ({ stairs: " · reached from the surface", none: " · can't be reached yet: add a staircase" }[r.reach] || "") }),
      el("p", { textContent: r.description }), actions, ...sidesForm(r.x, r.y, r));
    panel.replaceChildren(box);
  }
  function draw_() {
    if (!rooms.length) return;
    const xs = rooms.map(r => r.x), ys = rooms.map(r => r.y);
    bounds = { x0: Math.min(...xs) - 8, x1: Math.max(...xs) + 8, y0: Math.min(...ys) - 8, y1: Math.max(...ys) + 8 };
    const w = bounds.x1 - bounds.x0 + 1, h = bounds.y1 - bounds.y0 + 1;
    const svg = shape("svg", { width: w * size, height: h * size, viewBox: `0 0 ${w * 10} ${h * 10}`, style: "display:block" });
    const at = r => [(r.x - bounds.x0) * 10 + 5, (bounds.y1 - r.y) * 10 + 5];
    const byId = Object.fromEntries(rooms.map(r => [r.id, r]));
    for (const r of rooms) {
      const [cx, cy] = at(r);
      for (const [d, target] of Object.entries(r.exits || {})) {
        const [dx, dy] = STEP[d], other = byId[target];
        const wide = other && r.style.run && other.style.run === r.style.run;
        svg.append(shape("line", { x1: cx, y1: cy, x2: cx + dx * 5, y2: cy - dy * 5,
          stroke: target ? "#cdbf9f" : "#e0a043", "stroke-width": wide ? 7 : 2.5, "stroke-dasharray": target ? "none" : "1.5 1" }));
      }
    }
    for (let x = bounds.x0; x <= bounds.x1; x++) for (let y = bounds.y0; y <= bounds.y1; y++) {
      if (at_(x, y)) continue;
      const [cx, cy] = at({ x, y }), here = spot && spot[0] === x && spot[1] === y;
      const cell = shape("rect", { x: cx - 5, y: cy - 5, width: 10, height: 10, fill: "transparent", stroke: here ? "#fff" : "rgba(255,255,255,.08)", "stroke-width": here ? 1 : 0.3, style: "cursor:pointer" });
      cell.onclick = () => { spot = [x, y]; chosen = null; draw_(); card(); };
      svg.prepend(cell);
    }
    for (const r of rooms) {
      const [cx, cy] = at(r);
      const g = shape("g", { style: "cursor:pointer" });
      const title = shape("title", {}); title.textContent = `${r.name} (${r.x}, ${r.y})`;
      g.append(title, shape("rect", { x: cx - 3.5, y: cy - 3.5, width: 7, height: 7, fill: r.isStart ? "#7fc96a" : { stairs: "#5dade2", none: "#e0584d" }[r.reach] || "#cdbf9f",
        stroke: r.id === chosen ? "#fff" : "#14181a", "stroke-width": r.id === chosen ? 1.5 : 0.6 }));
      if (r.style.feature === "staircase") g.append(shape("circle", { cx, cy, r: 1.8, fill: "#f0c040", stroke: "#333", "stroke-width": 0.5 }));
      g.onclick = () => { chosen = r.id; spot = null; draw_(); card(); };
      svg.append(g);
    }
    const left = view.scrollLeft, top = view.scrollTop;
    view.replaceChildren(svg);
    view.scrollLeft = left; view.scrollTop = top;
    if (!centred && view.clientWidth) { // start centred on the entrance
      centred = true;
      view.scrollLeft = -bounds.x0 * size - view.clientWidth / 2; view.scrollTop = bounds.y1 * size - view.clientHeight / 2;
    }
  }
  // the page rewrites the room count every time it reloads the rooms
  new MutationObserver(() => { draw_(); card(); }).observe($("stats"), { childList: true });
})();

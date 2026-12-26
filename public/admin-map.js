// The dungeon map on the admin page. Uses $, rooms, editCard() and act() from admin.html.
(() => {
  const STEP = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] };
  const shape = (tag, attrs) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  let chosen = null, size = 36, centred = false, bounds;
  const view = el("div", { style: "overflow:auto;max-height:65vh;border:2px solid var(--line);background:#23292b" });
  const panel = el("div");
  const zoom = by => { size = Math.max(16, Math.min(72, size + by)); centred = false; draw_(); };
  const button = (textContent, onclick, className = "") => el("button", { type: "button", textContent, onclick, className });
  $("list").before(el("section", {}, el("h2", { textContent: "Dungeon map" }),
    el("p", { className: "muted", textContent: "Click a room to edit it. North is up. Lines are doors, dashed amber stubs are unbuilt paths, yellow dots are staircases and the green square is the entrance." }),
    el("div", { className: "row" }, button("Zoom in", () => zoom(8)), button("Zoom out", () => zoom(-8))), view, panel));

  function card() { // the chosen room, with the same actions as the list
    const r = rooms.find(r => r.id === chosen);
    if (!r) return panel.replaceChildren();
    const box = el("div", { className: "room" });
    const actions = el("div", { className: "actions" }, button("Edit", () => { editCard(r, box); [...box.querySelectorAll("button")].find(b => b.textContent === "Cancel")?.addEventListener("click", card); }), button("Clear name and picture", () => act(r, "clear")));
    if (!r.isStart) actions.append(button("Delete room", () => act(r, "delete"), "danger"));
    box.append(el("h3", { textContent: r.name }),
      el("div", { className: "meta", textContent: `(${r.x}, ${r.y})` + (r.isStart ? " (entrance)" : "") + (r.style.run ? " · part of a corridor" : "") }),
      el("p", { textContent: r.description }), actions);
    panel.replaceChildren(box);
  }
  function draw_() {
    if (!rooms.length) return;
    const xs = rooms.map(r => r.x), ys = rooms.map(r => r.y);
    bounds = { x0: Math.min(...xs) - 1, x1: Math.max(...xs) + 1, y0: Math.min(...ys) - 1, y1: Math.max(...ys) + 1 };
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
    for (const r of rooms) {
      const [cx, cy] = at(r);
      const g = shape("g", { style: "cursor:pointer" });
      const title = shape("title", {}); title.textContent = `${r.name} (${r.x}, ${r.y})`;
      g.append(title, shape("rect", { x: cx - 3.5, y: cy - 3.5, width: 7, height: 7, fill: r.isStart ? "#7fc96a" : "#cdbf9f",
        stroke: r.id === chosen ? "#fff" : "#14181a", "stroke-width": r.id === chosen ? 1.5 : 0.6 }));
      if (r.style.feature === "staircase") g.append(shape("circle", { cx, cy, r: 1.8, fill: "#f0c040", stroke: "#333", "stroke-width": 0.5 }));
      g.onclick = () => { chosen = r.id; draw_(); card(); };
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

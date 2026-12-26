// The sky map on the admin page. Uses $() and call() from admin.html.
(() => {
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const shape = (tag, attrs) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  let sky = { clouds: {}, storms: {} }, picked = null;
  const info = el("p", { className: "muted" }), msg = el("p", { className: "error" });
  const view = el("div", { style: "overflow:auto;max-height:65vh;border:2px solid var(--line)" });
  const remove = el("button", { type: "button", className: "danger", textContent: "Remove this thundercloud", hidden: true, onclick: () => change("DELETE", picked) });
  $("list").before(el("section", {}, el("h2", { textContent: "Sky map" }),
    el("p", { className: "muted", textContent: "Click an empty square to add a thundercloud. To move one, click it and then click where it should go. White is a cloud, red has a parachute, orange lines are rainbows and dark grey is a thundercloud. North is up." }),
    el("div", { className: "row" }, el("button", { type: "button", textContent: "Refresh", onclick: () => load() }), remove), view, info, msg));

  function draw() {
    const points = [[-16, -16], [16, 16], ...[...Object.keys(sky.clouds), ...Object.keys(sky.storms)].map(k => k.split(",").map(Number))];
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const x0 = Math.min(...xs) - 2, x1 = Math.max(...xs) + 2, y0 = Math.min(...ys) - 2, y1 = Math.max(...ys) + 2;
    const w = (x1 - x0 + 1) * 10, h = (y1 - y0 + 1) * 10;
    const svg = shape("svg", { width: w * 2, height: h * 2, viewBox: `0 0 ${w} ${h}`, style: "display:block;cursor:pointer" }), lines = [], marks = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = x + "," + y, px = (x - x0) * 10, py = (y1 - y) * 10, cloud = sky.clouds[k];
      const cell = shape("rect", { x: px, y: py, width: 10, height: 10, fill: "#6fc3ff", stroke: picked === k ? "#000" : "rgba(0,0,0,.15)", "stroke-width": picked === k ? 1.5 : 0.3 });
      cell.onclick = () => click(x, y);
      const title = shape("title", {}); title.textContent = `(${x}, ${y})`; cell.append(title); svg.append(cell);
      if (cloud) for (const d of cloud.links) {
        const [dx, dy] = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] }[d];
        lines.push(shape("line", { x1: px + 5, y1: py + 5, x2: px + 5 + dx * 20, y2: py + 5 + dy * 20, stroke: "#f59a2c", "stroke-width": 2.5, "pointer-events": "none" }));
      }
      if (cloud || sky.storms[k]) marks.push(shape("circle", { cx: px + 5, cy: py + 5, r: 4, fill: !cloud ? "#444a58" : cloud.chute ? "#e8483f" : "#fff", "pointer-events": "none" }));
    }
    svg.append(...lines, ...marks);
    const left = view.scrollLeft, top = view.scrollTop, first = !view.firstChild;
    view.replaceChildren(svg);
    view.scrollLeft = first ? -x0 * 20 - view.clientWidth / 2 : left; view.scrollTop = first ? y1 * 20 - view.clientHeight / 2 : top;
    remove.hidden = !sky.storms[picked];
    info.textContent = sky.storms[picked] ? `Thundercloud at (${picked.replace(",", ", ")}) selected.` : "";
  }
  async function change(method, key, from) {
    msg.textContent = "";
    const [x, y] = key.split(",").map(Number);
    const { res, data } = await call(method, "/api/admin/sky", { x, y, from });
    if (!res.ok) { msg.textContent = data.error || "Couldn't save."; return; }
    sky = data; picked = null; draw();
  }
  function click(x, y) {
    const k = x + "," + y;
    msg.textContent = "";
    if (sky.storms[k]) { picked = picked === k ? null : k; draw(); }
    else change("PUT", k, picked || undefined);
  }
  async function load() {
    msg.textContent = "";
    try { const r = await fetch("/api/sky"); if (!r.ok) throw 0; sky = await r.json(); picked = null; draw(); }
    catch { msg.textContent = "Couldn't load the sky."; }
  }
  new MutationObserver(() => { if (!$("panel").hidden) load(); }).observe($("panel"), { attributes: true, attributeFilter: ["hidden"] });
})();

// The sky: clouds above the surface, joined by rainbows. Cloud (x, y) floats over surface square (x, y).
import { applySky, SUN } from "./outdoors.js";
import * as THREE from "three";

const CELL = 10, R = 5, SPEED = 4.5, DROP = 60;
const DIRS = { n: [0, 1], e: [1, 0], s: [0, -1], w: [-1, 0] };
// Lets the server know which clouds are yours, without any sign-in
export function builder() {
  let id = "";
  try { id = localStorage.getItem("maze-builder") || ""; } catch {}
  if (!id) {
    id = builder.id || (builder.id = Math.random().toString(36).slice(2) + Date.now().toString(36));
    try { localStorage.setItem("maze-builder", id); } catch {}
  }
  return id;
}
const rand = i => { const v = Math.sin(i * 127.1) * 43758.5453; return v - Math.floor(v); };

// ---- sounds, made in the browser ----
let ac = null, noise = null;
export function skySound(prefs) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return { note() {}, puff() {}, wind() {}, stop() {} };
  if (!ac) {
    ac = new AC(); noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  ac.resume();
  function puff(freq, dur, gain, type = "lowpass", loop = false) {
    const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), t = ac.currentTime;
    s.buffer = noise; s.loop = loop; f.type = type; f.frequency.value = freq; g.gain.value = prefs.sfx ? gain : 0;
    if (!loop) g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(ac.destination); s.start(t, Math.random());
    if (!loop) s.stop(t + dur);
    return { s, f, g };
  }
  let air = null;
  return {
    puff,
    note(from, to, dur, gain = 0.15, delay = 0) {
      if (!prefs.sfx) return;
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + delay;
      o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + dur);
      g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
    },
    wind(t) {
      air = air || puff(500, 0, 0, "bandpass", true);
      air.g.gain.value = prefs.sfx ? 0.12 + 0.07 * Math.sin(t * 0.6) : 0;
      air.f.frequency.value = 500 + 220 * Math.sin(t * 0.37);
    },
    stop() { if (air) air.s.stop(); },
  };
}

// The build menu under the view, laid out like the dungeon's: a compass whose buttons step through their choices.
// spots = { n, e, s, w, c }, each { choices: [[value, text]], value } or { locked: text }. The first choice means "nothing".
// onSave(values, spots) throws to show a message and keep the menu open.
export function buildPanel({ title, hint, spots, only, onSave, onClose }) {
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const names = { n: "North", w: "West", c: "Here", e: "East", s: "South" }, arrows = { n: "\u25B2", e: "\u25B6", s: "\u25BC", w: "\u25C0", c: "\u25CF" };
  const values = {}, paint = {};
  const grid = el("div", { className: "cpick" }), err = el("div", { className: "error" });
  err.setAttribute("role", "alert");
  for (const d in names) {
    const spot = spots[d], text = el("span"), arrow = el("span", { className: "arr", textContent: arrows[d] });
    const b = el("button", { type: "button", className: "cp" }, arrow, text);
    b.style.gridArea = d;
    values[d] = spot.value;
    paint[d] = () => {
      const found = spot.choices && spot.choices.find(c => c[0] === values[d]);
      text.textContent = spot.locked || (d === "c" ? "" : names[d] + ": ") + found[1];
      b.dataset.state = spot.locked ? "closed" : values[d] === spot.choices[0][0] ? "" : "open";
      b.setAttribute("aria-label", names[d] + ": " + (spot.locked || found[1]));
    };
    b.disabled = !!spot.locked;
    b.onclick = () => {
      const list = spot.choices.map(c => c[0]);
      values[d] = list[(list.indexOf(values[d]) + 1) % list.length];
      // some things can only be placed once: clear it from the other sides
      if (only && values[d] === only) for (const o in values) if (o !== d && values[o] === only) { values[o] = spots[o].choices[0][0]; paint[o](); }
      paint[d](); err.textContent = "";
    };
    paint[d](); grid.append(b);
  }
  const save = el("button", { type: "submit", className: "btn", textContent: "Build" });
  const cancel = el("button", { type: "button", className: "btn ghost", textContent: "Cancel" });
  const form = el("form", {}, el("h2", { textContent: title }), el("p", { className: "legend", textContent: hint }), grid, err, el("div", { className: "actions" }, save, cancel));
  const close = () => { if (form.isConnected) { form.remove(); if (onClose) onClose(); } };
  cancel.onclick = close;
  form.onsubmit = async e => {
    e.preventDefault(); save.disabled = true; err.textContent = "";
    try { await onSave(values); close(); } catch (x) { err.textContent = x.message || "Couldn't save."; }
    save.disabled = false;
  };
  document.getElementById("build").after(form);
  form.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
  return { close, open: () => form.isConnected };
}
export async function post(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-builder": builder() }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Couldn't save.");
  return data;
}

// The world far below: a patchwork of fields, with whatever has been built on the surface
function landBelow(squares, cx, cy) {
  const N = 64, P = 16, c = document.createElement("canvas"); c.width = c.height = N * P;
  const g = c.getContext("2d");
  const at = (x, y) => [(x - cx + N / 2) * P, (cy - y + N / 2) * P];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = cx - N / 2 + i, y = cy + N / 2 - j;
    g.fillStyle = ["#6fae45", "#82bb4c", "#5f9c3f", "#9dbf55", "#c2b95e"][(rand(x * 91 + y * 17) * 5) | 0];
    g.fillRect(i * P, j * P, P, P);
  }
  for (const k in squares) {
    const [x, y] = k.split(",").map(Number);
    for (const d in DIRS) {
      const kind = squares[k][d], [dx, dy] = DIRS[d], [px, py] = at(x, y);
      if (kind === "sea") {
        g.fillStyle = "#2b7fc4";
        for (let out = 1; out <= 10; out++) for (let a = -4; a <= 5; a++) {
          const wx = x + dx * out + dy * a, wy = y + dy * out + dx * a;
          if (!squares[wx + "," + wy]) g.fillRect(...at(wx, wy), P, P);
        }
      } else if (kind !== "open") {
        g.fillStyle = { trees: "#1f5c2e", cliff: "#8a8178", house: "#c0503a" }[kind];
        for (let i = -2; i <= 2; i++) g.fillRect(px + P / 2 + dx * 7 + dy * i * 3 - 2, py + P / 2 - dy * 7 + dx * i * 3 - 2, 4, 4);
      }
    }
  }
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
  const land = new THREE.Mesh(new THREE.PlaneGeometry(N * CELL, N * CELL).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map }));
  land.position.set(cx * CELL - CELL / 2, -DROP, -cy * CELL - CELL / 2);
  return land;
}

// Puts this square's code in the address bar (the server hands them out), so a reload brings you back.
// stillThere() stops a slow reply from overwriting the address after you've moved on.
const addresses = new Map();
export async function showAddress(world, x, y, room, stillThere) {
  const key = [world, x, y, room].join();
  try {
    if (!addresses.has(key)) {
      const res = await fetch("/api/places", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ world, x, y, room }) });
      if (!res.ok) return;
      addresses.set(key, (await res.json()).id);
    }
    if (stillThere()) history.replaceState(null, "", "#" + addresses.get(key));
  } catch {} // offline: the address just stays as it was
}

// Call: openSky(view, audio, {x, y}, landed). landed({x, y}) runs after a parachute ride.
export function openSky(view, audio, from, landed) {
  const sound = skySound(audio ? audio.prefs : { sfx: true });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x6fc3ff); scene.fog = new THREE.Fog(0xbfe4ff, 60, 260);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8fb0d8, 1.4));
  const sun = new THREE.DirectionalLight(0xfff1d6, 1.2); sun.position.copy(SUN); scene.add(sun);
  applySky(scene);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
  const hero = view.hero.root.clone(); hero.visible = true; hero.rotation.set(0, 0, 0); scene.add(hero);
  const [legL, legR, armL, armR] = hero.children[0].children.slice(-4);
  const mat = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
  const white = mat(0xffffff, { emissive: 0x555a66 }), grey = mat(0x444a58), red = mat(0xe8483f), wood = mat(0x8a5a32);
  const ball = new THREE.IcosahedronGeometry(1, 2);
  const put = (parent, geo, m, x, y, z, sx = 1, sy = sx, sz = sx) => {
    const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.scale.set(sx, sy, sz); parent.add(o); return o;
  };
  // flat on top to walk on, puffy round the edges and underneath
  function cloud(parent, x, z, m) {
    put(parent, ball, m, x, -1.3, z, R, 1.3, R);
    for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2, s = 1.1 + rand(i + x) * 0.7; put(parent, ball, m, x + Math.sin(a) * R * 0.9, -s * 0.85, z + Math.cos(a) * R * 0.9, s); }
  }
  const canopy = new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), strut = new THREE.CylinderGeometry(0.04, 0.04, 1, 5);
  function parachute(parent) {
    const g = new THREE.Group(); parent.add(g);
    put(g, canopy, red, 0, 2.2, 0, 1.3, 1, 1.3);
    for (const s of [-0.7, 0.7]) put(g, strut, wood, s, 1.4, 0, 1, 1.8, 1).rotation.z = s * 0.6;
    return g;
  }

  let sky = { clouds: {}, storms: {} }, squares = {}, world = null, land = null, storms = [];
  const pos = { x: from.x * CELL, z: -from.y * CELL };
  const here = () => [Math.round(pos.x / CELL), Math.round(-pos.z / CELL)];
  const nearest = () => { // the cloud you're standing on, if any
    for (const k in sky.clouds) {
      const [x, y] = k.split(",").map(Number);
      if (Math.hypot(pos.x - x * CELL, pos.z + y * CELL) < R) return { k, x, y, ...sky.clouds[k] };
    }
  };
  // How high is the walkway at p? null means thin air, so edges behave like walls.
  function height(p) {
    for (const k in sky.clouds) {
      const [x, y] = k.split(",").map(Number), cx = x * CELL, cz = -y * CELL;
      if (Math.hypot(p.x - cx, p.z - cz) < R - 0.4) return 0;
      for (const d of sky.clouds[k].links) {
        const [dx, dy] = DIRS[d], along = (p.x - cx) * dx - (p.z - cz) * dy, across = (p.x - cx) * dy + (p.z - cz) * dx;
        const u = (along - R + 0.6) / (2 * CELL - 2 * R + 1.2);
        if (u >= 0 && u <= 1 && Math.abs(across) < 1.3) return Math.sin(u * Math.PI) * 3;
      }
    }
    return null;
  }

  function draw() {
    if (world) scene.remove(world);
    world = new THREE.Group(); scene.add(world); storms = [];
    for (const [k, c] of Object.entries(sky.clouds)) {
      const [x, y] = k.split(",").map(Number), wx = x * CELL, wz = -y * CELL;
      cloud(world, wx, wz, white);
      if (c.chute) { const [dx, dy] = DIRS[c.chute]; parachute(world).position.set(wx + dx * (R - 1), 0, wz - dy * (R - 1)); }
      for (const d of c.links) if (d === "n" || d === "e") { // draw each rainbow once
        const [dx, dy] = DIRS[d], len = 2 * CELL - 2 * R + 1.2;
        ["#e8483f", "#f59a2c", "#f7dc3a", "#56bd3d", "#3a8fe0", "#7e57c2"].forEach((colour, i) => {
          const pts = Array.from({ length: 21 }, (_, n) => {
            const u = n / 20, a = R - 0.6 + u * len, side = (i - 2.5) * 0.45;
            return new THREE.Vector3(wx + dx * a + dy * side, Math.sin(u * Math.PI) * 3 - 0.2, wz - dy * a + dx * side);
          });
          put(world, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.24, 6), mat(colour, { emissive: colour, emissiveIntensity: 0.3 }), 0, 0, 0);
        });
      }
    }
    const [cx, cy] = here();
    for (let x = cx - 8; x <= cx + 8; x++) for (let y = cy - 8; y <= cy + 8; y++) if (sky.storms[x + "," + y]) {
      const g = new THREE.Group(); g.position.y = 1.5; world.add(g);
      cloud(g, x * CELL, -y * CELL, grey);
      const bolt = put(g, new THREE.ConeGeometry(0.35, 5, 3), new THREE.MeshBasicMaterial({ color: 0xfff27a }), x * CELL, -4.5, -y * CELL + R);
      bolt.rotation.z = 0.35; storms.push({ bolt, x: x * CELL, z: -y * CELL });
    }
    map();
  }
  const svgMap = document.getElementById("map"), oldNodes = [...svgMap.childNodes], oldBox = svgMap.getAttribute("viewBox");
  function map() {
    const out = [], [cx, cy] = here(), C = 14;
    const add = (tag, a) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in a) e.setAttribute(k, a[k]); out.push(e); };
    svgMap.setAttribute("viewBox", "-84 -84 168 168");
    add("rect", { x: -84, y: -84, width: 168, height: 168, fill: "#6fc3ff" });
    for (let x = cx - 6; x <= cx + 6; x++) for (let y = cy - 6; y <= cy + 6; y++) {
      const px = (x - cx) * C, py = (cy - y) * C, c = sky.clouds[x + "," + y];
      if (c) {
        for (const d of c.links) add("line", { x1: px, y1: py, x2: px + DIRS[d][0] * C * 2, y2: py - DIRS[d][1] * C * 2, stroke: "#f59a2c", "stroke-width": 3 });
        add("circle", { cx: px, cy: py, r: 7, fill: c.chute ? "#e8483f" : "#fff" });
      } else if (sky.storms[x + "," + y]) add("circle", { cx: px, cy: py, r: 6, fill: "#444a58" });
    }
    add("circle", { cx: 0, cy: 0, r: 3, fill: "#b8730c" });
    svgMap.replaceChildren(...out);
  }

  const ui = document.createElement("div");
  ui.style.cssText = "position:absolute;left:8px;right:8px;top:8px;display:flex;flex-wrap:wrap;gap:6px;font:600 .9rem system-ui,sans-serif;color:#17324a";
  const msg = document.createElement("span"), build = document.createElement("button");
  build.type = "button"; build.textContent = "Build here"; build.hidden = true;
  build.style.cssText = "background:#fff;color:#17324a;border:2px solid #17324a;border-radius:2px;padding:.35rem .7rem;font:inherit;cursor:pointer";
  let panel = null;
  const building = () => panel && panel.open();
  build.onclick = () => {
    build.blur();
    const c = nearest();
    if (!c) return void (msg.textContent = "Stand on a cloud first.");
    msg.textContent = "";
    if (panel) panel.close();
    const spots = { c: { locked: "This cloud" } };
    let any = false;
    for (const d in DIRS) {
      const choices = [["", "nothing"]];
      if (c.rainbowSides.includes(d)) choices.push(["rainbow", "rainbow"]);
      if (c.chuteSides.includes(d)) choices.push(["chute", "parachute"]);
      if (choices.length > 1) { spots[d] = { choices, value: "" }; any = true; }
      else spots[d] = { locked: c.links.includes(d) ? "Rainbow here" : c.chute === d ? "Parachute here" : "Can't build" };
    }
    if (!any) return void (msg.textContent = "Nothing more can be built on this cloud.");
    held.clear(); target = null;
    panel = buildPanel({ title: "Build from this cloud", hint: "You can build from a cloud only once, so choose everything now: up to two rainbows and one parachute.", spots, only: "chute",
      onSave: async values => {
        const sides = Object.fromEntries(Object.keys(DIRS).filter(d => values[d]).map(d => [d, values[d]]));
        sky = await post("/api/sky", { x: c.x, y: c.y, sides }); draw(); sound.note(500, 1200, 0.6);
      } });
  };
  let allowed = false;
  fetch("/api/settings").then(r => r.json()).then(d => { allowed = d.building.sky; }).catch(() => {});
  msg.style.cssText = "background:#fff;border-radius:2px";
  ui.append(build, msg); view.container.append(ui);
  const title = document.getElementById("mapTitle"), oldTitle = title.textContent;
  title.textContent = "Your map (sky)";

  const get = url => fetch(url, { headers: { "x-builder": builder() } }).then(r => r.json());
  Promise.all([get("/api/sky"), get("/api/surface")]).then(([s, f]) => {
    sky = s; squares = f.squares || {};
    // a saved address may point at a cloud or rainbow that has since been removed
    if (height(pos) === null && Object.keys(sky.clouds).length) {
      const away = k => { const [x, y] = k.split(",").map(Number); return Math.hypot(pos.x - x * CELL, pos.z + y * CELL); };
      const [x, y] = Object.keys(sky.clouds).sort((a, b) => away(a) - away(b))[0].split(",").map(Number);
      pos.x = x * CELL; pos.z = -y * CELL;
    }
    land = landBelow(squares, from.x, from.y); scene.add(land); draw(); view.fadeIn();
  }).catch(() => { msg.textContent = "The sky couldn't load. Reload the page."; view.fadeIn(); });

  const KEYS = { arrowup: "n", w: "n", arrowdown: "s", s: "s", arrowleft: "w", a: "w", arrowright: "e", d: "e" };
  const held = new Set(), canvas = view.renderer.domElement, ray = new THREE.Raycaster(), flat = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let target = null, stride = 0, facing = 0, t = 0, last = performance.now(), cell = "", armed = false, fall = -1, rumble = 0, arrive = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0, done = false;
  const onKey = e => {
    const k = KEYS[e.key.toLowerCase()];
    if (e.target.closest?.("form") || building() || e.key === "Escape") return e.stopImmediatePropagation();
    if (!k || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.type === "keydown") { held.add(k); target = null; } else held.delete(k);
  };
  const onDown = e => {
    const r = canvas.getBoundingClientRect(), p = new THREE.Vector3();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera);
    if (ray.ray.intersectPlane(flat, p)) target = p;
  };
  const onBlur = () => held.clear();
  addEventListener("keydown", onKey, true); addEventListener("keyup", onKey, true); addEventListener("blur", onBlur);
  canvas.addEventListener("pointerdown", onDown);
  function close() {
    done = true; clearInterval(watch); sound.stop(); ui.remove(); if (panel) panel.close();
    removeEventListener("keydown", onKey, true); removeEventListener("keyup", onKey, true); removeEventListener("blur", onBlur);
    canvas.removeEventListener("pointerdown", onDown);
    title.textContent = oldTitle; svgMap.setAttribute("viewBox", oldBox); svgMap.replaceChildren(...oldNodes);
  }
  const watch = setInterval(() => { if (view.mode !== "surface") close(); }, 200);

  view.renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt;
    let mx = (held.has("e") ? 1 : 0) - (held.has("w") ? 1 : 0), mz = (held.has("s") ? 1 : 0) - (held.has("n") ? 1 : 0);
    if (!mx && !mz && target) {
      mx = target.x - pos.x; mz = target.z - pos.z;
      if (Math.hypot(mx, mz) < 0.2) { mx = mz = 0; target = null; }
    }
    if (building()) { mx = mz = 0; target = null; }
    const len = Math.hypot(mx, mz);
    let walked = 0, y = height(pos) || 0;
    let drop = 0; // height still to go when arriving from a spring
    if (arrive < 1) {
      if (land) arrive = Math.min(1, arrive + dt / 2.4);
      drop = 9 * (1 - arrive) ** 2; target = null;
      if (arrive === 1) sound.puff(300, 0.5, 0.4);
    } else if (fall >= 0) { // floating down under the parachute
      fall += dt / 4; y = -DROP * fall;
      if (fall >= 1 && !done) { const [x, z] = here(); close(); landed({ x, y: z }); return; }
    } else if (len && land) {
      for (const [axis, amount] of [["x", mx], ["z", mz]]) {
        const next = { ...pos }; next[axis] += amount / len * SPEED * dt;
        if (height(next) !== null) { walked += Math.abs(next[axis] - pos[axis]); pos[axis] = next[axis]; }
      }
      facing = Math.atan2(mx, mz);
    }
    const was = Math.floor(stride / 1.4); stride += walked;
    if (Math.floor(stride / 1.4) !== was) {
      if (y > 0.2) sound.note(900 + y * 300, 900 + y * 300, 0.5, 0.1); // rainbows ring
      else sound.puff(350, 0.15, 0.25); // soft cloud footstep
    }
    const c = nearest();
    build.hidden = !allowed || !c || !(c.rainbowSides?.length || c.chuteSides?.length); // gone once a cloud is built on
    if (c && c.chute && fall < 0) {
      const [dx, dy] = DIRS[c.chute], d = Math.hypot(pos.x - c.x * CELL - dx * (R - 1), pos.z + c.y * CELL + dy * (R - 1));
      if (d > 1.8) armed = true;
      else if (armed && d < 1.1 && c.wet) { armed = false; msg.textContent = "There's sea below, so it isn't safe to jump here."; }
      else if (armed && d < 1.1) { if (panel) panel.close(); fall = 0; parachute(hero); sound.puff(1200, 1.2, 0.4, "bandpass"); sound.note(700, 200, 3.5, 0.08); }
    }
    sound.wind(t);
    rumble -= dt;
    for (const s of storms) {
      s.bolt.visible = Math.sin(t * 7 + s.x) > 0.96;
      if (rumble <= 0 && Math.hypot(pos.x - s.x, pos.z - s.z) < 25) { rumble = 4 + Math.random() * 3; sound.puff(140, 2.5, 0.8); }
    }
    if (cell !== here().join()) {
      cell = here().join(); if (land) draw();
      const now = cell, [x, y] = here();
      if (fall < 0) showAddress("sky", x, y, view.data.id, () => !done && fall < 0 && cell === now);
    }
    const swing = walked ? Math.sin(stride * 2.6) * 0.75 : 0;
    legL.rotation.x = swing; legR.rotation.x = -swing; armL.rotation.x = -swing; armR.rotation.x = swing;
    hero.position.set(pos.x, y + drop, pos.z);
    if (drop) { armL.rotation.z = -2.2; armR.rotation.z = 2.2; legL.rotation.x = 0.3; legR.rotation.x = -0.3; }
    else armL.rotation.z = armR.rotation.z = 0; hero.rotation.set(0, facing, 0);
    camera.aspect = (view.container.clientWidth || 4) / (view.container.clientHeight || 3); camera.updateProjectionMatrix();
    camera.position.set(pos.x, y + 11, pos.z + 15); camera.lookAt(pos.x, y - 1, pos.z - 3);
    view.renderer.render(scene, camera);
  });
}

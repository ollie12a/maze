// The surface world: a sunny meadow that visitors build on with trees, sea, cliffs and houses.
// Surface square (x, y) sits directly above dungeon room (x, y). Saved by surface-server.js.
import * as THREE from "three";

const CELL = 10, HALF = 5, SPEED = 4.5, VIEW = 3;
const DIRS = { n: [0, 1, "s"], e: [1, 0, "w"], s: [0, -1, "n"], w: [-1, 0, "e"] };
const SIDE_NAMES = { n: "North", e: "East", s: "South", w: "West" };
const CHOICES = { open: "Open grass", trees: "Trees", sea: "Sea", cliff: "Cliff", house: "Houses" };
const MAPCOL = { trees: "#1f5c2e", sea: "#1e8fd5", cliff: "#8a8178", house: "#c0503a" };
let squares = {};
const sideAt = (x, y, d) => {
  const [dx, dy, back] = DIRS[d];
  return (squares[x + "," + y] || {})[d] || (squares[(x + dx) + "," + (y + dy)] || {})[back] || "open";
};
const rand = i => { const v = Math.sin(i * 127.1) * 43758.5453; return v - Math.floor(v); };

// ---- things that move: grass, leaves and water --------------------------------
const time = { value: 0 };
function swaying(color, amount) {
  const m = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide });
  m.onBeforeCompile = sh => {
    sh.uniforms.time = time;
    sh.vertexShader = "uniform float time;\n" + sh.vertexShader.replace("#include <begin_vertex>",
      `#include <begin_vertex>
       vec4 wp = modelMatrix * vec4(position, 1.0);
       float gust = sin(time * 2.2 + wp.x * 0.5 + wp.z * 0.35) + 0.4 * sin(time * 5.0 + wp.x * 2.0);
       transformed.x += gust * ${amount.toFixed(2)} * max(position.y, 0.0);`);
  };
  m.customProgramCacheKey = () => "sway" + amount;
  return m;
}
const water = new THREE.ShaderMaterial({
  uniforms: { time },
  vertexShader: `uniform float time; varying vec3 p; varying vec2 v;
    void main() { v = uv; vec4 w = modelMatrix * vec4(position, 1.0);
      w.y += 0.09 * sin(w.x * 1.7 + time * 1.8) + 0.07 * sin(w.z * 2.3 - time * 2.4);
      p = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform float time; varying vec3 p; varying vec2 v;
    void main() {
      float a = sin(p.x * 2.1 + time * 1.6 + sin(p.z * 1.3 + time)), b = sin(p.z * 3.2 - time * 2.1 + sin(p.x * 1.9));
      vec3 c = mix(vec3(0.0, 0.32, 0.62), vec3(0.08, 0.72, 0.82), 0.5 + 0.25 * (a + b));
      c += vec3(1.0) * pow(max(0.0, a * b), 8.0) * 0.8;
      float edge = min(v.y, 1.0 - v.y) + 0.035 * sin(p.x * 4.0 + p.z * 4.0 + time * 3.0);
      c = mix(vec3(0.95, 0.99, 1.0), c, smoothstep(0.04, 0.16, edge));
      gl_FragColor = vec4(c, 1.0); }`,
});
const sea = new THREE.PlaneGeometry(CELL, 3.4, 48, 16).rotateX(-Math.PI / 2);

// a patch of grass blades covering one square, made once and reused
const blades = [];
for (let i = 0; i < 900; i++) {
  const x = rand(i) * CELL - HALF, z = rand(i + 2000) * CELL - HALF, h = 0.2 + rand(i + 4000) * 0.35;
  blades.push(x - 0.05, 0, z, x + 0.05, 0, z, x + (rand(i + 6000) - 0.5) * 0.15, h, z);
}
const patch = new THREE.BufferGeometry();
patch.setAttribute("position", new THREE.Float32BufferAttribute(blades, 3));
patch.setAttribute("normal", new THREE.Float32BufferAttribute(blades.map((_, i) => i % 3 === 1 ? 1 : 0), 3));

const mat = color => new THREE.MeshLambertMaterial({ color });
const box = new THREE.BoxGeometry(1, 1, 1), trunk = new THREE.CylinderGeometry(0.2, 0.28, 1, 7),
      leaves = new THREE.IcosahedronGeometry(1, 1), rock = new THREE.DodecahedronGeometry(1),
      roof = new THREE.ConeGeometry(1, 1, 4).rotateY(Math.PI / 4);
const M = {
  grass: mat(0x55c936), blade: swaying(0x6fe03c, 0.22), leaf: swaying(0x2f9e3a, 0.08), leaf2: swaying(0x56bd3d, 0.08),
  bark: mat(0x8a5a32), cliff: mat(0xb0a290), cliff2: mat(0xc7b8a2), wall: mat(0xfff0cf), roof: mat(0xd9573c),
  door: mat(0x5a3a22), glass: mat(0x8fd8ff), iron: mat(0x4a4d52), gold: mat(0xf0c040), petal: mat(0xfff45c),
};
function put(parent, geo, m, x, y, z, sx, sy, sz) {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z); o.scale.set(sx, sy, sz); parent.add(o);
  return o;
}
function barrier(kind, seed) {
  const g = new THREE.Group();
  if (kind === "sea") put(g, sea, water, 0, 0.14, 0, 1, 1, 1);
  if (kind === "trees") for (let i = 0; i < 5; i++) {
    const x = -4 + i * 2, z = rand(seed + i) - 0.5, s = 0.8 + rand(seed + i + 9) * 0.6;
    put(g, trunk, M.bark, x, s, z, s, s * 2, s);
    for (const [dx, dy, r] of [[0, 2.5, 1], [-0.55, 2, 0.7], [0.6, 2.1, 0.75]])
      put(g, leaves, i % 2 ? M.leaf : M.leaf2, x + dx * s, dy * s, z, r * s, r * s, r * s);
  }
  if (kind === "cliff") for (let i = 0; i < 6; i++) {
    const h = 1.2 + rand(seed + i) * 1.3;
    put(g, rock, i % 2 ? M.cliff : M.cliff2, -4.2 + i * 1.7, h * 0.6, 0, 1.3, h, 1.1).rotation.y = i * 1.7;
    put(g, leaves, M.grass, -4.2 + i * 1.7, h * 1.5, 0, 0.8, 0.25, 0.7);
  }
  if (kind === "house") for (const x of [-2.5, 2.5]) {
    const h = 1.8 + rand(seed + x);
    put(g, box, M.wall, x, h / 2, 0, 4.2, h, 1.8);
    put(g, roof, M.roof, x, h + 0.7, 0, 3.2, 1.4, 1.6);
    put(g, box, M.roof, x + 1, h + 1, 0, 0.35, 0.9, 0.35);
    for (const z of [-0.93, 0.93]) {
      put(g, box, M.door, x, 0.6, z, 0.7, 1.2, 0.06);
      for (const dx of [-1.3, 1.3]) put(g, box, M.glass, x + dx, 1.1, z, 0.7, 0.6, 0.06);
    }
  }
  return g;
}
function buildLand(cx, cy) {
  const land = new THREE.Group();
  for (let x = cx - VIEW; x <= cx + VIEW; x++) for (let y = cy - VIEW; y <= cy + VIEW; y++) {
    const wx = x * CELL, wz = -y * CELL, seed = x * 91 + y * 17;
    put(land, box, M.grass, wx, -0.5, wz, CELL, 1, CELL);
    put(land, patch, M.blade, wx, 0, wz, 1, 1, 1).rotation.y = (Math.abs(seed) % 4) * Math.PI / 2;
    for (let i = 0; i < 9; i++) put(land, leaves, i % 3 ? M.petal : M.wall, wx + rand(seed + i) * 8 - 4, 0.32, wz + rand(seed + i + 50) * 8 - 4, 0.09, 0.07, 0.09);
    for (const d of ["n", "e"]) {
      const kind = sideAt(x, y, d);
      if (kind === "open") continue;
      const b = barrier(kind, seed + (d === "n" ? 3 : 7));
      b.position.set(wx + (d === "e" ? HALF : 0), 0, wz - (d === "n" ? HALF : 0));
      if (d === "e") b.rotation.y = Math.PI / 2;
      land.add(b);
    }
  }
  return land;
}
function drawMap(cx, cy, sx, sy) {
  const map = document.getElementById("map"), N = "http://www.w3.org/2000/svg", C = 24, out = [];
  const add = (tag, a) => { const e = document.createElementNS(N, tag); for (const k in a) e.setAttribute(k, a[k]); out.push(e); };
  map.setAttribute("viewBox", "-84 -84 168 168");
  add("rect", { x: -84, y: -84, width: 168, height: 168, fill: "#7ed957" });
  for (let x = cx - 4; x <= cx + 4; x++) for (let y = cy - 4; y <= cy + 4; y++) {
    const px = (x - cx) * C, py = (cy - y) * C;
    if (squares[x + "," + y]) add("rect", { x: px - 12, y: py - 12, width: 24, height: 24, fill: "#4fb83a" });
    if (sideAt(x, y, "n") !== "open") add("line", { x1: px - 12, y1: py - 12, x2: px + 12, y2: py - 12, stroke: MAPCOL[sideAt(x, y, "n")], "stroke-width": 5 });
    if (sideAt(x, y, "e") !== "open") add("line", { x1: px + 12, y1: py - 12, x2: px + 12, y2: py + 12, stroke: MAPCOL[sideAt(x, y, "e")], "stroke-width": 5 });
  }
  add("rect", { x: (sx - cx) * C - 4, y: (cy - sy) * C - 4, width: 8, height: 8, fill: "#333", stroke: "#f0c040" });
  add("circle", { cx: 0, cy: 0, r: 5, fill: "#fff", stroke: "#b8730c", "stroke-width": 3 });
  map.replaceChildren(...out);
}

// ---- sound, all made in the browser ---------------------------------------------
let ac = null, noiseBuf = null;
function makeSound(prefs) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return { update() {}, step() {}, stop() {} };
  if (!ac) {
    ac = new AC();
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  ac.resume();
  const out = ac.createGain(); out.gain.value = 0; out.connect(ac.destination);
  const sources = [];
  const bed = (type, freq) => { // a looping hiss, shaped into surf, leaves or wind
    const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    s.buffer = noiseBuf; s.loop = true; f.type = type; f.frequency.value = freq; g.gain.value = 0;
    s.connect(f); f.connect(g); g.connect(out); s.start(); sources.push(s);
    return { f, g };
  };
  const beds = { sea: bed("lowpass", 700), trees: bed("highpass", 3000), forest: bed("highpass", 4500), cliff: bed("bandpass", 350), house: bed("lowpass", 250) };
  const note = (from, to, dur, gain, type = "sine", delay = 0) => {
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + delay;
    o.type = type; o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.05);
  };
  let next = 0;
  return {
    update(near, t) {
      const kind = near.length && Math.random() < 0.75 ? near[(Math.random() * near.length) | 0] : "meadow";
      out.gain.value = prefs.sfx ? 0.7 : 0;
      const level = { sea: 0.25 + 0.18 * Math.sin(t * 0.8), trees: 0.07 + 0.015 * Math.sin(t * 1.3), cliff: 0.45 + 0.25 * Math.sin(t * 0.5), house: 0.12 };
      for (const k in beds) beds[k].g.gain.setTargetAtTime(near.includes(k) ? level[k] : k === "forest" ? 0.025 : 0, ac.currentTime, 0.5);
      beds.cliff.f.frequency.value = 350 + 150 * Math.sin(t * 0.37);
      if (t < next) return;
      next = t + 1.5 + Math.random() * 3;
      if (kind === "trees" || kind === "meadow") for (let i = 0; i < 3; i++) note(2600 + Math.random() * 900, 3800, 0.12, 0.09, "sine", i * 0.15);
      if (kind === "sea") for (let i = 0; i < 2; i++) note(1500, 900, 0.35, 0.07, "triangle", i * 0.4); // gulls
      if (kind === "cliff") note(900, 700, 0.8, 0.04, "triangle"); // a distant hawk
      if (kind === "house") { note(660, 655, 2, 0.09); note(1320, 1310, 1.2, 0.03); } // a bell
    },
    step() {
      if (!prefs.sfx) return;
      const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), t = ac.currentTime;
      s.buffer = noiseBuf; f.type = "bandpass"; f.frequency.value = 800;
      g.gain.setValueAtTime(0.35, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      s.connect(f); f.connect(g); g.connect(out); s.start(t, Math.random(), 0.1);
    },
    stop() { sources.forEach(s => s.stop()); out.disconnect(); },
  };
}

// ---- walking about ---------------------------------------------------------------
export function openSurface(view, audio) {
  const startX = view.data.x, startY = view.data.y, music = audio ? audio.playing : "none";
  if (audio) audio.setMusic("none");
  const sound = makeSound(audio ? audio.prefs : { sfx: true });
  view.surfaceUI.style.display = "none";

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x79cfff);
  scene.fog = new THREE.Fog(0xbfe9ff, 38, 60);
  scene.add(new THREE.HemisphereLight(0xeaf7ff, 0x9fd060, 2.1));
  const sun = new THREE.DirectionalLight(0xfff1b8, 2.4); sun.position.set(8, 14, 6); scene.add(sun);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  const hero = view.hero.root.clone(); hero.visible = true; scene.add(hero);
  const [legL, legR, armL, armR] = hero.children[0].children.slice(-4);
  // the hatch you came out of
  const sx = startX * CELL, sz = -startY * CELL;
  put(scene, trunk, M.iron, sx, 0.05, sz, 4.5, 0.1, 4.5);
  put(scene, box, M.gold, sx, 0.15, sz, 0.5, 0.1, 0.5);

  const ui = document.createElement("div");
  ui.style.cssText = "position:absolute;left:8px;right:8px;top:8px;display:flex;justify-content:space-between;gap:8px;align-items:start;font:600 .9rem system-ui,sans-serif";
  const label = document.createElement("span"), down = document.createElement("button");
  label.style.cssText = "background:#17324a;color:#fff;padding:.35rem .7rem;border-radius:2px";
  down.type = "button"; down.textContent = "Climb back down";
  down.style.cssText = "background:#fff;color:#17324a;border:2px solid #17324a;border-radius:2px;padding:.35rem .7rem;font:inherit;cursor:pointer";
  ui.append(label, down); view.container.append(ui);
  // building panel
  const build = document.createElement("button"), panel = document.createElement("div"), msg = document.createElement("div");
  build.type = "button"; build.textContent = "Build here"; build.style.cssText = down.style.cssText;
  ui.insertBefore(build, down);
  panel.style.cssText = "position:absolute;left:8px;bottom:8px;max-width:95%;display:none;flex-wrap:wrap;gap:.5rem;align-items:end;padding:.6rem;background:#fff;color:#17324a;border:2px solid #17324a;font:600 .85rem system-ui,sans-serif";
  const picks = {};
  for (const d in DIRS) {
    const l = document.createElement("label"), s = document.createElement("select");
    for (const k in CHOICES) s.add(new Option(CHOICES[k], k));
    l.append(SIDE_NAMES[d] + " ", s); panel.append(l); picks[d] = s;
  }
  const save = document.createElement("button"); save.type = "button"; save.textContent = "Save"; save.style.cssText = down.style.cssText;
  panel.append(save, msg); view.container.append(panel);
  const savedMap = document.getElementById("map"), oldNodes = [...savedMap.childNodes], oldBox = savedMap.getAttribute("viewBox");
  const title = document.getElementById("mapTitle"), legend = document.querySelector(".mapwrap > .legend");
  title.textContent = "Your map (surface)"; legend.hidden = true;
  let here = [startX, startY];
  build.onclick = () => {
    panel.style.display = panel.style.display === "flex" ? "none" : "flex";
    msg.textContent = "";
    for (const d in DIRS) {
      const [dx, dy, back] = DIRS[d], other = squares[(here[0] + dx) + "," + (here[1] + dy)];
      picks[d].disabled = !!other; picks[d].value = other ? other[back] : "open";
    }
  };
  save.onclick = async () => {
    const sides = {}; for (const d in picks) sides[d] = picks[d].value;
    try {
      const res = await fetch("/api/surface", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ x: here[0], y: here[1], sides }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      squares = data.squares; cellKey = ""; panel.style.display = "none";
    } catch (e) { msg.textContent = e.message || "Couldn't save."; }
  };
  fetch("/api/surface").then(r => r.json()).then(d => { squares = d.squares || {}; cellKey = ""; })
    .catch(() => { label.textContent = "Couldn't load buildings"; });

  const pos = { x: sx, z: sz + 2 }, held = new Set(), canvas = view.renderer.domElement;
  const KEYS = { arrowup: "n", w: "n", arrowdown: "s", s: "s", arrowleft: "w", a: "w", arrowright: "e", d: "e" };
  const ray = new THREE.Raycaster(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let target = null, pointing = false, world = null, cellKey = "", last = performance.now(), t = 0, stride = 0, armed = false, finished = false;

  const onKey = e => {
    const k = KEYS[e.key.toLowerCase()];
    if (e.target.tagName === "SELECT") return e.stopImmediatePropagation();
    if (e.key === "Escape") { e.stopImmediatePropagation(); return leave(); }
    if (!k || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault(); e.stopImmediatePropagation(); // stops the dungeon view treating this as "go down"
    ac && ac.resume();
    if (e.type === "keydown") { held.add(k); target = null; } else held.delete(k);
  };
  const aim = e => {
    const r = canvas.getBoundingClientRect(), p = new THREE.Vector3();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera);
    if (ray.ray.intersectPlane(ground, p)) target = { x: p.x, z: p.z };
  };
  const onDown = e => { pointing = true; ac && ac.resume(); aim(e); };
  const onMove = e => { if (pointing) aim(e); };
  const onUp = () => { pointing = false; };
  const onBlur = () => held.clear();
  addEventListener("keydown", onKey, true); addEventListener("keyup", onKey, true);
  addEventListener("pointerup", onUp); addEventListener("blur", onBlur);
  canvas.addEventListener("pointerdown", onDown); canvas.addEventListener("pointermove", onMove);

  function cleanup() {
    if (finished) return;
    finished = true; clearInterval(watch); sound.stop(); ui.remove(); panel.remove();
    title.textContent = "Your map"; legend.hidden = false;
    removeEventListener("keydown", onKey, true); removeEventListener("keyup", onKey, true);
    removeEventListener("pointerup", onUp); removeEventListener("blur", onBlur);
    canvas.removeEventListener("pointerdown", onDown); canvas.removeEventListener("pointermove", onMove);
  }
  function leave() {
    if (finished) return;
    cleanup();
    savedMap.setAttribute("viewBox", oldBox); savedMap.replaceChildren(...oldNodes);
    view.setActive(true); view.exitSurface(); // walk back down the stairs
    if (audio) audio.setMusic(music);
  }
  down.onclick = leave;
  // if the page changes room some other way (map, Back button), tidy up
  const watch = setInterval(() => { if (view.mode !== "surface") cleanup(); }, 200);

  // Move one direction at a time, stopping at any barrier.
  function move(axis, amount) {
    const cx = Math.round(pos.x / CELL), cy = Math.round(-pos.z / CELL);
    const lx = pos.x - cx * CELL, lz = pos.z + cy * CELL, l = axis === "x" ? lx : lz, other = axis === "x" ? lz : lx;
    let next = l + amount;
    const dir = axis === "x" ? (amount > 0 ? "e" : "w") : (amount > 0 ? "s" : "n");
    if (Math.abs(next) > 3.1 && (sideAt(cx, cy, dir) !== "open" || Math.abs(other) > 3.1)) next = Math.max(-3.1, Math.min(3.1, next));
    pos[axis] += next - l;
  }

  view.renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt; time.value = t;
    let mx = (held.has("e") ? 1 : 0) - (held.has("w") ? 1 : 0), mz = (held.has("s") ? 1 : 0) - (held.has("n") ? 1 : 0);
    if (!mx && !mz && target) {
      mx = target.x - pos.x; mz = target.z - pos.z;
      if (Math.hypot(mx, mz) < 0.2) { mx = mz = 0; target = null; }
    }
    const len = Math.hypot(mx, mz), before = { ...pos };
    if (len) {
      move("x", mx / len * SPEED * dt); move("z", mz / len * SPEED * dt);
      hero.rotation.y = Math.atan2(mx, mz);
    }
    const walked = Math.hypot(pos.x - before.x, pos.z - before.z), was = Math.floor(stride / 1.4);
    stride += walked;
    const cx = Math.round(pos.x / CELL), cy = Math.round(-pos.z / CELL);
    here = [cx, cy];
    if (Math.floor(stride / 1.4) !== was) sound.step();
    sound.update(Object.keys(DIRS).map(d => sideAt(cx, cy, d)).filter(k => k !== "open"), t);
    if (cellKey !== cx + "," + cy) {
      cellKey = cx + "," + cy;
      if (world) scene.remove(world);
      world = buildLand(cx, cy); scene.add(world);
      label.textContent = "Surface (" + cx + ", " + cy + ")";
      build.hidden = !!squares[cx + "," + cy]; panel.style.display = "none";
      drawMap(cx, cy, startX, startY);
    }
    const swing = walked > 0.001 ? Math.sin(stride * 2.6) * 0.75 : 0;
    legL.rotation.x = swing; legR.rotation.x = -swing; armL.rotation.x = -swing * 0.85; armR.rotation.x = swing * 0.85;
    hero.position.set(pos.x, walked > 0.001 ? Math.abs(Math.sin(stride * 2.2)) * 0.08 : 0, pos.z);
    // walk back onto the hatch to go down
    const fromHatch = Math.hypot(pos.x - sx, pos.z - sz);
    if (fromHatch > 2) armed = true;
    camera.aspect = (view.container.clientWidth || 4) / (view.container.clientHeight || 3); camera.updateProjectionMatrix();
    camera.position.set(pos.x, 15, pos.z + 13); camera.lookAt(pos.x, 0, pos.z - 1);
    view.renderer.render(scene, camera);
    if (armed && fromHatch < 0.7) leave();
  });
}

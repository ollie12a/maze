// The surface world: an outdoor maze where forests, sea, cliffs and buildings take the place of walls.
// It is worked out from the grid position, so every visitor sees the same land and nothing needs saving.
// Surface square (x, y) sits directly above dungeon room (x, y).
import * as THREE from "three";

const CELL = 10, HALF = 5, SPEED = 4.5, VIEW = 3;
const KINDS = ["forest", "sea", "cliff", "town"];
const NAMES = { forest: "Among the trees", sea: "By the sea", cliff: "Beneath the cliffs", town: "In the village" };

// ---- the land ----------------------------------------------------------------
function hash(x, y, s) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// Every square opens north or east, so you can never be shut in. Some edges also open at random.
const openNorth = (x, y) => hash(x, y, 1) < 0.5 || hash(x, y, 2) < 0.35;
const openEast = (x, y) => hash(x, y, 1) >= 0.5 || hash(x, y, 3) < 0.35;
const isOpen = (x, y, d) => d === "n" ? openNorth(x, y) : d === "s" ? openNorth(x, y - 1) : d === "e" ? openEast(x, y) : openEast(x - 1, y);
// Scenery comes in patches of 3 x 3 squares, so a coast or a village hangs together.
const kindAt = (x, y) => KINDS[(hash(Math.floor(x / 3), Math.floor(y / 3), 9) * 4) | 0];

// ---- shared shapes and colours -------------------------------------------------
const mat = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, flatShading: true, ...extra });
const box = new THREE.BoxGeometry(1, 1, 1), cone = new THREE.ConeGeometry(1, 1, 8),
      trunk = new THREE.CylinderGeometry(0.2, 0.28, 1, 6), rock = new THREE.DodecahedronGeometry(1),
      roof = new THREE.ConeGeometry(1, 1, 4).rotateY(Math.PI / 4);
const M = {
  grass: mat(0x6fa84f), sand: mat(0xd9c48a), stone: mat(0x8d8f86), cobble: mat(0xa99f92),
  leaf: mat(0x2f6b3a), leaf2: mat(0x3f8244), bark: mat(0x6a4527), water: mat(0x2f86b5, { roughness: 0.25 }),
  foam: mat(0xe8f6ff), cliff: mat(0x77716a), cliff2: mat(0x8a8178), wall: mat(0xe9dcc0), roof: mat(0xa2503f),
  door: mat(0x3b2a1a), iron: mat(0x2f3236), gold: mat(0xd4a640),
};
const GROUND = { forest: M.grass, sea: M.sand, cliff: M.stone, town: M.cobble };

function put(parent, geo, m, x, y, z, sx, sy, sz) {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z); o.scale.set(sx, sy, sz); parent.add(o);
  return o;
}
function tree(g, x, z, s) {
  put(g, trunk, M.bark, x, s * 0.6, z, s, s * 1.2, s);
  put(g, cone, s > 1 ? M.leaf : M.leaf2, x, s * 2, z, s * 1.1, s * 2.2, s * 1.1);
}
// One barrier between two squares. It runs along x; turn the group for the other direction.
function barrier(kind, seed, waves) {
  const g = new THREE.Group();
  if (kind === "forest") for (let i = 0; i < 5; i++) tree(g, -4 + i * 2, (hash(seed, i, 4) - 0.5), 0.8 + hash(seed, i, 5) * 0.7);
  if (kind === "sea") {
    put(g, box, M.water, 0, 0.06, 0, CELL, 0.12, 2.2);
    for (const z of [-1.15, 1.15]) put(g, box, M.foam, 0, 0.08, z, CELL, 0.1, 0.16);
    for (let i = 0; i < 4; i++) waves.push(put(g, box, M.foam, -3.6 + i * 2.4, 0.15, (hash(seed, i, 6) - 0.5) * 1.4, 1, 0.07, 0.14));
  }
  if (kind === "cliff") for (let i = 0; i < 5; i++) {
    const h = 1.2 + hash(seed, i, 7) * 1.4;
    put(g, rock, i % 2 ? M.cliff : M.cliff2, -4 + i * 2, h * 0.6, 0, 1.35, h, 1).rotation.y = i * 1.7;
  }
  if (kind === "town") for (const x of [-2.5, 2.5]) {
    const h = 1.8 + hash(seed, x | 0, 8);
    put(g, box, M.wall, x, h / 2, 0, 4.4, h, 1.8);
    put(g, roof, M.roof, x, h + 0.7, 0, 3.3, 1.4, 1.5);
    put(g, box, M.door, x, 0.6, 0.93, 0.7, 1.2, 0.08);
  }
  return g;
}
function buildLand(cx, cy) {
  const land = new THREE.Group(), waves = [];
  for (let x = cx - VIEW; x <= cx + VIEW; x++) for (let y = cy - VIEW; y <= cy + VIEW; y++) {
    const wx = x * CELL, wz = -y * CELL, kind = kindAt(x, y);
    put(land, box, GROUND[kind], wx, -0.5, wz, CELL, 1, CELL);
    tree(land, wx + HALF, wz - HALF, 0.9); // a tree marks every corner
    if (!openNorth(x, y)) { const b = barrier(kind, x * 91 + y, waves); b.position.set(wx, 0, wz - HALF); land.add(b); }
    if (!openEast(x, y)) { const b = barrier(kind, x + y * 57, waves); b.position.set(wx + HALF, 0, wz); b.rotation.y = Math.PI / 2; land.add(b); }
  }
  return { land, waves };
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
  const beds = { sea: bed("lowpass", 700), forest: bed("highpass", 3500), cliff: bed("bandpass", 350), town: bed("lowpass", 250) };
  const note = (from, to, dur, gain, type = "sine", delay = 0) => {
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + delay;
    o.type = type; o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.05);
  };
  let next = 0;
  return {
    update(kind, t) {
      out.gain.value = prefs.sfx ? 0.7 : 0;
      const level = { sea: 0.25 + 0.18 * Math.sin(t * 0.8), forest: 0.04 + 0.015 * Math.sin(t * 1.3), cliff: 0.45 + 0.25 * Math.sin(t * 0.5), town: 0.12 };
      for (const k in beds) beds[k].g.gain.setTargetAtTime(k === kind ? level[k] : 0, ac.currentTime, 0.5);
      beds.cliff.f.frequency.value = 350 + 150 * Math.sin(t * 0.37);
      if (t < next) return;
      next = t + 1.5 + Math.random() * 3;
      if (kind === "forest") for (let i = 0; i < 3; i++) note(2600 + Math.random() * 900, 3800, 0.12, 0.09, "sine", i * 0.15);
      if (kind === "sea") for (let i = 0; i < 2; i++) note(1500, 900, 0.35, 0.07, "triangle", i * 0.4); // gulls
      if (kind === "cliff") note(900, 700, 0.8, 0.04, "triangle"); // a distant hawk
      if (kind === "town") { note(660, 655, 2, 0.09); note(1320, 1310, 1.2, 0.03); } // a bell
    },
    step(kind) {
      if (!prefs.sfx) return;
      const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), t = ac.currentTime;
      s.buffer = noiseBuf; f.type = "bandpass"; f.frequency.value = { forest: 900, sea: 500, cliff: 2000, town: 1600 }[kind];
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
  scene.background = new THREE.Color(0x9fd4f5);
  scene.fog = new THREE.Fog(0x9fd4f5, 30, 52);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6b7a55, 1.8));
  const sun = new THREE.DirectionalLight(0xfff0d0, 1.6); sun.position.set(8, 14, 6); scene.add(sun);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  const hero = view.hero.root.clone(); hero.visible = true; scene.add(hero);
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

  const pos = { x: sx, z: sz + 2 }, held = new Set(), canvas = view.renderer.domElement;
  const KEYS = { arrowup: "n", w: "n", arrowdown: "s", s: "s", arrowleft: "w", a: "w", arrowright: "e", d: "e" };
  const ray = new THREE.Raycaster(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let target = null, pointing = false, world = null, cellKey = "", last = performance.now(), t = 0, stride = 0, armed = false, finished = false;

  const onKey = e => {
    const k = KEYS[e.key.toLowerCase()];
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
    finished = true; clearInterval(watch); sound.stop(); ui.remove();
    removeEventListener("keydown", onKey, true); removeEventListener("keyup", onKey, true);
    removeEventListener("pointerup", onUp); removeEventListener("blur", onBlur);
    canvas.removeEventListener("pointerdown", onDown); canvas.removeEventListener("pointermove", onMove);
  }
  function leave() {
    if (finished) return;
    cleanup();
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
    if (Math.abs(next) > 3.6 && (!isOpen(cx, cy, dir) || Math.abs(other) > 3.6)) next = Math.max(-3.6, Math.min(3.6, next));
    pos[axis] += next - l;
  }

  view.renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt;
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
    const cx = Math.round(pos.x / CELL), cy = Math.round(-pos.z / CELL), kind = kindAt(cx, cy);
    if (Math.floor(stride / 1.4) !== was) sound.step(kind);
    sound.update(kind, t);
    if (cellKey !== cx + "," + cy) {
      cellKey = cx + "," + cy;
      if (world) scene.remove(world.land);
      world = buildLand(cx, cy); scene.add(world.land);
      label.textContent = NAMES[kind] + " (" + cx + ", " + cy + ")";
    }
    world.waves.forEach((w, i) => { w.position.y = 0.12 + 0.07 * Math.sin(t * 2 + i); });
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

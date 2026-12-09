// 3D room view: a small stone room built from the room's design, with a character you can walk
// around it. Doors are real gaps in the walls; walking through one tells the page to change rooms.
//
// The page talks to this file through RoomView:
//   new RoomView(container, { walls, lights, onExit(dir, roomId), onUnbuilt(dir) })  (onExit is called when the
//   character walks through a door that leads to a built room)
//   view.setRoom(room, { enterFrom })   draw a room (and walk in through the door you came from)
//   view.walkToDoor(dir)                send the character to a door (used by the door buttons)
//   view.fadeOut() / view.setInputEnabled(bool) / view.cancelUnbuilt() / view.cancelBusy()
import * as THREE from "three";

// ---- sizes (1 unit is roughly a metre) -----------------------------------------------------
const HALF = 5;            // the room's floor runs from -5 to 5 in x and z
const T = 0.5;             // wall thickness
const WALL_H = 4;          // back and side walls
const FRONT_H = 1.3;       // the wall nearest the camera is low so you can see over it
const DOOR_W = 2.4, DOOR_H = 3, CORRIDOR = 3.2;
const R = 0.35;            // the character's radius
const LANE = DOOR_W / 2 - R;
const SPEED = 4.2;
// Direction each side of the room faces. North is away from the camera (-z), like the minimap.
const OUT = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const SIDES = Object.keys(OUT);
const UNBUILT_STOP = HALF - 0.45;   // you stop here, in front of an unbuilt doorway
const CORRIDOR_END = HALF + T + CORRIDOR - 0.6;

// ---- small helpers -------------------------------------------------------------------------
function rng(seed) { // tiny seeded random generator so textures look the same every time
  let a = seed >>> 0;
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const c = k => Math.max(0, Math.min(255, Math.round(((n >> k) & 255) * f)));
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}
function canvas(size) { const c = document.createElement("canvas"); c.width = c.height = size; return c; }

// Textures are made once per material and shared by every room.
const shared = new Set();
const cache = new Map();
function share(x) { shared.add(x); return x; }

function stoneTextures(key, mat, seed, bw, bh, dark) {
  const id = key + bw + bh + dark;
  if (cache.has(id)) return cache.get(id);
  const S = 512, c = canvas(S), g = c.getContext("2d"), b = canvas(S), bg = b.getContext("2d"), r = rng(seed);
  g.fillStyle = mat.mortar; g.fillRect(0, 0, S, S);
  bg.fillStyle = "#1c1c1c"; bg.fillRect(0, 0, S, S);
  const stagger = bw !== bh; // brick walls are staggered, floor flagstones are in a grid
  for (let row = 0; row < S / bh; row++) {
    for (let col = -1; col < S / bw + 1; col++) {
      const x = col * bw + (stagger ? (row % 2) * bw / 2 : 0), y = row * bh;
      g.fillStyle = shade(mat.shades[(r() * 3) | 0], dark * (0.88 + r() * 0.24));
      g.fillRect(x + 2, y + 2, bw - 4, bh - 4);
      const lum = 150 + (r() * 90 | 0);
      bg.fillStyle = `rgb(${lum},${lum},${lum})`; bg.fillRect(x + 2, y + 2, bw - 4, bh - 4);
    }
  }
  for (let i = 0; i < 2600; i++) { // grain
    g.fillStyle = r() < 0.5 ? "rgba(0,0,0,.10)" : "rgba(255,255,255,.07)";
    g.fillRect(r() * S, r() * S, 1 + r() * 3, 1 + r() * 2);
  }
  if (mat.moss) for (let i = 0; i < 34; i++) {
    const x = r() * S, y = r() * S, rad = 14 + r() * 36, gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, "rgba(86,138,64,.6)"); gr.addColorStop(1, "rgba(86,138,64,0)");
    g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  const map = new THREE.CanvasTexture(c), bump = new THREE.CanvasTexture(b);
  for (const t of [map, bump]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; share(t); }
  map.colorSpace = THREE.SRGBColorSpace;
  const out = { map, bump };
  cache.set(id, out);
  return out;
}

// A soft round glow, used for flames
function glowTexture() {
  if (cache.has("glow")) return cache.get("glow");
  const c = canvas(64), g = c.getContext("2d"), gr = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  gr.addColorStop(0, "rgba(255,255,220,1)"); gr.addColorStop(0.35, "rgba(255,190,80,.8)"); gr.addColorStop(1, "rgba(255,120,20,0)");
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = share(new THREE.CanvasTexture(c)); t.colorSpace = THREE.SRGBColorSpace;
  cache.set("glow", t); return t;
}
function labelSprite(text) {
  const c = document.createElement("canvas"); c.width = 512; c.height = 128;
  const g = c.getContext("2d");
  g.fillStyle = "rgba(20,16,10,.78)"; g.beginPath(); g.roundRect(8, 16, 496, 96, 20); g.fill();
  g.strokeStyle = "#e0a043"; g.lineWidth = 5; g.stroke();
  g.fillStyle = "#ffcf7a"; g.font = "bold 46px system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(text, 256, 66);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false }));
  s.scale.set(1.9, 0.48, 1);
  return s;
}

// A box whose texture coordinates follow its size, so bricks stay the same size on every wall
function block(w, h, d, material, tile = 4) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv;
  const faces = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) {
    const k = f * 4 + i;
    uv.setXY(k, uv.getX(k) * faces[f][0] / tile, uv.getY(k) * faces[f][1] / tile);
  }
  return new THREE.Mesh(g, material);
}
const std = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });

// ---- the hero ------------------------------------------------------------------------------
function makeHero() {
  const root = new THREE.Group();
  const tunic = std(0x3a6ea5), skin = std(0xf0c8a0, { roughness: 0.6 }), brown = std(0x5a3b22),
        hat = std(0x6b3fa0), boots = std(0x3b2a20), black = std(0x111111);
  const add = (geo, mat, x, y, z, parent = root) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; };
  const body = new THREE.Group(); root.add(body);
  add(new THREE.BoxGeometry(0.5, 0.6, 0.32), tunic, 0, 0.88, 0, body);
  add(new THREE.BoxGeometry(0.53, 0.08, 0.35), brown, 0, 0.66, 0, body);
  add(new THREE.SphereGeometry(0.2, 20, 14), skin, 0, 1.36, 0, body);
  add(new THREE.CylinderGeometry(0.36, 0.36, 0.04, 22), hat, 0, 1.5, 0, body);
  add(new THREE.ConeGeometry(0.23, 0.55, 20), hat, 0, 1.8, 0, body);
  add(new THREE.SphereGeometry(0.032, 8, 8), black, -0.07, 1.38, 0.18, body);
  add(new THREE.SphereGeometry(0.032, 8, 8), black, 0.07, 1.38, 0.18, body);
  const limb = (x, y, w, h, mat, handMat) => {
    const pivot = new THREE.Group(); pivot.position.set(x, y, 0); body.add(pivot);
    add(new THREE.BoxGeometry(w, h, w * 1.1), mat, 0, -h / 2, 0, pivot);
    if (handMat) add(new THREE.SphereGeometry(0.085, 10, 8), handMat, 0, -h - 0.02, 0, pivot);
    return pivot;
  };
  const legL = limb(-0.12, 0.58, 0.19, 0.58, boots), legR = limb(0.12, 0.58, 0.19, 0.58, boots);
  const armL = limb(-0.33, 1.14, 0.14, 0.5, tunic, skin), armR = limb(0.33, 1.14, 0.14, 0.5, tunic, skin);
  const lantern = new THREE.PointLight(0xffd9a0, 0, 10, 2); lantern.position.set(0, 1.7, 0.4); root.add(lantern);
  const blob = new THREE.Mesh(new THREE.CircleGeometry(0.42, 20),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.position.y = 0.02;
  return { root, body, legL, legR, armL, armR, lantern, blob };
}

// ---- building a room -----------------------------------------------------------------------
function buildRoom(room, palettes) {
  const style = room.style, wallMat = palettes.walls[style.wall];
  const group = new THREE.Group(), colliders = [], doors = {}, ticks = [];
  const wt = stoneTextures("wall" + style.wall, wallMat, 11, 64, 32, 1);
  const ft = stoneTextures("floor" + style.wall, wallMat, 29, 128, 128, 0.62);
  const wall = share(new THREE.MeshStandardMaterial({ map: wt.map, bumpMap: wt.bump, bumpScale: 3, roughness: 0.95 }));
  const floorMat = share(new THREE.MeshStandardMaterial({ map: ft.map, bumpMap: ft.bump, bumpScale: 2, roughness: 0.9 }));
  const wood = share(std(0x5a3b22)), grey = share(std(0x8f959a)), darkStone = share(std(0x2a2b30));

  // Floor
  const floorGeo = new THREE.PlaneGeometry(HALF * 2, HALF * 2);
  floorGeo.attributes.uv.array.forEach((v, i, a) => { a[i] = v * HALF * 2 / 4; });
  const floor = new THREE.Mesh(floorGeo, floorMat); floor.rotation.x = -Math.PI / 2; group.add(floor);

  // Walls, door frames and what lies beyond each doorway
  for (const side of SIDES) {
    const [ox, oz] = OUT[side];
    const state = room.exits[side] === undefined ? null : (room.exits[side] === null ? "unbuilt" : "built");
    const h = side === "south" ? FRONT_H : WALL_H;
    const len = (side === "north" || side === "south") ? HALF * 2 + T * 2 : HALF * 2;
    const g = new THREE.Group();            // local +z points out of the room, local z = 0 is the inside face
    g.position.set(ox * HALF, 0, oz * HALF); g.rotation.y = Math.atan2(ox, oz);
    group.add(g);
    const piece = (w, hh, x, y) => { const m = block(w, hh, T, wall); m.position.set(x, y, T / 2); g.add(m); };
    if (!state) { piece(len, h, 0, h / 2); continue; }

    const side_w = (len - DOOR_W) / 2;
    piece(side_w, h, -(DOOR_W / 2 + side_w / 2), h / 2);
    piece(side_w, h, DOOR_W / 2 + side_w / 2, h / 2);
    if (h > DOOR_H) piece(DOOR_W, h - DOOR_H, 0, DOOR_H + (h - DOOR_H) / 2);

    // wooden frame and a worn threshold stone
    for (const sx of [-1, 1]) {
      const post = block(0.24, Math.min(h, DOOR_H + 0.1), T + 0.12, wood, 1);
      post.position.set(sx * (DOOR_W / 2 + 0.12), Math.min(h, DOOR_H + 0.1) / 2, T / 2); g.add(post);
    }
    if (h > DOOR_H) { const b = block(DOOR_W + 0.48, 0.24, T + 0.12, wood, 1); b.position.set(0, DOOR_H + 0.12, T / 2); g.add(b); }
    const slab = block(DOOR_W, 0.05, T, grey, 1); slab.position.set(0, 0.025, T / 2); g.add(slab);

    const ch = side === "south" ? FRONT_H : 3.2;
    const hitH = Math.min(h, DOOR_H);
    const hit = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W + 0.6, hitH + 0.4),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    hit.position.set(0, hitH / 2, -0.15); hit.userData.dir = side; g.add(hit);

    if (state === "built") {
      const cf = block(DOOR_W, 0.1, CORRIDOR, darkStone, 2); cf.position.set(0, -0.05, T + CORRIDOR / 2); g.add(cf);
      for (const sx of [-1, 1]) {
        const cw = block(0.3, ch, CORRIDOR, wall); cw.position.set(sx * (DOOR_W / 2 + 0.15), ch / 2, T + CORRIDOR / 2); g.add(cw);
      }
      const end = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W + 0.6, ch), new THREE.MeshBasicMaterial({ color: 0x000000 }));
      end.position.set(0, ch / 2, T + CORRIDOR); end.rotation.y = Math.PI; g.add(end);
    } else {
      // An unbuilt doorway: boarded up, with an amber glow and a sign
      const dark = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W, hitH), new THREE.MeshBasicMaterial({ color: 0x050403 }));
      dark.position.set(0, hitH / 2, T + 0.05); dark.rotation.y = Math.PI; g.add(dark);
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W, hitH),
        new THREE.MeshBasicMaterial({ color: 0xffa726, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
      glow.position.set(0, hitH / 2, T / 2); g.add(glow);
      const ys = side === "south" ? [0.35, 0.8] : [0.7, 1.5, 2.3];
      ys.forEach((y, i) => {
        const p = block(DOOR_W + 0.3, 0.18, 0.08, wood, 1); p.position.set(0, y, T / 2 - 0.05); p.rotation.z = (i % 2 ? 1 : -1) * 0.05; g.add(p);
      });
      const light = new THREE.PointLight(0xffa726, 6, 7, 2); light.position.set(0, 1.4, -0.7); g.add(light);
      const label = labelSprite("Unbuilt: build here");
      label.position.set(0, side === "south" ? FRONT_H + 0.7 : DOOR_H + 0.4, -1.0); g.add(label);
      ticks.push(t => { glow.material.opacity = 0.24 + 0.1 * Math.sin(t * 2.4); light.intensity = 5 + 1.5 * Math.sin(t * 2.4); });
    }
    doors[side] = { state, hit };
  }

  // Lighting
  const L = palettes.lights[style.light];
  const flames = [];
  const flame = (x, y, z, size, color, intensity, dist) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    s.position.set(x, y, z); s.scale.set(size, size * 1.3, 1); group.add(s);
    const l = new THREE.PointLight(color, intensity, dist, 2); l.position.set(x, y, z); group.add(l);
    flames.push({ s, l, size, base: intensity, seed: Math.random() * 20 });
  };
  const ambient = { torch: 0.9, candles: 0.8, crystals: 0.75, dark: 0.16 }[style.light];
  if (style.light === "torch") {
    for (const [x, z, a] of [[-3.3, -HALF, 0], [3.3, -HALF, 0], [-HALF, 3, Math.PI / 2], [HALF, 3, -Math.PI / 2]]) {
      const inX = x === -HALF ? 0.12 : x === HALF ? -0.12 : 0, inZ = z === -HALF ? 0.12 : 0;
      const br = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 0.7, 8), wood); br.position.set(x + inX, 2.1, z + inZ); group.add(br);
      flame(x + inX * 2.4, 2.65, z + inZ * 2.4, 0.9, 0xffa24a, 34, 14);
    }
  } else if (style.light === "candles") {
    for (const [cx, cz] of [[-3.8, 3.6], [3.8, 3.6], [-3.7, -3.5], [3.7, -3.5]]) {
      const wax = std(0xefe6d0, { roughness: 0.6 });
      [[0, 0, 0.42], [0.28, 0.12, 0.3], [-0.2, 0.25, 0.22]].forEach(([dx, dz, hh]) => {
        const c = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, hh, 10), wax); c.position.set(cx + dx, hh / 2, cz + dz); group.add(c);
      });
      flame(cx, 0.62, cz, 0.38, 0xffd98a, 12, 10);
    }
  } else if (style.light === "crystals") {
    const mat = new THREE.MeshStandardMaterial({ color: 0x9be4ff, emissive: 0x39b8f0, emissiveIntensity: 1.7, roughness: 0.25, flatShading: true });
    for (const [cx, cz] of [[-3.8, 3.4], [3.9, 3.2], [-3.7, -3.6], [3.7, -3.7]]) {
      [[0, 0, 1.0, 0.0], [0.4, 0.2, 0.65, 0.35], [-0.35, 0.25, 0.5, -0.4]].forEach(([dx, dz, hh, tilt]) => {
        const c = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), mat);
        c.scale.set(1, hh / 0.28 * 0.5 * 1.6, 1); c.position.set(cx + dx, hh * 0.5, cz + dz); c.rotation.z = tilt; group.add(c);
      });
      const l = new THREE.PointLight(0x5fd0ff, 22, 11, 2); l.position.set(cx, 1.1, cz); group.add(l);
      flames.push({ s: null, l, size: 0, base: 22, seed: Math.random() * 20, crystal: true });
    }
  }
  ticks.push(t => {
    for (const f of flames) {
      const w = f.crystal ? 0.92 + 0.08 * Math.sin(t * 1.7 + f.seed) : 0.86 + 0.14 * Math.sin(t * 13 + f.seed) + 0.07 * Math.sin(t * 29 + f.seed * 2);
      f.l.intensity = f.base * w;
      if (f.s) f.s.scale.set(f.size * (0.92 + 0.1 * w), f.size * 1.3 * (0.9 + 0.14 * w), 1);
    }
  });

  // Something in the middle of the room
  if (style.feature === "fountain") {
    const cyl = (rt, rb, hh, y, mat, seg = 32) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, hh, seg), mat); m.position.y = y; group.add(m); return m; };
    cyl(1.55, 1.65, 0.55, 0.275, share(std(0x8f959a)));
    const water = new THREE.MeshStandardMaterial({ color: 0x4aa3d8, emissive: 0x0e4468, emissiveIntensity: 0.8, roughness: 0.1, metalness: 0.1 });
    cyl(1.35, 1.35, 0.06, 0.52, water);
    cyl(0.18, 0.24, 1.3, 0.95, share(std(0x7d8286)), 16);
    cyl(0.72, 0.36, 0.22, 1.55, share(std(0x8d9296)), 24);
    cyl(0.55, 0.55, 0.04, 1.62, water, 24);
    const N = 70, pos = new Float32Array(N * 3), pts = new THREE.Points(new THREE.BufferGeometry(),
      new THREE.PointsMaterial({ color: 0xcfeeff, size: 0.09, transparent: true, opacity: 0.9, depthWrite: false }));
    pts.geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3)); pts.frustumCulled = false; group.add(pts);
    ticks.push(t => {
      for (let i = 0; i < N; i++) {
        const u = (t * 0.7 + i / N) % 1, ang = (i * 2.399) % (Math.PI * 2), rr = 1.15 * u * (0.55 + 0.45 * ((i * 7) % 5) / 4);
        pos[i * 3] = Math.cos(ang) * rr; pos[i * 3 + 1] = 1.65 + 1.1 * u - 2.0 * u * u; pos[i * 3 + 2] = Math.sin(ang) * rr;
      }
      pts.geometry.attributes.position.needsUpdate = true;
      water.emissiveIntensity = 0.75 + 0.15 * Math.sin(t * 2);
    });
    colliders.push({ x: 0, z: 0, r: 1.75 });
  } else if (style.feature === "statue") {
    const stone = share(std(0x9aa0a4)), base = share(std(0x7a7f83));
    const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); group.add(m); return m; };
    add(new THREE.BoxGeometry(1.2, 0.8, 1.2), base, 0, 0.4, 0);
    add(new THREE.BoxGeometry(1.4, 0.12, 1.4), base, 0, 0.86, 0);
    add(new THREE.CylinderGeometry(0.3, 0.42, 1.4, 14), stone, 0, 1.62, 0);
    add(new THREE.SphereGeometry(0.24, 18, 14), stone, 0, 2.5, 0);
    const arm = add(new THREE.BoxGeometry(0.15, 0.8, 0.15), stone, 0.42, 2.45, 0); arm.rotation.z = -0.5;
    colliders.push({ x: 0, z: 0, r: 1.0 });
  } else if (style.feature === "pillars") {
    const stone = share(std(0x868b8f)), cap = share(std(0x767b7f));
    for (const [px, pz] of [[-3, -2.6], [3, -2.6], [-3, 2.6], [3, 2.6]]) {
      const add = (geo, mat, y) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, y, pz); group.add(m); };
      add(new THREE.CylinderGeometry(0.42, 0.46, 3.5, 18), stone, 1.75);
      add(new THREE.BoxGeometry(1.15, 0.26, 1.15), cap, 3.63);
      add(new THREE.BoxGeometry(1.1, 0.24, 1.1), cap, 0.12);
      colliders.push({ x: px, z: pz, r: 0.58 });
    }
  }

  return { group, colliders, doors, ticks, ambient, lantern: style.light === "dark" ? 24 : 3, lightColor: L.glow };
}

// ---- the view ------------------------------------------------------------------------------
export class RoomView {
  static supported() {
    try { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); }
    catch { return false; }
  }

  constructor(container, { walls, lights, onExit, onUnbuilt }) {
    this.container = container; this.palettes = { walls, lights }; this.onExit = onExit; this.onUnbuilt = onUnbuilt;
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    this.renderer.domElement.style.cssText = "display:block;width:100%;height:100%;touch-action:manipulation";
    container.append(this.renderer.domElement);
    this.fade = document.createElement("div");
    this.fade.style.cssText = "position:absolute;inset:0;background:#0b0f10;opacity:1;transition:opacity .24s ease;pointer-events:none";
    container.append(this.fade);

    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color(0x0b0f10);
    this.camera = new THREE.PerspectiveCamera(37, 4 / 3, 0.1, 80);
    this.hemi = new THREE.HemisphereLight(0xbfc9d6, 0x1a1512, 0.8); this.scene.add(this.hemi);
    this.hero = makeHero(); this.scene.add(this.hero.root, this.hero.blob);
    this.room = null; this.keys = new Set(); this.inputOn = true; this.busy = false;
    this.mode = "free"; this.path = []; this.armed = true; this.facing = 0; this.walkPhase = 0;
    this.pos = { x: 0, z: 3.4 }; this.dollyStart = 0; this.t = 0; this.fadedOut = true;
    this.raycaster = new THREE.Raycaster(); this.floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    new ResizeObserver(() => this.resize()).observe(container); this.resize();
    addEventListener("keydown", e => this.key(e, true));
    addEventListener("keyup", e => this.key(e, false));
    addEventListener("blur", () => this.keys.clear());
    this.renderer.domElement.addEventListener("pointerdown", e => this.click(e));
    this.renderer.domElement.addEventListener("pointermove", e => this.hover(e));

    this.last = performance.now();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  resize() {
    const w = this.container.clientWidth || 600, h = this.container.clientHeight || 450;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // ---- input ----
  key(e, down) {
    const map = { arrowup: "n", w: "n", arrowdown: "s", s: "s", arrowleft: "w", a: "w", arrowright: "e", d: "e" };
    const k = map[e.key.toLowerCase()];
    if (!k) return;
    if (down) {
      if (!this.inputOn || e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest("input,textarea,select"))) return;
      e.preventDefault(); this.keys.add(k); this.path = [];
    } else this.keys.delete(k);
  }
  pointer(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
  }
  doorAt(e) {
    if (!this.room) return null;
    this.pointer(e);
    const hits = this.raycaster.intersectObjects(Object.values(this.room.doors).map(d => d.hit), false);
    return hits.length ? hits[0].object.userData.dir : null;
  }
  hover(e) { this.renderer.domElement.style.cursor = this.doorAt(e) ? "pointer" : "default"; }
  click(e) {
    if (!this.inputOn || this.mode !== "free" || !this.room) return;
    const dir = this.doorAt(e);
    if (dir) return this.walkToDoor(dir);
    this.pointer(e);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.floorPlane, p)) return;
    const lim = HALF - R - 0.1;
    this.goTo([Math.max(-lim, Math.min(lim, p.x)), Math.max(-lim, Math.min(lim, p.z))]);
  }

  // ---- paths ----
  plan(from, to) { // a straight line, with a detour around anything solid in the way
    const out = []; let cur = from;
    for (let n = 0; n < 4; n++) {
      const dx = to[0] - cur[0], dz = to[1] - cur[1], len = Math.hypot(dx, dz) || 1, ux = dx / len, uz = dz / len;
      let hit = null, best = Infinity;
      for (const c of this.room.colliders) {
        const t = (c.x - cur[0]) * ux + (c.z - cur[1]) * uz;
        if (t < 0 || t > len) continue;
        const d = Math.abs((c.x - cur[0]) * -uz + (c.z - cur[1]) * ux);
        if (d < c.r + R + 0.1 && t < best) { best = t; hit = c; }
      }
      if (!hit) break;
      const side = ((hit.x - cur[0]) * -uz + (hit.z - cur[1]) * ux) >= 0 ? 1 : -1, rr = hit.r + R + 0.4;
      cur = [hit.x + side * uz * rr, hit.z - side * ux * rr];
      const lim = HALF - R - 0.05;
      cur = [Math.max(-lim, Math.min(lim, cur[0])), Math.max(-lim, Math.min(lim, cur[1]))];
      out.push(cur);
    }
    out.push(to); return out;
  }
  goTo(p) { this.path = this.plan([this.pos.x, this.pos.z], p); }
  walkToDoor(dir) {
    const d = this.room && this.room.doors[dir];
    if (!d || this.mode !== "free" || !this.inputOn) return;
    const [ox, oz] = OUT[dir], at = depth => [ox * depth, oz * depth];
    const depthNow = this.pos.x * ox + this.pos.z * oz, lat = this.pos.x * Math.abs(oz) + this.pos.z * Math.abs(ox);
    const final = at(d.state === "built" ? HALF + 1.4 : UNBUILT_STOP + 0.05);
    const front = at(HALF - 1.3);
    this.keys.clear();
    this.path = (depthNow > HALF - 1.3 && Math.abs(lat) < LANE) ? [final] : [...this.plan([this.pos.x, this.pos.z], front), final];
  }

  // ---- called by the page ----
  fadeOut() {
    if (this.fadedOut) return Promise.resolve();
    this.fadedOut = true; this.fade.style.opacity = 1;
    return new Promise(r => setTimeout(r, this.reduced ? 0 : 240));
  }
  fadeIn() { this.fadedOut = false; requestAnimationFrame(() => { this.fade.style.opacity = 0; }); }
  setInputEnabled(on) { this.inputOn = on; if (!on) this.keys.clear(); }
  cancelBusy() { this.busy = false; this.mode = "free"; this.fadeIn(); }
  cancelUnbuilt() { // the builder was closed: step back from the boarded doorway
    if (!this.room) return;
    this.mode = "free"; this.armed = false; this.busy = false; this.inputOn = true;
    const dir = this.waitingDir; if (!dir) return;
    const [ox, oz] = OUT[dir];
    this.path = [[ox * (HALF - 2.2), oz * (HALF - 2.2)]];
  }

  setRoom(room, { enterFrom } = {}) {
    if (this.room) {
      this.scene.remove(this.room.group);
      this.room.group.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        for (const m of [].concat(o.material || [])) if (!shared.has(m) && m.dispose) m.dispose();
      });
    }
    this.data = room;
    this.room = buildRoom(room, this.palettes); this.scene.add(this.room.group);
    this.hemi.intensity = this.room.ambient;
    this.hero.lantern.intensity = this.room.lantern;
    this.busy = false; this.armed = true; this.inputOn = true; this.keys.clear(); this.path = []; this.waitingDir = null;
    const animate = !this.reduced;
    this.mode = "free";
    const door = enterFrom && this.room.doors[enterFrom];
    if (door && door.state === "built") {
      const [ox, oz] = OUT[enterFrom], inside = [ox * (HALF - 1.9), oz * (HALF - 1.9)];
      this.facing = Math.atan2(-ox, -oz);
      if (animate) {
        this.pos = { x: ox * (HALF + 2.2), z: oz * (HALF + 2.2) }; this.path = [inside]; this.mode = "enter";
      } else this.pos = { x: inside[0], z: inside[1] };
    } else { this.pos = { x: 0, z: 3.4 }; this.facing = 0; }
    this.dollyStart = animate ? this.t : -10;
    this.fadeIn();
  }

  // ---- each frame ----
  frame() {
    const now = performance.now(), dt = Math.min((now - this.last) / 1000, 0.05); this.last = now; this.t += dt;
    if (!this.room) { this.renderer.render(this.scene, this.camera); return; }
    this.move(dt);
    for (const tick of this.room.ticks) tick(this.t);
    this.animateHero(dt); this.placeCamera();
    this.renderer.render(this.scene, this.camera);
  }

  move(dt) {
    let mx = 0, mz = 0;
    if (this.mode === "leave") { mx = this.leave[0]; mz = this.leave[1]; }
    else if (this.mode === "wait") { /* standing at an unbuilt door */ }
    else {
      if (this.mode === "free" && this.inputOn) {
        if (this.keys.has("n")) mz -= 1; if (this.keys.has("s")) mz += 1;
        if (this.keys.has("w")) mx -= 1; if (this.keys.has("e")) mx += 1;
      }
      if (!mx && !mz && this.path.length) {
        const [tx, tz] = this.path[0], dx = tx - this.pos.x, dz = tz - this.pos.z, d = Math.hypot(dx, dz);
        if (d < 0.12) { this.path.shift(); if (!this.path.length && this.mode === "enter") this.mode = "free"; }
        else { mx = dx / d; mz = dz / d; }
      }
    }
    const len = Math.hypot(mx, mz);
    const before = { ...this.pos };
    if (len > 0) {
      mx /= len; mz /= len;
      const step = Math.min(SPEED * dt, this.path.length && !this.keys.size ? Math.hypot(this.path[0][0] - this.pos.x, this.path[0][1] - this.pos.z) : 1e9);
      const p = this.resolve(this.pos.x + mx * step, this.pos.z + mz * step);
      this.pos.x = p[0]; this.pos.z = p[1];
      const want = Math.atan2(mx, mz); let diff = want - this.facing;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff)); this.facing += diff * Math.min(1, dt * 14);
    }
    this.speed = Math.hypot(this.pos.x - before.x, this.pos.z - before.z) / (dt || 1);
    if (this.mode === "free") this.checkDoors();
  }

  resolve(x, z) {
    for (const c of this.room.colliders) {
      let dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz); const min = c.r + R;
      if (d < min) { if (d < 1e-4) { dx = 1; dz = 0; d = 1; } x = c.x + dx / d * min; z = c.z + dz / d * min; }
    }
    const lim = HALF - R;
    for (const side of SIDES) {
      const [ox, oz] = OUT[side], door = this.room.doors[side];
      const depth = x * ox + z * oz, lat = x * Math.abs(oz) + z * Math.abs(ox);
      let max = lim;
      if (door && Math.abs(lat) <= LANE) max = door.state === "built" ? CORRIDOR_END : UNBUILT_STOP;
      if (depth > max) { x += (max - depth) * ox; z += (max - depth) * oz; }
    }
    return [x, z];
  }

  checkDoors() {
    for (const side of SIDES) {
      const door = this.room.doors[side]; if (!door) continue;
      const [ox, oz] = OUT[side], depth = this.pos.x * ox + this.pos.z * oz, lat = this.pos.x * Math.abs(oz) + this.pos.z * Math.abs(ox);
      if (Math.abs(lat) > LANE + 0.2) continue;
      if (door.state === "built" && depth > HALF + 0.3 && !this.busy) {
        this.busy = true; this.mode = "leave"; this.leave = [ox, oz]; this.keys.clear(); this.path = [];
        this.fadeOut(); this.onExit(side, this.data.exits[side]);
      } else if (door.state === "unbuilt" && depth >= UNBUILT_STOP - 0.03 && this.armed) {
        this.armed = false; this.mode = "wait"; this.waitingDir = side; this.keys.clear(); this.path = [];
        this.onUnbuilt(side);
      } else if (door.state === "unbuilt" && depth < HALF - 1.2 && !this.armed && this.mode === "free") this.armed = true;
    }
  }

  animateHero(dt) {
    const h = this.hero, moving = this.speed > 0.3;
    if (moving) this.walkPhase += this.speed * dt * 2.6;
    const sw = moving ? Math.sin(this.walkPhase) : 0, k = moving ? 1 : 0;
    h.legL.rotation.x = sw * 0.75 * k; h.legR.rotation.x = -sw * 0.75 * k;
    h.armL.rotation.x = -sw * 0.65 * k; h.armR.rotation.x = sw * 0.65 * k;
    const bob = moving ? Math.abs(Math.cos(this.walkPhase)) * 0.06 : Math.sin(this.t * 2) * 0.012;
    h.body.position.y = bob;
    h.root.position.set(this.pos.x, 0, this.pos.z); h.root.rotation.y = this.facing;
    h.blob.position.set(this.pos.x, 0.02, this.pos.z); h.blob.scale.setScalar(1 - bob * 1.2);
  }

  placeCamera() {
    const u = Math.min(1, (this.t - this.dollyStart) / 1.1), e = 1 - Math.pow(1 - u, 3);
    const px = this.pos.x * 0.06, pz = this.pos.z * 0.04;
    this.camera.position.set(px, 6.5 + (12.8 - 6.5) * e, 15.6 + (13.6 - 15.6) * e + pz);
    this.camera.lookAt(px * 0.5, 1.1 + 0.6 * (1 - e), 0.3 * e);
  }
}

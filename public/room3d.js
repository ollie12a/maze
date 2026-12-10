// 3D room view: a small stone room built from the room's design, with a character you can walk
// around it. Doors are real gaps in the walls; walking through one tells the page to change rooms.
//
// The page talks to this file through RoomView:
//   new RoomView(container, { walls, lights, models, onExit(dir, roomId), onUnbuilt(dir), preview })
//   (onExit is called when the character walks through a door that leads to a built room;
//    preview: true makes a non-interactive copy used for the build form)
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
// Spiral staircase: climbs 1.25 turns around a central column to a platform
const STAIR_R = 1.15, STAIR_TURNS = 1.25, STAIR_BASE_Y = 0.15, STAIR_TOP_Y = 3.28, FOOT_R = 1.95, CLIMB_TIME = 3.4;
function stairPose(t) { // where the character is, t = 0 at the foot of the stairs and 1 at the top
  const A = 0.1, B = 0.92;
  if (t < A) { const k = t / A; return { x: 0, z: FOOT_R + (STAIR_R - FOOT_R) * k, y: STAIR_BASE_Y * k }; }
  const u = Math.min(1, (t - A) / (B - A)), th = u * STAIR_TURNS * Math.PI * 2;
  const r = t > B ? STAIR_R + (0.55 - STAIR_R) * ((t - B) / (1 - B)) : STAIR_R;
  return { x: Math.sin(th) * r, z: Math.cos(th) * r, y: STAIR_BASE_Y + u * (STAIR_TOP_Y - STAIR_BASE_Y) };
}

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
const shared = new Set();      // materials and textures we must never dispose of
const keep = new Set();        // geometries that belong to cached models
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

function makeTexture(canvasA, canvasB) {
  const map = new THREE.CanvasTexture(canvasA), bump = canvasB ? new THREE.CanvasTexture(canvasB) : null;
  for (const t of [map, bump]) if (t) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; share(t); }
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, bump };
}

// Floors: flagstones and chequered tiles borrow the wall's colours; planks and earth are their own thing.
function floorTextures(type, wallKey, wallMat) {
  const id = "floor-" + type + (type === "planks" || type === "dirt" ? "" : wallKey);
  if (cache.has(id)) return cache.get(id);
  let out;
  if (type === "flagstone") out = stoneTextures("floor" + wallKey, wallMat, 29, 128, 128, 0.62);
  else {
    const S = 512, c = canvas(S), g = c.getContext("2d"), b = canvas(S), bg = b.getContext("2d"), r = rng(type === "planks" ? 5 : type === "dirt" ? 9 : 13);
    bg.fillStyle = "#808080"; bg.fillRect(0, 0, S, S);
    if (type === "planks") {
      const woods = ["#7a5230", "#6b4527", "#85592f", "#6f4a2a"];
      for (let row = 0; row < 8; row++) {
        const y = row * 64; let x = -r() * 200;
        while (x < S) {
          const w = 150 + r() * 200;
          g.fillStyle = shade(woods[(r() * 4) | 0], 0.85 + r() * 0.3); g.fillRect(x, y, w, 64);
          { const n = 150 + (r() * 60 | 0); bg.fillStyle = `rgb(${n},${n},${n})`; } bg.fillRect(x + 1, y + 1, w - 2, 62);
          g.fillStyle = "#2a1a0e"; g.fillRect(x, y, 3, 64); g.fillRect(x + w - 1, y, 3, 64);
          x += w;
        }
        g.fillStyle = "#2a1a0e"; g.fillRect(0, y, S, 3);
        for (let i = 0; i < 26; i++) { g.fillStyle = `rgba(30,15,5,${0.06 + r() * 0.08})`; g.fillRect(r() * S, y + 4 + r() * 56, 40 + r() * 120, 1); }
      }
    } else if (type === "dirt") {
      g.fillStyle = "#5b4630"; g.fillRect(0, 0, S, S);
      for (let i = 0; i < 9000; i++) { g.fillStyle = shade(["#6e5539", "#4a3825", "#7a6244", "#3f301f"][(r() * 4) | 0], 0.9 + r() * 0.2); g.fillRect(r() * S, r() * S, 1 + r() * 4, 1 + r() * 3); }
      for (let i = 0; i < 70; i++) { const x = r() * S, y = r() * S, w = 5 + r() * 12; g.fillStyle = shade("#8a8378", 0.7 + r() * 0.5); g.beginPath(); g.ellipse(x, y, w, w * 0.7, r() * 3, 0, 7); g.fill();
        bg.fillStyle = "#d8d8d8"; bg.beginPath(); bg.ellipse(x, y, w, w * 0.7, 0, 0, 7); bg.fill(); }
    } else { // tiles
      const N = 8, ts = S / N;
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        g.fillStyle = shade((i + j) % 2 ? wallMat.shades[0] : wallMat.shades[2], (i + j) % 2 ? 1.15 : 0.55); g.fillRect(i * ts, j * ts, ts, ts);
        g.strokeStyle = wallMat.mortar; g.lineWidth = 3; g.strokeRect(i * ts, j * ts, ts, ts);
      }
      for (let i = 0; i < 1800; i++) { g.fillStyle = r() < 0.5 ? "rgba(0,0,0,.08)" : "rgba(255,255,255,.06)"; g.fillRect(r() * S, r() * S, 1 + r() * 3, 1 + r() * 2); }
    }
    out = makeTexture(c, b);
  }
  cache.set(id, out); return out;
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
function labelSprite(text, wide = 1.9) {
  const c = document.createElement("canvas"); c.width = 512; c.height = 128;
  const g = c.getContext("2d");
  g.fillStyle = "rgba(20,16,10,.78)"; g.beginPath(); g.roundRect(8, 16, 496, 96, 20); g.fill();
  g.strokeStyle = "#e0a043"; g.lineWidth = 5; g.stroke();
  g.fillStyle = "#ffcf7a"; g.textAlign = "center"; g.textBaseline = "middle";
  let size = 46; do { g.font = `bold ${size}px system-ui, sans-serif`; } while (g.measureText(text).width > 450 && (size -= 2) > 20);
  g.fillText(text, 256, 66);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false }));
  s.scale.set(wide, wide * 0.25, 1);
  return s;
}
// The room's name, on a wooden plaque above the back doorway
function plaque(name) {
  const W = 1024, H = 176, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#3b2a1a"; g.fillRect(0, 0, W, H);
  g.strokeStyle = "#d4a640"; g.lineWidth = 8; g.strokeRect(12, 12, W - 24, H - 24);
  g.strokeStyle = "rgba(212,166,64,.45)"; g.lineWidth = 2; g.strokeRect(26, 26, W - 52, H - 52);
  g.fillStyle = "#ffdf9a"; g.textAlign = "center"; g.textBaseline = "middle";
  let text = name.trim(), size = 100;
  do { g.font = `bold ${size}px Georgia, "Times New Roman", serif`; } while (g.measureText(text).width > W - 110 && (size -= 4) > 40);
  while (g.measureText(text).width > W - 110 && text.length > 4) text = text.slice(0, -2).trimEnd() + "\u2026";
  g.fillText(text, W / 2, H / 2 + 5);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const grp = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(3.14, 0.66, 0.08), std(0x5a3b22)); grp.add(frame);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 3.0 * H / W), new THREE.MeshBasicMaterial({ map: tex, color: 0xe6e6e6 }));
  face.position.z = 0.045; grp.add(face);
  grp.position.set(0, 3.62, -HALF + 0.07);
  return grp;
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

// ---- 3D models (optional GLB files listed in public/models/catalog.json) ------------------------
const modelCache = new Map();
let loaderPromise = null;
function getLoader() {
  return loaderPromise || (loaderPromise = (async () => {
    const [{ GLTFLoader }, { DRACOLoader }, { MeshoptDecoder }] = await Promise.all([
      import("three/addons/loaders/GLTFLoader.js"), import("three/addons/loaders/DRACOLoader.js"),
      import("three/addons/libs/meshopt_decoder.module.js")]);
    const draco = new DRACOLoader().setDecoderPath("/vendor/three-addons/libs/draco/gltf/");
    return new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
  })());
}
function loadModel(file) {
  if (!modelCache.has(file)) {
    modelCache.set(file, getLoader().then(l => l.loadAsync("/models/" + encodeURIComponent(file))).then(gltf => gltf.scene));
  }
  return modelCache.get(file);
}
// Scale a loaded model to the height the catalog asks for and stand it on the floor, centred
function fitModel(source, entry) {
  const model = source.clone(true);
  model.traverse(o => {
    if (o.isMesh) { keep.add(o.geometry); for (const m of [].concat(o.material)) shared.add(m); }
  });
  const wrap = new THREE.Group(); wrap.add(model);
  if (entry.rotate) wrap.rotation.y = THREE.MathUtils.degToRad(entry.rotate);
  wrap.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(wrap), size = box.getSize(new THREE.Vector3());
  const s = (entry.height || 1.2) / (size.y || 1);
  wrap.scale.setScalar(s); wrap.updateMatrixWorld(true);
  box.setFromObject(wrap);
  const c = box.getCenter(new THREE.Vector3());
  wrap.position.set(-c.x, -box.min.y + (entry.yOffset || 0), -c.z);
  const holder = new THREE.Group(); holder.add(wrap);
  return { holder, radius: entry.radius || Math.max(size.x, size.z) * s / 2 * 0.9 };
}

function disposeTree(root) {
  root.traverse(o => {
    if (o.geometry && !keep.has(o.geometry)) o.geometry.dispose();
    for (const m of [].concat(o.material || [])) {
      if (shared.has(m)) continue;
      if (m.map && !shared.has(m.map)) m.map.dispose();
      if (m.dispose) m.dispose();
    }
  });
}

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
  let stairs = null;
  const wt = stoneTextures("wall" + style.wall, wallMat, 11, 64, 32, 1);
  const floorType = style.floor || "flagstone";
  const ft = floorTextures(floorType, style.wall, wallMat);
  const wall = share(new THREE.MeshStandardMaterial({ map: wt.map, bumpMap: wt.bump, bumpScale: 3, roughness: 0.95 }));
  const floorMat = share(new THREE.MeshStandardMaterial({ map: ft.map, bumpMap: ft.bump, bumpScale: 2, roughness: floorType === "tiles" ? 0.6 : 0.9 }));
  const wood = share(std(0x5a3b22)), grey = share(std(0x8f959a)), darkStone = share(std(0x2a2b30));

  // Floor
  const floorGeo = new THREE.PlaneGeometry(HALF * 2, HALF * 2);
  floorGeo.attributes.uv.array.forEach((v, i, a) => { a[i] = v * HALF * 2 / 4; });
  const floor = new THREE.Mesh(floorGeo, floorMat); floor.rotation.x = -Math.PI / 2; group.add(floor);

  if (room.name) group.add(plaque(room.name));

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
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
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
    for (const [x, z] of [[-3.3, -HALF], [3.3, -HALF], [-HALF, -2.9], [HALF, -2.9]]) {
      const inX = x === -HALF ? 0.12 : x === HALF ? -0.12 : 0, inZ = z === -HALF ? 0.12 : 0;
      const br = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 0.7, 8), wood); br.position.set(x + inX, 2.1, z + inZ); group.add(br);
      flame(x + inX * 2.4, 2.65, z + inZ * 2.4, 0.9, 0xffa24a, 34, 14);
    }
  } else if (style.light === "candles") {
    for (const [cx, cz] of [[-3.9, 1.9], [3.9, 1.9], [-3.9, -1.9], [3.9, -1.9]]) {
      const wax = std(0xefe6d0, { roughness: 0.6 });
      [[0, 0, 0.42], [0.28, 0.12, 0.3], [-0.2, 0.25, 0.22]].forEach(([dx, dz, hh]) => {
        const c = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, hh, 10), wax); c.position.set(cx + dx, hh / 2, cz + dz); group.add(c);
      });
      flame(cx, 0.62, cz, 0.38, 0xffd98a, 12, 10);
    }
  } else if (style.light === "crystals") {
    const mat = new THREE.MeshStandardMaterial({ color: 0x9be4ff, emissive: 0x39b8f0, emissiveIntensity: 1.7, roughness: 0.25, flatShading: true });
    for (const [cx, cz] of [[-3.9, 1.9], [3.9, 1.9], [-3.9, -1.9], [3.9, -1.9]]) {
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

  const wood2 = share(std(0x6a4527)), dark = share(std(0x3a2a1c)), metal = share(std(0x55585c, { metalness: 0.6, roughness: 0.45 })), gold = share(std(0xd4a640, { metalness: 0.7, roughness: 0.35 }));
  const mk = (geo, mat, x, y, z, parent = group) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; };
  const addFlame = (x, y, z, size, color, intensity, dist) => flame(x, y, z, size, color, intensity, dist);

  // More things for the middle of the room
  if (style.feature === "campfire") {
    for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2; const s = mk(new THREE.DodecahedronGeometry(0.17 + (i % 3) * 0.03), grey, Math.cos(a) * 0.78, 0.12, Math.sin(a) * 0.78); s.rotation.set(i, i * 2, 0); }
    for (let i = 0; i < 3; i++) { const l = mk(new THREE.CylinderGeometry(0.09, 0.1, 1.05, 8), wood2, 0, 0.17, 0); l.rotation.set(Math.PI / 2 - 0.15, i * 1.05, 0); l.rotation.order = "YXZ"; }
    const embers = mk(new THREE.CircleGeometry(0.55, 20), new THREE.MeshBasicMaterial({ color: 0xff5a14 }), 0, 0.03, 0); embers.rotation.x = -Math.PI / 2;
    addFlame(0, 0.85, 0, 1.5, 0xff8a30, 46, 15);
    const N = 26, pos = new Float32Array(N * 3), sparks = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffc060, size: 0.07, transparent: true, depthWrite: false }));
    sparks.geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3)); sparks.frustumCulled = false; group.add(sparks);
    ticks.push(t => {
      for (let i = 0; i < N; i++) { const u = (t * 0.45 + i / N) % 1, a = i * 2.4; pos[i * 3] = Math.cos(a) * 0.3 * u + Math.sin(t * 3 + i) * 0.06; pos[i * 3 + 1] = 0.5 + u * 2.2; pos[i * 3 + 2] = Math.sin(a) * 0.3 * u; }
      sparks.geometry.attributes.position.needsUpdate = true;
    });
    colliders.push({ x: 0, z: 0, r: 1.05 });
  } else if (style.feature === "table") {
    mk(new THREE.BoxGeometry(2.0, 0.12, 1.1), wood2, 0, 0.92, 0);
    for (const sx of [-0.85, 0.85]) for (const sz of [-0.42, 0.42]) mk(new THREE.BoxGeometry(0.12, 0.9, 0.12), dark, sx, 0.45, sz);
    for (const gx of [-0.7, 0.55]) { mk(new THREE.CylinderGeometry(0.08, 0.05, 0.2, 12), gold, gx, 1.08, 0.25); }
    mk(new THREE.BoxGeometry(0.42, 0.06, 0.3), share(std(0x7a2a2a)), -0.1, 1.01, -0.2).rotation.y = 0.3;
    mk(new THREE.CylinderGeometry(0.06, 0.07, 0.3, 10), share(std(0xefe6d0, { roughness: 0.6 })), 0.2, 1.13, -0.1);
    addFlame(0.2, 1.4, -0.1, 0.4, 0xffd98a, 10, 9);
    colliders.push({ x: -0.5, z: 0, r: 0.85 }, { x: 0.5, z: 0, r: 0.85 });
  } else if (style.feature === "staircase") {
    const N = 18, plank = share(std(0x7a5230));
    mk(new THREE.CylinderGeometry(0.28, 0.3, 3.3, 16), grey, 0, 1.65, 0);
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1), th = u * STAIR_TURNS * Math.PI * 2, y = STAIR_BASE_Y + u * (STAIR_TOP_Y - STAIR_BASE_Y);
      const step = mk(new THREE.BoxGeometry(1.3, 0.12, 0.62), plank, Math.sin(th) * 0.93, y - 0.06, Math.cos(th) * 0.93);
      step.rotation.y = th - Math.PI / 2;
    }
    // the platform at the top, with a railing that leaves a gap where the stairs arrive
    const platMat = new THREE.MeshStandardMaterial({ color: 0x6a4a2a, roughness: 0.85, transparent: true });
    const railMat = new THREE.MeshStandardMaterial({ color: 0x8a6238, roughness: 0.8, transparent: true });
    mk(new THREE.CylinderGeometry(1.55, 1.55, 0.16, 28), platMat, 0, STAIR_TOP_Y - 0.08, 0);
    const gapAt = STAIR_TURNS * Math.PI * 2, posts = 16, angDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    const pts = [];
    for (let k = 0; k < posts; k++) {
      const a = k / posts * Math.PI * 2, open = angDiff(a, gapAt) < 0.5;
      pts.push(open ? null : [Math.sin(a) * 1.48, Math.cos(a) * 1.48]);
      if (!open) mk(new THREE.CylinderGeometry(0.03, 0.03, 0.65, 6), railMat, Math.sin(a) * 1.48, STAIR_TOP_Y + 0.32, Math.cos(a) * 1.48);
    }
    for (let k = 0; k < posts; k++) {
      const p = pts[k], q = pts[(k + 1) % posts]; if (!p || !q) continue;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const rail = mk(new THREE.BoxGeometry(len, 0.05, 0.05), railMat, (p[0] + q[0]) / 2, STAIR_TOP_Y + 0.65, (p[1] + q[1]) / 2);
      rail.rotation.y = -Math.atan2(q[1] - p[1], q[0] - p[0]);
    }
    const hit = new THREE.Mesh(new THREE.CylinderGeometry(1.65, 1.65, 3.4, 16),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    hit.position.y = 1.7; group.add(hit);
    const sign = labelSprite("Climb to the viewing platform", 2.7); sign.position.set(0, 2.3, FOOT_R + 0.2); group.add(sign);
    colliders.push({ x: 0, z: 0, r: 1.6 });
    stairs = { hit };
    // see-through platform when the character is behind it, so they don't vanish from view
    ticks.push((t, view) => {
      const behind = view && view.heroY < 2 && view.pos.z < 0.5 && Math.abs(view.pos.x) < 2.6;
      for (const m of [platMat, railMat]) m.opacity += ((behind ? 0.3 : 1) - m.opacity) * 0.2;
    });
  } else if (palettes.models && palettes.models.get(style.feature)) {
    const entry = palettes.models.get(style.feature);
    placeModel(entry, 0, 0, 0, { height: 1.8, ...entry });
  }

  // Decorations: up to three, each in its own spot
  let slot = 0;
  const corners = [[-3.95, -3.95], [3.95, -3.95], [-3.95, 3.95], [3.95, 3.95]];
  const faceCentre = (x, z) => Math.atan2(-x, -z);
  function placeModel(entry, x, z, rotY, defaults) {
    const outer = new THREE.Group(); outer.position.set(x, 0, z); outer.rotation.y = rotY; group.add(outer);
    loadModel(entry.file).then(src => {
      const fit = fitModel(src, { ...defaults, ...entry }); outer.add(fit.holder);
      colliders.push({ x, z, r: fit.radius });
    }).catch(err => console.warn("Couldn't load 3D model " + entry.file, err));
  }
  for (const item of style.decor || []) {
    if (item === "rug") {
      const c = document.createElement("canvas"); c.width = 512; c.height = 336; const g = c.getContext("2d");
      g.fillStyle = "#7a1f24"; g.fillRect(0, 0, 512, 336);
      g.strokeStyle = "#d4a640"; g.lineWidth = 10; g.strokeRect(14, 14, 484, 308); g.lineWidth = 4; g.strokeRect(34, 34, 444, 268);
      g.fillStyle = "#a63a3a"; g.beginPath(); g.moveTo(256, 60); g.lineTo(440, 168); g.lineTo(256, 276); g.lineTo(72, 168); g.fill();
      g.strokeStyle = "#d4a640"; g.lineWidth = 5; g.stroke(); g.fillStyle = "#d4a640"; g.beginPath(); g.arc(256, 168, 26, 0, 7); g.fill();
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      const rug = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 3.55), new THREE.MeshStandardMaterial({ map: t, roughness: 1 }));
      rug.rotation.x = -Math.PI / 2; rug.position.y = 0.02; group.add(rug);
    } else if (item === "banners") {
      for (const sx of [-2.05, 2.05]) {
        const c = document.createElement("canvas"); c.width = 128; c.height = 280; const g = c.getContext("2d");
        g.fillStyle = "#8c1c24"; g.fillRect(0, 0, 128, 280); g.fillStyle = "#d4a640"; g.fillRect(0, 0, 128, 14); g.fillRect(0, 232, 128, 10);
        g.beginPath(); g.arc(64, 112, 34, 0, 7); g.fill(); g.fillStyle = "#8c1c24"; g.beginPath(); g.arc(64, 112, 22, 0, 7); g.fill();
        g.fillStyle = "#d4a640"; g.beginPath(); g.moveTo(64, 84); g.lineTo(78, 124); g.lineTo(50, 124); g.fill();
        g.fillStyle = "#6e1219"; g.beginPath(); g.moveTo(0, 280); g.lineTo(64, 240); g.lineTo(128, 280); g.fill();
        const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
        mk(new THREE.PlaneGeometry(0.95, 2.08), new THREE.MeshStandardMaterial({ map: t, roughness: 1, side: THREE.DoubleSide }), sx, 2.25, -HALF + 0.05);
        const rod = mk(new THREE.CylinderGeometry(0.04, 0.04, 1.2, 8), wood2, sx, 3.32, -HALF + 0.08); rod.rotation.z = Math.PI / 2;
      }
    } else if (item === "bookshelf") {
      const spots = [[-3.3, -HALF + 0.3, 0], [3.3, -HALF + 0.3, 0], [-HALF + 0.3, 3.4, Math.PI / 2], [HALF - 0.3, 3.4, -Math.PI / 2]];
      const [bx, bz, br] = spots[Math.min(slot, 3)]; slot++;
      const shelf = new THREE.Group(); shelf.position.set(bx, 0, bz); shelf.rotation.y = br; group.add(shelf);
      mk(new THREE.BoxGeometry(1.8, 1.9, 0.06), dark, 0, 0.95, -0.2, shelf);
      for (const sx of [-0.9, 0.9]) mk(new THREE.BoxGeometry(0.08, 1.9, 0.5), wood2, sx, 0.95, 0, shelf);
      const r = rng(77 + slot);
      for (let i = 0; i < 5; i++) {
        mk(new THREE.BoxGeometry(1.8, 0.06, 0.5), wood2, 0, i * 0.46, 0, shelf);
        if (i < 4) { let x = -0.8; while (x < 0.75) { const w = 0.05 + r() * 0.07, h = 0.28 + r() * 0.14;
          mk(new THREE.BoxGeometry(w, h, 0.28), share(std(new THREE.Color().setHSL(r(), 0.45, 0.28 + r() * 0.2).getHex(), { roughness: 0.8 })), x + w / 2, i * 0.46 + 0.03 + h / 2, -0.02, shelf); x += w + 0.01; } }
      }
      mk(new THREE.BoxGeometry(1.9, 0.08, 0.55), wood2, 0, 1.92, 0, shelf);
      colliders.push({ x: bx + Math.sin(br) * 0.3, z: bz + Math.cos(br) * 0.3, r: 0.85 });
    } else {
      const spot = corners[Math.min(slot, 3)]; slot++;
      const [x, z] = spot, rot = faceCentre(x, z);
      const m = palettes.models && palettes.models.get(item);
      if (m) { placeModel(m, x, z, rot, { height: 1.1 }); continue; }
      const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rot; group.add(g);
      if (item === "barrels") {
        const pts = [[0, 0], [0.31, 0], [0.38, 0.14], [0.42, 0.45], [0.38, 0.76], [0.31, 0.9], [0, 0.9]].map(([a, b]) => new THREE.Vector2(a, b));
        for (const [bx, bz, s] of [[0, 0, 1], [0.85, 0.2, 0.9], [0.3, 0.85, 0.8]]) {
          const b = mk(new THREE.LatheGeometry(pts, 16), wood2, bx, 0, bz, g); b.scale.setScalar(s);
          for (const hy of [0.22, 0.68]) { const h = mk(new THREE.TorusGeometry(0.4 * s, 0.025, 6, 20), metal, bx, hy * s, bz, g); h.rotation.x = Math.PI / 2; }
        }
        colliders.push({ x, z, r: 0.95 });
      } else if (item === "crates") {
        for (const [cx, cy, cz, s, ry] of [[0, 0.45, 0, 0.9, 0.1], [0.95, 0.4, 0.15, 0.8, -0.2], [0.1, 1.33, 0.05, 0.75, 0.5]]) {
          const c = mk(new THREE.BoxGeometry(s, s, s), wood2, cx, cy, cz, g); c.rotation.y = ry;
          for (const px of [-1, 1]) for (const pz of [-1, 1]) { const p = mk(new THREE.BoxGeometry(0.08, s + 0.02, 0.08), dark, 0, 0, 0, c); p.position.set(px * s / 2, 0, pz * s / 2); }
          for (const py of [-1, 1]) { const band = mk(new THREE.BoxGeometry(s + 0.02, 0.08, s + 0.02), dark, 0, py * s * 0.38, 0, c); }
        }
        colliders.push({ x, z, r: 1.0 });
      } else if (item === "chest") {
        mk(new THREE.BoxGeometry(1.1, 0.5, 0.7), wood2, 0, 0.25, 0, g);
        const lid = mk(new THREE.CylinderGeometry(0.35, 0.35, 1.1, 18, 1, false, 0, Math.PI), wood2, 0, 0.5, 0, g); lid.rotation.z = Math.PI / 2; lid.rotation.y = Math.PI / 2;
        for (const bx of [-0.4, 0.4]) { mk(new THREE.BoxGeometry(0.1, 0.52, 0.72), gold, bx, 0.26, 0, g); const arc = mk(new THREE.CylinderGeometry(0.37, 0.37, 0.1, 18, 1, false, 0, Math.PI), gold, bx, 0.5, 0, g); arc.rotation.z = Math.PI / 2; arc.rotation.y = Math.PI / 2; }
        mk(new THREE.BoxGeometry(0.14, 0.16, 0.06), gold, 0, 0.46, 0.37, g);
        colliders.push({ x, z, r: 0.85 });
      }
    }
  }

  return { group, colliders, doors, ticks, stairs, ambient, lantern: style.light === "dark" ? 24 : 3, lightColor: L.glow };
}


// ---- the view from the viewing platform: a small 3D model of the rooms around this one --------
function buildVista(data, palettes) {
  const group = new THREE.Group(), ticks = [];
  const C = 2.7, S = 2.2, WH = 0.75, WT = 0.14, GAP = 0.9, R = data.radius || 2;
  const at = (dx, dy) => [dx * C, -dy * C]; // north is up the screen
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(C * (2 * R + 1) + 2, C * (2 * R + 1) + 2), new THREE.MeshBasicMaterial({ color: 0x0d1214 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.03; group.add(ground);
  const empty = new THREE.MeshBasicMaterial({ color: 0x1a2226 });
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    const [x, z] = at(dx, dy), m = new THREE.Mesh(new THREE.PlaneGeometry(S, S), empty);
    m.rotation.x = -Math.PI / 2; m.position.set(x, -0.01, z); group.add(m);
  }
  const mats = new Map();
  const mat = style => {
    const id = style.wall + "/" + (style.floor || "flagstone");
    if (mats.has(id)) return mats.get(id);
    const wm = palettes.walls[style.wall], wt = stoneTextures("wall" + style.wall, wm, 11, 64, 32, 1), ft = floorTextures(style.floor || "flagstone", style.wall, wm);
    const out = { wall: share(new THREE.MeshStandardMaterial({ map: wt.map, bumpMap: wt.bump, bumpScale: 3, roughness: 0.95 })),
                  floor: share(new THREE.MeshStandardMaterial({ map: ft.map, roughness: 0.9 })) };
    mats.set(id, out); return out;
  };
  const amber = new THREE.MeshBasicMaterial({ color: 0xffa726, transparent: true, opacity: 0.6, depthWrite: false });
  const strip = new THREE.MeshStandardMaterial({ color: 0x9a8b6b, roughness: 0.9 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x777a7d, roughness: 0.9 });
  ticks.push(t => { amber.opacity = 0.45 + 0.2 * Math.sin(t * 2.4); });

  for (const cell of data.cells) {
    const [x, z] = at(cell.dx, cell.dy), m = mat(cell.style), tile = new THREE.Group(); tile.position.set(x, 0, z); group.add(tile);
    const fg = new THREE.PlaneGeometry(S, S); fg.attributes.uv.array.forEach((v, i, a) => { a[i] = v * 0.6; });
    const floor = new THREE.Mesh(fg, m.floor); floor.rotation.x = -Math.PI / 2; tile.add(floor);
    for (const dir of SIDES) {
      const state = cell.exits[dir], horiz = dir === "north" || dir === "south", sign = (dir === "north" || dir === "west") ? -1 : 1;
      const piece = (len, along) => { const b = block(horiz ? len : WT, WH, horiz ? WT : len, m.wall, 2); b.position.set(horiz ? along : sign * S / 2, WH / 2, horiz ? sign * S / 2 : along); tile.add(b); };
      const full = S + WT;
      if (!state) { piece(full, 0); continue; }
      const seg = (full - GAP) / 2; piece(seg, -(GAP / 2 + seg / 2)); piece(seg, GAP / 2 + seg / 2);
      const L = (C - S) / 2 + 0.05, dist = S / 2 + L / 2 - 0.02;
      const s = new THREE.Mesh(new THREE.BoxGeometry(horiz ? GAP : L, 0.05, horiz ? L : GAP), state === "unbuilt" ? amber : strip);
      s.position.set(horiz ? 0 : sign * dist, 0.02, horiz ? sign * dist : 0); tile.add(s);
      if (state === "unbuilt") { const plug = new THREE.Mesh(new THREE.BoxGeometry(horiz ? GAP : 0.08, WH * 0.8, horiz ? 0.08 : GAP), amber);
        plug.position.set(horiz ? 0 : sign * S / 2, WH * 0.4, horiz ? sign * S / 2 : 0); tile.add(plug); }
    }
    const L = palettes.lights[cell.style.light];
    if (L && cell.style.light !== "dark") {
      const g = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(L.glow), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0.4 }));
      g.position.y = 0.45; g.scale.set(1.25, 1.25, 1); tile.add(g);
    }
    if (cell.style.feature === "staircase") { // other viewing platforms show up as a little tower
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 1.1, 10), dark); col.position.y = 0.55; tile.add(col);
      const top = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.08, 16), dark); top.position.y = 1.1; tile.add(top);
    }
    if (cell.dx === 0 && cell.dy === 0) { // here
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.06, 8, 40), new THREE.MeshBasicMaterial({ color: 0xffb54a }));
      ring.rotation.x = Math.PI / 2; ring.position.y = 0.08; tile.add(ring);
      ticks.push(t => { ring.scale.setScalar(1 + 0.04 * Math.sin(t * 3)); });
      const me = makeHero(); me.root.scale.setScalar(0.55); me.root.position.set(0, 0.08, 0.1); me.lantern.intensity = 0; me.blob.visible = false; tile.add(me.root);
    }
  }
  const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(-6, 14, 8); group.add(sun);
  return { group, ticks };
}

// ---- the view ------------------------------------------------------------------------------
export class RoomView {
  static supported() {
    try { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); }
    catch { return false; }
  }

  constructor(container, { walls, lights, models = [], onExit, onUnbuilt, getVista, preview = false }) {
    this.container = container; this.palettes = { walls, lights, models: new Map(models.map(m => [m.key, m])) }; this.preview = preview; this.onExit = onExit; this.onUnbuilt = onUnbuilt; this.getVista = getVista;
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    this.renderer.domElement.style.cssText = "display:block;width:100%;height:100%;touch-action:manipulation";
    container.append(this.renderer.domElement);
    this.fade = document.createElement("div");
    this.fade.style.cssText = "position:absolute;inset:0;background:#0b0f10;opacity:1;transition:opacity .24s ease;pointer-events:none";
    container.append(this.fade);
    // The bar shown while looking out from the viewing platform
    this.vistaUI = document.createElement("div");
    this.vistaUI.style.cssText = "position:absolute;left:0;right:0;top:0;display:none;align-items:center;justify-content:space-between;gap:.75rem;padding:.6rem .8rem;background:linear-gradient(rgba(0,0,0,.75),rgba(0,0,0,0));color:#ffe2a8;font:600 .95rem system-ui,sans-serif";
    this.vistaText = document.createElement("span");
    this.vistaBtn = document.createElement("button"); this.vistaBtn.type = "button"; this.vistaBtn.textContent = "Climb down";
    this.vistaBtn.style.cssText = "font:600 .9rem system-ui,sans-serif;padding:.4rem .9rem;border:2px solid #ffe2a8;background:#1c1308;color:#ffe2a8;border-radius:2px;cursor:pointer";
    this.vistaBtn.onclick = () => this.exitVista();
    this.vistaUI.append(this.vistaText, this.vistaBtn); container.append(this.vistaUI);

    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color(0x0b0f10);
    this.camera = new THREE.PerspectiveCamera(37, 4 / 3, 0.1, 80);
    this.hemi = new THREE.HemisphereLight(0xbfc9d6, 0x1a1512, 0.8); this.scene.add(this.hemi);
    this.hero = makeHero(); this.scene.add(this.hero.root, this.hero.blob);
    this.room = null; this.held = new Set(); this.inputOn = !preview; this.busy = false; this.enterTime = 0;
    this.mode = "free"; this.path = []; this.armed = true; this.facing = 0; this.walkPhase = 0;
    this.heroY = 0; this.stairT = 0; this.armedStairs = true; this.vista = null; this.vistaReady = false; this.vistaExiting = false;
    this.pos = { x: 0, z: 3.4 }; this.dollyStart = 0; this.t = 0; this.fadedOut = true;
    this.raycaster = new THREE.Raycaster(); this.floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    new ResizeObserver(() => this.resize()).observe(container); this.resize();
    if (preview) { this.hero.root.visible = false; this.hero.blob.visible = false; this.fade.style.transition = "none"; }
    else {
      addEventListener("keydown", e => this.key(e, true));
      addEventListener("keyup", e => this.key(e, false));
      addEventListener("blur", () => this.held.clear());
      this.renderer.domElement.addEventListener("pointerdown", e => this.click(e));
      this.renderer.domElement.addEventListener("pointermove", e => this.hover(e));
    }

    this.last = performance.now();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  // Pause or resume drawing (the build form's preview only runs while the form is open)
  setActive(on) { this.renderer.setAnimationLoop(on ? () => this.frame() : null); if (on) { this.last = performance.now(); this.resize(); } }

  resize() {
    const w = this.container.clientWidth || 600, h = this.container.clientHeight || 450;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // ---- input ----
  key(e, down) {
    const map = { arrowup: "n", w: "n", arrowdown: "s", s: "s", arrowleft: "w", a: "w", arrowright: "e", d: "e" };
    const name = e.key.toLowerCase(), k = map[name];
    if (down && this.mode === "vista" && (k || name === "escape")) { e.preventDefault(); this.exitVista(); return; }
    if (!k) return;
    if (!down) { this.held.delete(k); return; }
    if (!this.inputOn || e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest("input,textarea,select"))) return;
    e.preventDefault();
    this.held.add(k);                           // we remember what is held, whatever the character is doing
    if (this.mode === "free") this.path = [];   // but only a free character gives up a click-to-walk path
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
  stairsAt(e) {
    if (!this.room || !this.room.stairs) return false;
    this.pointer(e);
    return this.raycaster.intersectObject(this.room.stairs.hit, false).length > 0;
  }
  hover(e) { this.renderer.domElement.style.cursor = (this.doorAt(e) || this.stairsAt(e)) ? "pointer" : "default"; }
  click(e) {
    if (!this.inputOn || this.mode !== "free" || !this.room) return;
    const dir = this.doorAt(e);
    if (dir) return this.walkToDoor(dir);
    if (this.stairsAt(e)) return this.walkToStairs();
    this.pointer(e);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.floorPlane, p)) return;
    // Clicked in the dark passage beyond a doorway (the ray lands on the floor outside the wall)? Go through it.
    for (const side of SIDES) {
      if (!this.room.doors[side]) continue;
      const [ox, oz] = OUT[side], depth = p.x * ox + p.z * oz, lat = p.x * Math.abs(oz) + p.z * Math.abs(ox);
      if (depth > HALF - 0.6 && Math.abs(lat) < DOOR_W / 2 + 0.5) return this.walkToDoor(side);
    }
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
    this.path = (depthNow > HALF - 1.3 && Math.abs(lat) < LANE) ? [final] : [...this.plan([this.pos.x, this.pos.z], front), final];
  }

  walkToStairs() {
    if (!this.room || !this.room.stairs || this.mode !== "free" || !this.inputOn) return;
    this.path = this.plan([this.pos.x, this.pos.z], [0, FOOT_R]);
  }
  startClimb() { this.mode = "climb"; this.stairT = 0; this.path = []; }
  climb(dt) { // the character follows the spiral up (or down), no collisions needed
    const dir = this.mode === "climb" ? 1 : -1, prev = stairPose(this.stairT);
    this.stairT = Math.max(0, Math.min(1, this.stairT + dir * dt / CLIMB_TIME));
    const p = stairPose(this.stairT), dx = p.x - prev.x, dz = p.z - prev.z;
    this.pos.x = p.x; this.pos.z = p.z; this.heroY = p.y; this.speed = 2.6;
    if (Math.hypot(dx, dz) > 1e-5) { let d = Math.atan2(dx, dz) - this.facing; d = Math.atan2(Math.sin(d), Math.cos(d)); this.facing += d * Math.min(1, dt * 12); }
    if (dir > 0 && this.stairT >= 1) this.enterVista();
    if (dir < 0 && this.stairT <= 0) { this.mode = "free"; this.heroY = 0; this.armedStairs = false; this.speed = 0; }
  }
  enterVista() {
    this.mode = "vista"; this.speed = 0; this.vistaExiting = false;
    const token = this.vistaToken = {};
    const stale = () => this.vistaToken !== token || this.mode !== "vista";
    Promise.resolve(this.getVista && this.getVista()).then(data => {
      if (stale()) return;
      if (!data || !data.cells) throw new Error("no view");
      return this.fadeOut().then(() => {
        if (stale()) return;
        this.vista = buildVista(data, this.palettes); this.scene.add(this.vista.group);
        this.room.group.visible = false; this.hemi.intensity = 1.1; this.vistaReady = true;
        this.vistaText.textContent = "From the viewing platform you can see 2 rooms in every direction. Amber marks paths nobody has built yet.";
        this.vistaUI.style.display = "flex";
        this.fadeIn();
      });
    }).catch(() => { if (!stale()) this.exitVista(); });
  }
  exitVista() {
    if (this.mode !== "vista" || this.vistaExiting) return;
    this.vistaExiting = true; this.vistaToken = null;
    const finish = () => {
      if (this.vista) { this.scene.remove(this.vista.group); disposeTree(this.vista.group); this.vista = null; }
      this.room.group.visible = true; this.hemi.intensity = this.room.ambient; this.vistaReady = false;
      this.vistaUI.style.display = "none"; this.vistaExiting = false; this.mode = "descend"; this.fadeIn();
    };
    if (this.vista) this.fadeOut().then(finish); else finish();
  }

  // ---- called by the page ----
  fadeOut() {
    if (this.fadedOut) return Promise.resolve();
    this.fadedOut = true; this.fade.style.opacity = 1;
    return new Promise(r => setTimeout(r, this.reduced ? 0 : 240));
  }
  fadeIn() { this.fadedOut = false; requestAnimationFrame(() => { this.fade.style.opacity = 0; }); }
  setInputEnabled(on) { this.inputOn = on; if (!on) this.held.clear(); }
  cancelBusy() { this.busy = false; this.mode = "free"; this.fadeIn(); }
  cancelUnbuilt() { // the builder was closed: step back from the boarded doorway
    if (!this.room) return;
    this.mode = "free"; this.armed = false; this.busy = false; this.inputOn = true;
    const dir = this.waitingDir; if (!dir) return;
    const [ox, oz] = OUT[dir];
    this.path = [[ox * (HALF - 2.2), oz * (HALF - 2.2)]];
  }

  setRoom(room, { enterFrom } = {}) {
    if (this.vista) { this.scene.remove(this.vista.group); disposeTree(this.vista.group); this.vista = null; }
    this.vistaReady = false; this.vistaExiting = false; this.vistaToken = null; this.vistaUI.style.display = "none";
    this.heroY = 0; this.stairT = 0; this.armedStairs = true;
    if (this.room) { this.scene.remove(this.room.group); disposeTree(this.room.group); }
    this.data = room;
    this.room = buildRoom(room, this.palettes); this.scene.add(this.room.group);
    this.hemi.intensity = this.room.ambient;
    this.hero.lantern.intensity = this.room.lantern;
    this.busy = false; this.armed = true; this.inputOn = !this.preview; this.path = []; this.waitingDir = null; this.enterTime = 0;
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
    for (const tick of this.room.ticks) tick(this.t, this);
    if (this.vista) for (const tick of this.vista.ticks) tick(this.t);
    this.animateHero(dt); this.placeCamera();
    this.renderer.render(this.scene, this.camera);
  }

  move(dt) {
    if (this.mode === "climb" || this.mode === "descend") { this.climb(dt); return; }
    if (this.mode === "vista") { this.speed = 0; return; }
    let mx = 0, mz = 0;
    if (this.mode === "leave") { mx = this.leave[0]; mz = this.leave[1]; }
    else if (this.mode === "wait") { /* standing at an unbuilt door */ }
    else {
      if (this.mode === "enter") { // never stay in "walking in" longer than it should take
        this.enterTime += dt;
        if (!this.path.length || this.enterTime > 4) { this.mode = "free"; this.path = []; }
      }
      if (this.mode === "free" && this.inputOn) {
        if (this.held.has("n")) mz -= 1; if (this.held.has("s")) mz += 1;
        if (this.held.has("w")) mx -= 1; if (this.held.has("e")) mx += 1;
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
      const step = Math.min(SPEED * dt, this.path.length && !this.held.size ? Math.hypot(this.path[0][0] - this.pos.x, this.path[0][1] - this.pos.z) : 1e9);
      const p = this.resolve(this.pos.x + mx * step, this.pos.z + mz * step);
      this.pos.x = p[0]; this.pos.z = p[1];
      const want = Math.atan2(mx, mz); let diff = want - this.facing;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff)); this.facing += diff * Math.min(1, dt * 14);
    }
    this.speed = Math.hypot(this.pos.x - before.x, this.pos.z - before.z) / (dt || 1);
    if (this.mode === "free") {
      this.checkDoors();
      if (this.room.stairs && !this.preview) {
        const d = Math.hypot(this.pos.x, this.pos.z - FOOT_R);
        if (this.armedStairs && this.mode === "free" && d < 0.5) this.startClimb();
        else if (!this.armedStairs && d > 1.3) this.armedStairs = true;
      }
    }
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
        this.busy = true; this.mode = "leave"; this.leave = [ox, oz]; this.path = [];
        this.fadeOut(); this.onExit(side, this.data.exits[side]);
      } else if (door.state === "unbuilt" && depth >= UNBUILT_STOP - 0.03 && this.armed) {
        this.armed = false; this.mode = "wait"; this.waitingDir = side; this.path = [];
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
    const shown = !this.preview && !this.vistaReady;
    h.root.visible = shown; h.blob.visible = shown && this.heroY < 0.05;
    h.root.position.set(this.pos.x, this.heroY, this.pos.z); h.root.rotation.y = this.facing;
    h.blob.position.set(this.pos.x, 0.02, this.pos.z); h.blob.scale.setScalar(1 - bob * 1.2);
  }

  placeCamera() {
    if (this.vistaReady) { // looking out from the platform: a bird's-eye view of the rooms around us
      const k = Math.max(1, 1.5 / this.camera.aspect);
      this.camera.position.set(0, 21 * k, 8.5 * k); this.camera.lookAt(0, 0, 0.4); return;
    }
    const u = Math.min(1, (this.t - this.dollyStart) / 1.1), e = 1 - Math.pow(1 - u, 3);
    const px = this.preview ? Math.sin(this.t * 0.35) * 1.4 : this.pos.x * 0.06, pz = this.preview ? 0 : this.pos.z * 0.04;
    const k = Math.max(1, 1.5 / this.camera.aspect); // pull back on narrow screens so the whole room still fits
    this.camera.position.set(px, (6.5 + (12.8 - 6.5) * e) * k, (15.6 + (13.6 - 15.6) * e) * k + pz);
    this.camera.lookAt(px * 0.5, 1.1 + 0.6 * (1 - e), 0.3 * e);
  }
}

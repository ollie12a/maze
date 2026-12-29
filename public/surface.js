// The surface world: a sunny meadow that visitors build on with trees, sea, cliffs and houses.
// Surface square (x, y) sits directly above dungeon room (x, y). Saved by surface-server.js.
import { applySky, SUN } from "./outdoors.js";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { openSky, skySound, showAddress, buildPanel, post } from "/sky.js";

const CELL = 10, HALF = 5, SPEED = 4.5, VIEW = 3;
const DIRS = { n: [0, 1, "s"], e: [1, 0, "w"], s: [0, -1, "n"], w: [-1, 0, "e"] };
const SIDE_NAMES = { n: "North", e: "East", s: "South", w: "West" };
const CHOICES = { open: "Open grass", trees: "Trees", sea: "Large sea", cliff: "Cliff", house: "Houses" };
const MAPCOL = { trees: "#1f5c2e", sea: "#1e8fd5", cliff: "#8a8178", house: "#c0503a" };
let squares = {}, staircases = [];
const sideAt = (x, y, d) => {
  const [dx, dy, back] = DIRS[d];
  return (squares[x + "," + y] || {})[d] || (squares[(x + dx) + "," + (y + dy)] || {})[back] || "open";
};
const rand = i => { const v = Math.sin(i * 127.1) * 43758.5453; return v - Math.floor(v); };

// ---- things that move: grass, leaves and water --------------------------------
const time = { value: 0 };
const bands = new THREE.DataTexture(new Uint8Array([110, 180, 255]), 3, 1, THREE.RedFormat);
bands.needsUpdate = true;
function swaying(color, amount) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.9 });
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
// Which squares are under water, as a 64 x 64 map around the player (one dot per square)
const N = 64, wetData = new Uint8Array(N * N), origin = new THREE.Vector2();
const seaMap = new THREE.DataTexture(wetData, N, N, THREE.RedFormat);
seaMap.magFilter = seaMap.minFilter = THREE.LinearFilter;
let seaCells = new Set();
function findSea() { // a "sea" side floods 10 x 10 squares beyond it, leaving built squares and staircases dry
  seaCells = new Set();
  for (const k in squares) {
    const [x, y] = k.split(",").map(Number);
    for (const d in DIRS) {
      if (squares[k][d] !== "sea") continue;
      const [dx, dy] = DIRS[d];
      for (let out = 1; out <= 10; out++) for (let across = -4; across <= 5; across++) {
        const c = (x + dx * out + dy * across) + "," + (y + dy * out + dx * across);
        if (!squares[c]) seaCells.add(c);
      }
    }
  }
  for (const r of staircases) seaCells.delete(r.x + "," + r.y);
}
function mapSea(cx, cy) {
  origin.set(cx - N / 2, cy - N / 2);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) wetData[j * N + i] = seaCells.has((origin.x + i) + "," + (origin.y + j)) ? 255 : 0;
  seaMap.needsUpdate = true;
}
function wetness(x, z) { // 0 is dry land, 1 is open sea, about 0.5 is the water's edge
  const u = x / CELL - origin.x, v = -z / CELL - origin.y, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
  const at = (i, j) => (wetData[j * N + i] || 0) / 255;
  return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
}
// rolling ground that levels out into a beach and drops away under the sea (the shaders do the same sum)
const ramp = THREE.MathUtils.smoothstep;
function hill(x, z) {
  const base = 2.3 * Math.sin(x * 0.055) * Math.cos(z * 0.047) + 1.2 * Math.sin(x * 0.031 + z * 0.083) + 0.3 * Math.sin(x * 0.15) * Math.cos(z * 0.13);
  const m = wetness(x, z);
  return THREE.MathUtils.lerp(base, 0.25, ramp(m, 0, 0.42)) - 2.6 * ramp(m, 0.42, 0.85);
}
const GLSL = `uniform float time; uniform vec3 hero; uniform sampler2D seaMap; uniform vec2 origin;
  float wetness(vec2 p) { return texture2D(seaMap, (vec2(p.x, -p.y) / 10.0 - origin + 0.5) / 64.0).r; }
  float hill(vec2 p) {
    float base = 2.3 * sin(p.x * 0.055) * cos(p.y * 0.047) + 1.2 * sin(p.x * 0.031 + p.y * 0.083) + 0.3 * sin(p.x * 0.15) * cos(p.y * 0.13);
    float m = wetness(p);
    return mix(base, 0.25, smoothstep(0.0, 0.42, m)) - 2.6 * smoothstep(0.42, 0.85, m); }
  float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    #define H(q) fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453)
    return mix(mix(H(i), H(i + vec2(1, 0)), f.x), mix(H(i + vec2(0, 1)), H(i + vec2(1, 1)), f.x), f.y); }
  vec3 haze(vec3 c, vec3 p) { return mix(c, vec3(0.81, 0.92, 0.97), smoothstep(40.0, 105.0, distance(p, cameraPosition))); }
  vec3 meadow(vec2 p) { return mix(vec3(0.33, 0.60, 0.20), vec3(0.62, 0.76, 0.27), smoothstep(0.3, 0.75, noise(p * 0.09))); }`;
const heroAt = { value: new THREE.Vector3() };
// Photographs from Poly Haven (CC0) for the beaches and the rocks.
function photo(file, srgb) {
  const t = new THREE.TextureLoader().load("/" + file);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const sandMap = photo("sand_03_diff_1k.jpg", false); // the ground shader writes screen colours directly
const rockMap = photo("coast_sand_rocks_02_diff_1k.jpg", true);
// The rock photo is laid on from three directions, so it wraps any shape without stretching.
function rocky() {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.95 });
  m.onBeforeCompile = sh => {
    sh.uniforms.rockMap = { value: rockMap };
    sh.vertexShader = "varying vec3 rockPos, rockSide;\n" + sh.vertexShader.replace("#include <begin_vertex>",
      `#include <begin_vertex>
       rockPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
       rockSide = normalize(mat3(modelMatrix) * objectNormal);`);
    sh.fragmentShader = "uniform sampler2D rockMap;\nvarying vec3 rockPos, rockSide;\n" + sh.fragmentShader.replace("#include <map_fragment>",
      `vec3 side = pow(abs(normalize(rockSide)), vec3(4.0));
       side /= side.x + side.y + side.z;
       vec3 q = rockPos * 0.17;
       diffuseColor.rgb *= 2.4 * (texture2D(rockMap, q.zy).rgb * side.x + texture2D(rockMap, q.xz).rgb * side.y + texture2D(rockMap, q.xy).rgb * side.z);`);
  };
  m.customProgramCacheKey = () => "rocky";
  return m;
}
const rockMat = rocky();
const shader = (vertex, fragment, extra) => new THREE.ShaderMaterial({ uniforms: { time, hero: heroAt, seaMap: { value: seaMap }, origin: { value: origin } },
  vertexShader: GLSL + "varying vec3 p; varying vec2 v; varying float k;" + vertex,
  fragmentShader: GLSL + "varying vec3 p; varying vec2 v; varying float k;" + fragment, ...extra });

const groundMat = shader(`void main() { vec4 w = modelMatrix * vec4(position, 1.0); w.y = hill(w.xz); p = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w; }`,
  `void main() { float slope = hill(p.xz + vec2(1.0, 0.6)) - hill(p.xz);
    vec3 c = meadow(p.xz) * (0.9 + 0.12 * noise(p.xz * 1.5)) * (1.0 - clamp(slope * 0.6, -0.15, 0.2));
    float sand = smoothstep(0.2, 0.34, wetness(p.xz) + 0.06 * noise(p.xz));
    vec3 beach = texture2D(sandMap, p.xz * 0.25).rgb * 1.75;
    gl_FragColor = vec4(haze(mix(c, beach, sand), p), 1.0); }`);
groundMat.uniforms.sandMap = { value: sandMap };
groundMat.fragmentShader = "uniform sampler2D sandMap;\n" + groundMat.fragmentShader;
const ground = new THREE.PlaneGeometry(220, 220, 220, 220).rotateX(-Math.PI / 2);

const grassMat = shader(`void main() { vec4 w = modelMatrix * vec4(position, 1.0);
    float tip = uv.y;
    float wave = noise(w.xz * 0.16 - vec2(time * 0.9, time * 0.45));
    float bend = (wave - 0.35) * 0.9 + 0.08 * sin(time * 3.0 + w.x * 2.0 + w.z);
    vec2 away = w.xz - hero.xz; float near = 1.0 - smoothstep(0.2, 1.3, length(away));
    w.xz += tip * (vec2(bend, bend * 0.5) + normalize(away + 0.001) * near * 0.7);
    w.y += hill(w.xz) - tip * near * 0.35;
    p = w.xyz; v = uv; k = wave; gl_Position = projectionMatrix * viewMatrix * w;
    if (wetness(w.xz) > 0.22) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
  `void main() { vec3 base = meadow(p.xz);
    vec3 c = mix(base * 0.82, base * 1.25 + vec3(0.12, 0.1, 0.0), v.y) + v.y * smoothstep(0.5, 0.8, k) * 0.16;
    gl_FragColor = vec4(haze(c, p), 1.0); }`, { side: THREE.DoubleSide });

const small = matchMedia("(max-width: 40rem), (pointer: coarse)").matches;
const patches = {};
function patch(wet) { // grass for one square, leaving a gap beside any water
  const id = Object.keys(DIRS).filter(wet).join("");
  if (patches[id]) return patches[id];
  const at = [], uv = [];
  for (let i = 0; i < (small ? 1100 : 3000); i++) {
    const x = rand(i) * CELL - HALF, z = rand(i + 4000) * CELL - HALF, h = 0.3 + rand(i + 8000) * 0.4, a = rand(i + 12000) * 3.14;
    if ((id.includes("n") && z < -2.6) || (id.includes("s") && z > 2.6) || (id.includes("e") && x > 2.6) || (id.includes("w") && x < -2.6)) continue;
    const dx = Math.cos(a) * 0.07, dz = Math.sin(a) * 0.07;
    at.push(x - dx, 0, z - dz, x + dx, 0, z + dz, x, h, z); uv.push(0, 0, 1, 0, 0.5, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  return (patches[id] = g);
}

const water = shader(`void main() { vec4 w = modelMatrix * vec4(position, 1.0);
    w.y = 0.05 * sin(w.x * 0.6 + time * 1.3) + 0.04 * sin(w.z * 0.9 - time * 1.7);
    p = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  `void main() {
    float m = wetness(p.xz) + 0.04 * (noise(p.xz * 0.8 + time * 0.3) - 0.5);
    if (m < 0.44) discard;
    float ripple = noise(p.xz * 0.9 + time * 0.6) - noise(p.xz * 1.4 - time * 0.8);
    vec3 c = mix(vec3(0.36, 0.85, 0.79), vec3(0.03, 0.30, 0.56), smoothstep(0.5, 0.95, m));
    c += ripple * 0.13 + step(0.36, ripple) * 0.4;
    float foam = step(0.75, sin(m * 60.0 + time * 2.2)) * (1.0 - smoothstep(0.55, 0.68, m));
    c = mix(c, vec3(0.95, 0.99, 1.0), max(foam, 1.0 - smoothstep(0.49, 0.53, m)));
    gl_FragColor = vec4(haze(c, p), 1.0); }`);
const sea = new THREE.PlaneGeometry(220, 220, 110, 110).rotateX(-Math.PI / 2);

// sky with drifting clouds, and far blue mountains
const sky = shader(`void main() { p = position; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }`,
  `void main() { vec3 d = normalize(p);
    vec3 c = mix(vec3(0.81, 0.92, 0.97), vec3(0.22, 0.55, 0.91), smoothstep(0.0, 0.5, d.y));
    vec2 q = d.xz / (d.y + 0.18) * 1.6 + time * 0.012;
    float n = noise(q) * 0.6 + noise(q * 2.7) * 0.28 + noise(q * 6.0) * 0.12;
    c = mix(c, vec3(1.0, 0.99, 0.95), smoothstep(0.52, 0.72, n) * smoothstep(0.02, 0.15, d.y));
    gl_FragColor = vec4(c, 1.0); }`, { side: THREE.BackSide, depthWrite: false });
// A ring of rugged mountains. Its shape is worked out once from layers of random bumps.
function bumps(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const at = (a, b) => rand(a * 57 + b * 131), ease = t => t * t * (3 - 2 * t);
  const u = ease(fx), w = ease(fz);
  return (at(ix, iz) * (1 - u) + at(ix + 1, iz) * u) * (1 - w) + (at(ix, iz + 1) * (1 - u) + at(ix + 1, iz + 1) * u) * w;
}
function ridges(x, z) { // sharp crests, with smaller and smaller crags on them
  let sum = 0, size = 0.55;
  for (let o = 0; o < 5; o++, size *= 0.5, x = x * 2.1 + 7, z = z * 2.1 + 3) sum += size * (1 - Math.abs(bumps(x, z) * 2 - 1)) ** 2;
  return sum;
}
function mountains() {
  const AROUND = 480, OUT = 40, IN = 112, DEEP = 70, at = [], index = [];
  for (let i = 0; i < AROUND; i++) for (let j = 0; j <= OUT; j++) {
    const a = i / AROUND * Math.PI * 2, t = j / OUT, r = IN + t * DEEP, x = Math.sin(a) * r, z = Math.cos(a) * r;
    const rise = Math.sin(Math.PI * t) ** 1.3;
    at.push(x, -3 + rise * (3 + 44 * ridges(x * 0.035, z * 0.035) * (0.45 + bumps(x * 0.018 + 20, z * 0.018 + 20))), z);
    if (j < OUT) {
      const v = i * (OUT + 1) + j, next = ((i + 1) % AROUND) * (OUT + 1) + j;
      index.push(v, v + 1, next, next, v + 1, next + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
  geo.setIndex(index); geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: { rockMap: { value: rockMap }, sunDir: { value: SUN } },
    vertexShader: `varying vec3 p, n;
      void main() { p = position; n = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D rockMap; uniform vec3 sunDir; varying vec3 p, n;
      void main() {
        vec3 up = normalize(n);
        vec2 q = vec2(p.x + p.z, p.y * 2.0);
        float grain = dot(texture2D(rockMap, q * 0.035).rgb, vec3(0.33)) * 9.0;
        float patchy = dot(texture2D(rockMap, p.xz * 0.011).rgb, vec3(0.33)) * 10.0;
        vec3 c = mix(vec3(0.13, 0.11, 0.10), vec3(0.25, 0.22, 0.20), clamp(patchy - 0.3, 0.0, 1.0));
        c = mix(vec3(0.045, 0.085, 0.035), c, smoothstep(5.0, 14.0, p.y + patchy * 4.0)); // wooded lower slopes
        c *= 0.55 + 0.55 * grain;
        float snow = smoothstep(19.0, 26.0, p.y + (patchy - 0.8) * 9.0 + (grain - 0.8) * 3.0) * smoothstep(0.35, 0.65, up.y);
        c = mix(c, vec3(0.82, 0.85, 0.9), snow);
        c *= vec3(0.45, 0.52, 0.68) + vec3(1.25, 1.12, 0.95) * max(dot(up, sunDir), 0.0);
        float mist = 0.3 + 0.55 * (1.0 - smoothstep(-2.0, 12.0, p.y)); // distance haze, thickest at the foot
        gl_FragColor = vec4(mix(c, vec3(0.46, 0.50, 0.62), mist), 1.0);
        #include <colorspace_fragment>
      }`,
  }));
}
function backdrop() {
  const g = new THREE.Group(), dome = new THREE.Mesh(new THREE.SphereGeometry(180, 32, 16), sky);
  g.add(dome);
  g.add(mountains());
  return g;
}

const mat = color => new THREE.MeshStandardMaterial({ color, roughness: 0.9 });
const box = new THREE.BoxGeometry(1, 1, 1), trunk = new THREE.CylinderGeometry(0.2, 0.28, 1, 7),
      leaves = new THREE.IcosahedronGeometry(1, 1), rock = new THREE.DodecahedronGeometry(1),
      roof = new THREE.ConeGeometry(1, 1, 4).rotateY(Math.PI / 4);
const M = {
  grass: mat(0x55c936), leaf: swaying(0x2f9e3a, 0.08), leaf2: swaying(0x56bd3d, 0.08),
  bark: mat(0x8a5a32), cliff: mat(0xb0a290), cliff2: mat(0xc7b8a2), wall: mat(0xfff0cf), roof: mat(0xd9573c),
  door: mat(0x5a3a22), glass: mat(0x8fd8ff), iron: mat(0x4a4d52), gold: mat(0xf0c040), petal: mat(0xfff45c),
};
function put(parent, geo, m, x, y, z, sx, sy, sz) {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z); o.scale.set(sx, sy, sz); o.castShadow = o.receiveShadow = !!m.isMeshStandardMaterial;
  parent.add(o);
  return o;
}
// 3D models from the Stylized Nature MegaKit by Quaternius (CC0), in public/models/nature
const models = {};
// counted so the loading bar can show how far along we are
const progress = { done: 0, total: 0 };
const tracked = promise => { progress.total++; return promise.finally(() => progress.done++); };
const loadModel = url => tracked(new GLTFLoader().loadAsync(url));
const HEIGHTS = { CommonTree_1: 5.5, CommonTree_3: 4.6, CommonTree_5: 5, Pine_1: 6, Pine_3: 5.2, TwistedTree_2: 5, Bush_Common: 1.1, Rock_Medium_1: 2.4, Rock_Medium_2: 2 };
const loaded = Promise.all(Object.entries(HEIGHTS).map(([name, height]) =>
  loadModel("/models/nature/" + name + ".glb").then(({ scene }) => {
    scene.traverse(o => {
      if (!o.isMesh) return;
      const old = o.material, leafy = old.name.startsWith("Leaves");
      const m = leafy ? swaying(0xffffff, 0.012) : new THREE.MeshStandardMaterial({ roughness: 0.9 });
      m.color.copy(old.color); m.map = old.map; m.alphaTest = old.alphaTest; m.side = old.side;
      o.material = name.startsWith("Rock") ? rockMat : m;
      o.castShadow = o.receiveShadow = true;
    });
    const box3 = new THREE.Box3().setFromObject(scene), k = height / (box3.max.y - box3.min.y);
    scene.scale.setScalar(k); scene.position.y = -box3.min.y * k;
    models[name] = new THREE.Group().add(scene);
  }).catch(err => console.warn("Couldn't load model " + name, err))));
function plant(g, name, x, z, size, turn) {
  if (!models[name]) return false;
  const o = models[name].clone();
  o.position.set(x, 0, z); o.scale.setScalar(size); o.rotation.y = turn; g.add(o);
  return true;
}
// Buildings from the Medieval Hexagon Pack by Kay Lousberg (KayKit, CC0), in public/models/village
const HOMES = ["home_A", "home_B"].flatMap(k => ["red", "blue", "green", "yellow"].map(c => k + "_" + c));
const SPECIALS = ["tavern_red", "church_blue", "blacksmith_blue", "market_red", "windmill_red", "well_red"];
const PROPS = ["barrel", "crate_A_big", "sack", "wheelbarrow"];
const villageLoaded = Promise.all([...HOMES, ...SPECIALS, ...PROPS].map(name =>
  loadModel("/models/village/" + name + ".glb").then(({ scene }) => {
    scene.traverse(o => {
      if (o.isMesh) o.castShadow = o.receiveShadow = true;
      if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ roughness: 0.85, map: o.material.map });
    });
    const box3 = new THREE.Box3().setFromObject(scene), size = box3.getSize(new THREE.Vector3());
    // buildings are sized by their footprint, so each one fits its plot
    scene.scale.setScalar(PROPS.includes(name) ? 0.8 / size.y : (name === "well_red" ? 2 : 3.7) / Math.max(size.x, size.z));
    models[name] = new THREE.Group().add(scene);
  }).catch(err => console.warn("Couldn't load model " + name, err))));
const pick = (list, i) => list[(rand(i) * list.length) | 0];
function street(g, seed) { // two plots and some clutter: mostly homes, sometimes something special
  [-2.4, 2.4].forEach((x, i) => {
    const name = rand(seed + i + 20) < 0.6 ? pick(HOMES, seed + i) : pick(SPECIALS, seed + i + 40);
    const turn = (rand(seed + i + 60) < 0.5 ? 0 : Math.PI) + (rand(seed + i + 61) - 0.5) * 0.3;
    if (!plant(g, name, x, 0, 1, turn)) return;
    if (name !== "well_red") put(g, box, rockMat, x, -0.55, 0, 3, 1.3, 2.6); // stone footing for slopes
  });
  for (let i = 0; i < 3; i++) plant(g, pick(PROPS, seed + i + 80), [-4.6, 0, 4.6][i], (rand(seed + i) < 0.5 ? -1 : 1) * 1.2, 1, i * 2);
}
const TREES = ["CommonTree_1", "CommonTree_3", "CommonTree_5", "Pine_1", "Pine_3", "CommonTree_3", "Pine_3", "TwistedTree_2"];
function barrier(kind, seed) {
  const g = new THREE.Group();
  if (kind === "house" && models.home_A_red) { street(g, Math.abs(seed)); return g; }
  if (kind === "trees" && models.Pine_1) {
    for (let i = 0; i < 4; i++) plant(g, TREES[(rand(seed + i) * TREES.length) | 0], -3.75 + i * 2.5, rand(seed + i + 3) * 1.4 - 0.7, 0.75 + rand(seed + i + 5) * 0.45, rand(seed + i) * 40);
    for (let i = 0; i < 3; i++) plant(g, "Bush_Common", -2.5 + i * 2.5, rand(seed + i + 7) * 1.6 - 0.8, 0.8 + rand(seed + i + 8) * 0.6, i * 2);
    return g;
  }
  if (kind === "cliff" && models.Rock_Medium_1) {
    for (let i = 0; i < 5; i++) plant(g, i % 2 ? "Rock_Medium_1" : "Rock_Medium_2", -4 + i * 2, rand(seed + i) - 0.5, 0.8 + rand(seed + i + 2) * 0.7, rand(seed + i) * 40);
    return g;
  }
    if (kind === "trees") for (let i = 0; i < 5; i++) {
    const x = -4 + i * 2, z = rand(seed + i) - 0.5, s = 0.8 + rand(seed + i + 9) * 0.6;
    put(g, trunk, M.bark, x, s, z, s, s * 2, s);
    for (const [dx, dy, r] of [[0, 2.6, 0.95], [-0.6, 2, 0.75], [0.65, 2.15, 0.75], [0.15, 3.25, 0.6], [-0.3, 2.55, 0.7]])
      put(g, leaves, i % 2 ? M.leaf : M.leaf2, x + dx * s, dy * s, z, r * s, r * s, r * s);
  }
  if (kind === "cliff") for (let i = 0; i < 6; i++) {
    const h = 1.2 + rand(seed + i) * 1.3;
    put(g, rock, rockMat, -4.2 + i * 1.7, h * 0.6, 0, 1.3, h, 1.1).rotation.y = i * 1.7;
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
// The meadow draws itself, so shadows go on a see-through sheet laid just above the ground.
const shade = new THREE.ShadowMaterial({ opacity: 0.32, depthWrite: false });
function shadowSheet(x, z) {
  const g = new THREE.PlaneGeometry(80, 80, 80, 80).rotateX(-Math.PI / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, hill(p.getX(i) + x, p.getZ(i) + z) + 0.15);
  const sheet = new THREE.Mesh(g, shade);
  sheet.position.set(x, 0, z); sheet.receiveShadow = true;
  return sheet;
}
function buildLand(cx, cy) {
  const land = new THREE.Group(), v = new THREE.Vector3();
  findSea(); mapSea(cx, cy);
  put(land, ground, groundMat, cx * CELL, 0, -cy * CELL, 1, 1, 1).frustumCulled = false;
  put(land, sea, water, cx * CELL, 0, -cy * CELL, 1, 1, 1).frustumCulled = false;
  for (let x = cx - VIEW; x <= cx + VIEW; x++) for (let y = cy - VIEW; y <= cy + VIEW; y++) {
    const wx = x * CELL, wz = -y * CELL, seed = x * 91 + y * 17;
    put(land, patch(() => false), grassMat, wx, 0, wz, 1, 1, 1);
    for (let i = 0; i < 9 && !seaCells.has(x + "," + y); i++) {
      const fx = wx + rand(seed + i) * 5 - 2.5, fz = wz + rand(seed + i + 50) * 5 - 2.5;
      put(land, leaves, i % 3 ? M.petal : M.wall, fx, hill(fx, fz) + 0.5, fz, 0.08, 0.06, 0.08);
    }
    for (const d of ["n", "e"]) {
      const kind = sideAt(x, y, d);
      const off = inland(x, y, d);
      if (kind === "open" || kind === "sea" || off === null) continue;
      const b = barrier(kind, seed + (d === "n" ? 3 : 7));
      b.position.set(wx + (d === "e" ? HALF + off : 0), 0, wz - (d === "n" ? HALF + off : 0));
      if (d === "e") b.rotation.y = Math.PI / 2;
      if (kind !== "sea") for (const o of b.children) {
        v.copy(o.position).applyEuler(b.rotation).add(b.position);
        o.position.y += hill(v.x, v.z) - 0.1;
      }
      land.add(b);
    }
  }
  return land;
}
// how far a barrier moves off its edge to stay on dry land, or null if both sides are water
function inland(x, y, d) {
  const [dx, dy] = DIRS[d], own = seaCells.has(x + "," + y), other = seaCells.has((x + dx) + "," + (y + dy));
  return own && other ? null : other ? -2.2 : own ? 2.2 : 0;
}
// named seas touching this square
function seaNames(cx, cy) {
  const near = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([i, j]) => [cx + i, cy + j]).filter(([x, y]) => seaCells.has(x + "," + y));
  return Object.entries(squares).filter(([k, q]) => q.seaName && near.some(([x, y]) => {
    const [sx, sy] = k.split(",").map(Number);
    return Object.entries(DIRS).some(([d, [dx, dy]]) => {
      const out = (x - sx) * dx + (y - sy) * dy, across = (x - sx) * dy + (y - sy) * dx;
      return q[d] === "sea" && out >= 1 && out <= 10 && across >= -4 && across <= 5;
    });
  })).map(([, q]) => q.seaName);
}
// 5: house sides that touch make one village
function villageAt(cx, cy) {
  const edges = Object.entries(squares).flatMap(([k, q]) => {
    const [x, y] = k.split(",").map(Number);
    return Object.entries(DIRS).filter(([d]) => q[d] === "house").map(([, [dx, dy]]) => ({ k,
      ends: [-1, 1].map(t => (2 * x + dx + t * dy) + "," + (2 * y + dy + t * dx)),
      here: (x === cx && y === cy) || (x + dx === cx && y + dy === cy) }));
  });
  const group = edges.filter(e => e.here), points = new Set(group.flatMap(e => e.ends));
  for (let grew = true; grew;) {
    grew = false;
    for (const e of edges) if (!group.includes(e) && e.ends.some(p => points.has(p))) { group.push(e); e.ends.forEach(p => points.add(p)); grew = true; }
  }
  return group.map(e => squares[e.k].village).find(Boolean);
}
function drawMap(cx, cy, springs) {
  const map = document.getElementById("map"), N = "http://www.w3.org/2000/svg", C = 24, out = [];
  const add = (tag, a) => { const e = document.createElementNS(N, tag); for (const k in a) e.setAttribute(k, a[k]); out.push(e); };
  map.setAttribute("viewBox", "-84 -84 168 168");
  add("rect", { x: -84, y: -84, width: 168, height: 168, fill: "#7ed957" });
  for (let x = cx - 4; x <= cx + 4; x++) for (let y = cy - 4; y <= cy + 4; y++) {
    const px = (x - cx) * C, py = (cy - y) * C;
    if (seaCells.has(x + "," + y)) add("rect", { x: px - 12, y: py - 12, width: 24, height: 24, fill: MAPCOL.sea });
    if (squares[x + "," + y]) add("rect", { x: px - 12, y: py - 12, width: 24, height: 24, fill: "#4fb83a" });
    if (sideAt(x, y, "n") !== "open") add("line", { x1: px - 12, y1: py - 12, x2: px + 12, y2: py - 12, stroke: MAPCOL[sideAt(x, y, "n")], "stroke-width": 5 });
    if (sideAt(x, y, "e") !== "open") add("line", { x1: px + 12, y1: py - 12, x2: px + 12, y2: py + 12, stroke: MAPCOL[sideAt(x, y, "e")], "stroke-width": 5 });
  }
  for (const r of staircases) add("rect", { x: (r.x - cx) * C - 4, y: (cy - r.y) * C - 4, width: 8, height: 8, fill: "#333", stroke: "#f0c040", "stroke-width": 2 });
  for (const k in springs) { // springs: a red-topped coil
    const [x, y] = k.split(",").map(Number), px = (x - cx) * C, py = (cy - y) * C;
    add("circle", { cx: px, cy: py, r: 8, fill: "#e8483f", stroke: "#fff", "stroke-width": 2 });
    add("path", { d: `M${px - 4} ${py + 3}l8 -2l-8 -2l8 -2`, fill: "none", stroke: "#fff", "stroke-width": 1.5 });
  }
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
export function openSurface(view, audio, at) { // at: where a parachute lands you
  // in a corridor, come up at the square that has the staircase (same rule as server.js)
  const cells = view.data.cells || [view.data];
  const upright = cells.length > 1 && cells[0].x === cells[1].x;
  const home = cells[upright ? cells.length - 1 : (cells.length - 1) >> 1];
  const startX = home.x, startY = home.y, music = at ? at.music : audio ? audio.playing : "none";
  if (audio) audio.setMusic("none");
  const sound = makeSound(audio ? audio.prefs : { sfx: true });
  view.surfaceUI.style.display = "none";

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x79cfff);
  scene.fog = new THREE.Fog(0xcfebf7, 30, 90);
  scene.add(new THREE.HemisphereLight(0xdff1ff, 0x8fae55, 0.5));
  const sun = new THREE.DirectionalLight(0xffe9b0, 2.2); scene.add(sun, sun.target);
  view.renderer.shadowMap.enabled = true;
  sun.castShadow = true; sun.shadow.mapSize.setScalar(small ? 1024 : 2048); sun.shadow.normalBias = 0.05;
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 120 });
  const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 400);
  const far = backdrop(); scene.add(far);
  applySky(scene, () => { far.children[0].visible = false; scene.fog.color.set(0xc4d0e0); }); // the photo replaces the painted dome
  let lift = 0;
  const hero = view.hero.root.clone(); hero.visible = true; hero.rotation.set(0, 0, 0); scene.add(hero);
  hero.traverse(o => { if (o.isMesh) o.castShadow = true; });
  const [legL, legR, armL, armR] = hero.children[0].children.slice(-4);
  // every staircase in the dungeon comes up as a stone stairwell
  const wells = new THREE.Group(); scene.add(wells);
  const ringShape = new THREE.TorusGeometry(1.2, 0.22, 6, 14).rotateX(Math.PI / 2), disc = new THREE.CylinderGeometry(1.15, 1.15, 0.1, 20);
  const dark = new THREE.MeshBasicMaterial({ color: 0x15110d });
  function drawWells() {
    wells.clear();
    for (const r of staircases) {
      const g = new THREE.Group(), x = r.x * CELL, z = -r.y * CELL; g.position.set(x, hill(x, z), z); g.userData.room = r; wells.add(g);
      put(g, disc, dark, 0, 0.55, 0, 1, 1, 1);
      put(g, ringShape, M.cliff, 0, 0.55, 0, 1, 1.6, 1);
      for (let i = 0; i < 4; i++) put(g, box, M.cliff2, -0.6 + i * 0.3, 0.75 - i * 0.04, -0.2 - i * 0.12, 0.32, 0.06, 0.9);
      for (const side of [-1.2, 1.2]) put(g, box, M.bark, side, 1.2, 0, 0.18, 2.4, 0.18);
      put(g, box, M.roof, 0, 2.45, 0, 2.8, 0.2, 0.35);
      put(g, leaves, M.gold, 0, 2.15, 0, 0.18, 0.22, 0.18);
    }
  }
  const startRoom = { id: home.id, x: startX, y: startY };
  staircases = [startRoom]; drawWells();
  const gotStairs = fetch("/api/staircases").then(r => r.json()).then(d => {
    staircases = [startRoom, ...d.rooms.filter(r => r.id !== startRoom.id)]; drawWells(); cellKey = "";
  }).catch(() => console.warn("Couldn't list the other staircases."));
  loaded.then(() => { cellKey = ""; });
  villageLoaded.then(() => { cellKey = ""; });

  const ui = document.createElement("div");
  ui.style.cssText = "position:absolute;left:8px;right:8px;top:8px;display:flex;justify-content:space-between;gap:8px;align-items:start;font:600 .9rem system-ui,sans-serif";
  const label = document.createElement("span"), buttonStyle = "background:#fff;color:#17324a;border:2px solid #17324a;border-radius:2px;padding:.35rem .7rem;font:inherit;cursor:pointer";
  label.style.cssText = "background:#17324a;color:#fff;padding:.35rem .7rem;border-radius:2px";
  ui.append(label); view.container.append(ui);
  // one button opens one menu under the view, for both the sides of a square and a spring
  const build = document.createElement("button");
  build.type = "button"; build.textContent = "Build here"; build.style.cssText = buttonStyle;
  ui.append(build);
  let panel = null;
  const building = () => panel && panel.open();
  const savedMap = document.getElementById("map"), oldNodes = [...savedMap.childNodes], oldBox = savedMap.getAttribute("viewBox");
  const title = document.getElementById("mapTitle"), legend = document.querySelector(".mapwrap > .legend");
  title.textContent = "Your map (surface)"; legend.hidden = true;
  // hide the text about the dungeon room you left
  const dungeonText = ["name", "desc", "hint", "compass", "meta"].map(id => document.getElementById(id));
  dungeonText.forEach(el => { el.style.display = "none"; });
  let here = at ? [at.x, at.y] : [startX, startY];
  // springs bounce you up to the clouds
  const springs = new THREE.Group(); scene.add(springs);
  const coil = new THREE.TorusGeometry(0.8, 0.12, 8, 24).rotateX(Math.PI / 2);
  let springList = {}, bounce = -1, springReady = false;
  function drawSprings() {
    springs.clear();
    for (const k in springList) {
      const [x, y] = k.split(",").map(Number), wx = x * CELL, wz = -y * CELL, h = hill(wx, wz);
      for (let i = 0; i < 4; i++) put(springs, coil, M.iron, wx, h + 0.15 + i * 0.25, wz, 1, 1, 1);
      put(springs, disc, M.roof, wx, h + 1.15, wz, 0.9, 1.5, 0.9);
    }
  }
  const gotSprings = fetch("/api/sky").then(r => r.json()).then(d => { springList = d.springs || {}; cellKey = ""; }).catch(() => {});
  let canBuild = false; // the admin can turn building off
  build.hidden = true;
  fetch("/api/settings").then(r => r.json()).then(d => { canBuild = d.building.surface; cellKey = ""; }).catch(() => {});
  const nameFields = (input, text) => {
    const l = document.createElement("label"); l.textContent = text; input.type = "text"; input.maxLength = 40; input.value = "";
    l.append(input); return [l];
  };
  const villageName = document.createElement("input"), seaName = document.createElement("input");

  // 1: digging down to a new dungeon room
  const dig = document.createElement("button");
  dig.type = "button"; dig.textContent = "Dig down"; dig.hidden = true; dig.style.cssText = buttonStyle; ui.append(dig);
  let dug = null;
  fetch("/api/dug").then(r => r.json()).then(d => { if (d.open) dug = new Set(d.taken); cellKey = ""; }).catch(() => {});
  dig.onclick = () => { // the page's own build form, so it matches the dungeon
    dig.blur(); held.clear(); target = null; if (panel) panel.close();
    const [x, y] = here;
    view.openDigger(x, y, descend).catch(() => { label.textContent = "Couldn't open the builder"; });
  };

  build.onclick = () => {
    build.blur();
    if (panel) panel.close();
    const [x, y] = here, k = x + "," + y;
    if (squares[k] || springList[k]) return;
    const spots = {};
    for (const d in DIRS) {
      const [dx, dy, back] = DIRS[d], other = squares[(x + dx) + "," + (y + dy)];
      spots[d] = other ? { locked: SIDE_NAMES[d] + ": " + CHOICES[other[back]].toLowerCase() }
        : { choices: Object.entries(CHOICES).map(([v, text]) => [v, text.toLowerCase()]), value: "open" };
    }
    const noSpring = seaCells.has(k) || staircases.some(r => r.x === x && r.y === y) ? "No spring here" : "";
    spots.c = noSpring ? { locked: noSpring } : { choices: [["", "No spring"], ["spring", "Spring"]], value: "" };
    held.clear(); target = null;
    panel = buildPanel({ title: "Build on square (" + x + ", " + y + ")",
      hint: "You can build on a square only once, so choose everything now. Directions set the sides; the middle adds a spring.", spots,
      onSave: async v => {
        const sides = {}; for (const d in DIRS) sides[d] = spots[d].locked ? "open" : v[d];
        const changed = Object.values(sides).some(s => s !== "open");
        if (!changed && v.c !== "spring") throw new Error("Choose something to build first.");
        const saved = await post("/api/surface", { x, y, sides, spring: v.c === "spring", village: villageName.value, seaName: seaName.value });
        squares = saved.squares; if (saved.springs) { springList = saved.springs; springReady = false; }
        cellKey = "";
      } });
    const form = document.getElementById("build").nextElementSibling;
    form.querySelector(".actions").before(...nameFields(villageName, "Village name (not used if the houses join a named village)"), ...nameFields(seaName, "Sea name (if you add a sea)"));
  };
  const gotSquares = fetch("/api/surface").then(r => r.json()).then(d => { squares = d.squares || {}; cellKey = ""; })
    .catch(() => { label.textContent = "Couldn't load buildings"; });

  const pos = { x: (at ? at.x : startX) * CELL, z: -(at ? at.y : startY) * CELL + (at ? 3 : 2) }, held = new Set(), canvas = view.renderer.domElement;
  const KEYS = { arrowup: "n", w: "n", arrowdown: "s", s: "s", arrowleft: "w", a: "w", arrowright: "e", d: "e" };
  const ray = new THREE.Raycaster(), floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let target = null, pointing = false, world = null, cellKey = "", last = performance.now(), t = 0, stride = 0, armed = false, finished = false, wanted = null, pressed = null, wantedSpring = null;

  const onKey = e => {
    const k = KEYS[e.key.toLowerCase()];
    if (e.target.closest?.("form") || building()) return e.stopImmediatePropagation();
    if (e.key === "Escape") return e.stopImmediatePropagation();
    if (!k || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault(); e.stopImmediatePropagation(); // stops the dungeon view treating this as "go down"
    ac && ac.resume();
    if (e.type === "keydown") { held.add(k); target = null; wanted = null; wantedSpring = null; } else held.delete(k);
  };
  const aim = e => {
    const r = canvas.getBoundingClientRect(), p = new THREE.Vector3();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera);
    floor.constant = -hill(pos.x, pos.z);
    // clicking a stairwell walks you to it
    const hit = ray.intersectObjects(wells.children, true)[0];
    wanted = null; wantedSpring = null;
    const coilHit = pressed && ray.intersectObjects(springs.children)[0];
    if (coilHit) {
      const x = Math.round(coilHit.point.x / CELL), y = Math.round(-coilHit.point.z / CELL);
      wantedSpring = x + "," + y; target = { x: x * CELL, z: -y * CELL };
    } else if (hit && pressed) { let g = hit.object; while (g.parent !== wells) g = g.parent; wanted = g.userData.room; target = { x: g.position.x, z: g.position.z }; }
    else if (ray.ray.intersectPlane(floor, p)) target = { x: p.x, z: p.z };
  };
  const onDown = e => { pointing = true; pressed = [e.clientX, e.clientY]; ac && ac.resume(); aim(e); };
  // a slightly shaky click isn't a drag; a real drag steers, and forgets the clicked staircase
  const onMove = e => {
    if (!pointing || (pressed && Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) < 10)) return;
    pressed = null; wantedSpring = null; aim(e);
  };
  const onUp = () => { pointing = false; };
  const onBlur = () => held.clear();
  addEventListener("keydown", onKey, true); addEventListener("keyup", onKey, true);
  addEventListener("pointerup", onUp); addEventListener("blur", onBlur);
  canvas.addEventListener("pointerdown", onDown); canvas.addEventListener("pointermove", onMove);

  function cleanup() {
    if (finished) return;
    finished = true; clearInterval(watch); sound.stop(); ui.remove(); if (panel) panel.close(); loading.remove();
    title.textContent = "Your map"; legend.hidden = false;
    dungeonText.forEach(el => { el.style.display = ""; });
    removeEventListener("keydown", onKey, true); removeEventListener("keyup", onKey, true);
    removeEventListener("pointerup", onUp); removeEventListener("blur", onBlur);
    canvas.removeEventListener("pointerdown", onDown); canvas.removeEventListener("pointermove", onMove);
  }
  function leave() {
    if (finished) return;
    cleanup();
    savedMap.setAttribute("viewBox", oldBox); savedMap.replaceChildren(...oldNodes);
    history.replaceState(null, "", "#" + view.data.id); // the address is a dungeon room again
    view.setActive(true); view.exitSurface(); // walk back down the stairs
    if (audio) audio.setMusic(music);
  }
  // go down a different staircase: change to its room, then play the climb down
  function descend(id) {
    finished || view.fadeOut().then(() => {
      if (finished) return;
      cleanup(); view.setActive(true);
      location.hash = id; // the page loads that room
      let tries = 0;
      const wait = setInterval(() => {
        if (++tries > 100) return clearInterval(wait);
        if (!view.data || view.data.id !== id || view.mode !== "free") return;
        clearInterval(wait); view.stairT = 1; view.path = []; view.mode = "descend";
      }, 50);
    });
  }
  // if the page changes room some other way (map, Back button), tidy up
  const watch = setInterval(() => { if (view.mode !== "surface") cleanup(); }, 200);

  // Barriers are solid lines: push the hero out of any that are too close, which lets him slide round their ends.
  function resolve() {
    const cx = Math.round(pos.x / CELL), cy = Math.round(-pos.z / CELL), R = 1.6;
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (const d of ["n", "e"]) {
      const off = inland(x, y, d);
      if (["open", "sea"].includes(sideAt(x, y, d)) || off === null) continue;
      const nx = d === "n" ? Math.max(x * CELL - HALF, Math.min(x * CELL + HALF, pos.x)) : x * CELL + HALF + off;
      const nz = d === "e" ? Math.max(-y * CELL - HALF, Math.min(-y * CELL + HALF, pos.z)) : -y * CELL - HALF - off;
      const dx = pos.x - nx, dz = pos.z - nz, dist = Math.hypot(dx, dz);
      if (dist > 0.001 && dist < R) { pos.x = nx + dx / dist * R; pos.z = nz + dz / dist * R; }
    }
  }
  // Dry land only. The one exception is the tiny gap where two land squares touch at their corners.
  const flooded = (x, y) => seaCells.has(x + "," + y);
  const squareAt = p => [Math.round(p.x / CELL), Math.round(-p.z / CELL)];
  function dry(p) {
    const [x, y] = squareAt(p);
    if (!flooded(x, y)) return true;
    const lx = p.x - x * CELL, lz = p.z + y * CELL;
    return HALF - Math.abs(lx) < 1 && HALF - Math.abs(lz) < 1 && !flooded(x + Math.sign(lx), y) && !flooded(x, y - Math.sign(lz));
  }
  // No step may go into the sea, or across a side that has trees, a cliff or houses on it.
  function allowed(from, to) {
    if (!dry(to) && dry(from)) return false; // if a new sea has caught you, you can still walk out
    const [x, y] = squareAt(from), [tx, ty] = squareAt(to);
    if (flooded(x, y) || flooded(tx, ty)) return true;
    const crossed = [tx > x && "e", tx < x && "w", ty > y && "n", ty < y && "s"].filter(Boolean);
    return crossed.every(d => ["open", "sea"].includes(sideAt(x, y, d)));
  }
  let facing = 0;
  // stay dark until the buildings, trees and saved squares are ready (but never longer than 8 seconds)
  const loading = document.createElement("div"), track = document.createElement("div"), fill = document.createElement("div");
  loading.style.cssText = "position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.6rem;background:#0b0f10;color:#ffe2a8;font:600 1rem system-ui,sans-serif";
  loading.setAttribute("role", "status");
  track.style.cssText = "width:min(70%,20rem);height:.9rem;border:2px solid #e0a043;border-radius:2px;overflow:hidden";
  fill.style.cssText = "width:0;height:100%;background:#e0a043;transition:width .2s";
  track.append(fill); loading.append("Loading the surface\u2026", track); view.container.append(loading);
  const counted = [tracked(gotSquares), tracked(gotStairs), tracked(gotSprings)];
  const tick = setInterval(() => { fill.style.width = 100 * progress.done / progress.total + "%"; }, 100);
  Promise.race([Promise.all([...counted, loaded, villageLoaded]), new Promise(done => setTimeout(done, 8000))])
    .then(() => {
      clearInterval(tick); fill.style.width = "100%";
      setTimeout(() => { loading.remove(); if (!finished) view.fadeIn(); }, 300);
    });

  function toSky(x, y) {
    cleanup(); savedMap.setAttribute("viewBox", oldBox); savedMap.replaceChildren(...oldNodes);
    dungeonText.forEach(el => { el.style.display = "none"; });
    const show = () => dungeonText.forEach(el => { el.style.display = ""; });
    const gone = setInterval(() => { if (view.mode !== "surface") { clearInterval(gone); show(); } }, 200);
    openSky(view, audio, { x, y }, spot => { clearInterval(gone); show(); openSurface(view, audio, { ...spot, music }); });
  }
  if (at && at.sky) return toSky(at.x, at.y); // reloaded while in the sky

  view.renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt; time.value = t;
    let mx = (held.has("e") ? 1 : 0) - (held.has("w") ? 1 : 0), mz = (held.has("s") ? 1 : 0) - (held.has("n") ? 1 : 0);
    if (!mx && !mz && target) {
      mx = target.x - pos.x; mz = target.z - pos.z;
      if (Math.hypot(mx, mz) < 0.2) { mx = mz = 0; target = null; }
    }
    if (building()) { mx = mz = 0; target = null; }
    const len = Math.hypot(mx, mz), before = { ...pos };
    if (len) {
      for (const [axis, amount] of [["x", mx], ["z", mz]]) {
        const from = { ...pos };
        pos[axis] += amount / len * SPEED * dt;
        if (!allowed(from, pos)) pos[axis] = from[axis];
      }
      const settled = { ...pos };
      resolve(); // then keep clear of the trees, rocks and walls themselves
      if (!allowed(settled, pos)) Object.assign(pos, settled);
      const turn = Math.atan2(mx, mz) - facing;
      facing += Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, dt * 14);
    }
    const walked = Math.hypot(pos.x - before.x, pos.z - before.z), was = Math.floor(stride / 1.4);
    stride += walked;
    const cx = Math.round(pos.x / CELL), cy = Math.round(-pos.z / CELL);
    here = [cx, cy];
    if (Math.floor(stride / 1.4) !== was) sound.step();
    sound.update(Object.keys(DIRS).map(d => sideAt(cx, cy, d)).filter(k => k !== "open").concat([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([i, j]) => seaCells.has((cx + i) + "," + (cy + j))) ? ["sea"] : []), t);
    if (world) for (const sail of world.userData.sails) sail.rotation.z = t * 0.8;
    if (cellKey !== cx + "," + cy) {
      cellKey = cx + "," + cy;
      if (world) { scene.remove(world); world.userData.sheet.geometry.dispose(); }
      world = buildLand(cx, cy); scene.add(world);
      world.add(world.userData.sheet = shadowSheet(cx * CELL, -cy * CELL));
      drawWells(); drawSprings();
      world.userData.sails = []; world.traverse(o => { if (o.name.includes("fan")) world.userData.sails.push(o); });
      // show the names of the village here and of any sea close by
      const names = [];
      const village = villageAt(cx, cy);
      if (village) names.push("Village of " + village);
      names.push(...seaNames(cx, cy));
      label.textContent = [...names, "Surface (" + cx + ", " + cy + ")"].join(" · ");
      dig.hidden = !dug || dug.has(cx + "," + cy) || seaCells.has(cx + "," + cy) || !!springList[cx + "," + cy];
        showAddress("surface", cx, cy, startRoom.id, () => !finished && here[0] === cx && here[1] === cy);
      build.hidden = !canBuild || !!squares[cx + "," + cy] || !!springList[cx + "," + cy]; // one build per square
      drawMap(cx, cy, springList);
    }
    const swing = walked > 0.001 ? Math.sin(stride * 2.6) * 0.75 : 0;
    legL.rotation.x = swing; legR.rotation.x = -swing; armL.rotation.x = -swing * 0.85; armR.rotation.x = swing * 0.85;
    const y = hill(pos.x, pos.z);
    hero.rotation.set(0, facing, 0);
    hero.position.set(pos.x, y + (walked > 0.001 ? Math.abs(Math.sin(stride * 2.2)) * 0.08 : 0), pos.z);
    heroAt.value.copy(hero.position);
    // step on a spring: squash, then shoot up into the sky
    const sx = cx * CELL, sz = -cy * CELL, onSpring = springList[cx + "," + cy] && Math.hypot(pos.x - sx, pos.z - sz) < 1;
    if (!onSpring) springReady = true;
    else if (springReady && bounce < 0 && (held.size || wantedSpring === cx + "," + cy)) {
      if (panel) panel.close();
      bounce = 0; springReady = false;
      const boing = skySound(audio ? audio.prefs : { sfx: true });
      boing.note(120, 700, 0.5, 0.35); boing.note(200, 1400, 0.9, 0.15, 0.2);
    }
    if (bounce >= 0) {
      bounce += dt; target = null; held.clear(); pos.x = sx; pos.z = sz;
      hero.position.y = y + (bounce < 0.25 ? 1.2 - bounce * 3 : (bounce - 0.25) ** 2 * 40);
      if (bounce > 1.3) { toSky(cx, cy); return; }
    }
    // walk into any stairwell to go down it
    let near = null, best = Infinity;
    for (const r of staircases) { const d = Math.hypot(pos.x - r.x * CELL, pos.z + r.y * CELL); if (d < best) { best = d; near = r; } }
    if (best > 1.9) armed = true;
    camera.aspect = (view.container.clientWidth || 4) / (view.container.clientHeight || 3); camera.updateProjectionMatrix();
    // low enough to see the horizon; rises when something stands between you and the camera
    lift += ((sideAt(cx, cy, "s") === "open" ? 0 : 1) - lift) * Math.min(1, dt * 2);
    camera.position.set(pos.x, Math.max(y + 5 + lift * 4.5, hill(pos.x, pos.z + 11.5) + 2.5), pos.z + 11.5); camera.lookAt(pos.x, y + 1.6, pos.z - 3);
    far.position.set(pos.x, 0, pos.z);
    // the sun travels with you, so shadows stay sharp wherever you walk
    sun.target.position.copy(hero.position);
    sun.position.copy(hero.position).addScaledVector(SUN, 60);
    view.renderer.render(scene, camera);
    // go down a staircase you clicked on, or one you steer into with the keys
    const clicked = wanted && Math.hypot(pos.x - wanted.x * CELL, pos.z + wanted.y * CELL) < 1.5 ? wanted : null;
    const use = clicked || (held.size && armed && best < 1.5 ? near : null);
    if (use) {
      armed = false; target = null; wanted = null;
      if (use.id === startRoom.id) leave(); else descend(use.id);
    }
  });
}

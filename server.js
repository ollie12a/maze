// Shared maze server: Express + Postgres (or a JSON file when DATABASE_URL isn't set).
// Run: npm install && npm start   (then open http://localhost:3000)
const fs = require("fs");
const express = require("express");
const compression = require("compression");
const path = require("path");
const crypto = require("crypto");
const { loadBlocklist, isClean } = require("./filter");
const { createStore, readFile } = require("./store");

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "maze.json");
const store = createStore({ databaseUrl: process.env.DATABASE_URL, dataFile: DATA_FILE });
const DIRS = ["north", "east", "south", "west"];
const OPPOSITE = { north: "south", south: "north", east: "west", west: "east" };
const DELTA = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] };
const LIMITS = { name: 60, description: 600 };
const BUILDS_PER_HOUR = 10; // per IP
// Dead ends are welcome, but only while the maze keeps at least this many places to grow.
// Below this, every new room must leave the number of growth points the same or higher.
const MIN_OPEN = Number(process.env.MIN_OPEN) || 5;
// Set ADMIN_PASSWORD in your host's environment settings to turn on /admin.html. Unset = admin is off.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
// Visitors pick cosmetic design options from fixed lists. Keep the built-in keys in sync with index.html.
const BASE_OPTIONS = {
  wall: ["stone", "mossy", "sandstone", "basalt", "brick"],
  floor: ["flagstone", "planks", "dirt", "tiles"],
  light: ["torch", "candles", "crystals", "dark"],
  feature: ["none", "fountain", "statue", "pillars", "campfire", "table", "staircase"],
  decor: ["barrels", "crates", "chest", "bookshelf", "rug", "banners"],   // pick up to MAX_DECOR
  wallpaper: ["none", "plain", "stripes", "diamonds", "dots"],
  music: ["none", "harp", "tavern", "dungeon", "chimes", "march", "lullaby"],
};
const MAX_DECOR = 3;
// paper = wallpaper colour; tileA / tileB = chequered floor colours ("" = use the wall's own colours)
const DEFAULT_STYLE = { wall: "stone", floor: "flagstone", light: "torch", feature: "none", decor: [], picture: "",
                        wallpaper: "none", paper: "#d9c9a8", tileA: "", tileB: "", music: "none" };

// Optional 3D models: files in public/models listed in public/models/catalog.json.
// An entry only counts if its .glb file is really there, so a half-finished catalog can't break anything.
const MODELS_DIR = path.join(__dirname, "public", "models");
function loadModels() {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(MODELS_DIR, "catalog.json"), "utf8"));
    const taken = new Set([...BASE_OPTIONS.feature, ...BASE_OPTIONS.decor]);
    return list.filter(m => m && /^[a-z0-9-]{1,40}$/.test(m.key) && !taken.has(m.key) &&
      (m.slot === "decor" || m.slot === "center") && typeof m.file === "string" && /^[\w.-]+\.glb$/i.test(m.file) &&
      fs.existsSync(path.join(MODELS_DIR, m.file)))
      .map(m => ({ key: m.key, label: String(m.label || m.key).slice(0, 40), file: m.file, slot: m.slot,
        height: Number(m.height) || undefined, rotate: Number(m.rotate) || undefined, radius: Number(m.radius) || undefined,
        yOffset: Number(m.yOffset) || undefined, credit: m.credit || null }));
  } catch { return []; }
}
const models = loadModels();
function styleOptions() {
  return {
    ...BASE_OPTIONS,
    feature: [...BASE_OPTIONS.feature, ...models.filter(m => m.slot === "center").map(m => m.key)],
    decor: [...BASE_OPTIONS.decor, ...models.filter(m => m.slot === "decor").map(m => m.key)],
  };
}
// Anything that isn't on the lists (or is missing, e.g. rooms built before an option existed) falls back to the default.
function cleanStyle(s) {
  const opts = styleOptions(), out = {};
  for (const k of ["wall", "floor", "light", "feature", "wallpaper", "music"]) out[k] = s && opts[k].includes(s[k]) ? s[k] : DEFAULT_STYLE[k];
  const hex = (v, fallback) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback;
  out.paper = hex(s && s.paper, DEFAULT_STYLE.paper);
  out.tileA = hex(s && s.tileA, "");
  out.tileB = hex(s && s.tileB, "");
  const picked = s && Array.isArray(s.decor) ? s.decor : [];
  out.decor = [...new Set(picked.filter(d => opts.decor.includes(d)))].slice(0, MAX_DECOR);
  // A 10 x 10 picture is 100 characters, each a colour number 0-f. A blank (all 0) picture means "no picture".
  const pic = s && typeof s.picture === "string" ? s.picture.toLowerCase() : "";
  out.picture = /^[0-9a-f]{100}$/.test(pic) && !/^0+$/.test(pic) ? pic : "";
  if (s && /^[0-9a-f]{10}$/.test(s.run)) out.run = s.run;   // squares of one corridor share this
  return out;
}
const blocklist = loadBlocklist(path.join(__dirname, "blocklist.txt"));

// ---- storage ---------------------------------------------------------------
// Every room has grid coordinates (x, y); the entrance is (0, 0), north is +y, east is +x.
// rooms[id].exits: { north: "<roomId>" | null }
//   a direction that is missing  = solid wall
//   a direction set to null      = path that hasn't been built yet
//   a direction set to a roomId  = door to that room
function freshMaze() {
  const id = "start";
  return { start: id, removed: [], rooms: { [id]: {
    id, x: 0, y: 0, name: "The Entrance",
    description: "A stone hall lit by a single torch. Three archways lead into darkness. Nobody has built anything beyond them yet.",
    exits: { north: null, east: null, west: null },
    style: cleanStyle(null),
    createdAt: Date.now()
  } } };
}

// The whole maze lives in memory while the server runs; every change is also written to the store.
const db = { start: "start", rooms: {}, removed: [] };

// Index of rooms by position, so we can tell what already exists at any spot.
const key = (x, y) => x + "," + y;
const byPos = new Map();
function rebuildIndex() {
  byPos.clear();
  for (const r of Object.values(db.rooms)) byPos.set(key(r.x, r.y), r);
}

// Fill `db` from the store. Used at startup, and again after a failed save so memory matches storage.
async function loadFromStore() {
  const data = await store.load();
  if (!data) return false;
  db.start = data.start; db.rooms = data.rooms; db.removed = data.removed;
  rebuildIndex();
  return true;
}

async function init() {
  if (await loadFromStore()) return;
  // Nothing stored yet. Bring over an old maze.json if there is one, otherwise start a new maze.
  const legacy = store.kind === "postgres" ? readFile(DATA_FILE) : null;
  const data = legacy || freshMaze();
  db.start = data.start; db.rooms = data.rooms; db.removed = data.removed;
  rebuildIndex();
  await store.persist(db, { upsert: Object.values(db.rooms), remove: [], meta: { start: db.start, removed: db.removed } });
  console.log(legacy ? "Imported the existing maze.json into the database." : "Started a new maze.");
}

// Changes run one at a time, so two visitors can't tangle each other's saves.
let queue = Promise.resolve();
const withLock = fn => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

// Wrap a handler that changes the maze. The handler edits memory and returns
// { status, body, changes }. We save `changes`; if saving fails we put memory back as it was.
const mutate = handler => async (req, res) => {
  try {
    const out = await withLock(async () => {
      const result = handler(req);
      if (result.changes) {
        try { await store.persist(db, result.changes); }
        catch (err) { await loadFromStore().catch(() => {}); throw err; }
      }
      return result;
    });
    res.status(out.status || 200).json(out.body);
  } catch (err) {
    console.error("Save failed:", err);
    res.status(500).json({ error: "Something went wrong saving that. Please try again." });
  }
};

// What is next to the spot (x, y) in direction d?
//   "free": nothing there        -> a new path can be opened
//   "join": a room with an unbuilt path facing us -> the two rooms get connected
//   "wall": a room with a solid wall facing us    -> we get a wall too
function neighbour(x, y, d) {
  const n = byPos.get(key(x + DELTA[d][0], y + DELTA[d][1]));
  if (!n) return { status: "free" };
  return OPPOSITE[d] in n.exits && n.exits[OPPOSITE[d]] === null
    ? { status: "join", room: n } : { status: "wall", room: n };
}

// A "growth point" is an unbuilt path that someone could really build a room at:
// the spot beyond it must have at least one side that isn't walled off or already taken,
// otherwise a room built there would be a pocket with nowhere to go.
// The ids of every room you can walk to through doors from the given rooms.
// Rooms the admin built off on their own aren't reachable from the entrance.
function reachable(from = [db.start]) {
  const found = new Set(from);
  for (const id of found) for (const next of Object.values(db.rooms[id].exits)) if (next && db.rooms[next]) found.add(next);
  return found;
}

function growthPoints() {
  let count = 0;
  for (const r of [...reachable()].map(id => db.rooms[id])) {
    for (const [d, target] of Object.entries(r.exits)) {
      if (target !== null) continue;
      const nx = r.x + DELTA[d][0], ny = r.y + DELTA[d][1];
      if (DIRS.some(d2 => neighbour(nx, ny, d2).status === "free")) count++;
    }
  }
  return count;
}

// Work out what a new room at the end of `dir` would look like.
function planRoom(from, dir, wanted) {
  const nx = from.x + DELTA[dir][0], ny = from.y + DELTA[dir][1];
  const exits = {}, joins = [];   // joins = existing rooms this one connects to (includes `from`)
  for (const d of DIRS) {
    const n = neighbour(nx, ny, d);
    if (n.status === "join") { exits[d] = n.room.id; joins.push([d, n.room]); }
    else if (n.status === "free" && wanted.has(d)) exits[d] = null;
    // "wall": leave the exit out, so it's a wall on our side too
  }
  return { nx, ny, exits, joins };
}
function commit(room, joins) {
  db.rooms[room.id] = room;
  byPos.set(key(room.x, room.y), room);
  for (const [d, other] of joins) other.exits[OPPOSITE[d]] = room.id; // open the door from their side too
}
function revert(room, joins) {
  delete db.rooms[room.id];
  if (byPos.get(key(room.x, room.y)) === room) byPos.delete(key(room.x, room.y)); // never remove someone else's entry
  for (const [d, other] of joins) other.exits[OPPOSITE[d]] = null;
}
// Try the build, count growth points, then undo it. Allowed if the maze can always still grow,
// and either has plenty of room to grow or this build doesn't make things worse.
function keepsMazeGrowing(room, joins) {
  const before = growthPoints();
  commit(room, joins);
  const after = growthPoints();
  revert(room, joins);
  return after >= 1 && (after >= MIN_OPEN || after >= before);
}

// ---- simple per-IP rate limit ---------------------------------------------
const builds = new Map();
function allowBuild(ip) {
  const now = Date.now(), hour = 3600e3;
  const recent = (builds.get(ip) || []).filter(t => now - t < hour);
  if (recent.length >= BUILDS_PER_HOUR) return false;
  recent.push(now); builds.set(ip, recent);
  return true;
}

// ---- api -------------------------------------------------------------------
const app = express();
let settings; // which worlds visitors may build in (set up below)
// Behind a host's proxy (Render sets RENDER), req.ip must come from the forwarded header,
// or every visitor would look like the same address and share one rate limit.
if (process.env.RENDER || process.env.TRUST_PROXY) app.set("trust proxy", 1);
app.use(compression());
app.use(express.json({ limit: "10kb" }));
// three.js (the 3D library) is served from our own server rather than a third-party CDN.
app.use("/vendor/three", express.static(path.join(__dirname, "node_modules/three/build"), { maxAge: "7d" }));
app.use("/vendor/three-addons", express.static(path.join(__dirname, "node_modules/three/examples/jsm"), { maxAge: "7d" })); // model loaders
app.use(express.static(path.join(__dirname, "public")));

// exitNames: the name of the room behind each built door, shown on a sign above the doorway
const publicRoom = r => {
  const exits = settings.building.dungeon ? r.exits : Object.fromEntries(Object.entries(r.exits).filter(([, t]) => t !== null));
  const exitNames = {};
  for (const [d, target] of Object.entries(r.exits)) if (target && db.rooms[target]) exitNames[d] = db.rooms[target].name;
  return { id: r.id, x: r.x, y: r.y, name: r.name, description: r.description, exits, exitNames, style: cleanStyle(r.style) };
};

// For each unbuilt path, describe what surrounds the room that would be built there,
// so the build form can say which paths join existing rooms and which are blocked.
function previewFor(room) {
  const preview = {};
  for (const [dir, target] of Object.entries(room.exits)) {
    if (target !== null) continue;
    const nx = room.x + DELTA[dir][0], ny = room.y + DELTA[dir][1];
    if (byPos.has(key(nx, ny))) continue; // a path into an occupied spot can't be built, so there's nothing to preview
    const around = {};
    for (const d of DIRS) around[d] = neighbour(nx, ny, d).status;
    // Would a room with no extra paths (a dead end) be allowed here right now?
    const p = planRoom(room, dir, new Set());
    const test = { id: "preview", x: p.nx, y: p.ny, exits: p.exits };
    preview[dir] = { around, deadEndOk: keepsMazeGrowing(test, p.joins) };
  }
  return preview;
}

// Every square of the corridor this room belongs to
function corridorOf(room) {
  const run = room.style && room.style.run, found = [room];
  if (run) for (let i = 0; i < found.length; i++) for (const id of Object.values(found[i].exits)) {
    const n = id && db.rooms[id];
    if (n && n.style.run === run && !found.includes(n)) found.push(n);
  }
  return found.sort((a, b) => a.x - b.x || a.y - b.y);
}

app.get("/api/models", (_req, res) => res.json({ models }));

// Places a quest item can go: built rooms, plus empty squares that building from an open path could reach.
function questSpots() {
  const rooms = Object.values(db.rooms), MARGIN = 11;   // a little more than the quest distance
  const linked = [...reachable()].map(id => db.rooms[id]);
  if (!settings.building.dungeon) return linked.map(r => ({ x: r.x, y: r.y }));
  const xs = rooms.map(r => r.x), ys = rooms.map(r => r.y);
  const minX = Math.min(...xs) - MARGIN, maxX = Math.max(...xs) + MARGIN;
  const minY = Math.min(...ys) - MARGIN, maxY = Math.max(...ys) + MARGIN;
  const seen = new Set(), todo = [];
  const visit = (x, y) => {
    if (x < minX || x > maxX || y < minY || y > maxY || byPos.has(key(x, y)) || seen.has(key(x, y))) return;
    seen.add(key(x, y)); todo.push({ x, y });
  };
  for (const r of linked) for (const [d, target] of Object.entries(r.exits)) if (target === null) visit(r.x + DELTA[d][0], r.y + DELTA[d][1]);
  for (let i = 0; i < todo.length; i++) for (const d of DIRS) visit(todo[i].x + DELTA[d][0], todo[i].y + DELTA[d][1]);
  return [...linked.map(r => ({ x: r.x, y: r.y })), ...todo];
}
app.get("/api/spots", (_req, res) => res.json({ spots: questSpots() }));

app.get("/api/start", (_req, res) => res.json({ id: db.start }));

app.get("/api/rooms/:id", (req, res) => {
  const room = db.rooms[req.params.id];
  if (!room) return res.status(404).json({ error: "That room doesn't exist." });
  res.json({ cells: corridorOf(room).map(r => ({ ...publicRoom(r), preview: previewFor(r) })), room: publicRoom(room), preview: previewFor(room), totalRooms: Object.keys(db.rooms).length,
    removed: db.removed || [], // recently deleted room ids, so visitors' maps can forget them
    epoch: db.rooms[db.start].createdAt }); // changes if the maze is ever reset
});

const fail = (status, error) => ({ status, body: { error } });

app.post("/api/rooms", mutate(req => {
  if (!settings.building.dungeon) return fail(403, "Building in the dungeon is turned off.");
  const { fromId, direction, name, description, openExits, style } = req.body || {};
  const from = db.rooms[fromId];
  if (!from) return fail(404, "The room you came from doesn't exist.");
  if (!DIRS.includes(direction)) return fail(400, "Invalid direction.");

  const nx = from.x + DELTA[direction][0], ny = from.y + DELTA[direction][1];

  // The path must be an unbuilt one, and the spot must be empty
  // (this also stops two people building the same spot at once).
  if (from.exits[direction] !== null || byPos.has(key(nx, ny))) {
    return fail(409, "Someone already built a room there. Reload to see it.");
  }

  const cleanName = String(name || "").trim().slice(0, LIMITS.name);
  const cleanDesc = String(description || "").trim().slice(0, LIMITS.description);
  if (!cleanName) return fail(400, "Give the room a name.");

  if (!isClean(cleanName, blocklist) || !isClean(cleanDesc, blocklist)) {
    return fail(400, "Your text includes a word that isn't allowed here. Please reword it.");
  }

  const length = Math.max(1, Math.min(4, Math.floor(Number(req.body.length)) || 1));
  const wanted = new Set(Array.isArray(openExits) ? openExits : []);
  const newId = () => crypto.randomBytes(5).toString("hex");
  const run = length > 1 ? newId() : "", look = cleanStyle({ ...style, run: "" });
  if (run) look.run = run;

  // Add the squares one at a time, then undo them all if the build isn't allowed.
  const before = growthPoints(), made = [];
  const undo = () => [...made].reverse().forEach(p => revert(p.room, p.joins));
  let last = from;
  for (let i = 0; i < length; i++) {
    if (byPos.has(key(last.x + DELTA[direction][0], last.y + DELTA[direction][1]))) {
      undo(); return fail(400, "There isn't space for a corridor that long. Try a shorter one.");
    }
    const p = planRoom(last, direction, i < length - 1 ? new Set([...wanted, direction]) : wanted);
    p.room = { id: newId(), x: p.nx, y: p.ny, name: cleanName, description: cleanDesc, exits: p.exits, style: { ...look }, createdAt: Date.now() };
    commit(p.room, p.joins); made.push(p); last = p.room;
  }
  const after = growthPoints();
  undo();
  // Never let the maze run out of places to grow.
  if (!(after >= 1 && (after >= MIN_OPEN || after >= before))) {
    return fail(400, "The maze needs more open paths right now. Leave at least one path open so others can keep building.");
  }
  if (!allowBuild(req.ip)) return fail(429, "You've built a lot of rooms this hour. Try again later.");
  made.forEach(p => commit(p.room, p.joins));
  const changed = new Set(made.flatMap(p => [p.room, ...p.joins.map(j => j[1])]));
  return { status: 201, body: { room: publicRoom(made[0].room) }, changes: { upsert: [...changed] } };
}));

// ---- admin -----------------------------------------------------------------
const adminFails = new Map();
function requireAdmin(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(404).json({ error: "Admin is not switched on." });
  const now = Date.now();
  const fails = (adminFails.get(req.ip) || []).filter(t => now - t < 15 * 60e3);
  if (fails.length >= 10) return res.status(429).json({ error: "Too many wrong passwords. Try again in 15 minutes." });
  const hash = s => crypto.createHash("sha256").update(String(s)).digest();
  if (!crypto.timingSafeEqual(hash(req.get("x-admin-password") || ""), hash(ADMIN_PASSWORD))) {
    fails.push(now); adminFails.set(req.ip, fails);
    return res.status(401).json({ error: "Wrong password." });
  }
  next();
}

app.get("/api/admin/rooms", requireAdmin, (_req, res) => {
  const byDoors = reachable();
  const byStairs = reachable(Object.values(db.rooms).filter(r => r.style && r.style.feature === "staircase").map(r => r.id));
  const rooms = Object.values(db.rooms).sort((a, b) => b.createdAt - a.createdAt).map(r => ({
    reach: byDoors.has(r.id) ? "doors" : byStairs.has(r.id) ? "stairs" : "none",
    id: r.id, x: r.x, y: r.y, name: r.name, description: r.description, style: cleanStyle(r.style),
    createdAt: r.createdAt, isStart: r.id === db.start, exits: r.exits
  }));
  res.json({ rooms, growthPoints: growthPoints(), options: styleOptions(), maxDecor: MAX_DECOR, limits: LIMITS, storage: store.kind });
});

// Replace what a room says with a neutral message, but keep the room in place.
app.post("/api/admin/rooms/:id/clear", requireAdmin, mutate(req => {
  const room = db.rooms[req.params.id];
  if (!room) return fail(404, "No such room.");
  room.name = "A quiet room";
  room.description = "A moderator removed what was written here.";
  room.style = { ...cleanStyle(room.style), picture: "" };
  return { body: { ok: true }, changes: { upsert: [room] } };
}));

// Rewrite a room's name, description and look. Admin edits skip the word filter.
app.put("/api/admin/rooms/:id", requireAdmin, mutate(req => {
  const room = db.rooms[req.params.id];
  if (!room) return fail(404, "No such room.");
  const { name, description, style } = req.body || {};
  const cleanName = String(name || "").trim().slice(0, LIMITS.name);
  const cleanDesc = String(description || "").trim().slice(0, LIMITS.description);
  if (!cleanName) return fail(400, "A room needs a name.");
  room.name = cleanName;
  room.description = cleanDesc;
  room.style = cleanStyle({ ...cleanStyle(room.style), ...(style || {}) });
  return { body: { ok: true }, changes: { upsert: [room] } };
}));

// Delete a room. Doors into it become unbuilt paths again. If rooms beyond it would be cut
// off from the entrance, the caller must confirm with ?cascade=1 and those rooms go too.
app.delete("/api/admin/rooms/:id", requireAdmin, mutate(req => {
  const target = db.rooms[req.params.id];
  if (!target) return fail(404, "No such room.");
  if (target.id === db.start) return fail(400, "The entrance can't be deleted.");

  // Which rooms would this deletion cut off from the entrance? Rooms that were already separate stay.
  const before = reachable(), after = new Set([db.start]);
  for (const id of after) for (const next of Object.values(db.rooms[id].exits)) if (next && next !== target.id && db.rooms[next]) after.add(next);
  const doomed = [target.id, ...[...before].filter(id => id !== target.id && !after.has(id))];
  const cut = doomed.length - 1;
  if (cut > 0 && req.query.cascade !== "1") {
    return { status: 409, body: { error: "Rooms beyond this one would be cut off.", cutOff: cut } };
  }

  const snapshot = JSON.stringify(db.rooms);
  for (const id of doomed) delete db.rooms[id];
  const touched = [];   // surviving rooms whose door into a deleted room became an unbuilt path
  for (const r of Object.values(db.rooms)) {
    let changed = false;
    for (const d of Object.keys(r.exits)) if (r.exits[d] && !db.rooms[r.exits[d]]) { r.exits[d] = null; changed = true; }
    if (changed) touched.push(r);
  }
  rebuildIndex();

  if (settings.building.dungeon && growthPoints() < 1) { // should be near impossible, but never leave the maze unable to grow
    db.rooms = JSON.parse(snapshot);
    rebuildIndex();
    return fail(400, "Deleting that would leave the maze with nowhere to grow.");
  }
  db.removed = [...(db.removed || []), ...doomed].slice(-100);
  return { body: { ok: true, deleted: doomed.length },
           changes: { upsert: touched, remove: doomed, meta: { removed: db.removed } } };
}));

// Admin: build a room at (x, y), or change the sides of the one already there.
// Each side is "wall", "door" (to the room next door) or "open" (an unbuilt path).
app.put("/api/admin/dungeon", requireAdmin, mutate(req => {
  const { x, y, sides, name, description } = req.body || {};
  if (!Number.isInteger(x) || !Number.isInteger(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000 || !sides) return fail(400, "That isn't a valid spot.");
  const old = byPos.get(key(x, y));
  const cleanName = String(name || "").trim().slice(0, LIMITS.name);
  if (!old && !cleanName) return fail(400, "Give the room a name.");
  const snapshot = JSON.stringify(db.rooms), before = growthPoints();
  const undo = (status, error) => { db.rooms = JSON.parse(snapshot); rebuildIndex(); return fail(status, error); };
  const room = old || { id: crypto.randomBytes(5).toString("hex"), x, y, name: cleanName,
    description: String(description || "").trim().slice(0, LIMITS.description), exits: {}, style: cleanStyle(null), createdAt: Date.now() };
  db.rooms[room.id] = room; byPos.set(key(x, y), room);
  const changed = new Set([room]);
  for (const d of DIRS) {
    const n = byPos.get(key(x + DELTA[d][0], y + DELTA[d][1]));
    const want = ["wall", "door", "open"].includes(sides[d]) ? sides[d] : "wall";
    if (n && room.style.run && n.style.run === room.style.run && want !== "door") return undo(400, "Those two squares are one corridor, so they must stay joined.");
    if (n) {
      if (want === "open") return undo(400, "There is already a room to the " + d + ". Choose a door or a wall.");
      if (want === "door") { room.exits[d] = n.id; n.exits[OPPOSITE[d]] = room.id; changed.add(n); }
      else {
        delete room.exits[d];
        if (n.exits[OPPOSITE[d]] === room.id) { delete n.exits[OPPOSITE[d]]; changed.add(n); }
      }
    } else {
      if (want === "door") return undo(400, "There is no room to the " + d + " to have a door to.");
      if (want === "open") room.exits[d] = null; else delete room.exits[d];
    }
  }
  if (settings.building.dungeon && before > 0 && growthPoints() < 1) return undo(400, "Visitor building is on, so leave at least one open path somewhere (or turn building off).");
  return { body: { ok: true, id: room.id }, changes: { upsert: [...changed] } };
}));

// A corridor saves the same look on all its squares, but only one of them holds the furnishings (see buildRun in room3d.js)
function mainSquare(cells) {
  const upright = cells.length > 1 && cells[0].x === cells[1].x;
  return cells[upright ? cells.length - 1 : (cells.length - 1) >> 1];
}
// Digging down from the surface: a new room directly below that square, with a staircase back up.
app.get("/api/dug", (_req, res) => res.json({ open: !!settings.building.dungeon, taken: Object.values(db.rooms).map(r => key(r.x, r.y)) }));
app.get("/api/dig", (req, res) => {
  const x = Math.trunc(Number(req.query.x)) || 0, y = Math.trunc(Number(req.query.y)) || 0;
  res.json({ around: Object.fromEntries(DIRS.map(d => [d, neighbour(x, y, d).status])),
    rooms: Object.values(db.rooms).filter(r => Math.abs(r.x - x) <= 3 && Math.abs(r.y - y) <= 3).map(r => ({ x: r.x, y: r.y, exits: r.exits })) });
});
app.post("/api/dig", mutate(req => {
  if (!settings.building.dungeon) return fail(403, "Building in the dungeon is turned off.");
  const { x, y, name, description, style, openExits } = req.body || {};
  if (![x, y].every(n => Number.isInteger(n) && Math.abs(n) <= 500)) return fail(400, "You can't dig there.");
  if (byPos.has(key(x, y))) return fail(409, "There's already a room down there.");
  const cleanName = String(name || "").trim().slice(0, LIMITS.name);
  const cleanDesc = String(description || "").trim().slice(0, LIMITS.description);
  if (!cleanName) return fail(400, "Give the room a name.");
  if (!isClean(cleanName, blocklist) || !isClean(cleanDesc, blocklist)) return fail(400, "Your text includes a word that isn't allowed here. Please reword it.");
  const exits = {}, joins = [];
  for (const d of DIRS) {
    const n = neighbour(x, y, d);
    if (n.status === "join") { exits[d] = n.room.id; joins.push([d, n.room]); }
    else if (n.status === "free" && Array.isArray(openExits) && openExits.includes(d)) exits[d] = null;
  }
  const room = { id: crypto.randomBytes(5).toString("hex"), x, y, name: cleanName, description: cleanDesc, exits,
    style: cleanStyle({ ...style, run: "", feature: "staircase" }), createdAt: Date.now() };
  if (!keepsMazeGrowing(room, joins)) return fail(400, "Digging here would leave the maze too few places to grow.");
  if (!allowBuild(req.ip)) return fail(429, "You've built a lot of rooms this hour. Try again later.");
  commit(room, joins);
  return { status: 201, body: { id: room.id }, changes: { upsert: [room, ...joins.map(j => j[1])] } };
}));
app.get("/api/staircases", (_req, res) => res.json({ rooms: Object.values(db.rooms)
  .filter(r => r.style && r.style.feature === "staircase" && mainSquare(corridorOf(r)) === r)
  .map(r => ({ id: r.id, x: r.x, y: r.y })) }));
settings = require("./settings-server")(app, requireAdmin);
let skyApi = null;
const ground = require("./surface-server")(app, requireAdmin, settings.building, {
  keepDry: () => skyApi.keepDry(), hasSpring: k => skyApi.hasSpring(k), addSpring: (x, y, token) => skyApi.addSpring(x, y, token) });
// the sky needs to know where the sea is (squares with a staircase stay dry)
const hasStairs = (x, y) => Object.values(db.rooms).some(r => r.style && r.style.feature === "staircase" && mainSquare(corridorOf(r)) === r && r.x === x && r.y === y);
skyApi = require("./sky-server")(app, requireAdmin, settings.building, { ready: ground.ready, sea: (x, y) => ground.sea(x, y) && !hasStairs(x, y) });
settings.ready
  .then(init)
  .then(() => app.listen(PORT, () => console.log(`Maze running on http://localhost:${PORT} (storage: ${store.kind})`)))
  .catch(err => { console.error("Couldn't start:", err); process.exit(1); });

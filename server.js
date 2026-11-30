// Shared maze server: Express + a JSON file for storage.
// Run: npm install && npm start   (then open http://localhost:3000)
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { loadBlocklist, isClean } = require("./filter");

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "maze.json");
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
// Visitors pick cosmetic design options from fixed lists. Keep these keys in sync with index.html.
const STYLE_OPTIONS = {
  wall: ["stone", "mossy", "sandstone", "basalt", "brick"],
  light: ["torch", "candles", "crystals", "dark"],
  feature: ["none", "fountain", "statue", "pillars"],
};
const DEFAULT_STYLE = { wall: "stone", light: "torch", feature: "none" };
// Anything that isn't on the lists (or is missing, e.g. rooms built before styles existed) falls back to the default.
function cleanStyle(s) {
  const out = {};
  for (const k of Object.keys(STYLE_OPTIONS)) {
    out[k] = s && STYLE_OPTIONS[k].includes(s[k]) ? s[k] : DEFAULT_STYLE[k];
  }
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
  const data = { start: id, rooms: { [id]: {
    id, x: 0, y: 0, name: "The Entrance",
    description: "A stone hall lit by a single torch. Three archways lead into darkness. Nobody has built anything beyond them yet.",
    exits: { north: null, east: null, west: null },
    createdAt: Date.now()
  } } };
  save(data);
  return data;
}
function load() {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    // A maze saved before coordinates existed can't be upgraded reliably, so start fresh.
    if (typeof data.rooms[data.start].x !== "number") return freshMaze();
    return data;
  } catch { return freshMaze(); }
}
function save(data) {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, DATA_FILE); // atomic swap so a crash can't corrupt the file
}
const db = load();

// Index of rooms by position, so we can tell what already exists at any spot.
const key = (x, y) => x + "," + y;
const byPos = new Map(Object.values(db.rooms).map(r => [key(r.x, r.y), r]));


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
function growthPoints() {
  let count = 0;
  for (const r of Object.values(db.rooms)) {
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
  byPos.delete(key(room.x, room.y));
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
// Behind a host's proxy (Render sets RENDER), req.ip must come from the forwarded header,
// or every visitor would look like the same address and share one rate limit.
if (process.env.RENDER || process.env.TRUST_PROXY) app.set("trust proxy", 1);
app.use(express.json({ limit: "10kb" }));
app.use(express.static(path.join(__dirname, "public")));

const publicRoom = r => ({ id: r.id, x: r.x, y: r.y, name: r.name, description: r.description, exits: r.exits, style: cleanStyle(r.style) });

// For each unbuilt path, describe what surrounds the room that would be built there,
// so the build form can say which paths join existing rooms and which are blocked.
function previewFor(room) {
  const preview = {};
  for (const [dir, target] of Object.entries(room.exits)) {
    if (target !== null) continue;
    const nx = room.x + DELTA[dir][0], ny = room.y + DELTA[dir][1];
    const around = {};
    for (const d of DIRS) around[d] = neighbour(nx, ny, d).status;
    // Would a room with no extra paths (a dead end) be allowed here right now?
    const p = planRoom(room, dir, new Set());
    const test = { id: "preview", x: p.nx, y: p.ny, exits: p.exits };
    preview[dir] = { around, deadEndOk: keepsMazeGrowing(test, p.joins) };
  }
  return preview;
}

app.get("/api/start", (_req, res) => res.json({ id: db.start }));

app.get("/api/rooms/:id", (req, res) => {
  const room = db.rooms[req.params.id];
  if (!room) return res.status(404).json({ error: "That room doesn't exist." });
  res.json({ room: publicRoom(room), preview: previewFor(room), totalRooms: Object.keys(db.rooms).length,
    removed: db.removed || [], // recently deleted room ids, so visitors' maps can forget them
    epoch: db.rooms[db.start].createdAt }); // changes if the maze is ever reset
});

app.post("/api/rooms", (req, res) => {
  const { fromId, direction, name, description, openExits, style } = req.body || {};
  const from = db.rooms[fromId];
  if (!from) return res.status(404).json({ error: "The room you came from doesn't exist." });
  if (!DIRS.includes(direction)) return res.status(400).json({ error: "Invalid direction." });

  const nx = from.x + DELTA[direction][0], ny = from.y + DELTA[direction][1];

  // The path must be an unbuilt one, and the spot must be empty
  // (this also stops two people building the same spot at once).
  if (from.exits[direction] !== null || byPos.has(key(nx, ny))) {
    return res.status(409).json({ error: "Someone already built a room there. Reload to see it." });
  }

  const cleanName = String(name || "").trim().slice(0, LIMITS.name);
  const cleanDesc = String(description || "").trim().slice(0, LIMITS.description);
  if (!cleanName || !cleanDesc) return res.status(400).json({ error: "Give the room a name and a description." });

  if (!isClean(cleanName, blocklist) || !isClean(cleanDesc, blocklist)) {
    return res.status(400).json({ error: "Your text includes a word that isn't allowed here. Please reword it." });
  }

  // Work out the new room's exits from what surrounds it.
  const p = planRoom(from, direction, new Set(Array.isArray(openExits) ? openExits : []));
  const id = crypto.randomBytes(5).toString("hex");
  const room = { id, x: nx, y: ny, name: cleanName, description: cleanDesc, exits: p.exits, style: cleanStyle(style), createdAt: Date.now() };

  // Never let the maze run out of places to grow.
  if (!keepsMazeGrowing(room, p.joins)) {
    return res.status(400).json({ error: "The maze needs more open paths right now. Leave at least one path open from your room so others can keep building." });
  }

  if (!allowBuild(req.ip)) return res.status(429).json({ error: "You've built a lot of rooms this hour. Try again later." });

  commit(room, p.joins);
  save(db);
  res.status(201).json({ room: publicRoom(room), joined: p.joins.length - 1 });
});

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
  const rooms = Object.values(db.rooms).sort((a, b) => b.createdAt - a.createdAt).map(r => ({
    id: r.id, x: r.x, y: r.y, name: r.name, description: r.description, createdAt: r.createdAt, isStart: r.id === db.start
  }));
  res.json({ rooms, growthPoints: growthPoints() });
});

// Replace what a room says, but keep the room (and everything beyond it) in place.
app.post("/api/admin/rooms/:id/clear", requireAdmin, (req, res) => {
  const room = db.rooms[req.params.id];
  if (!room) return res.status(404).json({ error: "No such room." });
  room.name = "A quiet room";
  room.description = "A moderator removed what was written here.";
  save(db);
  res.json({ ok: true });
});

// Delete a room. Doors into it become unbuilt paths again. If rooms beyond it would be cut
// off from the entrance, the caller must confirm with ?cascade=1 and those rooms go too.
app.delete("/api/admin/rooms/:id", requireAdmin, (req, res) => {
  const target = db.rooms[req.params.id];
  if (!target) return res.status(404).json({ error: "No such room." });
  if (target.id === db.start) return res.status(400).json({ error: "The entrance can't be deleted." });

  // Which rooms can still be reached from the entrance without going through the target?
  const reached = new Set([db.start]), queue = [db.start];
  while (queue.length) {
    const r = db.rooms[queue.pop()];
    for (const next of Object.values(r.exits)) {
      if (next && next !== target.id && db.rooms[next] && !reached.has(next)) { reached.add(next); queue.push(next); }
    }
  }
  const doomed = Object.keys(db.rooms).filter(id => !reached.has(id)); // includes the target
  const cut = doomed.length - 1;
  if (cut > 0 && req.query.cascade !== "1") {
    return res.status(409).json({ error: "Rooms beyond this one would be cut off.", cutOff: cut });
  }

  const snapshot = JSON.stringify(db.rooms);
  for (const id of doomed) delete db.rooms[id];
  for (const r of Object.values(db.rooms)) {
    for (const d of Object.keys(r.exits)) if (r.exits[d] && !db.rooms[r.exits[d]]) r.exits[d] = null;
  }
  byPos.clear();
  for (const r of Object.values(db.rooms)) byPos.set(key(r.x, r.y), r);

  if (growthPoints() < 1) { // should be near impossible, but never leave the maze unable to grow
    db.rooms = JSON.parse(snapshot);
    byPos.clear();
    for (const r of Object.values(db.rooms)) byPos.set(key(r.x, r.y), r);
    return res.status(400).json({ error: "Deleting that would leave the maze with nowhere to grow." });
  }
  db.removed = [...(db.removed || []), ...doomed].slice(-100);
  save(db);
  res.json({ ok: true, deleted: doomed.length });
});

app.listen(PORT, () => console.log(`Maze running on http://localhost:${PORT}`));

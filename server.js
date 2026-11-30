// Shared maze server: Express + a JSON file for storage.
// Run: npm install && npm start   (then open http://localhost:3000)
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "maze.json");
const DIRS = ["north", "east", "south", "west"];
const OPPOSITE = { north: "south", south: "north", east: "west", west: "east" };
const DELTA = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] };
const LIMITS = { name: 60, description: 600 };
const BUILDS_PER_HOUR = 10; // per IP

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

const frontier = () =>
  Object.values(db.rooms).reduce((n, r) => n + Object.values(r.exits).filter(v => v === null).length, 0);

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
// app.set("trust proxy", 1); // uncomment if you're behind nginx / a host's proxy
app.use(express.json({ limit: "10kb" }));
app.use(express.static(path.join(__dirname, "public")));

const publicRoom = r => ({ id: r.id, x: r.x, y: r.y, name: r.name, description: r.description, exits: r.exits });

// For each unbuilt path, describe what surrounds the room that would be built there,
// so the build form can say which paths join existing rooms and which are blocked.
function previewFor(room) {
  const preview = {};
  for (const [dir, target] of Object.entries(room.exits)) {
    if (target !== null) continue;
    const nx = room.x + DELTA[dir][0], ny = room.y + DELTA[dir][1];
    preview[dir] = {};
    for (const d of DIRS) preview[dir][d] = neighbour(nx, ny, d).status;
  }
  return preview;
}

app.get("/api/start", (_req, res) => res.json({ id: db.start }));

app.get("/api/rooms/:id", (req, res) => {
  const room = db.rooms[req.params.id];
  if (!room) return res.status(404).json({ error: "That room doesn't exist." });
  res.json({ room: publicRoom(room), preview: previewFor(room), totalRooms: Object.keys(db.rooms).length,
    epoch: db.rooms[db.start].createdAt }); // changes if the maze is ever reset
});

app.post("/api/rooms", (req, res) => {
  const { fromId, direction, name, description, openExits } = req.body || {};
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

  // Work out the new room's exits from what surrounds it.
  const wanted = new Set(Array.isArray(openExits) ? openExits : []);
  const exits = {};
  const joins = [];   // existing rooms this one connects to (always includes `from`)
  let newPaths = 0;
  for (const d of DIRS) {
    const n = neighbour(nx, ny, d);
    if (n.status === "join") { exits[d] = n.room.id; joins.push([d, n.room]); }
    else if (n.status === "free" && wanted.has(d)) { exits[d] = null; newPaths++; }
    // "wall": leave the exit out, so it's a wall on our side too
  }

  // Never let the maze run out of places to grow.
  if (frontier() - joins.length + newPaths < 1) {
    return res.status(400).json({ error: "Open at least one path from this room so the maze can keep growing." });
  }

  if (!allowBuild(req.ip)) return res.status(429).json({ error: "You've built a lot of rooms this hour. Try again later." });

  const id = crypto.randomBytes(5).toString("hex");
  const room = { id, x: nx, y: ny, name: cleanName, description: cleanDesc, exits, createdAt: Date.now() };
  db.rooms[id] = room;
  byPos.set(key(nx, ny), room);
  for (const [d, other] of joins) other.exits[OPPOSITE[d]] = id; // open the door from their side too
  save(db);
  res.status(201).json({ room: publicRoom(room), joined: joins.length - 1 });
});

app.listen(PORT, () => console.log(`Maze running on http://localhost:${PORT}`));

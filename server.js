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
const LIMITS = { name: 60, description: 600 };
const BUILDS_PER_HOUR = 10; // per IP

// ---- storage ---------------------------------------------------------------
// rooms[id].exits: { north: "<roomId>" | null }
//   a direction that is missing  = solid wall
//   a direction set to null      = path that hasn't been built yet
//   a direction set to a roomId  = door to that room
function load() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); }
  catch {
    const id = "start";
    const db = { start: id, rooms: { [id]: {
      id, name: "The Entrance",
      description: "A stone hall lit by a single torch. Three archways lead into darkness. Nobody has built anything beyond them yet.",
      exits: { north: null, east: null, west: null },
      createdAt: Date.now()
    } } };
    save(db);
    return db;
  }
}
function save(db) {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DATA_FILE); // atomic swap so a crash can't corrupt the file
}
const db = load();

const frontier = () =>
  Object.values(db.rooms).reduce((n, r) => n + Object.values(r.exits).filter(v => v === null).length, 0);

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

const publicRoom = r => ({ id: r.id, name: r.name, description: r.description, exits: r.exits });

app.get("/api/start", (_req, res) => res.json({ id: db.start }));

app.get("/api/rooms/:id", (req, res) => {
  const room = db.rooms[req.params.id];
  if (!room) return res.status(404).json({ error: "That room doesn't exist." });
  res.json({ room: publicRoom(room), totalRooms: Object.keys(db.rooms).length });
});

app.post("/api/rooms", (req, res) => {
  const { fromId, direction, name, description, openExits } = req.body || {};
  const from = db.rooms[fromId];
  if (!from) return res.status(404).json({ error: "The room you came from doesn't exist." });
  if (!DIRS.includes(direction)) return res.status(400).json({ error: "Invalid direction." });

  // The path must be an unbuilt one (this also stops two people building the same spot).
  if (from.exits[direction] !== null) {
    return res.status(409).json({ error: "Someone already built a room there. Reload to see it." });
  }

  const cleanName = String(name || "").trim().slice(0, LIMITS.name);
  const cleanDesc = String(description || "").trim().slice(0, LIMITS.description);
  if (!cleanName || !cleanDesc) return res.status(400).json({ error: "Give the room a name and a description." });

  if (!allowBuild(req.ip)) return res.status(429).json({ error: "You've built a lot of rooms this hour. Try again later." });

  // New room: a door back to where you came from, plus any extra paths the builder opens.
  const exits = { [OPPOSITE[direction]]: from.id };
  const extra = (Array.isArray(openExits) ? openExits : []).filter(d => DIRS.includes(d) && d !== OPPOSITE[direction]);
  for (const d of new Set(extra)) exits[d] = null;

  // Never let the maze run out of places to grow.
  const unbuiltAfter = frontier() - 1 + Object.values(exits).filter(v => v === null).length;
  if (unbuiltAfter < 1) return res.status(400).json({ error: "Open at least one path from this room so the maze can keep growing." });

  const id = crypto.randomBytes(5).toString("hex");
  db.rooms[id] = { id, name: cleanName, description: cleanDesc, exits, createdAt: Date.now() };
  from.exits[direction] = id;
  save(db);
  res.status(201).json({ room: publicRoom(db.rooms[id]) });
});

app.listen(PORT, () => console.log(`Maze running on http://localhost:${PORT}`));

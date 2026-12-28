// Saves what visitors build above ground. Uses Postgres if DATABASE_URL is set, otherwise surface.json.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { loadBlocklist, isClean } = require("./filter");
const blocklist = loadBlocklist(path.join(__dirname, "blocklist.txt"));
const label = v => String(v || "").trim().slice(0, 40);
const DIRS = { n: [0, 1, "s"], e: [1, 0, "w"], s: [0, -1, "n"], w: [-1, 0, "e"] };
const TYPES = ["open", "trees", "sea", "cliff", "house"];

module.exports = function (app, requireAdmin, building, above) {
  const file = path.join(__dirname, "surface.json");
  let pool = null, squares = {}, queue = Promise.resolve();
  const builds = new Map();
  const ready = (async () => {
    if (process.env.DATABASE_URL) {
      const { Pool } = require("pg");
      pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 10000 });
      pool.on("error", e => console.error(e.message));
      await pool.query("CREATE TABLE IF NOT EXISTS surface (pos text PRIMARY KEY, sides jsonb NOT NULL)");
      for (const r of (await pool.query("SELECT * FROM surface")).rows) squares[r.pos] = r.sides;
    } else if (fs.existsSync(file)) squares = JSON.parse(fs.readFileSync(file, "utf8"));
  })();
  ready.catch(e => console.error("Surface storage failed:", e.message));

  // Other squares whose house sides touch this square's, directly or through more houses
  function villageSquares(all, pos) {
    const edges = Object.entries(all).flatMap(([k, q]) => {
      const [x, y] = k.split(",").map(Number);
      return Object.entries(DIRS).filter(([d]) => q[d] === "house").map(([, [dx, dy]]) =>
        ({ k, ends: [-1, 1].map(t => (2 * x + dx + t * dy) + "," + (2 * y + dy + t * dx)) }));
    });
    const group = edges.filter(e => e.k === pos), points = new Set(group.flatMap(e => e.ends));
    for (let grew = true; grew;) {
      grew = false;
      for (const e of edges) if (!group.includes(e) && e.ends.some(p => points.has(p))) { group.push(e); e.ends.forEach(p => points.add(p)); grew = true; }
    }
    return [...new Set(group.map(e => e.k))].filter(k => k !== pos);
  }

  // The squares under water: the same flooding rule as the game.
  function seaCells(all) {
    const wet = new Set();
    for (const k in all) {
      const [x, y] = k.split(",").map(Number);
      for (const [d, [dx, dy]] of Object.entries(DIRS)) {
        if (all[k][d] !== "sea") continue;
        for (let out = 1; out <= 10; out++) for (let across = -4; across <= 5; across++) {
          const c = (x + dx * out + dy * across) + "," + (y + dy * out + dx * across);
          if (!all[c]) wet.add(c);
        }
      }
    }
    return wet;
  }
  // Can you walk a long way from this square? Reaching 500 squares means you're out in open country.
  function canRoam(all, wet, from) {
    const seen = new Set([from]), todo = [from];
    for (let i = 0; i < todo.length; i++) {
      const [x, y] = todo[i].split(",").map(Number);
      for (const [d, [dx, dy, back]] of Object.entries(DIRS)) {
        const n = (x + dx) + "," + (y + dy);
        const side = (all[todo[i]] || {})[d] || (all[n] || {})[back] || "open";
        if (seen.has(n) || wet.has(n) || (side !== "open" && side !== "sea")) continue;
        seen.add(n); todo.push(n);
        if (seen.size >= 500) return true;
      }
    }
    return false;
  }
  // Would this build shut anyone in, on this square or around whatever it changes?
  function trapsSomeone(before, after, pos) {
    const wetBefore = seaCells(before), wetAfter = seaCells(after);
    const check = new Set([pos]);
    for (const k of [pos, ...[...wetAfter].filter(c => !wetBefore.has(c))]) {
      const [x, y] = k.split(",").map(Number);
      for (const [dx, dy] of Object.values(DIRS)) check.add((x + dx) + "," + (y + dy));
    }
    return [...check].some(k => !wetAfter.has(k) && !wetBefore.has(k) && canRoam(before, wetBefore, k) && !canRoam(after, wetAfter, k));
  }

  // Addresses for places above ground: a random code, like a room's, so nobody can type their way to a square.
  const placeFile = path.join(__dirname, "places.json");
  const places = new Map(), codes = new Map(), made = new Map(); // code -> place, place -> code, IP -> recent times
  const remember = (id, p) => { places.set(id, p); codes.set([p.world, p.x, p.y, p.room].join(), id); };
  let placeQueue = ready.then(async () => {
    if (pool) {
      await pool.query("CREATE TABLE IF NOT EXISTS places (id text PRIMARY KEY, data jsonb NOT NULL)");
      for (const r of (await pool.query("SELECT * FROM places")).rows) remember(r.id, r.data);
    } else if (fs.existsSync(placeFile)) for (const [id, p] of Object.entries(JSON.parse(fs.readFileSync(placeFile, "utf8")))) remember(id, p);
  });
  const placesReady = placeQueue;
  placesReady.catch(e => console.error("Place storage failed:", e.message));
  app.get("/api/places/:id", async (req, res) => {
    try { await placesReady; res.json({ place: places.get(req.params.id) || null }); } catch { res.status(500).json({ error: "Couldn't load that place." }); }
  });
  app.post("/api/places", (req, res) => {
    placeQueue = placeQueue.then(async () => {
      await placesReady;
      const { world, x, y, room } = req.body || {};
      const near = n => Number.isInteger(n) && Math.abs(n) <= 10000;
      if (!["surface", "sky"].includes(world) || !near(x) || !near(y) || !/^[\w-]{1,40}$/.test(room)) return res.status(400).json({ error: "That isn't a valid spot." });
      let id = codes.get([world, x, y, room].join());
      if (!id) { // first visit to this square: give it a code for good
        const recent = (made.get(req.ip) || []).filter(t => Date.now() - t < 3600e3);
        if (recent.length >= 1000) return res.status(429).json({ error: "Too many new places. Try again later." });
        id = crypto.randomBytes(5).toString("hex");
        const place = { world, x, y, room };
        if (pool) await pool.query("INSERT INTO places VALUES ($1, $2)", [id, JSON.stringify(place)]);
        remember(id, place); made.set(req.ip, [...recent, Date.now()]);
        if (!pool) fs.writeFileSync(placeFile, JSON.stringify(Object.fromEntries(places)));
      }
      res.json({ id });
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save." }); });
  });

  app.get("/api/surface", async (_req, res) => {
    try { await ready; res.json({ squares }); } catch { res.status(500).json({ error: "The surface couldn't load." }); }
  });
  // Admin: change one square, or reset it to open grass. Sides shared with built neighbours change too.
  const adminChange = reset => (req, res) => {
    queue = queue.then(async () => {
      await ready;
      const { x, y, sides } = req.body || {};
      if (!Number.isInteger(x) || !Number.isInteger(y) || (!reset && !sides)) return res.status(400).json({ error: "That isn't a valid spot." });
      const pos = x + "," + y, changed = {}, next = {};
      for (const [d, [dx, dy, back]] of Object.entries(DIRS)) {
        next[d] = !reset && TYPES.includes(sides[d]) ? sides[d] : "open";
        const k = (x + dx) + "," + (y + dy);
        if (squares[k]) changed[k] = { ...squares[k], [back]: next[d] };
      }
      for (const [field, type] of [["village", "house"], ["seaName", "sea"]]) { // keep or change the names
        const name = label(req.body[field] ?? squares[pos]?.[field]);
        if (name && Object.values(next).includes(type)) next[field] = name;
      }
      if (!reset) changed[pos] = next;
      if (!reset && next.village) for (const k of villageSquares({ ...squares, ...changed }, pos)) {
        const { village, ...rest } = changed[k] || squares[k];
        if (village) changed[k] = rest;
      }
      if (pool) {
        if (reset) await pool.query("DELETE FROM surface WHERE pos = $1", [pos]);
        for (const [k, v] of Object.entries(changed))
          await pool.query("INSERT INTO surface VALUES ($1, $2) ON CONFLICT (pos) DO UPDATE SET sides = EXCLUDED.sides", [k, JSON.stringify(v)]);
      }
      Object.assign(squares, changed);
      if (reset) delete squares[pos];
      if (!pool) fs.writeFileSync(file, JSON.stringify(squares));
      res.json({ squares });
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); });
  };
  app.put("/api/admin/surface", requireAdmin, adminChange(false));
  app.delete("/api/admin/surface", requireAdmin, adminChange(true));

  app.post("/api/surface", (req, res) => {
    if (!building.surface) return res.status(403).json({ error: "Building on the surface is turned off." });
    queue = queue.then(async () => {
      await ready;
      const { x, y, sides, spring } = req.body || {};
      const fail = error => res.status(400).json({ error });
      if (!Number.isInteger(x) || !Number.isInteger(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000 || !sides) return fail("That isn't a valid spot.");
      const pos = x + "," + y, clean = {};
      if (squares[pos] || above.hasSpring(pos)) return fail("Someone has already built here.");
      for (const [d, [dx, dy, back]] of Object.entries(DIRS)) {
        const other = squares[(x + dx) + "," + (y + dy)];
        clean[d] = other ? other[back] : TYPES.includes(sides[d]) ? sides[d] : "open";
      }
      // names are optional, and only kept for what this visitor chose
      for (const [field, type] of [["village", "house"], ["seaName", "sea"]]) {
        const name = label(req.body[field]);
        if (!name || !Object.entries(DIRS).some(([d, [dx, dy]]) => !squares[(x + dx) + "," + (y + dy)] && clean[d] === type)) continue;
        if (!isClean(name, blocklist)) return fail("That name includes a word that isn't allowed here. Please reword it.");
        clean[field] = name;
      }
      if (clean.village && villageSquares({ ...squares, [pos]: clean }, pos).some(k => squares[k].village)) delete clean.village;
      // a new sea may not cover anything that's already built
      for (const [d, [dx, dy]] of Object.entries(DIRS)) {
        if (clean[d] !== "sea" || squares[(x + dx) + "," + (y + dy)]) continue;
        for (let out = 1; out <= 10; out++) for (let across = -4; across <= 5; across++)
          {
          const c = (x + dx * out + dy * across) + "," + (y + dy * out + dx * across);
          if (squares[c] || above.keepDry().includes(c)) return fail("A sea there would flood something already built (or a spring or parachute landing). Choose another side.");
        }
      }
      // a side shared with a built neighbour isn't something this visitor chose
      const changed = Object.entries(DIRS).some(([d, [dx, dy]]) => !squares[(x + dx) + "," + (y + dy)] && clean[d] !== "open");
      if (!changed && spring !== true) return fail("Choose something to build first.");
      if (changed && trapsSomeone(squares, { ...squares, [pos]: clean }, pos)) return fail("That would shut someone in. Leave another side open onto land.");
      const recent = (builds.get(req.ip) || []).filter(t => Date.now() - t < 3600e3);
      if (recent.length >= 20) return res.status(429).json({ error: "You've built a lot this hour. Try again later." });
      let springs;
      if (spring === true) {
        try { springs = await above.addSpring(x, y, req.get("x-builder")); }
        catch (e) { if (e.visitor) return fail(e.message); throw e; }
      }
      if (changed) {
        if (pool) await pool.query("INSERT INTO surface VALUES ($1, $2)", [pos, JSON.stringify(clean)]);
        squares[pos] = clean;
        if (!pool) fs.writeFileSync(file, JSON.stringify(squares));
      }
      builds.set(req.ip, [...recent, Date.now()]);
      res.json({ squares, springs });
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); });
  });
  return { ready, sea: (x, y) => seaCells(squares).has(x + "," + y) };
};

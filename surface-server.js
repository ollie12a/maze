// Saves what visitors build above ground. Uses Postgres if DATABASE_URL is set, otherwise surface.json.
const fs = require("fs"), path = require("path");
const DIRS = { n: [0, 1, "s"], e: [1, 0, "w"], s: [0, -1, "n"], w: [-1, 0, "e"] };
const TYPES = ["open", "trees", "sea", "cliff", "house"];

module.exports = function (app, requireAdmin) {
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

  // Every built square must still have a way out to unbuilt land.
  function noneTrapped(all) {
    const next = (k, d) => { const [x, y] = k.split(",").map(Number); return (x + DIRS[d][0]) + "," + (y + DIRS[d][1]); };
    const free = Object.keys(all).filter(k => Object.keys(DIRS).some(d => all[k][d] === "open" && !all[next(k, d)]));
    const seen = new Set(free);
    for (const k of free) for (const d in DIRS) {
      const n = next(k, d);
      if (all[k][d] === "open" && all[n] && !seen.has(n)) { seen.add(n); free.push(n); }
    }
    return seen.size === Object.keys(all).length;
  }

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
      if (!reset) changed[pos] = next;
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
    queue = queue.then(async () => {
      await ready;
      const { x, y, sides } = req.body || {};
      const fail = error => res.status(400).json({ error });
      if (!Number.isInteger(x) || !Number.isInteger(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000 || !sides) return fail("That isn't a valid spot.");
      const pos = x + "," + y, clean = {};
      if (squares[pos]) return fail("Someone has already built here.");
      for (const [d, [dx, dy, back]] of Object.entries(DIRS)) {
        const other = squares[(x + dx) + "," + (y + dy)];
        clean[d] = other ? other[back] : TYPES.includes(sides[d]) ? sides[d] : "open";
      }
      // a new sea may not cover anything that's already built
      for (const [d, [dx, dy]] of Object.entries(DIRS)) {
        if (clean[d] !== "sea" || squares[(x + dx) + "," + (y + dy)]) continue;
        for (let out = 1; out <= 10; out++) for (let across = -4; across <= 5; across++)
          if (squares[(x + dx * out + dy * across) + "," + (y + dy * out + dx * across)]) return fail("A sea there would flood something already built. Choose another side.");
      }
      if (!noneTrapped({ ...squares, [pos]: clean })) return fail("That would wall someone in. Leave more sides open.");
      const recent = (builds.get(req.ip) || []).filter(t => Date.now() - t < 3600e3);
      if (recent.length >= 20) return res.status(429).json({ error: "You've built a lot this hour. Try again later." });
      if (pool) await pool.query("INSERT INTO surface VALUES ($1, $2)", [pos, JSON.stringify(clean)]);
      squares[pos] = clean;
      if (!pool) fs.writeFileSync(file, JSON.stringify(squares));
      builds.set(req.ip, [...recent, Date.now()]);
      res.json({ squares });
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); });
  });
};

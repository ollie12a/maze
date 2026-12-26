// Saves the sky: springs, clouds, rainbows and parachutes. Postgres if DATABASE_URL is set, otherwise sky.json.
const fs = require("fs"), path = require("path");
const DIRS = { n: [0, 1, "s"], e: [1, 0, "w"], s: [0, -1, "n"], w: [-1, 0, "e"] };
// Thunderclouds are natural. The same sum is in public/sky.js.
const storm = (x, y) => (((x * 73856093) ^ (y * 19349663)) >>> 0) % 7 === 3;

module.exports = function (app) {
  const file = path.join(__dirname, "sky.json");
  let pool = null, sky = { springs: {}, clouds: {} }, queue = Promise.resolve();
  const builds = new Map();
  const ready = (async () => {
    if (process.env.DATABASE_URL) {
      const { Pool } = require("pg");
      pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 10000 });
      pool.on("error", e => console.error(e.message));
      await pool.query("CREATE TABLE IF NOT EXISTS sky (id integer PRIMARY KEY, data jsonb NOT NULL)");
      const { rows } = await pool.query("SELECT data FROM sky WHERE id = 1");
      if (rows.length) sky = rows[0].data;
    } else if (fs.existsSync(file)) sky = JSON.parse(fs.readFileSync(file, "utf8"));
  })();
  ready.catch(e => console.error("Sky storage failed:", e.message));

  app.get("/api/sky", async (_req, res) => {
    try { await ready; res.json(sky); } catch { res.status(500).json({ error: "The sky couldn't load." }); }
  });
  app.post("/api/sky", (req, res) => {
    queue = queue.then(async () => {
      await ready;
      const { type, x, y, d } = req.body || {};
      const fail = error => res.status(400).json({ error });
      if (!Number.isInteger(x) || !Number.isInteger(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000) return fail("That isn't a valid spot.");
      const next = JSON.parse(JSON.stringify(sky)), k = x + "," + y;
      const crowded = (cx, cy) => Object.keys(next.clouds).some(c => {
        const [a, b] = c.split(",").map(Number);
        return c !== cx + "," + cy && Math.abs(a - cx) <= 1 && Math.abs(b - cy) <= 1;
      });
      if (type === "spring") {
        if (storm(x, y)) return fail("A thundercloud is overhead. Try another square.");
        if (crowded(x, y)) return fail("There's a cloud too close overhead. Try another square.");
        next.springs[k] = true;
        next.clouds[k] = next.clouds[k] || { links: [] };
      } else if ((type === "rainbow" || type === "chute") && next.clouds[k] && DIRS[d]) {
        if (type === "chute") next.clouds[k].chute = d;
        else {
          const [dx, dy, back] = DIRS[d], tx = x + dx * 2, ty = y + dy * 2, t = tx + "," + ty;
          if (storm(tx, ty)) return fail("A thundercloud is in the way.");
          if (!next.clouds[t] && crowded(tx, ty)) return fail("There isn't room for a cloud that way.");
          next.clouds[t] = next.clouds[t] || { links: [] };
          if (!next.clouds[k].links.includes(d)) next.clouds[k].links.push(d);
          if (!next.clouds[t].links.includes(back)) next.clouds[t].links.push(back);
        }
      } else return fail("You can't build that here.");
      const recent = (builds.get(req.ip) || []).filter(t => Date.now() - t < 3600e3);
      if (recent.length >= 20) return res.status(429).json({ error: "You've built a lot this hour. Try again later." });
      if (pool) await pool.query("INSERT INTO sky VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data", [JSON.stringify(next)]);
      else fs.writeFileSync(file, JSON.stringify(next));
      sky = next; builds.set(req.ip, [...recent, Date.now()]);
      res.json(sky);
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); });
  });
};

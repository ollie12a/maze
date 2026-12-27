// Whether visitors may build in each world. The admin page changes these.
// Saved in Postgres if DATABASE_URL is set, otherwise settings.json.
const fs = require("fs"), path = require("path");
const WORLDS = ["dungeon", "surface", "sky"];

module.exports = function (app, requireAdmin) {
  const file = path.join(__dirname, "settings.json");
  const building = { dungeon: true, surface: true, sky: true };
  let pool = null;
  const ready = (async () => {
    if (process.env.DATABASE_URL) {
      const { Pool } = require("pg");
      pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, idleTimeoutMillis: 10000 });
      pool.on("error", e => console.error(e.message));
      await pool.query("CREATE TABLE IF NOT EXISTS settings (id integer PRIMARY KEY, data jsonb NOT NULL)");
      const { rows } = await pool.query("SELECT data FROM settings WHERE id = 1");
      if (rows.length) Object.assign(building, rows[0].data);
    } else if (fs.existsSync(file)) Object.assign(building, JSON.parse(fs.readFileSync(file, "utf8")));
  })();

  app.get("/api/settings", (_req, res) => res.json({ building }));
  app.put("/api/admin/settings", requireAdmin, async (req, res) => {
    const { world, on } = req.body || {};
    if (!WORLDS.includes(world) || typeof on !== "boolean") return res.status(400).json({ error: "That isn't a valid setting." });
    try {
      await ready;
      const next = { ...building, [world]: on };
      if (pool) await pool.query("INSERT INTO settings VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data", [JSON.stringify(next)]);
      else fs.writeFileSync(file, JSON.stringify(next));
      building[world] = on;
      res.json({ building });
    } catch (e) { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); }
  });
  return { building, ready };
};

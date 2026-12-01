// Where the maze is saved.
//   DATABASE_URL set  -> Postgres (data survives restarts and redeploys)
//   DATABASE_URL unset -> a JSON file (handy for trying things on your own computer)
// The server keeps the whole maze in memory while it runs and calls persist() after every
// change, so reading is fast and the database only sees writes.
const fs = require("fs");

// ---- Postgres ----------------------------------------------------------------
function postgresStore(databaseUrl) {
  const { Pool } = require("pg");
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 10000,        // let go of idle connections before a serverless host cuts them
    connectionTimeoutMillis: 20000,  // allow time for a sleeping database to wake up
  });
  pool.on("error", err => console.error("Database connection error:", err.message));

  return {
    kind: "postgres",
    async load() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS rooms (
          id          text PRIMARY KEY,
          x           integer NOT NULL,
          y           integer NOT NULL,
          name        text NOT NULL,
          description text NOT NULL,
          exits       jsonb NOT NULL,
          style       jsonb NOT NULL DEFAULT '{}',
          created_at  bigint NOT NULL,
          UNIQUE (x, y)              -- the database itself refuses two rooms at one spot
        );
        CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value jsonb NOT NULL);`);
      const { rows } = await pool.query("SELECT * FROM rooms");
      if (!rows.length) return null;
      const meta = Object.fromEntries((await pool.query("SELECT key, value FROM meta")).rows.map(r => [r.key, r.value]));
      const rooms = {};
      for (const r of rows) {
        rooms[r.id] = { id: r.id, x: r.x, y: r.y, name: r.name, description: r.description,
          exits: r.exits, style: r.style, createdAt: Number(r.created_at) };
      }
      return { start: meta.start || "start", rooms, removed: meta.removed || [] };
    },
    // changes = { upsert: [rooms to add or update], remove: [room ids], meta: { start?, removed? } }
    async persist(_db, changes) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        if (changes.remove && changes.remove.length) {
          await client.query("DELETE FROM rooms WHERE id = ANY($1)", [changes.remove]);
        }
        for (const r of changes.upsert || []) {
          await client.query(
            `INSERT INTO rooms (id, x, y, name, description, exits, style, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (id) DO UPDATE SET
               name = EXCLUDED.name, description = EXCLUDED.description,
               exits = EXCLUDED.exits, style = EXCLUDED.style`,
            [r.id, r.x, r.y, r.name, r.description, JSON.stringify(r.exits), JSON.stringify(r.style || {}), r.createdAt]);
        }
        for (const [k, v] of Object.entries(changes.meta || {})) {
          await client.query(
            "INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            [k, JSON.stringify(v)]);
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

// ---- JSON file ---------------------------------------------------------------
function readFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    // A maze saved before coordinates existed can't be used.
    if (typeof data.rooms[data.start].x !== "number") return null;
    return { start: data.start, rooms: data.rooms, removed: data.removed || [] };
  } catch { return null; }
}
function fileStore(file) {
  return {
    kind: "file",
    async load() { return readFile(file); },
    async persist(db) {
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, file); // atomic swap so a crash can't corrupt the file
    },
  };
}

module.exports = { createStore: ({ databaseUrl, dataFile }) => (databaseUrl ? postgresStore(databaseUrl) : fileStore(dataFile)), readFile };

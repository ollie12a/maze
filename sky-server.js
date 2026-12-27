// Saves the sky: springs, clouds, rainbows and parachutes. Postgres if DATABASE_URL is set, otherwise sky.json.
const fs = require("fs"), path = require("path");
const DIRS = { n: [0, 1, "s"], e: [1, 0, "w"], s: [0, -1, "n"], w: [-1, 0, "e"] };
// Where the first thunderclouds go. After that, the admin page moves them.
const storm = (x, y) => (((x * 73856093) ^ (y * 19349663)) >>> 0) % 7 === 3;

const hash = s => require("crypto").createHash("sha256").update(String(s)).digest("hex");

module.exports = function (app, requireAdmin, building, ground) {
  const file = path.join(__dirname, "sky.json");
  let pool = null, sky = { springs: {}, clouds: {} }, queue = Promise.resolve();
  const builds = new Map();
  // squares taken by a cloud or by the middle of a rainbow
  function used(data) {
    const set = new Set();
    for (const [k, c] of Object.entries(data.clouds)) {
      set.add(k);
      const [x, y] = k.split(",").map(Number);
      for (const d of c.links) set.add((x + DIRS[d][0]) + "," + (y + DIRS[d][1]));
    }
    return set;
  }
  const crowded = (data, x, y) => Object.keys(data.clouds).some(c => {
    const [a, b] = c.split(",").map(Number);
    return c !== x + "," + y && Math.abs(a - x) <= 1 && Math.abs(b - y) <= 1;
  });
  // a cloud can be built from once
  const locked = c => !!(c.done || c.made || c.chute);
  // why a rainbow can't be built this way from cloud k, or "" if it can
  function noRainbow(data, k, d) {
    const [x, y] = k.split(",").map(Number), [dx, dy, back] = DIRS[d], tx = x + dx * 2, ty = y + dy * 2, t = tx + "," + ty;
    const cloud = data.clouds[k], other = data.clouds[t];
    if (cloud.links.includes(d)) return "There's already a rainbow that way.";
    if ((cloud.made || 0) >= 2) return "Two rainbows have already been built from this cloud.";
    if (cloud.chute === d || (other && other.chute === back)) return "A parachute is in the way of that rainbow.";
    if (data.storms[t] || data.storms[(x + dx) + "," + (y + dy)]) return "A thundercloud is in the way.";
    if (!other && crowded(data, tx, ty)) return "There isn't room for a cloud that way.";
    return "";
  }
  // Which edges of cloud k may this visitor put a parachute on? Never over the sea or across a rainbow.
  // Besides the builder, someone who sprang up to a cloud with no way off it may add one.
  function chuteSides(data, k, me) {
    const cloud = data.clouds[k], [x, y] = k.split(",").map(Number);
    const stuck = data.springs[k] && !cloud.chute && !cloud.links.length && (locked(cloud) || Object.keys(DIRS).every(d => noRainbow(data, k, d)));
    if (ground.sea(x, y) || (!stuck && (locked(cloud) || (cloud.owner && cloud.owner !== me)))) return [];
    return Object.keys(DIRS).filter(d => !cloud.links.includes(d));
  }
  async function save(data) {
    if (pool) await pool.query("INSERT INTO sky VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data", [JSON.stringify(data)]);
    else fs.writeFileSync(file, JSON.stringify(data));
  }
  // what a visitor may see: whose cloud is whose stays private, apart from their own
  function shown(req) {
    const me = hash(req.get("x-builder") || ""), clouds = {};
    for (const [k, { owner, made, done, ...c }] of Object.entries(sky.clouds)) {
      const [x, y] = k.split(",").map(Number);
      clouds[k] = { ...c, mine: !owner || owner === me, wet: ground.sea(x, y), chuteSides: chuteSides(sky, k, me),
        rainbowSides: locked(sky.clouds[k]) ? [] : Object.keys(DIRS).filter(d => !noRainbow(sky, k, d)) };
    }
    return { springs: sky.springs, storms: sky.storms, clouds };
  }
  const ready = (async () => {
    await ground.ready;
    if (process.env.DATABASE_URL) {
      const { Pool } = require("pg");
      pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 10000 });
      pool.on("error", e => console.error(e.message));
      await pool.query("CREATE TABLE IF NOT EXISTS sky (id integer PRIMARY KEY, data jsonb NOT NULL)");
      const { rows } = await pool.query("SELECT data FROM sky WHERE id = 1");
      if (rows.length) sky = rows[0].data;
    } else if (fs.existsSync(file)) sky = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!sky.storms) {
      // scatter the first storms, keeping clear of clouds and rainbows already built
      const busy = used(sky);
      sky.storms = {};
      for (let x = -15; x <= 15; x++) for (let y = -15; y <= 15; y++) if (storm(x, y) && !busy.has(x + "," + y)) sky.storms[x + "," + y] = true;
      await save(sky);
    }
    // move any parachute that was built across the end of a rainbow
    let moved = false;
    for (const c of Object.values(sky.clouds)) if (c.chute && c.links.includes(c.chute)) {
      const free = Object.keys(DIRS).find(d => !c.links.includes(d));
      if (free) c.chute = free; else delete c.chute;
      moved = true;
    }
    if (moved) await save(sky);
  })();
  ready.catch(e => console.error("Sky storage failed:", e.message));

  app.get("/api/sky", async (req, res) => {
    try { await ready; res.json(shown(req)); } catch { res.status(500).json({ error: "The sky couldn't load." }); }
  });
  const recent = ip => (builds.get(ip) || []).filter(t => Date.now() - t < 3600e3);
  app.post("/api/sky", (req, res) => {
    queue = queue.then(async () => {
      await ready;
      const { x, y, sides } = req.body || {};
      const fail = error => res.status(400).json({ error });
      const token = req.get("x-builder");
      if (!token || token.length > 100) return fail("Please reload the page and try again.");
      if (!building.sky) return res.status(403).json({ error: "Building on the sky is turned off." });
      const me = hash(token), next = JSON.parse(JSON.stringify(sky)), k = x + "," + y, cloud = next.clouds[k];
      const picks = Object.entries(sides || {}).filter(([d, v]) => DIRS[d] && (v === "chute" || v === "rainbow"));
      if (!Number.isInteger(x) || !Number.isInteger(y) || !cloud || !picks.length) return fail("Choose something to build first.");
      if (recent(req.ip).length >= 20) return res.status(429).json({ error: "You've built a lot this hour. Try again later." });
      const rainbows = picks.filter(p => p[1] === "rainbow"), chutes = picks.filter(p => p[1] === "chute");
      // a locked cloud only ever accepts the rescue parachute, which chuteSides allows
      if (locked(cloud) && rainbows.length) return fail("This cloud has already been built on.");
      if (rainbows.length > 2) return fail("Choose no more than two rainbows.");
      if (chutes.length > 1) return fail("Choose only one parachute.");
      for (const [d] of chutes) {
        if (!chuteSides(next, k, me).includes(d)) return fail("A parachute can't go there.");
        cloud.chute = d;
      }
      for (const [d] of rainbows) {
        const [dx, dy, back] = DIRS[d], t = (x + dx * 2) + "," + (y + dy * 2), why = noRainbow(next, k, d);
        if (why) return fail(why);
        next.clouds[t] = next.clouds[t] || { links: [], owner: me };
        cloud.made = (cloud.made || 0) + 1;
        cloud.links.push(d);
        if (!next.clouds[t].links.includes(back)) next.clouds[t].links.push(back);
      }
      cloud.done = true;
      await save(next);
      sky = next; builds.set(req.ip, [...recent(req.ip), Date.now()]);
      res.json(shown(req));
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); });
  });
  // Springs are built from the surface menu (surface-server.js), so a square is only built on once.
  function addSpring(x, y, token) {
    const run = queue.then(async () => {
      await ready;
      const k = x + "," + y, no = m => { throw Object.assign(new Error(m), { visitor: true }); };
      if (!token || token.length > 100) no("Please reload the page and try again.");
      if (sky.storms[k]) no("A thundercloud is overhead, so a spring can't go here.");
      if (ground.sea(x, y)) no("A spring can't go in the sea.");
      if (crowded(sky, x, y)) no("There's a cloud too close overhead for a spring.");
      const next = JSON.parse(JSON.stringify(sky));
      next.springs[k] = true;
      next.clouds[k] = next.clouds[k] || { links: [], owner: hash(token) };
      await save(next); sky = next;
      return sky.springs;
    });
    queue = run.catch(() => {});
    return run;
  }
  // Admin: PUT adds a thundercloud (or moves the one at "from"), DELETE removes one.
  const admin = remove => (req, res) => {
    queue = queue.then(async () => {
      await ready;
      const { x, y, from } = req.body || {}, k = x + "," + y;
      if (!Number.isInteger(x) || !Number.isInteger(y)) return res.status(400).json({ error: "That isn't a valid spot." });
      const next = { ...sky, storms: { ...sky.storms } };
      if (remove) delete next.storms[k];
      else {
        if (used(sky).has(k)) return res.status(400).json({ error: "A cloud or rainbow is already there." });
        if (from) delete next.storms[from];
        next.storms[k] = true;
      }
      await save(next); sky = next;
      res.json(shown(req));
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); });
  };
  // Admin: add or remove a cloud, its spring or its parachute.
  app.post("/api/admin/sky/cloud", requireAdmin, (req, res) => {
    queue = queue.then(async () => {
      await ready;
      const { x, y, action, d } = req.body || {}, k = x + "," + y;
      const fail = error => res.status(400).json({ error });
      if (!Number.isInteger(x) || !Number.isInteger(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000) return fail("That isn't a valid spot.");
      const next = JSON.parse(JSON.stringify(sky)), cloud = next.clouds[k];
      if (action === "add") {
        if (next.storms[k] || used(next).has(k)) return fail("Something is already there.");
        const near = Object.keys(next.clouds).some(c => { const [a, b] = c.split(",").map(Number); return Math.abs(a - x) <= 1 && Math.abs(b - y) <= 1; });
        if (near) return fail("There's another cloud too close. Leave a gap of at least one square.");
        next.clouds[k] = { links: [] };
      } else if (!cloud) return fail("There's no cloud there.");
      else if (action === "remove") {
        // take its rainbows away from the clouds at the other ends too
        for (const way of cloud.links) {
          const [dx, dy, back] = DIRS[way], other = next.clouds[(x + dx * 2) + "," + (y + dy * 2)];
          if (!other) continue;
          other.links = other.links.filter(l => l !== back);
          if (other.made) other.made = Math.min(other.made, other.links.length);
          if (!other.links.length && !other.chute) delete other.done; // free to build on again
        }
        delete next.clouds[k]; delete next.springs[k];
      } else if (action === "spring") next.springs[k] = true;
      else if (action === "nospring") delete next.springs[k];
      else if (action === "chute" && DIRS[d]) {
        if (cloud.links.includes(d)) return fail("A rainbow is on that side.");
        cloud.chute = d;
      }
      else if (action === "nochute") { delete cloud.chute; if (!cloud.links.length) delete cloud.done; }
      else return fail("That isn't something you can do.");
      await save(next); sky = next;
      res.json(shown(req));
    }).catch(e => { console.error(e); res.status(500).json({ error: "Couldn't save. Please try again." }); });
  });
  app.put("/api/admin/sky", requireAdmin, admin(false));
  app.delete("/api/admin/sky", requireAdmin, admin(true));
  // squares the sea mustn't cover: under springs and parachutes
  return { addSpring, hasSpring: k => !!sky.springs[k], keepDry: () => [...Object.keys(sky.springs), ...Object.keys(sky.clouds).filter(k => sky.clouds[k].chute)] };
};

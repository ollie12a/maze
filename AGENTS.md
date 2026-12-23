# AGENTS.md

Guidance for coding agents working on **The Shared Maze**: a website where visitors explore a grid maze in 3D and add their own rooms, which everyone else can then visit.

## Stack and layout

Node + Express 4, Postgres (or a JSON file), and plain HTML/CSS/JavaScript with three.js in the browser. There is no framework, bundler, TypeScript or build step. Keep it that way unless asked.

| File | Responsibility |
|---|---|
| `server.js` | API, maze rules, style validation, rate limit, admin routes |
| `store.js` | Persistence: Postgres or JSON file |
| `filter.js`, `blocklist.txt` | Word filter for room names and descriptions |
| `public/index.html` | Page UI: build form, minimap, quest, fallback 2D view (inline CSS and JS) |
| `public/room3d.js` | `RoomView`: 3D room, character, doors, staircase, items |
| `public/music.js` | All music and sound effects, synthesised with Web Audio |
| `public/admin.html` | Moderation page |
| `public/models/` | Optional `.glb` models and `catalog.json` (see its `README.md`) |

The server code is CommonJS. The browser code uses ES modules. Server and browser share no code, so some lists are duplicated (see "Adding a design option").

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

| Variable | Effect |
|---|---|
| `PORT` | Default 3000 |
| `DATABASE_URL` | Use Postgres. Unset means a JSON file |
| `DATA_FILE` | JSON file path, default `maze.json` |
| `ADMIN_PASSWORD` | Turns on the admin API. Unset means off |
| `MIN_OPEN` | Minimum growth points before dead ends are restricted, default 5 |
| `RENDER`, `TRUST_PROXY` | Trust the proxy's forwarded IP |

The site is hosted on Render, and committed changes are redeployed.

**Never test against the production database.** Check that `DATABASE_URL` is unset, and use a throwaway file.

## Check your work

There are no automated tests or linter. At minimum:

```bash
node --check server.js
node --check store.js
node --check filter.js
DATABASE_URL= DATA_FILE=/tmp/maze-test.json npm start
```

Then, in another terminal:

```bash
curl localhost:3000/api/rooms/start
curl -X POST localhost:3000/api/rooms -H 'Content-Type: application/json' \
  -d '{"fromId":"start","direction":"north","name":"Test room","openExits":["north"]}'
```

For browser changes, check by hand:

- Walk through doors, build a room, and use the minimap to go back.
- The build form's live preview matches the finished room.
- Keyboard-only use works, as does a narrow (phone) screen.
- With `prefers-reduced-motion`, nothing depends on an animation finishing.
- The page still works if WebGL or `room3d.js` fails (flat picture and door buttons).

If you couldn't check something, say so.

## The data model

```js
{ id, x, y, name, description, exits, style, createdAt }
```

The entrance is `start` at `(0, 0)`. North is `+y` in maze coordinates, but `-z` in the 3D scene.

`exits` has three states, so don't test it by truthiness alone:

| `exits.north` | Meaning |
|---|---|
| key missing | Solid wall |
| `null` | Unbuilt path |
| room id | Door to that room |

## Rules that must stay true

- One room per grid position.
- Doors work from both sides. Use `planRoom` and `commit` to create rooms.
- The maze can always grow. Any change to building or deleting must respect `growthPoints()`.
- The entrance can't be deleted.
- Every maze change goes through `mutate()`, which locks, saves and reloads on failure. **The handler must be synchronous**, because its result isn't awaited. It returns `{ status, body, changes }`.
- The maze is held in memory, so the app must run as a **single instance**. Rate limits are in memory too.
- Never trust the client. Validate on the server, even if the form already does.
- Visitor text goes into the page with `textContent` or canvas text, never `innerHTML`.
- Old rooms must keep loading. Missing or unknown style values fall back to defaults.

## Changing stored data

- `publicRoom()` is an allow-list. A new room field won't reach the browser until it is added there.
- `CREATE TABLE IF NOT EXISTS` won't alter an existing table. A new column needs an `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` in `store.js`, plus changes to `load()` and `persist()`.
- The Postgres upsert only updates `name`, `description`, `exits` and `style`.
- The file store rewrites the whole maze and ignores `changes`. A feature can work with the file store and still fail on Postgres, so list every changed or deleted room in `changes`.

## Adding a design option

Option keys are duplicated, so update every relevant place:

1. `server.js`: `BASE_OPTIONS` (and `DEFAULT_STYLE` and `cleanStyle` for a new category).
2. `public/index.html`: the matching label list (`WALLS`, `FLOORS`, `LIGHTS`, `FEATURES`, `DECOR`, `WALLPAPERS` or `MUSIC`), plus `DEFAULT_STYLE`, `cleanStyle`, `readStyle` and `initDesign` for a new category.
3. The implementation:
   - Wall: colours live in `WALLS` in `index.html`.
   - Floor: `floorTextures` in `room3d.js`, and footstep sound in `FLOORS` in `music.js`.
   - Light: `LIGHTS`, the `ambient` map and lighting code in `buildRoom`, and `renderScene`.
   - Feature or decoration: `buildRoom`, with a collider if it blocks the floor.
   - Wallpaper: `paperMaterial`.
   - Music: `TRACKS` in `music.js`.
4. `public/admin.html`: only needed for a new category.

Don't rename or remove an existing key without a migration, or rooms using it will lose that choice.

A new 3D model normally needs no code: add the file and a `catalog.json` entry.

`MAX_DECOR`, text length limits and the 16 picture colours are also repeated across files. Search for them before changing one.

## Browser notes

- three.js is served from `node_modules` through the import map. Don't switch to a CDN.
- In `room3d.js`, wrap cached materials and textures in `share()`, or `disposeTree` will destroy them on the next room change. Cached model geometry goes in `keep`.
- `RoomView` is used twice: the playable view and the non-interactive preview (`preview: true`).
- The quest is per browser and entirely client-side. Don't treat it as secure.
- Browser storage keys: `maze-seen`, `maze-quest`, `maze-audio` (local) and `maze-admin` (session). If you change a saved format, handle the old one.
- Deleted room ids are sent in `removed` (last 100) so visitors' minimaps can forget them.
- Sound can only start after a click or key press.

## Style

- Match the surrounding code: 2-space indents, semicolons, double quotes, compact helpers, and comments that explain why in plain English.
- Keep dependencies minimal and ask before adding one.
- Write visitor-facing text in friendly, plain language.
- Make focused changes. Don't reformat or reorganise unrelated code.
- Don't edit `blocklist.txt` unless asked.
- Credit any new model as its licence requires.
- Don't commit secrets or local maze data.

## Known inconsistencies

Fix these only if asked, or if your task touches them.

- A comment in `index.html` refers to `STYLE_OPTIONS`. It is now `BASE_OPTIONS`.
- `admin.html` labels descriptions "older rooms only", but the build form still collects them.
- The admin "Clear name and picture" action also replaces the description.

// Run once from the project folder: node apply-changes.js
const fs = require("fs");
const files = {};
const read = f => files[f] ??= fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
function at(f, text, from = 0) {
  const i = read(f).indexOf(text, from);
  if (i < 0) throw new Error(`Nothing changed. Couldn't find in ${f}: ${text}`);
  return i;
}
// replace the text from `start` up to (not including) `end`
function cut(f, start, end, next) {
  const a = at(f, start), b = at(f, end, a);
  files[f] = files[f].slice(0, a) + next + files[f].slice(b);
}
const rep = (f, old, next) => { const a = at(f, old); files[f] = files[f].slice(0, a) + next + files[f].slice(a + old.length); };
const S = "server.js", H = "public/index.html";

// Places a quest item can go: built rooms (all connected to the entrance)
rep(S, `app.get("/api/start",`, `app.get("/api/spots", (_req, res) => {
  const rooms = Object.values(db.rooms);
  let spots = rooms.map(r => ({ x: r.x, y: r.y }));
  if (rooms.length < 2) spots = spots.concat(rooms.flatMap(r => Object.keys(r.exits).filter(d => r.exits[d] === null)
    .map(d => ({ x: r.x + DELTA[d][0], y: r.y + DELTA[d][1] }))));
  res.json({ spots });
});

app.get("/api/start",`);

// ---- layout: map beside the view, preview pinned while building
rep(H, "max-width: 62rem", "max-width: 80rem");
rep(H, "  [hidden] { display: none; }", `  .top { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; align-items: start; }
  @media (min-width: 60rem) { .top { grid-template-columns: minmax(0, 1fr) 20rem; } }
  .top .mapwrap { margin-top: 0; }
  #previewWrap { position: sticky; top: 0; z-index: 2; background: var(--paper); padding: .5rem 0; }
  #previewWrap .stage, #previewWrap #previewScene { max-height: 40vh; margin: 0 0 .5rem; }
  body.building :is(#name, .top, #hint, #desc, .panels) { display: none; }
  body.saving, body.saving * { cursor: wait !important; }
  .stage:fullscreen { aspect-ratio: auto; max-height: none; height: 100%; border: 0; margin: 0; }
  [hidden] { display: none; }`);
const a = at(H, `  <section class="mapwrap"`), b = at(H, "</section>\n", a) + 11;
const map = files[H].slice(a, b);
files[H] = files[H].slice(0, a) + files[H].slice(b);
rep(H, `  <div id="stage"`, `  <div class="top"><div>\n  <div id="stage"`);
rep(H, `  <p class="legend" id="hint"`, `  </div>\n${map}  </div>\n  <p class="legend" id="hint"`);
rep(H, `> Music</label>\n`, `> Music</label>\n    <button type="button" class="linkbtn" id="fullBtn">Full screen (Esc to leave)</button>\n`);
rep(H, `      <div id="previewStage" class="stage" aria-hidden="true" hidden></div>\n`, "");
rep(H, `      <svg id="previewScene" viewBox="0 0 600 160" aria-hidden="true"></svg>\n`, "");
rep(H, `Build the room to the north</h2>`, `Build the room to the north</h2>
    <div id="previewWrap">
      <div id="previewStage" class="stage" aria-hidden="true" hidden></div>
      <svg id="previewScene" viewBox="0 0 600 160" aria-hidden="true"></svg>
      <button type="button" class="btn ghost small" id="random">Randomise everything</button>
    </div>`);

// ---- quest: always reachable, no "move it" button
rep(H, `      <button type="button" class="linkbtn" id="questMove">Can't reach it? Move it somewhere else</button>\n`, "");
rep(H, `$("questMove").hidden = true; return;`, `return;`);
rep(H, `  $("questMove").hidden = false; $("questArrow")`, `  if (!quest.target) return;\n  $("questArrow")`);
cut(H, "function pickTarget", "let quest = loadQuest();", `function saveQuest() { try { localStorage.setItem("maze-quest", JSON.stringify(quest)); } catch {} }
// Keeps the item in a room that exists, as near QUEST_DISTANCE away as the maze allows.
async function ensureTarget() {
  if (questDone()) return;
  const { spots } = await api("/api/spots"), t = quest.target;
  if (t && spots.some(s => s.x === t.x && s.y === t.y)) return;
  const others = spots.filter(s => s.x !== current.x || s.y !== current.y);
  const off = s => Math.abs(Math.abs(s.x - current.x) + Math.abs(s.y - current.y) - QUEST_DISTANCE);
  const best = Math.min(...others.map(off)), near = others.filter(s => off(s) === best);
  quest.target = near[Math.floor(Math.random() * near.length)] || null;
  saveQuest();
}
function loadQuest() {
  try {
    const q = JSON.parse(localStorage.getItem("maze-quest"));
    if (q && Number.isInteger(q.stage) && q.stage >= 0 && q.stage <= ITEMS.length) return q;
  } catch {}
  return { stage: 0, target: null };
}
`);
rep(H, "function collectItem()", "async function collectItem()");
rep(H, "quest = newQuest(quest.stage + 1, current.x, current.y);", "quest = { stage: quest.stage + 1, target: null }; saveQuest();\n  await ensureTarget().catch(() => {});");
cut(H, `$("questMove").onclick`, "// ---- 3D view", "");
rep(H, "    render(totalRooms, opts);", "    await ensureTarget().catch(() => {});\n    render(totalRooms, opts);");

// ---- build screen
rep(H, `  $("build").hidden = true;\n  if (previewView)`, `  $("build").hidden = true; document.body.classList.remove("building");\n  if (previewView)`);
rep(H, `  buildDir = dir;\n`, `  buildDir = dir;\n  if (document.fullscreenElement) document.exitFullscreen();\n  document.body.classList.add("building");\n`);
rep(H, `  $("build").scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "nearest" });\n  $("rname").focus();`,
  `  scrollTo(0, 0);\n  $("rname").focus({ preventScroll: true });`);
rep(H, `$("cancel").onclick = () => {`, `$("cancel").onclick = () => {\n  document.body.classList.remove("building");`);

// ---- saving indicator, randomise, full screen
cut(H, `$("build").onsubmit`, "async function start()", `let saving = false;
$("build").onsubmit = async e => {
  e.preventDefault();
  if (saving) return;
  const openExits = readExits();
  if (!deadEndOk && !openExits.length) { $("err").textContent = "Leave at least one path open so the maze can keep growing."; return; }
  const fromDir = buildDir, btn = $("build").querySelector('[type="submit"]');
  const busy = on => {
    saving = on; btn.disabled = $("cancel").disabled = on;
    btn.textContent = on ? "\\u231B Building\\u2026" : "Build room";
    document.body.classList.toggle("saving", on);
  };
  busy(true); $("err").textContent = "";
  try {
    const { room } = await api("/api/rooms", { fromId: current.id, direction: fromDir,
      name: $("rname").value, description: $("rdesc").value, style: readStyle(), openExits });
    await go(room.id, { enterFrom: OPPOSITE[fromDir] });
  } catch (err) { $("err").textContent = err.message; }
  busy(false);
};

const any = list => list[Math.floor(Math.random() * list.length)];
$("random").onclick = () => {
  const place = any(["Hall", "Library", "Grotto", "Kitchen", "Vault", "Den", "Chapel", "Workshop"]);
  const mood = any(["Whispering", "Forgotten", "Golden", "Sleepy", "Crooked", "Frosty", "Hidden", "Merry"]);
  $("rname").value = "The " + mood + " " + place;
  $("rdesc").value = any(["Someone left in a hurry.", "It smells faintly of toast.", "You hear water dripping nearby.", "The dust here has not been disturbed for years."]);
  for (const n of ["wall", "wallpaper", "floor", "light", "feature", "music"]) any([...document.querySelectorAll(\`input[name="\${n}"]\`)]).checked = true;
  const boxes = [...document.querySelectorAll('input[name="decor"]')];
  boxes.forEach(c => { c.checked = false; });
  for (let i = 0; i < 3; i++) any(boxes).checked = true;
  for (const p of Object.values(pickers)) p.set(any(PRESET_COLORS));
  const ink = 1 + Math.floor(Math.random() * 15);   // a mirrored pattern looks more like a picture
  for (let y = 0; y < 10; y++) for (let x = 0; x < 5; x++) pixels[y * 10 + x] = pixels[y * 10 + 9 - x] = Math.random() < 0.4 ? ink : 0;
  const paths = [...$("cpick").querySelectorAll(".cp:not(:disabled)")];
  const keepOpen = paths.length ? any(paths) : null;
  for (const p of paths) if (p !== keepOpen && Math.random() < 0.5) p.click();
  drawPicture(); showPickers(); boxes[0].onchange();
  if (audio) { audio.unlock(); audio.setMusic(readStyle().music); }
};

$("fullBtn").hidden = !document.fullscreenEnabled;
$("fullBtn").onclick = () => { $("fullBtn").blur(); $("stage").requestFullscreen().catch(() => {}); };

`);

for (const [f, text] of Object.entries(files)) fs.writeFileSync(f, text);
console.log("Updated: " + Object.keys(files).join(", "));

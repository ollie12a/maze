// Puts the dungeon, surface and sky on separate tabs, each with its own "visitors can build" switch.
// Must load after the other admin scripts, because it moves the sections they create.
(() => {
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const section = title => [...$("panel").querySelectorAll("section")].find(s => s.querySelector("h2")?.textContent === title);
  const listTitle = [...$("panel").children].find(e => e.tagName === "H2");
  listTitle.textContent = "Room list";
  const content = {
    dungeon: [section("Dungeon map"), listTitle, $("search"), $("list")],
    surface: [section("Surface map")],
    sky: [section("Sky map")],
  };
  const bar = el("div", { className: "tabs", role: "tablist" }), tabs = {}, seen = new Set();
  const msg = el("p", { className: "error", role: "alert" }), topRow = $("logout").parentElement;
  $("stats").after(bar, msg);

  function show(world) {
    for (const w in tabs) {
      tabs[w].panel.hidden = w !== world;
      tabs[w].button.setAttribute("aria-selected", w === world);
    }
    try { sessionStorage.setItem("maze-admin-tab", world); } catch {}
    center(world);
  }
  // A map drawn while its tab was hidden starts in a corner, so scroll to the middle the first time.
  function center(world) {
    const view = tabs[world].panel.querySelector("svg")?.parentElement;
    if (seen.has(world) || !view || !view.clientWidth) return;
    seen.add(world);
    view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2;
    view.scrollTop = (view.scrollHeight - view.clientHeight) / 2;
  }
  for (const [world, items] of Object.entries(content)) {
    const name = world[0].toUpperCase() + world.slice(1);
    const box = el("input", { type: "checkbox", disabled: true });
    box.onchange = async () => {
      msg.textContent = "";
      const { res, data } = await call("PUT", "/api/admin/settings", { world, on: box.checked });
      if (!res.ok) { box.checked = !box.checked; msg.textContent = data.error || "Couldn't save."; return; }
      load(); // refresh the room count
    };
    const note = world === "dungeon" ? "When off, visitors see unbuilt paths as solid wall."
      : world === "surface" ? "Includes building springs. When off, the build buttons are hidden."
      : "Rainbows and parachutes. When off, the build buttons are hidden.";
    const panel = el("div", { hidden: true },
      el("label", { className: "switch" }, box, `Visitors can build in the ${world}`),
      el("p", { className: "muted", textContent: note }), ...items);
    const button = el("button", { type: "button", textContent: name, role: "tab", onclick: () => show(world) });
    tabs[world] = { panel, button, box };
    bar.append(button);
    $("panel").append(panel);
    new MutationObserver(() => { if (!panel.hidden) center(world); }).observe(panel, { childList: true, subtree: true });
  }
  topRow.style.justifyContent = "flex-end";
  let first = "dungeon";
  try { first = sessionStorage.getItem("maze-admin-tab") || first; } catch {}
  show(tabs[first] ? first : "dungeon");
  async function readSettings() {
    const r = await fetch("/api/settings").then(r => r.json()).catch(() => null);
    if (!r) return void (msg.textContent = "Couldn't load the building switches.");
    for (const w in tabs) { tabs[w].box.checked = r.building[w]; tabs[w].box.disabled = false; }
  }
  new MutationObserver(() => { if (!$("panel").hidden) readSettings(); }).observe($("panel"), { attributes: true, attributeFilter: ["hidden"] });
})();

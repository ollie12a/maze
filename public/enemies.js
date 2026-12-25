// Orcs and bats. All of this is new and self-contained: the fight happens in the current room,
// and room3d.js keeps the doors shut while `active` is true.
import * as THREE from "three";

const HEARTS = 5;
const mat = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...extra });
const part = (parent, geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); parent.add(o); return o; };
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);

function makeOrc() {
  const g = new THREE.Group(), skin = mat(0x5f8f3a), cloth = mat(0x4a3320), eye = mat(0xff3020, { emissive: 0xaa1000 });
  part(g, box(0.75, 0.75, 0.45), cloth, 0, 0.9, 0);
  part(g, box(0.5, 0.45, 0.45), skin, 0, 1.52, 0);
  for (const s of [-1, 1]) {
    part(g, box(0.24, 0.55, 0.26), skin, s * 0.2, 0.28, 0);
    part(g, box(0.2, 0.7, 0.22), skin, s * 0.5, 0.9, 0);
    part(g, box(0.09, 0.07, 0.04), eye, s * 0.12, 1.58, 0.23);
    part(g, new THREE.ConeGeometry(0.045, 0.14, 6), mat(0xf0e8d0), s * 0.13, 1.38, 0.24);
  }
  return g;
}
function makeBat() {
  const g = new THREE.Group(), fur = mat(0x3b2b4a, { emissive: 0x150c20 }), eye = mat(0xffd020, { emissive: 0xaa7000 });
  part(g, new THREE.SphereGeometry(0.22, 12, 10), fur, 0, 0, 0);
  g.wings = [-1, 1].map(s => {
    const w = new THREE.Group(); g.add(w);
    part(w, box(0.6, 0.03, 0.3), fur, s * 0.4, 0, 0);
    part(g, new THREE.SphereGeometry(0.04, 6, 6), eye, s * 0.09, 0.05, 0.2);
    return w;
  });
  return g;
}

export class Battle {
  // view is the RoomView; where = the spot the visitor is walking in to
  constructor(view, { orcs, bats, where, onHit, onWin, onLose }) {
    Object.assign(this, { view, onHit, onWin, onLose, hearts: HEARTS, active: true, t: 0, cool: 0, safe: 0, swing: 0, foes: [], arrows: [], chase: null });
    this.group = new THREE.Group(); view.scene.add(this.group);
    const b = view.room.box, rand = (lo, hi) => lo + Math.random() * (hi - lo);
    for (let i = 0; i < orcs + bats; i++) {
      const bat = i >= orcs; let x, z, tries = 0;
      do { x = rand(b.x0 - 4, b.x1 + 4); z = rand(b.z0 - 4, b.z1 + 4); }
      while (++tries < 60 && (Math.hypot(x - where[0], z - where[1]) < 4 || (!bat && view.room.colliders.some(c => Math.hypot(x - c.x, z - c.z) < c.r + 0.5))));
      const mesh = bat ? makeBat() : makeOrc(); mesh.position.set(x, bat ? 2 : 0, z); this.group.add(mesh);
      this.foes.push({ bat, mesh, hp: bat ? 1 : 3, wait: 1.5 + Math.random(), flash: 0 });
    }
    this.axe = new THREE.Group(); this.axe.position.y = -0.55;
    part(this.axe, box(0.07, 0.07, 0.8), mat(0x8a5a2b), 0, 0, 0.3);
    part(this.axe, box(0.06, 0.4, 0.26), mat(0xc9d1d8, { metalness: 0.7, roughness: 0.3 }), 0, 0.1, 0.62);
    view.hero.armR.add(this.axe);
    this.hud = document.createElement("div");
    this.hud.style.cssText = "position:absolute;left:.5rem;top:.5rem;display:flex;gap:.6rem;align-items:center;padding:.35rem .7rem;background:rgba(20,14,6,.85);border:2px solid #e0a043;border-radius:4px;color:#ffe2a8;font:600 1rem system-ui,sans-serif";
    this.label = document.createElement("span");
    const btn = document.createElement("button"); btn.type = "button"; btn.textContent = "Attack (Space)";
    btn.style.cssText = "font:600 1rem system-ui,sans-serif;padding:.3rem .7rem;cursor:pointer;touch-action:manipulation";
    btn.onclick = () => { btn.blur(); this.attack(); };
    this.hud.append(this.label, btn); view.container.append(this.hud); this.draw();
  }
  draw() { this.label.textContent = "\u2665".repeat(this.hearts) + "\u2661".repeat(HEARTS - this.hearts); }
  dist(f) { return Math.hypot(f.mesh.position.x - this.view.pos.x, f.mesh.position.z - this.view.pos.z); }
  face(f) { this.view.facing = Math.atan2(f.mesh.position.x - this.view.pos.x, f.mesh.position.z - this.view.pos.z); }

  // Axe for orcs within reach, bow for bats anywhere in the room
  attack(target) {
    if (!this.active || this.cool > 0) return;
    const near = list => list.sort((a, b) => this.dist(a) - this.dist(b))[0];
    const f = target || near(this.foes.filter(f => !f.bat && this.dist(f) < 2)) || near(this.foes.filter(f => f.bat)) || near([...this.foes]);
    if (!f) return;
    this.face(f); this.cool = 0.45;
    if (f.bat) {
      const m = part(this.group, box(0.05, 0.05, 0.6), mat(0xffe9b0, { emissive: 0x806020 }), this.view.pos.x, 1.2, this.view.pos.z);
      this.arrows.push({ m, f });
    } else {
      this.swing = 0.3;
      if (this.dist(f) < 2) this.hurt(f);
    }
  }
  click(raycaster) { // click a bat to shoot it; click an orc to run up and hit it
    const f = this.foes.find(f => raycaster.intersectObject(f.mesh, true).length);
    if (!f) return false;
    if (f.bat || this.dist(f) < 2) this.attack(f); else this.chase = f;
    return true;
  }
  hurt(f) {
    f.hp--; f.flash = 0.2;
    if (this.onHit) this.onHit();
    if (f.hp <= 0) { this.group.remove(f.mesh); this.foes.splice(this.foes.indexOf(f), 1); }
    else { // knock the orc back a little
      const p = f.mesh.position, d = this.dist(f) || 1;
      p.x += (p.x - this.view.pos.x) / d * 0.5; p.z += (p.z - this.view.pos.z) / d * 0.5; f.wait = 0.5;
    }
    if (!this.foes.length) { this.end(); if (this.onWin) this.onWin(); }
  }

  tick(dt) {
    if (!this.active) return;
    const v = this.view;
    this.t += dt; this.cool -= dt; this.safe -= dt; this.swing = Math.max(0, this.swing - dt);
    this.axe.visible = true;
    if (this.swing) v.hero.armR.rotation.x = -2.2 + (0.3 - this.swing) * 9;
    if (this.chase) {
      if (v.held.size || !this.foes.includes(this.chase)) this.chase = null;
      else if (this.dist(this.chase) < 1.7) { v.path = []; this.cool = 0; this.attack(this.chase); this.chase = null; }
      else v.path = [[this.chase.mesh.position.x, this.chase.mesh.position.z]];
    }
    for (const a of [...this.arrows]) {
      const to = a.f.mesh.position, step = to.clone().sub(a.m.position), d = step.length();
      a.m.lookAt(to);
      if (d < 0.35 || !this.foes.includes(a.f)) {
        this.group.remove(a.m); this.arrows.splice(this.arrows.indexOf(a), 1);
        if (this.foes.includes(a.f)) this.hurt(a.f);
        if (!this.active) return;
      } else a.m.position.add(step.multiplyScalar(Math.min(1, 14 * dt / d)));
    }
    for (const f of this.foes) {
      const p = f.mesh.position, d = this.dist(f) || 1, ux = (v.pos.x - p.x) / d, uz = (v.pos.z - p.z) / d;
      f.wait -= dt; f.flash -= dt;
      f.mesh.scale.setScalar(f.flash > 0 ? 1.2 : 1);
      f.mesh.rotation.y = Math.atan2(ux, uz);
      if (f.bat) {
        f.mesh.wings.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * Math.sin(this.t * 18) * 0.6; });
        p.y += ((f.wait > 0 ? 2.2 : 1.2) - p.y) * Math.min(1, dt * 3);
      }
      if (f.wait <= 0) {
        const speed = f.bat ? 2.4 : 1.7;
        if (d > 0.8) { p.x += ux * speed * dt; p.z += uz * speed * dt; }
        if (!f.bat) for (const c of v.room.colliders) {
          const dx = p.x - c.x, dz = p.z - c.z, e = Math.hypot(dx, dz), min = c.r + 0.4;
          if (e && e < min) { // slide round furniture instead of getting stuck behind it
            p.x = c.x + dx / e * min - dz / e * speed * dt; p.z = c.z + dz / e * min + dx / e * speed * dt;
          }
        }
        [p.x, p.z] = v.clamp(p.x, p.z, 0.45);
        if (d < 1 && this.safe <= 0) {
          this.hearts--; this.safe = 1.2; f.wait = f.bat ? 1.8 : 1.1; this.draw();
          v.toast("Ouch!", 700); if (this.onHit) this.onHit();
          if (this.hearts <= 0) { this.end(); if (this.onLose) this.onLose(); return; }
        }
      }
    }
  }
  end() {
    this.active = false; this.view.path = [];
    this.view.scene.remove(this.group); this.view.hero.armR.remove(this.axe); this.hud.remove();
    this.group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  }
}

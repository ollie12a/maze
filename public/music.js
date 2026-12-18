// Sound for the maze, made entirely in the browser with the Web Audio API: there are no audio files.
//   createAudio() gives you: unlock(), setMusic(key), step(surface), chime(), clunk(), prefs, setPrefs(), level()
// Browsers only allow sound after the visitor has clicked or pressed a key, so call unlock() from such an event.
// The music keys must match `music` in server.js and MUSIC in index.html.
const hz = midi => 440 * Math.pow(2, (midi - 69) / 12);
const pick = list => list[Math.floor(Math.random() * list.length)];

export function createAudio() {
  let ctx = null, musicBus = null, sfxBus = null, analyser = null, noise = null;
  let wanted = "none", playing = null;
  const prefs = { sfx: true, music: true };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem("maze-audio") || "{}")); } catch { /* use the defaults */ }

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();       // keeps loud moments from clipping
      analyser = ctx.createAnalyser(); analyser.fftSize = 1024;
      comp.connect(analyser); analyser.connect(ctx.destination);
      musicBus = ctx.createGain(); musicBus.gain.value = prefs.music ? 0.32 : 0; musicBus.connect(comp);
      sfxBus = ctx.createGain(); sfxBus.gain.value = prefs.sfx ? 0.7 : 0; sfxBus.connect(comp);
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === "suspended") ctx.resume();
    return true;
  }

  // ---- building blocks ----
  function tone(dest, time, midi, dur, { type = "sine", gain = 0.2, attack = 0.01, detune = 0 } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = hz(midi); o.detune.value = detune;
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(gain, time + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);   // a plucked or struck note: it simply dies away
    o.connect(g); g.connect(dest); o.start(time); o.stop(time + dur + 0.05);
  }
  function hit(dest, time, dur, { freq = 1500, q = 1, gain = 0.3, type = "bandpass" } = {}) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; f.type = type; f.frequency.value = freq; f.Q.value = q;
    g.gain.setValueAtTime(gain, time); g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    s.connect(f); f.connect(g); g.connect(dest); s.start(time, Math.random() * 0.5, dur + 0.02);
  }
  function echo(dest, delay, feedback, wet) {            // returns a node to play into; the sound repeats and fades
    const input = ctx.createGain(), d = ctx.createDelay(1.5), fb = ctx.createGain(), w = ctx.createGain();
    d.delayTime.value = delay; fb.gain.value = feedback; w.gain.value = wet;
    input.connect(dest); input.connect(d); d.connect(fb); fb.connect(d); d.connect(w); w.connect(dest);
    return input;
  }
  function filtered(dest, freq) { const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = freq; f.connect(dest); return f; }
  // Calls fn(time, n) a little ahead of time, again and again. fn returns the seconds until the next call.
  function scheduler(fn) {
    let next = ctx.currentTime + 0.1, n = 0;
    const id = setInterval(() => { while (next < ctx.currentTime + 0.3) { next += fn(next, n++); } }, 40);
    return () => clearInterval(id);
  }
  const degree = (scale, d) => scale[((d % scale.length) + scale.length) % scale.length] + 12 * Math.floor(d / scale.length);

  // ---- the tracks. Each gets a bus to play into and returns { stop } ----
  const TRACKS = {
    harp(out) {   // slow arpeggios that drift between four chords
      const wet = echo(out, 0.42, 0.35, 0.25), scale = [0, 2, 4, 7, 9], shifts = [0, -3, -7, -5], shape = [0, 2, 4, 5, 7, 5, 4, 2];
      const stop = scheduler((t, n) => {
        const root = 62 + shifts[Math.floor(n / 8) % 4];
        if (Math.random() > 0.12) tone(wet, t, root + degree(scale, shape[n % 8]), 1.6, { type: "triangle", gain: 0.2, attack: 0.006 });
        if (n % 8 === 0) tone(wet, t, root - 12, 2.4, { type: "sine", gain: 0.18, attack: 0.02 });
        return 0.416;
      });
      return { stop };
    },
    tavern(out) { // a lively jig
      const lead = filtered(out, 2400), bass = filtered(out, 700), scale = [0, 2, 4, 5, 7, 9, 10];
      const tune = [0, 2, 4, 2, 4, 5, 4, 2, 4, 5, 7, 5, 4, 2, 0, null, 2, 4, 5, 4, 2, 0, 2, null, 4, 5, 7, 9, 7, 5, 4, 2];
      const stop = scheduler((t, n) => {
        const d = tune[n % tune.length];
        if (d !== null) tone(lead, t, 67 + degree(scale, d), 0.28, { type: "sawtooth", gain: 0.07, attack: 0.004 });
        if (n % 6 === 0) tone(bass, t, 43, 0.4, { type: "square", gain: 0.1 });
        if (n % 6 === 3) tone(bass, t, 50, 0.4, { type: "square", gain: 0.08 });
        return 60 / 132 / 3;
      });
      return { stop };
    },
    dungeon(out) { // a low hum with the occasional distant bell
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 320; lp.connect(out);
      const lfo = ctx.createOscillator(), lfoGain = ctx.createGain();
      lfo.frequency.value = 0.07; lfoGain.gain.value = 120; lfo.connect(lfoGain); lfoGain.connect(lp.frequency); lfo.start();
      const drones = [[38, -6], [45, 5], [26, 0]].map(([m, c]) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = m === 26 ? "sine" : "sawtooth"; o.frequency.value = hz(m); o.detune.value = c; g.gain.value = m === 26 ? 0.22 : 0.07;
        o.connect(g); g.connect(lp); o.start(); return o;
      });
      const wet = echo(out, 0.6, 0.5, 0.4), minor = [0, 3, 5, 7, 10];
      const stop = scheduler(t => {
        const m = 74 + degree(minor, Math.floor(Math.random() * 6) - 1);
        tone(wet, t, m, 4, { type: "sine", gain: 0.11, attack: 0.01 });
        tone(wet, t, m + 19.5, 2, { type: "triangle", gain: 0.03, attack: 0.01 });
        return 3 + Math.random() * 4;
      });
      return { stop() { stop(); drones.forEach(o => o.stop()); lfo.stop(); } };
    },
    chimes(out) { // random bright notes, shimmering
      const wet = echo(out, 0.5, 0.45, 0.35), scale = [0, 2, 4, 7, 9];
      const stop = scheduler(t => {
        tone(wet, t, 72 + degree(scale, Math.floor(Math.random() * 8) - 1), 2.6, { type: "sine", gain: 0.12, attack: 0.005 });
        return 0.35 + Math.random() * 1.1;
      });
      return { stop };
    },
    march(out) {  // steady drums with a simple horn tune
      const horn = filtered(out, 1400), scale = [0, 2, 4, 5, 7, 9, 11];
      const A = [0, null, 0, null, 4, null, 2, null], B = [4, null, 4, null, 7, null, 4, null];
      const stop = scheduler((t, n) => {
        const step = n % 8, bar = Math.floor(n / 8) % 2;
        if (step === 0 || step === 4) {   // kick
          const o = ctx.createOscillator(), g = ctx.createGain();
          o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
          g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
          o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.2);
        }
        if (step === 2 || step === 6) hit(out, t, 0.12, { freq: 1800, q: 0.8, gain: 0.22 });
        if (step % 2 === 1) hit(out, t, 0.04, { freq: 6000, q: 1, gain: 0.05, type: "highpass" });
        const d = (bar ? B : A)[step];
        if (d !== null) tone(horn, t, 60 + degree(scale, d), 0.42, { type: "square", gain: 0.06, attack: 0.02 });
        return 60 / 104 / 2;
      });
      return { stop };
    },
    lullaby(out) { // a gentle waltz
      const wet = echo(out, 0.55, 0.3, 0.2), scale = [0, 2, 4, 7, 9], chords = [[0, 4, 7], [-3, 0, 4], [-7, -3, 0], [-5, -1, 2]];
      const stop = scheduler((t, n) => {
        const beat = n % 3, bar = Math.floor(n / 3) % 4, c = chords[bar];
        if (beat === 0) {
          tone(out, t, 48 + c[0], 1.6, { type: "sine", gain: 0.22, attack: 0.02 });
          if (Math.random() > 0.25) tone(wet, t, 72 + degree(scale, Math.floor(Math.random() * 6)), 1.4, { type: "triangle", gain: 0.13 });
        } else {
          for (const k of [1, 2]) tone(out, t, 60 + c[k], 0.7, { type: "triangle", gain: 0.07, attack: 0.03 });
          if (beat === 2 && Math.random() > 0.5) tone(wet, t, 72 + degree(scale, Math.floor(Math.random() * 6)), 1.1, { type: "triangle", gain: 0.1 });
        }
        return 60 / 84;
      });
      return { stop };
    },
  };

  function startTrack(key) {
    const make = TRACKS[key];
    if (!make) return null;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime); gain.gain.linearRampToValueAtTime(1, ctx.currentTime + 1.2);   // fade in
    gain.connect(musicBus);
    const t = make(gain);
    return {
      key,
      stop() {   // fade out, then clean up
        gain.gain.cancelScheduledValues(ctx.currentTime);
        gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime); gain.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.9);
        setTimeout(() => { t.stop(); gain.disconnect(); }, 1000);
      },
    };
  }
  function applyMusic() {
    if (!ctx || ctx.state === "closed") return;
    if (playing && playing.key === wanted) return;          // already playing this one: carry on
    if (playing) { playing.stop(); playing = null; }
    if (wanted !== "none") playing = startTrack(wanted);
  }

  // ---- sound effects ----
  const FLOORS = {
    flagstone: { f: 1900, q: 1.2, d: 0.07, low: 95, g: 0.5 },
    planks: { f: 700, q: 0.9, d: 0.09, low: 150, g: 0.55 },
    dirt: { f: 420, q: 0.6, d: 0.12, low: 70, g: 0.35, type: "lowpass" },
    tiles: { f: 2800, q: 2.2, d: 0.05, low: 200, g: 0.35 },
  };
  return {
    prefs,
    unlock() { if (ensure()) applyMusic(); },
    setMusic(key) { wanted = key || "none"; applyMusic(); },
    setPrefs(next) {
      Object.assign(prefs, next);
      try { localStorage.setItem("maze-audio", JSON.stringify(prefs)); } catch { /* not saved */ }
      if (ctx) {
        musicBus.gain.setTargetAtTime(prefs.music ? 0.32 : 0, ctx.currentTime, 0.15);
        sfxBus.gain.setTargetAtTime(prefs.sfx ? 0.7 : 0, ctx.currentTime, 0.05);
      }
    },
    step(surface) {   // one footstep on the given kind of floor
      if (!prefs.sfx || !ctx || ctx.state !== "running") return;
      const p = FLOORS[surface] || FLOORS.flagstone, t = ctx.currentTime, rate = 0.9 + Math.random() * 0.2;
      hit(sfxBus, t, p.d, { freq: p.f * rate, q: p.q, gain: p.g, type: p.type || "bandpass" });
      tone(sfxBus, t, 12 * Math.log2(p.low * rate / 440) + 69, p.d + 0.04, { type: "sine", gain: 0.35, attack: 0.003 });
    },
    chime() {         // picking something up
      if (!prefs.sfx || !ctx || ctx.state !== "running") return;
      [84, 88, 91, 96].forEach((m, i) => tone(sfxBus, ctx.currentTime + i * 0.09, m, 0.9, { type: "sine", gain: 0.2 }));
    },
    clunk() {         // the sealed hatch
      if (!prefs.sfx || !ctx || ctx.state !== "running") return;
      const t = ctx.currentTime;
      tone(sfxBus, t, 33, 0.35, { type: "square", gain: 0.3, attack: 0.003 });
      hit(sfxBus, t, 0.15, { freq: 900, q: 1, gain: 0.3 });
    },
    level() {         // how loud the output is right now (0 to 1), handy for checking sound is playing
      if (!analyser) return 0;
      const a = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(a);
      let sum = 0; for (const v of a) sum += v * v;
      return Math.sqrt(sum / a.length);
    },
    get playing() { return playing ? playing.key : "none"; },
    get state() { return ctx ? ctx.state : "not started"; },
  };
}

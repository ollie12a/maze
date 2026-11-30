// A simple word filter for room text. No dependencies.
// It checks whole words (so "class" and "Scunthorpe" are fine) and catches common
// disguises: capitals, accents, number swaps (sh1t), stretched letters (fuuuck),
// and spaced-out letters (f u c k).
// No filter is perfect. This is a first line of defence; the admin page is the backstop.
const fs = require("fs");

const LEET = { "@": "a", "$": "s", "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "!": "i", "+": "t" };
const SUFFIXES = ["s", "es", "ed", "er", "ers", "ing", "ty", "ting", "ted", "ter"];

function loadBlocklist(file) {
  try {
    return new Set(fs.readFileSync(file, "utf8").split(/\r?\n/)
      .map(l => l.trim().toLowerCase()).filter(l => l && !l.startsWith("#")));
  } catch { return new Set(); }
}

function tokens(text, leet) {
  let t = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (leet) t = t.replace(/[@$013457!+]/g, c => LEET[c]);
  const raw = t.split(/[^a-z]+/).filter(Boolean);
  // Join runs of 3+ single letters: "f u c k" or "f.u.c.k" become "fuck".
  const out = [];
  for (let i = 0; i < raw.length; ) {
    let j = i;
    while (j < raw.length && raw[j].length === 1) j++;
    if (j - i >= 3) { out.push(raw.slice(i, j).join("")); i = j; }
    else { out.push(raw[i]); i++; }
  }
  return out;
}

function matches(token, words) {
  const forms = new Set([
    token,
    token.replace(/(.)\1{2,}/g, "$1"),      // fuuuck -> fuck
    token.replace(/(.)\1{2,}/g, "$1$1"),    // pusssy -> pussy
    token.replace(/(.)\1+/g, "$1"),         // fuuck  -> fuck
  ]);
  for (const f of forms) {
    if (words.has(f)) return true;
    for (const s of SUFFIXES) if (f.length > s.length && f.endsWith(s) && words.has(f.slice(0, -s.length))) return true;
  }
  return false;
}

function isClean(text, words) {
  if (!words.size) return true;
  for (const leet of [false, true]) {
    for (const tok of tokens(String(text), leet)) if (matches(tok, words)) return false;
  }
  return true;
}

module.exports = { loadBlocklist, isClean };

// Place names from the seed: invented syllables (no real words), fixed per seed and place.
// Provinces are named from their coordinates, towns from their seat cell, so a town that
// exists on several difficulty settings (same seat) keeps its name on all of them.
import { mix32 } from "./config.js";

const ONSET = ["b", "d", "g", "h", "k", "l", "m", "n", "r", "s", "t", "v", "z", "sh", "kh", "q", "y", "f"];
const NUCLEUS = ["a", "a", "a", "e", "i", "i", "o", "u", "aa"];
const CODA = ["", "", "", "", "n", "r", "l", "m", "s", "k", "sh", "th"];
const HEAVY = /sh|kh|th|q/g;
const BLOCK = ["nazi", "shit", "kill", "rape", "sex", "ass", "fag", "nig", "cum", "tit", "fuk", "fuc", "dik", "kkk", "hitl", "jew", "god"];

// A tiny deterministic generator per (seed, a, b, salt).
function stream(seed, a, b, salt) {
  let s = mix32((seed >>> 0) ^ mix32((a | 0) * 0x27d4eb2d ^ mix32((b | 0) * 0x165667b1 ^ salt)));
  return () => (s = mix32((s + 0x9e3779b9) >>> 0));
}

const pick = (arr, r) => arr[r() % arr.length];

function syllable(r, last) {
  return pick(ONSET, r) + pick(NUCLEUS, r) + (last || r() % 3 === 0 ? pick(CODA, r) : "");
}

function word(r, syllables) {
  let w = "";
  for (let i = 0; i < syllables; i++) w += syllable(r, i === syllables - 1);
  return w;
}

function ok(name) {
  const low = name.toLowerCase().replace(/-/g, "");
  if ((low.match(HEAVY) || []).length > 1) return false;
  if (/([b-df-hj-np-z])\1/.test(low)) return false; // doubled consonant
  if (/[aeiou]{3}/.test(low) || /(ee|ii|oo|uu|ea|ei|ie|ou|uo|ua|au|ao|oa|io|iu|ui)/.test(low)) return false;
  if (/[^aeiou]{3}/.test(low.replace(/sh|kh|th/g, "S"))) return false; // no consonant pile-ups
  if (/yi|qu|q[eiou]/.test(low)) return false;
  if (/([b-df-hj-np-z]{1,2}[aeiou])\1/.test(low) || /(\w)[aeiou]\1[aeiou]/.test(low)) return false; // "didi", "riril", "zaza"
  if ((low.match(/aa/g) || []).length > 1) return false;
  if (/[^aeiou-]q|(sh|kh|th)[shktq]|[kgq][kgq]/.test(low)) return false; // harsh clusters
  if (low.length < 4 || low.length > 10) return false;
  return !BLOCK.some((b) => low.includes(b));
}

const cap = (w) => w[0].toUpperCase() + w.slice(1);

const cache = new Map();

function generate(seed, a, b, salt, shape) {
  const key = `${seed}:${a}:${b}:${salt}`;
  if (cache.has(key)) return cache.get(key);
  if (cache.size > 20000) cache.clear();
  const name = make(seed, a, b, salt, shape);
  cache.set(key, name);
  return name;
}

function make(seed, a, b, salt, shape) {
  const r = stream(seed, a, b, salt);
  for (let attempt = 0; attempt < 40; attempt++) {
    const name = shape(r);
    if (ok(name)) return name;
  }
  return shape(r); // practically never reached
}

/** Province name, e.g. "Tel-Vishar": a short part and a longer one. */
export function provinceTitle(seed, cx, cy) {
  return generate(seed, cx, cy, 0x51, (r) => `${cap(syllable(r, true))}-${cap(word(r, 2))}`);
}

const RELIC_KIND = { 6: "Shrine", 7: "Seal", 8: "Crown" };

/** Relic name from its cell and digit, e.g. "Seal of Dumarak" (6 Shrine, 7 Seal, 8 Crown). */
export function relicName(seed, gx, gy, digit) {
  return `${RELIC_KIND[digit] || "Stone"} of ${generate(seed, gx, gy, 0x3c, (r) => cap(word(r, 2 + (r() % 4 === 0 ? 1 : 0))))}`;
}

/** Town name from its seat cell, e.g. "Khan-Ra", "Moraveth": one word or a short pair. */
export function townName(seed, gx, gy) {
  return generate(seed, gx, gy, 0x7a, (r) => {
    const roll = r() % 10;
    if (roll < 2) return `${cap(syllable(r, true))}-${cap(syllable(r, false))}`;
    return cap(word(r, roll < 7 ? 2 : 3));
  });
}

/**
 * The age of a setting (see docs/LEGENDS.md, "The ages of the sand"): the density is the time
 * of day (Intermediate morning, Expert evening), the ramp the weather (gentle calm, steep storm).
 * Dawn is always the first age and Dusk the last; between them the order depends on distance.
 */
const AGES = {
  intermediate: { gentle: "Dawn", normal: "Morning", steep: "Morning Storm" },
  expert: { gentle: "Golden Hour", normal: "Evening", steep: "Dusk" }
};

/** ageName("expert", "steep") -> "Dusk"; density may also be the number (0.15625 / 0.20625). */
export function ageName(density, ramp) {
  const d = typeof density === "number" ? (density >= 0.2 ? "expert" : "intermediate") : density;
  return (AGES[d] && AGES[d][ramp]) || "";
}

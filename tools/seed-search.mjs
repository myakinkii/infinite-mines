#!/usr/bin/env node
// Seed search: finds seeds whose relics (cells showing the goal digit) lie close to the origin.
//
//   node tools/seed-search.mjs --goal 7 --count 7 --density expert --ramp normal --radius 96
//   node tools/seed-search.mjs --goal 8 --count 8 --ramp steep --from 0 --seeds 20000 --top 15
//   node tools/seed-search.mjs --goal 7 --count 7 --stable 1     (relics present on all six settings)
//
// It only asks the seed which cells are mines (no world is played), so thousands of seeds
// take seconds. Seeds are scanned in base-36 order from --from (a seed like "5XD", or a number).
// A seed's score is the distance (Chebyshev, cells) of its count-th nearest relic, so a lower
// score means the goal (hold --count relics) needs less land. Ties: more relics within --radius.
// Games are started at 0,0 (as with the start=0_0 URL parameter): the 3x3 around the origin is safe.
//
// Output: a table and, with --json, the top seeds as JSON (for challenge generators).
import { CONFIG, cellAddress, formatSeed } from "../src/config.js";
import { ChunkWorld } from "../src/world.js";
import { NEIGHBORS_8 } from "../src/grid.js";
import { relicName } from "../src/names.js";

const DENSITIES = { intermediate: 0.15625, expert: 0.20625 };
const RAMPS = Object.keys(CONFIG.DENSITY_RAMPS);

function args() {
  const a = { goal: 7, count: 7, density: "expert", ramp: "normal", radius: 96, from: "0", seeds: 5000, top: 10, stable: 0, json: 0 };
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i += 2) {
    const k = v[i].replace(/^--/, "");
    if (!(k in a)) throw new Error(`unknown option --${k}`);
    a[k] = typeof a[k] === "number" ? Number(v[i + 1]) : v[i + 1];
  }
  return a;
}

function relicsOf(seed, density, ramp, goal, R) {
  const w = new ChunkWorld(density, seed, CONFIG.DENSITY_RAMPS[ramp], "kingdom", "live");
  w.firstClick = { gx: 0, gy: 0 }; // as a game started at 0,0 (only the safe 3x3 matters here)
  const out = [];
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      if (w.mineAt(x, y)) continue;
      let n = 0;
      for (const [dx, dy] of NEIGHBORS_8) if (w.mineAt(x + dx, y + dy)) n++;
      if (n === goal) out.push({ x, y, d: Math.max(Math.abs(x), Math.abs(y)) });
    }
  }
  return out.sort((p, q) => p.d - q.d);
}

function main() {
  const a = args();
  const start = /^\d+$/.test(a.from) ? Number(a.from) : parseInt(a.from, 36);
  const R = a.radius;
  const scored = [];
  for (let s = start; s < start + a.seeds; s++) {
    let rel = relicsOf(s, DENSITIES[a.density], a.ramp, a.goal, R);
    if (a.stable) {
      // keep relics that are relics on every setting: the legend survives a harder replay
      const keys = (list) => new Set(list.map((r) => `${r.x},${r.y}`));
      for (const d of Object.keys(DENSITIES)) for (const r of RAMPS) {
        if (DENSITIES[d] === DENSITIES[a.density] && r === a.ramp) continue;
        const k = keys(relicsOf(s, DENSITIES[d], r, a.goal, R));
        rel = rel.filter((q) => k.has(`${q.x},${q.y}`));
      }
    }
    if (rel.length < a.count) continue;
    scored.push({ seed: formatSeed(s).replace(/^0+(?=.)/, ""), score: rel[a.count - 1].d, within: rel.length, relics: rel.slice(0, a.count) });
  }
  scored.sort((p, q) => p.score - q.score || q.within - p.within);
  const best = scored.slice(0, a.top);
  if (a.json) {
    console.log(JSON.stringify(best.map((b) => ({ ...b, relics: b.relics.map((r) => ({ at: cellAddress(r.x, r.y), d: r.d, name: relicName(parseInt(b.seed, 36), r.x, r.y, a.goal) })) })), null, 1));
    return;
  }
  console.log(`${a.density}/${a.ramp}, goal ${a.goal} ×${a.count}${a.stable ? " (on all six settings)" : ""}: ${scored.length} of ${a.seeds} seeds qualify within ${R} cells`);
  for (const b of best) {
    console.log(`${b.seed.padEnd(8)} ${a.count}th relic at ${String(b.score).padStart(3)} cells · ${b.within} within ${R} · nearest: ${b.relics.slice(0, 3).map((r) => `${cellAddress(r.x, r.y)} (${r.d})`).join(", ")}`);
  }
}

main();

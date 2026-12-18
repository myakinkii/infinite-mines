#!/usr/bin/env node
// Route map: plays a seed truth-driven and draws the way to one or more targets (SVG + JSON).
//
//   node tools/route-map.mjs --seed 5XD --density expert --ramp steep --to "Zir-Zi"
//   node tools/route-map.mjs --seed 5XD --density expert --ramp steep --goal 8 --to relics \
//        --radius 128 --strategy drop
//
// The simulated player is honest: it never peeks at mines. It deduces with the game's own
// solver (src/solver.js) everywhere, and when stuck it guesses the closed cell with the lowest
// local mine probability near the current target; the seed decides whether that cell opens or
// explodes. A hit is a known mine afterwards (the game goes on, as in Kingdom).
//
// Targets (--to, separated by ";", visited in that order):
//   a town name ("Zir-Zi"), a cell address ("N7E7 E10"), "x,y", or "relics" (every cell
//   showing --goal within --radius, nearest first).
// A town or cell is reached when it is open. A relic is reached when its province is
// cleared (that is what makes it count). An 8 (or any relic walled in by mines) is never
// proven by numbers: it is opened once its ring of mines is proven or it is the last unknown
// cell of its province, which is what a player does with a dowsing ping.
//
// Strategies: walk (extend the opened land towards the target) or drop (a blind click inside
// the target's province, then clear that province; land you already hold there is used).
//
// Scouting (--scout-for AGE, with --goal): learn the roads in a cheaper age for a legend in
// another one. For every relic of the target age (e.g. Dusk's crowns) the waypoint is the
// nearest town that stands on the same cell in both ages; the tool walks to those waypoints
// in the age you play (--density/--ramp) and draws the target age's relics as dashed stars,
// each tied to its waypoint. AGE is a name (Dusk, "Morning Storm") or density/ramp.
//
//   node tools/route-map.mjs --seed 5XD --density intermediate --ramp normal --scout-for Dusk --goal 8
import fs from "fs";
import { CONFIG, cellAddress, provinceName } from "../src/config.js";
import { ChunkWorld } from "../src/world.js";
import { Realm } from "../src/realm.js";
import { packCell, NEIGHBORS_8 } from "../src/grid.js";
import { solveProvince } from "../src/solver.js";
import { provinceTitle, townName, relicName, ageName } from "../src/names.js";

const AGE_SETTINGS = {};
for (const d of ["intermediate", "expert"]) for (const r of ["gentle", "normal", "steep"]) AGE_SETTINGS[ageName(d, r).toLowerCase()] = [d, r];

/** "Dusk", "morning storm", "expert/steep" -> [density, ramp]. */
function parseAge(text) {
  const t = text.trim().toLowerCase().replace(/[-_]+/g, " ");
  if (AGE_SETTINGS[t]) return AGE_SETTINGS[t];
  const [d, r] = t.split(/[/ ]+/);
  if (d in DENSITIES && r in CONFIG.DENSITY_RAMPS) return [d, r];
  throw new Error(`unknown age "${text}": one of ${Object.keys(AGE_SETTINGS).join(", ")}, or density/ramp`);
}

/** Town seats (packed cells) of every blank region within the square, on one world. */
function seatsOf(world, R) {
  const blank = (x, y) => !world.mineAt(x, y) && NEIGHBORS_8.every(([dx, dy]) => !world.mineAt(x + dx, y + dy));
  const seen = new Set();
  const seats = new Set();
  const probe = new Realm(world);
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
    const k = packCell(x, y);
    if (seen.has(k) || !blank(x, y)) continue;
    const region = [k];
    seen.add(k);
    for (let h = 0; h < region.length; h++) {
      for (const [dx, dy] of NEIGHBORS_8) {
        const nx = ux(region[h]) + dx, ny = uy(region[h]) + dy, nk = packCell(nx, ny);
        if (!seen.has(nk) && blank(nx, ny)) { seen.add(nk); region.push(nk); }
      }
    }
    if (region.length >= CONFIG.TOWN_MIN_BLANKS) for (const s of probe.regionSeats(region)) seats.add(s);
  }
  return seats;
}

const DENSITIES = { intermediate: 0.15625, expert: 0.20625 };
const ux = (k) => Math.round(k / 1048576);
const uy = (k) => k - ux(k) * 1048576;
const S = CONFIG.CHUNK_SIZE;

function args() {
  const a = { seed: "5XD", density: "expert", ramp: "steep", goal: 0, to: "", strategy: "walk", radius: 128, out: "", title: "", "max-guesses": 2000, "scout-for": "" };
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i += 2) {
    const k = v[i].replace(/^--/, "");
    if (!(k in a)) throw new Error(`unknown option --${k}`);
    a[k] = typeof a[k] === "number" ? Number(v[i + 1]) : v[i + 1];
  }
  if (!a.to && !a["scout-for"]) throw new Error('--to is required (a town name, "N7E7 E10", "x,y" or "relics"), or --scout-for AGE');
  if (a["scout-for"] && !a.goal) throw new Error("--scout-for needs --goal (6, 7 or 8): the relics of that age");
  if (!(a.density in DENSITIES)) throw new Error("--density intermediate|expert");
  if (!(a.ramp in CONFIG.DENSITY_RAMPS)) throw new Error("--ramp gentle|normal|steep");
  const slug = (a["scout-for"] ? `scout-for-${a["scout-for"]}` : a.to).replace(/[^0-9A-Za-z]+/g, "-").replace(/^-|-$/g, "");
  a.out = a.out || `route-${a.seed.toUpperCase()}-${a.density}-${a.ramp}-${slug}-${a.strategy}.svg`;
  return a;
}

/** "N7E7 E10" -> [x, y] (letters A–H are columns 1–8, AA–HH 9–16; rows 1–16). */
function parseAddress(text) {
  const m = /^\s*([NS])(\d+)([EW])(\d+)\s+([A-H])(\5?)(\d+)\s*$/i.exec(text);
  if (!m) return null;
  const cy = m[1].toUpperCase() === "N" ? -Number(m[2]) : Number(m[2]) - 1;
  const cx = m[3].toUpperCase() === "W" ? -Number(m[4]) : Number(m[4]) - 1;
  const lx = "ABCDEFGH".indexOf(m[5].toUpperCase()) + (m[6] ? 8 : 0);
  const ly = Number(m[7]) - 1;
  return [cx * S + lx, cy * S + ly];
}

const K = packCell;

function main() {
  const a = args();
  const seed = parseInt(a.seed, 36) >>> 0;
  const w = new ChunkWorld(DENSITIES[a.density], seed, CONFIG.DENSITY_RAMPS[a.ramp], "kingdom", "live");
  w.goal = a.goal;
  w.revealCell(0, 0);
  const realm = new Realm(w);
  const R = a.radius;
  const B = Math.ceil(R / S) + 2; // provinces considered: -B..B-1
  const inB = (cx, cy) => cx >= -B && cx < B && cy >= -B && cy < B;

  // ---- targets
  const isRelicCell = (x, y) => !w.mineAt(x, y) && NEIGHBORS_8.filter(([dx, dy]) => w.mineAt(x + dx, y + dy)).length === a.goal;
  let townSeats = null;
  const seatsByName = () => {
    if (townSeats) return townSeats;
    townSeats = new Map([...seatsOf(w, R)].map((k) => [townName(seed, ux(k), uy(k)).toLowerCase(), [ux(k), uy(k)]]));
    return townSeats;
  };
  const targets = [];
  const ghosts = []; // scouting: the target age's relics, each with its waypoint
  let scoutAge = "";
  if (a["scout-for"]) {
    const [td, tr] = parseAge(a["scout-for"]);
    scoutAge = ageName(td, tr);
    const tw = new ChunkWorld(DENSITIES[td], seed, CONFIG.DENSITY_RAMPS[tr], "kingdom", "live");
    tw.firstClick = { gx: 0, gy: 0 };
    const relicThere = (x, y) => !tw.mineAt(x, y) && NEIGHBORS_8.filter(([dx, dy]) => tw.mineAt(x + dx, y + dy)).length === a.goal;
    const reach = R + 2 * S; // a waypoint may lie a little beyond the radius
    const here = seatsOf(w, reach);
    const shared = [...seatsOf(tw, reach)].filter((k) => here.has(k)).sort((p, q) => p - q);
    const byWaypoint = new Map();
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      if (!relicThere(x, y)) continue;
      let best = null;
      for (const k of shared) {
        const d = Math.max(Math.abs(ux(k) - x), Math.abs(uy(k) - y));
        if (!best || d < best.d) best = { k, d };
      }
      if (!best) continue;
      ghosts.push({ x, y, name: relicName(seed, x, y, a.goal), at: cellAddress(x, y), wx: ux(best.k), wy: uy(best.k), d: best.d });
      if (!byWaypoint.has(best.k)) byWaypoint.set(best.k, []);
      byWaypoint.get(best.k).push(relicName(seed, x, y, a.goal));
    }
    const wps = [...byWaypoint.keys()].sort((p, q) => Math.hypot(ux(p), uy(p)) - Math.hypot(ux(q), uy(q)) || p - q);
    for (const k of wps) {
      const x = ux(k), y = uy(k);
      targets.push({ kind: "town", x, y, label: `${townName(seed, x, y)} · ${cellAddress(x, y)}`, legLabel: `${townName(seed, x, y)}, for the ${byWaypoint.get(k).join(" and the ")}` });
    }
  }
  for (const part of a.to.split(";").map((t) => t.trim()).filter(Boolean)) {
    if (part.toLowerCase() === "relics") {
      if (!a.goal) throw new Error("--to relics needs --goal (6, 7 or 8)");
      const found = [];
      for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (isRelicCell(x, y)) found.push([x, y]);
      found.sort((p, q) => Math.hypot(p[0], p[1]) - Math.hypot(q[0], q[1]));
      for (const [x, y] of found) targets.push({ kind: "relic", x, y, label: `${relicName(seed, x, y, a.goal)} · ${cellAddress(x, y)}` });
      continue;
    }
    let xy = parseAddress(part);
    if (!xy && /^-?\d+\s*,\s*-?\d+$/.test(part)) xy = part.split(",").map(Number);
    let kind = "cell", label = part;
    if (!xy) {
      xy = seatsByName().get(part.toLowerCase());
      if (!xy) throw new Error(`no town called "${part}" within ${R} cells on this setting`);
      kind = "town";
      label = `${townName(seed, xy[0], xy[1])} · ${cellAddress(xy[0], xy[1])}`;
    } else if (a.goal && isRelicCell(xy[0], xy[1])) {
      kind = "relic";
      label = `${relicName(seed, xy[0], xy[1], a.goal)} · ${cellAddress(xy[0], xy[1])}`;
    }
    if (w.mineAt(xy[0], xy[1])) throw new Error(`${part} is a mine on this setting`);
    targets.push({ kind, x: xy[0], y: xy[1], label });
  }

  // ---- the player
  const M = new Set(); // known mines: proven or exploded
  const view = { isOpen: (x, y) => w.isOpen(x, y), number: (x, y) => w.countAdjacentMines(x, y), isKnownMine: (x, y) => M.has(K(x, y)) };
  const closedUnknown = (x, y) => !w.isOpen(x, y) && !M.has(K(x, y));
  const touchesOpen = (x, y) => NEIGHBORS_8.some(([dx, dy]) => w.isOpen(x + dx, y + dy));
  const provCleared = (cx, cy) => { const c = w.chunks.get(`${cx},${cy}`); return !!c && c.safeLeft === 0; };
  let g = 0, nh = 0, leg = 0;
  const openedAt = new Map(); // cell -> [guesses so far, leg]
  const towns = [];
  const seenTowns = new Set();
  const hits = [];
  const stamp = () => {
    for (const ch of w.chunks.values()) for (let i = 0; i < S * S; i++) {
      if (!ch.revealed[i] || ch.mines[i]) continue;
      const k = K(ch.cx * S + (i % S), ch.cy * S + Math.floor(i / S));
      if (!openedAt.has(k)) openedAt.set(k, [g, leg]);
    }
    realm.update(w.drainRevealed());
    for (const t of realm.settlements()) if (!seenTowns.has(t.id)) {
      seenTowns.add(t.id);
      towns.push({ n: towns.length + 1, x: t.gx, y: t.gy, name: townName(seed, t.gx, t.gy), at: cellAddress(t.gx, t.gy), guesses: g, hits: nh, leg });
    }
  };
  const deduce = () => {
    let dirty = new Set();
    for (const ch of w.chunks.values()) if (inB(ch.cx, ch.cy)) dirty.add(`${ch.cx},${ch.cy}`);
    while (dirty.size) {
      const next = new Set();
      for (const key of dirty) {
        const [cx, cy] = key.split(",").map(Number);
        const { safe, mines } = solveProvince(view, cx, cy, S);
        let changed = false;
        for (const [x, y] of mines) if (!M.has(K(x, y))) { M.add(K(x, y)); changed = true; }
        for (const [x, y] of safe) if (!w.isOpen(x, y)) { w.revealCell(x, y); changed = true; }
        if (changed) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inB(cx + dx, cy + dy)) next.add(`${cx + dx},${cy + dy}`);
      }
      dirty = next;
    }
    stamp();
  };
  // Mine probability of a closed cell from the numbers around it (local enumeration, weighted
  // by the density there); a cell touching no number gets the density.
  const risk = (x, y) => {
    const p = w.densityAt(x, y);
    const nums = NEIGHBORS_8.map(([dx, dy]) => [x + dx, y + dy]).filter(([nx, ny]) => w.isOpen(nx, ny));
    if (!nums.length) return p;
    const U = [], idx = new Map();
    for (const [nx, ny] of nums) for (const [ex, ey] of NEIGHBORS_8) {
      const qx = nx + ex, qy = ny + ey, k = K(qx, qy);
      if (!idx.has(k) && closedUnknown(qx, qy)) { idx.set(k, U.length); U.push([qx, qy]); }
    }
    if (U.length > 18) return p;
    const cons = new Map();
    for (const [qx, qy] of U) for (const [ex, ey] of NEIGHBORS_8) {
      const nx = qx + ex, ny = qy + ey, k = K(nx, ny);
      if (cons.has(k) || !w.isOpen(nx, ny)) continue;
      let need = w.countAdjacentMines(nx, ny), out = 0;
      const inU = [];
      for (const [fx, fy] of NEIGHBORS_8) {
        const c = K(nx + fx, ny + fy);
        if (M.has(c)) need--;
        else if (idx.has(c)) inU.push(idx.get(c));
        else if (closedUnknown(nx + fx, ny + fy)) out++;
      }
      cons.set(k, { need, inU, out });
    }
    const C = [...cons.values()];
    const byVar = U.map(() => []);
    C.forEach((c, i) => c.inU.forEach((v) => byVar[v].push(i)));
    const val = new Int8Array(U.length).fill(-1);
    const target = idx.get(K(x, y));
    let wm = 0, wt = 0;
    const ok = (ci) => {
      const c = C[ci];
      let m = 0, free = c.out;
      for (const v of c.inU) { if (val[v] === 1) m++; else if (val[v] === -1) free++; }
      return m <= c.need && m + free >= c.need;
    };
    const rec = (i, weight) => {
      if (i === U.length) { wt += weight; if (val[target] === 1) wm += weight; return; }
      for (const b of [0, 1]) { val[i] = b; if (byVar[i].every(ok)) rec(i + 1, weight * (b ? p : 1 - p)); }
      val[i] = -1;
    };
    rec(0, 1);
    return wt ? wm / wt : p;
  };
  const frontier = () => {
    const out = [];
    for (const ch of w.chunks.values()) {
      if (!inB(ch.cx, ch.cy)) continue;
      for (let y = ch.cy * S; y < ch.cy * S + S; y++) for (let x = ch.cx * S; x < ch.cx * S + S; x++) if (closedUnknown(x, y) && touchesOpen(x, y)) out.push([x, y]);
    }
    return out;
  };
  const guess = (cands, t) => {
    const d = (c) => Math.max(Math.abs(c[0] - t.x), Math.abs(c[1] - t.y));
    const scored = cands.map((c) => [risk(c[0], c[1]), d(c), c]);
    scored.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const [x, y] = scored[0][2];
    g++;
    if (w.mineAt(x, y)) { nh++; M.add(K(x, y)); hits.push({ x, y, at: cellAddress(x, y), guess: g, leg }); }
    else w.revealCell(x, y);
    deduce();
  };

  deduce();
  const free = { cells: openedAt.size, towns: towns.length };
  const legs = [];
  for (const t of targets) {
    const g0 = g, h0 = nh;
    const tcx = Math.floor(t.x / S), tcy = Math.floor(t.y / S);
    let how = "";
    const done = () => (t.kind === "relic" ? provCleared(tcx, tcy) : w.isOpen(t.x, t.y));
    while (!done() && g < a["max-guesses"]) {
      const inProv = [];
      for (let y = tcy * S; y < tcy * S + S; y++) for (let x = tcx * S; x < tcx * S + S; x++) if (closedUnknown(x, y)) inProv.push([x, y]);
      if (t.kind === "relic" && !w.isOpen(t.x, t.y)) {
        const ring = NEIGHBORS_8.every(([dx, dy]) => M.has(K(t.x + dx, t.y + dy)));
        const last = inProv.length === 1;
        if (ring || last) {
          how = ring ? "its ring of mines is proven; ping and click" : "the last unknown cell of its province";
          w.revealCell(t.x, t.y);
          deduce();
          continue;
        }
      }
      const notT = ([x, y]) => !(t.kind === "relic" && x === t.x && y === t.y);
      const edge = inProv.filter(([x, y]) => notT([x, y]) && touchesOpen(x, y));
      // inside the target's province already: work its edge (a relic needs the whole province)
      if ((t.kind === "relic" || a.strategy === "drop") && edge.length) { guess(edge, t); continue; }
      if (a.strategy === "drop") {
        // nothing of ours in that province yet: a blind click there (the least dense cell)
        const blind = inProv.filter(notT).sort((p, q) => w.densityAt(p[0], p[1]) - w.densityAt(q[0], q[1]));
        guess([blind[0]], t);
        continue;
      }
      let cands = frontier();
      const d = (c) => Math.max(Math.abs(c[0] - t.x), Math.abs(c[1] - t.y));
      const dmin = Math.min(...cands.map(d));
      cands = cands.filter((c) => d(c) <= dmin + 3);
      guess(cands, t);
    }
    legs.push({ target: t.legLabel || t.label, kind: t.kind, guesses: g - g0, hits: nh - h0, reached: done(), found: how || undefined });
    leg++;
  }

  // ---- summary
  // The heartland: the biggest batch of towns founded at one moment on the first leg (the first
  // flood). Towns founded later are the ones on the way, and get labels.
  const batch = new Map();
  for (const t of towns) if (t.leg === 0) batch.set(t.guesses, (batch.get(t.guesses) || 0) + 1);
  const heartlandAt = [...batch].sort((p, q) => q[1] - p[1])[0]?.[0] ?? 0;
  const pname = (x, y) => `${provinceTitle(seed, Math.floor(x / S), Math.floor(y / S))} (${provinceName(Math.floor(x / S), Math.floor(y / S))})`;
  const openBreaches = new Map();
  for (const h of hits) {
    h.province = pname(h.x, h.y);
    h.open = !provCleared(Math.floor(h.x / S), Math.floor(h.y / S));
    if (h.open) openBreaches.set(h.province, (openBreaches.get(h.province) || 0) + 1);
  }
  const summary = {
    scoutFor: scoutAge || undefined,
    waypoints: ghosts.length
      ? ghosts.map((r) => ({ relic: r.name, at: r.at, waypoint: townName(seed, r.wx, r.wy), waypointAt: cellAddress(r.wx, r.wy), cellsApart: r.d }))
      : undefined,
    seed: a.seed.toUpperCase(), density: a.density, ramp: a.ramp, goal: a.goal, strategy: a.strategy,
    guesses: g, hits: nh, freeLand: free, legs,
    openBreaches: Object.fromEntries(openBreaches),
    towns: towns.filter((t) => t.guesses > heartlandAt).map(({ n, name, at, guesses, hits: h }) => ({ n, name, at, guesses, hits: h })),
    hitList: hits.map(({ at, guess: gi, province, open }) => ({ at, guess: gi, province, open })),
    svg: a.out
  };
  fs.writeFileSync(a.out, render(a, seed, w, targets, legs, openedAt, towns, hits, summary, heartlandAt, ghosts));
  console.log(JSON.stringify(summary, null, 1));
}

function render(a, seed, w, targets, legs, openedAt, towns, hits, sum, heartlandAt, ghosts = []) {
  // window: everything opened plus the targets, with a margin, snapped to provinces
  let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
  const grow = (x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  for (const k of openedAt.keys()) grow(ux(k), uy(k));
  for (const t of targets) grow(t.x, t.y);
  for (const r of ghosts) grow(r.x, r.y);
  x0 = Math.floor((x0 - 8) / S) * S; y0 = Math.floor((y0 - 8) / S) * S;
  x1 = Math.ceil((x1 + 9) / S) * S - 1; y1 = Math.ceil((y1 + 9) / S) * S - 1;
  const span = Math.max(x1 - x0, y1 - y0) + 1;
  const s = Math.max(3, Math.min(8, Math.floor(1200 / span)));
  const m = 30, top = 64;
  const W = (x1 - x0 + 1) * s + 2 * m;
  const Hm = (y1 - y0 + 1) * s;
  const legRows = Math.max(legs.length + (legs.length === 1 ? 4 : 0), ghosts.length ? 4 : 3);
  const H = top + Hm + 2 * m + 28 + legRows * 18;
  const X = (x) => m + (x - x0) * s;
  const Y = (y) => top + m + (y - y0) * s;
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const PAL = ["#2f81f7", "#a371f7", "#1f9d8a", "#d9480f", "#c2185b", "#8250df", "#bf8700", "#6e7781", "#0969da", "#cf222e"];
  const legColor = (i) => PAL[i % PAL.length];
  const BANDS = ["#f2d38a", "#e9b35f", "#df8f3c", "#c8692a"];
  const o = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Georgia, serif">`, `<rect width="${W}" height="${H}" fill="#f3e6c4"/>`];
  const title = a.title || (sum.scoutFor
    ? `${sum.seed} · the roads to learn at ${ageName(a.density, a.ramp)} for ${sum.scoutFor} · goal ${a.goal}`
    : `${sum.seed} · ${ageName(a.density, a.ramp)} (${a.density}/${a.ramp})${a.goal ? ` · goal ${a.goal}` : ""} — ${a.strategy === "drop" ? "dropping in" : "by land"} to ${targets.length === 1 ? targets[0].label : `${targets.length} targets`}`);
  o.push(`<text x="${m}" y="34" font-size="20" fill="#4a3520">${esc(title)}</text>`);
  o.push(`<text x="${m}" y="54" font-size="12" fill="#6b5235">Simulated honest player: deduction everywhere, likeliest-safe guesses. ${sum.guesses} guesses · ${sum.hits} hits. Town labels: name · guesses so far.</text>`);
  const sand = (d) => { const t = Math.min(1, Math.max(0, (d - 0.15) / 0.15)); const mix = (p, q) => Math.round(p + (q - p) * t); return `rgb(${mix(206, 150)},${mix(180, 108)},${mix(132, 70)})`; };
  for (let y = y0; y <= y1; y += 4) for (let x = x0; x <= x1; x += 4) o.push(`<rect x="${X(x)}" y="${Y(y)}" width="${4 * s + 0.3}" height="${4 * s + 0.3}" fill="${sand(w.densityAt(x + 2, y + 2))}"/>`);
  // opened land: free land pale, then tinted by the leg that opened it
  const paths = new Map();
  for (const [k, [gs, lg]] of openedAt) {
    const x = ux(k), y = uy(k);
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    // one target: shade by how many guesses that land took (4 bands); several: by leg
    const key = gs === 0 ? "free" : legs.length === 1 ? `band${Math.min(3, Math.floor((4 * (gs - 1)) / Math.max(1, sum.guesses)))}` : `leg${lg}`;
    paths.set(key, (paths.get(key) || "") + `M${X(x)} ${Y(y)}h${s}v${s}h${-s}z`);
  }
  for (const [key, d] of paths) {
    const fill = key === "free" ? "#fbf4e2" : key.startsWith("band") ? BANDS[Number(key.slice(4))] : legColor(Number(key.slice(3)));
    const alpha = key.startsWith("band") ? 0.55 : 0.22;
    o.push(key === "free" ? `<path d="${d}" fill="${fill}"/>` : `<path d="${d}" fill="#fbf4e2"/><path d="${d}" fill="${fill}" fill-opacity="${alpha}"/>`);
  }
  for (let cx = x0 / S; cx * S <= x1 + 1; cx++) o.push(`<line x1="${X(cx * S)}" y1="${Y(y0)}" x2="${X(cx * S)}" y2="${Y(y1 + 1)}" stroke="#7a5c3a" stroke-opacity=".3" stroke-width=".8"/>`);
  for (let cy = y0 / S; cy * S <= y1 + 1; cy++) o.push(`<line x1="${X(x0)}" y1="${Y(cy * S)}" x2="${X(x1 + 1)}" y2="${Y(cy * S)}" stroke="#7a5c3a" stroke-opacity=".3" stroke-width=".8"/>`);
  if (s >= 4) for (let cy = y0 / S; cy * S <= y1; cy++) for (let cx = x0 / S; cx * S <= x1; cx++) o.push(`<text x="${X(cx * S) + 2}" y="${Y(cy * S) + 3 + s * 1.2}" font-size="${Math.min(9, s * 1.6)}" fill="#5a4026" fill-opacity=".6" font-family="monospace">${provinceName(cx, cy)}</text>`);
  o.push(`<circle cx="${X(0.5)}" cy="${Y(0.5)}" r="6" fill="none" stroke="#4a3520" stroke-width="2"/><text x="${X(0) + 9}" y="${Y(0) + 4}" font-size="11" fill="#4a3520">0:0</text>`);
  for (const h of hits) {
    const cx = X(h.x + 0.5), cy = Y(h.y + 0.5);
    o.push(`<path d="M${cx - 3} ${cy - 3}l6 6M${cx + 3} ${cy - 3}l-6 6" stroke="#b42318" stroke-width="1.6"/>`);
    if (h.open) o.push(`<circle cx="${cx}" cy="${cy}" r="6.5" fill="none" stroke="#b42318" stroke-width="1.4"/>`);
  }
  const placed = [];
  const label = (text, px, py, size, color) => {
    const wd = text.length * size * 0.55, h = size * 1.1;
    for (const [dx, dy] of [[6, -4], [6, size + 2], [-wd - 6, -4], [-wd - 6, size + 2], [6, -size - 6], [6, 2 * size + 4]]) {
      const b = [px + dx, py + dy - h, px + dx + wd, py + dy];
      if (placed.some((q) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1])) continue;
      placed.push(b);
      o.push(`<text x="${(px + dx).toFixed(1)}" y="${(py + dy).toFixed(1)}" font-size="${size}" font-weight="bold" fill="${color}" stroke="#fbf4e2" stroke-width="3" paint-order="stroke">${esc(text)}</text>`);
      return;
    }
  };
  const star = (cx, cy, r) => { let p = ""; for (let i = 0; i < 10; i++) { const an = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; p += `${i ? "L" : "M"}${(cx + rr * Math.cos(an)).toFixed(1)} ${(cy + rr * Math.sin(an)).toFixed(1)}`; } return p + "Z"; };
  // scouting: the target age's relics (dashed), each tied to its waypoint
  for (const r of ghosts) {
    const cx = X(r.x + 0.5), cy = Y(r.y + 0.5);
    o.push(`<line x1="${X(r.wx + 0.5)}" y1="${Y(r.wy + 0.5)}" x2="${cx}" y2="${cy}" stroke="#6b4a10" stroke-width="1.2" stroke-dasharray="3 3" opacity="0.8"/>`);
    o.push(`<path d="${star(cx, cy, 10)}" fill="#e3b341" fill-opacity="0.25" stroke="#6b4a10" stroke-width="1.2" stroke-dasharray="2.5 2"/>`);
    label(`${r.name} (${sum.scoutFor}) · ${r.d} from ${townName(seed, r.wx, r.wy)}`, cx + 6, cy, 11, "#6b4a10");
  }
  targets.forEach((t, i) => {
    const cx = X(t.x + 0.5), cy = Y(t.y + 0.5);
    if (t.kind === "relic") o.push(`<path d="${star(cx, cy, 10)}" fill="#e3b341" stroke="#6b4a10"/>`);
    else o.push(`<circle cx="${cx}" cy="${cy}" r="9" fill="none" stroke="${legColor(i)}" stroke-width="2.5"/>`);
    label(`${targets.length > 1 ? `${i + 1} · ` : ""}${t.label}`, cx + 6, cy, 12, "#4a3520");
  });
  for (const t of towns) {
    const cx = X(t.x + 0.5), cy = Y(t.y + 0.5);
    const named = t.guesses > heartlandAt;
    o.push(`<circle cx="${cx}" cy="${cy}" r="${named ? 4.5 : 3}" fill="${named ? "#2f6f3a" : "#5f8f63"}" stroke="#fff" stroke-width="1"/>`);
    if (named) label(`${t.name} · ${t.guesses}`, cx, cy, 10.5, "#1f4d28");
  }
  let ly = top + Hm + 2 * m + 6;
  o.push(`<text x="${m}" y="${ly + 10}" font-size="12" font-weight="bold" fill="#4a3520">Legs — guesses · hits</text>`);
  if (legs.length === 1) {
    const G = sum.guesses;
    BANDS.forEach((c, i) => {
      const yy = ly + 46 + i * 18;
      const lo = Math.floor((i * G) / 4) + 1, hi = Math.floor(((i + 1) * G) / 4);
      o.push(`<rect x="${m}" y="${yy - 10}" width="12" height="12" fill="${c}" fill-opacity=".55"/><text x="${m + 18}" y="${yy}" font-size="12" fill="#4a3520">opened after guesses ${lo}–${hi}</text>`);
    });
  }
  legs.forEach((l, i) => {
    const yy = ly + 28 + i * 18;
    o.push(`<rect x="${m}" y="${yy - 10}" width="12" height="12" fill="${legColor(i)}" fill-opacity=".5"/><text x="${m + 18}" y="${yy}" font-size="12" fill="#4a3520">${esc(`${i + 1} · ${l.target}`)}</text><text x="${m + 340}" y="${yy}" font-size="12" fill="#6b5235">${l.guesses} · ${l.hits}${l.reached ? "" : " (not reached)"}</text>`);
  });
  const lx = m + 470;
  o.push(`<rect x="${lx - 2}" y="${ly + 18}" width="12" height="12" fill="#fbf4e2" stroke="#a88"/><text x="${lx + 16}" y="${ly + 28}" font-size="12" fill="#4a3520">opened before the first guess</text>`);
  o.push(`<path d="M${lx + 1} ${ly + 39}l6 6M${lx + 7} ${ly + 39}l-6 6" stroke="#b42318" stroke-width="1.6"/><text x="${lx + 16}" y="${ly + 46}" font-size="12" fill="#4a3520">hit (circled: its province is not cleared, the breach is open)</text>`);
  o.push(`<circle cx="${lx + 4}" cy="${ly + 60}" r="4.5" fill="#2f6f3a"/><text x="${lx + 16}" y="${ly + 64}" font-size="12" fill="#4a3520">town (named: founded after the heartland, · guesses so far)</text>`);
  if (ghosts.length) o.push(`<path d="${star(lx + 4, ly + 78, 7)}" fill="#e3b341" fill-opacity="0.25" stroke="#6b4a10" stroke-dasharray="2.5 2"/><text x="${lx + 16}" y="${ly + 82}" font-size="12" fill="#4a3520">relic at ${sum.scoutFor}, tied to its waypoint (a town on the same cell in both ages)</text>`);
  o.push("</svg>");
  return o.join("\n");
}

main();

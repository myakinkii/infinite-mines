#!/usr/bin/env node
// Legend map: renders a seed's land around the origin as a stylised desert (SVG).
//
//   node tools/legend-map.mjs --seed 5XD --density intermediate --ramp normal --goal 7 \
//        --radius 64 --title "The Sealed Crypts" --out docs/legends/5XD.svg
//
// Uses the game's own world and realm code: the area is opened completely (first click at
// the origin), so towns, roads and names are exactly the ones a game would produce there.
// Sand darkens with mine density, mines are rocks, blank regions are oases, roads are
// tracks. Ancient towns (present on all six difficulty settings) are gold and named;
// relics (cells showing the goal digit) are gold stars with their names, ringed when sealed
// (in a pocket too small for a town).
import fs from "fs";
import path from "path";
import { CONFIG, provinceName, cellAddress } from "../src/config.js";
import { ChunkWorld } from "../src/world.js";
import { Realm } from "../src/realm.js";
import { packCell, NEIGHBORS_8 } from "../src/grid.js";
import { provinceTitle, townName, relicName } from "../src/names.js";

const DENSITIES = { intermediate: 0.15625, expert: 0.20625 };

function args() {
  const a = { seed: "5XD", density: "intermediate", ramp: "normal", goal: 7, radius: 64, title: "", out: "", cell: 6 };
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i += 2) {
    const k = v[i].replace(/^--/, "");
    if (!(k in a)) throw new Error(`unknown option --${k}`);
    a[k] = typeof a[k] === "number" ? Number(v[i + 1]) : v[i + 1];
  }
  a.out = a.out || `docs/legends/${a.seed.toUpperCase()}-${a.density}-${a.ramp}.svg`;
  return a;
}

function makeWorld(seed, density, ramp, goal) {
  const w = new ChunkWorld(DENSITIES[density], seed, CONFIG.DENSITY_RAMPS[ramp], "kingdom", "live");
  w.goal = goal;
  w.revealCell(0, 0); // the first click fixes the safe zone, as in a game started at 0,0
  return w;
}

// Town seats of blank regions within the square, on one setting (towns come from regions).
function seatsFor(seed, density, ramp, R) {
  const w = makeWorld(seed, density, ramp, 0);
  const realm = new Realm(w);
  const blank = (x, y) => !w.mineAt(x, y) && NEIGHBORS_8.every(([dx, dy]) => !w.mineAt(x + dx, y + dy));
  const seen = new Set();
  const seats = new Set();
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      const k = packCell(x, y);
      if (seen.has(k) || !blank(x, y)) continue;
      const region = [k];
      seen.add(k);
      for (let h = 0; h < region.length; h++) {
        const cx = Math.round(region[h] / 1048576);
        const cy = region[h] - cx * 1048576;
        for (const [dx, dy] of NEIGHBORS_8) {
          const nk = packCell(cx + dx, cy + dy);
          if (!seen.has(nk) && blank(cx + dx, cy + dy)) {
            seen.add(nk);
            region.push(nk);
          }
        }
      }
      if (region.length >= CONFIG.TOWN_MIN_BLANKS) for (const s of realm.regionSeats(region)) seats.add(s);
    }
  }
  return seats;
}

function main() {
  const a = args();
  const seed = parseInt(a.seed, 36);
  const R = a.radius;
  const s = a.cell;

  // Open the whole square like a player would, letting the realm found towns and roads.
  const w = makeWorld(seed, a.density, a.ramp, a.goal);
  const realm = new Realm(w);
  realm.update(w.drainRevealed());
  let n = 0;
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      if (w.mineAt(x, y) || w.getCellState(x, y).revealed) continue;
      w.revealCell(x, y);
      if (++n % 300 === 0) realm.update(w.drainRevealed());
    }
  }
  realm.update(w.drainRevealed());

  const ancient = (() => {
    const sets = [];
    for (const d of Object.keys(DENSITIES)) for (const r of ["gentle", "normal", "steep"]) sets.push(seatsFor(seed, d, r, R));
    return new Set([...sets[0]].filter((k) => sets.every((set) => set.has(k))));
  })();

  const inside = (x, y) => Math.abs(x) <= R && Math.abs(y) <= R;
  // Labels: placed greedily (above, below, right, left of the point, then further out),
  // avoiding earlier labels; drawn as a halo layer under a text layer.
  const placed = [];
  const labels = { town: [], relic: [] };
  const place = (kind, text, px, py, size, gap) => {
    const w2 = text.length * size * 0.56;
    const h = size * 1.1;
    const tries = [];
    for (const k of [1, 1.9, 2.8]) tries.push([0, -gap * k], [0, gap * k + h * 0.6], [gap * k + w2 / 2, h * 0.35], [-gap * k - w2 / 2, h * 0.35]);
    for (const [dx, dy] of tries) {
      const x = px + dx;
      const y = py + dy;
      const box = [x - w2 / 2, y - h, x + w2 / 2, y];
      if (placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      placed.push(box);
      labels[kind].push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}">${esc(text)}</text>`);
      return;
    }
    labels[kind].push(`<text x="${px.toFixed(1)}" y="${(py - gap).toFixed(1)}">${esc(text)}</text>`);
  };
  const margin = 28;
  const size = (2 * R + 1) * s;
  const W = size + 2 * margin;
  const H = size + 2 * margin + 46;
  const X = (gx) => margin + (gx + R) * s;
  const Y = (gy) => margin + 40 + (gy + R) * s;
  const out = [];
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");

  // Sand that darkens towards rocky ground as the minefield thickens.
  const sand = (d) => {
    const t = Math.min(1, Math.max(0, (d - 0.15) / 0.15));
    const mix = (p, q) => Math.round(p + (q - p) * t);
    return `rgb(${mix(236, 176)},${mix(214, 132)},${mix(165, 86)})`;
  };
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#f3e6c4"/>`);
  for (let y = -R; y <= R; y += 4) {
    for (let x = -R; x <= R; x += 4) {
      out.push(`<rect x="${X(x)}" y="${Y(y)}" width="${4 * s + 0.5}" height="${4 * s + 0.5}" fill="${sand(w.densityAt(x + 2, y + 2))}"/>`);
    }
  }
  // Oases: blank cells, deeper green inside larger regions.
  const oasis = [];
  const rocks = [];
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      if (w.mineAt(x, y)) {
        const j = ((x * 73856093) ^ (y * 19349663)) >>> 0;
        rocks.push(`<circle cx="${X(x) + s / 2 + ((j % 5) - 2) * 0.3}" cy="${Y(y) + s / 2 + (((j >> 3) % 5) - 2) * 0.3}" r="${(s * (0.24 + (j % 7) * 0.02)).toFixed(2)}"/>`);
      } else if (w.countAdjacentMines(x, y) === 0) {
        oasis.push(`<rect x="${X(x)}" y="${Y(y)}" width="${s + 0.4}" height="${s + 0.4}"/>`);
      }
    }
  }
  out.push(`<g fill="#5fae8c" opacity="0.85">${oasis.join("")}</g>`);
  out.push(`<g fill="#6b4a2b" opacity="0.5">${rocks.join("")}</g>`);

  // Province grid and names.
  const C = CONFIG.CHUNK_SIZE;
  const grid = [];
  const names = [];
  for (let cy = Math.floor(-R / C); cy <= Math.floor(R / C); cy++) {
    for (let cx = Math.floor(-R / C); cx <= Math.floor(R / C); cx++) {
      const x0 = Math.max(cx * C, -R);
      const y0 = Math.max(cy * C, -R);
      if (x0 > R || y0 > R) continue;
      grid.push(`<rect x="${X(x0)}" y="${Y(y0)}" width="${(Math.min(cx * C + C - 1, R) - x0 + 1) * s}" height="${(Math.min(cy * C + C - 1, R) - y0 + 1) * s}"/>`);
      if (cx * C >= -R && cy * C >= -R) {
        names.push(`<text x="${X(cx * C) + 3}" y="${Y(cy * C) + 9}">${esc(provinceTitle(seed, cx, cy))} · ${provinceName(cx, cy)}</text>`);
      }
    }
  }
  out.push(`<g fill="none" stroke="#7a5a35" stroke-opacity="0.25" stroke-dasharray="3 4">${grid.join("")}</g>`);
  out.push(`<g font-family="Georgia, serif" font-size="8" fill="#5b3a1a" fill-opacity="0.6" letter-spacing="0.5">${names.join("")}</g>`);

  // Roads: smoothed tracks between town seats.
  const roads = [];
  for (const e of realm.edges.values()) {
    if (!e.xs.every((x, i) => inside(x, e.ys[i]))) continue;
    const px = e.xs.map((x) => X(x) + s / 2);
    const py = e.ys.map((y) => Y(y) + s / 2);
    let d = `M${px[0]} ${py[0]}`;
    for (let i = 1; i < px.length - 1; i++) d += ` Q${px[i]} ${py[i]} ${(px[i] + px[i + 1]) / 2} ${(py[i] + py[i + 1]) / 2}`;
    d += ` L${px.at(-1)} ${py.at(-1)}`;
    roads.push(`<path d="${d}"/>`);
  }
  out.push(`<g fill="none" stroke="#8a5a2b" stroke-width="${s * 0.32}" stroke-linecap="round" stroke-dasharray="${s * 0.9} ${s * 0.5}" opacity="0.8">${roads.join("")}</g>`);

  // Towns: dots; ancient towns gold and named.
  const towns = [];
  const townLabels = [];
  for (const t of realm.settlements()) {
    if (!inside(t.gx, t.gy)) continue;
    const old = ancient.has(packCell(t.gx, t.gy));
    const cx = X(t.gx) + s / 2;
    const cy = Y(t.gy) + s / 2;
    towns.push(old
      ? `<circle cx="${cx}" cy="${cy}" r="${s * 0.95}" fill="#f6d36b" stroke="#6b3f10" stroke-width="1.4"/>`
      : `<circle cx="${cx}" cy="${cy}" r="${s * 0.6}" fill="#fff4dc" stroke="#6b3f10" stroke-width="1"/>`);
    if (old) townLabels.push([townName(seed, t.gx, t.gy), cx, cy]);
  }
  out.push(towns.join(""));

  // Relics: gold stars, named; sealed ones (no town can reach them) ringed.
  const relics = [];
  const relicLabels = [];
  const star = (cx, cy, r) => {
    const p = [];
    for (let i = 0; i < 8; i++) {
      const rr = i % 2 ? r * 0.42 : r;
      const an = (Math.PI / 4) * i - Math.PI / 2;
      p.push(`${(cx + Math.cos(an) * rr).toFixed(1)},${(cy + Math.sin(an) * rr).toFixed(1)}`);
    }
    return p.join(" ");
  };
  const list = [];
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      if (w.mineAt(x, y) || w.countAdjacentMines(x, y) !== a.goal) continue;
      const cl = realm.get(realm.idAt(x, y));
      const sealed = !cl || !cl.owner;
      const cx = X(x) + s / 2;
      const cy = Y(y) + s / 2;
      if (sealed) relics.push(`<circle cx="${cx}" cy="${cy}" r="${s * 1.8}" fill="none" stroke="#4a2a0c" stroke-width="1.2" stroke-dasharray="2 2"/>`);
      relics.push(`<polygon points="${star(cx, cy, s * 1.5)}" fill="#ffcf3f" stroke="#7a4a00" stroke-width="1"/>`);
      const name = relicName(seed, x, y, a.goal);
      relicLabels.push([name, cx, cy]);
      list.push({ name, at: cellAddress(x, y), sealed, r: Math.hypot(x + 0.5, y + 0.5) });
    }
  }
  out.push(relics.join(""));
  // Relic labels first (they matter most), then ancient towns.
  for (const [name, cx, cy] of relicLabels) place("relic", name, cx, cy, 10, s * 2);
  for (const [name, cx, cy] of townLabels) place("town", name, cx, cy, 9, s * 1.6);
  const layer = (kind, font, fill, halo) =>
    `<g font-family="Georgia, serif" ${font} text-anchor="middle" fill="none" stroke="${halo}" stroke-width="3" stroke-linejoin="round">${labels[kind].join("")}</g>` +
    `<g font-family="Georgia, serif" ${font} text-anchor="middle" fill="${fill}">${labels[kind].join("")}</g>`;
  out.push(layer("town", 'font-size="9" font-weight="bold"', "#4a2a0c", "#f3e6c4"));
  out.push(layer("relic", 'font-size="10" font-style="italic" font-weight="bold"', "#5a3300", "#fff3cf"));

  // Origin compass.
  const ox = X(0) + s / 2;
  const oy = Y(0) + s / 2;
  out.push(`<g stroke="#4a2a0c" stroke-width="1.2" fill="#4a2a0c"><circle cx="${ox}" cy="${oy}" r="${s * 1.6}" fill="none"/><path d="M${ox} ${oy - s * 2.6} L${ox + s * 0.6} ${oy} L${ox} ${oy + s * 2.6} L${ox - s * 0.6} ${oy} Z" fill-opacity="0.8"/><text x="${ox}" y="${oy - s * 3}" font-family="Georgia, serif" font-size="9" text-anchor="middle" stroke="none">N</text></g>`);

  // Title and key.
  const title = a.title || `Seed ${a.seed.toUpperCase()}`;
  out.push(`<text x="${margin}" y="26" font-family="Georgia, serif" font-size="20" font-weight="bold" fill="#3a2208">${esc(title)}</text>`);
  out.push(`<text x="${W - margin}" y="26" font-family="Georgia, serif" font-size="11" fill="#5b3a1a" text-anchor="end">seed ${esc(a.seed.toUpperCase())} · ${a.density}/${a.ramp} · start 0,0 · ${list.length} relic${list.length === 1 ? "" : "s"} of ${a.goal}</text>`);
  const key = `<g font-family="Georgia, serif" font-size="10" fill="#4a2a0c">` +
    `<rect x="${margin}" y="${H - 22}" width="10" height="10" fill="#5fae8c"/><text x="${margin + 14}" y="${H - 13}">oasis</text>` +
    `<circle cx="${margin + 66}" cy="${H - 17}" r="4" fill="#fff4dc" stroke="#6b3f10"/><text x="${margin + 74}" y="${H - 13}">town</text>` +
    `<circle cx="${margin + 120}" cy="${H - 17}" r="5" fill="#f6d36b" stroke="#6b3f10"/><text x="${margin + 129}" y="${H - 13}">ancient town (every difficulty)</text>` +
    `<polygon points="${star(margin + 300, H - 17, 6)}" fill="#ffcf3f" stroke="#7a4a00"/><text x="${margin + 310}" y="${H - 13}">relic</text>` +
    `<circle cx="${margin + 356}" cy="${H - 17}" r="6" fill="none" stroke="#4a2a0c" stroke-dasharray="2 2"/><text x="${margin + 366}" y="${H - 13}">sealed</text>` +
    `<line x1="${margin + 412}" y1="${H - 17}" x2="${margin + 436}" y2="${H - 17}" stroke="#8a5a2b" stroke-width="2" stroke-dasharray="5 3"/><text x="${margin + 440}" y="${H - 13}">road</text></g>`;
  out.push(key);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H + 4}" viewBox="0 0 ${W} ${H + 4}">\n${out.join("\n")}\n</svg>\n`;
  fs.mkdirSync(path.dirname(a.out), { recursive: true });
  fs.writeFileSync(a.out, svg);
  list.sort((p, q) => p.r - q.r);
  console.log(`${a.out}: ${realm.settlements().length} towns (${ancient.size} ancient in the area), ${realm.edges.size} roads, ${list.length} relics`);
  for (const r of list) console.log(`  ${r.name.padEnd(22)} ${r.at.padEnd(11)} ~${Math.round(r.r)} cells${r.sealed ? "  (sealed)" : ""}`);
}

main();

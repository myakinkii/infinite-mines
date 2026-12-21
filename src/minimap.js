// Province map: one tile per province (16x16 chunk) — how much is cleared, solved or not,
// lairs, towns, relics, names — plus the main view's rectangle. The view has its own camera
// (centre in cells, tile size in px), so the same component can live in a corner panel
// (desktop) or a full-screen sheet with drag and pinch (phones).
import { CONFIG, provinceName } from "./config.js";
import { T, rgba } from "./theme.js";
import { provinceTitle } from "./names.js";

/**
 * Per-province facts from the world and realm. Map key: "cx,cy". `memories`: remembered towns
 * (journal of echoes) that stand in this age and have not come back yet, as [gx, gy] pairs.
 */
export function summarizeProvinces(world, realm, memories = []) {
  const out = new Map();
  const get = (cx, cy) => {
    const key = `${cx},${cy}`;
    let p = out.get(key);
    if (!p) {
      p = { cx, cy, cleared: 0, solved: false, visited: false, lair: false, player: 0, enemy: 0, playerUnits: 0, enemyUnits: 0, relics: 0, held: 0, memories: [] };
      out.set(key, p);
    }
    return p;
  };
  const area = CONFIG.CHUNK_SIZE * CONFIG.CHUNK_SIZE;
  for (const ch of world.chunks.values()) {
    const safe = area - ch.mineCount;
    const opened = safe - ch.safeLeft;
    if (opened <= 0 && !ch.hits) continue; // generated around the opened land, never entered
    const p = get(ch.cx, ch.cy);
    p.visited = true;
    p.cleared = safe > 0 ? opened / safe : 1;
    p.solved = ch.disabled;
  }
  const size = CONFIG.CHUNK_SIZE;
  for (const c of world.activeLairs()) get(Math.floor(c.gx / size), Math.floor(c.gy / size)).lair = true;
  if (realm) {
    for (const t of realm.settlements()) {
      const p = get(t.cx, t.cy);
      if (t.owner === "player") {
        p.player++;
        p.playerUnits += t.units;
      } else if (t.owner === "enemy") {
        p.enemy++;
        p.enemyUnits += t.units;
      }
    }
  }
  for (const [gx, gy] of memories) get(Math.floor(gx / size), Math.floor(gy / size)).memories.push(gx, gy);
  for (const r of world.relics) {
    const p = get(Math.floor(r.gx / size), Math.floor(r.gy / size));
    p.relics++;
    if (world.relicHeld(r)) p.held++;
  }
  return out;
}

// 1093 -> "1.1k", 25400 -> "25k".
const short = (n) => (n < 1000 ? String(n) : n < 10000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);

export class ProvinceMap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.centerX = 0; // map centre, in cells
    this.centerY = 0;
    this.tile = 26; // px per province
    this.width = 0;
    this.height = 0;
    this.hover = null; // { cx, cy } under the pointer
  }

  resize(width, height) {
    const dpr = window.devicePixelRatio || 1;
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // Text that fits a width: shrink down to 8px, then shorten with an ellipsis.
  // Text with a dark halo, readable on any fill.
  haloText(text, x, y, color) {
    const { ctx } = this;
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgba("halo", 0.85);
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  fitText(text, x, y, maxW, px, color) {
    const { ctx } = this;
    const font = (n) => `600 ${n}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    let n = px;
    ctx.font = font(n);
    while (n > 8 && ctx.measureText(text).width > maxW) ctx.font = font(--n);
    let t = text;
    while (t.length > 2 && ctx.measureText(t).width > maxW) t = t.slice(0, -2) + "…";
    this.haloText(t, x, y, color);
  }

  /** Map pixel -> province. */
  provinceAt(px, py) {
    const size = CONFIG.CHUNK_SIZE;
    const gx = this.centerX + ((px - this.width / 2) / this.tile) * size;
    const gy = this.centerY + ((py - this.height / 2) / this.tile) * size;
    return { cx: Math.floor(gx / size), cy: Math.floor(gy / size), gx, gy };
  }

  /**
   * view: { camX, camY, viewW, viewH } — the main view's centre and size in cells.
   * seed names the provinces; summary comes from summarizeProvinces().
   */
  draw(summary, seed, view) {
    const { ctx, width, height, tile } = this;
    const size = CONFIG.CHUNK_SIZE;
    const toX = (gx) => width / 2 + ((gx - this.centerX) / size) * tile;
    const toY = (gy) => height / 2 + ((gy - this.centerY) / size) * tile;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = rgba("halo", 0.92);
    ctx.fillRect(0, 0, width, height);

    const cx0 = Math.floor((this.centerX - (width / 2 / tile) * size) / size) - 1;
    const cx1 = Math.floor((this.centerX + (width / 2 / tile) * size) / size) + 1;
    const cy0 = Math.floor((this.centerY - (height / 2 / tile) * size) / size) - 1;
    const cy1 = Math.floor((this.centerY + (height / 2 / tile) * size) / size) + 1;
    const gap = tile >= 18 ? 1.5 : 0.75;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const p = summary.get(`${cx},${cy}`);
        const x = toX(cx * size) + gap;
        const y = toY(cy * size) + gap;
        const w = tile - 2 * gap;
        // Unknown land: a faint outline only.
        if (!p || !p.visited) {
          ctx.strokeStyle = rgba("muted", 0.12);
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, y + 0.5, w - 1, w - 1);
          if (!p) continue;
        } else {
          // Explored: base, then the cleared share as a fill from the bottom.
          ctx.fillStyle = rgba("mapCell", 0.9);
          ctx.fillRect(x, y, w, w);
          ctx.fillStyle = p.solved ? rgba("good", 0.55) : rgba("mapOpen", 0.35);
          const h = w * (p.solved ? 1 : p.cleared);
          ctx.fillRect(x, y + w - h, w, h);
        }
        // Who holds it: the frame goes to the side with more units there; a bar along the
        // bottom splits the province's forces (yours green, the enemy's amber).
        const pu = p.playerUnits;
        const eu = p.enemyUnits;
        if (p.player || p.enemy) {
          ctx.strokeStyle = eu > pu ? T.owner.enemy : T.owner.player;
          ctx.lineWidth = tile >= 18 ? 2 : 1;
          ctx.strokeRect(x + 1, y + 1, w - 2, w - 2);
        }
        if (pu + eu > 0) {
          const bh = Math.max(2, Math.round(tile * 0.1));
          const gw = (w * pu) / (pu + eu);
          ctx.fillStyle = T.owner.player;
          ctx.fillRect(x, y + w - bh, gw, bh);
          ctx.fillStyle = T.owner.enemy;
          ctx.fillRect(x + gw, y + w - bh, w - gw, bh);
        }
        // Echoes: a ☾ on each seat, where it stands.
        if (p.memories.length) {
          if (!p.visited) {
            ctx.strokeStyle = rgba("text", 0.28); // unexplored, but remembered
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, y + 0.5, w - 1, w - 1);
          }
          ctx.font = `700 ${Math.max(10, Math.floor(tile * 0.2))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          for (let i = 0; i < p.memories.length; i += 2) this.haloText("☾", toX(p.memories[i] + 0.5), toY(p.memories[i + 1] + 0.5), T.text);
        }
        // Lair: red frame and skull.
        if (p.lair) {
          ctx.strokeStyle = T.danger;
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 0.5, y + 0.5, w - 1, w - 1);
        }
        const icons = [];
        if (p.lair) icons.push(["☠", T.lair]);
        if (p.relics) icons.push([`${p.held === p.relics ? "★" : "☆"}${p.relics > 1 ? p.relics : ""}`, T.ping]);
        const big = tile >= 44 && p.visited;
        if (tile >= 22 && icons.length) {
          ctx.font = `700 ${Math.max(9, Math.floor(tile * (big ? 0.24 : 0.32)))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          icons.forEach(([t, c], i) => this.haloText(t, x + w / 2 + (i - (icons.length - 1) / 2) * tile * 0.34, y + (big ? tile * 0.4 : w / 2), c));
        } else if (icons.length) {
          ctx.fillStyle = p.lair ? T.lair : T.ping;
          ctx.fillRect(x + w / 2 - 1.5, y + w / 2 - 1.5, 3, 3);
        }
        if (big) {
          // Four lines: name · icons · forces (yours · enemy's) · code.
          this.fitText(provinceTitle(seed, cx, cy), x + w / 2, y + tile * 0.17, w - 4, Math.max(9, Math.floor(tile * 0.18)), rgba("text", 0.92));
          if (pu + eu > 0) {
            ctx.font = `800 ${Math.max(9, Math.floor(tile * 0.19))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
            const yy = y + tile * 0.63;
            if (pu && eu) {
              this.haloText(short(pu), x + w * 0.28, yy, T.owner.player);
              this.haloText("·", x + w / 2, yy, rgba("text", 0.7));
              this.haloText(short(eu), x + w * 0.72, yy, T.owner.enemy);
            } else {
              this.haloText(short(pu || eu), x + w / 2, yy, pu ? T.owner.player : T.owner.enemy);
            }
          }
          ctx.font = `600 ${Math.max(8, Math.floor(tile * 0.14))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          this.haloText(provinceName(cx, cy), x + w / 2, y + tile * 0.82, rgba("muted", 0.95));
        }
      }
    }

    // Origin and the main view's rectangle.
    ctx.fillStyle = T.text;
    ctx.beginPath();
    ctx.arc(toX(0.5), toY(0.5), Math.max(1.5, tile * 0.06), 0, Math.PI * 2);
    ctx.fill();
    if (view) {
      ctx.strokeStyle = rgba("text", 0.9);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(toX(view.camX - view.viewW / 2), toY(view.camY - view.viewH / 2), (view.viewW / size) * tile, (view.viewH / size) * tile);
    }
    // Hover outline.
    if (this.hover) {
      ctx.strokeStyle = T.ink;
      ctx.lineWidth = 1;
      ctx.strokeRect(toX(this.hover.cx * size) + 0.5, toY(this.hover.cy * size) + 0.5, tile - 1, tile - 1);
    }
  }
}

/** One line about a province for tooltips, e.g. "Shi-Bida (S4E1) · 82% cleared · ☠ lair · ★ 2/4 relics". */
export function describeProvince(p, seed, cx, cy) {
  const parts = [`${provinceTitle(seed, cx, cy)} (${provinceName(cx, cy)})`];
  if (!p || !p.visited) parts.push("unexplored");
  else parts.push(p.solved ? "cleared" : `${Math.floor(p.cleared * 100)}% cleared`);
  if (p && p.lair) parts.push("☠ breach");
  const towns = (n) => `${n} town${n === 1 ? "" : "s"}`;
  if (p && p.player) parts.push(`yours ${p.playerUnits} in ${towns(p.player)}`);
  if (p && p.enemy) parts.push(`Sandborn ${p.enemyUnits} in ${towns(p.enemy)}`);
  if (p && p.relics) parts.push(`★ ${p.held}/${p.relics} relic${p.relics === 1 ? "" : "s"} held`);
  const m = p ? p.memories.length / 2 : 0;
  if (m) parts.push(`☾ ${m} echo${m === 1 ? "" : "es"}`);
  return parts.join(" · ");
}

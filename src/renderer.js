// BoardRenderer: draws the board, towns, roads, borders, relics, dowsing cones and popups.
import { CONFIG, provinceName } from "./config.js";
import { provinceTitle, townName, relicName } from "./names.js";
import { T, rgba } from "./theme.js";

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgbToHex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mixHex = (a, b, t) => {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return rgbToHex(ca.map((v, i) => v + (cb[i] - v) * t));
};

// Colours derived from the theme (density ramp, pocket tints, defused-mine ink), rebuilt
// whenever the theme changes. Read them through pal() at draw time.
const DENSITY_LUT_SIZE = 64;
const derived = { version: -1, lut: [], pocketFills: [], defused: null };
function pal() {
  if (derived.version === T.version) return derived;
  const stops = T.densityTint;
  derived.lut = Array.from({ length: DENSITY_LUT_SIZE }, (_, i) => {
    const t = Math.pow(i / (DENSITY_LUT_SIZE - 1), CONFIG.DENSITY_TINT_GAMMA) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(t));
    return mixHex(stops[k], stops[k + 1], t - k);
  });
  derived.pocketFills = T.pockets.map((c) => mixHex(T.openBase, c, CONFIG.POCKET_TINT_ALPHA));
  derived.defused = { clean: { ink: T.good }, tainted: { ink: T.warn } }; // yours / clean, enemy's / tainted
  derived.version = T.version;
  return derived;
}

/**
 * Handles Canvas 2D rendering, camera projection, and swipe trajectory trails.
 */
class BoardRenderer {
  constructor(canvas, world, realm) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;
    this.realm = realm;
    this.showClusters = false;
    this.showRoads = true;
    this.selected = null; // selected settlement id

    this.width = 0;
    this.height = 0;
    this.camX = 0;
    this.camY = 0;
    this.zoom = 1;
    this.showSeams = false;
    this.heartStatus = null; // (cx, cy) -> "open" | "clean" | "tainted", installed by the app

    this.hoverCell = null;
    this.trail = [];
    this.motion = 0; // see moving()
    this.stale = true; // something new to draw (a popup, a trail point): GameApp.loop draws it
    this.popups = []; // floating "+N" texts: { gx, gy, text, t }
    this.grounds = new Map(); // town id -> { key, cells: packed[] }: the town's own cells (townGround)
    this.echoes = []; // [gx, gy] seats of echoes that stir: tap to call (GameApp.refreshEchoes)
  }

  resize() {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  screenToWorld(sx, sy) {
    const tilePx = CONFIG.BASE_TILE * this.zoom;
    return {
      gx: Math.floor((sx - this.width / 2) / tilePx + this.camX),
      gy: Math.floor((sy - this.height / 2) / tilePx + this.camY)
    };
  }

  // quiet: small and dim, for routine events (towns collecting, upkeep) that
  // should not pull the eye away from sweeping.
  addPopup(gx, gy, text, quiet = false) {
    this.popups.push({ gx, gy, text, quiet, t: performance.now() });
    this.stale = true;
  }

  renderPopups(now, tilePx) {
    const { ctx, popups, camX, camY, width, height } = this;
    while (popups.length > 0 && now - popups[0].t > CONFIG.POPUP_TTL) popups.shift();
    if (popups.length) this.moving(2);
    if (popups.length === 0) return;
    ctx.save();
    const loud = `800 ${Math.max(12, Math.floor(tilePx * 0.5))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const soft = `700 ${Math.max(9, Math.floor(tilePx * 0.32))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const p of popups) {
      const life = (now - p.t) / CONFIG.POPUP_TTL;
      const x = (p.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (p.gy + 0.5 - camY) * tilePx + height / 2 - life * tilePx * (p.quiet ? 0.6 : 1.2);
      ctx.font = p.quiet ? soft : loud;
      ctx.globalAlpha = (1 - life * life) * (p.quiet ? 0.5 : 1);
      ctx.lineWidth = p.quiet ? 2 : 3;
      ctx.strokeStyle = rgba("halo", 0.9);
      ctx.strokeText(p.text, x, y);
      ctx.fillStyle = p.text === "+0" || p.text === "−1" ? T.muted : p.text.endsWith("☠") ? T.warnText : T.goodText;
      ctx.fillText(p.text, x, y);
    }
    ctx.restore();
  }

  addTrailPoint(x, y) {
    this.trail.push({ x, y, t: performance.now() });
    this.stale = true;
  }

  // What moved in the last frame (see GameApp.loop): 0 nothing, 1 a slow pulse (breaches, echoes),
  // 2 something fast (popups, the swipe trail, dowsing cones, the solver's marching ants).
  moving(level) {
    if (level > this.motion) this.motion = level;
  }

  render(now) {
    const { ctx, width, height, camX, camY, zoom, world } = this;
    this.motion = 0;
    ctx.clearRect(0, 0, width, height);

    const tilePx = CONFIG.BASE_TILE * zoom;
    const halfCols = Math.ceil(width / (2 * tilePx)) + 1;
    const halfRows = Math.ceil(height / (2 * tilePx)) + 1;

    const minGx = Math.floor(camX - halfCols);
    const maxGx = Math.ceil(camX + halfCols);
    const minGy = Math.floor(camY - halfRows);
    const maxGy = Math.ceil(camY + halfRows);

    ctx.font = `700 ${Math.max(10, Math.floor(tilePx * 0.52))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Density ramp normalisation: 0 at the starting density, 1 at the cap.
    const dStart = world.density;
    const dSpan = Math.max(1e-6, Math.max(dStart, CONFIG.DENSITY_MAX) - dStart);
    // Numbers and mine dots are drawn after roads so roads never cover them.
    const glyphs = [];
    const lairs = []; // active lair centres (live rules), drawn as pulsing halos on top

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const sx = (gx - camX) * tilePx + width / 2;
        const sy = (gy - camY) * tilePx + height / 2;
        const pad = Math.max(1, tilePx * 0.045);
        const size = tilePx - pad * 2;

        const state = world.getCellState(gx, gy);
        const isHovered = this.hoverCell && this.hoverCell.gx === gx && this.hoverCell.gy === gy;

        if (state.revealed) {
          let fill = T.openBase;
          if (state.exploded) {
            fill = T.exploded;
          } else if (this.showClusters && world.mode === "kingdom") {
            const cluster = this.realm.clusters.get(this.realm.idAt(gx, gy));
            if (cluster && cluster.color >= 0) fill = pal().pocketFills[cluster.color];
          }
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.12));
          ctx.fill();
          if (state.exploded && world.isActiveLair(gx, gy)) lairs.push(sx + tilePx / 2, sy + tilePx / 2);

          if (state.mine) {
            glyphs.push(0, sx + tilePx / 2, sy + tilePx / 2);
          } else {
            // Harvested numbers stay as faint digits (still needed for sweeping across seams).
            const adj = world.countAdjacentMines(gx, gy);
            if (adj > 0) glyphs.push(state.claimed ? adj + 100 : adj, sx + tilePx / 2, sy + tilePx / 2);
          }
        } else if (state.mine && state.claimed && !state.exploded) {
          // Claimed mine: stays a raised (closed-looking) tile with a faint dot, so it
          // still reads as a mine and the numbers around it still add up.
          const t = Math.min(1, Math.max(0, (world.densityAt(gx, gy) - dStart) / dSpan));
          ctx.fillStyle = pal().lut[Math.round(t * (DENSITY_LUT_SIZE - 1))];
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.14));
          ctx.fill();
          glyphs.push(-4, sx + tilePx / 2, sy + tilePx / 2);
        } else if (state.disabled || state.known) {
          // Known / defused mine: a closed tile with a thin ring (green = yours, amber = enemy's).
          // Kept subtle so towns claiming nearby do not pull the eye while sweeping.
          const t = Math.min(1, Math.max(0, (world.densityAt(gx, gy) - dStart) / dSpan));
          const tint = pal().lut[Math.round(t * (DENSITY_LUT_SIZE - 1))];
          ctx.fillStyle = tint;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.14));
          ctx.fill();
          glyphs.push(state.clean ? -1 : -2, sx + tilePx / 2, sy + tilePx / 2);
        } else {
          const t = Math.min(1, Math.max(0, (world.densityAt(gx, gy) - dStart) / dSpan));
          const tint = pal().lut[Math.round(t * (DENSITY_LUT_SIZE - 1))];
          ctx.fillStyle = isHovered ? mixHex(tint, T.highlight, 0.12) : tint;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.14));
          ctx.fill();

          ctx.strokeStyle = isHovered ? T.highlight : rgba("ink", 0.06);
          ctx.lineWidth = isHovered ? 1.5 : 1;
          ctx.stroke();
        }

        if (this.showSeams) {
          const lx = ((gx % CONFIG.CHUNK_SIZE) + CONFIG.CHUNK_SIZE) % CONFIG.CHUNK_SIZE;
          const ly = ((gy % CONFIG.CHUNK_SIZE) + CONFIG.CHUNK_SIZE) % CONFIG.CHUNK_SIZE;
          ctx.strokeStyle = rgba("accent", 0.35);
          ctx.lineWidth = 1;
          if (lx === 0) {
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx, sy + tilePx);
            ctx.stroke();
          }
          if (ly === 0) {
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + tilePx, sy);
            ctx.stroke();
          }
        }
      }
    }

    const kingdom = world.mode === "kingdom";
    if (this.showSeams) this.renderProvinceLabels(minGx, maxGx, minGy, maxGy, tilePx);
    if (kingdom) this.renderTownGrounds(minGx, maxGx, minGy, maxGy, tilePx);
    if (kingdom && this.showRoads) this.renderRoads(minGx, maxGx, minGy, maxGy, tilePx);
    if (kingdom || (this.assistTarget && this.assistTarget()) || (this.marked && this.marked().size)) this.renderChunkBorders(minGx, maxGx, minGy, maxGy, tilePx);

    for (let i = 0; i < glyphs.length; i += 3) {
      const kind = glyphs[i];
      if (kind === -1 || kind === -2) {
        // Defused mine: hollow ring with a small core (green clean, amber tainted).
        const look = kind === -1 ? pal().defused.clean : pal().defused.tainted;
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = look.ink;
        ctx.lineWidth = Math.max(1, tilePx * 0.05);
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], tilePx * 0.18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (kind === -4) {
        ctx.fillStyle = rgba("muted", 0.35);
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], Math.max(1.5, tilePx * 0.11), 0, Math.PI * 2);
        ctx.fill();
      } else if (kind > 100) {
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = T.numbers[kind - 100] || T.text;
        ctx.fillText(String(kind - 100), glyphs[i + 1], glyphs[i + 2] + 1);
        ctx.globalAlpha = 1;
      } else if (kind === 0) {
        ctx.fillStyle = T.ink;
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], tilePx * 0.24, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = T.numbers[kind] || T.text;
        ctx.fillText(String(kind), glyphs[i + 1], glyphs[i + 2] + 1);
      }
    }

    if (kingdom) this.renderVertices(minGx, maxGx, minGy, maxGy, tilePx);
    if (world.relics.length) this.renderRelics(minGx, maxGx, minGy, maxGy, tilePx);
    if (this.echoes.length) this.renderEchoes(minGx, maxGx, minGy, maxGy, tilePx, now);
    if (world.charges && world.charges.size) this.renderCharges(minGx, maxGx, minGy, maxGy, tilePx, now);
    const exp = this.assistTarget && this.assistTarget();
    if (exp && exp.target) this.renderFlag(exp.target, tilePx);
    if (world.pings.length) this.renderPings(tilePx, now);
    if (lairs.length) {
      this.moving(1);
      // Active lairs: pulsing amber halo until their chunk is cleared.
      const pulse = 0.5 + 0.5 * Math.sin(now / 260);
      ctx.save();
      ctx.strokeStyle = rgba("warnText", 0.5 + 0.45 * pulse);
      ctx.lineWidth = Math.max(2, tilePx * 0.1);
      for (let i = 0; i < lairs.length; i += 2) {
        ctx.beginPath();
        ctx.arc(lairs[i], lairs[i + 1], tilePx * (0.62 + 0.12 * pulse), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    // Lair labels go on top of everything on the board so they stay readable.
    if (kingdom) this.renderChunkBorders(minGx, maxGx, minGy, maxGy, tilePx, true);
    this.renderPopups(now, tilePx);
    this.renderTrail(now);
  }

  /**
   * Meaningful chunk borders (independent of the Seams debug view):
   *  - the 4 heartland chunks, outlined in their status colour (green / amber / grey dashed);
   *  - red: a chunk that must be cleared — active lairs (live rules) or a hit that is
   *    festering (chunk rules) — labelled with the safe cells still to open.
   */
  renderChunkBorders(minGx, maxGx, minGy, maxGy, tilePx, labelsOnly = false) {
    const { ctx, camX, camY, width, height, world } = this;
    const size = CONFIG.CHUNK_SIZE;
    const toX = (gx) => (gx - camX) * tilePx + width / 2;
    const toY = (gy) => (gy - camY) * tilePx + height / 2;
    const outline = (cx, cy, inset, color, lineWidth, dash) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.roundRect(
        toX(cx * size) + inset,
        toY(cy * size) + inset,
        size * tilePx - 2 * inset,
        size * tilePx - 2 * inset,
        Math.max(4, tilePx * 0.4)
      );
      ctx.stroke();
    };
    const w = Math.max(1, Math.min(1.75, tilePx * 0.05));
    ctx.save();

    if (this.heartStatus && !labelsOnly && world.mode === "kingdom") {
      for (const [cx, cy] of CONFIG.HEARTLAND) {
        const st = this.heartStatus(cx, cy);
        const color =
          st === "clean" ? rgba("good", 0.38) : st === "tainted" ? rgba("warn", 0.5) : rgba("muted", 0.28);
        outline(cx, cy, 3, color, w, st === "open" ? [6, 6] : []);
      }
    }

    const assist = this.assistTarget && this.assistTarget();
    const marks = this.marked ? [...this.marked().values()] : [];
    if (assist) marks.push(assist);
    if (marks.length && !labelsOnly) {
      this.moving(2);
      ctx.lineDashOffset = -performance.now() / 60; // marching ants while solvers work
      for (const m of marks) outline(m.cx, m.cy, 2, rgba("accent", m.waiting ? 0.4 : 0.7), w + 0.5, [5, 5]);
      ctx.lineDashOffset = 0;
    }

    const cx0 = Math.floor(minGx / size);
    const cx1 = Math.floor(maxGx / size);
    const cy0 = Math.floor(minGy / size);
    const cy1 = Math.floor(maxGy / size);
    ctx.font = `600 ${Math.max(10, Math.floor(tilePx * 0.32))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        if (!this.mustClear(cx, cy)) continue;
        const chunk = world.chunks.get(`${cx},${cy}`);
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 400);
        this.moving(1);
        if (!labelsOnly) outline(cx, cy, 1, rgba("danger", 0.35 + 0.2 * pulse), w, []);
        if (labelsOnly && tilePx >= 10) {
          const label = `☠ ${provinceTitle(this.world.seed, cx, cy)} · ${chunk.safeLeft} left`;
          const x = toX(cx * size) + 8;
          const y = toY(cy * size) + 6;
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = rgba("halo", 0.88); // solid enough to read over numbers
          ctx.beginPath();
          ctx.roundRect(x - 4, y - 2, tw + 8, Math.max(13, tilePx * 0.32) + 4, 5);
          ctx.fill();
          ctx.fillStyle = rgba("lair", 0.85);
          ctx.fillText(label, x, y);
        }
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // A province that must be cleared: active lairs (live rules) or a festering hit (chunk rules).
  mustClear(cx, cy) {
    const { world } = this;
    if (world.mode !== "kingdom") return false;
    const chunk = world.chunks.get(`${cx},${cy}`);
    if (!chunk || chunk.disabled) return false;
    return world.rules === "live" ? chunk.craters.some((c) => !c.pacified) : chunk.tainted;
  }

  // Seams view: each province's name in its top-left corner (lair provinces carry it in their red label).
  renderProvinceLabels(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    const size = CONFIG.CHUNK_SIZE;
    ctx.save();
    ctx.font = `600 ${Math.max(10, Math.floor(tilePx * 0.34))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = rgba("accent", 0.6);
    for (let cy = Math.floor(minGy / size); cy <= Math.floor(maxGy / size); cy++) {
      for (let cx = Math.floor(minGx / size); cx <= Math.floor(maxGx / size); cx++) {
        if (this.mustClear(cx, cy)) continue;
        ctx.fillText(`${provinceTitle(this.world.seed, cx, cy)} · ${provinceName(cx, cy)}`, (cx * size - camX) * tilePx + width / 2 + 4, (cy * size - camY) * tilePx + height / 2 + 3);
      }
    }
    ctx.restore();
  }

  // Relics (goal digits opened): thin dotted gold ring, denser and brighter while held.
  // Dowsing cones: a soft gold compass sector (22.5°) from each ping spot, fading with distance.
  // Cones fade out after a few seconds: remembering them is the player's job.
  renderPings(tilePx, now) {
    const { ctx, camX, camY, width, height, world } = this;
    const reach = CONFIG.PING_RADIUS * tilePx;
    const half = Math.PI / 16;
    ctx.save();
    for (const p of world.pings) {
      const age = now - p.born;
      const fade = age < CONFIG.PING_SHOW_MS ? 1 : 1 - (age - CONFIG.PING_SHOW_MS) / CONFIG.PING_FADE_MS;
      if (!(fade > 0)) continue;
      this.moving(2);
      ctx.globalAlpha = fade;
      const x = (p.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (p.gy + 0.5 - camY) * tilePx + height / 2;
      const a = (p.sector * Math.PI) / 8;
      const g = ctx.createRadialGradient(x, y, tilePx * 0.5, x, y, reach);
      g.addColorStop(0, rgba("gold", 0.16));
      g.addColorStop(0.35, rgba("gold", 0.07));
      g.addColorStop(1, rgba("gold", 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, reach, a - half, a + half);
      ctx.closePath();
      ctx.fill();
      // Edges, faint and dotted, so overlapping cones stay readable.
      ctx.strokeStyle = rgba("gold", 0.28);
      ctx.lineWidth = Math.max(1, tilePx * 0.03);
      ctx.setLineDash([Math.max(2, tilePx * 0.1), Math.max(4, tilePx * 0.25)]);
      for (const e of [a - half, a + half]) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(e) * reach * 0.6, y + Math.sin(e) * reach * 0.6);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      // The spot itself: a small gold diamond.
      const r = tilePx * 0.22;
      ctx.fillStyle = rgba("gold", 0.85);
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // Echoes that stir: a slow pale-moonlight glow and a ☾ on the hidden seat, until called.
  renderEchoes(minGx, maxGx, minGy, maxGy, tilePx, now) {
    const { ctx, camX, camY, width, height } = this;
    const breath = 0.5 + 0.5 * Math.sin(now / 650);
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${Math.max(9, Math.floor(tilePx * 0.62))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    for (const [gx, gy] of this.echoes) {
      if (gx < minGx - 1 || gx > maxGx + 1 || gy < minGy - 1 || gy > maxGy + 1) continue;
      this.moving(1);
      const x = (gx + 0.5 - camX) * tilePx + width / 2;
      const y = (gy + 0.5 - camY) * tilePx + height / 2;
      const r = tilePx * (1.05 + 0.25 * breath);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba("echo", 0.75));
      g.addColorStop(0.45, rgba("echo", 0.3));
      g.addColorStop(1, rgba("echo", 0));
      ctx.globalAlpha = 0.65 + 0.35 * breath;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.55 + 0.35 * breath;
      ctx.strokeStyle = T.echoInk;
      ctx.lineWidth = Math.max(1, tilePx * 0.05);
      ctx.beginPath();
      ctx.arc(x, y, tilePx * 0.46, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = T.echoInk;
      ctx.fillText("☾", x, y + tilePx * 0.02);
    }
    ctx.restore();
  }

  // Calm held in the 6s, 7s and 8s of restored provinces: a slow accent ring behind the number,
  // brighter for a bigger charge. Tap one to spend it (GameApp.spendCalm).
  renderCharges(minGx, maxGx, minGy, maxGy, tilePx, now) {
    const { ctx, camX, camY, width, height, world } = this;
    const breath = 0.5 + 0.5 * Math.sin(now / 900);
    ctx.save();
    ctx.strokeStyle = T.accent;
    for (const [k, value] of world.charges) {
      const gx = Math.round(k / 1048576);
      const gy = k - gx * 1048576;
      if (gx < minGx || gx > maxGx || gy < minGy || gy > maxGy) continue;
      this.moving(1);
      const x = (gx + 0.5 - camX) * tilePx + width / 2;
      const y = (gy + 0.5 - camY) * tilePx + height / 2;
      const strength = value >= 64 ? 1 : value >= 8 ? 0.8 : 0.6;
      ctx.globalAlpha = strength * (0.45 + 0.45 * breath);
      ctx.lineWidth = Math.max(1.5, tilePx * (value >= 64 ? 0.12 : 0.08));
      ctx.beginPath();
      ctx.arc(x, y, tilePx * 0.44, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // An expedition's target: a flag on the cell the kin are digging towards.
  renderFlag(t, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    const x = (t.gx + 0.5 - camX) * tilePx + width / 2;
    const y = (t.gy + 0.5 - camY) * tilePx + height / 2;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${Math.max(12, Math.floor(tilePx * 0.8))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.lineWidth = Math.max(2, tilePx * 0.12);
    ctx.strokeStyle = T.halo;
    ctx.strokeText("⚑", x, y);
    ctx.fillStyle = T.accent;
    ctx.fillText("⚑", x, y);
    ctx.restore();
  }

  renderRelics(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height, world } = this;
    ctx.save();
    ctx.lineWidth = Math.max(1, tilePx * 0.035);
    ctx.lineCap = "round";
    const dot = Math.max(0.5, tilePx * 0.01);
    for (const r of world.relics) {
      if (r.gx < minGx || r.gx > maxGx || r.gy < minGy || r.gy > maxGy) continue;
      const held = world.relicHeld(r);
      // Thin dotted ring: brighter and denser while held, faint and sparse while not.
      ctx.strokeStyle = held ? rgba("gold", 0.85) : rgba("gold", 0.4);
      ctx.setLineDash(held ? [dot, Math.max(2, tilePx * 0.08)] : [dot, Math.max(3, tilePx * 0.16)]);
      ctx.beginPath();
      ctx.arc((r.gx + 0.5 - camX) * tilePx + width / 2, (r.gy + 0.5 - camY) * tilePx + height / 2, tilePx * 0.44, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // Names: the hovered relic, or all of them when zoomed in.
    const hc = this.hoverCell;
    ctx.font = `600 ${Math.max(10, Math.floor(tilePx * 0.32))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.lineJoin = "round";
    for (const r of world.relics) {
      if (r.gx < minGx || r.gx > maxGx || r.gy < minGy || r.gy > maxGy) continue;
      if (!(tilePx >= 30 || (hc && hc.gx === r.gx && hc.gy === r.gy))) continue;
      const name = relicName(world.seed, r.gx, r.gy, world.goal);
      const x = (r.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (r.gy + 0.5 - camY) * tilePx + height / 2 - tilePx * 0.5;
      ctx.strokeStyle = rgba("halo", 0.85);
      ctx.lineWidth = 3;
      ctx.strokeText(name, x, y);
      ctx.fillStyle = world.relicHeld(r) ? T.gold : rgba("gold", 0.7);
      ctx.fillText(name, x, y);
    }
    ctx.restore();
  }

  // Roads as smoothed polylines through cell centres (quadratic curves via midpoints).
  renderRoads(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    const toX = (gx) => (gx + 0.5 - camX) * tilePx + width / 2;
    const toY = (gy) => (gy + 0.5 - camY) * tilePx + height / 2;
    ctx.save();
    ctx.beginPath();
    for (const e of this.realm.edges.values()) {
      if (e.maxX < minGx || e.minX > maxGx || e.maxY < minGy || e.minY > maxGy) continue;
      const { xs, ys } = e;
      ctx.moveTo(toX(xs[0]), toY(ys[0]));
      for (let i = 1; i < xs.length - 1; i++) {
        const mx = (toX(xs[i]) + toX(xs[i + 1])) / 2;
        const my = (toY(ys[i]) + toY(ys[i + 1])) / 2;
        ctx.quadraticCurveTo(toX(xs[i]), toY(ys[i]), mx, my);
      }
      ctx.lineTo(toX(xs[xs.length - 1]), toY(ys[ys.length - 1]));
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = rgba("shadow", 0.45); // casing
    ctx.lineWidth = Math.max(3, tilePx * 0.3);
    ctx.stroke();
    ctx.strokeStyle = T.road;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = Math.max(1.5, tilePx * 0.16);
    ctx.stroke();
    ctx.restore();
  }

  // A town's own ground: the blank cells of its zone nearest its seat (walking from it), one per
  // TOWN_GROUND_BLANKS blanks; the rest of its land is the outskirts. Denser ages have smaller
  // pockets, so the same town takes less ground there. Cached until its zone changes.
  townGround(v) {
    const key = `${v.gx},${v.gy}|${v.size}|${v.blanks}`;
    const hit = this.grounds.get(v.id);
    if (hit && hit.key === key) return hit.cells;
    const { world, realm } = this;
    const want = Math.max(1, Math.min(CONFIG.TOWN_GROUND_MAX, Math.round(v.blanks / CONFIG.TOWN_GROUND_BLANKS)));
    const pack = (x, y) => x * 1048576 + y;
    const cells = [pack(v.gx, v.gy)];
    const seen = new Set(cells);
    for (let h = 0; h < cells.length && cells.length < want; h++) {
      const x = Math.round(cells[h] / 1048576);
      const y = cells[h] - x * 1048576;
      // nearest first: edges before corners, so the ground stays round
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        const k = pack(nx, ny);
        if (seen.has(k)) continue;
        seen.add(k);
        if (realm.idAt(nx, ny) !== v.id || !world.getCellState(nx, ny).revealed || world.countAdjacentMines(nx, ny) !== 0) continue;
        cells.push(k);
        if (cells.length >= want) break;
      }
    }
    this.grounds.set(v.id, { key, cells });
    return cells;
  }

  // Town ground: a soft glow around the seat, as wide as the town's own ground (townGround), in
  // its owner's colour. No edge at all: anything square on the cell grid reads as a closed tile
  // to a minesweeper eye.
  renderTownGrounds(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height, realm } = this;
    const reach = CONFIG.TOWN_GROUND_MAX;
    ctx.save();
    for (const v of realm.settlements()) {
      if (v.gx < minGx - reach || v.gx > maxGx + reach || v.gy < minGy - reach || v.gy > maxGy + reach) continue;
      const color = T.owner[v.owner];
      const strong = v.owner === "neutral" ? 0.55 : 1;
      const [cr, cg, cb] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
      const at = (a) => `rgba(${cr}, ${cg}, ${cb}, ${(a * strong).toFixed(3)})`;
      const x = (v.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (v.gy + 0.5 - camY) * tilePx + height / 2;
      const r = tilePx * (0.9 + 0.75 * Math.sqrt(this.townGround(v).length));
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, at(0.3));
      g.addColorStop(0.6, at(0.13));
      g.addColorStop(1, at(0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Settlements: owner-coloured badge with the garrison size; selection highlights its roads.
  renderVertices(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height, realm } = this;
    const toX = (gx) => (gx + 0.5 - camX) * tilePx + width / 2;
    const toY = (gy) => (gy + 0.5 - camY) * tilePx + height / 2;
    const sel = this.selected !== null ? realm.get(this.selected) : null;
    // The selection's road neighbours (of its own side) are highlighted with it.
    const targets = sel ? new Set(realm.neighbors(sel.id).filter((id) => realm.get(id).owner === sel.owner)) : null;
    const r = Math.max(5, tilePx * 0.42);

    // Hovering an enemy settlement previews what your neighbouring towns' halves would do.
    let threat = null;
    if (this.hoverCell) {
      const id = realm.settlementAt(this.hoverCell.gx, this.hoverCell.gy);
      if (id !== undefined && realm.get(id).owner === "enemy") threat = realm.get(id);
    }
    const helpers = threat ? realm.supporters(threat.id) : [];
    const force = helpers.reduce((n, v) => n + Math.floor(v.units / 2), 0);

    const strokeRoads = (centre, ids, color) => {
      ctx.beginPath();
      for (const key of realm.incident.get(centre.id)) {
        const e = realm.edges.get(key);
        const other = e.a === centre.id ? e.b : e.a;
        if (!ids.has(other)) continue;
        ctx.moveTo(toX(e.xs[0]), toY(e.ys[0]));
        for (let i = 1; i < e.xs.length; i++) ctx.lineTo(toX(e.xs[i]), toY(e.ys[i]));
      }
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, tilePx * 0.1);
      ctx.stroke();
    };

    ctx.save();
    if (sel) strokeRoads(sel, targets, rgba("select", 0.7));
    if (threat && helpers.length) {
      strokeRoads(threat, new Set(helpers.map((v) => v.id)), force > threat.units ? rgba("good", 0.8) : rgba("lair", 0.8));
    }

    ctx.font = `800 ${Math.max(9, Math.floor(r * 1.05))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const v of realm.settlements()) {
      if (v.gx < minGx - 1 || v.gx > maxGx + 1 || v.gy < minGy - 1 || v.gy > maxGy + 1) continue;
      const x = toX(v.gx);
      const y = toY(v.gy);
      ctx.fillStyle = T.owner[v.owner];
      ctx.strokeStyle = T.halo;
      ctx.lineWidth = Math.max(1.5, tilePx * 0.07);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (v.owner === "neutral" && this.world.isTainted(v.cx, v.cy)) {
        // Festering: undecided, but its chunk was hit.
        ctx.strokeStyle = T.owner.enemy;
        ctx.lineWidth = Math.max(1.5, tilePx * 0.09);
        ctx.beginPath();
        ctx.arc(x, y, r - ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      const helping = threat && helpers.includes(v);
      if ((sel && (v.id === sel.id || targets.has(v.id))) || helping) {
        ctx.strokeStyle = sel && v.id === sel.id ? T.ink : helping ? T.good : T.select;
        ctx.lineWidth = Math.max(1.5, tilePx * 0.08);
        ctx.setLineDash(sel && v.id === sel.id ? [] : [4, 3]);
        ctx.beginPath();
        ctx.arc(x, y, r + Math.max(2, tilePx * 0.12), 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (tilePx >= 14) {
        ctx.fillStyle = T.halo;
        ctx.fillText(String(v.units), x, y + 1);
      }
    }

    // Town names: the selected / hovered / threatened town always, every town when zoomed in.
    const hovered = this.hoverCell ? realm.settlementAt(this.hoverCell.gx, this.hoverCell.gy) : undefined;
    const named = (v) => tilePx >= 30 || (sel && v.id === sel.id) || v.id === hovered || (threat && v.id === threat.id);
    ctx.font = `600 ${Math.max(10, Math.floor(tilePx * 0.32))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    for (const v of realm.settlements()) {
      if (v.gx < minGx - 1 || v.gx > maxGx + 1 || v.gy < minGy - 1 || v.gy > maxGy + 1 || !named(v)) continue;
      const name = townName(this.world.seed, v.gx, v.gy);
      const x = toX(v.gx);
      const y = toY(v.gy) + r + Math.max(2, tilePx * 0.08);
      ctx.strokeStyle = rgba("halo", 0.85);
      ctx.lineWidth = 3;
      ctx.strokeText(name, x, y);
      ctx.fillStyle = (sel && v.id === sel.id) || v.id === hovered ? T.ink : rgba("text", 0.8);
      ctx.fillText(name, x, y);
    }
    ctx.textBaseline = "middle";

    if (threat) {
      const win = force > threat.units;
      const label = helpers.length ? `⚔ ${force} vs ${threat.units}` : "no road-connected garrison";
      const x = toX(threat.gx);
      const y = toY(threat.gy) - r - Math.max(10, tilePx * 0.45);
      ctx.font = `700 ${Math.max(11, Math.floor(tilePx * 0.4))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const w = ctx.measureText(label).width + 12;
      const h = Math.max(16, tilePx * 0.55);
      ctx.fillStyle = rgba("halo", 0.9);
      ctx.strokeStyle = !helpers.length ? T.muted : win ? T.good : T.danger;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = !helpers.length ? T.muted : win ? T.goodText : T.badText;
      ctx.fillText(label, x, y + 1);
    }
    ctx.restore();
  }

  renderTrail(now) {
    const { ctx, trail } = this;
    while (trail.length > 0 && now - trail[0].t > CONFIG.TRAIL_TTL) {
      trail.shift();
    }
    if (trail.length) this.moving(2);
    if (trail.length < 2) return;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (let i = 1; i < trail.length; i++) {
      const p0 = trail[i - 1];
      const p1 = trail[i];
      const life = 1 - (now - p1.t) / CONFIG.TRAIL_TTL;
      if (life <= 0) continue;

      ctx.strokeStyle = rgba("accent", life * 0.85);
      ctx.shadowColor = rgba("accent", 0.9);
      ctx.shadowBlur = 12 * life;
      ctx.lineWidth = Math.max(2, 7 * life);

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }

    ctx.restore();
  }
}

/**
 * Context-aware pointer & wheel controller (swipe-reveal vs. pan vs. zoom).
 */

export { hexToRgb, rgbToHex, mixHex, DENSITY_LUT_SIZE, BoardRenderer };

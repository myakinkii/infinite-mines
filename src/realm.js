// Realm: pockets, towns and their zones, roads, garrisons, raids and the kingdom tick.
import { CONFIG } from "./config.js";
import { MinHeap, NEIGHBORS_8, collectComponent, geodesic, packCell } from "./grid.js";

class Realm {
  constructor(world) {
    this.world = world;
    this.reset();
  }

  reset() {
    this.cellIds = new Map(); // chunkKey -> Int32Array of cluster ids (0 = none)
    // The zone field, kept between updates so new reveals only propagate local changes:
    this.cellDist = new Map(); // chunkKey -> Float64Array: walking distance to the cell's town
    this.cellDir = new Map(); // chunkKey -> Int8Array: NEIGHBORS_8 step that reached the cell (-1 = seat / none)
    // id -> { id, size, blanks, mx, my (centre of mass), gx, gy (seat), cx, cy (seat chunk), color, xs, ys,
    //         owner: null (not a settlement) | "neutral" | "player" | "enemy", units, granted }
    this.clusters = new Map();
    this.attacked = new Map(); // town id -> { by, force }: attacked since the last tick, wakes the towns around it
    this.edges = new Map(); // "a:b" (a < b) -> { a, b, xs, ys, length, minX, maxX, minY, maxY }
    this.incident = new Map(); // settlement id -> Set of edge keys
    this.seatAt = new Map(); // packCell(seat) -> settlement id
    this.nextId = 1;
  }

  // ---------- lookups

  idAt(gx, gy) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const arr = this.cellIds.get(`${cx},${cy}`);
    return arr ? arr[(gy - cy * size) * size + (gx - cx * size)] : 0;
  }

  setId(gx, gy, id) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const key = `${cx},${cy}`;
    let arr = this.cellIds.get(key);
    if (!arr) {
      arr = new Int32Array(size * size);
      this.cellIds.set(key, arr);
    }
    arr[(gy - cy * size) * size + (gx - cx * size)] = id;
  }

  get(id) {
    return this.clusters.get(id);
  }

  // Zone field accessors (distance to the town, step back towards it).
  fieldArrays(gx, gy) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const key = `${cx},${cy}`;
    let d = this.cellDist.get(key);
    if (!d) {
      d = new Float64Array(size * size).fill(Infinity);
      this.cellDist.set(key, d);
      this.cellDir.set(key, new Int8Array(size * size).fill(-1));
    }
    return [d, this.cellDir.get(key), (gy - cy * size) * size + (gx - cx * size)];
  }

  distAt(gx, gy) {
    const [d, , i] = this.fieldArrays(gx, gy);
    return d[i];
  }

  setField(gx, gy, dist, dir) {
    const [d, r, i] = this.fieldArrays(gx, gy);
    d[i] = dist;
    r[i] = dir;
  }

  // Walks the stored steps back from (gx, gy) to its town's seat: [xs, ys] from the cell to the seat.
  traceToSeat(gx, gy) {
    const xs = [gx];
    const ys = [gy];
    for (let guard = 0; guard < 100000; guard++) {
      const [, r, i] = this.fieldArrays(gx, gy);
      const k = r[i];
      if (k < 0) break;
      gx -= NEIGHBORS_8[k][0];
      gy -= NEIGHBORS_8[k][1];
      xs.push(gx);
      ys.push(gy);
    }
    return [xs, ys];
  }

  isTownCell(gx, gy) {
    const c = this.clusters.get(this.idAt(gx, gy));
    return !!(c && c.owner);
  }

  settlements() {
    const out = [];
    for (const c of this.clusters.values()) if (c.owner) out.push(c);
    return out;
  }

  settlementAt(gx, gy) {
    return this.seatAt.get(packCell(gx, gy));
  }

  neighbors(id) {
    const out = [];
    const keys = this.incident.get(id);
    if (!keys) return out;
    for (const key of keys) {
      const e = this.edges.get(key);
      out.push(e.a === id ? e.b : e.a);
    }
    return out;
  }

  // ---------- settlement rules

  /** Remember the strongest attack on a town since the last tick (it wakes the towns around). */
  noteAttack(id, by, force) {
    const cur = this.attacked.get(id);
    if (!cur || force > cur.force) this.attacked.set(id, { by, force });
  }

  /** What a town sends when it moves or attacks, by your hand or on its own: half its garrison. */
  static half(c) {
    return Math.floor(c.units / 2);
  }

  static ownerFor(status) {
    return status === "clean" ? "player" : status === "tainted" ? "enemy" : "neutral";
  }

  // Cluster growth grants units to the current owner (never takes them back).
  grow(c) {
    const target = Math.max(1, Math.floor(c.blanks / CONFIG.BLANKS_PER_UNIT));
    if (target > c.granted) {
      c.units += target - c.granted;
      c.granted = target;
    }
  }

  /** Chunk (cx, cy) was cleared: its neutral settlements become green or amber. Returns how many. */
  settleChunk(cx, cy) {
    const owner = Realm.ownerFor(this.world.chunkStatus(cx, cy));
    let n = 0;
    for (const c of this.clusters.values()) {
      if (c.cx === cx && c.cy === cy && c.owner === "neutral") {
        c.owner = owner;
        n++;
      }
    }
    return n;
  }

  /**
   * Pay out crater bonuses of a cleared tainted chunk: each crater's units go to
   * the enemy town whose land touches it, else the nearest enemy town in the chunk.
   * Returns [{ id, units }].
   */
  applyCraters(cx, cy) {
    const chunk = this.world.chunks.get(`${cx},${cy}`);
    if (!chunk || !chunk.tainted) return [];
    const amber = this.settlements().filter((c) => c.owner === "enemy" && c.cx === cx && c.cy === cy);
    const out = [];
    for (const crater of chunk.craters) {
      if (crater.applied || crater.bonus === 0 || amber.length === 0) continue;
      let town = null;
      for (let dy = -1; dy <= 1 && !town; dy++) {
        for (let dx = -1; dx <= 1 && !town; dx++) {
          const c = this.get(this.idAt(crater.gx + dx, crater.gy + dy));
          if (c && amber.includes(c)) town = c;
        }
      }
      if (!town) {
        let bestD = Infinity;
        for (const c of amber) {
          const d = (c.gx - crater.gx) ** 2 + (c.gy - crater.gy) ** 2;
          if (d < bestD) {
            bestD = d;
            town = c;
          }
        }
      }
      town.units += crater.bonus;
      crater.applied = true;
      out.push({ id: town.id, units: crater.bonus });
    }
    return out;
  }

  /**
   * Live rules: a mine hit at (gx, gy) sends a raid of `bonus` enemy units at the
   * nearest town. An enemy town just absorbs it; otherwise bigger number wins and
   * a captured town turns amber with the raiders left. Returns an event or null.
   */
  raid(gx, gy, bonus) {
    let town = null;
    let bestD = Infinity;
    for (const c of this.settlements()) {
      const d = (c.gx - gx) ** 2 + (c.gy - gy) ** 2;
      if (d < bestD || (d === bestD && c.id < town.id)) {
        bestD = d;
        town = c;
      }
    }
    if (!town || bonus <= 0) return null;
    if (town.owner === "enemy") {
      town.units += bonus;
      return { kind: "raid", town: town.id, force: bonus, joined: true };
    }
    this.noteAttack(town.id, "enemy", bonus);
    const defenders = town.units;
    const captured = bonus > defenders;
    if (captured) {
      town.owner = "enemy";
      town.units = bonus - defenders;
    } else {
      town.units = defenders - bonus;
    }
    return { kind: "raid", town: town.id, force: bonus, defenders, captured };
  }

  /** Your towns on a road to `targetId` that would join an attack on it (half their garrison each). */
  supporters(targetId) {
    return this.neighbors(targetId)
      .map((id) => this.get(id))
      .filter((v) => v.owner === "player" && v.units >= 2);
  }

  /**
   * Harvest reinforcements: each harvested number cell ([x, y, ...]) showing
   * REINFORCE_MIN_DIGIT or more adds 1 unit to the town whose cluster holds it,
   * if that town belongs to `side`. Returns [{ id, units }] per reinforced town.
   */
  reinforceFromHarvest(harvested, side = "player") {
    const gains = new Map();
    for (let i = 0; i < harvested.length; i += 2) {
      const c = this.get(this.idAt(harvested[i], harvested[i + 1]));
      if (!c || c.owner !== side) continue;
      if (this.world.countAdjacentMines(harvested[i], harvested[i + 1]) < CONFIG.REINFORCE_MIN_DIGIT) continue;
      gains.set(c.id, (gains.get(c.id) || 0) + 1);
    }
    const out = [];
    for (const [id, units] of gains) {
      this.get(id).units += units;
      out.push({ id, units });
    }
    return out;
  }

  /**
   * Attack `targetId` with the given towns (all of the opposite owner), each sending
   * half its garrison. Bigger number wins and keeps the difference.
   */
  strike(targetId, attackerIds) {
    const target = this.get(targetId);
    const from = attackerIds.map((id) => this.get(id)).filter((c) => c && c.units >= 2);
    if (!target || from.length === 0) return null;
    const side = from[0].owner;
    if (!(side === "player" || side === "enemy") || target.owner === side || target.owner === "neutral") return null;
    let force = 0;
    for (const c of from) {
      const sent = Realm.half(c);
      force += sent;
      c.units -= sent;
    }
    this.noteAttack(targetId, side, force);
    const defenders = target.units;
    const captured = force > defenders;
    if (captured) {
      target.owner = side;
      target.units = force - defenders;
    } else {
      target.units = defenders - force;
    }
    return { captured, force, defenders, side, target: targetId, from: from.map((c) => c.id) };
  }

  // Every mine that `town` may claim, bordering its own land: nearest to the seat first.
  claimSpots(town) {
    const spots = [];
    const seen = new Set();
    for (let i = 0; i < town.xs.length; i++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = town.xs[i] + dx;
          const y = town.ys[i] + dy;
          const k = packCell(x, y);
          if (seen.has(k)) continue;
          seen.add(k);
          if (this.world.canClaim(x, y, town.owner)) spots.push({ gx: x, gy: y, d: (x - town.gx) ** 2 + (y - town.gy) ** 2 });
        }
      }
    }
    return spots.sort((a, b) => a.d - b.d || a.gx - b.gx || a.gy - b.gy);
  }

  /**
   * One kingdom tick. Nobody gives orders: the towns act on their own, with half their
   * garrison. Any town attacks a neighbouring enemy town when the pooled halves of its
   * side's neighbours win. A town that was attacked since the last tick (a raid, a breach
   * wave, an attack by either side) wakes every town within 2 roads of it, for this tick:
   *   assist - an awake town sends half one road towards the attacked town (into it, if it is theirs).
   * The Sandborn also march on the heartland (2b).
   * Every town collects: it claims every mine on its land that is ready (harvest -> units),
   * so a mine cleared next to a town is that town's by the next tick, green or possessed.
   * Resolution: collects, moves, upkeep, festering, waves, then attacks (side order alternates).
   * Attacks and waves this tick wake towns for the next one. Returns a list of events.
   */
  tick(tickNo) {
    const events = [];
    const towns = this.settlements()
      .filter((c) => c.owner === "player" || c.owner === "enemy")
      .sort((a, b) => a.id - b.id);
    const snap = new Map(towns.map((c) => [c.id, c.units]));
    const foeOf = (side) => (side === "player" ? "enemy" : "player");
    const busy = new Set();

    // Who is awake: within 2 roads of a town attacked since the last tick.
    const hits = this.attacked;
    const fights = [...hits.keys()].filter((id) => this.get(id)).sort((a, b) => a - b);
    this.attacked = new Map();
    const awake = new Map(); // town id -> the nearest fight (attacked town id) and its distance
    for (const f of fights) {
      const ring1 = this.neighbors(f);
      const ring2 = ring1.flatMap((id) => this.neighbors(id));
      for (const [ids, d] of [[[f], 0], [ring1, 1], [ring2, 2]]) {
        for (const id of ids) {
          const cur = awake.get(id);
          if (!cur || d < cur.d) awake.set(id, { fight: f, d });
        }
      }
    }
    const canSend = (c) => awake.has(c.id) && snap.get(c.id) >= 2;
    // Both sides attack whenever their pooled halves win (nobody gives orders: you only watch).
    const canAttack = (c) => snap.get(c.id) >= 2;
    // True on the tick where the clock crosses a multiple of `sec` seconds.
    const every = (sec) => {
      const period = sec * 1000;
      return Math.floor((tickNo * CONFIG.TICK_MS) / period) > Math.floor(((tickNo - 1) * CONFIG.TICK_MS) / period);
    };


    // 1. Attacks: towns pool their halves against a neighbouring enemy town they can beat.
    const plans = { player: [], enemy: [] };
    for (const side of ["player", "enemy"]) {
      const options = [];
      for (const t of towns) {
        if (t.owner !== foeOf(side)) continue;
        const sup = this.neighbors(t.id)
          .map((id) => this.get(id))
          .filter((c) => c.owner === side && canAttack(c));
        const force = sup.reduce((n, c) => n + Math.floor(snap.get(c.id) / 2), 0);
        if (force > snap.get(t.id)) options.push({ t, sup, margin: force - snap.get(t.id) });
      }
      options.sort((a, b) => b.margin - a.margin || a.t.id - b.t.id);
      for (const { t, sup } of options) {
        const free = sup.filter((c) => !busy.has(c.id));
        const force = free.reduce((n, c) => n + Math.floor(snap.get(c.id) / 2), 0);
        if (force <= snap.get(t.id)) continue;
        for (const c of free) busy.add(c.id);
        plans[side].push({ target: t.id, attackers: free.map((c) => c.id) });
      }
    }

    // 2. Assist, where it still makes sense: other awake towns send half one road towards
    //    the fight. Into their own attacked town only if it is in danger (the same attack
    //    by the other side would take it now); next to an enemy town only if no attack on
    //    it wins this tick. Towns already beside an enemy town hold.
    const planned = new Set([...plans.player, ...plans.enemy].map((p) => p.target));
    for (const c of towns) {
      if (busy.has(c.id) || !canSend(c)) continue;
      const { fight, d } = awake.get(c.id);
      if (d === 0) continue;
      const f = this.get(fight);
      const hit = hits.get(fight);
      let next;
      if (f.owner === c.owner) {
        if (hit.by === c.owner || snap.get(f.id) > hit.force) continue; // not in danger
        next = d === 1 ? f.id : this.neighbors(c.id).filter((id) => this.get(id).owner === c.owner && this.neighbors(id).includes(f.id)).sort((a, b) => a - b)[0];
      } else if (d === 2 && !planned.has(f.id)) {
        next = this.neighbors(c.id).filter((id) => this.get(id).owner === c.owner && this.neighbors(id).includes(f.id)).sort((a, b) => a - b)[0];
      }
      if (next === undefined) continue;
      const sent = Math.floor(Math.min(snap.get(c.id), c.units) / 2);
      if (sent < 1) continue;
      busy.add(c.id);
      c.units -= sent;
      this.get(next).units += sent;
      events.push({ kind: "move", side: c.owner, from: c.id, to: next, sent });
    }

    // 2b. The march: on every wave, each possessed town sends half its garrison one road
    //    closer to your heartland (road hops to the nearest town in the four home
    //    provinces), through its own towns only: at your border it gathers until its halves
    //    win (step 1). Arriving next to your town counts as a threat: it wakes your towns
    //    around it for the next tick.
    if (every(CONFIG.LAIR_WAVE_EVERY_SEC) && towns.some((c) => c.owner === "enemy")) {
      const home = new Set(CONFIG.HEARTLAND.map(([x, y]) => `${x},${y}`));
      const dist = new Map();
      let frontier = this.settlements().filter((c) => home.has(`${c.cx},${c.cy}`)).map((c) => c.id);
      for (const id of frontier) dist.set(id, 0);
      for (let d = 1; frontier.length; d++) {
        const next = [];
        for (const id of frontier) for (const n of this.neighbors(id)) if (!dist.has(n)) { dist.set(n, d); next.push(n); }
        frontier = next;
      }
      for (const c of towns) {
        if (c.owner !== "enemy" || busy.has(c.id) || snap.get(c.id) < 2 || !dist.get(c.id)) continue;
        const d = dist.get(c.id);
        const next = this.neighbors(c.id)
          .filter((id) => dist.get(id) === d - 1 && this.get(id).owner === "enemy")
          .sort((a, b) => a - b)[0];
        if (next === undefined) continue; // at the border (or cut off): it gathers here
        const sent = Math.floor(Math.min(snap.get(c.id), c.units) / 2);
        if (sent < 1) continue;
        busy.add(c.id);
        c.units -= sent;
        const to = this.get(next);
        to.units += sent;
        events.push({ kind: "move", side: "enemy", from: c.id, to: next, sent });
        for (const n of this.neighbors(next)) if (this.get(n).owner === "player") this.noteAttack(n, "enemy", to.units);
      }
    }

    // 3. Collect: every town claims every mine on its land that is ready (the God King only
    // observes: nobody claims by hand). Clearing next to possessed towns feeds them.
    for (const c of towns) {
      for (const spot of this.claimSpots(c)) {
        const res = this.world.claimMine(spot.gx, spot.gy, c.owner);
        if (!res) continue; // a neighbour got it first
        const gains = this.reinforceFromHarvest(res.harvested, c.owner);
        events.push({ kind: "collect", side: c.owner, town: c.id, spot, value: res.value, gains });
      }
    }

    // 4. Upkeep (idle decay). Towns in a fully cleared chunk where every town is
    // yours are at peace and pay nothing.
    if (every(CONFIG.UPKEEP_EVERY_SEC)) {
      const held = new Map(); // chunk key -> all towns there are green
      for (const c of this.settlements()) {
        const k = `${c.cx},${c.cy}`;
        held.set(k, (held.get(k) ?? true) && c.owner === "player");
      }
      for (const c of towns) {
        if (!CONFIG.UPKEEP_SIDES.includes(c.owner) || c.units <= 1) continue;
        if (this.world.chunkStatus(c.cx, c.cy) !== "open" && held.get(`${c.cx},${c.cy}`)) continue;
        c.units -= 1;
        events.push({ kind: "upkeep", side: c.owner, town: c.id });
      }
    }

    // 5. Lair waves (live rules): each breach on its own clock. Its first tick after the hit is
    // its birth; it strikes LAIR_WAVE_EVERY_SEC later, and again every LAIR_WAVE_EVERY_SEC: a
    // hit always leaves time to pay before the first strike.
    {
      const per = Math.max(1, Math.round((CONFIG.LAIR_WAVE_EVERY_SEC * 1000) / CONFIG.TICK_MS));
      for (const lair of this.world.activeLairs()) {
        if (lair.born === undefined) lair.born = tickNo;
        if (tickNo === lair.born || (tickNo - lair.born) % per !== 0) continue;
        lair.waves = (lair.waves || 0) + 1;
        const size = this.world.wrath(); // every wave strikes with the sand's wrath (hits not calmed)
        const ev = this.raid(lair.gx, lair.gy, size);
        if (ev) events.push({ ...ev, lair: { gx: lair.gx, gy: lair.gy, bonus: size } });
      }
    }

    // 6. Festering: undecided towns in hit-but-uncleared chunks grow (future enemies).
    if (every(CONFIG.FESTER_EVERY_SEC)) {
      for (const c of this.clusters.values()) {
        if (c.owner !== "neutral" || !this.world.isTainted(c.cx, c.cy)) continue;
        c.units += 1;
        events.push({ kind: "fester", town: c.id });
      }
    }

    // 7. Attacks. Plans may be stale after earlier strikes; re-check ownership.
    const order = tickNo % 2 === 0 ? ["player", "enemy"] : ["enemy", "player"];
    for (const side of order) {
      for (const plan of plans[side]) {
        const target = this.get(plan.target);
        if (!target || target.owner !== foeOf(side)) continue;
        const attackers = plan.attackers.filter((id) => this.get(id).owner === side);
        const res = this.strike(plan.target, attackers);
        if (!res) continue;
        events.push({ kind: "attack", ...res });
        if (res.captured) {
          if (this.world.rules === "chunks") {
            if (side === "enemy") this.world.taintChunk(target.cx, target.cy);
            else if (this.chunkSecured(target.cx, target.cy)) this.world.purifyChunk(target.cx, target.cy);
          }
        }
      }
    }
    return events;
  }

  /** True if no enemy settlement remains in chunk (cx, cy) (and at least one settlement is there). */
  chunkSecured(cx, cy) {
    let any = false;
    for (const c of this.clusters.values()) {
      if (!c.owner || c.cx !== cx || c.cy !== cy) continue;
      if (c.owner === "enemy") return false;
      any = true;
    }
    return any;
  }

  // ---------- incremental partition

  /** Process newly revealed cells ([x, y, ...]). Returns true if anything changed. */
  update(log) {
    if (log.length === 0) return false;
    // New open cells (not yet in any cluster), grouped into 8-connected regions.
    const fresh = new Set();
    for (let i = 0; i < log.length; i += 2) {
      const x = log[i];
      const y = log[i + 1];
      if (this.world.isOpen(x, y) && !this.idAt(x, y)) fresh.add(packCell(x, y));
    }
    // Blank regions open all at once: seat their towns now (fixed by the seed).
    const sites = this.newSites(fresh);
    const touched = [];
    const done = new Set();
    for (let i = 0; i < log.length; i += 2) {
      const start = packCell(log[i], log[i + 1]);
      if (!fresh.has(start) || done.has(start)) continue;
      const region = [start];
      done.add(start);
      for (let h = 0; h < region.length; h++) {
        const x = Math.round(region[h] / 1048576);
        const y = region[h] - x * 1048576;
        for (const [dx, dy] of NEIGHBORS_8) {
          const k = packCell(x + dx, y + dy);
          if (fresh.has(k) && !done.has(k)) {
            done.add(k);
            region.push(k);
          }
        }
      }
      // Cells of this region already absorbed by an earlier step of this update are skipped.
      const cells = region.filter((k) => {
        const x = Math.round(k / 1048576);
        return !this.idAt(x, k - x * 1048576);
      });
      if (cells.length === 0) continue;
      for (const id of this.absorb(cells, sites)) touched.push(id);
    }
    this.recolor(touched);
    return true;
  }

  /**
   * Town sites of the blank regions among `fresh` cells: each region (8-connected blank
   * cells, fully open since a blank floods its whole region) with at least TOWN_MIN_BLANKS
   * blanks gets ceil(blanks / REGION_BLANKS_PER_TOWN) seats. Returns a Set of packed cells.
   */
  newSites(fresh) {
    const sites = new Set();
    const seen = new Set();
    const isBlank = (x, y) => this.world.isOpen(x, y) && this.world.countAdjacentMines(x, y) === 0;
    for (const k of fresh) {
      if (seen.has(k)) continue;
      const x0 = Math.round(k / 1048576);
      const y0 = k - x0 * 1048576;
      if (!isBlank(x0, y0)) continue;
      const region = [k];
      seen.add(k);
      for (let h = 0; h < region.length; h++) {
        const x = Math.round(region[h] / 1048576);
        const y = region[h] - x * 1048576;
        for (const [dx, dy] of NEIGHBORS_8) {
          const nk = packCell(x + dx, y + dy);
          if (!seen.has(nk) && isBlank(x + dx, y + dy)) {
            seen.add(nk);
            region.push(nk);
          }
        }
      }
      if (region.length < CONFIG.TOWN_MIN_BLANKS) continue;
      for (const s of this.regionSeats(region)) sites.add(s);
    }
    return sites;
  }

  /**
   * Whether a town stands on (gx, gy) in this world, opened or not: the cell is in a blank
   * region (straight from the seed) that seats a town exactly there. A seat is a blank, so
   * opening it is always safe. Used to bring back echoes (see Journal).
   */
  standsAt(gx, gy, maxCells = 20000) {
    const w = this.world;
    const isBlank = (x, y) => {
      if (w.mineAt(x, y)) return false;
      for (const [dx, dy] of NEIGHBORS_8) if (w.mineAt(x + dx, y + dy)) return false;
      return true;
    };
    if (!isBlank(gx, gy)) return false;
    const start = packCell(gx, gy);
    const region = [start];
    const seen = new Set(region);
    for (let h = 0; h < region.length; h++) {
      if (region.length > maxCells) return false;
      const x = Math.round(region[h] / 1048576);
      const y = region[h] - x * 1048576;
      for (const [dx, dy] of NEIGHBORS_8) {
        const k = packCell(x + dx, y + dy);
        if (!seen.has(k) && isBlank(x + dx, y + dy)) {
          seen.add(k);
          region.push(k);
        }
      }
    }
    return region.length >= CONFIG.TOWN_MIN_BLANKS && this.regionSeats(region).includes(start);
  }

  /**
   * Seats for one blank region, independent of how it was reached: cells in a fixed
   * order, the first seat on the cell nearest the centre, more seats by farthest-point
   * (walking distance inside the region), then Lloyd passes centre each seat in its part.
   */
  regionSeats(cells) {
    const ord = cells.slice().sort((a, b) => {
      const ax = Math.round(a / 1048576);
      const bx = Math.round(b / 1048576);
      const ay = a - ax * 1048576;
      const by = b - bx * 1048576;
      return ay - by || ax - bx;
    });
    const n = ord.length;
    const xs = ord.map((k) => Math.round(k / 1048576));
    const ys = ord.map((k, i) => k - xs[i] * 1048576);
    const index = new Map(ord.map((k, i) => [k, i]));
    const k = Math.max(1, Math.ceil(n / CONFIG.REGION_BLANKS_PER_TOWN));
    // Multi-source walking distances inside the region: [dist, owner slot].
    const field = (seeds) => {
      const dist = new Float64Array(n).fill(Infinity);
      const owner = new Int32Array(n).fill(-1);
      const heap = new MinHeap();
      seeds.forEach((i, slot) => {
        dist[i] = 0;
        owner[i] = slot;
        heap.push(0, i);
      });
      while (heap.size > 0) {
        const i = heap.pop();
        const d = heap.lastPriority;
        if (d > dist[i]) continue;
        for (const [dx, dy, w] of NEIGHBORS_8) {
          const j = index.get(packCell(xs[i] + dx, ys[i] + dy));
          if (j === undefined) continue;
          if (d + w < dist[j] - 1e-9) {
            dist[j] = d + w;
            owner[j] = owner[i];
            heap.push(dist[j], j);
          }
        }
      }
      return { dist, owner };
    };
    const nearestTo = (members, cx, cy) => {
      let best = members[0];
      let bestD = Infinity;
      for (const i of members) {
        const d = (xs[i] + 0.5 - cx) ** 2 + (ys[i] + 0.5 - cy) ** 2;
        if (d < bestD - 1e-9) {
          bestD = d;
          best = i;
        }
      }
      return best;
    };
    const centreOf = (members) => {
      let sx = 0;
      let sy = 0;
      for (const i of members) {
        sx += xs[i] + 0.5;
        sy += ys[i] + 0.5;
      }
      return nearestTo(members, sx / members.length, sy / members.length);
    };
    const all = [...Array(n).keys()];
    const seeds = [centreOf(all)];
    while (seeds.length < k) {
      const { dist } = field(seeds);
      let far = 0;
      for (let i = 1; i < n; i++) if (dist[i] > dist[far] + 1e-9) far = i;
      if (dist[far] === 0) break;
      seeds.push(far);
    }
    for (let iter = 0; iter < CONFIG.LLOYD_ITERS && seeds.length > 1; iter++) {
      const { owner } = field(seeds);
      const parts = seeds.map(() => []);
      for (let i = 0; i < n; i++) parts[owner[i]].push(i);
      let moved = false;
      seeds.forEach((s, slot) => {
        if (parts[slot].length === 0) return;
        const c = centreOf(parts[slot]);
        if (c !== s) {
          seeds[slot] = c;
          moved = true;
        }
      });
      if (!moved) break;
    }
    return seeds.map((i) => ord[i]);
  }

  // New open cells: grow the towns' zones incrementally if they touch a town pocket,
  // otherwise (a pocket without towns yet) re-partition that small pocket from scratch.
  absorb(cells, sites) {
    const towns = new Set();
    const bare = new Set(); // clusters of town-less pockets touching the new cells
    for (const k of cells) {
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      for (const [dx, dy] of NEIGHBORS_8) {
        const id = this.idAt(x + dx, y + dy);
        if (!id) continue;
        const c = this.clusters.get(id);
        if (!c) continue;
        if (c.owner) towns.add(id);
        else bare.add(id);
      }
    }
    if (towns.size === 0) {
      const x = Math.round(cells[0] / 1048576);
      const comp = collectComponent(this.world, x, cells[0] - x * 1048576, new Set());
      return this.partition(comp, sites);
    }
    // The town-less pockets join the town pocket: their cells are re-assigned too.
    const added = new Set(cells);
    for (const id of bare) {
      const c = this.clusters.get(id);
      for (let i = 0; i < c.xs.length; i++) {
        added.add(packCell(c.xs[i], c.ys[i]));
        this.setId(c.xs[i], c.ys[i], 0);
        this.setField(c.xs[i], c.ys[i], Infinity, -1);
      }
      this.dropCluster(c);
    }
    // Spread from the town cells bordering the new land (shortcuts may also reach old cells).
    const changed = new Map(); // packed cell -> previous cluster id
    const heap = new MinHeap();
    const seeded = new Set();
    for (const k of added) {
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      for (const [dx, dy] of NEIGHBORS_8) {
        const nk = packCell(x + dx, y + dy);
        if (seeded.has(nk) || added.has(nk) || !this.isTownCell(x + dx, y + dy)) continue;
        seeded.add(nk);
        heap.push(this.distAt(x + dx, y + dy), nk);
      }
    }
    this.propagate(heap, added, changed, null);
    return this.commitChanges(changed, [...added].filter((k) => sites.has(k)));
  }

  /**
   * Dijkstra relaxation over town land (cells with a town id, plus `extra` cells not yet
   * assigned). Each improved cell takes the owner of the cell it was reached from (or
   * `forceId` for a new town's region). Records previous owners in `changed`.
   */
  propagate(heap, extra, changed, forceId) {
    while (heap.size > 0) {
      const k = heap.pop();
      const d = heap.lastPriority;
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      if (d > this.distAt(x, y)) continue;
      const id = this.idAt(x, y);
      for (let s = 0; s < 8; s++) {
        const nx = x + NEIGHBORS_8[s][0];
        const ny = y + NEIGHBORS_8[s][1];
        const nk = packCell(nx, ny);
        if (!(extra && extra.has(nk)) && !this.isTownCell(nx, ny)) continue;
        const nd = d + NEIGHBORS_8[s][2];
        if (nd < this.distAt(nx, ny) - 1e-9) {
          if (!changed.has(nk)) changed.set(nk, this.idAt(nx, ny));
          this.setField(nx, ny, nd, s);
          this.setId(nx, ny, forceId || id);
          heap.push(nd, nk);
        }
      }
    }
  }

  /**
   * Applies changed cells to the clusters (membership, size, garrison growth), founds
   * towns on the given sites (seats of newly opened blank regions), and rebuilds the
   * roads of every zone whose field moved. Returns the ids touched (for recolouring).
   */
  commitChanges(changed, sites) {
    const affected = new Set();
    const rebuild = () => {
      // Re-derive members of every cluster that lost or gained cells.
      const gained = new Map();
      for (const [k, prev] of changed) {
        const x = Math.round(k / 1048576);
        const y = k - x * 1048576;
        const id = this.idAt(x, y);
        if (prev) affected.add(prev);
        affected.add(id);
        if (id !== prev) {
          if (!gained.has(id)) gained.set(id, [[], []]);
          gained.get(id)[0].push(x);
          gained.get(id)[1].push(y);
        }
      }
      for (const id of affected) {
        const c = this.clusters.get(id);
        if (!c) continue;
        const xs = [];
        const ys = [];
        for (let i = 0; i < c.xs.length; i++) {
          if (this.idAt(c.xs[i], c.ys[i]) === id) {
            xs.push(c.xs[i]);
            ys.push(c.ys[i]);
          }
        }
        const g = gained.get(id);
        if (g) {
          for (let i = 0; i < g[0].length; i++) {
            xs.push(g[0][i]);
            ys.push(g[1][i]);
          }
          gained.delete(id); // count each gain once even if rebuild() runs again
        }
        let sx = 0;
        let sy = 0;
        let blanks = 0;
        for (let i = 0; i < xs.length; i++) {
          sx += xs[i] + 0.5;
          sy += ys[i] + 0.5;
          if (this.world.countAdjacentMines(xs[i], ys[i]) === 0) blanks++;
        }
        Object.assign(c, { xs, ys, size: xs.length, blanks, mx: sx / xs.length, my: sy / xs.length });
        if (this.world.rules !== "live" && c.owner === "neutral") c.owner = Realm.ownerFor(this.world.chunkStatus(c.cx, c.cy));
        this.grow(c);
      }
      changed.clear();
    };
    rebuild();

    // New towns on their sites: each takes the cells now closer to it than to any other town.
    for (const seat of sites) {
      const gx = Math.round(seat / 1048576);
      const gy = seat - gx * 1048576;
      if (this.seatAt.has(seat)) continue;
      const id = this.nextId++;
      const c = { id, color: -1, owner: null, units: 0, granted: 0, xs: [], ys: [], size: 0, blanks: 0, gx, gy,
        cx: Math.floor(gx / CONFIG.CHUNK_SIZE), cy: Math.floor(gy / CONFIG.CHUNK_SIZE), mx: gx + 0.5, my: gy + 0.5 };
      c.owner = this.world.rules === "live" ? "player" : Realm.ownerFor(this.world.chunkStatus(c.cx, c.cy));
      this.clusters.set(id, c);
      this.seatAt.set(seat, id);
      this.incident.set(id, new Set());
      changed.set(seat, this.idAt(gx, gy));
      this.setField(gx, gy, 0, -1);
      this.setId(gx, gy, id);
      const heap = new MinHeap();
      heap.push(0, seat);
      this.propagate(heap, null, changed, id);
      rebuild();
    }

    this.rebuildRoads(affected);
    return [...affected].filter((id) => this.clusters.has(id));
  }

  // Roads of the given zones: cheapest contact with each touching zone, traced back to both seats.
  rebuildRoads(ids) {
    for (const id of ids) {
      const keys = this.incident.get(id);
      if (!keys) continue;
      for (const key of [...keys]) {
        const e = this.edges.get(key);
        this.edges.delete(key);
        if (!e) continue;
        const other = e.a === id ? e.b : e.a;
        const ok = this.incident.get(other);
        if (ok) ok.delete(key);
        keys.delete(key);
      }
    }
    const best = new Map();
    for (const id of ids) {
      const c = this.clusters.get(id);
      if (!c || !c.owner) continue;
      for (let i = 0; i < c.xs.length; i++) {
        const x = c.xs[i];
        const y = c.ys[i];
        const di = this.distAt(x, y);
        for (const [dx, dy, w] of NEIGHBORS_8) {
          const b = this.idAt(x + dx, y + dy);
          if (!b || b === id || !this.isTownCell(x + dx, y + dy)) continue;
          const cost = di + w + this.distAt(x + dx, y + dy);
          const a1 = Math.min(id, b);
          const b1 = Math.max(id, b);
          const key = `${a1}:${b1}`;
          const cur = best.get(key);
          // contact stored as (cell in zone a1, cell in zone b1)
          const pa = id === a1 ? [x, y] : [x + dx, y + dy];
          const pb = id === a1 ? [x + dx, y + dy] : [x, y];
          if (!cur || cost < cur.cost - 1e-9) best.set(key, { a: a1, b: b1, pa, pb, cost });
        }
      }
    }
    for (const [key, { a, b, pa, pb, cost }] of best) {
      const [lx, ly] = this.traceToSeat(pa[0], pa[1]);
      const [rx, ry] = this.traceToSeat(pb[0], pb[1]);
      const xs = lx.reverse().concat(rx);
      const ys = ly.reverse().concat(ry);
      this.edges.set(key, { a, b, xs, ys, length: cost, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) });
      this.incident.get(a).add(key);
      this.incident.get(b).add(key);
    }
  }

  dropCluster(c) {
    this.clusters.delete(c.id);
    this.seatAt.delete(packCell(c.gx, c.gy));
    const keys = this.incident.get(c.id);
    if (keys) {
      for (const key of keys) {
        const e = this.edges.get(key);
        if (!e) continue;
        this.edges.delete(key);
        const other = e.a === c.id ? e.b : e.a;
        const ok = this.incident.get(other);
        if (ok) ok.delete(key);
      }
    }
    this.incident.delete(c.id);
  }

  partition(comp, sites) {
    const n = comp.xs.length;
    const blank = new Uint8Array(n);
    for (let i = 0; i < n; i++) blank[i] = this.world.countAdjacentMines(comp.xs[i], comp.ys[i]) === 0 ? 1 : 0;

    // Towns already in this pocket are permanent: founded = settled, never moved or dropped.
    // Non-town clusters (pockets without enough blank land) are just recomputed.
    const seeds = []; // { id, li, prev (old cluster or null), pinned }
    const oldIds = new Set();
    for (let i = 0; i < n; i++) {
      const id = this.idAt(comp.xs[i], comp.ys[i]);
      if (id) oldIds.add(id);
    }
    let legacy = null; // largest old non-town cluster: its id/colour carries over
    for (const id of oldIds) {
      const c = this.clusters.get(id);
      if (!c) continue;
      this.dropCluster(c);
      if (c.owner) {
        const li = comp.index.get(packCell(c.gx, c.gy));
        if (li !== undefined) seeds.push({ id, li, prev: c, pinned: true });
      } else if (!legacy || c.size > legacy.size) {
        legacy = c;
      }
    }
    // New towns: the sites (seats of blank regions opened in this update) inside the pocket.
    // (dropCluster above cleared seatAt for the old towns, so their seats are checked here:
    // a town founded earlier in this same update must not be founded twice.)
    const seated = new Set(seeds.map((s) => s.li));
    for (const k of sites) {
      const li = comp.index.get(k);
      if (li !== undefined && !this.seatAt.has(k) && !seated.has(li)) seeds.push({ id: 0, li, prev: null, pinned: true });
    }
    seeds.sort((p, q) => (p.id || Infinity) - (q.id || Infinity) || p.li - q.li); // old towns first, stable
    const isTown = seeds.length > 0;
    if (!isTown) {
      // A pocket without town land: one town-less cluster (keeps the old id and colour).
      seeds.push({ id: legacy ? legacy.id : 0, li: 0, prev: legacy, pinned: true });
    }
    const field = geodesic(comp, seeds.map((s) => s.li));
    const { owner, dist, parent } = field;

    // Commit clusters.
    const groups = seeds.map(() => ({ xs: [], ys: [], sx: 0, sy: 0, blanks: 0, idx: [] }));
    for (let i = 0; i < n; i++) {
      const g = groups[owner[i]];
      g.idx.push(i);
      g.xs.push(comp.xs[i]);
      g.ys.push(comp.ys[i]);
      g.sx += comp.xs[i] + 0.5;
      g.sy += comp.ys[i] + 0.5;
      g.blanks += blank[i];
    }
    const touched = [];
    const bySlot = [];
    seeds.forEach((s, slot) => {
      const g = groups[slot];
      if (g.xs.length === 0) return;
      const id = s.id || this.nextId++;
      for (let i = 0; i < g.xs.length; i++) this.setId(g.xs[i], g.ys[i], id);
      // Keep the field (distance, step back to the seat) so later reveals can be incremental.
      for (const li of g.idx) {
        const p = parent[li];
        let dir = -1;
        if (p >= 0) {
          const dx = comp.xs[li] - comp.xs[p];
          const dy = comp.ys[li] - comp.ys[p];
          dir = NEIGHBORS_8.findIndex(([ax, ay]) => ax === dx && ay === dy);
        }
        this.setField(comp.xs[li], comp.ys[li], isTown ? dist[li] : Infinity, isTown ? dir : -1);
      }
      const gx = comp.xs[s.li];
      const gy = comp.ys[s.li];
      const c = s.prev || { id, color: -1, owner: null, units: 0, granted: 0 };
      Object.assign(c, {
        id,
        size: g.xs.length,
        blanks: g.blanks, // buildable land in the zone; drives the garrison
        mx: g.sx / g.xs.length,
        my: g.sy / g.xs.length,
        gx,
        gy,
        cx: Math.floor(gx / CONFIG.CHUNK_SIZE),
        cy: Math.floor(gy / CONFIG.CHUNK_SIZE),
        xs: g.xs,
        ys: g.ys
      });
      if (isTown) {
        // Undecided settlements take their seat chunk's status (neutral until cleared).
        if (this.world.rules === "live") c.owner = c.owner || "player"; // live: yours from founding
        else if (!c.owner || c.owner === "neutral") c.owner = Realm.ownerFor(this.world.chunkStatus(c.cx, c.cy));
        this.grow(c);
        this.seatAt.set(packCell(gx, gy), id);
        this.incident.set(id, new Set());
      }
      this.clusters.set(id, c);
      bySlot[slot] = c;
      touched.push(id);
    });

    if (isTown && seeds.length >= 2) this.buildRoads(comp, bySlot, owner, dist, parent);
    return touched;
  }

  // Roads: cheapest contact between each pair of touching clusters, traced back to both seats.
  buildRoads(comp, bySlot, owner, dist, parent) {
    const n = comp.xs.length;
    const best = new Map();
    for (let i = 0; i < n; i++) {
      const a = owner[i];
      for (let k = 0; k < 8; k++) {
        const j = comp.nbr[i * 8 + k];
        if (j < 0) continue;
        const b = owner[j];
        if (b <= a) continue;
        const cost = dist[i] + NEIGHBORS_8[k][2] + dist[j];
        const key = a * 65536 + b;
        const cur = best.get(key);
        if (!cur || cost < cur.cost) best.set(key, { a, b, i, j, cost });
      }
    }
    for (const { a, b, i, j, cost } of best.values()) {
      const ca = bySlot[a];
      const cb = bySlot[b];
      if (!ca || !cb) continue;
      const left = [];
      for (let c = i; c >= 0; c = parent[c]) left.push(c);
      left.reverse();
      const right = [];
      for (let c = j; c >= 0; c = parent[c]) right.push(c);
      const path = left.concat(right);
      const xs = path.map((c) => comp.xs[c]);
      const ys = path.map((c) => comp.ys[c]);
      const key = ca.id < cb.id ? `${ca.id}:${cb.id}` : `${cb.id}:${ca.id}`;
      this.edges.set(key, {
        a: Math.min(ca.id, cb.id),
        b: Math.max(ca.id, cb.id),
        xs,
        ys,
        length: cost,
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys)
      });
      this.incident.get(ca.id).add(key);
      this.incident.get(cb.id).add(key);
    }
  }

  // Seat for a region (owner slot, or the whole pocket): the blank cell nearest its
  /** Greedy colouring; clusters within 2 cells of each other are neighbours. */
  recolor(ids) {
    const palette = CONFIG.POCKET_COUNT;
    const list = ids.map((id) => this.clusters.get(id)).filter(Boolean);
    list.sort((a, b) => b.size - a.size || a.id - b.id);

    for (const c of list) {
      const neighborColors = new Array(palette).fill(0);
      const checked = new Set([c.id]);
      for (let i = 0; i < c.xs.length; i++) {
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nid = this.idAt(c.xs[i] + dx, c.ys[i] + dy);
            if (!nid || checked.has(nid)) continue;
            checked.add(nid);
            const nc = this.clusters.get(nid);
            if (nc && nc.color >= 0) neighborColors[nc.color]++;
          }
        }
      }
      if (c.color >= 0 && neighborColors[c.color] === 0) continue;
      const free = [];
      for (let k = 0; k < palette; k++) if (neighborColors[k] === 0) free.push(k);
      if (free.length > 0) {
        c.color = free[(c.id * 7) % free.length]; // spread hues, deterministic
      } else {
        c.color = neighborColors.indexOf(Math.min(...neighborColors));
      }
    }
  }
}

export { Realm };

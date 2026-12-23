// Saved games: one slot per world (seed, mode, rules, density, ramp, goal) in
// localStorage, kept after every action. A save is the game's action log (see
// GameApp.newLog): restoring replays it. Starting the same world again replaces it.
// Layout: "infinite-sands-saves" holds the list of slots (headers only); the actions
// of slot <id> live in pieces "infinite-sands-save:<id>:<n>" of PIECE events each, so
// saving after an action rewrites only the last piece and the list.

const LIST_KEY = "infinite-sands-saves";
const PIECE = 500;
const pieceKey = (id, n) => `infinite-sands-save:${id}:${n}`;
/** The slot id of a world: its seed and settings (rules only matter in Kingdom). */
export function worldKey(h) {
  // An expedition world (kin=N, or a fee other than the default) is a world of its own; worlds
  // without them keep the keys they always had.
  const extra = (h.kin ? `|kin${h.kin}` : "") + (h.fee != null ? `|fee${h.fee}` : "");
  return [h.seed, h.mode, h.mode === "kingdom" ? h.rules : "-", h.density, h.ramp, h.goal || 0].join("|") + extra;
}

/** A log without its events: seed, settings, version. */
const headerOf = (log) => Object.fromEntries(Object.entries(log).filter(([k]) => k !== "events"));

function read(key) {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** Throws on a full storage (the caller tells the player). */
function write(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export const Saves = {
  /** Slots, newest first: { id, header, events, playedMs, savedAt, held, found, won }. */
  list() {
    const list = read(LIST_KEY);
    return Array.isArray(list) ? list.slice().sort((a, b) => b.savedAt - a.savedAt) : [];
  },

  get(id) {
    return this.list().find((s) => s.id === id) || null;
  },

  /** The slot of a log's world (starting that world again empties it). Returns its id. */
  create(log) {
    const id = worldKey(log);
    if (this.get(id)) this.remove(id);
    const list = read(LIST_KEY) || [];
    list.push({ id, header: headerOf(log), events: 0, playedMs: 0, savedAt: Date.now() });
    write(LIST_KEY, list);
    return id;
  },

  /**
   * Older saves had one slot per game: give every slot its world's id, and where a world
   * has several, keep the one with the most actions (a refresh can't beat a long game).
   */
  migrate() {
    const list = read(LIST_KEY);
    if (!Array.isArray(list) || list.every((s) => s.id === worldKey(s.header))) return;
    const best = new Map();
    for (const s of list) {
      const k = worldKey(s.header);
      const cur = best.get(k);
      if (!cur || s.events > cur.events || (s.events === cur.events && s.savedAt > cur.savedAt)) best.set(k, s);
    }
    const out = [];
    for (const [k, s] of best) {
      if (s.id !== k) {
        for (let p = 0; p * PIECE < s.events; p++) {
          const piece = localStorage.getItem(pieceKey(s.id, p));
          if (piece !== null) localStorage.setItem(pieceKey(k, p), piece);
        }
      }
      out.push({ ...s, id: k });
    }
    const keep = new Set(out.map((s) => s.id));
    for (const s of list) {
      if (keep.has(s.id)) continue; // already under its world's id
      for (let p = 0; p * PIECE < Math.max(s.events, 1); p++) localStorage.removeItem(pieceKey(s.id, p));
    }
    write(LIST_KEY, out);
  },

  /**
   * Writes the slot's actions from `from` (events already saved) up to the end of
   * `log.events`, and its header line. Normally that is just the newest piece.
   * `meta`: { playedMs, held, found, won } for the saves list.
   */
  store(id, log, from, meta = {}) {
    const list = read(LIST_KEY) || [];
    const slot = list.find((s) => s.id === id);
    if (!slot) return false;
    const n = log.events.length;
    const first = Math.floor(Math.min(from, n) / PIECE);
    const last = Math.max(first, Math.ceil(n / PIECE) - 1);
    for (let p = first; p <= last; p++) write(pieceKey(id, p), log.events.slice(p * PIECE, (p + 1) * PIECE));
    // a rewritten (shorter) log leaves no stale pieces behind
    for (let p = last + 1; p < Math.ceil(slot.events / PIECE); p++) localStorage.removeItem(pieceKey(id, p));
    Object.assign(slot, { header: headerOf(log), events: n, ...meta, savedAt: Date.now() });
    write(LIST_KEY, list);
    return true;
  },

  /** The slot's full log, or null if a piece is missing. */
  load(id) {
    const slot = this.get(id);
    if (!slot) return null;
    const events = [];
    for (let p = 0; p * PIECE < slot.events; p++) {
      const piece = read(pieceKey(id, p));
      if (!Array.isArray(piece)) return null;
      events.push(...piece);
    }
    return { ...slot.header, events: events.slice(0, slot.events) };
  },

  remove(id) {
    const list = read(LIST_KEY) || [];
    const slot = list.find((s) => s.id === id);
    if (!slot) return;
    for (let p = 0; p * PIECE < Math.max(slot.events, 1); p++) localStorage.removeItem(pieceKey(id, p));
    write(LIST_KEY, list.filter((s) => s.id !== id));
  },

  /** Rough size of all saves in characters (localStorage holds about 5 million). */
  size() {
    let n = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k === LIST_KEY || k.startsWith("infinite-sands-save:")) n += k.length + (localStorage.getItem(k) || "").length;
      }
    } catch {
      return 0;
    }
    return n;
  }
};

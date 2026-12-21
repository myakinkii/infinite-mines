// The journal of echoes: every town seat the God King has reached in one kingdom (one
// grain), in any age and any save. It outlives saves. With recall on, clearing a province
// brings back the remembered towns of the 8 provinces around it that still stand in this
// age (see GameApp.recallAround): the same cell is a town seat here too.
// Kept in localStorage as "infinite-sands-journal:<GRAIN>": a JSON array of packed cells.

const key = (grain) => `infinite-sands-journal:${grain}`;

export class Journal {
  constructor(grain) {
    this.grain = grain;
    this.seats = new Set();
    this.dirty = false;
    try {
      const list = JSON.parse(localStorage.getItem(key(grain)) || "[]");
      if (Array.isArray(list)) for (const k of list) if (Number.isFinite(k)) this.seats.add(k);
    } catch {
      // unreadable: start a new one
    }
  }

  get size() {
    return this.seats.size;
  }

  has(seat) {
    return this.seats.has(seat);
  }

  add(seat) {
    if (this.seats.has(seat)) return;
    this.seats.add(seat);
    this.dirty = true;
  }

  save() {
    if (!this.dirty) return;
    try {
      localStorage.setItem(key(this.grain), JSON.stringify([...this.seats]));
      this.dirty = false;
    } catch {
      // full storage: kept in memory, retried on the next town
    }
  }
}

// GameApp: HUD, dock, modals, the realtime loop, solver assist, dowsing, action log and reruns.
import { CONFIG, cellAddress, formatSeed, provinceName, randomSeed } from "./config.js";
import { ChunkWorld } from "./world.js";
import { walkLine } from "./grid.js";
import { Realm } from "./realm.js";
import { BoardRenderer } from "./renderer.js";
import { InputController } from "./input.js";
import { solveProvince, classifyCell } from "./solver.js";
import { provinceTitle, townName, relicName, ageName } from "./names.js";
import { ProvinceMap, summarizeProvinces, describeProvince } from "./minimap.js";
import { THEMES, THEME_NAMES, T, setTheme } from "./theme.js";
import { Saves, worldKey } from "./saves.js";
import { Journal } from "./journal.js";

class GameApp {
  constructor() {
    this.canvas = document.getElementById("board");
    this.ui = {
      modeSelect: document.getElementById("modeSelect"),
      rulesSelect: document.getElementById("rulesSelect"),
      densitySelect: document.getElementById("densitySelect"),
      rampSelect: document.getElementById("rampSelect"),
      saveNote: document.getElementById("saveNote"),
      ageLine: document.getElementById("ageLine"),
      solvedStat: document.getElementById("solvedStat"),
      resourcesStat: document.getElementById("resourcesStat"),
      townsStat: document.getElementById("townsStat"),
      armyStat: document.getElementById("armyStat"),
      enemyStat: document.getElementById("enemyStat"),
      lairsStat: document.getElementById("lairsStat"),
      lairsBox: document.getElementById("lairsBox"),
      heartStat: document.getElementById("heartStat"),
      fallen: document.getElementById("fallen"),
      fallenStats: document.getElementById("fallenStats"),
      replayBtn: document.getElementById("replayBtn"),
      fallenNewBtn: document.getElementById("fallenNewBtn"),
      startOverBtn: document.getElementById("startOverBtn"),
      pauseBtn: document.getElementById("pauseBtn"),
      assistBtn: document.getElementById("assistBtn"),
      assistBadge: document.getElementById("assistBadge"),
      pingBtn: document.getElementById("pingBtn"),
      lairModal: document.getElementById("lairModal"),
      lairTitle: document.getElementById("lairTitle"),
      lairText: document.getElementById("lairText"),
      lairNote: document.getElementById("lairNote"),
      lairPay: document.getElementById("lairPay"),
      pingBadge: document.getElementById("pingBadge"),
      clockStat: document.getElementById("clockStat"),
      resourcesBox: document.getElementById("resourcesBox"),
      goalSelect: document.getElementById("goalSelect"),
      relicsBox: document.getElementById("relicsBox"),
      relicsStat: document.getElementById("relicsStat"),
      victoryModal: document.getElementById("victoryModal"),
      victoryTitle: document.getElementById("victoryTitle"),
      victoryStats: document.getElementById("victoryStats"),
      victoryReplay: document.getElementById("victoryReplay"),
      victoryNew: document.getElementById("victoryNew"),
      seamsBtn: document.getElementById("seamsBtn"),
      mapBtn: document.getElementById("mapBtn"),
      themeBtn: document.getElementById("themeBtn"),
      savesModal: document.getElementById("savesModal"),
      savesList: document.getElementById("savesList"),
      savesNote: document.getElementById("savesNote"),
      savesOpenBtn: document.getElementById("savesOpenBtn"),
      savesNewBtn: document.getElementById("savesNewBtn"),
      savesBackBtn: document.getElementById("savesBackBtn"),
      savesPlayBtn: document.getElementById("savesPlayBtn"),
      restoreBar: document.getElementById("restoreBar"),
      restoreTitle: document.getElementById("restoreTitle"),
      restoreInfo: document.getElementById("restoreInfo"),
      restoreFill: document.getElementById("restoreFill"),
      restoreSkip: document.getElementById("restoreSkip"),
      minimapCanvas: document.getElementById("minimapCanvas"),
      minimapTip: document.getElementById("minimapTip"),
      mapView: document.getElementById("mapView"),
      mapViewBtn: document.getElementById("mapViewBtn"),
      mapViewCanvas: document.getElementById("mapViewCanvas"),
      mapViewTip: document.getElementById("mapViewTip"),
      centerBtn: document.getElementById("centerBtn"),
      resetBtn: document.getElementById("resetBtn"),
      helpBtn: document.getElementById("helpBtn"),
      helpModal: document.getElementById("helpModal"),
      settingsBtn: document.getElementById("settingsBtn"),
      settingsModal: document.getElementById("settingsModal"),
      newWorldModal: document.getElementById("newWorldModal"),
      newWorldStart: document.getElementById("newWorldStart"),
      rulesRow: document.getElementById("rulesRow"),
      seedInput: document.getElementById("seedInput"),
      seedError: document.getElementById("seedError"),
      seedBox: document.getElementById("seedBox"),
      toasts: document.getElementById("toasts"),
      hitsStat: document.getElementById("hitsStat"),
      hitsLabel: document.getElementById("hitsLabel"),
      hitsLedger: document.getElementById("hitsLedger"),
      calmStat: document.getElementById("calmStat"),
      clearedStat: document.getElementById("clearedStat"),
      chunksStat: document.getElementById("chunksStat"),
      zoomStat: document.getElementById("zoomStat"),
      journalStat: document.getElementById("journalStat"),
      recallSelect: document.getElementById("recallSelect"),
      recallRow: document.getElementById("recallRow"),
      zoomInBtn: document.getElementById("zoomInBtn"),
      zoomOutBtn: document.getElementById("zoomOutBtn"),
      cellStat: document.getElementById("cellStat"),
      densityStat: document.getElementById("densityStat"),
      seedStat: document.getElementById("seedStat"),
      ageStat: document.getElementById("ageStat"),
      hudHandle: document.getElementById("hudHandle"),
      clustersBtn: document.getElementById("clustersBtn"),
      roadsBtn: document.getElementById("roadsBtn")
    };
    this.lastDensityText = "";
    this.lastHits = 0;
    // URL: ?seed=3834&mode=kingdom&rules=live&density=intermediate&ramp=normal&start=0_0
    const url = this.readUrl();
    this.world = new ChunkWorld(
      parseFloat(this.ui.densitySelect.value),
      url.seed ?? randomSeed(),
      this.selectedRamp(),
      this.ui.modeSelect.value,
      this.ui.rulesSelect.value,
      parseInt(this.ui.goalSelect.value, 10)
    );
    this.startMemories();
    this.won = false; // goal reached once (stays won while playing on)
    this.lastRelics = 0;
    this.lastHeld = 0;
    this.heldRelics = new Set();
    this.urlStart = url.start; // autostart: first click applied once the app is ready
    document.body.dataset.mode = this.world.mode;
    document.body.dataset.rules = this.world.rules;
    this.realm = new Realm(this.world);
    this.tickNo = 0;
    this.tickAccum = 0;
    this.elapsedMs = 0; // kingdom clock (excludes pauses)
    this.lastFrame = 0;
    // What to redraw while idle (see loop): any input or resize marks everything stale.
    this.stale = { board: true, minimap: true, mapView: true };
    for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown", "resize", "visibilitychange"]) {
      window.addEventListener(type, () => this.markStale(), { capture: true, passive: true });
    }
    this.paused = false;
    this.world.landOwner = (gx, gy) => {
      const c = this.realm.clusters.get(this.realm.idAt(gx, gy));
      return c ? c.owner : null;
    };
    this.world.provinceHolder = (cx, cy) => {
      let player = false;
      for (const c of this.realm.settlements()) {
        if (c.cx !== cx || c.cy !== cy) continue;
        if (c.owner === "enemy") return "enemy";
        if (c.owner === "player") player = true;
      }
      return player ? "player" : null;
    };
    this.lastPocketUpdate = 0;
    this.renderer = new BoardRenderer(this.canvas, this.world, this.realm);
    this.renderer.heartStatus = (cx, cy) => this.heartlandStatus(cx, cy);
    this.input = new InputController(
      this.canvas,
      this.world,
      this.renderer,
      () => this.syncHUD(),
      (wx, wy) => this.handleTap(wx, wy)
    );
    this.input.act = (ev) => this.act(ev);
    this.bindUI();
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.renderer.selected = null;
    });
    window.addEventListener("resize", () => this.renderer.resize());
    this.renderer.resize();
    this.newLog();
    this.syncHUD();
    // Saved games: this game's slot (made at its first click), how many actions are saved.
    this.slot = null;
    this.saved = 0;
    this.autosave = true;
    this.replaying = null;
    const keep = () => this.persist();
    window.addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && keep());
    try {
      Saves.migrate();
    } catch {
      // storage unavailable: saves simply stay off
    }
    if (Saves.get(worldKey(this.log))) this.restore(worldKey(this.log)); // this world was saved: continue it
    else if (Saves.list().length) {
      // Offer the other saves first; the URL's first click waits until the list is closed.
      this.deferStart = true;
      this.openSaves("startup");
    } else this.applyStart(); // ?start=x_y from the URL
    requestAnimationFrame((now) => this.loop(now));
  }
  bindUI() {
    // World setup lives in the New world sheet: nothing resets until Start.
    this.ui.modeSelect.addEventListener("change", () => this.syncRulesRow());
    this.ui.newWorldStart.addEventListener("click", () => this.startNewWorld());
    this.ui.seedInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.startNewWorld();
    });
    this.ui.seedInput.addEventListener("input", () => (this.ui.seedError.textContent = ""));
    this.ui.settingsBtn.addEventListener("click", () => this.openModal(this.ui.settingsModal));
    this.ui.seedBox.addEventListener("click", () => this.copySeed());
    this.ui.hudHandle.addEventListener("click", () => this.openDrawer(!document.body.classList.contains("hud-open")));
    this.setupMinimap();
    this.ui.lairPay.addEventListener("click", () => this.payLair());
    this.setupMapView();
    this.initTheme();
    this.ui.themeBtn.addEventListener("click", () => this.applyTheme(THEME_NAMES[(THEME_NAMES.indexOf(T.name) + 1) % THEME_NAMES.length]));
    this.ui.savesOpenBtn.addEventListener("click", () => this.openSaves("form"));
    // back to the New world form, as it was left
    this.ui.savesBackBtn.addEventListener("click", () => this.openModal(this.ui.newWorldModal));
    this.ui.savesNewBtn.addEventListener("click", () => {
      this.deferStart = false; // choosing another world: the link's first click is off
      this.openNewWorld(true); // starts from the world on offer: its seed and settings
    });
    this.ui.savesPlayBtn.addEventListener("click", () => this.closeModal()); // plays the link's world
    this.ui.restoreSkip.addEventListener("click", () => this.advanceReplay(Infinity));
    this.ui.savesList.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const id = btn.dataset.id;
      if (btn.dataset.act === "continue") this.restore(id);
      else if (btn.dataset.act === "delete") {
        if (btn.dataset.sure !== "1") {
          btn.dataset.sure = "1";
          btn.textContent = "Delete?";
          return;
        }
        Saves.remove(id);
        if (id === this.slot) this.slot = null;
        this.renderSaves();
      }
    });
    this.ui.seamsBtn.addEventListener("click", () => {
      this.renderer.showSeams = !this.renderer.showSeams;
      this.ui.seamsBtn.textContent = `Seams: ${this.renderer.showSeams ? "On" : "Off"}`;
      this.ui.seamsBtn.classList.toggle("active", this.renderer.showSeams);
    });
    this.ui.clustersBtn.addEventListener("click", () => {
      this.renderer.showClusters = !this.renderer.showClusters;
      this.ui.clustersBtn.textContent = `Clusters: ${this.renderer.showClusters ? "On" : "Off"}`;
      this.ui.clustersBtn.classList.toggle("active", this.renderer.showClusters);
    });
    this.ui.roadsBtn.addEventListener("click", () => {
      this.renderer.showRoads = !this.renderer.showRoads;
      this.ui.roadsBtn.textContent = `Roads: ${this.renderer.showRoads ? "On" : "Off"}`;
      this.ui.roadsBtn.classList.toggle("active", this.renderer.showRoads);
    });
    this.ui.centerBtn.addEventListener("click", () => {
      this.renderer.camX = 0;
      this.renderer.camY = 0;
    });
    this.ui.resetBtn.addEventListener("click", () => this.openNewWorld(false));
    this.ui.helpBtn.addEventListener("click", () => this.openModal(this.ui.helpModal));
    // Modals: one open at a time; it holds the kingdom clock. Close with ✕/Cancel,
    // a tap on the backdrop, or Esc.
    this.modal = null;
    for (const m of document.querySelectorAll(".modal")) {
      m.addEventListener("click", (e) => {
        if (e.target === m || e.target.closest("[data-close]")) this.closeModal();
      });
    }
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.modal) this.closeModal();
    });
    this.ui.pauseBtn.addEventListener("click", () => this.setPaused(!this.paused));
    this.input.isFrozen = () => this.paused;
    this.ui.zoomInBtn.addEventListener("click", () => this.input.zoomStep(1));
    this.ui.zoomOutBtn.addEventListener("click", () => this.input.zoomStep(-1));
    window.addEventListener("keydown", (e) => {
      if (this.modal || e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey) return;
      if (e.key === "+" || e.key === "=") this.input.zoomStep(1);
      if (e.key === "-" || e.key === "_") this.input.zoomStep(-1);
    });
    this.assist = null; // { cx, cy, queue, lastX, lastY } while the solver works a province
    this.assistArmed = false;
    this.assistAccum = 0;
    this.pingArmed = false;
    this.input.isTargeting = () => this.assistArmed || this.pingArmed;
    this.input.onTarget = (cell) => (this.pingArmed ? this.ping(cell) : this.startAssist(cell));
    this.ui.pingBtn.addEventListener("click", () => {
      if (this.pingArmed) return this.armPing(false);
      if (this.assistArmed) this.armAssist(false);
      if (!this.world.firstMoveDone) return this.flashToast("Open a cell first", "warn", 1600);
      const fee = this.pingFee();
      if (fee > this.world.balance) {
        return this.flashToast(`🔮 Dowsing costs ${fee} memories now — your towns gather them from the land you clear`, "warn", 2400);
      }
      this.armPing(true);
    });
    this.renderer.assistTarget = () => this.assist;
    this.renderer.marked = () => this.marks;
    this.ui.assistBtn.addEventListener("click", () => {
      if (this.kin) {
        if (this.assist || this.assistArmed) this.stopAssist(this.assist ? "⚑ The expedition turns back" : null);
        else this.armAssist(true);
        return;
      }
      // Solvers: the button only marks. 🧭 then a province (un)marks it; 🧭 twice unmarks all.
      if (!this.assistArmed) return this.armAssist(true);
      this.armAssist(false);
      if (this.marks.size) {
        this.marks.clear();
        this.flashToast("🧭 All solvers stop", "warn", 1800);
        this.syncAssistBtn();
      }
    });
    window.addEventListener("resize", () => this.layoutDock());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.assistArmed) this.armAssist(false);
      if (e.key === "Escape" && this.pingArmed) this.armPing(false);
    });
    this.ui.replayBtn.addEventListener("click", () => this.openNewWorld(true));
    this.ui.victoryReplay.addEventListener("click", () => this.openNewWorld(true));
    this.ui.victoryNew.addEventListener("click", () => this.openNewWorld(false));
    this.ui.fallenNewBtn.addEventListener("click", () => this.openNewWorld(false));
    this.ui.startOverBtn.addEventListener("click", () => this.startOver());
    for (const sel of [this.ui.densitySelect, this.ui.rampSelect]) sel.addEventListener("change", () => this.syncAgeLine());
    for (const el of [this.ui.modeSelect, this.ui.rulesSelect, this.ui.goalSelect, this.ui.densitySelect, this.ui.rampSelect])
      el.addEventListener("change", () => this.syncSaveNote());
    this.ui.seedInput.addEventListener("input", () => this.syncSaveNote());
  }
  openModal(el) {
    if (this.modal) this.modal.classList.remove("show");
    this.modal = el;
    el.classList.add("show");
  }

  closeModal() {
    if (this.modal) this.modal.classList.remove("show");
    this.modal = null;
    if (this.deferStart) {
      // the saves list from start-up was closed without continuing: play the URL's world
      this.deferStart = false;
      this.applyStart();
    }
  }

  // ---- Saved games (src/saves.js): one slot per game, kept after every action ----

  /** Saves the actions since the last save into this game's slot (made at its first click). */
  persist() {
    if (!this.autosave || this.replaying || !this.world.firstMoveDone) return;
    const n = this.log.events.length;
    if (n === this.saved) return;
    try {
      if (!this.slot) {
        this.slot = Saves.create(this.log);
        this.saved = 0;
      }
      const w = this.world;
      Saves.store(this.slot, this.log, this.saved, {
        playedMs: this.elapsedMs,
        held: w.goal ? w.relicsHeld() : 0,
        found: w.goal ? w.relics.length : 0,
        won: this.won,
        recalled: this.recalled
      });
      this.saved = n;
    } catch {
      if (!this.storageWarned) this.flashToast("💾 Can't save: the device storage is full — delete old saves", "danger", 4000);
      this.storageWarned = true;
    }
  }

  /** The saves list: from the New world form ("form": ← Back) or at start-up ("startup": Play / New world…). */
  openSaves(from = "form") {
    this.persist();
    this.renderSaves();
    const startup = from === "startup";
    this.ui.savesBackBtn.style.display = startup ? "none" : "";
    this.ui.savesNewBtn.style.display = startup ? "" : "none";
    this.ui.savesPlayBtn.style.display = startup ? "" : "none";
    // the world on offer (the link's, or the seed just rolled: it is in the address bar already)
    if (startup) this.ui.savesPlayBtn.textContent = `Play ${this.log.seed} · ${ageName(this.world.density, this.ui.rampSelect.value)}`;
    this.openModal(this.ui.savesModal);
  }

  renderSaves() {
    const list = Saves.list();
    const ago = (t) => {
      const m = Math.round((Date.now() - t) / 60000);
      if (m < 1) return "just now";
      if (m < 60) return `${m} min ago`;
      const h = Math.round(m / 60);
      return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
    };
    const played = (ms) => {
      const m = Math.floor(ms / 60000);
      if (m < 1) return "under a minute";
      return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
    };
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    this.ui.savesList.innerHTML = list.length
      ? list.map((s) => {
          const h = s.header;
          const title = `${h.seed} · ${ageName(h.density, h.ramp)} · ${h.mode === "kingdom" ? "Kingdom" : "Classic"}`;
          const kind = { 6: "Shrines", 7: "Seals", 8: "Crowns" }[h.goal];
          const kinMemo = h.kin || h.fee != null ? ` · ⚑ ${h.kin ? `${h.kin} kin` : "solver"}${h.fee != null ? ` · fee ${h.fee}` : ""}` : "";
          const memo = kinMemo + (s.recalled ? ` · ☾ ${s.recalled} echo${s.recalled === 1 ? "" : "es"} returned` : h.recall === false ? " · clean run" : "");
          const goal = (!h.goal
            ? "No goal (endless)"
            : `Goal: ${h.goal} ${kind}${s.won ? " — won ✦" : ` — ${s.held || 0} held${s.found > (s.held || 0) ? `, ${s.found} found` : ""}`}`) + memo;
          const sub = `${h.mode === "kingdom" ? `${played(s.playedMs)} played · ` : ""}${s.events.toLocaleString()} actions · saved ${ago(s.savedAt)}`;
          const mine = s.id === this.slot;
          return `<li><div class="save-what"><div class="save-title">${esc(title)}</div><div class="save-goal">${esc(goal)}</div><div class="save-sub">${esc(sub)}</div></div>` +
            (mine ? `<span class="save-current">this game</span>` : `<button data-act="continue" data-id="${esc(s.id)}" class="primary">Continue</button>`) +
            `<button data-act="delete" data-id="${esc(s.id)}">Delete</button></li>`;
        }).join("")
      : `<li class="saves-empty">No saved games yet: they appear here after the first click.</li>`;
    const mb = Saves.size() / 1e6;
    this.ui.savesNote.textContent = list.length ? `${mb < 0.1 ? "<0.1" : mb.toFixed(1)} MB of about 5 MB used.` : "";
  }

  /** Continues a saved game: replays it, visibly, as the loading screen. */
  restore(id) {
    const log = Saves.load(id);
    if (!log) {
      this.flashToast("💾 That save is damaged and can't be loaded", "danger", 3000);
      return;
    }
    this.persist(); // the game being left stays saved in its own slot
    this.deferStart = false;
    this.closeModal();
    this.beginReplay(log);
    const ticks = log.events.reduce((n, ev) => n + (ev[0] === "t" ? 1 : 0), 0);
    this.replaying = { log, i: 0, failed: 0, slot: id, ticks, tx: null, ty: null };
    this.ui.restoreTitle.textContent = `Restoring ${log.seed} · ${ageName(log.density, log.ramp)}`;
    this.ui.restoreBar.classList.add("show");
    this.renderer.zoom = Math.min(this.renderer.zoom, 1);
  }

  /** Runs the restore for about `budgetMs` of this frame (Infinity: to the end). */
  advanceReplay(budgetMs) {
    const R = this.replaying;
    if (!R) return;
    const t0 = performance.now();
    const n = R.log.events.length;
    while (R.i < n && performance.now() - t0 < budgetMs) {
      const ev = R.log.events[R.i];
      if (!this.replayStep(ev)) R.failed++;
      if (ev[0] === "r" || ev[0] === "a") [R.tx, R.ty] = [ev[1], ev[2]];
      else if (ev[0] === "l") [R.tx, R.ty] = [ev[3], ev[4]];
      R.i++;
    }
    if (R.tx !== null) {
      const r = this.renderer;
      r.camX += (R.tx + 0.5 - r.camX) * 0.15;
      r.camY += (R.ty + 0.5 - r.camY) * 0.15;
    }
    const secs = Math.floor((this.tickNo * CONFIG.TICK_MS) / 1000);
    const clock = `${Math.floor(secs / 3600)}:${String(Math.floor(secs / 60) % 60).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
    this.ui.restoreInfo.textContent = `${Math.floor((100 * R.i) / Math.max(1, n))}%${R.ticks ? ` · ${clock}` : ""}`;
    this.ui.restoreFill.style.width = `${(100 * R.i) / Math.max(1, n)}%`;
    if (R.i < n) return;
    // done: this game is that slot again, rewritten if some actions no longer apply
    this.replaying = null;
    this.endReplay();
    this.ui.restoreBar.classList.remove("show");
    this.slot = R.slot;
    this.saved = 0;
    this.autosave = true;
    this.persist();
    this.flashToast(
      R.failed
        ? `💾 Restored — ${R.failed} old action${R.failed === 1 ? "" : "s"} no longer apply under the current rules`
        : `💾 Restored ${R.log.seed} — ▶ to continue`,
      R.failed ? "warn" : "success",
      3200
    );
  }

  syncRulesRow() {
    this.ui.rulesRow.style.display = this.ui.modeSelect.value === "kingdom" ? "" : "none";
    this.ui.recallRow.style.display = this.ui.rulesRow.style.display;
  }

  /** Warns in the New world form when the world it would start has a save (Start replaces it). */
  syncSaveNote() {
    const text = this.ui.seedInput.value.trim();
    let slot = null;
    if (/^[0-9a-z]{1,7}$/i.test(text)) {
      slot = Saves.get(worldKey({
        seed: (parseInt(text, 36) >>> 0).toString(36).toUpperCase(),
        mode: this.ui.modeSelect.value,
        rules: this.ui.rulesSelect.value,
        density: parseFloat(this.ui.densitySelect.value),
        ramp: this.ui.rampSelect.value,
        goal: parseInt(this.ui.goalSelect.value, 10),
        ...(this.ui.modeSelect.value === "kingdom" ? this.extras : {})
      }));
    }
    const m = slot ? Math.floor(slot.playedMs / 60000) : 0;
    const played = m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
    this.ui.saveNote.textContent = slot
      ? `💾 This world has a save (${slot.header.mode === "kingdom" ? played + ", " : ""}${slot.events.toLocaleString()} actions). Start begins it again and replaces the save — use Saves to continue it.`
      : "";
  }

  /** The age the chosen density and ramp make (Dawn … Dusk), under the two selects. */
  syncAgeLine() {
    const name = ageName(parseFloat(this.ui.densitySelect.value), this.ui.rampSelect.value);
    const note = { Dawn: "the first age", Dusk: "the last age" }[name] || "";
    this.ui.ageLine.innerHTML = name ? `Age: <b>${name}</b>${note ? ` — ${note}` : ""}` : "";
  }

  /** New world sheet, pre-set to the current world; `replay` fills in its seed. */
  openNewWorld(replay) {
    const w = this.world;
    this.ui.modeSelect.value = w.mode;
    this.ui.rulesSelect.value = w.rules;
    this.ui.goalSelect.value = String(w.goal);
    this.ui.densitySelect.value = String(w.density);
    const ramp = Object.keys(CONFIG.DENSITY_RAMPS).find((k) => CONFIG.DENSITY_RAMPS[k] === w.ramp);
    if (ramp) this.ui.rampSelect.value = ramp;
    this.ui.seedInput.value = replay ? formatSeed(w.seed) : "";
    this.ui.seedError.textContent = "";
    this.syncRulesRow();
    this.syncAgeLine();
    this.syncSaveNote();
    this.openModal(this.ui.newWorldModal);
  }

  startNewWorld() {
    const text = this.ui.seedInput.value.trim();
    let seed = randomSeed();
    if (text) {
      const n = /^[0-9a-z]{1,7}$/i.test(text) ? parseInt(text, 36) : NaN;
      if (!(n >= 0 && n <= 0xffffffff)) {
        this.ui.seedError.textContent = "A seed is up to 7 letters/digits, like the one shown in the stats.";
        return;
      }
      seed = n >>> 0;
    }
    this.closeModal();
    this.resetGame(parseFloat(this.ui.densitySelect.value), seed);
  }

  // Start over: drop this world's save and begin it again with the same settings and the same
  // first click, like loading its link fresh (F5 would restore the save instead).
  startOver() {
    const start = this.world.firstClick;
    if (this.slot) Saves.remove(this.slot);
    this.slot = null;
    this.resetGame(this.world.density, this.world.seed);
    if (start) {
      this.urlStart = { gx: start.gx, gy: start.gy };
      this.applyStart();
    }
    this.flashToast("↻ The same world, from the same first cell", "success", 1800);
  }

  // Copies a link that reproduces this world (seed, settings and first click).
  copySeed() {
    const seed = this.world.seed.toString(36).toUpperCase();
    this.writeUrl();
    const link = location.href;
    const done = () => this.flashToast(`📋 Link to seed ${seed} copied`, "success", 1800);
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(link).then(done, () => this.flashToast(`Seed: ${seed}`, "success", 3000));
    } else {
      this.flashToast(`Seed: ${seed}`, "success", 3000);
    }
  }

  selectedRamp() {
    return CONFIG.DENSITY_RAMPS[this.ui.rampSelect.value] ?? CONFIG.DENSITY_RAMPS.normal;
  }
  // Real pause (kingdom): the clock stops and the board takes no game actions;
  // panning and zooming still work.
  setPaused(paused) {
    if (this.stale) this.markStale();
    this.paused = paused;
    const btn = this.ui.pauseBtn;
    btn.classList.toggle("active", paused);
    btn.title = paused ? "Resume" : "Pause";
    btn.setAttribute("aria-label", btn.title);
    btn.setAttribute("aria-pressed", String(paused));
    document.body.classList.toggle("paused", paused);
    this.openDrawer(paused); // the details drawer opens with the pause, closes with play
    if (paused) this.renderer.selected = null;
    else this.showMapView(false);
  }

  /** The top bar's details drawer (grain, age, density, cell...). */
  openDrawer(open) {
    document.body.classList.toggle("hud-open", open);
    this.ui.hudHandle.setAttribute("aria-expanded", String(open));
  }

  /**
   * Theme: a personal choice, kept on this device (localStorage). A ?theme= link sets it too;
   * it is not part of the world, so writeUrl() leaves it out and logs never see it.
   */
  initTheme() {
    let name = null;
    const q = new URLSearchParams(location.search).get("theme");
    if (q && THEMES[q]) name = q;
    else {
      try {
        const saved = localStorage.getItem("infinite-sands-theme");
        if (saved && THEMES[saved]) name = saved;
      } catch {
        // storage unavailable (private mode, sandbox): the default theme it is
      }
    }
    this.applyTheme(name || "night", Boolean(q && THEMES[q]));
  }

  applyTheme(name, save = true) {
    if (this.stale) this.markStale();
    setTheme(name);
    this.ui.themeBtn.textContent = `Theme: ${T.label}`;
    if (!save) return;
    try {
      localStorage.setItem("infinite-sands-theme", T.name);
    } catch {
      // not kept: fine
    }
  }

  /** Reads world settings from the URL into the New world controls; returns { seed, start }. */
  readUrl() {
    const q = new URLSearchParams(location.search);
    const pick = (sel, val, allowed) => {
      if (val && allowed.includes(val)) sel.value = val;
    };
    pick(this.ui.modeSelect, q.get("mode"), ["classic", "kingdom"]);
    pick(this.ui.rulesSelect, q.get("rules"), ["live", "chunks"]);
    pick(this.ui.goalSelect, q.get("goal"), ["6", "7", "8"]);
    pick(this.ui.recallSelect, q.get("recall"), ["on", "off"]);
    // Hidden: kin=N sends expeditions of N explorers (⚑ replaces 🧭); fee=N memories per cell
    // the solver or an expedition opens (default CONFIG.ASSIST_FEE).
    const num = (v, lo, hi) => (/^\d{1,3}$/.test(v || "") && +v >= lo && +v <= hi ? +v : undefined);
    const fee = num(q.get("fee"), 0, 999);
    this.extras = { kin: num(q.get("kin"), 1, 16), fee: fee === CONFIG.ASSIST_FEE ? undefined : fee };
    pick(this.ui.rampSelect, q.get("ramp"), Object.keys(CONFIG.DENSITY_RAMPS));
    const dens = { intermediate: "0.15625", expert: "0.20625" }[q.get("density")];
    if (dens) this.ui.densitySelect.value = dens;
    let seed;
    const sq = q.get("seed");
    if (sq && /^[0-9a-z]{1,7}$/i.test(sq) && parseInt(sq, 36) <= 0xffffffff) seed = parseInt(sq, 36) >>> 0;
    let start = null;
    const m = /^(-?\d+)_(-?\d+)$/.exec(q.get("start") || "");
    if (m) start = { gx: parseInt(m[1], 10), gy: parseInt(m[2], 10) };
    return { seed, start };
  }

  /** Mirrors the current world (and, once made, its first click) into the address bar. */
  writeUrl() {
    const w = this.world;
    const q = new URLSearchParams();
    q.set("seed", w.seed.toString(36).toUpperCase());
    q.set("mode", w.mode);
    if (w.mode === "kingdom") q.set("rules", w.rules);
    q.set("density", w.density === 0.20625 ? "expert" : "intermediate");
    q.set("ramp", Object.keys(CONFIG.DENSITY_RAMPS).find((k) => CONFIG.DENSITY_RAMPS[k] === w.ramp) || "normal");
    if (w.goal) q.set("goal", String(w.goal));
    if (w.mode === "kingdom" && !this.recall) q.set("recall", "off");
    if (w.mode === "kingdom" && this.kin) q.set("kin", String(this.kin));
    if (w.mode === "kingdom" && this.fee !== CONFIG.ASSIST_FEE) q.set("fee", String(this.fee));
    if (w.firstClick) q.set("start", `${w.firstClick.gx}_${w.firstClick.gy}`);
    const next = `?${q.toString()}`;
    if (next !== location.search) history.replaceState(null, "", next);
  }

  /** Applies a pending autostart: centres on the cell and makes it the first click. */
  applyStart() {
    const s = this.urlStart;
    this.urlStart = null;
    if (!s || this.world.firstMoveDone) return;
    this.renderer.camX = s.gx + 0.5;
    this.renderer.camY = s.gy + 0.5;
    this.act(["r", s.gx, s.gy]);
    this.syncHUD();
  }

  resetGame(density = this.world.density, seed = randomSeed()) {
    this.world.reset(
      density,
      seed,
      this.selectedRamp(),
      this.ui.modeSelect.value,
      this.ui.rulesSelect.value,
      parseInt(this.ui.goalSelect.value, 10)
    );
    this.startMemories();
    this.won = false;
    this.lastRelics = 0;
    this.lastHeld = 0;
    this.heldRelics = new Set();
    this.renderer.selected = null;
    this.fallen = false;
    this.ui.fallen.classList.remove("show");
    document.body.dataset.mode = this.world.mode;
    document.body.dataset.rules = this.world.rules;
    this.setPaused(false);
    this.realm.reset();
    this.tickNo = 0;
    this.tickAccum = 0;
    this.elapsedMs = 0;
    this.renderer.trail.length = 0;
    this.renderer.popups.length = 0;
    this.lastHits = 0;
    this.clearToasts();
    this.armyHistory = [];
    this.stopAssist(null);
    if (this.pingArmed) this.armPing(false);
    this.newLog();
    this.slot = null;
    this.saved = 0;
    this.autosave = true;
    this.syncHUD();
  }
  syncHUD() {
    this.writeUrl();
    this.syncRelics();
    this.ui.clearedStat.textContent = this.world.clearedCount;
    this.ui.chunksStat.textContent = this.world.chunks.size;
    this.ui.zoomStat.textContent = `${Math.round(this.renderer.zoom * 100)}%`;
    this.ui.zoomInBtn.disabled = this.renderer.zoom >= CONFIG.MAX_ZOOM - 0.01;
    this.ui.zoomOutBtn.disabled = this.renderer.zoom <= CONFIG.MIN_ZOOM + 0.01;
    this.ui.seedStat.textContent = formatSeed(this.world.seed);
    const rampKey = Object.keys(CONFIG.DENSITY_RAMPS).find((k) => CONFIG.DENSITY_RAMPS[k] === this.world.ramp) || "normal";
    this.ui.ageStat.textContent = ageName(this.world.density, rampKey);
    let mine = 0;
    let enemy = 0;
    let army = 0;
    for (const v of this.realm.settlements()) {
      if (v.owner === "player") {
        mine++;
        army += v.units;
      } else if (v.owner === "enemy") enemy++;
    }
    this.ui.townsStat.innerHTML = `<span class="own">${mine}</span>·<span class="foe">${enemy}</span>`;
    let foes = 0;
    for (const v of this.realm.settlements()) if (v.owner === "enemy") foes += v.units;
    // Trend over the last 15 s (5 ticks): sampled per tick in runTick.
    const h = this.armyHistory || [];
    const old = h.length ? h[0] : null;
    const trend = (now, then) => {
      if (then === null || then === undefined || now === then) return "";
      const d = now - then;
      return ` <small class="${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"}${Math.abs(d)}</small>`;
    };
    this.ui.armyStat.innerHTML = `${army}${trend(army, old && old.army)}`;
    this.ui.enemyStat.innerHTML = `${foes}${trend(foes, old && old.foes)}`;
    this.syncLairs();
    this.syncClock();
    this.ui.heartStat.innerHTML = CONFIG.HEARTLAND.map(([cx, cy]) => {
      const st = this.heartlandStatus(cx, cy);
      return `<i class="${st === "tainted" ? "foe" : st === "clean" ? "own" : ""}"></i>`;
    }).join("");
    const wrathful = this.world.mode === "kingdom" && this.world.rules === "live";
    const shown = wrathful ? this.world.wrath() : this.world.hits;
    this.ui.hitsStat.textContent = shown;
    this.ui.hitsStat.classList.toggle("danger", shown > 0);
    this.ui.hitsLabel.textContent = wrathful ? "Wrath" : "Hits";
    if (wrathful) {
      let held = 0;
      for (const v of this.world.charges.values()) held += v;
      this.ui.hitsStat.parentElement.title = `The sand's wrath: ${shown} = ${this.world.hits} mines hit − ${this.world.calm} calm. Every breach strikes with it, and an offering costs it`;
      this.ui.hitsLedger.textContent = this.world.hits;
      this.ui.calmStat.textContent = this.world.calm;
      this.ui.calmStat.parentElement.title = `Calm spent: ${this.world.calm}${held ? `; calm held: ${held} in ${this.world.charges.size} glowing high numbers of restored provinces (tap one to spend it)` : ""}`;
    } else this.ui.hitsStat.parentElement.title = "Mines hit: each one disturbs the Sandborn";
    this.ui.solvedStat.textContent = this.world.solvedChunks;
    if (!this.kin && this.marks) this.syncAssistBtn(); // the slots follow your towns
    this.ui.journalStat.textContent = this.journal.size;
    this.ui.journalStat.parentElement.title = `Echoes: ${this.journal.size} towns of ${formatSeed(this.world.seed)} reached in any age or save${this.recall ? "" : " (forgotten in this run: a clean run)"}`;
    this.ui.resourcesStat.textContent = this.world.balance;
    const parts = [];
    for (let d = 1; d <= 8; d++) if (this.world.resources[d]) parts.push(`${d}s ×${this.world.resources[d]}`);
    this.ui.resourcesBox.title =
      `Memories: ${this.world.claimedTotal} gathered${parts.length ? " (" + parts.join(", ") + ")" : ""}` +
      `, ${this.world.spent} spent on the solver, pings and offerings`;
    // (Live Kingdom: processHits says what the breach costs instead.)
    if (this.world.hits > this.lastHits && !(this.world.mode === "kingdom" && this.world.rules === "live")) this.flashToast("💥 Mine hit — keep going!", "danger");
    this.lastHits = this.world.hits;
  }
  // Toasts stack (newest at the bottom, at most 4): none replaces another, each leaves
  // on its own time. The same text again just stays up longer.
  flashToast(text, kind, ms = 1400) {
    if (this.replaying) return;
    const box = this.ui.toasts;
    let el = [...box.children].find((c) => c.textContent === text && !c.classList.contains("gone"));
    if (el) {
      clearTimeout(el.timer);
      box.appendChild(el);
    } else {
      el = document.createElement("div");
      el.className = `toast show ${kind || ""}`;
      el.textContent = text;
      box.appendChild(el);
      const live = [...box.children].filter((c) => !c.classList.contains("gone"));
      for (const old of live.slice(0, Math.max(0, live.length - 4))) {
        clearTimeout(old.timer);
        old.remove();
      }
    }
    el.timer = setTimeout(() => el.remove(), ms);
  }

  clearToasts() {
    for (const el of [...this.ui.toasts.children]) {
      clearTimeout(el.timer);
      el.remove();
    }
  }
  // One kingdom tick: towns act on their own; show what happened.
  // Applies what the reveals since the last update caused: pockets, towns, raids, solved chunks.
  // Logged as "u" when there was anything to do, so reruns process at the same moments.
  processUpdate() {
    const w = this.world;
    if (!w.revealedLog.length && !w.hitLog.length && !w.solvedLog.length) return;
    this.log.events.push(["u"]);
    const log = w.drainRevealed();
    // Classic mode has no settlements/roads/clusters; the logs are just discarded.
    if (w.mode === "kingdom") {
      if (this.realm.update(log)) this.syncHUD();
      this.noteTowns();
      this.processHits(); // after the realm update, so a town founded by the same reveal counts
    } else {
      w.drainHits();
      if (log.length && w.goal) this.syncHUD(); // relic toasts / victory in Classic
    }
    // After the road graph, so settlements founded by the clearing reveal get settled too.
    this.processSolved();
    if (w.mode === "kingdom") this.refreshEchoes(); // after the cleared-province toast
  }

  // ---- Action log (game.log): every world change in order, for exact reruns (game.replay) ----
  // Events: ["r", x, y, tag] tap reveal · ["l", x0, y0, x1, y1, tags] swipe segment · ["c", x, y] claim ·
  // (tags, see clickTag: s first click · d deducible · g guess · b blind · m provable mine · e echo)
  // ["A", "S1E1"] solver asked to sweep a province · ["a", x, y, fee] solver click ·
  // ["p", x, y, fee] dowsing ping · ["b", x, y, fee] lair bribed ·
  // ["k", town] attack · ["m", from, to] move ·
  // ["w", x, y] a charged 6, 7 or 8 calms the wrath ·
  // ["R", x, y] an echo returned by itself (old logs) ·
  // ["u"] reveal processing (towns, raids) · ["t"] kingdom tick (3 s).
  newLog() {
    const w = this.world;
    this.log = {
      v: 1,
      seed: w.seed.toString(36).toUpperCase(),
      mode: w.mode,
      rules: w.rules,
      density: w.density,
      ramp: this.ui.rampSelect.value,
      goal: w.goal,
      recall: w.mode === "kingdom" ? this.recall : undefined,
      kin: w.mode === "kingdom" && this.kin ? this.kin : undefined,
      fee: w.mode === "kingdom" && this.fee !== CONFIG.ASSIST_FEE ? this.fee : undefined,
      events: []
    };
  }

  // Applies one world-changing action and logs it. Returns the action's result (null if nothing happened).
  act(ev) {
    const w = this.world;
    let out = true;
    switch (ev[0]) {
      case "r":
        // Live taps get a tag: how the click looked from what was visible (reruns keep theirs).
        if (ev.length === 3) ev.push(this.clickTag(ev[1], ev[2]));
        w.revealCell(ev[1], ev[2]);
        break;
      case "l": {
        // A swipe segment: one tag per closed cell it opened, in order ("" if it opened none).
        const tagging = ev.length === 5;
        let tags = "";
        walkLine(ev[1], ev[2], ev[3], ev[4], (x, y) => {
          if (tagging && !w.getCellState(x, y).revealed) tags += this.clickTag(x, y);
          w.revealCell(x, y);
        });
        if (tagging) ev.push(tags);
        break;
      }
      case "a":
        w.spent += ev[3] || 0;
        w.revealCell(ev[1], ev[2]);
        break;
      case "c": // a claim by hand (old logs: towns collect on their own now)
        out = w.claimMine(ev[1], ev[2]);
        if (out) out.gains = this.realm.reinforceFromHarvest(out.harvested);
        break;
      case "k": // (former orders: towns act on their own now; old logs' orders no longer apply)
        out = null;
        if (out && out.captured) {
          const v = this.realm.get(ev[1]);
          out.purified = this.realm.chunkSecured(v.cx, v.cy) && w.purifyChunk(v.cx, v.cy);
        }
        break;
      case "m":
        out = null;
        break;
      case "w": // a charged 7 or 8 (or a 6 of a goal-6 world) calms the wrath (spendCalm)
        out = w.spendCharge(ev[1], ev[2]);
        // old logs: a 6 tapped when 6s still charged (they calm on restoration now): nothing to do
        if (!out && w.goal !== 6 && w.getCellState(ev[1], ev[2]).revealed && w.countAdjacentMines(ev[1], ev[2]) === 6) out = { value: 0, calmed: 0 };
        if (!out) return null;
        break;
      case "R": // old logs: an echo returned by itself (now it is called by a tap, see refreshEchoes)
        if (w.getCellState(ev[1], ev[2]).revealed) return null;
        w.revealCell(ev[1], ev[2]);
        this.recalled++;
        break;
      case "A": // the player asked the solver to sweep this province: a marker, changes nothing
        break;
      case "b": // offering: pay to pacify the active lair at (x, y), at its current price
        // (a replay takes the price it was paid then: the rules for it may have changed since)
        if ((!this.replaying && !this.rerunning && (ev[3] || 0) < w.offeringCost(ev[1], ev[2])) || w.balance < ev[3]) return null;
        out = w.pacifyLair(ev[1], ev[2]);
        if (out) w.spent += ev[3] || 0;
        break;
      case "p": {
        // Dowsing ping from (x, y): a compass cone towards the nearest unopened relic.
        const t = w.nearestUnfoundRelic(ev[1], ev[2]);
        if (!t) return null;
        w.spent += ev[3] || 0;
        const a = Math.atan2(t.gy - ev[2], t.gx - ev[1]);
        const sector = ((Math.round(a / (Math.PI / 8)) % 16) + 16) % 16;
        out = { gx: ev[1], gy: ev[2], sector, born: performance.now() };
        w.pings.push(out);
        break;
      }
      default:
        return null;
    }
    if (!out) return null;
    this.log.events.push(ev);
    return out;
  }

  // "s" first click · "d" deducible · "g" guess next to numbers · "b" blind · "m" a provable mine ·
  // "e" an echo called (a remembered seat: safe).
  clickTag(x, y) {
    if (!this.world.firstMoveDone) return "s";
    if (this.stirring && this.stirring.has(x * 1048576 + y)) return "e";
    return classifyCell(this.assistView(), x, y, CONFIG.CHUNK_SIZE);
  }

  /** Downloads game.log as a JSON file (call from the browser console: game.exportLog()). */
  exportLog() {
    const text = JSON.stringify(this.log);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = `infinite-mines-${this.log.seed}-${this.log.events.length}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    return `${this.log.events.length} events, ${text.length} bytes`;
  }

  /**
   * Reruns a log (object or JSON text) from scratch: same world, same actions, same
   * processing moments, so towns, raids and battles come out the same. Kingdom ends paused.
   */
  replay(log) {
    if (typeof log === "string") log = JSON.parse(log);
    this.beginReplay(log);
    this.rerunning = true;
    let diverged = -1;
    log.events.forEach((ev, i) => {
      if (!this.replayStep(ev) && diverged < 0) diverged = i;
    });
    this.rerunning = false;
    this.endReplay();
    this.autosave = false; // a console rerun is not a saved game (until you start a new one)
    return diverged < 0 ? `replayed ${log.events.length} events, identical` : `diverged at event ${diverged}`;
  }

  beginReplay(log) {
    this.stopAssist(null);
    this.closeModal();
    this.ui.modeSelect.value = log.mode;
    this.ui.rulesSelect.value = log.rules;
    this.ui.rampSelect.value = log.ramp;
    this.ui.goalSelect.value = String(log.goal);
    this.ui.densitySelect.value = String(log.density);
    this.ui.recallSelect.value = log.recall === false ? "off" : "on";
    this.extras = { kin: log.kin, fee: log.fee };
    this.resetGame(log.density, parseInt(log.seed, 36) >>> 0);
  }

  /** Reruns one logged event; false if it no longer does the same (e.g. the rules changed). */
  replayStep(ev) {
    const before = this.log.events.length;
    if (ev[0] === "u") this.processUpdate();
    else if (ev[0] === "t") this.runTick();
    else this.act(ev);
    return JSON.stringify(this.log.events.slice(before)) === JSON.stringify([ev]);
  }

  endReplay() {
    this.processUpdate();
    for (const p of this.world.pings) p.born = -Infinity; // replayed pings are long gone
    this.elapsedMs = this.tickNo * CONFIG.TICK_MS;
    this.tickAccum = 0;
    if (!this.replaying && !this.ui.restoreBar.classList.contains("show")) {
      const first = this.world.firstClick;
      if (first) {
        this.renderer.camX = first.gx + 0.5;
        this.renderer.camY = first.gy + 0.5;
      }
    }
    if (this.world.mode === "kingdom" && !this.fallen) this.setPaused(true);
    this.syncHUD();
    this.syncClock();
  }

  runTick() {
    this.log.events.push(["t"]);
    this.tickNo++;
    // Sample both armies for the 15 s trend in the HUD.
    let army = 0;
    let foes = 0;
    for (const v of this.realm.settlements()) {
      if (v.owner === "player") army += v.units;
      else if (v.owner === "enemy") foes += v.units;
    }
    this.armyHistory = (this.armyHistory || []).concat({ army, foes }).slice(-Math.round(15000 / CONFIG.TICK_MS));
    const r = this.renderer;
    let lost = 0;
    let won = 0;
    const lostIn = new Set(); // provinces where towns fell this tick
    for (const ev of this.realm.tick(this.tickNo)) {
      if (ev.kind === "collect") {
        for (const { id, units } of ev.gains) {
          const town = this.realm.get(id);
          r.addPopup(town.gx, town.gy, ev.side === "player" ? `+${units}⚑` : `+${units}☠`, true);
        }
      } else if (ev.kind === "fester") {
        const town = this.realm.get(ev.town);
        r.addPopup(town.gx, town.gy, "+1☠", true);
      } else if (ev.kind === "upkeep") {
        const town = this.realm.get(ev.town);
        r.addPopup(town.gx, town.gy, "−1", true);
      } else if (ev.kind === "raid") {
        this.renderer.addPopup(ev.lair.gx, ev.lair.gy, `${ev.lair.bonus}☠`);
        if (this.showRaid(ev)) {
          lost++;
          const t = this.realm.get(ev.town);
          lostIn.add(townName(this.world.seed, t.gx, t.gy));
        }
      } else if (ev.kind === "attack") {
        const t = this.realm.get(ev.target);
        r.addPopup(t.gx, t.gy, ev.captured ? `⚔${ev.force}>${ev.defenders}` : `⚔${ev.force}≤${ev.defenders}`);
        if (ev.captured && ev.side === "enemy") {
          lost++;
          lostIn.add(townName(this.world.seed, t.gx, t.gy));
        }
        if (ev.captured && ev.side === "player") won++;
      }
    }
    if (lost) this.flashToast(`👁 ${this.townList([...lostIn])} ${lostIn.size === 1 ? "is" : "are"} possessed by the Sandborn now`, "danger", 2400);
    else if (won) this.flashToast(`🏰 Your armies took ${won} town${won === 1 ? "" : "s"}`, "success", 1600);
    this.checkFall();
    this.syncHUD();
  }

  /**
   * Heartland chunk status for the HUD and the fall: chunk rules use the chunk's own
   * status; live rules look at its towns ("clean" = has a green town, "tainted" =
   * only amber towns, "open" = no towns yet).
   */
  heartlandStatus(cx, cy) {
    if (this.world.rules !== "live") return this.world.chunkStatus(cx, cy);
    let any = false;
    for (const c of this.realm.settlements()) {
      if (c.cx !== cx || c.cy !== cy) continue;
      if (c.owner === "player") return "clean";
      any = true;
    }
    return any ? "tainted" : "open";
  }

  checkFall() {
    if (this.fallen || this.world.mode !== "kingdom") return;
    const st = CONFIG.HEARTLAND.map(([cx, cy]) => this.heartlandStatus(cx, cy));
    const fallen =
      this.world.rules === "live"
        ? st.includes("tainted") && !st.includes("clean") // the heartland has towns, none of them yours
        : st.every((x) => x === "tainted");
    if (fallen) this.fall();
  }

  // Popups for a raid event; returns true if the raid captured a town.
  showRaid(ev) {
    if (!ev) return false;
    const t = this.realm.get(ev.town);
    if (ev.joined) {
      this.renderer.addPopup(t.gx, t.gy, `+${ev.force}☠`);
      return false;
    }
    this.renderer.addPopup(t.gx, t.gy, ev.captured ? `⚔${ev.force}>${ev.defenders}` : `⚔${ev.force}≤${ev.defenders}`);
    return !!ev.captured;
  }

  // Live rules: a mine hit opens a breach, but the first strike waits for the next wave (every
  // LAIR_WAVE_EVERY_SEC): "you messed up — pay, or this is what happens". Then every wave strikes
  // with the kingdom's hits so far, until the breach is paid for or its province cleared.
  processHits() {
    const hits = this.world.drainHits();
    if (hits.length === 0 || this.world.mode !== "kingdom" || this.world.rules !== "live") return;
    const n = this.world.wrath();
    for (const h of hits) this.renderer.addPopup(h.gx, h.gy, `${n}☠`);
    if (!this.replaying && !this.rerunning) {
      const last = hits[hits.length - 1];
      const due = Math.ceil(this.lairDue({}));
      this.flashToast(`☠ A breach at ${cellAddress(last.gx, last.gy)}: offer ${this.world.offeringCost(last.gx, last.gy)}, or it strikes with ${n} in ${due}s — tap it`, "danger", 3200);
    }
    this.syncHUD();
  }

  // Click on open ground: attack an enemy settlement with every road-connected
  // garrison, or select one of yours and click a road neighbour to move units.
  // ---- Province map (corner panel) ----
  setupMinimap() {
    this.minimap = new ProvinceMap(this.ui.minimapCanvas);
    this.minimap.resize(220, 220);
    this.minimapAt = 0;
    this.showMinimap(window.innerWidth >= 900); // phones get their own map view later
    this.ui.mapBtn.addEventListener("click", () => this.showMinimap(!this.minimapOn));
    window.addEventListener("keydown", (e) => {
      if ((e.key === "m" || e.key === "M") && !this.modal && !(e.target instanceof HTMLInputElement)) this.showMinimap(!this.minimapOn);
    });
    const c = this.ui.minimapCanvas;
    const local = (e) => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    let drag = null;
    // Click to jump there; drag to pan the main view (the map follows it).
    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, moved: false };
    });
    c.addEventListener("pointermove", (e) => {
      const [px, py] = local(e);
      const at = this.minimap.provinceAt(px, py);
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        if (drag.moved) {
          const k = CONFIG.CHUNK_SIZE / this.minimap.tile;
          this.renderer.camX -= dx * k;
          this.renderer.camY -= dy * k;
          drag.x = e.clientX;
          drag.y = e.clientY;
        }
      }
      this.minimap.hover = { cx: at.cx, cy: at.cy };
      const p = this.minimapSummary && this.minimapSummary.get(`${at.cx},${at.cy}`);
      this.ui.minimapTip.textContent = describeProvince(p, this.world.seed, at.cx, at.cy);
      this.ui.minimapTip.classList.add("show");
      this.minimapAt = 0;
    });
    c.addEventListener("pointerup", (e) => {
      if (drag && !drag.moved) {
        const [px, py] = local(e);
        const at = this.minimap.provinceAt(px, py);
        this.renderer.camX = at.gx;
        this.renderer.camY = at.gy;
      }
      drag = null;
      this.minimapAt = 0;
    });
    c.addEventListener("pointerleave", () => {
      this.minimap.hover = null;
      this.ui.minimapTip.classList.remove("show");
      this.minimapAt = 0;
    });
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const t = this.minimap.tile * (e.deltaY < 0 ? 1.15 : 1 / 1.15);
        this.minimap.tile = Math.min(72, Math.max(8, t));
        this.minimapAt = 0;
      },
      { passive: false }
    );
  }

  showMinimap(on) {
    this.minimapOn = on;
    document.body.classList.toggle("map-on", on);
    this.ui.mapBtn.textContent = `Map: ${on ? "On" : "Off"}`;
    this.ui.mapBtn.classList.toggle("active", on);
    this.minimapAt = 0;
  }

  // Redrawn a few times a second (cheap: one pass over chunks, towns and relics).
  drawMinimap(now) {
    if (!this.minimapOn || now - this.minimapAt < 150) return;
    this.minimapAt = now;
    this.stale.minimap = false;
    const r = this.renderer;
    const tilePx = CONFIG.BASE_TILE * r.zoom;
    this.minimap.centerX = r.camX;
    this.minimap.centerY = r.camY;
    this.minimapSummary = summarizeProvinces(this.world, this.world.mode === "kingdom" ? this.realm : null, this.rememberedTowns());
    this.minimap.draw(this.minimapSummary, this.world.seed, { camX: r.camX, camY: r.camY, viewW: r.width / tilePx, viewH: r.height / tilePx });
  }

  // ---- Full-screen province map (while paused): its own camera, drag / wheel / pinch ----
  setupMapView() {
    this.mapView = new ProvinceMap(this.ui.mapViewCanvas);
    this.mapViewOn = false;
    this.ui.mapViewBtn.addEventListener("click", () => this.showMapView(!this.mapViewOn));
    window.addEventListener("resize", () => this.mapViewOn && this.mapView.resize(window.innerWidth, window.innerHeight));
    const c = this.ui.mapViewCanvas;
    const pts = new Map(); // active pointers
    let moved = false;
    let pinch = 0;
    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = false;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    c.addEventListener("pointermove", (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      const m = this.mapView;
      if (pts.size === 1) {
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
        m.centerX -= (dx / m.tile) * CONFIG.CHUNK_SIZE;
        m.centerY -= (dy / m.tile) * CONFIG.CHUNK_SIZE;
      }
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch > 0) m.tile = Math.min(120, Math.max(10, m.tile * (d / pinch)));
        pinch = d;
        moved = true;
      }
      this.drawMapView();
    });
    const up = (e) => {
      const was = pts.has(e.pointerId);
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = 0;
      if (was && !moved && e.type === "pointerup" && pts.size === 0) {
        // Tap: go there and back to the board (still paused).
        const at = this.mapView.provinceAt(e.clientX, e.clientY);
        this.renderer.camX = at.gx;
        this.renderer.camY = at.gy;
        this.showMapView(false);
      }
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const m = this.mapView;
        m.tile = Math.min(120, Math.max(10, m.tile * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        this.drawMapView();
      },
      { passive: false }
    );
  }

  showMapView(on) {
    if (this.stale) this.markStale();
    if (on && !this.paused) return;
    this.mapViewOn = on;
    document.body.classList.toggle("mapview-on", on);
    this.ui.mapViewBtn.textContent = on ? "▦ Board" : "🗺 Map";
    if (on) {
      const m = this.mapView;
      m.resize(window.innerWidth, window.innerHeight);
      m.centerX = this.renderer.camX;
      m.centerY = this.renderer.camY;
      m.tile = window.innerWidth < 700 ? 44 : 56;
      this.drawMapView();
    }
  }

  drawMapView() {
    if (!this.mapViewOn) return;
    const r = this.renderer;
    const tilePx = CONFIG.BASE_TILE * r.zoom;
    const summary = summarizeProvinces(this.world, this.world.mode === "kingdom" ? this.realm : null, this.rememberedTowns());
    this.mapView.draw(summary, this.world.seed, { camX: r.camX, camY: r.camY, viewW: r.width / tilePx, viewH: r.height / tilePx });
  }

  // ---- Solver assist: deduction-only sweeping of one province ----
  /**
   * Dock outline: one SVG path around the strip and, when shown, the raised middle that
   * holds the dowsing/solver pair — the same margin around every button, round caps and
   * smooth concave joins. Redrawn only when the layout changes.
   */
  layoutDock() {
    const dock = document.querySelector(".dock");
    const path = dock && dock.querySelector(".dock-shape path");
    if (!path) return;
    const d = dock.getBoundingClientRect();
    if (!d.width) return;
    const m = 6; // margin around buttons (matches the dock padding)
    const f = 12; // radius of the concave joins
    // Path coordinates: the dock's border box, with 0.5 offsets for a crisp 1px stroke.
    const x0 = 0.5;
    const y0 = 0.5;
    const x1 = d.width - 0.5;
    const y1 = d.height - 0.5;
    const R = (y1 - y0) / 2;
    const tools = [...dock.querySelectorAll(".dock-tools .dock-btn")]
      .map((b) => b.getBoundingClientRect())
      .filter((r) => r.width > 0);
    let p = `M ${x0 + R} ${y0} `;
    if (tools.length) {
      const hl = Math.min(...tools.map((r) => r.left)) - d.left - m;
      const hr = Math.max(...tools.map((r) => r.right)) - d.left + m;
      const ht = Math.min(...tools.map((r) => r.top)) - d.top - m;
      const rt = Math.min((hr - hl) / 2, tools[0].height / 2 + m);
      p +=
        `L ${hl - f} ${y0} A ${f} ${f} 0 0 0 ${hl} ${y0 - f} ` +
        `L ${hl} ${ht + rt} A ${rt} ${rt} 0 0 1 ${hl + rt} ${ht} ` +
        `L ${hr - rt} ${ht} A ${rt} ${rt} 0 0 1 ${hr} ${ht + rt} ` +
        `L ${hr} ${y0 - f} A ${f} ${f} 0 0 0 ${hr + f} ${y0} `;
    }
    p += `L ${x1 - R} ${y0} A ${R} ${R} 0 0 1 ${x1 - R} ${y1} L ${x0 + R} ${y1} A ${R} ${R} 0 0 1 ${x0 + R} ${y0} Z`;
    if (path.getAttribute("d") !== p) path.setAttribute("d", p);
  }

  // ---- Lairs: tap an active one to buy peace ----
  openLair(gx, gy) {
    const w = this.world;
    const size = CONFIG.CHUNK_SIZE;
    const next = w.wrath();
    const cost = w.offeringCost(gx, gy);
    const where = this.place(Math.floor(gx / size), Math.floor(gy / size));
    this.ui.lairTitle.textContent = `☠ Breach at ${cellAddress(gx, gy)}`;
    this.ui.lairText.textContent =
      `It strikes with ${next} in ${Math.ceil(this.lairDue(w.activeLairs().find((c) => c.gx === gx && c.gy === gy) || {}))} s, and every ${CONFIG.LAIR_WAVE_EVERY_SEC} s after, until ${where} is cleared — or an offering, and they leave for good.`;
    const can = w.balance >= cost;
    this.ui.lairPay.textContent = `Offer ${cost}`;
    this.ui.lairPay.disabled = !can;
    this.ui.lairNote.textContent =
      `${can ? `You have ${w.balance}.` : `You have ${w.balance} — not enough yet.`} ` +
      `Every hit you make raises both, the waves and the price.` +
      (w.charges.size ? ` You hold ${[...w.charges.values()].reduce((a, b) => a + b, 0)} calm in glowing 7s and 8s: tap one to lower both.` : "");
    this.lairTarget = { gx, gy, cost };
    this.openModal(this.ui.lairModal);
  }

  payLair() {
    const t = this.lairTarget;
    this.closeModal();
    if (!t) return;
    const done = this.act(["b", t.gx, t.gy, t.cost]);
    if (!done) return this.flashToast("☠ This breach takes no offering now", "warn", 2000);
    this.renderer.addPopup(t.gx, t.gy, `−${t.cost}`);
    this.flashToast(`🕊 The Sandborn of ${cellAddress(t.gx, t.gy)} accept your offering (−${t.cost})`, "success", 2600);
    this.syncHUD();
  }

  // ---- Dowsing: point towards the nearest unopened relic from a chosen spot ----
  pingFee() {
    return this.world.mode === "kingdom" ? (this.world.pings.length + 1) * CONFIG.PING_FEE_STEP : 0;
  }

  armPing(on) {
    if (on && this.pingArmed) return;
    this.pingArmed = on;
    const fee = this.pingFee();
    this.ui.pingBadge.textContent = `🔮 Tap open land to dowse for the nearest relic${fee ? ` (−${fee})` : ""}`;
    document.body.classList.toggle("ping-arming", on);
    this.ui.pingBtn.classList.toggle("active", on);
    this.ui.pingBtn.setAttribute("aria-pressed", String(on));
  }

  ping(cell) {
    // Dowse only from land you have opened: relics are triangulated from what you hold, not
    // from anywhere on the map. (Old logs' pings from closed cells still replay: act takes them.)
    if (!this.world.getCellState(cell.gx, cell.gy).revealed) {
      this.flashToast("🔮 Dowse from land you have opened — tap an open cell", "warn", 2200);
      return; // still armed: tap again
    }
    this.armPing(false);
    const fee = this.pingFee();
    if (fee > this.world.balance) return this.flashToast(`🔮 Not enough memories (${fee})`, "warn", 2000);
    const p = this.act(["p", cell.gx, cell.gy, fee]);
    if (!p) return this.flashToast(`🔮 No unopened relic within ${CONFIG.PING_RADIUS} cells`, "warn", 2400);
    const names = ["E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW", "N", "NNE", "NE", "ENE"];
    this.flashToast(`🔮 The nearest relic lies ${names[p.sector]} of ${cellAddress(cell.gx, cell.gy)}${fee ? ` (−${fee})` : ""}`, "success", 3000);
    this.syncHUD();
  }

  armAssist(on) {
    this.assistArmed = on;
    document.body.classList.toggle("assist-arming", on);
    this.syncAssistBtn();
  }

  syncAssistBtn() {
    // kin=N: the 🧭 Solver becomes ⚑ Expedition (same button, same slot in the dock)
    const exp = !!this.kin;
    const kind = exp ? `exp|${this.kin}|${this.fee}` : "solver";
    if (this.ui.assistBtn.dataset.kind !== kind) {
      this.ui.assistBtn.dataset.kind = kind;
      const label = exp ? `Expedition: send ${this.kin} of your kin to a place` : "Solver: sweep a province";
      this.ui.assistBtn.title = label;
      this.ui.assistBtn.setAttribute("aria-label", label);
      this.ui.assistBtn.innerHTML = exp
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4"/><path d="M6 4h11l-2.5 4L17 12H6"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg>';
    }
    if (exp) this.ui.assistBadge.textContent = `⚑ Tap a place for the expedition (${this.kin} kin, −${this.fee} a cell)`;
    else {
      const slots = this.solverSlots();
      const used = this.marks ? this.marks.size : 0;
      this.ui.assistBadge.textContent = `🧭 Tap a province to mark it for a solver (${used}/${slots} at work)${used ? " · 🧭 again: all stop" : ""}`;
      this.ui.assistBtn.dataset.slots = used || slots > 1 ? `${used}/${slots}` : "";
    }
    const on = this.assistArmed || !!this.assist || (!exp && this.marks && this.marks.size > 0);
    this.ui.assistBtn.classList.toggle("active", on);
    this.ui.assistBtn.setAttribute("aria-pressed", String(on));
  }

  startAssist(cell) {
    this.armAssist(false);
    if (!this.world.firstMoveDone) {
      this.flashToast("Open a cell first — the solver needs numbers to read", "warn", 2000);
      return;
    }
    const fee = this.assistFee();
    const who = this.kin ? "⚑ An expedition" : "🧭 The solver";
    if (this.world.balance < fee) {
      this.flashToast(`${who} costs ${fee} memories per cell — your towns gather them from the land you clear`, "warn", 2400);
      return;
    }
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(cell.gx / size);
    const cy = Math.floor(cell.gy / size);
    if (this.kin) {
      if (this.world.getCellState(cell.gx, cell.gy).revealed) {
        this.flashToast("⚑ That place is already open — pick one still under the sand", "warn", 2000);
        return;
      }
      this.assist = { cx, cy, queue: [], lastX: cell.gx, lastY: cell.gy, target: { gx: cell.gx, gy: cell.gy } };
      this.act(["A", `⚑${cellAddress(cell.gx, cell.gy)}`]);
      this.assistAccum = CONFIG.ASSIST_STEP_MS;
      this.syncAssistBtn();
      this.flashToast(`⚑ ${this.kin} of your kin set out for ${cellAddress(cell.gx, cell.gy)}`, "success", 1800);
      return;
    }
    // Solvers: toggle a mark on this province.
    const key = `${cx},${cy}`;
    if (this.marks.has(key)) {
      this.marks.delete(key);
      this.syncAssistBtn();
      this.flashToast(`🧭 ${this.place(cx, cy)} unmarked`, "warn", 1600);
      return;
    }
    const chunk = this.world.chunks.get(key);
    if (chunk && chunk.disabled) {
      this.flashToast(`🧭 ${this.place(cx, cy)} is already restored`, "warn", 1600);
      return;
    }
    const slots = this.solverSlots();
    if (this.marks.size >= slots) {
      this.flashToast(`🧭 All ${slots} solvers are at work — unmark one (🧭, then its province). One more at ${this.nextSlotAt()} towns`, "warn", 2600);
      return;
    }
    this.marks.set(key, { cx, cy, queue: [], lastX: cell.gx, lastY: cell.gy });
    this.act(["A", provinceName(cx, cy)]);
    this.assistAccum = CONFIG.ASSIST_STEP_MS; // first step right away
    this.syncAssistBtn();
    this.flashToast(`🧭 A solver sweeps ${this.place(cx, cy)} (${this.marks.size}/${slots})`, "success", 1600);
  }

  // How many provinces solvers can work at once: 1, and one more each time your towns double
  // from 16 (16, 32, 64, 128 ...). More people, more hands; towns lost take hands away.
  solverSlots() {
    if (!this.realm || this.world.mode !== "kingdom") return 1;
    const towns = this.realm.settlements().filter((v) => v.owner === "player").length;
    return towns >= 16 ? 1 + Math.floor(Math.log2(towns / 8)) : 1;
  }

  nextSlotAt() {
    return 2 ** (this.solverSlots() + 3);
  }

  stopAssist(message, kind = "warn") {
    const was = this.assist;
    this.assist = null;
    if (message === null && this.marks) this.marks.clear();
    if (this.assistArmed) this.armAssist(false);
    this.syncAssistBtn();
    if (was && message) this.flashToast(message, kind, 2400);
  }

  // What the player can see, and nothing more: hidden mines stay hidden from the solver.
  assistView() {
    const w = this.world;
    return {
      isOpen: (x, y) => {
        const s = w.getCellState(x, y);
        return s.revealed && !s.mine;
      },
      number: (x, y) => w.countAdjacentMines(x, y),
      isKnownMine: (x, y) => {
        const s = w.getCellState(x, y);
        return (s.revealed && s.exploded) || (!s.revealed && s.claimed);
      }
    };
  }

  assistFee() {
    return this.world.mode === "kingdom" ? this.fee : 0;
  }

  // Expedition step. Each of the `kin` explorers opens one proven-safe cell, each in a different
  // province where it can (the nearest ones to the flag first), so an expedition works on several
  // fronts at once; with fewer provinces than explorers, they double up. Provinces asked: those
  // with open land and their neighbours (a safe cell across the border of an untouched province
  // is found with the numbers on our side). Detours are fine, and they never guess. Once the flag
  // is reached, the kin turn home and clear the provinces where your towns stand. They never stop
  // on their own: with nothing safe (or no memories) they wait, and go on once the board changes
  // (your guess, a new town, an echo). Only the ⚑ button stops them.
  expeditionStep() {
    const a = this.assist;
    const w = this.world;
    const t = a.target;
    const fee = this.assistFee();
    // Waiting (nothing safe, or no memories): look again only once something changed.
    const mark = `${w.clearedCount}|${w.hits}|${this.realm.settlements().length}`;
    if (a.waiting && (a.waiting.why === "memories" ? w.balance < fee : a.waiting.mark === mark)) return;
    const view = this.assistView();
    const size = CONFIG.CHUNK_SIZE;
    const far = (x, y) => Math.max(Math.abs(x - t.gx), Math.abs(y - t.gy)) * 1000 + Math.hypot(x - t.gx, y - t.gy);
    const wait = (why, message) => {
      if (!a.waiting || a.waiting.why !== why) this.flashToast(message, why === "home" ? "success" : "warn", 2600);
      a.waiting = { why, mark };
      this.syncHUD();
    };
    if (!a.home && (w.getCellState(t.gx, t.gy).revealed || view.isKnownMine(t.gx, t.gy))) {
      a.home = true;
      this.flashToast(`⚑ The expedition reached ${cellAddress(t.gx, t.gy)} — your kin turn to clearing the provinces of your towns`, "success", 3000);
    }
    let keys;
    if (a.home) {
      keys = new Set();
      for (const v of this.realm.settlements()) {
        if (v.owner !== "player") continue;
        const ch = w.chunks.get(`${Math.floor(v.gx / size)},${Math.floor(v.gy / size)}`);
        if (ch && !ch.disabled && ch.safeLeft !== 0) keys.add(`${ch.cx},${ch.cy}`);
      }
    } else {
      const open = (ch) => ch.revealed.some((r, i) => r && !ch.mines[i]);
      const unfinished = (cx, cy) => {
        const ch = w.chunks.get(`${cx},${cy}`);
        return !ch || (!ch.disabled && ch.safeLeft !== 0);
      };
      keys = new Set();
      for (const ch of w.chunks.values()) {
        if (!open(ch)) continue;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (unfinished(ch.cx + dx, ch.cy + dy)) keys.add(`${ch.cx + dx},${ch.cy + dy}`);
      }
    }
    const provinces = [...keys].map((k) => {
      const [cx, cy] = k.split(",").map(Number);
      return [far(cx * size + size / 2, cy * size + size / 2), cx, cy];
    });
    provinces.sort((p, q) => p[0] - q[0]);
    // The nearest `kin` provinces with a safe cell, each with its safe cells nearest the flag first.
    const fronts = [];
    // A proven-safe cell stays safe, so a province is re-solved only when its known safe cells
    // are used up (or it is the lead front) and something around it changed since (it or a neighbour opened: safeLeft; a
    // mine was hit). a.solved: "cx,cy" -> { stamp, safe }.
    a.solved = a.solved || new Map();
    const stampOf = (cx, cy) => {
      let st = `${w.hits}`;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ch = w.chunks.get(`${cx + dx},${cy + dy}`);
          st += `|${ch ? ch.safeLeft : "-"}`;
        }
      }
      return st;
    };
    for (const [, cx, cy] of provinces) {
      const key = `${cx},${cy}`;
      let hit = a.solved.get(key);
      let safe = hit ? hit.safe.filter(([x, y]) => !w.getCellState(x, y).revealed) : [];
      // The lead front (nearest the flag) is always kept fresh, so the best line is never missed.
      const lead = fronts.length === 0;
      const stamp = safe.length && !lead ? null : stampOf(cx, cy);
      if ((!safe.length || lead) && (!hit || hit.stamp !== stamp)) {
        a.solved.set(key, (hit = { stamp, safe: solveProvince(view, cx, cy, size).safe }));
        safe = hit.safe.filter(([x, y]) => !w.getCellState(x, y).revealed);
      }
      if (!safe.length) continue;
      fronts.push(safe.sort((p, q) => far(p[0], p[1]) - far(q[0], q[1])));
      if (fronts.length >= this.kin) break;
    }
    if (!fronts.length) {
      if (a.home) wait("home", "⚑ Your kin wait: nothing more is safe in the provinces of your towns, for now");
      else wait("front", `⚑ Your kin wait ${Math.max(Math.abs(a.lastX - t.gx), Math.abs(a.lastY - t.gy))} cells from ${cellAddress(t.gx, t.gy)}: no safe way on — your guess opens one`);
      return;
    }
    if (w.balance < fee) {
      wait("memories", `⚑ Your kin wait for memories (${fee} per cell)`);
      return;
    }
    if (a.waiting) {
      this.flashToast("⚑ Your kin are back at work", "success", 1600);
      a.waiting = null;
    }
    let sent = 0;
    for (let round = 0; sent < this.kin && w.balance >= fee && fronts.some((f) => f.length); round++) {
      for (const f of fronts) {
        if (sent >= this.kin) break;
        while (f.length && w.getCellState(f[0][0], f[0][1]).revealed) f.shift(); // opened by a flood
        if (!f.length) continue;
        if (w.balance < fee) break; // the rest wait for memories (next step)
        const [x, y] = f.shift();
        if (fee) this.renderer.addPopup(x, y, `−${fee}`, true);
        a.lastX = x;
        a.lastY = y;
        this.act(["a", x, y, fee]);
        sent++;
      }
    }
    this.syncHUD();
  }

  // One paced step of the 🧭 solver: open the proven-safe cell nearest to the last one in its
  // province (zeros flood as usual). It never gives up: with nothing safe (or no memories) it
  // waits, looking again only once the board changed (your guess opens something), and stops
  // when the province is swept clean or you tap 🧭.
  assistStep() {
    if (this.assist && this.assist.target) this.expeditionStep();
    for (const m of [...this.marks.values()]) this.solverStep(m);
    // One toast when every marked province waits (until one of them gets back to work).
    const all = [...this.marks.values()];
    const idle = all.length > 0 && all.every((m) => m.waiting);
    if (idle && !this.solversIdle) {
      const broke = all.every((m) => m.waiting.why === "memories");
      const who = all.length === 1 ? `the solver in ${this.place(all[0].cx, all[0].cy)} waits` : `all ${all.length} solvers wait`;
      this.flashToast(broke ? `🧭 ${who} for memories (${this.assistFee()} per click)` : `🧭 No safe move left — ${who} for your guess`, "warn", 2600);
    }
    this.solversIdle = idle;
  }

  solverStep(a) {
    const w = this.world;
    const fee = this.assistFee();
    const name = this.place(a.cx, a.cy);
    const mark = `${w.clearedCount}|${w.hits}`;
    if (a.waiting && (a.waiting.why === "memories" ? w.balance < fee : a.waiting.mark === mark)) return;
    // No toast per solver: the faint outline shows it. assistStep speaks when all of them wait.
    const wait = (why) => (a.waiting = { why, mark });
    const closed = ([x, y]) => !w.getCellState(x, y).revealed;
    a.queue = a.queue.filter(closed);
    if (a.queue.length === 0) a.queue = solveProvince(this.assistView(), a.cx, a.cy, CONFIG.CHUNK_SIZE).safe;
    if (a.queue.length === 0) {
      const chunk = w.chunks.get(`${a.cx},${a.cy}`);
      if (chunk && chunk.safeLeft === 0) {
        this.marks.delete(`${a.cx},${a.cy}`);
        this.syncAssistBtn();
        this.flashToast(`🧭 ${name} swept clean`, "success", 2000);
      } else wait("stuck");
      return;
    }
    if (w.balance < fee) {
      wait("memories");
      return;
    }
    a.waiting = null;
    let best = 0;
    let bestD = Infinity;
    a.queue.forEach(([x, y], i) => {
      const d = (x - a.lastX) ** 2 + (y - a.lastY) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    const [x, y] = a.queue[best];
    if (fee) this.renderer.addPopup(x, y, `−${fee}`, true);
    a.queue.splice(best, 1);
    a.lastX = x;
    a.lastY = y;
    this.act(["a", x, y, fee]);
    this.syncHUD();
  }

  handleTap(wx, wy) {
    if (this.world.mode !== "kingdom" || this.fallen) return;
    const gx = Math.floor(wx);
    const gy = Math.floor(wy);
    if (this.world.isActiveLair(gx, gy)) return this.openLair(gx, gy);
    if (this.world.charges.has(gx * 1048576 + gy)) return this.spendCalm(gx, gy);
    const v = this.settlementNear(wx, wy);
    const r = this.renderer;
    if (!v) {
      r.selected = null;
      return;
    }
    if (v.owner === "neutral") {
      r.selected = null;
      this.flashToast("Clear this chunk first — its settlements are undecided until then", "warn", 2000);
      return;
    }

    // Any town: select it to see its roads and garrison. Nobody gives orders: towns act on
    // their own, and you watch (and remember: opening land, offerings, clearing provinces).
    r.selected = r.selected === v.id ? null : v.id;
  }

  // Tap a charged 6, 7 or 8 (restored province): it calms the sand's wrath once, now.
  spendCalm(gx, gy) {
    const w = this.world;
    const value = w.charges.get(gx * 1048576 + gy);
    const digit = Math.round(Math.log(value) / Math.log(8)) + 6;
    if (w.wrath() === 0) {
      this.flashToast(`🕊 The sand is calm — keep this ${digit} (${value}) for when it rages`, "success", 2200);
      return;
    }
    const before = w.wrath();
    const out = this.act(["w", gx, gy]);
    if (!out) return;
    this.renderer.addPopup(gx, gy, `−${out.calmed}`);
    const lost = out.value - out.calmed;
    this.flashToast(`🕊 The ${digit} calms the sand by ${out.calmed}: wrath ${before} → ${w.wrath()}${lost ? ` (${lost} more was not needed)` : ""}`, "success", 2600);
    this.syncHUD();
  }

  settlementNear(wx, wy) {
    let best = null;
    let bestD = 0.8; // within ~0.8 tiles of the badge centre
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const id = this.realm.settlementAt(Math.floor(wx) + dx, Math.floor(wy) + dy);
        if (id === undefined) continue;
        const v = this.realm.get(id);
        const d = Math.hypot(v.gx + 0.5 - wx, v.gy + 0.5 - wy);
        if (d < bestD) {
          bestD = d;
          best = v;
        }
      }
    }
    return best;
  }

  // Newly cleared chunks: decide their settlements (green/amber), toast, check the fall.
  processSolved() {
    const solved = this.world.drainSolved();
    if (solved.length === 0) return;
    const kingdom = this.world.mode === "kingdom";
    let green = 0;
    let amber = 0;
    let enemyBonus = 0;
    const live = kingdom && this.world.rules === "live";
    for (const c of solved) {
      if (!kingdom || live) continue;
      this.realm.settleChunk(c.cx, c.cy);
      for (const { id, units } of this.realm.applyCraters(c.cx, c.cy)) {
        const town = this.realm.get(id);
        this.renderer.addPopup(town.gx, town.gy, `+${units}☠`);
        enemyBonus += units;
      }
      // Count every settlement there (some may have been founded already decided this tick).
      for (const v of this.realm.settlements()) {
        if (v.cx !== c.cx || v.cy !== c.cy) continue;
        if (v.owner === "player") green++;
        else if (v.owner === "enemy") amber++;
      }
    }

    const clean = solved.filter((c) => c.clean);
    const mines = solved.reduce((n, c) => n + c.mines, 0);
    const cleanMines = clean.reduce((n, c) => n + c.mines, 0);
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const names = solved.map((c) => this.place(c.cx, c.cy));
    const what = solved.length === 1 ? `${names[0]} cleared` : `${names.slice(0, 3).join(", ")}${solved.length > 3 ? "…" : ""} cleared`;
    if (live) {
      const lairs = solved.reduce((n, c) => n + this.world.chunks.get(`${c.cx},${c.cy}`).craters.length, 0);
      const charges = kingdom ? solved.reduce((n, c) => n + (c.charges || 0), 0) : 0;
      const total = kingdom ? solved.reduce((n, c) => n + (c.total || 0), 0) : 0;
      const calm = kingdom ? solved.reduce((n, c) => n + (c.calm || 0), 0) : 0;
      const tail = (lairs ? ` · ${lairs === 1 ? "a breach" : lairs + " breaches"} closed` : "") + (calm ? ` · its 6s calm the sand by ${calm}` : "") + (charges ? ` · 🕊 ${total} calm in ${plural(charges, "high number")}, tap to spend` : "");
      this.flashToast(`🛡️ ${what} — ${plural(mines, "mine")} disabled${tail}`, "success", charges || calm ? 3400 : 2400);
    } else if (!kingdom) {
      const tail = clean.length === solved.length ? "clean" : clean.length === 0 ? "after a hit" : `${clean.length} clean`;
      this.flashToast(`🛡️ ${what} ${tail} — ${plural(mines, "mine")} disabled`, clean.length ? "success" : "warn", 2400);
    } else if (clean.length === solved.length) {
      const towns = green ? `, ${plural(green, "settlement")} joined you` : "";
      this.flashToast(`🛡️ ${what} clean — ${plural(mines, "mine")} to claim${towns}`, "success", 2600);
    } else {
      const bonus = enemyBonus ? ` (+${enemyBonus} from breaches)` : "";
      const towns = amber ? `${plural(amber, "possessed settlement")} to exorcise${bonus}` : "nothing to exorcise";
      const extra = cleanMines ? ` · ${plural(cleanMines, "mine")} to claim elsewhere` : "";
      this.flashToast(`⚔️ ${what} after a hit — ${towns}${extra}`, "warn", 2800);
    }

    this.checkFall();
    this.syncHUD();
  }

  // A new world: its grain's journal, and whether remembered towns return in it.
  startMemories() {
    this.marks = new Map(); // "cx,cy" -> a solver at work there: { cx, cy, queue, lastX, lastY, waiting }
    const x = this.extras || {};
    this.kin = this.ui.modeSelect.value === "kingdom" ? x.kin || 0 : 0; // explorers per expedition step (0: the solver)
    this.fee = x.fee != null ? x.fee : CONFIG.ASSIST_FEE; // memories per solver / expedition cell
    if (this.ui && this.ui.assistBtn) this.syncAssistBtn();
    this.recall = this.ui.recallSelect.value !== "off";
    this.journal = new Journal(formatSeed(this.world.seed));
    this.recalled = 0;
    this.standing = new Map(); // journal seat -> stands in this age (Realm.standsAt, from the seed)
    this.stirring = new Map(); // seat -> [gx, gy]: echoes glowing on the board (refreshEchoes)
    if (this.renderer) this.renderer.echoes = [];
  }

  // The journal of echoes (see journal.js): every town seat this grain has shown, kept for
  // other ages and saves. Console reruns of someone else's log are not your memories.
  noteTowns() {
    if (this.rerunning) return;
    for (const seat of this.realm.seatAt.keys()) this.journal.add(seat);
    this.journal.save();
  }

  // Remembered towns still to come back, for the province maps: [[gx, gy], ...]. None in
  // Classic or with recall off (a clean run shows no hints).
  rememberedTowns() {
    if (this.world.mode !== "kingdom" || !this.recall) return [];
    const out = [];
    for (const seat of this.journal.seats) {
      const gx = Math.round(seat / 1048576) + 0;
      const gy = seat - gx * 1048576;
      if (this.world.getCellState(gx, gy).revealed) continue;
      let ok = this.standing.get(seat);
      if (ok === undefined) this.standing.set(seat, (ok = this.realm.standsAt(gx, gy)));
      if (ok) out.push([gx, gy]);
    }
    return out;
  }

  // Echoes stir: a remembered town that stands in this age (not open yet) wakes once a province
  // next to it (8 around) is cleared, and glows on its seat (renderer.echoes) until called: a seat
  // is a blank, so tapping it is a safe reveal, logged like any other. Nothing here is logged:
  // the glow is only a hint, worked out again from the journal after a restore.
  refreshEchoes() {
    const prev = this.stirring || new Map();
    const now = new Map();
    if (this.world.mode === "kingdom" && this.recall && this.journal.size) {
      for (const [gx, gy] of this.rememberedTowns()) {
        const cx = Math.floor(gx / CONFIG.CHUNK_SIZE);
        const cy = Math.floor(gy / CONFIG.CHUNK_SIZE);
        // The heartland is remembered first: its echoes stir from the first click.
        let near = this.world.firstMoveDone && CONFIG.HEARTLAND.some(([hx, hy]) => hx === cx && hy === cy);
        for (let dy = -1; dy <= 1 && !near; dy++) {
          for (let dx = -1; dx <= 1 && !near; dx++) {
            const ch = (dx || dy) && this.world.chunks.get(this.world.chunkKey(cx + dx, cy + dy));
            near = !!(ch && ch.disabled);
          }
        }
        if (near) now.set(gx * 1048576 + gy, [gx, gy]);
      }
    }
    this.stirring = now;
    this.renderer.echoes = [...now.values()];
    const quiet = this.replaying || this.rerunning;
    const answered = [...prev.keys()].filter((k) => !now.has(k) && this.world.getCellState(prev.get(k)[0], prev.get(k)[1]).revealed);
    this.recalled += answered.length;
    if (quiet) return;
    const name = ([gx, gy]) => townName(this.world.seed, gx, gy);
    const list = (cells) => {
      const names = cells.map(name);
      return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
    };
    if (answered.length) {
      this.flashToast(`☾ ${answered.length === 1 ? "An echo answers" : "Echoes answer"}: ${list(answered.map((k) => prev.get(k)))}`, "success", 3200);
      return;
    }
    const woke = [...now.keys()].filter((k) => !prev.has(k)).map((k) => now.get(k));
    if (woke.length) this.flashToast(`☾ ${woke.length === 1 ? "An echo stirs" : "Echoes stir"}: ${list(woke)} — tap ☾ to call`, "success", 3600);
  }

  fall() {
    this.fallen = true;
    this.renderer.selected = null;
    const w = this.world;
    this.ui.fallenStats.innerHTML =
      `Grain <b>${formatSeed(w.seed)}</b> · observed ${w.clearedCount} · restored ${w.solvedChunks} · ` +
      `memories ${w.claimedTotal} · taken by the sand ${w.enemyHarvest} · ` +
      (this.recalled ? `echoes answered ${this.recalled} · ` : "") +
      `lasted ${this.ui.clockStat.textContent}`;
    this.ui.fallen.classList.add("show");
  }

  // Relics: HUD counter, a toast for each newly opened one, and the victory check.
  syncRelics() {
    const w = this.world;
    this.ui.relicsBox.style.display = w.goal ? "" : "none";
    this.ui.pingBtn.style.display = w.goal ? "" : "none";
    this.layoutDock();
    this.ui.pingBtn.title = `Dowse: point towards the nearest unopened relic${this.pingFee() ? ` (costs ${this.pingFee()})` : ""}`;
    if (!w.goal) return;
    const held = w.relicsHeld();
    // Announce new relics only after the realm has absorbed the reveal (towns/zones up to date).
    if (w.relics.length > this.lastRelics && w.revealedLog.length === 0) {
      const fresh = w.relics.slice(this.lastRelics);
      const pending = fresh.find((r) => !w.relicHeld(r));
      const named = this.relicName(pending || fresh[0]);
      const where = pending ? this.place(Math.floor(pending.gx / CONFIG.CHUNK_SIZE), Math.floor(pending.gy / CONFIG.CHUNK_SIZE)) : "";
      this.flashToast(
        !pending
          ? `✦ ${named} secured — ${held} / ${w.goal}`
          : !w.relicCleared(pending)
            ? `✦ ${named} found — clear ${where} to secure it (${held} / ${w.goal})`
            : `✦ ${named} found — hold its land with a town (${held} / ${w.goal})`,
        "success",
        2800
      );
      this.lastRelics = w.relics.length;
      this.lastHeld = held;
      this.heldRelics = new Set(w.relics.filter((r) => w.relicHeld(r)).map((r) => `${r.gx},${r.gy}`));
    } else if (held > this.lastHeld && w.revealedLog.length === 0) {
      // A province with a relic was cleared (or its land taken): the relic now counts.
      const now = w.relics.filter((r) => w.relicHeld(r));
      const gained = now.find((r) => !this.heldRelics.has(`${r.gx},${r.gy}`));
      this.flashToast(`✦ ${gained ? this.relicName(gained) : "Relic"} secured — ${held} / ${w.goal}`, "success", 2400);
      this.lastHeld = held;
      this.heldRelics = new Set(now.map((r) => `${r.gx},${r.gy}`));
    } else if (held < this.lastHeld) {
      this.lastHeld = held;
      this.heldRelics = new Set(w.relics.filter((r) => w.relicHeld(r)).map((r) => `${r.gx},${r.gy}`));
    }
    this.ui.relicsStat.innerHTML = `${held} / ${w.goal}${this.won ? ' <span class="star">★</span>' : ""}`;
    this.ui.relicsBox.title = `Relics held / needed (${w.relics.length} found). A relic counts once its province is cleared` +
      (w.mode === "kingdom" ? " and it lies inside one of your towns' zones." : ".");
    if (!this.won && held >= w.goal && !this.fallen && w.revealedLog.length === 0) this.victory();
  }

  victory() {
    this.won = true;
    const w = this.world;
    const names = { 6: "6 sixes", 7: "7 sevens", 8: "8 eights" };
    this.ui.victoryTitle.textContent = `Victory — ${names[w.goal]}`;
    this.ui.victoryStats.innerHTML =
      `Grain <b>${formatSeed(w.seed)}</b> · time ${this.ui.clockStat.textContent} · observed ${w.clearedCount} · ` +
      `hits ${w.hits}` +
      (w.mode === "kingdom"
        ? ` · towns ${this.realm.settlements().filter((c) => c.owner === "player").length}` + (this.recalled ? ` · echoes answered ${this.recalled}` : "")
        : "");
    this.renderer.selected = null;
    // a replay (restoring a save, or a rerun) only re-wins: you have seen this dialog already
    if (!this.replaying && !this.rerunning) this.openModal(this.ui.victoryModal);
  }

  // Active lairs, the size of the coming wave and how soon it hits.
  syncLairs() {
    const lairs = this.world.activeLairs();
    this.ui.lairsBox.style.display = this.world.mode === "kingdom" && this.world.rules === "live" ? "" : "none";
    if (lairs.length === 0) {
      this.ui.lairsStat.textContent = "0";
      return;
    }
    const next = lairs.length * this.world.wrath(); // each breach strikes with the sand's wrath
    const due = Math.min(...lairs.map((l) => this.lairDue(l)));
    const text = `${lairs.length} · ${next} in ${Math.ceil(due)}s`;
    if (this.ui.lairsStat.textContent !== text) this.ui.lairsStat.textContent = text;
  }

  // Seconds until a breach's next strike: each breach is born on its first tick after the hit and
  // strikes every LAIR_WAVE_EVERY_SEC after that (see Realm.tick). Not born yet: the next tick.
  lairDue(lair) {
    const per = Math.max(1, Math.round((CONFIG.LAIR_WAVE_EVERY_SEC * 1000) / CONFIG.TICK_MS));
    const born = lair.born !== undefined ? lair.born : this.tickNo + 1;
    let next = born + per;
    while (next <= this.tickNo) next += per;
    const t = this.tickNo + this.tickAccum / CONFIG.TICK_MS;
    return Math.max(0, (next - t) * (CONFIG.TICK_MS / 1000));
  }

  // Address of the cell under the cursor (or last tapped).
  syncCell() {
    const c = this.renderer.hoverCell;
    const text = c ? cellAddress(c.gx, c.gy) : "—";
    if (text !== this.ui.cellStat.textContent) {
      this.ui.cellStat.textContent = text;
      const size = CONFIG.CHUNK_SIZE;
      this.ui.cellStat.title = c ? `${this.place(Math.floor(c.gx / size), Math.floor(c.gy / size))}, ${text}` : "";
    }
  }

  relicName(r) {
    return relicName(this.world.seed, r.gx, r.gy, this.world.goal);
  }

  /** "Khan-Ra", "Khan-Ra and Moraveth", "Khan-Ra, Moraveth and 3 more". */
  townList(names) {
    if (names.length <= 1) return names[0] || "a town";
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
  }

  /** A province as players see it: its name and its compass code, e.g. "Tel-Vishar (S2W2)". */
  place(cx, cy) {
    return `${provinceTitle(this.world.seed, cx, cy)} (${provinceName(cx, cy)})`;
  }

  syncClock() {
    const secs = Math.floor(this.elapsedMs / 1000);
    const text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    if (text !== this.ui.clockStat.textContent) this.ui.clockStat.textContent = text;
  }

  // Density under the camera centre; cheap, so refreshed per frame (covers panning).
  syncDensity() {
    const p = this.world.densityAt(Math.floor(this.renderer.camX), Math.floor(this.renderer.camY));
    const text = `${(p * 100).toFixed(1)}%`;
    if (text !== this.lastDensityText) {
      this.lastDensityText = text;
      this.ui.densityStat.textContent = text;
    }
  }
  // Something on screen may have changed while idle: draw everything once more.
  markStale() {
    this.stale.board = this.stale.minimap = this.stale.mapView = true;
  }

  loop(now) {
    // Kingdom clock: starts at the first click, stops on pause or fall.
    const dt = this.lastFrame ? Math.min(250, now - this.lastFrame) : 0;
    this.lastFrame = now;
    if (this.replaying) this.advanceReplay(12);
    else if (this.world.mode === "kingdom" && this.world.firstMoveDone && !this.fallen && !this.paused && !this.modal) {
      this.tickAccum += dt;
      this.elapsedMs += dt;
      this.syncClock();
      this.syncLairs();
      while (this.tickAccum >= CONFIG.TICK_MS) {
        this.tickAccum -= CONFIG.TICK_MS;
        this.runTick();
      }
    }
    // Pocket partitioning is throttled: swipes reveal cells many times per second.
    if (!this.replaying && now - this.lastPocketUpdate >= CONFIG.POCKET_UPDATE_MS) {
      this.lastPocketUpdate = now;
      this.processUpdate();
    }
    if ((this.assist || this.marks.size) && !this.paused && !this.modal && !this.fallen) {
      this.assistAccum += dt;
      if (this.assistAccum >= CONFIG.ASSIST_STEP_MS) {
        this.assistAccum = 0;
        this.assistStep();
      }
    }
    this.persist(); // after every action (only the newest part of the save is rewritten)
    this.syncDensity();
    this.syncCell();
    // Draw only when something changed or moves. Changed: input or a resize (markStale), the
    // view, the log (reveals, ticks, solver steps), a new popup or trail point. Moving (the
    // renderer's motion in its last frame): fast things every frame, slow pulses at ~20 fps.
    // While nothing runs (paused, a dialog, the fall), nothing moves: pulses freeze.
    const r = this.renderer;
    const view = `${r.camX},${r.camY},${r.zoom},${r.width},${r.height}`;
    const logLen = this.log.events.length;
    if (r.stale || view !== this.lastView || logLen !== this.lastLogLen) {
      r.stale = false;
      this.lastView = view;
      this.lastLogLen = logLen;
      this.markStale();
    }
    const idle = (this.paused || this.modal || this.fallen) && !this.replaying; // the kin rest too
    const motion = idle ? 0 : r.motion;
    if (this.replaying || this.stale.board || motion === 2 || (motion === 1 && now - (this.boardAt || 0) >= 50)) {
      this.stale.board = false;
      this.boardAt = now;
      r.render(now);
    }
    if (this.stale.minimap || this.replaying) this.drawMinimap(now);
    if (this.mapViewOn && (this.stale.mapView || this.replaying) && now - (this.mapViewAt || 0) > 30) {
      this.mapViewAt = now;
      this.stale.mapView = false;
      this.drawMapView();
    }
    requestAnimationFrame((t) => this.loop(t));
  }
}
const app = new GameApp();
// Dev-only handle for poking at the game from the console (stripped from builds).
window.game = app; // console: game.log, game.exportLog(), game.replay(log)

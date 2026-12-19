// InputController: taps, swipes, panning and pinch zoom.
import { CONFIG } from "./config.js";
import { walkLine } from "./grid.js";

class InputController {
  constructor(canvas, world, renderer, onStateChange, onTap) {
    this.canvas = canvas;
    this.world = world;
    this.renderer = renderer;
    this.onStateChange = onStateChange;
    this.onTap = onTap; // (worldX, worldY) float coords; fired for a click without drag on open ground
    this.onClaim = null; // (result) after a successful claim
    this.act = null; // (event) applies and logs a world change (set by GameApp)
    this.isFrozen = () => false; // paused: only panning/zooming is allowed
    this.isTargeting = () => false; // solver armed: a tap picks a province instead of revealing
    this.onTarget = null; // (cell) the tapped cell while targeting
    this.downX = 0;
    this.downY = 0;
    this.dragged = false;

    this.gestureMode = null;
    this.activePointerId = null;
    this.lastScreenX = 0;
    this.lastScreenY = 0;
    this.lastSwipeCell = null;
    this.spacePressed = false;
    this.bindEvents();
  }
  bindEvents() {
    const { canvas } = this;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("keydown", (e) => {
      if (e.code === "Space") this.spacePressed = true;
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") this.spacePressed = false;
    });
    canvas.addEventListener("pointerdown", (e) => this.handlePointerDown(e));
    canvas.addEventListener("pointermove", (e) => this.handlePointerMove(e));
    canvas.addEventListener("pointerup", (e) => this.endGesture(e));
    canvas.addEventListener("pointercancel", (e) => this.endGesture(e));
    canvas.addEventListener("pointerleave", (e) => {
      if (this.activePointerId === null && e.pointerType === "mouse") this.renderer.hoverCell = null;
    });
    canvas.addEventListener("wheel", (e) => this.handleWheel(e), { passive: false });
  }
  handlePointerDown(e) {
    if (this.activePointerId !== null) return;
    this.activePointerId = e.pointerId;
    this.canvas.setPointerCapture(e.pointerId);
    this.lastScreenX = e.clientX;
    this.lastScreenY = e.clientY;
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.dragged = false;
    const cell = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.renderer.hoverCell = cell; // touch has no hover: the last tapped cell shows in the HUD
    const state = this.world.getCellState(cell.gx, cell.gy);
    const panButton = e.button === 1 || e.button === 2 || this.spacePressed || this.isFrozen() || this.isTargeting();
    if (!panButton && state.claimable) {
      // Claim gesture: tap a claimable mine, or swipe to claim every one you cross.
      this.gestureMode = "claim";
      this.lastSwipeCell = cell;
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      this.claim(cell.gx, cell.gy);
      this.onStateChange();
    } else if (panButton || state.revealed || state.disabled || state.exploded || state.claimed || state.known) {
      // open land, or a mine you already know (known, claimed, hit): there is nothing to
      // reveal here, so a drag from it pans instead of swiping into the unexplored sand
      this.gestureMode = "pan";
      this.canvas.style.cursor = "grabbing";
    } else {
      this.gestureMode = "swipe";
      this.lastSwipeCell = cell;
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      this.act(["r", cell.gx, cell.gy]);
      this.onStateChange();
    }
  }
  handlePointerMove(e) {
    const cell = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.renderer.hoverCell = cell;
    if (e.pointerId !== this.activePointerId) return;
    if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 6) this.dragged = true;
    if (this.gestureMode === "pan") {
      const tilePx = CONFIG.BASE_TILE * this.renderer.zoom;
      this.renderer.camX -= (e.clientX - this.lastScreenX) / tilePx;
      this.renderer.camY -= (e.clientY - this.lastScreenY) / tilePx;
    } else if (this.gestureMode === "claim") {
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      if (this.lastSwipeCell && (cell.gx !== this.lastSwipeCell.gx || cell.gy !== this.lastSwipeCell.gy)) {
        walkLine(this.lastSwipeCell.gx, this.lastSwipeCell.gy, cell.gx, cell.gy, (x, y) => this.claim(x, y));
        this.lastSwipeCell = cell;
        this.onStateChange();
      }
    } else if (this.gestureMode === "swipe") {
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      if (this.lastSwipeCell && (cell.gx !== this.lastSwipeCell.gx || cell.gy !== this.lastSwipeCell.gy)) {
        this.act(["l", this.lastSwipeCell.gx, this.lastSwipeCell.gy, cell.gx, cell.gy]);
        this.lastSwipeCell = cell;
        this.onStateChange();
      }
    }
    this.lastScreenX = e.clientX;
    this.lastScreenY = e.clientY;
  }
  claim(gx, gy) {
    const result = this.act(["c", gx, gy]);
    if (!result) return;
    this.renderer.addPopup(gx, gy, `+${result.value}`);
    if (this.onClaim) this.onClaim(result);
  }
  endGesture(e) {
    if (e.pointerId !== this.activePointerId) return;
    if (e.type === "pointerup" && this.gestureMode === "pan" && !this.dragged && e.button === 0 && this.isTargeting()) {
      if (this.onTarget) this.onTarget(this.renderer.screenToWorld(e.clientX, e.clientY));
    } else if (e.type === "pointerup" && this.gestureMode === "pan" && !this.dragged && e.button === 0 && !this.isFrozen()) {
      const r = this.renderer;
      const tilePx = CONFIG.BASE_TILE * r.zoom;
      this.onTap((e.clientX - r.width / 2) / tilePx + r.camX, (e.clientY - r.height / 2) / tilePx + r.camY);
    }
    this.activePointerId = null;
    this.gestureMode = null;
    this.lastSwipeCell = null;
    this.canvas.style.cursor = "crosshair";
  }
  handleWheel(e) {
    e.preventDefault();
    this.zoomAt(this.renderer.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX, e.clientY);
  }
  // Zoom to `zoom`, keeping the world point under (sx, sy) in place.
  zoomAt(zoom, sx, sy) {
    const { renderer } = this;
    const oldTilePx = CONFIG.BASE_TILE * renderer.zoom;
    const worldXBefore = (sx - renderer.width / 2) / oldTilePx + renderer.camX;
    const worldYBefore = (sy - renderer.height / 2) / oldTilePx + renderer.camY;
    renderer.zoom = Math.min(CONFIG.MAX_ZOOM, Math.max(CONFIG.MIN_ZOOM, zoom));
    const newTilePx = CONFIG.BASE_TILE * renderer.zoom;
    renderer.camX = worldXBefore - (sx - renderer.width / 2) / newTilePx;
    renderer.camY = worldYBefore - (sy - renderer.height / 2) / newTilePx;
    this.onStateChange();
  }
  // The +/- buttons: the next fixed step up or down (CONFIG.ZOOM_STEPS), around the screen centre,
  // so a size that feels right can always be found again.
  zoomStep(dir) {
    const z = this.renderer.zoom;
    const steps = CONFIG.ZOOM_STEPS;
    const next = dir > 0 ? steps.find((s) => s > z + 0.01) : [...steps].reverse().find((s) => s < z - 0.01);
    if (next !== undefined) this.zoomAt(next, this.renderer.width / 2, this.renderer.height / 2);
  }
}
/**
• Main application bootstrap and HUD synchronization.
*/

export { InputController };

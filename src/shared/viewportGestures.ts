// ── Pure Multi-Pointer Viewport Gesture Engine ───────────────────────────────
// Handles 1-finger/mouse pan with deadzone, 2-finger pinch-to-zoom anchored on
// the pinch midpoint, smooth 2->1 finger rebase without jumps, and double-tap
// detection. Zero DOM, Node, or VS Code imports so it runs in both webview and tests.

export interface ViewportTransform {
  tx: number;
  ty: number;
  scale: number;
}

export interface PointerSample {
  id: number;
  /** X relative to the viewport container's left edge. */
  x: number;
  /** Y relative to the viewport container's top edge. */
  y: number;
  pointerType: string;
  nodeId?: string;
  timeStamp: number;
}

export type GestureMode = 'idle' | 'pending-tap' | 'panning' | 'pinching';

export interface GestureResult {
  action: 'none' | 'transform' | 'tap-node' | 'double-tap-node' | 'tap-bg' | 'double-tap-bg' | 'pan-end';
  transform: ViewportTransform;
  nodeId?: string;
  x?: number;
  y?: number;
  pointerType?: string;
  /** Release velocity in px/ms (non-zero only for pan-end). */
  vx?: number;
  vy?: number;
}

export const MIN_SCALE = 0.22;
export const MAX_SCALE = 2.6;
export const DRAG_DEADZONE_MOUSE = 5;
export const DRAG_DEADZONE_TOUCH = 8;
export const DOUBLE_TAP_MS = 320;
export const DOUBLE_TAP_DIST = 28;

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) { return 1; }
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function zoomAtPoint(
  current: ViewportTransform,
  factor: number,
  cx: number,
  cy: number
): ViewportTransform {
  const safeScale = current.scale > 0 ? current.scale : 1;
  const nextScale = clampScale(safeScale * factor);
  const ratio = nextScale / safeScale;
  return {
    tx: cx - (cx - current.tx) * ratio,
    ty: cy - (cy - current.ty) * ratio,
    scale: nextScale,
  };
}

interface TrackedPointer {
  id: number;
  x: number;
  y: number;
  pointerType: string;
}

interface LastTapInfo {
  x: number;
  y: number;
  nodeId?: string;
  timeStamp: number;
}

export class ViewportGestureController {
  private activePointers = new Map<number, TrackedPointer>();
  private mode: GestureMode = 'idle';
  private transform: ViewportTransform;

  // Single-pointer pan / tap tracking
  private startX = 0;
  private startY = 0;
  private startNodeId: string | undefined;
  private primaryPointerType = 'mouse';
  private originTransform: ViewportTransform;
  private moved = false;
  private lastMoveX = 0;
  private lastMoveY = 0;
  private lastMoveTime = 0;
  private vx = 0;
  private vy = 0;

  // Two-pointer pinch tracking
  private pinchStartDist = 1;
  private pinchStartScale = 1;
  private pinchWorldMidX = 0;
  private pinchWorldMidY = 0;

  // Double-tap tracking
  private lastTap: LastTapInfo | undefined;

  constructor(initial: ViewportTransform = { tx: 0, ty: 0, scale: 1 }) {
    this.transform = { ...initial };
    this.originTransform = { ...initial };
  }

  getMode(): GestureMode {
    return this.mode;
  }

  getTransform(): ViewportTransform {
    return { ...this.transform };
  }

  getActivePointerCount(): number {
    return this.activePointers.size;
  }

  setTransform(next: ViewportTransform): void {
    this.transform = {
      tx: next.tx,
      ty: next.ty,
      scale: clampScale(next.scale),
    };
  }

  reset(): void {
    this.activePointers.clear();
    this.mode = 'idle';
    this.moved = false;
    this.vx = 0;
    this.vy = 0;
    this.startNodeId = undefined;
  }

  private beginPinch(): void {
    const pts = Array.from(this.activePointers.values());
    if (pts.length < 2) { return; }
    const p1 = pts[0];
    const p2 = pts[1];
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;
    const safeScale = this.transform.scale > 0 ? this.transform.scale : 1;

    this.mode = 'pinching';
    this.moved = true;
    this.lastTap = undefined;
    this.vx = 0;
    this.vy = 0;
    this.pinchStartDist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    this.pinchStartScale = safeScale;
    this.pinchWorldMidX = (midX - this.transform.tx) / safeScale;
    this.pinchWorldMidY = (midY - this.transform.ty) / safeScale;
  }

  private rebaseSinglePointer(remaining: TrackedPointer, timeStamp: number): void {
    this.mode = 'panning';
    this.moved = true;
    this.lastTap = undefined;
    this.startX = remaining.x;
    this.startY = remaining.y;
    this.primaryPointerType = remaining.pointerType;
    this.originTransform = { ...this.transform };
    this.lastMoveX = remaining.x;
    this.lastMoveY = remaining.y;
    if (timeStamp > 0) {
      this.lastMoveTime = timeStamp;
    }
    this.vx = 0;
    this.vy = 0;
  }

  onPointerDown(sample: PointerSample): GestureResult {
    this.activePointers.set(sample.id, {
      id: sample.id,
      x: sample.x,
      y: sample.y,
      pointerType: sample.pointerType,
    });

    if (this.activePointers.size === 1) {
      this.mode = 'pending-tap';
      this.moved = false;
      this.startX = sample.x;
      this.startY = sample.y;
      this.startNodeId = sample.nodeId;
      this.primaryPointerType = sample.pointerType;
      this.originTransform = { ...this.transform };
      this.lastMoveX = sample.x;
      this.lastMoveY = sample.y;
      this.lastMoveTime = sample.timeStamp;
      this.vx = 0;
      this.vy = 0;
      return { action: 'none', transform: this.getTransform() };
    }

    if (this.activePointers.size === 2) {
      this.beginPinch();
    }
    return { action: 'none', transform: this.getTransform() };
  }

  onPointerMove(sample: PointerSample): GestureResult {
    const tracked = this.activePointers.get(sample.id);
    if (!tracked) {
      return { action: 'none', transform: this.getTransform() };
    }
    tracked.x = sample.x;
    tracked.y = sample.y;

    if (this.mode === 'pinching' && this.activePointers.size >= 2) {
      const pts = Array.from(this.activePointers.values());
      const p1 = pts[0];
      const p2 = pts[1];
      const curDist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const curMidX = (p1.x + p2.x) / 2;
      const curMidY = (p1.y + p2.y) / 2;
      const nextScale = clampScale(this.pinchStartScale * (curDist / this.pinchStartDist));
      this.transform = {
        tx: curMidX - this.pinchWorldMidX * nextScale,
        ty: curMidY - this.pinchWorldMidY * nextScale,
        scale: nextScale,
      };
      return { action: 'transform', transform: this.getTransform() };
    }

    if (this.activePointers.size !== 1) {
      return { action: 'none', transform: this.getTransform() };
    }

    if (this.mode === 'pending-tap') {
      const deadzone = this.primaryPointerType === 'touch' ? DRAG_DEADZONE_TOUCH : DRAG_DEADZONE_MOUSE;
      const dist = Math.hypot(sample.x - this.startX, sample.y - this.startY);
      if (dist < deadzone) {
        return { action: 'none', transform: this.getTransform() };
      }
      // Crossed deadzone: rebase origin so the canvas does not jump by deadzone px
      this.mode = 'panning';
      this.moved = true;
      this.lastTap = undefined;
      this.startX = sample.x;
      this.startY = sample.y;
      this.originTransform = { ...this.transform };
      this.lastMoveX = sample.x;
      this.lastMoveY = sample.y;
      this.lastMoveTime = sample.timeStamp;
      return { action: 'transform', transform: this.getTransform() };
    }

    if (this.mode === 'panning') {
      const dt = sample.timeStamp - this.lastMoveTime;
      if (dt > 0 && dt < 80) {
        const instVx = (sample.x - this.lastMoveX) / dt;
        const instVy = (sample.y - this.lastMoveY) / dt;
        this.vx = this.vx * 0.4 + instVx * 0.6;
        this.vy = this.vy * 0.4 + instVy * 0.6;
      } else if (dt >= 80) {
        this.vx = 0;
        this.vy = 0;
      }
      this.lastMoveX = sample.x;
      this.lastMoveY = sample.y;
      this.lastMoveTime = sample.timeStamp;

      this.transform = {
        tx: this.originTransform.tx + (sample.x - this.startX),
        ty: this.originTransform.ty + (sample.y - this.startY),
        scale: this.originTransform.scale,
      };
      return { action: 'transform', transform: this.getTransform() };
    }

    return { action: 'none', transform: this.getTransform() };
  }

  onPointerUp(sample: Pick<PointerSample, 'id' | 'x' | 'y' | 'timeStamp'>): GestureResult {
    const tracked = this.activePointers.get(sample.id);
    if (!tracked) {
      return { action: 'none', transform: this.getTransform() };
    }
    this.activePointers.delete(sample.id);

    // 2 -> 1 finger rebase: keep panning smoothly with the remaining finger, zero jump
    if (this.activePointers.size === 1) {
      const remaining = Array.from(this.activePointers.values())[0];
      this.rebaseSinglePointer(remaining, sample.timeStamp);
      return { action: 'none', transform: this.getTransform() };
    }

    // Still 2+ fingers down (e.g. 3rd finger lifted): re-anchor pinch on the remaining pair
    if (this.activePointers.size >= 2) {
      this.beginPinch();
      return { action: 'none', transform: this.getTransform() };
    }

    // 1 -> 0 fingers: resolve tap, double-tap, or pan-end
    const prevMode = this.mode;
    const wasMoved = this.moved;
    const tapNodeId = this.startNodeId;
    const pType = this.primaryPointerType;
    const staleVelocity = sample.timeStamp - this.lastMoveTime > 70;
    const releaseVx = prevMode === 'panning' && !staleVelocity ? this.vx : 0;
    const releaseVy = prevMode === 'panning' && !staleVelocity ? this.vy : 0;

    this.mode = 'idle';
    this.moved = false;
    this.startNodeId = undefined;
    this.vx = 0;
    this.vy = 0;

    if (prevMode === 'pending-tap' && !wasMoved) {
      const prev = this.lastTap;
      const isDoubleTap = Boolean(
        prev &&
        (prev.nodeId || '') === (tapNodeId || '') &&
        sample.timeStamp - prev.timeStamp <= DOUBLE_TAP_MS &&
        Math.hypot(sample.x - prev.x, sample.y - prev.y) <= DOUBLE_TAP_DIST
      );
      if (isDoubleTap) {
        this.lastTap = undefined;
        return {
          action: tapNodeId ? 'double-tap-node' : 'double-tap-bg',
          transform: this.getTransform(),
          nodeId: tapNodeId,
          x: sample.x,
          y: sample.y,
          pointerType: pType,
        };
      }
      this.lastTap = { x: sample.x, y: sample.y, nodeId: tapNodeId, timeStamp: sample.timeStamp };
      return {
        action: tapNodeId ? 'tap-node' : 'tap-bg',
        transform: this.getTransform(),
        nodeId: tapNodeId,
        x: sample.x,
        y: sample.y,
        pointerType: pType,
      };
    }

    return {
      action: 'pan-end',
      transform: this.getTransform(),
      pointerType: pType,
      vx: releaseVx,
      vy: releaseVy,
    };
  }

  onPointerCancel(pointerId: number, timeStamp = 0): GestureResult {
    this.activePointers.delete(pointerId);
    if (this.activePointers.size === 0) {
      this.reset();
    } else if (this.activePointers.size === 1) {
      const remaining = Array.from(this.activePointers.values())[0];
      this.rebaseSinglePointer(remaining, timeStamp);
    } else {
      this.beginPinch();
    }
    return { action: 'none', transform: this.getTransform() };
  }
}

import * as assert from 'assert';
import {
  clampScale,
  DOUBLE_TAP_DIST,
  DOUBLE_TAP_MS,
  DRAG_DEADZONE_MOUSE,
  DRAG_DEADZONE_TOUCH,
  MAX_SCALE,
  MIN_SCALE,
  ViewportGestureController,
  zoomAtPoint,
} from '../shared/viewportGestures';

suite('Viewport Multi-Pointer Gesture Controller', () => {
  test('clampScale and zoomAtPoint clamp bounds and preserve focal world coordinate', () => {
    assert.strictEqual(clampScale(0.01), MIN_SCALE);
    assert.strictEqual(clampScale(10), MAX_SCALE);
    assert.strictEqual(clampScale(Number.NaN), 1);

    const initial = { tx: 40, ty: -20, scale: 1 };
    const cx = 200;
    const cy = 120;
    const worldBeforeX = (cx - initial.tx) / initial.scale;
    const worldBeforeY = (cy - initial.ty) / initial.scale;

    const zoomed = zoomAtPoint(initial, 1.5, cx, cy);
    assert.strictEqual(zoomed.scale, 1.5);
    const worldAfterX = (cx - zoomed.tx) / zoomed.scale;
    const worldAfterY = (cy - zoomed.ty) / zoomed.scale;
    assert.ok(Math.abs(worldAfterX - worldBeforeX) < 1e-6);
    assert.ok(Math.abs(worldAfterY - worldBeforeY) < 1e-6);

    const clampedMax = zoomAtPoint(initial, 100, cx, cy);
    assert.strictEqual(clampedMax.scale, MAX_SCALE);
  });

  test('1-finger touch and mouse deadzones rebase cleanly without jump and suppress tap when dragging on a node', () => {
    const ctrl = new ViewportGestureController({ tx: 10, ty: 20, scale: 1 });

    // Touch jitter below deadzone (8px) on a node stays pending-tap
    ctrl.onPointerDown({ id: 1, x: 100, y: 100, pointerType: 'touch', nodeId: 'decision:ADR-0001', timeStamp: 100 });
    const jitter = ctrl.onPointerMove({ id: 1, x: 100 + DRAG_DEADZONE_TOUCH - 1, y: 100, pointerType: 'touch', timeStamp: 116 });
    assert.strictEqual(jitter.action, 'none');
    assert.strictEqual(ctrl.getMode(), 'pending-tap');

    // Crossing deadzone transitions to panning and rebases so tx stays at 10 (zero jump)
    const cross = ctrl.onPointerMove({ id: 1, x: 100 + DRAG_DEADZONE_TOUCH + 2, y: 100, pointerType: 'touch', timeStamp: 132 });
    assert.strictEqual(cross.action, 'transform');
    assert.strictEqual(ctrl.getMode(), 'panning');
    assert.strictEqual(cross.transform.tx, 10);

    // Subsequent movement pans smoothly from rebased origin and tracks velocity
    const pan = ctrl.onPointerMove({ id: 1, x: 100 + DRAG_DEADZONE_TOUCH + 32, y: 120, pointerType: 'touch', timeStamp: 148 });
    assert.strictEqual(pan.action, 'transform');
    assert.strictEqual(pan.transform.tx, 40);
    assert.strictEqual(pan.transform.ty, 40);

    // Releasing emits pan-end (NOT tap-node) with non-zero velocity
    const end = ctrl.onPointerUp({ id: 1, x: 100 + DRAG_DEADZONE_TOUCH + 32, y: 120, timeStamp: 155 });
    assert.strictEqual(end.action, 'pan-end');
    assert.strictEqual(end.pointerType, 'touch');
    assert.ok((end.vx || 0) > 0.5);
    assert.ok((end.vy || 0) > 0.3);
    assert.strictEqual(ctrl.getMode(), 'idle');

    // Mouse deadzone is smaller (5px)
    ctrl.onPointerDown({ id: 2, x: 50, y: 50, pointerType: 'mouse', timeStamp: 300 });
    const mouseCross = ctrl.onPointerMove({ id: 2, x: 50 + DRAG_DEADZONE_MOUSE, y: 50, pointerType: 'mouse', timeStamp: 316 });
    assert.strictEqual(mouseCross.action, 'transform');
    assert.strictEqual(ctrl.getMode(), 'panning');
    ctrl.onPointerUp({ id: 2, x: 50 + DRAG_DEADZONE_MOUSE, y: 50, timeStamp: 320 });
  });

  test('2-finger pinch-to-zoom anchors world midpoint drift-free during simultaneous zoom and pan', () => {
    const ctrl = new ViewportGestureController({ tx: 50, ty: 30, scale: 1 });

    // Finger 1 at (100, 100), Finger 2 at (200, 100) -> midpoint (150, 100), dist = 100
    ctrl.onPointerDown({ id: 1, x: 100, y: 100, pointerType: 'touch', timeStamp: 100 });
    ctrl.onPointerDown({ id: 2, x: 200, y: 100, pointerType: 'touch', timeStamp: 105 });
    assert.strictEqual(ctrl.getMode(), 'pinching');

    const worldMidX = (150 - 50) / 1; // 100
    const worldMidY = (100 - 30) / 1; // 70

    // Spread fingers to dist = 200 AND shift midpoint to (180, 140)
    ctrl.onPointerMove({ id: 1, x: 80, y: 140, pointerType: 'touch', timeStamp: 120 });
    const pinched = ctrl.onPointerMove({ id: 2, x: 280, y: 140, pointerType: 'touch', timeStamp: 125 });

    assert.strictEqual(pinched.action, 'transform');
    assert.ok(Math.abs(pinched.transform.scale - 2.0) < 1e-6);
    // World midpoint must still map to screen midpoint (180, 140)
    const screenMidX = worldMidX * pinched.transform.scale + pinched.transform.tx;
    const screenMidY = worldMidY * pinched.transform.scale + pinched.transform.ty;
    assert.ok(Math.abs(screenMidX - 180) < 1e-6);
    assert.ok(Math.abs(screenMidY - 140) < 1e-6);
  });

  test('smooth 2 -> 1 finger rebase produces zero jump and never triggers accidental tap', () => {
    const ctrl = new ViewportGestureController({ tx: 0, ty: 0, scale: 1 });
    ctrl.onPointerDown({ id: 1, x: 100, y: 100, pointerType: 'touch', nodeId: 'item:RF-1', timeStamp: 100 });
    ctrl.onPointerDown({ id: 2, x: 200, y: 100, pointerType: 'touch', timeStamp: 110 });
    const afterPinch = ctrl.onPointerMove({ id: 2, x: 250, y: 100, pointerType: 'touch', timeStamp: 125 });
    const txAfterPinch = afterPinch.transform.tx;
    const tyAfterPinch = afterPinch.transform.ty;
    const scaleAfterPinch = afterPinch.transform.scale;

    // Lift finger 2 -> rebase to finger 1 at (100, 100) with zero coordinate jump
    const liftOne = ctrl.onPointerUp({ id: 2, x: 250, y: 100, timeStamp: 140 });
    assert.strictEqual(liftOne.action, 'none');
    assert.strictEqual(ctrl.getMode(), 'panning');
    assert.strictEqual(liftOne.transform.tx, txAfterPinch);
    assert.strictEqual(liftOne.transform.ty, tyAfterPinch);

    // Move remaining finger 1 by (+15, -10) -> transform shifts by exactly (+15, -10)
    const continuePan = ctrl.onPointerMove({ id: 1, x: 115, y: 90, pointerType: 'touch', timeStamp: 156 });
    assert.strictEqual(continuePan.action, 'transform');
    assert.ok(Math.abs(continuePan.transform.tx - (txAfterPinch + 15)) < 1e-6);
    assert.ok(Math.abs(continuePan.transform.ty - (tyAfterPinch - 10)) < 1e-6);
    assert.strictEqual(continuePan.transform.scale, scaleAfterPinch);

    // Lift finger 1 -> emits pan-end (NOT tap-node)
    const liftLast = ctrl.onPointerUp({ id: 1, x: 115, y: 90, timeStamp: 165 });
    assert.strictEqual(liftLast.action, 'pan-end');
    assert.strictEqual(ctrl.getMode(), 'idle');
  });

  test('detects tap and double-tap on nodes and background, respecting timing, distance, and intervening pan', () => {
    const ctrl = new ViewportGestureController();

    // First tap on node
    ctrl.onPointerDown({ id: 1, x: 80, y: 90, pointerType: 'touch', nodeId: 'decision:ADR-0001', timeStamp: 100 });
    const tap1 = ctrl.onPointerUp({ id: 1, x: 82, y: 91, timeStamp: 140 });
    assert.strictEqual(tap1.action, 'tap-node');
    assert.strictEqual(tap1.nodeId, 'decision:ADR-0001');

    // Second tap within DOUBLE_TAP_MS and DOUBLE_TAP_DIST -> double-tap-node
    ctrl.onPointerDown({ id: 2, x: 84, y: 92, pointerType: 'touch', nodeId: 'decision:ADR-0001', timeStamp: 260 });
    const tap2 = ctrl.onPointerUp({ id: 2, x: 85, y: 92, timeStamp: 290 });
    assert.strictEqual(tap2.action, 'double-tap-node');
    assert.strictEqual(tap2.nodeId, 'decision:ADR-0001');

    // Third tap immediately after double-tap starts fresh (does NOT chain into another double-tap)
    ctrl.onPointerDown({ id: 3, x: 85, y: 92, pointerType: 'touch', nodeId: 'decision:ADR-0001', timeStamp: 340 });
    const tap3 = ctrl.onPointerUp({ id: 3, x: 85, y: 92, timeStamp: 360 });
    assert.strictEqual(tap3.action, 'tap-node');

    // Tap after DOUBLE_TAP_MS expires -> single tap-bg
    ctrl.onPointerDown({ id: 4, x: 200, y: 200, pointerType: 'touch', timeStamp: 360 + DOUBLE_TAP_MS + 50 });
    const bg1 = ctrl.onPointerUp({ id: 4, x: 200, y: 200, timeStamp: 360 + DOUBLE_TAP_MS + 70 });
    assert.strictEqual(bg1.action, 'tap-bg');

    // Second tap on bg too far away (> DOUBLE_TAP_DIST) -> single tap-bg
    ctrl.onPointerDown({ id: 5, x: 200 + DOUBLE_TAP_DIST + 10, y: 200, pointerType: 'touch', timeStamp: 360 + DOUBLE_TAP_MS + 120 });
    const bgFar = ctrl.onPointerUp({ id: 5, x: 200 + DOUBLE_TAP_DIST + 10, y: 200, timeStamp: 360 + DOUBLE_TAP_MS + 140 });
    assert.strictEqual(bgFar.action, 'tap-bg');

    // Second tap close enough on bg -> double-tap-bg
    ctrl.onPointerDown({ id: 6, x: 200 + DOUBLE_TAP_DIST + 12, y: 202, pointerType: 'touch', timeStamp: 360 + DOUBLE_TAP_MS + 200 });
    const bgDouble = ctrl.onPointerUp({ id: 6, x: 200 + DOUBLE_TAP_DIST + 12, y: 202, timeStamp: 360 + DOUBLE_TAP_MS + 220 });
    assert.strictEqual(bgDouble.action, 'double-tap-bg');

    // Intervening pan clears lastTap so tap -> pan -> tap cannot falsely trigger double-tap
    ctrl.onPointerDown({ id: 7, x: 100, y: 100, pointerType: 'touch', nodeId: 'item:RF-1', timeStamp: 2000 });
    assert.strictEqual(ctrl.onPointerUp({ id: 7, x: 100, y: 100, timeStamp: 2020 }).action, 'tap-node');
    ctrl.onPointerDown({ id: 8, x: 100, y: 100, pointerType: 'touch', nodeId: 'item:RF-1', timeStamp: 2050 });
    ctrl.onPointerMove({ id: 8, x: 120, y: 100, pointerType: 'touch', timeStamp: 2070 });
    ctrl.onPointerUp({ id: 8, x: 120, y: 100, timeStamp: 2090 });
    ctrl.onPointerDown({ id: 9, x: 100, y: 100, pointerType: 'touch', nodeId: 'item:RF-1', timeStamp: 2120 });
    assert.strictEqual(ctrl.onPointerUp({ id: 9, x: 100, y: 100, timeStamp: 2140 }).action, 'tap-node');
  });

  test('pointercancel recovers cleanly for both 1-finger and 2-finger sessions', () => {
    const ctrl = new ViewportGestureController({ tx: 10, ty: 10, scale: 1 });

    // Single-finger cancel resets to idle
    ctrl.onPointerDown({ id: 1, x: 50, y: 50, pointerType: 'touch', timeStamp: 100 });
    ctrl.onPointerCancel(1, 120);
    assert.strictEqual(ctrl.getMode(), 'idle');
    assert.strictEqual(ctrl.getActivePointerCount(), 0);

    // 2-finger cancel on finger 2 rebases cleanly onto finger 1 without jump or velocity spike
    ctrl.onPointerDown({ id: 10, x: 100, y: 100, pointerType: 'touch', timeStamp: 200 });
    ctrl.onPointerDown({ id: 11, x: 200, y: 100, pointerType: 'touch', timeStamp: 210 });
    ctrl.onPointerCancel(11, 225);
    assert.strictEqual(ctrl.getMode(), 'panning');
    assert.strictEqual(ctrl.getActivePointerCount(), 1);
    const next = ctrl.onPointerMove({ id: 10, x: 112, y: 105, pointerType: 'touch', timeStamp: 241 });
    assert.strictEqual(next.action, 'transform');
    assert.strictEqual(next.transform.tx, 22);
    assert.strictEqual(next.transform.ty, 15);
    const end = ctrl.onPointerUp({ id: 10, x: 112, y: 105, timeStamp: 250 });
    assert.strictEqual(end.action, 'pan-end');
    assert.ok(Math.abs(end.vx || 0) < 2, 'No bogus velocity spike after partial pointercancel');
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import * as engine from '../apps/tegnprint/src/engine.mjs';
import { buildModel } from '../apps/tegnprint/src/geometry.mjs';
import { exportSTL } from '../apps/tegnprint/src/stl.mjs';

const rectangle = (x, y, width, height) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
const solid = (points, holes = []) => ({ points, closed: true, holes });
const cutout = points => ({ points, closed: true, cutout: true });

function close(actual, expected, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}

function planarDiameter(xy) {
  let farthest = 0;
  for (const [i, [x, y]] of xy.entries()) {
    for (let j = i + 1; j < xy.length; j++) {
      farthest = Math.max(farthest, (x - xy[j][0]) ** 2 + (y - xy[j][1]) ** 2);
    }
  }
  return Math.sqrt(farthest);
}

function verifyMesh(triangles, expectedDepth) {
  const edges = new Map();
  let sixVolume = 0;
  for (let i = 0; i < triangles.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.subarray(i, i + 9);
    const vertices = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]].map(point => {
      assert.ok(point.every(Number.isFinite));
      close(point[2] === 0 ? 0 : point[2], point[2] === 0 ? 0 : expectedDepth);
      return point.join(',');
    });
    assert.equal(new Set(vertices).size, 3);
    assert.ok(Math.hypot(
      (by - ay) * (cz - az) - (bz - az) * (cy - ay),
      (bz - az) * (cx - ax) - (bx - ax) * (cz - az),
      (bx - ax) * (cy - ay) - (by - ay) * (cx - ax),
    ) > 0, 'every face has positive area');
    sixVolume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    for (let j = 0; j < 3; j++) {
      const a = vertices[j], b = vertices[(j + 1) % 3];
      const forward = a < b;
      const key = forward ? `${a}/${b}` : `${b}/${a}`;
      const [count, direction] = edges.get(key) ?? [0, 0];
      edges.set(key, [count + 1, direction + (forward ? 1 : -1)]);
    }
  }
  assert.ok(edges.size >= 6);
  for (const [edge, count] of edges) assert.deepEqual(count, [2, 0], `shared edge ${edge}`);
  return sixVolume / 6;
}

function verifyOpenCaps({ outlines: [outer], scale, triangles }, [x, y]) {
  const xs = outer.map(point => point[0]), ys = outer.map(point => point[1]);
  const px = (x - (Math.min(...xs) + Math.max(...xs)) / 2) * scale;
  const py = ((Math.min(...ys) + Math.max(...ys)) / 2 - y) * scale;
  for (let i = 0; i < triangles.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.subarray(i, i + 9);
    if (az !== bz || bz !== cz) continue;
    const turns = [
      (bx - ax) * (py - ay) - (by - ay) * (px - ax),
      (cx - bx) * (py - by) - (cy - by) * (px - bx),
      (ax - cx) * (py - cy) - (ay - cy) * (px - cx),
    ];
    assert.ok(turns.some(turn => turn < -1e-6) && turns.some(turn => turn > 1e-6), `cap over ${x},${y}`);
  }
}

test('two aligned drawn holes remain open in both caps of one manifold model', () => {
  const body = solid(rectangle(0, 0, 100, 60));
  const firstEye = cutout(rectangle(20, 20, 10, 10));
  const secondEye = cutout(rectangle(55, 20, 10, 10).reverse());
  const model = buildModel({ strokes: [body, firstEye, secondEye] });
  assert.deepEqual(model.bounds, { width: 100, height: 60, depth: 3 });
  assert.equal(model.components, 1);
  assert.equal(model.outlines.length, 3);
  close(verifyMesh(model.triangles, 3), (6000 - 200) * 3);
  verifyOpenCaps(model, [25, 25]);
  verifyOpenCaps(model, [60, 25]);
});

test('a drawn fish eye and automatic suspension both stay open at each aquarium size', () => {
  const fish = solid([[15, 53], [45, 73], [70, 50], [106, 44], [147, 78], [103, 110], [55, 95], [15, 110]]);
  const eye = cutout([[113, 69], [119, 72], [121, 77], [119, 82], [113, 85], [107, 82], [105, 77], [107, 72]]);
  for (const sizeMm of [20, 30, 40, 50]) {
    const model = buildModel({ strokes: [fish, eye], sizeMm, sizeBy: 'diameter', suspension: true, depthMm: 1.4,
      lineWidthMm: 3, minLineWidthMm: 1.25 });
    assert.equal(model.components, 1);
    assert.equal(model.outlines.length, 3);
    close(model.bounds.diameter, sizeMm);
    assert.ok(verifyMesh(model.triangles, 1.4) > 0);
    verifyOpenCaps(model, [113, 77]);
    const suspension = model.outlines.slice(1).find(hole => Math.abs(planarDiameter(hole) * model.scale - 2.8) < 0.03);
    assert.ok(suspension);
    verifyOpenCaps(model, suspension.reduce(([x, y], [hx, hy]) => [x + hx / suspension.length, y + hy / suspension.length], [0, 0]));
  }
});

test('cutout validation requires a single simple ring in material clear of every boundary', () => {
  const body = solid([[0, 0], [60, 0], [60, 50], [40, 50], [40, 15], [20, 15], [20, 50], [0, 50]],
    [rectangle(7, 24, 5, 5)]);
  const eye = cutout([[43, 20], [49, 20], [56, 20], [56, 30], [43, 30], [43, 20]]);
  const options = { lineWidthMm: 3 };
  assert.equal(typeof engine.canCutHole, 'function');
  assert.equal(engine.canCutHole([body], eye, options), true);
  const invalid = [
    ['outside', cutout(rectangle(62, 20, 5, 5))],
    ['crosses the concavity', cutout(rectangle(15, 30, 30, 5))],
    ['touches the outside edge', cutout(rectangle(0, 10, 5, 5))],
    ['has no area', cutout([[2, 12], [4, 12], [6, 12]])],
    ['crosses itself with nonzero signed area', cutout([[2, 6], [9, 12], [2, 12], [8, 6]])],
    ['retraces its edge', cutout([[2, 6], [9, 6], [7, 6], [7, 12], [2, 12]])],
    ['is open', { ...cutout(rectangle(2, 6, 5, 5)), closed: false }],
    ['touches an imported hole', cutout(rectangle(2, 24, 5, 5))],
    ['surrounds an imported hole', cutout(rectangle(5, 22, 10, 10))],
    ['overlaps a drawn hole', cutout(rectangle(42, 26, 7, 7))],
  ];
  const withEye = buildModel({ strokes: [body, eye] });
  for (const [reason, candidate] of invalid) {
    assert.equal(engine.canCutHole([body, eye], candidate, options), false, reason);
    const model = buildModel({ strokes: [body, eye, candidate] });
    assert.deepEqual(model.outlines, withEye.outlines, reason);
  }
  assert.equal(buildModel({ strokes: [eye] }).bounds, null);
});

test('a short collinear retrace across the closing seam preserves the cutout boundary', () => {
  const body = solid(rectangle(0, 0, 40, 30));
  const seam = cutout([[20, 10], [22, 10], [30, 10], [30, 20], [10, 20], [10, 10], [25, 10]]);
  assert.equal(engine.canCutHole([body], seam), true);
  const model = buildModel({ strokes: [body, seam] });
  close(verifyMesh(model.triangles, 3), (1200 - 200) * 3);
  verifyOpenCaps(model, [18, 15]);
});

test('drawing and print apply the same cutouts after the body moves or the print pen grows', () => {
  const first = cutout(rectangle(10, 10, 5, 5));
  const second = cutout(rectangle(20, 10, 5, 5));
  const options = { lineWidthMm: 2 };
  assert.equal(typeof engine.appliedCutouts, 'function');
  const original = [solid(rectangle(0, 0, 30, 30)), first, second];
  const applied = engine.appliedCutouts(original, options);
  assert.strictEqual(applied[0], first);
  assert.strictEqual(applied[1], second);
  assert.equal(applied.length, 2);
  const edited = [solid(rectangle(12, 0, 18, 30)), first, second];
  assert.deepEqual(engine.appliedCutouts(edited, options), [second]);
  assert.equal(buildModel({ ...options, strokes: edited }).outlines.length, 2);

  const strokes = [{ points: [[0, 0], [30, 0]] }, cutout(rectangle(10, 2, 5, 1))];
  assert.deepEqual(engine.appliedCutouts(strokes, options), []);
  assert.equal(buildModel({ ...options, strokes, minLineWidthMm: 10 }).outlines.length, 1);
});

test('a closed shape drawn across an entire earlier hole fills it in the drawing and the mesh', () => {
  const body = solid(rectangle(0, 0, 40, 30));
  const eye = cutout(rectangle(12, 10, 12, 10));
  const refill = solid(rectangle(10, 8, 16, 14));
  const strokes = [body, eye, refill];
  const model = buildModel({ strokes });
  assert.deepEqual(engine.appliedCutouts(strokes), []);
  assert.deepEqual(engine.visibleCutouts(strokes), []);
  assert.equal(model.outlines.length, 1);
  close(verifyMesh(model.triangles, 3), 3600);
});

test('partly painting over a hole leaves the uncovered part open and hit-testable', () => {
  const body = solid(rectangle(0, 0, 40, 30));
  const eye = cutout(rectangle(12, 10, 12, 10));
  const refill = solid(rectangle(9, 7, 12, 16));
  const strokes = [body, eye, refill];
  const model = buildModel({ strokes });
  close(verifyMesh(model.triangles, 3), (1200 - 30) * 3);
  verifyOpenCaps(model, [22, 15]);
  const [{ stroke, regions: [{ points, holes }] }] = engine.visibleCutouts(strokes);
  assert.strictEqual(stroke, eye);
  assert.deepEqual(holes, []);
  assert.deepEqual(points.map(([x, y]) => `${x},${y}`).sort(), ['21,10', '21,20', '24,10', '24,20']);
  assert.strictEqual(engine.appliedCutouts(strokes)[0], eye);
});

test('painting an island or a bridge into an earlier hole preserves all remaining open regions', () => {
  const body = solid(rectangle(0, 0, 40, 30));
  const eye = cutout(rectangle(12, 10, 12, 10));
  const island = solid(rectangle(16, 13, 4, 4));
  const bridge = solid(rectangle(16, 7, 4, 16));
  const islandDrawing = [body, eye, island];
  const [annulus] = engine.visibleCutouts(islandDrawing);
  assert.strictEqual(annulus.stroke, eye);
  assert.equal(annulus.regions.length, 1);
  assert.equal(annulus.regions[0].holes.length, 1);
  assert.equal(buildModel({ strokes: islandDrawing }).components, 2);
  const bridgeDrawing = [body, eye, bridge];
  const [split] = engine.visibleCutouts(bridgeDrawing);
  assert.strictEqual(split.stroke, eye);
  assert.equal(split.regions.length, 2);
  const model = buildModel({ strokes: bridgeDrawing });
  assert.equal(model.components, 1);
  assert.equal(model.outlines.length, 3);
  close(verifyMesh(model.triangles, 3), (1200 - 80) * 3);
});

test('a later cut can open filled material at the same location again', () => {
  const body = solid(rectangle(0, 0, 40, 30));
  const eye = cutout(rectangle(12, 10, 12, 10));
  const refill = solid(rectangle(9, 7, 16, 16));
  const newEye = cutout(rectangle(14, 11, 7, 6));
  const filled = [body, eye, refill];
  assert.equal(engine.canCutHole(filled, newEye), true);
  const model = buildModel({ strokes: [...filled, newEye] });
  assert.deepEqual(engine.appliedCutouts([...filled, newEye]), [newEye]);
  close(verifyMesh(model.triangles, 3), (1200 - 42) * 3);
  verifyOpenCaps(model, [18, 14]);
});

test('the printable opening and wall are checked after an earlier cutout is partly painted over', () => {
  const body = solid(rectangle(0, 0, 40, 30));
  const eye = cutout(rectangle(12, 10, 12, 10));
  const options = { minOpening: 4, minWall: 2 };
  const base = [body, eye];
  assert.equal(engine.unsafeVisibleCutout(base, options), null);
  assert.strictEqual(engine.unsafeVisibleCutout([...base, solid(rectangle(10, 8, 11, 14))], options), eye);
  assert.strictEqual(engine.unsafeVisibleCutout([...base, solid(rectangle(17.5, 8, 1, 14))], options), eye);
  assert.equal(engine.unsafeVisibleCutout([...base, solid(rectangle(10, 8, 16, 14))], options), null);
});

test('minimum print pen width leaves the same visible opening around a later overdrawn line', () => {
  const body = solid(rectangle(0, 0, 40, 30));
  const eye = cutout(rectangle(12, 10, 12, 10));
  const bridge = { points: [[18, 5], [18, 25]], lineWidth: 2 };
  const strokes = [body, eye, bridge];
  for (const minLineWidthMm of [0, 8]) {
    const model = buildModel({ strokes, minLineWidthMm });
    close(verifyMesh(model.triangles, 3), (1200 - 100) * 3);
    verifyOpenCaps(model, [15, 15]);
    verifyOpenCaps(model, [21, 15]);
  }
});

test('the closed freehand ink edge adds one full round pen width to the outer dimensions', () => {
  const shape = solid(rectangle(0, 0, 40, 30));
  const pen = { ...shape, inkEdge: true, lineWidth: 4 };
  const model = buildModel({ strokes: [pen] });
  assert.deepEqual(model.bounds, { width: 44, height: 34, depth: 3 });
  close(verifyMesh(model.triangles, 3), (1200 + 280 + 4 * Math.PI) * 3, 0.6);
  assert.deepEqual(buildModel({ strokes: [shape], lineWidthMm: 4 }).bounds, { width: 40, height: 30, depth: 3 });
});

test('an open freehand stroke can enclose a filled area with the outside edge of an earlier figure', () => {
  const body = solid(rectangle(0, 0, 45, 25));
  const points = [[15, 22], [15, 35], [30, 35], [30, 22]];
  const trace = { points, lineWidth: 2 };
  const stroke = { ...trace, joinsFill: true };
  const legacy = buildModel({ strokes: [body, trace] });
  const filled = buildModel({ strokes: [body, stroke] });
  assert.equal(legacy.outlines.length, 2);
  assert.equal(filled.outlines.length, 1);
  close(verifyMesh(filled.triangles, 3) - verifyMesh(legacy.triangles, 3), 13 * 9 * 3);
  const [{ stroke: source, regions }] = engine.joinedFills([body, stroke]);
  assert.strictEqual(source, stroke);
  assert.equal(regions.length, 1);
  assert.deepEqual(regions[0].holes, []);
  assert.deepEqual(regions[0].points.map(point => point.join(',')).sort(), ['16,25', '16,34', '29,25', '29,34']);
  close(verifyMesh(buildModel({ strokes: [body, stroke], minLineWidthMm: 4 }).triangles, 3) -
    verifyMesh(buildModel({ strokes: [body, trace], minLineWidthMm: 4 }).triangles, 3), 11 * 8 * 3);
  assert.deepEqual(engine.joinedFills([body]), []);
});

test('filling along a figure edge preserves an earlier cutout and permits later cuts inside the new area', () => {
  const body = solid(rectangle(0, 0, 45, 25));
  const eye = cutout(rectangle(20, 16, 6, 5));
  const stroke = { points: [[15, 22], [15, 35], [30, 35], [30, 22]], lineWidth: 2, joinsFill: true };
  const newHole = cutout(rectangle(19, 27, 5, 4));
  const strokes = [body, eye, stroke];
  assert.strictEqual(engine.appliedCutouts(strokes)[0], eye);
  assert.equal(engine.canCutHole(strokes, newHole), true);
  const model = buildModel({ strokes: [...strokes, newHole] });
  assert.equal(model.outlines.length, 3);
  assert.ok(verifyMesh(model.triangles, 3) > 0);
  verifyOpenCaps(model, [22, 18]);
  verifyOpenCaps(model, [21, 29]);
});

test('an open stroke with one end clear of the figure stays open even if its print pen widens', () => {
  const body = solid(rectangle(0, 0, 45, 25));
  const trace = { points: [[15, 22], [15, 35], [30, 35], [30, 28]], lineWidth: 2 };
  const stroke = { ...trace, joinsFill: true };
  assert.deepEqual(engine.joinedFills([body, stroke]), []);
  for (const minLineWidthMm of [0, 8]) {
    const unfilled = buildModel({ strokes: [body, trace], minLineWidthMm });
    assert.deepEqual(buildModel({ strokes: [body, stroke], minLineWidthMm }).outlines, unfilled.outlines);
  }
  const moved = solid(rectangle(0, 0, 45, 20));
  const closesOnBody = { ...stroke, points: [[15, 22], [15, 35], [30, 35], [30, 22]] };
  assert.deepEqual(engine.joinedFills([moved, closesOnBody]), []);
});

test('optional aquarium limits require wall clearance and a circular opening', () => {
  const body = solid(rectangle(0, 0, 100, 60));
  const nearEdge = cutout(rectangle(3, 20, 10, 10));
  const narrow = cutout(rectangle(25, 20, 15, 3));
  const small = cutout(rectangle(25, 20, 3, 3));
  const fits = cutout(rectangle(4, 20, 5, 9));
  const options = { minWall: 4, minOpening: 5 };
  assert.equal(engine.canCutHole([body], nearEdge), true);
  assert.equal(engine.canCutHole([body], small), true);
  assert.equal(engine.canCutHole([body], nearEdge, options), false);
  assert.equal(engine.canCutHole([body], narrow, options), false);
  assert.equal(engine.canCutHole([body], small, options), false);
  assert.equal(engine.canCutHole([body], fits, options), true);
  assert.deepEqual(engine.appliedCutouts([body, nearEdge, small]), [nearEdge, small]);
});

test('a small freehand hole grows just enough around its center and keeps its proportions', () => {
  assert.equal(typeof engine.fitSmallCutout, 'function');
  const strokes = [solid(rectangle(0, 0, 100, 60))];
  const eye = cutout(rectangle(29, 19, 12, 8));
  const options = { minWall: 4, minOpening: 12 };
  assert.equal(engine.canCutHole(strokes, eye, options), false);
  const result = engine.fitSmallCutout(strokes, eye, options);
  assert.equal(engine.canCutHole(strokes, result, options), true);
  assert.deepEqual(eye.points, rectangle(29, 19, 12, 8));
  const [[left, top], [right], [, bottom]] = result.points;
  close((left + right) / 2, 35);
  close((top + bottom) / 2, 23);
  close((right - left) / (bottom - top), 1.5);
  close(bottom - top, 12, 0.01);
});

test('a freehand hole that already fits stays unchanged', () => {
  const body = solid(rectangle(0, 0, 100, 60));
  const eye = cutout(rectangle(30, 20, 20, 15));
  assert.equal(engine.fitSmallCutout([body], eye, { minWall: 4, minOpening: 12 }), eye);
});

test('a freehand hole cannot grow into the required wall around another opening or the edge', () => {
  const body = solid(rectangle(0, 0, 100, 60));
  const previousEye = cutout(rectangle(44, 15, 10, 20));
  const options = { minWall: 4, minOpening: 12 };
  for (const eye of [cutout(rectangle(30, 20, 9, 8)), cutout(rectangle(5, 20, 9, 8))]) {
    assert.equal(engine.canCutHole([body, previousEye], eye, { minWall: 4 }), true);
    assert.equal(engine.fitSmallCutout([body, previousEye], eye, options), null);
  }
});

test('freehand fitting rejects crossed, very small and very narrow traces', () => {
  const body = solid(rectangle(0, 0, 100, 60));
  const rejected = [
    cutout([[20, 20], [29, 29], [22, 29], [30, 20]]),
    cutout(rectangle(29, 19, 5, 5)),
    cutout(rectangle(29, 19, 20, 4)),
  ];
  for (const eye of rejected) {
    assert.equal(engine.fitSmallCutout([body], eye, { minWall: 4, minOpening: 12 }), null);
  }
});

test('a requested size takes precedence over the drawing scale for a filled outline with a hole', () => {
  const model = buildModel({ strokes: [solid(rectangle(40, 20, 20, 16), [rectangle(45, 24, 10, 8)])], sizeMm: 80, scale: 0.4, depthMm: 3 });
  assert.deepEqual(model.bounds, { width: 80, height: 64, depth: 3 });
  assert.equal(model.components, 1);
  assert.equal(model.outlines.length, 2);
  close(verifyMesh(model.triangles, 3), (80 * 64 - 40 * 32) * 3);
  assert.equal(Math.min(...model.triangles.filter((_, i) => i % 3 === 0)), -40);
  assert.equal(Math.max(...model.triangles.filter((_, i) => i % 3 === 0)), 40);
});

test('a fixed drawing scale preserves existing dimensions when a new figure is added', () => {
  const first = solid(rectangle(0, 0, 20, 16));
  const second = solid(rectangle(30, 25, 10, 5));
  const initial = buildModel({ strokes: [first], scale: 0.4, depthMm: 2.5 });
  const extended = buildModel({ strokes: [first, second], scale: 0.4, depthMm: 2.5 });
  assert.deepEqual(initial.bounds, { width: 8, height: 6.4, depth: 2.5 });
  assert.deepEqual(extended.bounds, { width: 16, height: 12, depth: 2.5 });
  assert.equal(extended.components, 2);
  close(verifyMesh(initial.triangles, 2.5), 128);
  close(verifyMesh(extended.triangles, 2.5), 148);
});

test('the gap at a point contact stays 0.01 mm from the shared point at a fixed scale', () => {
  const strokes = [solid(rectangle(0, 0, 20, 16)), solid(rectangle(20, 16, 10, 8))];
  const model = buildModel({ strokes, scale: 0.4 });
  assert.equal(model.components, 2);
  close(verifyMesh(model.triangles, 3), 192);
  let closest = Infinity;
  for (let index = 0; index < model.triangles.length; index += 3) {
    const [x, y] = model.triangles.subarray(index, index + 2);
    closest = Math.min(closest, Math.hypot(x - 2, y + 1.6));
  }
  close(closest, 0.01, 0.0001);
});

test('overlap joins connected figures, and separate pieces remain printable', () => {
  const model = buildModel({ strokes: [solid(rectangle(0, 0, 20, 10)), solid(rectangle(10, 0, 20, 10)), solid(rectangle(10, 20, 10, 10))], depthMm: 4 });
  assert.equal(model.components, 2);
  assert.deepEqual(model.bounds, { width: 30, height: 30, depth: 4 });
  close(verifyMesh(model.triangles, 4), 400 * 4);
});

test('a freehand line with a dot yields separate closed solids and counts their thickness in size', () => {
  const strokes = [{ points: [[5, 5], [5, 5], [25, 5]] }, { points: [[15, 20]] }];
  const model = buildModel({ strokes, lineWidthMm: 4, sizeMm: 48, depthMm: 2.5 });
  assert.equal(model.components, 2);
  close(model.bounds.width, 48);
  close(model.bounds.height, 38, 0.2);
  assert.ok(verifyMesh(model.triangles, 2.5) > 900);
});

test('open strokes keep their physical width when another figure is added at a fixed scale', () => {
  const line = { points: [[0, 0], [60, 0]], lineWidth: 0.3 };
  const dot = { points: [[80, 20]] };
  const options = { lineWidthMm: 9, minLineWidthMm: 1.25, scale: 0.25 };
  const initial = buildModel({ ...options, strokes: [line] });
  const extended = buildModel({ ...options, strokes: [line, dot] });
  close(initial.bounds.height, 1.25);
  const [strokeBounds, dotBounds] = [...extended.componentBounds].sort((a, b) => b.width - a.width);
  close(strokeBounds.width, initial.bounds.width);
  close(strokeBounds.height, initial.bounds.height);
  close(dotBounds.width, 2.25);
  close(dotBounds.height, 2.25);
  assert.ok(verifyMesh(extended.triangles, 3) > 0);
});

test('a fitted model keeps its requested size and minimum pen width', () => {
  const strokes = [{ points: [[0, 0], [200, 0]] }, { points: [[50, 40]] }];
  const options = { strokes, lineWidthMm: 0.3, minLineWidthMm: 1.25 };
  const model = buildModel({ ...options, sizeMm: 20 });
  const fixed = buildModel({ ...options, scale: model.scale });
  close(model.bounds.width, 20);
  close(fixed.bounds.width, 20);
  assert.equal(model.componentBounds.length, 2);
  for (const { height } of model.componentBounds) assert.ok(height >= 1.24, `stroke height ${height} mm`);
  assert.ok(verifyMesh(model.triangles, 3) > 0);
});

test('the planar diameter fits a horizontal, vertical or diagonal stroke to the requested size', () => {
  for (const end of [[230, 20], [30, 220], [200, 190]]) {
    for (const sizeMm of [20, 30, 40, 50]) {
      const model = buildModel({ strokes: [{ points: [[30, 20], end] }], sizeMm,
        depthMm: 1.4, minLineWidthMm: 1.25, sizeBy: 'diameter' });
      close(model.bounds.diameter, sizeMm);
      assert.ok(Math.min(model.bounds.width, model.bounds.height) >= 1.24);
      const xy = [];
      for (let i = 0; i < model.triangles.length; i += 3) xy.push(model.triangles.subarray(i, i + 2));
      close(planarDiameter(xy), sizeMm);
      assert.equal(model.components, 1);
      assert.ok(verifyMesh(model.triangles, 1.4) > 0);
    }
  }
});

test('a fish keeps a 2.8 mm through hole and exact size, including when an eye extends a thin stroke', () => {
  const figures = [
    solid([[15, 53], [45, 73], [70, 50], [106, 44], [147, 78], [103, 110], [55, 95], [15, 110]]),
    { points: [[30, 30], [230, 30]] },
    { points: [[30, 30], [30, 230]] },
    { points: [[30, 30], [200, 200]] },
  ];
  for (const stroke of figures) {
    for (const sizeMm of [20, 30, 40, 50]) {
      const model = buildModel({ strokes: [stroke], sizeMm, sizeBy: 'diameter', suspension: true,
        depthMm: 1.4, lineWidthMm: 3, minLineWidthMm: 1.25 });
      assert.equal(model.components, 1);
      assert.equal(model.outlines.length, 2);
      close(model.bounds.diameter, sizeMm);
      const [outer, hole] = model.outlines;
      close(planarDiameter(hole) * model.scale, 2.8, 0.03);
      assert.ok(Math.min(...hole.map(([, y]) => y)) < (Math.min(...outer.map(([, y]) => y)) + Math.max(...outer.map(([, y]) => y))) / 2);
      const stl = new DataView(exportSTL(model));
      const xy = [];
      for (let offset = 84; offset < stl.byteLength; offset += 50) {
        for (let vertex = offset + 12; vertex < offset + 48; vertex += 12) {
          xy.push([stl.getFloat32(vertex, true), stl.getFloat32(vertex + 4, true)]);
        }
      }
      close(planarDiameter(xy), sizeMm);
      assert.ok(verifyMesh(model.triangles, 1.4) > 0);
    }
  }
});

test('component bounds report a tiny filled shape without thickening it', () => {
  const strokes = [solid(rectangle(0, 0, 8, 4)), solid(rectangle(10, 20, 1, 0.6))];
  const model = buildModel({ strokes, minLineWidthMm: 1.25, scale: 0.5 });
  const [small, large] = [...model.componentBounds].sort((a, b) => a.width - b.width);
  close(small.width, 0.5);
  close(small.height, 0.3);
  close(large.width, 4);
  close(large.height, 2);
});

test('touching contours and self-crossing outlines keep closed triangle edges', () => {
  const model = buildModel({ strokes: [solid([[0, 0], [12, 12], [0, 12], [12, 0]])] });
  assert.equal(model.components, 2);
  close(verifyMesh(model.triangles, 3), 12 * 12 / 2 * 3);
});

test('binary STL contains the same vertices as the model and valid face normals', () => {
  const model = buildModel({ strokes: [solid(rectangle(1, 2, 20, 10))], depthMm: 3 });
  const stl = new DataView(exportSTL(model));
  const count = model.triangles.length / 9;
  assert.equal(stl.getUint32(80, true), count);
  assert.equal(stl.byteLength, 84 + count * 50);
  for (let i = 0; i < count; i++) {
    const offset = 84 + i * 50;
    close(Math.hypot(...[0, 4, 8].map(delta => stl.getFloat32(offset + delta, true))), 1);
    for (let j = 0; j < 9; j++) assert.equal(stl.getFloat32(offset + 12 + j * 4, true), model.triangles[i * 9 + j]);
    assert.equal(stl.getUint16(offset + 48, true), 0);
  }
});

test('empty and zero-area drawings cannot be exported', () => {
  for (const strokes of [[], [solid([[0, 0], [1, 0], [2, 0]])]]) {
    const model = buildModel({ strokes });
    assert.equal(model.bounds, null);
    assert.equal(model.triangles.length, 0);
    assert.throws(() => exportSTL(model), /figur/);
  }
});

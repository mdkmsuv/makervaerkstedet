import assert from 'node:assert/strict';
import test from 'node:test';
import { addSuspension } from '../apps/tegnprint/src/suspension.mjs';
import { regionPoints, unitedRegions } from '../apps/tegnprint/src/polygons.mjs';

const rectangle = (x, y, width, height) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
const fishRegion = (points, holes = []) => unitedRegions([{ points, holes, closed: true }], 1).map(regionPoints);

function bounds(points) {
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

function distanceToEdge([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx ** 2 + dy ** 2)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function verifySuspension(result, scale, existingHoles = 0) {
  assert.equal(result.length, 1, 'fish and suspension form one part');
  const { points, holes } = result[0];
  assert.equal(holes.length, existingHoles + 1);
  const hole = holes.find(ring => {
    const { left, right } = bounds(ring);
    return Math.abs((right - left) * scale - 2.8) < 0.001;
  });
  assert.ok(hole, 'suspension has 2.8 mm of horizontal clearance');
  const { left, top, right, bottom } = bounds(hole);
  assert.ok(Math.abs((bottom - top) * scale - 2.8) < 0.001);
  const boundaries = [points, ...holes.filter(ring => ring !== hole)];
  for (const point of hole) {
    for (const ring of boundaries) {
      const clearance = Math.min(...ring.map((a, index) => distanceToEdge(point, a, ring[(index + 1) % ring.length])));
      assert.ok(clearance * scale >= 1.19, `clearance is ${clearance * scale} mm`);
    }
  }
  const allPoints = [points, ...holes].flat().map(point => point.join(','));
  assert.equal(new Set(allPoints).size, allPoints.length, 'no repeated or tangent boundary vertices');
  return [(left + right) / 2, (top + bottom) / 2];
}

test('a broad body receives a hole near the upper edge and its horizontal center', () => {
  const regions = fishRegion(rectangle(0, 0, 180, 90));
  const original = structuredClone(regions);
  for (const scale of [0.11, 0.25]) {
    const result = addSuspension(regions, { scale });
    const [x, y] = verifySuspension(result, scale);
    assert.deepEqual(bounds(result[0].points), bounds(regions[0].points));
    assert.ok(Math.abs(x - 90) * scale < 0.5);
    assert.ok(y * scale < 3);
    assert.deepEqual(addSuspension(regions, { scale }), result);
  }
  assert.deepEqual(regions, original);
});

test('a thin stroke receives a joined exterior eye with an open hole', () => {
  for (const scale of [0.11, 0.25]) {
    const regions = unitedRegions([{ points: [[0, 90], [180, 20]] }], 1.25 / scale).map(regionPoints);
    const result = addSuspension(regions, { scale });
    const [x] = verifySuspension(result, scale);
    assert.ok(Math.abs(x - 90) * scale < 3);
    assert.ok(bounds(result[0].points).left <= bounds(regions[0].points).left);
    assert.ok(bounds(result[0].points).right >= bounds(regions[0].points).right);
    assert.notDeepEqual(result[0].points, regions[0].points);
  }
});

test('a tilted concave body keeps its existing opening and places the suspension in solid material', () => {
  const outline = [[0, 50], [55, 0], [85, 35], [130, 20], [170, 55], [155, 90], [105, 110], [45, 105]];
  const opening = [[90, 58], [123, 50], [134, 75], [103, 84]];
  const regions = fishRegion(outline, [opening]);
  for (const scale of [0.12, 0.26]) {
    const result = addSuspension(regions, { scale });
    const [x, y] = verifySuspension(result, scale, 1);
    assert.deepEqual(bounds(result[0].points), bounds(regions[0].points));
    assert.ok(x > 35 && x < 126);
    assert.ok(y < 70);
  }
});

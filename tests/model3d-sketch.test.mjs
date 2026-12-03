import test from 'node:test';
import assert from 'node:assert/strict';
import {sketchArc} from '../apps/3dprint/web/model3d/sketch-arc.js';
import {freehandOutline} from '../apps/3dprint/web/model3d/sketch-freehand.js';
import {changeSketchSegment, moveSketchHandle, sketchHandles, sketchIsClosed, sketchSegments} from '../apps/3dprint/web/model3d/sketch-points.js';

const grid = [80, 70];

test('a three-point arc goes through the chosen point and can touch the axis', () => {
  const {points} = sketchArc([0, 30], [15, 15], [0, 0], grid);
  assert.deepEqual(points[0], [0, 30]);
  assert.deepEqual(points.at(-1), [0, 0]);
  assert(points.some(([x, y]) => x === 15 && y === 15));
  assert(points.every(([x, y]) => x >= 0 && x <= 15 && y >= 0 && y <= 30));
  assert(points.length < 41);
});

test('the arc takes the long route when the guide point is on that side', () => {
  const {points} = sketchArc([40, 30], [20, 30], [30, 40], grid);
  assert(points.some(([x, y]) => x === 30 && y === 20), 'includes the actual low point');
  assert(points.findIndex(([x, y]) => x === 30 && y === 20) < points.findIndex(([x, y]) => x === 20 && y === 30));
});

test('an arc may go outside the grid even if each click was inside it', () => {
  assert.equal(sketchArc([0, 10], [2, 1], [20, 10], grid).issue, 'outside');
  assert.equal(sketchArc([0, 10], [10, 10], [20, 10], grid).issue, 'straight');
});

test('a freehand outline keeps corners, drops redundant samples and closes without a duplicated start', () => {
  const drawing = [[0, 0], [10, .1], [20, 0], [20, 5], [20, 12], [10, 12], [0, 12], [0, .2]];
  assert.deepEqual(freehandOutline(drawing), [[0, 0], [20, 0], [20, 12], [0, 12]]);
  assert.deepEqual(freehandOutline([[0, 0], [10, .1], [20, 0]]), []);
});

test('moving the first point of a closed sketch keeps the closing arc attached', () => {
  const start = [0, 0], middle = [0, 30], bend = [15, 15];
  const vertices = [{point:start}, {point:middle}, {point:start, bend, arc:sketchArc(middle, bend, start, grid).points}];
  assert.deepEqual(sketchHandles(vertices).map(({label}) => label), ['Punkt 1', 'Punkt 2', 'Buepunkt 1']);
  const {vertices:moved} = moveSketchHandle(vertices, {kind:'point', index:0}, [0, 2], grid);
  assert(sketchIsClosed(moved));
  assert.deepEqual(moved.at(-1).arc.at(-1), [0, 2]);
  assert.deepEqual(vertices.at(-1).arc.at(-1), [0, 0]);
  assert.equal(moveSketchHandle(vertices, {kind:'bend', index:2}, [0, 15], grid).issue, 'straight');
  assert.equal(moveSketchHandle(vertices, {kind:'point', index:0}, middle, grid).issue, 'same-point');
});

test('moving an endpoint shared by two arcs updates both arcs in one edit', () => {
  const left = [5,10], join = [25,10], right = [45,10];
  const bendA = [15,16], bendB = [35,16];
  const vertices = [
    {point:left},
    {point:join, bend:bendA, arc:sketchArc(left, bendA, join, grid).points},
    {point:right, bend:bendB, arc:sketchArc(join, bendB, right, grid).points},
  ];
  const {vertices:moved} = moveSketchHandle(vertices, {kind:'point', index:1}, [25,12], grid);
  assert.deepEqual(moved[1].arc.at(-1), [25,12]);
  assert.deepEqual(moved[2].arc[0], [25,12]);
  assert.deepEqual(vertices[2].arc[0], join);
});

test('changing a closing line at the axis bends inward and preserves both endpoints', () => {
  const shape = [[0, 0], [20, 0], [20, 24], [0, 24]].map(point => ({point}));
  const closing = sketchSegments(shape).at(-1);
  assert.equal(closing.label, 'Linje 4–1');
  const {vertices} = changeSketchSegment(shape, closing, 100, grid);
  assert(sketchIsClosed(vertices));
  assert.equal(sketchSegments(vertices).at(-1).key, closing.key);
  assert.deepEqual(vertices.at(-1).bend, [6,12]);
  assert.deepEqual(vertices.at(-1).arc[0], shape.at(-1).point);
  assert.deepEqual(vertices.at(-1).arc.at(-1), shape[0].point);
  const flat = changeSketchSegment(vertices, sketchSegments(vertices).at(-1), 100, grid).vertices;
  assert(sketchIsClosed(flat));
  assert.equal(flat.at(-1).bend, null);
});

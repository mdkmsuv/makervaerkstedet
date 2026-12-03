import {sketchArc} from './sketch-arc.js';

export const sketchIsClosed = vertices => vertices.length > 1 && vertices.at(-1).point === vertices[0].point;
export const sketchOutline = vertices => vertices.flatMap(({point, arc}) => arc ? arc.slice(1) : [point]);

export function sketchHandles(vertices) {
  const closed = sketchIsClosed(vertices);
  const handles = [];
  let bends = 0;
  for (const [index, {point, bend}] of vertices.entries()) {
    if (bend) handles.push({key:`bend-${index}`, kind:'bend', index, point:bend, label:`Buepunkt ${++bends}`});
    if (!closed || index !== vertices.length - 1) {
      handles.push({key:`point-${index}`, kind:'point', index, point, label:`Punkt ${index + 1}`});
    }
  }
  return handles;
}

export function sketchSegments(vertices) {
  const closed = sketchIsClosed(vertices);
  const segments = [];
  function add(index, from, to, {point, arc, bend}) {
    const start = vertices[index - 1].point;
    segments.push({key:`segment-${from}-${to}`, kind:'segment', index, start, end:point, bend,
      points:arc ?? [start, point], label:`${bend ? 'Bue' : 'Linje'} ${from}–${to}`});
  }
  for (let i = 1; i < vertices.length; i++) {
    add(i, i, closed && i === vertices.length - 1 ? 1 : i + 1, vertices[i]);
  }
  if (!closed && (vertices.length >= 3 || vertices[1]?.bend)) {
    add(vertices.length, vertices.length, 1, {point:vertices[0].point, bend:null});
  }
  return segments;
}

export function changeSketchSegment(vertices, segment, pointLimit, bounds) {
  const {start, end, index} = segment;
  const changed = [...vertices];
  if (segment.bend) {
    changed[index] = {point:end, bend:null, arc:null};
    return {vertices:changed};
  }
  if (index === vertices.length && vertices.length >= pointLimit) return {issue:'capacity'};
  const [dx, dy] = end.map((value, axis) => value - start[axis]);
  const length = Math.hypot(dx, dy);
  if (!length) return {issue:'straight'};
  const outline = sketchOutline(vertices);
  const area = outline.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = outline[(i + 1) % outline.length];
    return sum + x * nextY - y * nextX;
  }, 0);
  const outward = area < 0 ? -1 : 1;
  const midpoint = start.map((value, axis) => (value + end[axis]) / 2);
  const offset = Math.min(6, length / 4) / length;
  // Prefer a visible outward bend; at a grid edge or the axis bend into the drawing instead.
  for (const direction of [outward, -outward, outward / 2, -outward / 2]) {
    const bend = [midpoint[0] + dy * direction * offset, midpoint[1] - dx * direction * offset]
      .map(value => Math.round(value * 100) / 100);
    const arc = sketchArc(start, bend, end, bounds);
    if (arc.issue) continue;
    changed[index] = {point:end, bend, arc:arc.points};
    return {vertices:changed};
  }
  return {issue:'outside'};
}

export function moveSketchHandle(vertices, {kind, index}, point, [width, height]) {
  const [x, y] = point;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > width || y < 0 || y > height) return {issue:'bounds'};
  const vertex = vertices[index];
  if (!vertex?.[kind]) return {issue:'bounds'};
  if (vertex[kind][0] === x && vertex[kind][1] === y) return {vertices};

  const last = vertices.length - 1, closed = sketchIsClosed(vertices);
  if (kind === 'point' && vertices.some(({point:[a, b]}, i) => i !== index && (!closed || i !== last) && a === x && b === y)) {
    return {issue:'same-point'};
  }
  const moved = [...vertices];
  moved[index] = {...vertex, [kind]:point};
  if (kind === 'point' && index === 0 && closed) moved[last] = {...vertices[last], point};

  for (let i = 1; i < moved.length; i++) {
    const current = moved[i];
    if (!current.bend || (current === vertices[i] && moved[i - 1].point === vertices[i - 1].point)) continue;
    const arc = sketchArc(moved[i - 1].point, current.bend, current.point, [width, height]);
    if (arc.issue) return {issue:arc.issue};
    moved[i] = {...current, arc:arc.points};
  }
  return {vertices:moved};
}

import { ShapeUtils, Vector2 } from 'three';
import { regionPoints, separatePointContacts, unitedRegions } from './polygons.mjs';
import { addSuspension } from './suspension.mjs';

function extents(regions) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const { points } of regions) {
    for (const [x, y] of points) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

const edgeKey = (a, b) => a < b ? `${a}/${b}` : `${b}/${a}`;
const faceTurn = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function capTriangles(rings, points) {
  const faces = ShapeUtils.triangulateShape(rings[0], rings.slice(1)).filter(([a, b, c]) => faceTurn(points[a], points[b], points[c]));
  const unmatched = new Map();
  const useEdge = (a, b) => {
    const key = edgeKey(a, b);
    if (!unmatched.delete(key)) unmatched.set(key, [a, b]);
  };
  let start = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) useEdge(start + i, start + (i + 1) % ring.length);
    start += ring.length;
  }
  for (const [a, b, c] of faces) {
    useEdge(a, b);
    useEdge(b, c);
    useEdge(c, a);
  }
  if (!unmatched.size) return faces;

  // Earcut can bridge aligned holes with mismatched edges on either side of
  // the bridge. Split any long edge at the skipped vertices so the caps
  // meet the other triangles and each hole wall at the same edges.
  const candidates = new Set([...unmatched.values()].flat());
  const splits = new Map();
  for (const [aIndex, bIndex] of unmatched.values()) {
    const a = points[aIndex], b = points[bIndex];
    const axis = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 'x' : 'y';
    const between = [];
    for (const index of candidates) {
      const point = points[index];
      const fraction = (point[axis] - a[axis]) / (b[axis] - a[axis]);
      if (fraction > 0 && fraction < 1 && !faceTurn(a, b, point)) between.push([index, fraction]);
    }
    if (between.length) splits.set(edgeKey(aIndex, bIndex), { start: aIndex,
      points: between.sort((a, b) => a[1] - b[1]).map(([index]) => index) });
  }

  const repaired = [];
  function splitFace(face) {
    const side = face.findIndex((index, i) => splits.has(edgeKey(index, face[(i + 1) % 3])));
    if (side === -1) {
      repaired.push(face);
      return;
    }
    const a = face[side], b = face[(side + 1) % 3], c = face[(side + 2) % 3];
    const split = splits.get(edgeKey(a, b));
    const edge = [a, ...(split.start === a ? split.points : split.points.slice().reverse()), b];
    for (let i = 1; i < edge.length; i++) splitFace([edge[i - 1], edge[i], c]);
  }
  for (const face of faces) splitFace(face);
  return repaired;
}

function addRegionTriangles(target, region, toVertex, depth) {
  const rings = [region.points, ...region.holes].map(ring => ring.map(toVertex));
  const points = rings.flat();
  const triangle = (a, az, b, bz, c, cz) => target.push(a.x, a.y, az, b.x, b.y, bz, c.x, c.y, cz);
  for (const [aIndex, bIndex, cIndex] of capTriangles(rings, points)) {
    const a = points[aIndex], b = points[bIndex], c = points[cIndex];
    const turn = faceTurn(a, b, c);
    if (!turn) continue;
    const [second, third] = turn > 0 ? [b, c] : [c, b];
    triangle(a, depth, second, depth, third, depth);
    triangle(a, 0, third, 0, second, 0);
  }
  for (const ring of rings) {
    // After converting from screen Y to print Y the material lies on the
    // right side of each directed edge, including the edges around holes.
    for (let index = 0; index < ring.length; index++) {
      const a = ring[index], b = ring[(index + 1) % ring.length];
      triangle(b, 0, a, 0, a, depth);
      triangle(b, 0, a, depth, b, depth);
    }
  }
}

const emptyModel = () => ({
  triangles: new Float32Array(), bounds: null, outlines: [], components: 0, componentBounds: [], scale: null,
});

function longestSide(regions) {
  const { width, height } = extents(regions);
  return Math.max(width, height);
}

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const squaredDistance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

function hullHalf(points) {
  const outline = [];
  for (const point of points) {
    while (outline.length > 1 && cross(outline.at(-2), outline.at(-1), point) <= 0) outline.pop();
    outline.push(point);
  }
  return outline.slice(0, -1);
}

function diameter(regions) {
  // Farthest points lie on the convex hull. For each edge, advance to
  // its opposite hull vertex without searching the whole outline again.
  const points = regions.flatMap(({ points }) => points).sort(([ax, ay], [bx, by]) => ax - bx || ay - by);
  const hull = hullHalf(points).concat(hullHalf(points.reverse()));
  let farthest = 0, opposite = 1;
  for (let index = 0; index < hull.length; index++) {
    const start = hull[index], end = hull[(index + 1) % hull.length];
    const next = () => (opposite + 1) % hull.length;
    const area = position => cross(start, end, hull[position]);
    while (area(next()) > area(opposite)) opposite = next();
    farthest = Math.max(farthest, squaredDistance(start, hull[opposite]), squaredDistance(end, hull[opposite]));
    if (area(next()) === area(opposite)) {
      farthest = Math.max(farthest, squaredDistance(start, hull[next()]), squaredDistance(end, hull[next()]));
    }
  }
  return Math.sqrt(farthest);
}

function fitOutline(strokes, lineWidth, size, minimumWidth, measureOutline) {
  let outline = unitedRegions(strokes, lineWidth);
  if (!minimumWidth || size <= minimumWidth) return outline;
  if (!outline.length) outline = unitedRegions(strokes, lineWidth, minimumWidth);
  if (!outline.length) return outline;
  const initialScale = size / measureOutline(outline.map(regionPoints));
  if (!strokes.some(stroke => !stroke.closed && (stroke.lineWidth ?? lineWidth) * initialScale < minimumWidth)) {
    return outline;
  }

  // A larger pen changes the outer dimensions used to fit the model. Find
  // the scale that fits with the physical pen width already applied.
  let lower = 0;
  let upper = initialScale;
  let candidate = upper;
  for (let attempt = 0; attempt < 16; attempt++) {
    outline = unitedRegions(strokes, lineWidth, minimumWidth / candidate);
    const measured = measureOutline(outline.map(regionPoints)) * candidate;
    if (Math.abs(measured - size) < 0.001) break;
    if (measured > size) upper = candidate;
    else lower = candidate;
    candidate = (lower + upper) / 2;
  }
  return outline;
}

function printRegions(union, scale) {
  return separatePointContacts(union, 0.01 / scale).map(regionPoints);
}

function fitSuspension(regions, scale, size, measureOutline, outlineAtScale) {
  // A projecting eye can make the figure longer. Rebuild both the pen width
  // and the eye at the new scale so their physical dimensions stay constant.
  for (const forceEye of [false, true]) {
    let candidate = regions;
    let candidateScale = scale;
    for (let attempt = 0; attempt < 12; attempt++) {
      const withEye = addSuspension(candidate, {scale: candidateScale, forceEye});
      const measured = measureOutline(withEye);
      if (Math.abs(measured * candidateScale - size) < .001) return withEye;
      candidateScale = size / measured;
      candidate = outlineAtScale(candidateScale);
      if (candidate.length !== 1) break;
    }
    // Pin the eye on the exterior if the automatic placement alternates
    // between interior and exterior as the outline changes scale.
  }
  throw new Error('Ophænget kunne ikke tilpasses fiskens mål.');
}

/**
 * A stroke contains `points: [x,y][]` in drawing coordinates, with positive Y
 * down. A closed stroke fills its area and may contain `holes: [x,y][][]`.
 * A closed `inkEdge: true` stroke also includes its pen width at the edges.
 * A closed `cutout: true` stroke cuts existing material. Later ink fills it.
 * An open stroke is a round band, and a single point becomes a round dot.
 * An open `joinsFill: true` stroke also fills a new enclosure it forms with existing ink.
 * The model holds successive XYZ triangles in mm, centered on XY with z=0
 * at the bottom. Its outlines use the original drawing coordinates.
 * Scale is the number of mm per drawing unit. Explicit sizeMm fits the
 * longest side of the model to that size. With sizeBy: 'diameter' it fits
 * the longest in-plane distance, including diagonals. Depth is always in mm.
 * minLineWidthMm is a physical minimum for open pen strokes.
 * suspension adds a through hole when the drawing is one connected piece.
 */
export function buildModel({ strokes, lineWidthMm = 2.4, depthMm = 3, sizeMm, scale = 1, minLineWidthMm = 0, sizeBy, suspension = false } = {}) {
  const fixedScale = sizeMm === undefined;
  const sizeOrScale = fixedScale ? scale : sizeMm;
  if (!Number.isFinite(depthMm) || depthMm <= 0 || !Number.isFinite(sizeOrScale) || sizeOrScale <= 0) {
    throw new Error('Størrelse og højde skal være større end nul.');
  }
  if (!Number.isFinite(minLineWidthMm) || minLineWidthMm < 0) {
    throw new Error('Mindste stregbredde skal være et tal på nul eller mere.');
  }
  const drawing = strokes ?? [];
  const measureOutline = sizeBy === 'diameter' ? diameter : longestSide;
  const union = fixedScale
    ? unitedRegions(drawing, lineWidthMm, minLineWidthMm / scale)
    : fitOutline(drawing, lineWidthMm, sizeMm, minLineWidthMm, measureOutline);
  if (!union.length) return emptyModel();
  const outlineScale = fixedScale ? scale : sizeMm / measureOutline(union.map(regionPoints));
  let regions = printRegions(union, outlineScale);
  if (!regions.length) return emptyModel();
  if (suspension && regions.length === 1) {
    regions = fixedScale ? addSuspension(regions, {scale}) :
      fitSuspension(regions, sizeMm / measureOutline(regions), sizeMm, measureOutline, candidateScale =>
        printRegions(unitedRegions(drawing, lineWidthMm, minLineWidthMm / candidateScale), candidateScale));
  }
  const boundary = extents(regions);
  const measured = sizeBy === 'diameter' ? diameter(regions) : Math.max(boundary.width, boundary.height);
  const modelScale = fixedScale ? scale : sizeMm / measured;
  const cx = (boundary.left + boundary.right) / 2, cy = (boundary.top + boundary.bottom) / 2;
  // Quantize exactly once so preview, normal calculation and export agree.
  const vertex = ([x, y]) => new Vector2(Math.fround((x - cx) * modelScale), Math.fround((cy - y) * modelScale));
  const triangles = [];
  for (const region of regions) addRegionTriangles(triangles, region, vertex, Math.fround(depthMm));
  return {
    triangles: new Float32Array(triangles),
    bounds: { width: boundary.width * modelScale, height: boundary.height * modelScale, depth: depthMm,
      ...(sizeBy === 'diameter' ? { diameter: measured * modelScale } : {}) },
    scale: modelScale,
    componentBounds: regions.map(region => {
      const { width, height } = extents([region]);
      return { width: width * modelScale, height: height * modelScale };
    }),
    outlines: regions.flatMap(({ points, holes }) => [points, ...holes]),
    components: regions.length,
  };
}

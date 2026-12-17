import ClipperLib from 'clipper-lib';

const { Clipper, ClipperOffset, ClipType, EndType, JoinType, PolyFillType, PolyTree, PolyType } = ClipperLib;
const integerScale = 10000;
const maxCoordinate = 1e8;

function clipperPoint([x, y]) {
  if (![x, y].every(value => Number.isFinite(value) && Math.abs(value) <= maxCoordinate)) {
    throw new Error('Et punkt i tegningen ligger uden for det område, der kan bruges.');
  }
  return { X: Math.round(x * integerScale), Y: Math.round(y * integerScale) };
}

const samePoint = (a, b) => a?.X === b?.X && a?.Y === b?.Y;

function clipperPath(points) {
  const path = [];
  for (const point of points) {
    const value = clipperPoint(point);
    if (!samePoint(value, path.at(-1))) path.push(value);
  }
  return path;
}

function splitRegions(tree) {
  const regions = [];
  function visit(node) {
    for (const shape of node.Childs()) {
      const holes = shape.Childs();
      regions.push({ outer: shape.Contour(), holes: holes.map(hole => hole.Contour()) });
      for (const hole of holes) visit(hole);
    }
  }
  visit(tree);
  return regions;
}

function clip(paths, { fill = PolyFillType.pftNonZero, subtract = [], preserveCollinear = false } = {}) {
  const clipper = new Clipper();
  clipper.StrictlySimple = true;
  clipper.PreserveCollinear = preserveCollinear;
  clipper.AddPaths(paths, PolyType.ptSubject, true);
  if (subtract.length) clipper.AddPaths(subtract, PolyType.ptClip, true);
  const result = new PolyTree();
  clipper.Execute(subtract.length ? ClipType.ctDifference : ClipType.ctUnion, result, fill, fill);
  return splitRegions(result);
}

function disk(x, y, radius, segments = 32) {
  return Array.from({ length: segments }, (_, index) => {
    const angle = index * Math.PI * 2 / segments;
    return { X: Math.round(x + Math.cos(angle) * radius), Y: Math.round(y + Math.sin(angle) * radius) };
  });
}

function band(path, stroke, defaultWidth, minimumWidth) {
  if (!path.length) return [];
  const requestedWidth = stroke.lineWidth ?? defaultWidth;
  if (!(Number.isFinite(requestedWidth) && requestedWidth > 0)) return [];
  const width = Math.max(requestedWidth, stroke.closed ? 0 : minimumWidth);
  if (width >= maxCoordinate) return [];
  const radius = width * integerScale / 2;
  const cap = stroke.lineCap ?? 'round';
  if (path.length === 1) {
    const { X, Y } = path[0];
    if (cap === 'butt') return [];
    if (cap === 'square') {
      return [[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => ({ X: Math.round(X + dx * radius), Y: Math.round(Y + dy * radius) }))];
    }
    return [disk(X, Y, radius)];
  }
  const join = { round: JoinType.jtRound, bevel: JoinType.jtSquare, miter: JoinType.jtMiter }[stroke.lineJoin ?? 'round'];
  const end = stroke.closed && path.length > 2 ? EndType.etClosedLine
    : { round: EndType.etOpenRound, butt: EndType.etOpenButt, square: EndType.etOpenSquare }[cap];
  const offset = new ClipperOffset(stroke.miterLimit ?? 4, Math.max(1, radius * 0.004));
  offset.AddPath(path, join, end);
  const paths = [];
  offset.Execute(paths, radius);
  return paths;
}

function flatten(regions) {
  return regions.flatMap(({ outer, holes }) => [outer, ...holes]);
}

function strokePaths(stroke, lineWidth, minimumWidth = 0) {
  const path = clipperPath(stroke.points);
  if (stroke.closed && stroke.fill !== false) {
    const contours = [path, ...(stroke.holes ?? []).map(clipperPath)];
    const fill = flatten(clip(contours, { fill: PolyFillType.pftEvenOdd }));
    if (stroke.inkEdge === true) fill.push(...contours.flatMap(ring => band(ring, stroke, lineWidth)));
    return fill;
  }
  return band(path, stroke, lineWidth, minimumWidth);
}

export function regionPoints({ outer, holes }) {
  const points = path => path.map(({ X, Y }) => [X / integerScale, Y / integerScale]);
  return { points: points(outer), holes: holes.map(points) };
}

function pathsForRegion({ points, holes }) {
  const orientedPath = (ring, clockwise) => {
    const path = clipperPath(ring);
    return Clipper.Orientation(path) === clockwise ? path : path.reverse();
  };
  return [orientedPath(points, true), ...holes.map(hole => orientedPath(hole, false))];
}

export function offsetRegion(region, distance, tolerance) {
  const offset = new ClipperOffset(4, Math.max(1, tolerance * integerScale));
  offset.AddPaths(pathsForRegion(region), JoinType.jtRound, EndType.etClosedPolygon);
  const solution = new PolyTree();
  offset.Execute(solution, distance * integerScale);
  return splitRegions(solution).map(regionPoints);
}

export function cutCircularHole(region, center, radius, outerRadius = 0, clearance = 0) {
  const { X, Y } = clipperPoint(center);
  const paths = pathsForRegion(region);
  if (outerRadius) paths.push(disk(X, Y, outerRadius * integerScale, 48));
  const result = clip(paths, { subtract: [disk(X, Y, radius * integerScale, 48)] });
  return separatePointContacts(result, clearance).map(regionPoints);
}

export function svgFillRegions(contours, fillRule) {
  const fill = fillRule === 'evenodd' ? PolyFillType.pftEvenOdd : PolyFillType.pftNonZero;
  return clip(contours.map(clipperPath), { fill }).map(regionPoints);
}

export function svgBandRegions(stroke) {
  return clip(strokePaths({ ...stroke, fill: false })).map(regionPoints);
}

function openingOffset(paths) {
  const offset = new ClipperOffset(4, 1);
  offset.AddPaths(paths, JoinType.jtRound, EndType.etClosedPolygon);
  return offset;
}

function hasWallClearance(offset, material, minWall) {
  // The default clearance only rejects tangent holes.
  const expanded = [];
  offset.Execute(expanded, Math.max(3, minWall * integerScale));
  return expanded.length > 0 && !clip(expanded, { subtract: material }).length;
}

function hasCircularOpening(offset, minOpening) {
  // Allow two integer grid units for rounding and for the inset to retain
  // a small area when the opening is exactly at the requested diameter.
  const insetDistance = minOpening * integerScale / 2 - 2;
  if (insetDistance <= 0) return true;
  const inset = [];
  offset.Execute(inset, -insetDistance);
  return inset.length > 0;
}

function hasOpeningClearance(paths, material, { minWall, minOpening }) {
  const offset = openingOffset(paths);
  return hasWallClearance(offset, material, minWall) && hasCircularOpening(offset, minOpening);
}

function onSegment(point, start, end) {
  const { X, Y } = point;
  if (X < Math.min(start.X, end.X) || X > Math.max(start.X, end.X) ||
      Y < Math.min(start.Y, end.Y) || Y > Math.max(start.Y, end.Y)) return false;
  const dx = end.X - start.X, dy = end.Y - start.Y;
  const px = X - start.X, py = Y - start.Y;
  const left = dx * py, right = dy * px;
  if (Number.isSafeInteger(left) && Number.isSafeInteger(right)) return left === right;
  return BigInt(dx) * BigInt(py) === BigInt(dy) * BigInt(px);
}

function trimClosingOverlap(path) {
  const start = path[0];
  if (samePoint(start, path.at(-1))) path.pop();
  if (path.length < 3) return;
  let firstEdge = 1;
  while (firstEdge + 1 < path.length && onSegment(path[firstEdge], start, path[firstEdge + 1])) firstEdge++;
  const edgeEnd = path[firstEdge];
  let end = path.length - 1;
  while (end > firstEdge && onSegment(path[end], start, edgeEnd)) end--;
  // The return must touch or pass through the start before retracing the
  // first edge, so trimming the overlap leaves the enclosed area intact.
  if (end < path.length - 1 &&
      (samePoint(path[end + 1], start) || onSegment(start, path[end], edgeEnd))) path.length = end + 1;
}

function simpleCutoutRing(stroke) {
  if (stroke?.cutout !== true || !stroke.closed) return null;
  const path = clipperPath(stroke.points);
  trimClosingOverlap(path);
  if (path.length < 3 || new Set(path.map(({ X, Y }) => `${X},${Y}`)).size !== path.length) return null;

  // A simple ring survives clipping with its vertices in the same cyclic
  // order. Keep collinear vertices here so straight pen segments are valid.
  const rings = clip([path], { fill: PolyFillType.pftEvenOdd, preserveCollinear: true });
  if (rings.length !== 1 || rings[0].holes.length || rings[0].outer.length !== path.length) return null;
  const ring = rings[0].outer;
  const start = path.findIndex(point => samePoint(point, ring[0]));
  if (start < 0) return null;
  const direction = samePoint(path[(start + 1) % path.length], ring[1]) ? 1 : -1;
  if (!ring.every((point, index) => samePoint(point, path[(start + direction * index + path.length) % path.length]))) return null;

  return ring;
}

function cutoutPath(stroke, regions, { minWall = 0, minOpening = 0 } = {}) {
  if (!regions.length) return null;
  const ring = simpleCutoutRing(stroke);
  return ring && hasOpeningClearance([ring], flatten(regions), { minWall, minOpening }) ? ring : null;
}

export function canCutHole(strokes, cutout, { lineWidthMm = 2.4, minWall = 0, minOpening = 0 } = {}) {
  return Boolean(cutoutPath(cutout, unitedRegions(strokes, lineWidthMm), { minWall, minOpening }));
}

function ringCenter(ring) {
  const { X: originX, Y: originY } = ring[0];
  let twiceArea = 0, weightedX = 0, weightedY = 0;
  let start = ring.at(-1);
  for (const end of ring) {
    const ax = start.X - originX, ay = start.Y - originY;
    const bx = end.X - originX, by = end.Y - originY;
    const cross = ax * by - bx * ay;
    twiceArea += cross;
    weightedX += (ax + bx) * cross;
    weightedY += (ay + by) * cross;
    start = end;
  }
  return [(originX + weightedX / (3 * twiceArea)) / integerScale,
    (originY + weightedY / (3 * twiceArea)) / integerScale];
}

export function fitSmallCutout(strokes, stroke, { lineWidthMm = 2.4, minWall = 0, minOpening = 0 } = {}) {
  const ring = simpleCutoutRing(stroke);
  if (!ring) return null;
  const material = flatten(unitedRegions(strokes, lineWidthMm));
  const original = openingOffset([ring]);
  if (!hasWallClearance(original, material, minWall)) return null;
  if (hasCircularOpening(original, minOpening)) return stroke;

  const [cx, cy] = ringCenter(ring);
  function grownOpening(factor) {
    const points = stroke.points.map(([x, y]) => [cx + (x - cx) * factor, cy + (y - cy) * factor]);
    const grown = { ...stroke, points };
    const candidate = simpleCutoutRing(grown);
    if (!candidate) return null;
    const offset = openingOffset([candidate]);
    return hasCircularOpening(offset, minOpening) ? { grown, offset } : null;
  }

  // Limit how much a small trace can change. Find the first printable
  // opening size, then verify it against the same drawing and other holes.
  let low = 1, high = 2.25;
  let best = grownOpening(high);
  if (!best) return null;
  for (let iteration = 0; iteration < 14; iteration++) {
    const factor = (low + high) / 2;
    const candidate = grownOpening(factor);
    if (candidate) {
      high = factor;
      best = candidate;
    } else {
      low = factor;
    }
  }
  return hasWallClearance(best.offset, material, minWall) ? best.grown : null;
}

function joinsFigure(stroke) {
  return stroke.joinsFill === true && !stroke.closed && stroke.cutout !== true && stroke.points.length > 1;
}

function newlyEnclosedRegions(before, after, ink) {
  if (!before.length) return [];
  const openings = after.flatMap(({ holes }) => holes.map(hole => hole.slice().reverse()));
  if (!openings.length) return [];
  // Only enclosures formed jointly with existing ink count. Keep all
  // earlier holes, and leave loops of the new line alone to freehand closing.
  const previousEnclosures = before.map(({ outer }) => outer);
  const strokeEnclosures = clip(ink).map(({ outer }) => outer);
  return clip(openings, { subtract: [...previousEnclosures, ...strokeEnclosures] });
}

function clippedDrawing(strokes, lineWidth) {
  const joined = [];
  let material = [], cutouts = [], ink = [];
  const applyInk = () => {
    if (!ink.length) return;
    material = clip([...flatten(material), ...ink]);
    for (const cutout of cutouts) {
      cutout.regions = clip(flatten(cutout.regions), { subtract: ink });
    }
    cutouts = cutouts.filter(cutout => cutout.regions.length);
    ink = [];
  };
  for (const stroke of strokes) {
    if (stroke.cutout === true) {
      applyInk();
      const path = cutoutPath(stroke, material);
      if (!path) continue;
      material = clip(flatten(material), { subtract: [path] });
      cutouts.push({ stroke, regions: [{ outer: path, holes: [] }] });
      continue;
    }
    const paths = strokePaths(stroke, lineWidth);
    if (!joinsFigure(stroke)) {
      for (const path of paths) ink.push(path);
      continue;
    }
    applyInk();
    const before = material;
    ink = paths;
    applyInk();
    const regions = newlyEnclosedRegions(before, material, paths);
    if (!regions.length) continue;
    material = clip([...flatten(material), ...flatten(regions)]);
    joined.push({ stroke, regions });
  }
  applyInk();
  return { material, cutouts, joined };
}

export function appliedCutouts(strokes, { lineWidthMm = 2.4 } = {}) {
  if (!strokes.some(stroke => stroke.cutout === true)) return [];
  return clippedDrawing(strokes, lineWidthMm).cutouts.map(({ stroke }) => stroke);
}

export function visibleCutouts(strokes, { lineWidthMm = 2.4 } = {}) {
  if (!strokes.some(stroke => stroke.cutout === true)) return [];
  return clippedDrawing(strokes, lineWidthMm).cutouts.map(({ stroke, regions }) => ({
    stroke, regions: regions.map(regionPoints),
  }));
}

export function joinedFills(strokes, { lineWidthMm = 2.4 } = {}) {
  if (!strokes.some(joinsFigure)) return [];
  return clippedDrawing(strokes, lineWidthMm).joined.map(({ stroke, regions }) => ({
    stroke, regions: regions.map(regionPoints),
  }));
}

export function unsafeVisibleCutout(strokes, { lineWidthMm = 2.4, minWall = 0, minOpening = 0, only } = {}) {
  const { material, cutouts } = clippedDrawing(strokes, lineWidthMm);
  const model = flatten(material);
  for (const { stroke, regions } of cutouts) {
    if (only && stroke !== only) continue;
    for (const { outer, holes } of regions) {
      const opening = [outer, ...holes];
      // Fill this opening during the clearance check. Other openings and
      // the rest of the space outside the drawn material still bound it.
      if (!hasOpeningClearance(opening, [...model, ...opening], { minWall, minOpening })) return stroke;
    }
  }
  return null;
}

export function unitedRegions(strokes, lineWidth, minimumWidth = 0) {
  const needsWiderInk = minimumWidth && strokes.some(stroke =>
    !stroke.closed && stroke.cutout !== true && (stroke.lineWidth ?? lineWidth) < minimumWidth);
  if (!needsWiderInk) return clippedDrawing(strokes, lineWidth).material;

  // A print-only expansion can widen open strokes without changing the
  // openings that the drawing shows after all painting and cutting.
  const printInk = strokes.filter(stroke => stroke.cutout !== true)
    .flatMap(stroke => strokePaths(stroke, lineWidth, minimumWidth));
  if (!strokes.some(stroke => stroke.cutout === true || joinsFigure(stroke))) return clip(printInk);
  const { cutouts, joined } = clippedDrawing(strokes, lineWidth);
  for (const { regions } of joined) for (const path of flatten(regions)) printInk.push(path);
  return clip(printInk, { subtract: cutouts.flatMap(({ regions }) => flatten(regions)) });
}

// Separate outlines that touch at precisely one point would share a vertical
// STL edge with four faces. Give those points a sub-print-resolution clearance.
export function separatePointContacts(regions, clearance) {
  const paths = flatten(regions);
  const seen = new Set();
  const contacts = new Map();
  for (const path of paths) {
    for (const point of path) {
      const key = `${point.X},${point.Y}`;
      if (seen.has(key)) contacts.set(key, point);
      seen.add(key);
    }
  }
  const radius = Math.max(3, clearance * integerScale);
  return contacts.size ? clip(paths, { subtract: Array.from(contacts.values(), ({ X, Y }) => disk(X, Y, radius, 12)) }) : regions;
}

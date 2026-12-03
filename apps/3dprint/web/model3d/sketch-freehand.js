const sampleSpacing = .42;
export const FREEHAND_SAMPLE_LIMIT = 2048;
export const FREEHAND_TOTAL_SAMPLES = 4096;
export const FREEHAND_STROKE_LIMIT = 32;
const distance = ([x, y], [a, b]) => Math.hypot(x - a, y - b);

function distanceFromSegment([x, y], [a, b], [c, d]) {
  const dx = c - a, dy = d - b, lengthSquared = dx * dx + dy * dy;
  const position = lengthSquared ? Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - a - dx * position, y - b - dy * position);
}

// Keep corners and remove samples that follow the same edge to within a fraction of a millimetre.
export function simplifyFreehand(points, tolerance = sampleSpacing) {
  if (points.length <= 2) return points.length === 2 ? points : [];
  const last = points.length - 1;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[last] = 1;
  const spans = [[0, last]];
  while (spans.length) {
    const [start, end] = spans.pop();
    let split = -1, largest = tolerance;
    for (let i = start + 1; i < end; i++) {
      const offset = distanceFromSegment(points[i], points[start], points[end]);
      if (offset > largest) { split = i; largest = offset; }
    }
    if (split !== -1) {
      keep[split] = 1;
      spans.push([start, split], [split, end]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

export function freehandOutline(points, tolerance = sampleSpacing) {
  const outline = points.length > 1 && distance(points[0], points.at(-1)) < tolerance ? points.slice(0, -1) : points;
  const reduced = simplifyFreehand(outline, tolerance);
  return reduced.length >= 3 ? reduced : [];
}

export function setupFreehandStroke(board, {sampleBudget, pointAt, bounds, onStart, onMove, onFinish}) {
  let stroke = null;
  const limitToBoard = (point, axis) => Math.round(Math.max(0, Math.min(bounds[axis], point)) * 100) / 100;

  function cancel() {
    const pointer = stroke?.pointer;
    stroke = null;
    if (pointer !== undefined && board.hasPointerCapture(pointer)) board.releasePointerCapture(pointer);
  }

  function sample(event) {
    const matrix = board.getScreenCTM()?.inverse();
    if (!matrix) return;
    const coalesced = event.getCoalescedEvents?.();
    let changed = false;
    for (const input of coalesced?.length ? coalesced : [event]) {
      const next = pointAt(input, matrix)?.map(limitToBoard);
      if (!next || distance(stroke.points.at(-1), next) < sampleSpacing) continue;
      if (stroke.points.length === stroke.limit) { stroke.full = true; break; }
      stroke.points.push(next);
      changed = true;
    }
    if (changed) onMove(stroke.points);
  }

  board.addEventListener('pointerdown', event => {
    if (stroke || event.button !== 0 || !event.isPrimary) return;
    const point = pointAt(event);
    if (!point || point.some((value, axis) => value < 0 || value > bounds[axis])) return;
    const limit = Math.min(FREEHAND_SAMPLE_LIMIT, sampleBudget());
    if (limit < 2) return;
    board.setPointerCapture(event.pointerId);
    stroke = {pointer:event.pointerId, points:[point.map(limitToBoard)], limit, full:false};
    event.preventDefault();
    onStart();
  });
  board.addEventListener('pointermove', event => {
    if (stroke?.pointer === event.pointerId) sample(event);
  });
  board.addEventListener('pointerup', event => {
    if (stroke?.pointer !== event.pointerId) return;
    sample(event);
    const {points, full} = stroke;
    cancel();
    onFinish(full ? [] : points, full ? 'full' : '');
  });
  function interrupted(event) {
    if (stroke?.pointer !== event.pointerId) return;
    cancel();
    onFinish([], 'cancelled');
  }
  board.addEventListener('pointercancel', interrupted);
  board.addEventListener('lostpointercapture', interrupted);
  return cancel;
}

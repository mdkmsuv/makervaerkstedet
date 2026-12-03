import {ArcCurve} from 'three';

const turn = Math.PI * 2;
const tolerance = 1e-8;
const positiveTurn = angle => ((angle % turn) + turn) % turn;

// A circular arc through the three chosen points, sampled for the 3D geometry.
export function sketchArc(start, via, end, [width, height]) {
  const [ax, ay] = start;
  const bx = via[0] - ax, by = via[1] - ay, cx = end[0] - ax, cy = end[1] - ay;
  const determinant = 2 * (bx * cy - by * cx);
  if (Math.abs(determinant) < tolerance) return {issue:'straight'};
  const bLength2 = bx * bx + by * by, cLength2 = cx * cx + cy * cy;
  const x = ax + (cy * bLength2 - by * cLength2) / determinant;
  const y = ay + (bx * cLength2 - cx * bLength2) / determinant;
  const radius = Math.hypot(ax - x, ay - y);
  const angleOf = ([px, py]) => Math.atan2(py - y, px - x);
  const from = angleOf(start), to = angleOf(end);
  const clockwise = positiveTurn(angleOf(via) - from) > positiveTurn(to - from);
  const distance = angle => positiveTurn((angle - from) * (clockwise ? -1 : 1));
  const sweep = distance(to);
  const curve = new ArcCurve(x, y, radius, from, to, clockwise);
  const marks = [{at:0, point:start}, {at:distance(angleOf(via)), point:via}, {at:sweep, point:end}];
  // Include extrema so the grid bounds and resulting measurements use the actual arc.
  for (const [angle, point] of [[0, [x + radius, y]], [Math.PI / 2, [x, y + radius]],
    [Math.PI, [x - radius, y]], [-Math.PI / 2, [x, y - radius]]]) {
    const at = distance(angle);
    if (at < sweep && !marks.some(mark => Math.abs(at - mark.at) < tolerance)) marks.push({at, point});
  }
  if (marks.some(({point:[px, py]}) => px < -tolerance || px > width + tolerance || py < -tolerance || py > height + tolerance)) return {issue:'outside'};
  const within = ([px, py]) => [Math.max(0, Math.min(width, px)), Math.max(0, Math.min(height, py))];
  const step = Math.max(sweep / 32, 2 * Math.acos(Math.max(-1, 1 - .04 / radius)));
  marks.sort((a, b) => a.at - b.at);
  const points = [start];
  for (let i = 1; i < marks.length; i++) {
    const previous = marks[i - 1].at, span = marks[i].at - previous;
    const count = Math.ceil(span / step);
    for (let j = 1; j < count; j++) points.push(within(curve.getPoint((previous + span * j / count) / sweep).toArray()));
    points.push(within(marks[i].point));
  }
  return {points};
}

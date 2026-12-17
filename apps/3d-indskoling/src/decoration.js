import { bounds, contains, item, svgD, union } from './geometry.js';

// The only input to a suggestion is the shape the child has already made.
// Suggestions stay in the SVG overlay. They never enter a document or export.
const guides = {
  Dino: {
    points: [
      [73, 35],
      [102, 43],
      [46, 46],
      [40, 55],
      [33, 63],
    ],
    paths: 'M80 48Q84 54 91 50 M50 62 Q58 69 65 62',
  },
  Sol: {
    points: [
      [48, 46],
      [72, 46],
    ],
    paths: 'M52 54Q60 64 68 54 M60 12V20 M60 80V88 M22 50H30 M90 50H98',
  },
  Raket: {
    points: [[57, 43]],
    paths: 'M49 46a11 11 0 1 0 22 0a11 11 0 1 0 -22 0 M46 28Q60 32 74 28 M47 64H73',
  },
  Kat: {
    points: [
      [42, 49],
      [78, 49],
      [60, 56],
    ],
    paths: 'M50 61Q55 68 60 61Q65 68 70 61 M22 57L37 60 M22 65L37 64 M83 60L98 57 M83 64L98 65',
  },
  Blomst: {
    points: [
      [50, 46],
      [70, 46],
      [60, 23],
      [82, 32],
      [86, 56],
      [72, 75],
      [48, 75],
      [34, 56],
      [38, 32],
    ],
    paths: 'M52 54Q60 64 68 54',
  },
  Hjerte: {
    points: [
      [47, 42],
      [73, 42],
    ],
    paths: 'M51 49 Q60 62 69 49 M28 35 Q29 27 36 25',
  },
};
export function layerSample(idea) {
  const level = idea.name === 'Kat' || idea.name === 'Hjerte' ? 1 : 2;
  return [item(union(idea.items)), item(union(idea.items.filter((o) => o.level >= level)), 1)];
}
function faceHint(body) {
  // Look for a roomy spot inside an irregular drawing, including off-centre shapes.
  const { l, t, w, h, cx, cy } = bounds([{ loops: body }]);
  if (w < 12 || h < 10) return null;
  const candidates = [[cx, cy]];
  for (const x of [0.3, 0.5, 0.7]) for (const y of [0.3, 0.5, 0.7]) candidates.push([l + x * w, t + y * h]);
  for (let size = Math.min(16, w * 0.21, h * 0.28); size >= 3; size *= 0.76) {
    for (const [x, y] of candidates) {
      const points = [
        [x - size, y - size * 0.4],
        [x + size, y - size * 0.4],
      ];
      const left = x - size * 0.72,
        right = x + size * 0.72,
        low = y + size * 0.36;
      if (
        ![...points, [left, low], [right, low], [x, y + size * 0.75]].every(([a, b]) => contains(body, a, b))
      )
        continue;
      return { points, paths: `M${left} ${low} Q${x} ${y + size * 1.27} ${right} ${low}` };
    }
  }
  return null;
}
export function decorationGuide(items, name) {
  const body = union(items.filter((o) => !o.level));
  const raised = union(items.filter((o) => o.level));
  let guide = guides[name];
  if (!guide || !guide.points.some(([x, y]) => contains(body, x, y))) guide = faceHint(body);
  if (!guide) return '';
  const dots = guide.points
    .filter(([x, y]) => contains(body, x, y) && !contains(raised, x, y))
    .map(
      ([x, y]) =>
        `<circle cx="${x}" cy="${y}" r="2.45" stroke="#674714" stroke-width=".58" fill="#ffdb63"/><circle cx="${x}" cy="${y}" r=".72" fill="#674714"/>`,
    )
    .join('');
  return `<g id="pyntGuide" pointer-events="none" aria-hidden="true">
 <defs><clipPath id="whereToDraw"><path d="${svgD(body) + svgD(raised)}" clip-rule="evenodd"/></clipPath></defs>
 <g clip-path="url(#whereToDraw)">
 <path d="${guide.paths}" stroke="#37413e" stroke-width="1.64" fill="none" stroke-linecap="round" stroke-dasharray="1.55 2.45"/>
 <path d="${guide.paths}" stroke="#ffe292" stroke-width="1.02" fill="none" stroke-linecap="round" stroke-dasharray="1.55 2.45"/>
 ${dots}</g></g>`;
}

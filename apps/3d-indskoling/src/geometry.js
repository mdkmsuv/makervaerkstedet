import init from 'manifold-3d';
import wasm from 'manifold-3d/manifold.wasm';
let M;
export async function setup() {
  M = await init({ wasmBinary: wasm });
  M.setup();
}
export const rnd = (v) => Math.round(v * 1000) / 1000;
const points = (n, f) => Array.from({ length: n }, (_, i) => f((i * 2 * Math.PI) / n, i));
export const oval = (x, y, r, s = r) =>
  points(Math.max(28, Math.ceil(Math.max(r, s) * 4)), (a) => [
    rnd(x + r * Math.cos(a)),
    rnd(y + s * Math.sin(a)),
  ]);
export function path(d) {
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  const l = p.getTotalLength(),
    n = Math.ceil(l / 0.48);
  return Array.from({ length: n }, (_, i) => {
    const a = p.getPointAtLength((i * l) / n);
    return [rnd(a.x), rnd(a.y)];
  });
}
export const svgD = (loops) => loops.map((l) => 'M' + l.join('L') + 'Z').join('');
export const ink = '#26b99e';
export const item = (loops, level = 0) => ({ loops, level });
export const artwork = (items, width = 0.55) => {
  const layers = items.some((o) => o.solid)
    ? [item(union(items.filter((o) => !o.level))), ...items.filter((o) => o.level)]
    : items;
  return layers
    .map(
      (o) =>
        `<path fill="${ink}" stroke="${o.level ? '#086859' : 'none'}" stroke-linejoin="round" stroke-width="${width}" fill-rule="evenodd" d="${svgD(o.loops)}"/>`,
    )
    .join('');
};
export const preview = (items) =>
  `<svg viewBox="-4 -4 128 108" aria-hidden="true">${artwork(items, 1.9)}</svg>`;
export function bounds(items) {
  let l = Infinity,
    r = -Infinity,
    t = Infinity,
    b = -Infinity;
  for (const o of items)
    for (const loop of o.loops)
      for (const [x, y] of loop) {
        l = Math.min(l, x);
        r = Math.max(r, x);
        t = Math.min(t, y);
        b = Math.max(b, y);
      }
  return { l, r, t, b, w: r - l, h: b - t, cx: (l + r) / 2, cy: (t + b) / 2 };
}
export function shift(o, dx, dy) {
  return { ...o, loops: o.loops.map((l) => l.map(([x, y]) => [rnd(x + dx), rnd(y + dy)])) };
}
export function contains(loops, x, y) {
  let hit = false;
  for (const p of loops)
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [a, b] = p[i],
        [d, e] = p[j];
      if (b > y != e > y && x < ((d - a) * (y - b)) / (e - b) + a) hit = !hit;
    }
  return hit;
}
function using(fn) {
  const refs = [];
  const keep = (o) => {
    refs.push(o);
    return o;
  };
  const cs = (loops, rule = 'EvenOdd') => keep(new M.CrossSection(loops, rule));
  try {
    return fn(cs, keep);
  } finally {
    for (let i = refs.length - 1; i >= 0; i--) refs[i].delete();
  }
}
export const clean = (loops) => using((cs, keep) => keep(cs(loops).simplify(0.026)).toPolygons());
export function stroke(pts, r) {
  const contours = [];
  for (let i = 0; i < pts.length; i++) {
    let [x, y] = pts[i];
    contours.push(oval(x, y, r));
    if (!i) continue;
    const [u, v] = pts[i - 1],
      len = Math.hypot(x - u, y - v);
    if (len < 0.01) continue;
    const a = ((v - y) * r) / len,
      b = ((x - u) * r) / len;
    contours.push([
      [u + a, v + b],
      [u - a, v - b],
      [x - a, y - b],
      [x + a, y + b],
    ]);
  }
  return using((cs, keep) => {
    const paper = cs([
      [
        [0, 0],
        [120, 0],
        [120, 100],
        [0, 100],
      ],
    ]);
    return keep(keep(cs(contours, 'NonZero').simplify(0.034)).intersect(paper)).toPolygons();
  });
}
// Removing relief is strictly local to the upper layer. The base is
// passed through by identity, including when the last raised mark disappears.
export function erase(items, holes, layer = 0) {
  return using((cs, keep) => {
    const tool = cs(holes);
    return items
      .map((o) => {
        if (layer && !o.level) return o;
        const face = cs(o.loops);
        if (!keep(face.intersect(tool)).area()) return o;
        return { ...o, loops: keep(face.subtract(tool)).toPolygons() };
      })
      .filter((o) => o.loops.length);
  });
}
export const union = (items) =>
  using((cs, keep) =>
    items.length ? keep(M.CrossSection.union(items.map((o) => cs(o.loops)))).toPolygons() : [],
  );
export function area(p) {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[j][1] * p[i][0];
  return a / 2;
}
export function fillHole(items, x, y) {
  return union(items)
    .filter((loop) => area(loop) < 0 && contains([loop], x, y))
    .sort((a, b) => area(b) - area(a))[0];
}
// Relief can only be built on a solid base. Re-clip it when its support moves.
export function supported(items) {
  const base = items.filter((o) => !o.level);
  const top = items.filter((o) => o.level);
  if (!top.length) return base;
  const body = union(base);
  return using((cs, keep) => {
    const mask = cs(body);
    return base.concat(
      top.map((o) => item(keep(cs(o.loops).intersect(mask)).toPolygons(), 1)).filter((o) => o.loops.length),
    );
  });
}
export const zHeight = (h, level, max) => h - (max - level) * Math.min(0.85, (h - 1) / (max || 1));
export function stl(items, h) {
  return using((cs, keep) => {
    const max = Math.max(...items.map((o) => o.level));
    const solids = [];
    for (let level = 0; level <= max; level++) {
      const layer = union(items.filter((o) => o.level >= level));
      const section = cs(layer.map((l) => l.map(([x, y]) => [x, 100 - y])));
      solids.push(keep(section.extrude(zHeight(h, level, max))));
    }
    const model = keep(M.Manifold.union(solids));
    if (model.isEmpty() || model.status() !== 'NoError') throw Error('Modellen kunne ikke samles.');
    const mesh = model.getMesh(),
      idx = mesh.triVerts,
      v = mesh.vertProperties;
    const buf = new ArrayBuffer(84 + (50 * idx.length) / 3),
      writer = new DataView(buf);
    writer.setUint32(80, idx.length / 3, true);
    let offset = 84;
    for (let i = 0; i < idx.length; i += 3) {
      let p = [];
      for (let j = 0; j < 3; j++) {
        const pos = idx[i + j] * mesh.numProp;
        p.push(v[pos], v[pos + 1], v[pos + 2]);
      }
      const [x, y, z, a, b, c, d, e, f] = p;
      let nx = (b - y) * (f - z) - (c - z) * (e - y),
        ny = (c - z) * (d - x) - (a - x) * (f - z),
        nz = (a - x) * (e - y) - (b - y) * (d - x);
      const s = Math.hypot(nx, ny, nz) || 1;
      for (let val of [nx / s, ny / s, nz / s, ...p]) {
        writer.setFloat32(offset, val, true);
        offset += 4;
      }
      offset += 2;
    }
    return new Blob([buf], { type: 'model/stl' });
  });
}
// Draw one outer cut per boundary and only interior decorative lines.
export function woodPaths(items) {
  return using((cs, keep) => {
    const cut = union(items),
      engrave = [];
    // Each border belongs to the last piece drawn there. Keep it only
    // if the other side is also solid, and has a different height.
    let cover = null;
    for (let i = items.length - 1; i >= 0; i--) {
      const part = cs(items[i].loops);
      const visible = cover ? keep(part.subtract(cover)) : part;
      const later = cover?.toPolygons() || [];
      for (const loop of visible.toPolygons()) {
        let chain = null;
        for (let k = 0; k < loop.length; k++) {
          const a = loop[k],
            b = loop[(k + 1) % loop.length],
            dx = b[0] - a[0],
            dy = b[1] - a[1];
          const d = 0.002 / (Math.hypot(dx, dy) || 1);
          const x = (a[0] + b[0]) / 2 + dy * d,
            y = (a[1] + b[1]) / 2 - dx * d;
          let other = null;
          if (!contains(later, x, y))
            for (let j = i - 1; j >= 0; j--) {
              if (contains(items[j].loops, x, y)) {
                other = items[j];
                break;
              }
            }
          if (!other || other.level === items[i].level) {
            chain = null;
            continue;
          }
          if (!chain) {
            chain = [a];
            engrave.push(chain);
          }
          chain.push(b);
        }
      }
      cover = cover ? keep(cover.add(part)) : part;
    }
    return { cut, engrave };
  });
}
// The pupil's SVG download and the laser inbox use the same millimetre geometry.
export function woodDrawing(items) {
  const { cut, engrave } = woodPaths(items),
    a = bounds(items);
  const path = (loop) => 'M' + loop.map(([x, y]) => [rnd(x - a.l + 1), rnd(y - a.t + 1)]).join('L');
  return {
    edges: cut.map((loop) => path(loop) + 'Z'),
    lines: engrave.map(path),
    w: rnd(a.w + 2),
    h: rnd(a.h + 2),
  };
}
export function vector(items) {
  const { edges, lines, w, h } = woodDrawing(items);
  return new Blob(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}" fill="none" stroke-width="0.1"><title>Min figur</title>${lines.length ? `<path id="graver" stroke="#0000ff" d="${lines.join('')}"/>` : ''}<path id="skaer" stroke="#ff0000" fill-rule="evenodd" d="${edges.join('')}"/></svg>`,
    ],
    { type: 'image/svg+xml' },
  );
}

// Only suggest where a child can draw. These points are never part of the project.
export function bridgeHints(items) {
  const parts = union(items).filter((loop) => area(loop) > 0);
  if (parts.length < 2 || parts.length > 60) return null;
  const sample = (loop) => {
    const pts = [];
    for (let i = 0; i < loop.length; i++) {
      const [a, b] = loop[i],
        [x, y] = loop[(i + 1) % loop.length];
      const count = Math.ceil(Math.hypot(x - a, y - b) / 2);
      for (let j = 0; j < count; j++) pts.push([a + ((x - a) * j) / count, b + ((y - b) * j) / count]);
    }
    const stride = Math.ceil(pts.length / 160);
    return pts.filter((_, i) => !(i % stride));
  };
  const open = parts.map((loop) => ({ pts: sample(loop), distance: Infinity }));
  let from = open.shift();
  const bars = [];
  while (open.length) {
    for (const to of open)
      for (const a of from.pts)
        for (const b of to.pts) {
          const dist = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
          if (dist < to.distance) {
            to.distance = dist;
            to.ends = [a, b];
          }
        }
    open.sort((a, b) => a.distance - b.distance);
    from = open.shift();
    if (!from.ends) return null;
    bars.push(from.ends);
  }
  return bars;
}

// Look for a small opening as seen from the child's tap. Only show a hint
// when a test segment would actually enclose the tapped area. No edits here.
export function gapHint(items, x, y) {
  const loops = union(items);
  if (!loops.length) return null;
  const n = 360;
  const rays = Array.from({ length: n }, (_, i) => {
    const a = (Math.PI * 2 * i) / n,
      dx = Math.cos(a),
      dy = Math.sin(a);
    let dist = Infinity;
    for (const l of loops) {
      for (let k = 0, j = l.length - 1; k < l.length; j = k++) {
        const ax = l[j][0] - x,
          ay = l[j][1] - y;
        const sx = l[k][0] - l[j][0],
          sy = l[k][1] - l[j][1];
        const denom = dx * sy - dy * sx;
        if (Math.abs(denom) < 1e-8) continue;
        const s = (dy * ax - dx * ay) / denom,
          t = (ax * sy - ay * sx) / denom;
        if (s >= 0 && s <= 1 && t > 0 && t < dist) dist = t;
      }
    }
    return Number.isFinite(dist) ? [x + dx * dist, y + dy * dist] : null;
  });
  if (rays.filter((v) => !v).length > n / 3) return null;
  for (let i = 0; i < n; i++) {
    if (!rays[i] || rays[(i + 1) % n]) continue;
    let j = (i + 1) % n;
    while (!rays[j]) j = (j + 1) % n;
    const ends = [rays[i], rays[j]];
    if (Math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1]) > 25) continue;
    if (fillHole([item(loops), item(stroke(ends, 0.95))], x, y)) return ends;
  }
  return null;
}

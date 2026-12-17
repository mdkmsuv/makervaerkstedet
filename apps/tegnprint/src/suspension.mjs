import { cutCircularHole, offsetRegion } from './polygons.mjs';

const holeRadiusMm = 1.4;
// A little extra clearance covers rounding of the Clipper paths and disks.
const eyeRadiusMm = holeRadiusMm + 1.23;
const upperAnchorDistanceMm = holeRadiusMm + 0.08;

function ringMoments(points, [ox, oy]) {
  let twiceArea = 0, momentX = 0;
  for (let index = 0; index < points.length; index++) {
    const [ax, ay] = points[index], [bx, by] = points[(index + 1) % points.length];
    const cross = (ax - ox) * (by - oy) - (bx - ox) * (ay - oy);
    twiceArea += cross;
    momentX += (ax + bx - 2 * ox) * cross;
  }
  return { area: Math.abs(twiceArea) / 2, momentX: momentX * Math.sign(twiceArea) / 6 };
}

function regionMoments({ points, holes }) {
  const origin = points[0];
  const { area: outerArea, momentX: outerMoment } = ringMoments(points, origin);
  let area = outerArea, momentX = outerMoment;
  for (const hole of holes) {
    const interior = ringMoments(hole, origin);
    area -= interior.area;
    momentX -= interior.momentX;
  }
  return { area, centerX: origin[0] + momentX / area };
}

function orderedCenters(regions, centerX) {
  const centers = [];
  for (const { points } of regions) {
    for (let index = 0; index < points.length; index++) {
      const point = points[index], next = points[(index + 1) % points.length];
      centers.push(point);
      // The best point on a sloped segment can be directly above the center
      // of mass, between the offset path's vertices.
      if ((point[0] < centerX && centerX < next[0]) || (next[0] < centerX && centerX < point[0])) {
        const t = (centerX - point[0]) / (next[0] - point[0]);
        centers.push([centerX, point[1] + t * (next[1] - point[1])]);
      }
    }
  }
  const score = ([x, y]) => y + 1.25 * Math.abs(x - centerX);
  return centers.sort((a, b) => score(a) - score(b) || a[1] - b[1] || a[0] - b[0]);
}

function exteriorEye(region, scale, area, centerX) {
  // The outset follows the fish's exterior, keeping the new opening outside
  // the existing material while letting the larger disk overlap the fish.
  const outset = offsetRegion(region, upperAnchorDistanceMm / scale, 0.01 / scale);
  const candidates = orderedCenters(outset, centerX);
  const annulusArea = Math.sin(Math.PI / 24) * 24 * (eyeRadiusMm ** 2 - holeRadiusMm ** 2);
  let best, bestOverlap = 0;
  const tried = new Set();

  for (const center of candidates) {
    const cell = center.map(value => Math.round(value * scale / 0.35)).join(',');
    if (tried.has(cell)) continue;
    tried.add(cell);
    const result = cutCircularHole(region, center, holeRadiusMm / scale, eyeRadiusMm / scale, 0.01 / scale);
    if (result.length !== 1 || result[0].holes.length < region.holes.length + 1) continue;
    const overlap = annulusArea - (regionMoments(result[0]).area - area) * scale ** 2;
    if (overlap >= 0.35) return result;
    // A very thin outline may have little material to overlap anywhere.
    if (overlap > bestOverlap) {
      best = result;
      bestOverlap = overlap;
    }
  }
  return best;
}

// Places a physical through hole on a single region in drawing coordinates.
// Y increases downwards and scale is in millimeters per drawing unit.
export function addSuspension(regions, { scale, forceEye = false }) {
  if (regions.length !== 1) return regions;
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('Ophænget kræver en gyldig målestok.');
  const [region] = regions;
  const { area, centerX } = regionMoments(region);

  if (!forceEye) {
    const inset = offsetRegion(region, -eyeRadiusMm / scale, 0.01 / scale);
    const [center] = orderedCenters(inset, centerX);
    if (center) return cutCircularHole(region, center, holeRadiusMm / scale, 0, 0.01 / scale);
  }

  const result = exteriorEye(region, scale, area, centerX);
  if (result) return result;
  throw new Error('Ophænget kunne ikke få fat i figuren.');
}

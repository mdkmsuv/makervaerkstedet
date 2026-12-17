import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { svgBandRegions, svgFillRegions } from './polygons.mjs';

const namespace = 'http://www.w3.org/2000/svg';
const shapeTags = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line']);
const shapeAttributes = ['d', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry', 'points', 'x1', 'x2', 'y1', 'y2'];
const paintProperties = ['fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'opacity', 'display', 'visibility',
  'clip-path', 'mask', 'filter', 'stroke-dasharray', 'vector-effect'];

function stylesheetRules(svg) {
  const rules = [];
  for (const element of svg.querySelectorAll('style')) {
    // Constructable, unattached stylesheets parse CSS locally and ignore @import.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(element.textContent);
    for (const rule of sheet.cssRules) if (rule.type === 1) rules.push(rule);
  }
  return rules;
}

function readingCopy(svg, warnings) {
  const copy = new DOMParser().parseFromString(`<svg xmlns="${namespace}"/>`, 'image/svg+xml');
  const scratch = copy.createElementNS(namespace, 'g');
  const rules = stylesheetRules(svg);
  const transforms = [];
  const unsupported = new Set(['use', 'image', 'text', 'pattern', 'foreignObject', 'switch']);

  function visit(source, target, inherited, depth) {
    if (depth > 64) throw new Error('SVG-tegningen har for mange grupper inde i hinanden.');
    let transform = inherited;
    if (source.hasAttribute('transform')) {
      scratch.setAttribute('transform', source.getAttribute('transform'));
      const matrix = scratch.transform.baseVal.consolidate()?.matrix;
      if (matrix) transform = inherited.multiply(new DOMMatrix([matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f]));
    }
    const styles = new Map(paintProperties.map(name => [name, source.getAttribute(name)]));
    for (const rule of rules) {
      if (!source.matches(rule.selectorText)) continue;
      for (const name of paintProperties) {
        const value = rule.style.getPropertyValue(name);
        if (value) styles.set(name, value);
      }
    }
    scratch.style.cssText = source.getAttribute('style') ?? '';
    for (const name of paintProperties) {
      const value = scratch.style.getPropertyValue(name);
      if (value) styles.set(name, value);
    }
    if (styles.get('display') === 'none' || (styles.get('opacity') !== null && Number(styles.get('opacity')) === 0)) return;
    if (['clip-path', 'mask', 'filter', 'stroke-dasharray', 'vector-effect'].some(name => styles.get(name) && styles.get(name) !== 'none')) {
      warnings.add('Nogle SVG-effekter blev sprunget over. Omdan dem til stier i tegneprogrammet for at få dem med.');
    }
    for (const name of paintProperties.slice(0, 10).concat('visibility')) {
      let value = styles.get(name);
      if (!value || value === 'inherit') continue;
      if (name === 'fill' || name === 'stroke') {
        if (value === 'transparent') value = 'none';
        // Every visible paint becomes the same solid material, including gradients.
        if (value !== 'none') value = '#000';
      }
      target.setAttribute(name, value);
    }
    if (shapeTags.has(source.localName)) {
      for (const name of shapeAttributes) if (source.hasAttribute(name)) target.setAttribute(name, source.getAttribute(name));
      target.setAttribute('data-transform-index', transforms.length);
      transforms.push(transform);
      return;
    }
    for (const child of source.children) {
      const tag = child.localName;
      if (shapeTags.has(tag) || tag === 'g' || tag === 'svg') {
        const element = copy.createElementNS(namespace, shapeTags.has(tag) ? tag : 'g');
        target.append(element);
        visit(child, element, transform, depth + 1);
      } else if (unsupported.has(tag)) {
        warnings.add('Tekst, billeder eller genbrugte SVG-elementer blev sprunget over. Omdan dem til stier for at få dem med.');
      }
    }
  }

  visit(svg, copy.documentElement, new DOMMatrix(), 0);
  return { transforms, text: new XMLSerializer().serializeToString(copy.documentElement) };
}

function fittedRegions(regions, width, height) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const region of regions) {
    for (const [x, y] of region.points) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const scale = Math.min(width / (maxX - minX), height / (maxY - minY)) * 0.76;
  if (!(scale > 0 && Number.isFinite(scale))) throw new Error('SVG-tegningen indeholder ingen flade eller streg, der kan blive til en figur.');
  const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
  const fit = points => points.map(([x, y]) => [(x - centerX) * scale + width / 2, (y - centerY) * scale + height / 2]);
  return regions.map(({ points, holes }) => ({ points: fit(points), holes: holes.map(fit), closed: true }));
}

/** Read a local SVG into filled, closed strokes centered on the drawing board. */
export function importSVG(text, { widthMm = 300, heightMm = 210 } = {}) {
  if (typeof text !== 'string' || /<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Filen er ikke en SVG-tegning, der kan åbnes her.');
  if (text.length > 1_000_000) throw new Error('SVG-filen er for stor. Vælg en enklere SVG-tegning.');
  const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg' || svg.querySelector('parsererror')) throw new Error('Filen er ikke en læsbar SVG-tegning.');
  if (svg.querySelectorAll('*').length > 2000) throw new Error('SVG-tegningen har for mange dele. Vælg en enklere tegning.');
  const warnings = new Set();
  const input = readingCopy(svg, warnings);
  const loader = new SVGLoader();
  loader.defaultDPI = 96;
  let paths;
  try { ({ paths } = loader.parse(input.text)); }
  catch { throw new Error('Stierne i SVG-tegningen kunne ikke læses.'); }

  const regions = [];
  let pointCount = 0;
  for (const path of paths) {
    const { node, style } = path.userData;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') continue;
    const matrix = input.transforms[Number(node.getAttribute('data-transform-index'))];
    if (!matrix || Math.abs(matrix.a * matrix.d - matrix.b * matrix.c) < Number.EPSILON) continue;
    const shape = path.subPaths.map(sub => {
      const points = sub.getPoints(20).map(({ x, y }) => [x, y]);
      const first = points[0], last = points.at(-1);
      const repeatsStart = points.length > 1 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-8;
      if (repeatsStart) points.pop();
      return { points, closed: sub.autoClose || repeatsStart };
    });
    pointCount += shape.reduce((count, path) => count + path.points.length, 0);
    if (pointCount > 16_000) throw new Error('SVG-tegningen har for mange punkter. Vælg en enklere tegning.');
    const transform = points => points.map(([x, y]) => [matrix.a * x + matrix.c * y + matrix.e, matrix.b * x + matrix.d * y + matrix.f]);
    if (style.fill && style.fill !== 'none' && style.fillOpacity > 0) {
      regions.push(...svgFillRegions(shape.map(({ points }) => transform(points)), style.fillRule));
    }
    if (style.stroke && style.stroke !== 'none' && style.strokeOpacity > 0 && style.strokeWidth > 0) {
      for (const stroke of shape) {
        const bands = svgBandRegions({ ...stroke, lineWidth: style.strokeWidth,
          lineCap: style.strokeLineCap, lineJoin: style.strokeLineJoin === 'miter-clip' ? 'miter' : style.strokeLineJoin === 'arcs' ? 'round' : style.strokeLineJoin,
          miterLimit: style.strokeMiterLimit });
        regions.push(...bands.map(({ points, holes }) => ({ points: transform(points), holes: holes.map(transform) })));
      }
    }
  }
  const strokes = fittedRegions(regions, widthMm, heightMm);
  if (!strokes.length) throw new Error('SVG-tegningen indeholder ingen flade eller streg, der kan blive til en figur.');
  return { strokes, warnings: [...warnings] };
}

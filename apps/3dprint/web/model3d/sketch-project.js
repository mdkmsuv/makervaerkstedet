import {sketchArc} from './sketch-arc.js';
import {FREEHAND_SAMPLE_LIMIT, FREEHAND_STROKE_LIMIT, FREEHAND_TOTAL_SAMPLES} from './sketch-freehand.js';

export const SKETCH_BOUNDS = Object.freeze([80, 70]);
export const SKETCH_POINT_LIMIT = 100;
const exactKeys = (value, fields) => value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const validPoint = point => Array.isArray(point) && point.length === 2
  && Array.from(point).every((value, axis) => within(value, 0, SKETCH_BOUNDS[axis]));

export const freehandTraces = settings => settings.traces ?? [settings.trace];

export function validSketchSettings(settings) {
  if (settings?.type === 'freehand') {
    const traces = freehandTraces(settings);
    if (!exactKeys(settings, ['type', Object.hasOwn(settings, 'traces') ? 'traces' : 'trace', 'style', 'height', 'width'])
        || !['filled', 'stroke'].includes(settings.style) || !within(settings.height, 1, 100) || !within(settings.width, 1, 12)
        || !Array.isArray(traces) || !traces.length || traces.length > FREEHAND_STROKE_LIMIT) return false;
    let total = 0;
    for (const trace of traces) {
      if (!Array.isArray(trace) || trace.length < (settings.style === 'stroke' ? 2 : 3)
          || trace.length > FREEHAND_SAMPLE_LIMIT || !Array.from(trace).every(validPoint)) return false;
      total += trace.length;
    }
    return total <= FREEHAND_TOTAL_SAMPLES;
  }
  const revolving = settings?.type === 'revolve';
  if ((!revolving && settings?.type !== 'points') || !exactKeys(settings, ['type', 'vertices', 'closed', revolving ? 'degrees' : 'height'])
      || !(revolving ? within(settings.degrees, 1, 360) : within(settings.height, 1, 100))) return false;
  const {vertices, closed} = settings;
  if (!Array.isArray(vertices) || vertices.length < 2 || vertices.length > SKETCH_POINT_LIMIT || typeof closed !== 'boolean'
      || !Array.from(vertices).every(vertex => exactKeys(vertex, ['point', 'bend']) && validPoint(vertex.point)
        && (vertex.bend === null || validPoint(vertex.bend))) || vertices[0].bend !== null) return false;
  const anchors = closed ? vertices.slice(0, -1) : vertices;
  if (anchors.length < 2 || (anchors.length < 3 && !vertices.some(({bend}) => bend))) return false;
  if (closed && !vertices[0].point.every((value, axis) => vertices.at(-1).point[axis] === value)) return false;
  return new Set(anchors.map(({point}) => point.join(','))).size === anchors.length;
}

// Sampled arc points are derived from the three inputs, with an explicit seam for a closed sketch.
export function restoreSketchVertices(settings) {
  if (!validSketchSettings(settings) || settings.type === 'freehand') return null;
  const vertices = [];
  for (const [index, saved] of settings.vertices.entries()) {
    const point = settings.closed && index === settings.vertices.length - 1 ? vertices[0].point : [...saved.point];
    const bend = saved.bend && [...saved.bend];
    const curve = bend && sketchArc(vertices.at(-1).point, bend, point, SKETCH_BOUNDS);
    if (curve?.issue) return null;
    vertices.push({point, bend, arc:curve?.points ?? null});
  }
  return vertices;
}

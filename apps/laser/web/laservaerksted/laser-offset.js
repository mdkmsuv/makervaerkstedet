// Same geometry as apps/folie/web/laser-offset.js. Laser supplies each
// object's transformed SVG path in mm, including text outlines.
(() => {
  "use strict";

  const Clipper = window.ClipperLib;
  const SCALE = 1000; // Integer clipping in micrometres.
  const TOLERANCE = 0.025; // In mm, for curve flattening and rounded corners.
  const MAX_POINTS = 24000;
  const MAX_PATH_LENGTH = 150000, MAX_SIZE = 100000; // See validPathData in laser-editor.js.
  const TOO_COMPLEX = "Figuren har for mange detaljer. Vælg færre figurer eller en enklere figur.";
  const INVALID_PATH = "Konturen kan ikke læses. Vælg en anden figur.";

  function union(paths, fill = Clipper.PolyFillType.pftNonZero) {
    const clipper = new Clipper.Clipper();
    const tree = new Clipper.PolyTree();
    clipper.StrictlySimple = true;
    if (clipper.AddPaths(paths, Clipper.PolyType.ptSubject, true)
      && !clipper.Execute(Clipper.ClipType.ctUnion, tree, fill, fill)) {
      throw new Error(INVALID_PATH);
    }
    return tree;
  }

  function contours(tree, holes) {
    return holes ? Clipper.Clipper.PolyTreeToPaths(tree) : tree.Childs().map(node => node.Contour());
  }

  function readPath(pathData) {
    if (typeof pathData !== "string" || !pathData) throw new Error(INVALID_PATH);
    if (pathData.length > MAX_PATH_LENGTH) throw new Error(TOO_COMPLEX);
    if (!/^[\s\d.,+eEaAcChHlLmMqQsStTvVzZ-]+$/.test(pathData)) throw new Error(INVALID_PATH);
    try {
      return new window.paper.CompoundPath({ pathData, insert: false });
    } catch {
      throw new Error(INVALID_PATH);
    }
  }

  function coordinate(value) {
    if (!Number.isFinite(value) || Math.abs(value) >= MAX_SIZE) throw new Error(INVALID_PATH);
    return Math.round(value * SCALE);
  }

  function writePath(paths) {
    // Check bounds while serializing, without reparsing the preview in Paper.
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    let pathData = "";
    for (const points of paths) {
      for (const [index, { X, Y }] of points.entries()) {
        left = Math.min(left, X);
        top = Math.min(top, Y);
        right = Math.max(right, X);
        bottom = Math.max(bottom, Y);
        pathData += `${index ? "L" : "M"}${X / SCALE},${Y / SCALE}`;
        if (pathData.length >= MAX_PATH_LENGTH) throw new Error(TOO_COMPLEX);
      }
      pathData += "Z";
    }
    const size = Math.max(Math.abs(left), Math.abs(top), right - left, bottom - top);
    if (!Number.isFinite(size) || size >= MAX_SIZE * SCALE) throw new Error(INVALID_PATH);
    return pathData;
  }

  function offsetOutline(items, { distance = 2, corners = "round", holes = false } = {}) {
    if (!Array.isArray(items) || !items.length) throw new Error("Vælg en figur eller tekst først.");
    if (!Number.isFinite(distance) || distance < 0.1 || distance > 30) {
      throw new Error("Vælg en afstand mellem 0,1 og 30 mm.");
    }
    if (corners !== "round" && corners !== "miter") throw new Error("Vælg runde eller skarpe hjørner.");
    if (!Clipper || !window.paper) throw new Error("Skærelinjen kan ikke beregnes. Åbn værkstedet igen.");

    let count = 0;
    const closedPaths = [], openPaths = [];
    for (const item of items) {
      const source = readPath(item?.pathData);
      const polygons = [];
      try {
        for (const contour of source.children) {
          contour.flatten(TOLERANCE);
          count += contour.segments.length;
          if (count > MAX_POINTS) throw new Error(TOO_COMPLEX);
          const points = [];
          for (const { point } of contour.segments) {
            const X = coordinate(point.x), Y = coordinate(point.y);
            const last = points.at(-1);
            if (!last || X !== last.X || Y !== last.Y) points.push({ X, Y });
          }
          if (contour.closed) {
            if (points.length >= 3) polygons.push(points);
          } else if (points.length >= 2) {
            openPaths.push(points);
          }
        }
      } finally {
        source.remove();
      }
      if (polygons.length) {
        // Resolve fill rules per object so overlapping even-odd shapes do
        // not cancel each other, and mirrored holes stay holes.
        const fill = item.fillRule === "evenodd" ? Clipper.PolyFillType.pftEvenOdd : Clipper.PolyFillType.pftNonZero;
        closedPaths.push(...contours(union(polygons, fill), holes));
      }
    }

    const offset = new Clipper.ClipperOffset(2, TOLERANCE * SCALE);
    const join = corners === "round" ? Clipper.JoinType.jtRound : Clipper.JoinType.jtMiter;
    if (closedPaths.length) offset.AddPaths(contours(union(closedPaths), holes), join, Clipper.EndType.etClosedPolygon);
    if (openPaths.length) offset.AddPaths(openPaths, join, Clipper.EndType.etOpenRound);
    const solution = [];
    offset.Execute(solution, distance * SCALE);
    // Merge touching outlines but keep separate islands independent.
    const result = contours(union(solution), holes).filter(points => points.length >= 3);
    if (!result.length) throw new Error("Der kunne ikke dannes en skærelinje. Vælg en figur med tydelige konturer.");
    return { pathData: writePath(result), fillRule: "nonzero", contours: result.length, hasOpenPaths: !!openPaths.length };
  }

  window.LaserOffset = Object.freeze({ offsetOutline });
})();

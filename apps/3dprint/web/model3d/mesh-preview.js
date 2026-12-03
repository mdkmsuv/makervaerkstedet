import {Color, Vector3} from 'three';

// Draw a thumbnail of the real mesh without creating a second WebGL context.
export function drawMeshPreview(canvas, parts, {elevation = .7} = {}) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const {width, height} = canvas;
  context.clearRect(0, 0, width, height);
  if (!parts.length) return;
  const forward = new Vector3(.85, -1.5, elevation).normalize();
  const right = new Vector3(-forward.y, forward.x, 0).normalize();
  const up = new Vector3().crossVectors(forward, right);
  const light = new Vector3(.4, -.6, 1).normalize();
  const normal = new Vector3(), edge = new Vector3(), shade = new Color();
  const faces = [];
  let left = Infinity, rightmost = -Infinity, low = Infinity, high = -Infinity;
  for (const {positions, indices, color, origin = [0, 0, 0]} of parts) {
    const offset = new Vector3().fromArray(origin);
    const vertices = [];
    for (let i = 0; i < positions.length; i += 3) {
      const v = new Vector3().fromArray(positions, i).add(offset);
      const x = v.dot(right), y = v.dot(up);
      left = Math.min(left, x); rightmost = Math.max(rightmost, x);
      low = Math.min(low, y); high = Math.max(high, y);
      vertices.push({v, x, y, depth: v.dot(forward)});
    }
    const base = new Color(color);
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]];
      normal.subVectors(b.v, a.v).cross(edge.subVectors(c.v, a.v)).normalize();
      if (normal.dot(forward) <= 0) continue;
      shade.copy(base).multiplyScalar(.62 + .38 * Math.max(0, normal.dot(light)));
      faces.push({a, b, c, depth: (a.depth + b.depth + c.depth) / 3, color: shade.getStyle()});
    }
  }
  const scale = Math.min((width - 28) / (rightmost - left), (height - 28) / (high - low));
  const x = v => width / 2 + (v.x - (left + rightmost) / 2) * scale;
  const y = v => height / 2 - (v.y - (low + high) / 2) * scale;
  context.lineWidth = .6;
  for (const {a, b, c, color} of faces.sort((a, b) => a.depth - b.depth)) {
    context.beginPath();
    context.moveTo(x(a), y(a));
    context.lineTo(x(b), y(b));
    context.lineTo(x(c), y(c));
    context.closePath();
    context.fillStyle = context.strokeStyle = color;
    context.fill();
    context.stroke();
  }
}

import { bounds, ink, union, woodPaths, zHeight } from './geometry.js';
const TAU = Math.PI * 2;
const clamp = (v, l, h) => Math.max(l, Math.min(v, h));
function shade(col, light) {
  const n = parseInt(col.slice(1), 16);
  return 'rgb(' + [16, 8, 0].map((k) => Math.round(((n >> k) & 255) * light)).join(',') + ')';
}
// Orthonormal camera, looking down towards the XY bed. Each tier is a solid
// prism. Render front-facing walls from back to front, then the horizontal cap.
function plan(items, wood) {
  if (wood) {
    const { cut, engrave } = woodPaths(items);
    return { cut, engrave, tiers: [{ loops: cut }] };
  }
  const tiers = [];
  const last = Math.max(...items.map((o) => o.level));
  for (let k = 0; k <= last; k++) tiers.push({ loops: union(items.filter((o) => o.level >= k)) });
  return { cut: tiers[0]?.loops || [], tiers };
}
export function camera(el, compact = false) {
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d');
  el.append(canvas);
  let filament = ink,
    yaw = 0.31,
    pitch = 1.01,
    zoom = 1,
    spread = null,
    drawing = [],
    h = 12,
    wood = false,
    box,
    scene,
    drag = null,
    raf = 0;
  function paint() {
    raf = 0;
    const W = el.clientWidth,
      H = el.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(devicePixelRatio * 1.35, 2.4);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const opened = spread !== null && scene?.tiers.length > 1;
    const distance = opened ? spread : 0;
    const tilt = pitch * (1 - distance) + 0.62 * distance;
    const c = Math.cos(yaw),
      s = Math.sin(yaw),
      q = Math.sin(tilt),
      p = Math.cos(tilt);
    const zMax = wood ? 3 : h;
    let extentX = 0,
      extentY = 0;
    for (const loop of scene?.cut || [])
      for (const [x, y] of loop) {
        const a = x - box.cx,
          b = y - box.cy;
        extentX = Math.max(extentX, Math.abs(a * c - b * s));
        extentY = Math.max(extentY, Math.abs(a * s + b * c) * q);
      }
    // Keep the editable relief height intact. Only the camera separates the layers.
    const extra = distance * (H - 92) * 0.5;
    const scale =
      zoom *
      Math.min(
        (W - (compact ? 24 : 83)) / Math.max(32, 2 * extentX + 2),
        (H - (compact ? 30 : 92) - extra) / Math.max(26, 2 * extentY + zMax * p + 2),
      );
    const cx = box?.cx || 60,
      cy = box?.cy || 50;
    const offset = extra / (scale * p || 1);
    const ox = W / 2 - (compact ? 0 : 9),
      oy = H / 2 - (compact ? 4 : 15) + (p * scale * zMax + extra) / 2;
    function project(x, y, z = 0) {
      let a = x - cx,
        b = y - cy;
      return [ox + scale * (a * c - b * s), oy + scale * (q * (a * s + b * c) - p * z)];
    }
    function outline(loops, z, closed = true) {
      let path = new Path2D();
      for (const loop of loops) {
        if (!loop.length) continue;
        loop.forEach(([x, y], i) => {
          const [u, v] = project(x, y, z);
          if (i) path.lineTo(u, v);
          else path.moveTo(u, v);
        });
        if (closed) path.closePath();
      }
      return path;
    }
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(1, q);
    ctx.rotate(yaw);
    const R = Math.hypot(W, H) / q,
      step = clamp(scale * 10, 20, 68);
    ctx.beginPath();
    for (let x = 0; x < R; x += step)
      for (let t of [x, -x]) {
        ctx.moveTo(t, -R);
        ctx.lineTo(t, R);
        ctx.moveTo(-R, t);
        ctx.lineTo(R, t);
      }
    ctx.lineWidth = 1.05;
    ctx.strokeStyle = wood ? '#be914b25' : '#ffffffae';
    ctx.stroke();
    ctx.restore();
    if (!drawing.length || !scene) return;
    const ground = outline(scene.cut, 0);
    ctx.save();
    ctx.shadowOffsetY = 10 * dpr;
    ctx.shadowOffsetX = 4 * dpr;
    ctx.shadowColor = wood ? '#49230638' : '#29206440';
    ctx.shadowBlur = 19 * dpr;
    ctx.fillStyle = wood ? '#96613b' : '#514568';
    ctx.fill(ground, 'evenodd');
    ctx.shadowBlur = 4 * dpr;
    ctx.shadowOffsetY = 3 * dpr;
    ctx.fill(ground, 'evenodd');
    ctx.restore();
    ctx.lineJoin = 'round';
    for (let [k, tier] of scene.tiers.entries()) {
      const max = scene.tiers.length - 1,
        top = wood ? 3 : zHeight(h, k, max) + (k ? offset : 0),
        bottom = k ? zHeight(h, k - 1, max) + offset : 0,
        wall = scale * (top - bottom) * p;
      if (k && extra > 4) {
        ctx.save();
        ctx.setLineDash([3, 5]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#51486c99';
        for (const loop of tier.loops.filter((l) => l.length).slice(0, 12)) {
          const [x, y] = loop[0];
          ctx.beginPath();
          ctx.moveTo(...project(x, y, bottom));
          ctx.lineTo(...project(x, y, bottom - offset));
          ctx.stroke();
        }
        ctx.restore();
      }
      let faces = [];
      for (let l of tier.loops) {
        for (let i = 0; i < l.length; i++) {
          let [x, y] = project(...l[i], top),
            [a, b] = project(...l[(i + 1) % l.length], top);
          if (a >= x) continue;
          const nx = (b - y) / q,
            ny = x - a,
            norm = Math.hypot(nx, ny);
          let light = 0.73 + (0.18 * (-nx * 0.8 + ny * 0.2)) / norm;
          faces.push([x, y, a, b, shade(wood ? '#bc8247' : filament, light)]);
        }
      }
      faces.sort((u, v) => u[1] + u[3] - v[1] - v[3]);
      for (const [x, y, a, b, color] of faces) {
        ctx.fillStyle = ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(a, b);
        ctx.lineTo(a, b + wall);
        ctx.lineTo(x, y + wall);
        ctx.closePath();
        ctx.lineWidth = 0.85;
        ctx.stroke();
        ctx.fill();
      }
      if (wood) {
        const face = outline(scene.cut, top);
        const g = ctx.createLinearGradient(0, 0, W, H);
        g.addColorStop(0, '#ffdea2');
        g.addColorStop(1, '#e1a864');
        ctx.fillStyle = g;
        ctx.fill(face, 'evenodd');
        ctx.save();
        ctx.clip(face, 'evenodd');
        ctx.translate(ox, oy);
        ctx.scale(scale, scale * q);
        ctx.rotate(yaw);
        for (let i = -100; i < 100; i++) {
          ctx.beginPath();
          ctx.lineWidth = 0.09 + 0.11 * Math.cos(i) ** 2;
          ctx.strokeStyle = '#9f572c40';
          for (let j = -116; j < 118; j += 3) {
            let y = i * 1.1 + Math.sin(j * 0.09 + i * 0.27) * 0.73 + Math.cos(i) * 0.45;
            if (j === -116) ctx.moveTo(j, y);
            else ctx.lineTo(j, y);
          }
          ctx.stroke();
        }
        ctx.restore();
        ctx.strokeStyle = '#955425';
        ctx.lineWidth = 1.4;
        ctx.stroke(face);
        ctx.lineWidth = Math.max(1.3, scale * 0.54);
        ctx.stroke(outline(scene.engrave, top, false));
      } else {
        const face = outline(tier.loops, top);
        const g = ctx.createLinearGradient(0, 0, W, H);
        g.addColorStop(0, shade(filament, 1.18));
        g.addColorStop(1, shade(filament, 0.93));
        ctx.save();
        ctx.fillStyle = g;
        if (k) {
          ctx.shadowColor = '#063f39b5';
          ctx.shadowBlur = 3 * dpr;
          ctx.shadowOffsetY = 1.6 * dpr;
          ctx.shadowOffsetX = 1 * dpr;
        }
        ctx.fill(face, 'evenodd');
        ctx.restore();
        ctx.strokeStyle = '#ffffff86';
        ctx.lineWidth = k ? 1.35 : 1;
        ctx.stroke(face);
      }
    }
  }
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(paint);
  };
  const spin = (dx, dy) => {
    yaw += dx;
    pitch = clamp(pitch + dy, 0.25, 1.56);
    schedule();
  };
  const home = () => {
    zoom = 1;
    yaw = wood ? 0 : 0.31;
    pitch = wood ? 1.42 : 1.01;
    schedule();
  };
  function magnify(d) {
    zoom = clamp(zoom * d, 0.5, 2.8);
    schedule();
  }
  el.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    drag = [e.clientX, e.clientY];
    el.setPointerCapture(e.pointerId);
  };
  el.onpointermove = (e) => {
    if (!drag || !e.isPrimary) return;
    spin((e.clientX - drag[0]) * 0.009, (e.clientY - drag[1]) * 0.007);
    drag = [e.clientX, e.clientY];
  };
  el.onlostpointercapture = () => (drag = null);
  el.onkeydown = (e) => {
    let k = e.key;
    if (k.startsWith('Arrow')) {
      e.preventDefault();
      spin(
        k === 'ArrowRight' ? 0.2 : k === 'ArrowLeft' ? -0.2 : 0,
        k === 'ArrowDown' ? 0.12 : k === 'ArrowUp' ? -0.12 : 0,
      );
    }
    if (k === 'Home') home();
  };
  new ResizeObserver(schedule).observe(el);
  return {
    separate(fraction) {
      spread = fraction;
      schedule();
    },
    colour(hex) {
      filament = hex === 'any' ? ink : hex;
      schedule();
    },
    resetView: home,
    magnify,
    set(items, height, isWood) {
      if (drawing !== items || wood !== isWood) {
        drawing = items;
        box = items.length ? bounds(items) : null;
        wood = isWood;
        scene = items.length ? plan(items, wood) : null;
      }
      h = height;
      schedule();
    },
  };
}

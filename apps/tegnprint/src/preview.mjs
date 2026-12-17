import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, CanvasTexture, DirectionalLight,
  HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial, OrthographicCamera,
  PlaneGeometry, Scene, SRGBColorSpace, Vector3, WebGLRenderer,
} from 'three';

const initialAzimuth = -0.52;
const initialAltitude = 0.87;
const normalWidthMm = 84;
const normalHeightMm = 54;
const referenceMm = 10;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function prepareGround({ triangles, bounds }) {
  const textureCanvas = document.createElement('canvas');
  textureCanvas.width = textureCanvas.height = 256;
  const ctx = textureCanvas.getContext('2d');
  const span = Math.max(bounds.width, bounds.height) * 1.4;
  const pixelsPerMm = textureCanvas.width / span;
  const mid = textureCanvas.width / 2;
  const footprint = [];
  const outline = new Path2D();
  for (let at = 0; at < triangles.length; at += 9) {
    if (triangles[at + 2] || triangles[at + 5] || triangles[at + 8]) continue;
    footprint.push(triangles[at], triangles[at + 1], triangles[at + 3], triangles[at + 4], triangles[at + 6], triangles[at + 7]);
    outline.moveTo(mid + triangles[at] * pixelsPerMm, mid - triangles[at + 1] * pixelsPerMm);
    outline.lineTo(mid + triangles[at + 3] * pixelsPerMm, mid - triangles[at + 4] * pixelsPerMm);
    outline.lineTo(mid + triangles[at + 6] * pixelsPerMm, mid - triangles[at + 7] * pixelsPerMm);
    outline.closePath();
  }
  if (ctx) {
    ctx.fillStyle = '#223d51';
    ctx.globalAlpha = 0.20;
    ctx.filter = 'blur(7px)';
    ctx.translate(3, -4);
    ctx.fill(outline);
    ctx.globalAlpha = 0.29;
    ctx.filter = 'blur(2px)';
    ctx.translate(-2, 2);
    ctx.fill(outline);
  }
  return { canvas: textureCanvas, span, footprint };
}

function webglView(canvas, render) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  canvas.addEventListener('webglcontextrestored', render);

  const scene = new Scene();
  const material = new MeshStandardMaterial({ color: 0x1b67b2, roughness: 0.54 });
  const shadowMaterial = new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
  const ground = new Mesh(new PlaneGeometry(1, 1), shadowMaterial);
  ground.renderOrder = -1;
  ground.visible = false;
  const figure = new Mesh(new BufferGeometry(), material);
  const key = new DirectionalLight(0xfff2db, 3.05);
  key.position.set(-4, -2, 7);
  const rim = new DirectionalLight(0xb8d9ff, 1.55);
  rim.position.set(3, 5, 4);
  scene.add(figure, ground, new HemisphereLight(0xe4f5ff, 0x799abc, 2.05), key, rim);

  return {
    resize(width, height, ratio) {
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
    },
    setModel(model, shadow) {
      figure.geometry.dispose();
      shadowMaterial.map?.dispose();
      figure.geometry = new BufferGeometry();
      figure.visible = ground.visible = Boolean(model?.bounds);
      shadowMaterial.map = null;
      if (model?.bounds) {
        figure.geometry.setAttribute('position', new BufferAttribute(model.triangles, 3));
        figure.geometry.computeVertexNormals();
        const { canvas, span } = shadow;
        const texture = new CanvasTexture(canvas);
        texture.colorSpace = SRGBColorSpace;
        shadowMaterial.map = texture;
        ground.scale.set(span, span, 1);
        ground.position.z = -Math.max(0.002, span * 0.0001);
      }
      shadowMaterial.needsUpdate = true;
    },
    draw(camera) { renderer.render(scene, camera); },
    dispose() {
      canvas.removeEventListener('webglcontextrestored', render);
      figure.geometry.dispose();
      ground.geometry.dispose();
      shadowMaterial.map?.dispose();
      shadowMaterial.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}

// Some older school machines have WebGL disabled. Preserve the interactive 3D
// view with the same triangles, a software camera and simple face lighting.
function fallbackView(canvas) {
  const ctx = canvas.getContext('2d');
  const point = new Vector3();
  const light = new Vector3(-4, -2, 7).normalize();
  const rim = new Vector3(3, 5, 4).normalize();
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
  let triangles, shadow;
  return {
    resize(width, height, ratio) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    },
    setModel(model, ground) {
      triangles = model?.triangles;
      shadow = ground;
    },
    draw(camera) {
      if (!ctx) return;
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);
      if (!triangles?.length) return;
      camera.updateMatrixWorld();
      const project = vertex => {
        point.copy(vertex).project(camera);
        return [(point.x + 1) * width / 2, (1 - point.y) * height / 2, point.z];
      };
      const halfSpan = shadow.span / 2;
      const origin = project(a.set(-halfSpan, halfSpan, 0));
      const right = project(b.set(halfSpan, halfSpan, 0));
      const bottom = project(c.set(-halfSpan, -halfSpan, 0));
      const side = shadow.canvas.width;
      ctx.save();
      ctx.setTransform(
        (right[0] - origin[0]) / side, (right[1] - origin[1]) / side,
        (bottom[0] - origin[0]) / side, (bottom[1] - origin[1]) / side, origin[0], origin[1],
      );
      ctx.drawImage(shadow.canvas, 0, 0);
      ctx.restore();
      const faces = [];
      for (let i = 0; i < triangles.length; i += 9) {
        a.fromArray(triangles, i);
        b.fromArray(triangles, i + 3);
        c.fromArray(triangles, i + 6);
        const [p, q, r] = [project(a), project(b), project(c)];
        if ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]) >= 0) continue;
        normal.subVectors(b, a).cross(c.sub(a)).normalize();
        const warm = Math.max(0, normal.dot(light)), cool = Math.max(0, normal.dot(rim));
        faces.push({ points: [p, q, r], distance: (p[2] + q[2] + r[2]) / 3, warm, cool });
      }
      faces.sort((a, b) => b.distance - a.distance);
      ctx.lineWidth = 0.75;
      for (const { points, warm, cool } of faces) {
        ctx.beginPath();
        ctx.moveTo(...points[0].slice(0, 2));
        ctx.lineTo(...points[1].slice(0, 2));
        ctx.lineTo(...points[2].slice(0, 2));
        ctx.closePath();
        ctx.fillStyle = ctx.strokeStyle = `rgb(${Math.round(18 + 66 * warm + 14 * cool)}, ${Math.round(60 + 71 * warm + 23 * cool)}, ${Math.round(125 + 65 * warm + 31 * cool)})`;
        ctx.fill();
        ctx.stroke();
      }
    },
    dispose() {},
  };
}

function projectedFootprint(points, azimuth, altitude) {
  const horizontalX = Math.cos(azimuth), horizontalY = Math.sin(azimuth);
  const verticalX = -horizontalY * Math.sin(altitude), verticalY = horizontalX * Math.sin(altitude);
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (let at = 0; at < points.length; at += 2) {
    const x = points[at] * horizontalX + points[at + 1] * horizontalY;
    const y = points[at] * verticalX + points[at + 1] * verticalY;
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  return { left, right, bottom, top };
}

/** Interactive 3D preview. Rotation deltas are in pixels; zoom is a multiplier. */
export function createPreview(canvas) {
  const camera = new OrthographicCamera();
  const stage = canvas.parentElement;
  const heightTools = stage?.querySelector('#height-tools');
  const rotateTools = stage?.querySelector('#rotate-tools');
  const heightGrip = heightTools?.querySelector('input');
  const ruler = stage?.querySelector('#preview-scale');
  let model, ground, azimuth = initialAzimuth, altitude = initialAltitude, zoomLevel = 1;
  let frame = 0, size = { width: 0, height: 0, ratio: 0 };
  const pointers = new Map();
  let view;
  try { view = webglView(canvas, schedule); }
  catch { view = fallbackView(canvas); }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function draw() {
    frame = 0;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (!width || !height) return;
    if (width !== size.width || height !== size.height || ratio !== size.ratio) {
      size = { width, height, ratio };
      view.resize(width, height, ratio);
    }
    if (ruler) ruler.hidden = !ground;
    if (!ground) {
      view.draw(camera);
      return;
    }

    const { width: modelWidth, height: modelHeight, depth, diameter } = model.bounds;
    const margin = clamp(Math.min(width, height) * 0.04, 10, 19);
    const safeWidth = Math.max(1, (heightTools?.offsetLeft || width) - 2 * margin);
    const controlsTop = Math.min(rotateTools?.offsetTop || height, ruler?.offsetTop || height);
    const safeHeight = Math.max(1, controlsTop - 2 * margin);
    const centerX = margin + safeWidth / 2;
    const centerY = margin + safeHeight / 2;
    const { left, right, bottom, top } = projectedFootprint(ground.footprint, azimuth, altitude);
    const maxDepth = diameter ? depth : Math.max(Number(heightGrip?.max) || 0, depth);
    const footprintHeight = top - bottom;
    // Keep millimetres comparable as children draw and change height. Fit larger
    // outlines into the controls-free space and reserve room for the full height range.
    const mmPerPixel = Math.max(
      Math.max((diameter ? 56 : normalWidthMm) / safeWidth, (diameter ? 45 : normalHeightMm) / safeHeight) / zoomLevel,
      (right - left) / safeWidth,
      (footprintHeight + maxDepth * Math.cos(altitude)) / safeHeight,
    );
    const distance = 4 * Math.max(modelWidth, modelHeight, maxDepth);
    const offsetX = (left + right) / 2 + (width / 2 - centerX) * mmPerPixel;
    const offsetY = (bottom + top) / 2 + (centerY - height / 2) * mmPerPixel;
    camera.left = offsetX - width / 2 * mmPerPixel;
    camera.right = offsetX + width / 2 * mmPerPixel;
    camera.top = offsetY + height / 2 * mmPerPixel;
    camera.bottom = offsetY - height / 2 * mmPerPixel;
    camera.near = distance / 100;
    camera.far = distance * 4;
    const horizontal = distance * Math.cos(altitude);
    const target = depth / 2;
    camera.position.set(horizontal * Math.sin(azimuth), -horizontal * Math.cos(azimuth), target + distance * Math.sin(altitude));
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, target);
    camera.updateProjectionMatrix();
    view.draw(camera);
    ruler?.style.setProperty('--scale-width', `${referenceMm / mmPerPixel}px`);

    return {
      centerX,
      centerY,
      width: (right - left) / mmPerPixel,
      height: (footprintHeight + depth * Math.cos(altitude)) / mmPerPixel,
    };
  }

  function rotate(dx, dy) {
    azimuth = (azimuth - dx * 0.012) % (2 * Math.PI);
    altitude = clamp(altitude + dy * 0.012, 0.19, 1.47);
    schedule();
  }

  function zoom(factor) {
    zoomLevel = clamp(zoomLevel * factor, 0.6, 3);
    schedule();
  }

  function down(event) {
    if (event.button !== 0 || pointers.size >= 2) return;
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    canvas.setPointerCapture(event.pointerId);
  }

  function move(event) {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const current = [event.clientX, event.clientY];
    pointers.set(event.pointerId, current);
    if (pointers.size === 1) rotate(current[0] - previous[0], current[1] - previous[1]);
    else {
      const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)[1];
      const oldDistance = Math.hypot(other[0] - previous[0], other[1] - previous[1]);
      const newDistance = Math.hypot(other[0] - current[0], other[1] - current[1]);
      if (oldDistance > 0 && newDistance > 0) zoom(newDistance / oldDistance);
    }
  }

  function up(event) { pointers.delete(event.pointerId); }

  function wheel(event) {
    if (!model?.bounds) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1);
    zoom(Math.exp(clamp(-delta, -100, 100) * 0.004));
  }

  const handlers = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: up, lostpointercapture: up, wheel };
  for (const [event, handler] of Object.entries(handlers)) canvas.addEventListener(event, handler, { passive: event !== 'wheel' });
  const resize = new ResizeObserver(schedule);
  resize.observe(canvas);
  window.addEventListener('resize', schedule);
  schedule();

  return {
    setModel(next) {
      if (next === model) return;
      model = next;
      ground = model?.bounds ? prepareGround(model) : null;
      view.setModel(model, ground);
      schedule();
    },
    rotate,
    zoom,
    reset() {
      azimuth = initialAzimuth;
      altitude = initialAltitude;
      zoomLevel = 1;
      schedule();
    },
    snapshot() {
      cancelAnimationFrame(frame);
      const image = draw();
      if (!image) return '';
      const scale = canvas.width / size.width;
      const padding = clamp(Math.max(image.width, image.height) * 0.09, 10, 24);
      const left = Math.max(0, Math.floor((image.centerX - image.width / 2 - padding) * scale));
      const top = Math.max(0, Math.floor((image.centerY - image.height / 2 - padding) * scale));
      const width = Math.min(canvas.width - left, Math.ceil((image.width + 2 * padding) * scale));
      const height = Math.min(canvas.height - top, Math.ceil((image.height + 2 * padding) * scale));
      const picture = document.createElement('canvas');
      picture.width = width;
      picture.height = height;
      const context = picture.getContext('2d');
      if (!context) return '';
      context.drawImage(canvas, left, top, width, height, 0, 0, width, height);
      return picture.toDataURL();
    },
    dispose() {
      resize.disconnect();
      window.removeEventListener('resize', schedule);
      for (const [event, handler] of Object.entries(handlers)) canvas.removeEventListener(event, handler);
      cancelAnimationFrame(frame);
      view.dispose();
    },
  };
}

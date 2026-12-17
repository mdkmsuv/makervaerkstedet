const $ = id => document.getElementById(id);
const svgElement = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
const widthMm = 320;
const heightMm = 220;
const lineWidthMm = 3;
const minLineWidthMm = 1.25;
const minPrintPieceMm = 2;
const paperScale = 0.45;
const sessionKeys = {fri: 'tegnprint:tegning:1', akvarium: 'tegnprint:akvarium:tegning:1'};
const printKey = 'tegnprint:afleveringer:1';
const standaloneRequested = !globalThis.ElevhubApp && new URLSearchParams(location.search).get('standalone') === '1';
const fishMinCm = 2;
const fishMaxCm = 5;
const fishDepthMm = 1.4;
const fishMinHoleMm = 1.5;
const fishMinWallMm = 0.8;
const fullPaperMessage = 'Papiret er fuldt. Hent din tegning, eller brug Fortryd for at tegne mere.';
const activities = new Map();
const maximumPoints = 15_000;
const drawing = $('drawing');
const working = $('working');
const cutoutShapes = $('cutout-shapes');
const cutoutTrace = $('cutout-trace');
const nodes = $('nodes');
const printDialog = $('print-dialog');
const newDialog = $('new-dialog');
const measures = $('measures');
const number = new Intl.NumberFormat('da-DK', {maximumFractionDigits: 1});

const blank = () => ({strokes: [], draft: [], scale: paperScale, depth: 4, fishLengthCm: fishMinCm});
const hasInk = value => Boolean(value && (value.strokes.length || value.draft.length));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const distance = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);
const within = ([x, y]) => [clamp(x, 0, widthMm), clamp(y, 0, heightMm)];
const measure = (id, value) => clamp(id === 'depth' ? Math.round(value) : value, Number($(id).min), Number($(id).max));
const longest = bounds => bounds ? Math.max(bounds.width, bounds.height) : 0;
const printName = 'min-tegning.stl';

let state = blank();
const reloading = performance.getEntriesByType('navigation')[0]?.type === 'reload';
let drawingEntry = reloading && window.history.state?.tegnprintEntry;
if (!drawingEntry) drawingEntry = prepareDrawingEntry();
let activityMode = null;
let policyRequest;
let policyGeneration = 0;
let recovery = null;
let mode = 'pen';
let history = [];
let interaction = null;
let rejectedHole = null;
let keyPoint = [widthMm / 2, heightMm / 2];
let engine, printApi, view, model;
let engineFailed = false;
let viewFailed = false;
let geometryFailed = false;
let pendingModel = false;
let modelFrame = 0;
let importGeneration = 0;
let sending = false;
let submission = null;
let newDrawingActivity = null;
let printRecords = readPrintRecords();

function status(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function readStored(key) {
  try { return JSON.parse(sessionStorage.getItem(key)); }
  catch { return null; }
}

function prepareDrawingEntry() {
  // A shared pupil tab may revisit this URL or inherit sessionStorage from its opener.
  const entry = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  try {
    window.history.replaceState({...window.history.state, tegnprintEntry: entry}, '');
    for (const key of Object.values(sessionKeys)) sessionStorage.removeItem(key);
  } catch { /* Drawing and downloading still work in this document. */ }
  return entry;
}

function readDrawing(activity) {
  const saved = readStored(sessionKeys[activity]);
  if (saved?.entry !== drawingEntry) return null;
  const value = saved.drawing;
  if (!Array.isArray(value?.strokes) || !Array.isArray(value.draft)) return null;
  const validPoints = list => Array.isArray(list) && list.every(point =>
    Array.isArray(point) && point.length === 2 && point.every(coordinate => Number.isFinite(coordinate) && Math.abs(coordinate) <= 10000));
  if (!validPoints(value.draft) || !value.strokes.every(stroke => validPoints(stroke?.points) &&
    (!stroke.holes || (Array.isArray(stroke.holes) && stroke.holes.every(validPoints))))) return null;
  if (!Number.isFinite(value.scale) || value.scale <= 0 || !Number.isFinite(value.depth) || countPoints(value) > maximumPoints) return null;
  if (activity === 'akvarium' && (!Number.isInteger(value.fishLengthCm) || value.fishLengthCm < fishMinCm || value.fishLengthCm > fishMaxCm)) return null;
  return hasInk(value) ? {...value, depth: measure('depth', value.depth)} : null;
}

function saveDrawing() {
  const sessionKey = sessionKeys[activityMode];
  if (!sessionKey) return true;
  try {
    const saved = hasInk(state) ? state : recovery;
    if (saved) sessionStorage.setItem(sessionKey, JSON.stringify({entry: drawingEntry, drawing: saved}));
    else sessionStorage.removeItem(sessionKey);
    return true;
  } catch {
    status('Tegningen er stadig åben. Hent den under Print, før du lukker fanen.');
    return false;
  }
}

function canDraw() {
  return activityMode === 'fri' || activityMode === 'akvarium';
}

function setActivity(next) {
  if (next === activityMode) return;
  const previous = activityMode;
  const focused = document.activeElement;
  const moveFocus = focused === $('availability') || $('page-actions').contains(focused) ||
    $('studio').contains(focused) || printDialog.open || newDialog.open;
  if (canDraw()) {
    focused?.blur();
    if (interaction) {
      const {id, before} = interaction;
      interaction = null;
      state = before;
      if (drawing.hasPointerCapture(id)) drawing.releasePointerCapture(id);
    }
    saveDrawing();
    activities.set(activityMode, {state, recovery, mode, history, keyPoint});
  }
  importGeneration++;
  sending = false;
  submission = null;
  newDrawingActivity = null;
  rejectedHole = null;
  if (printDialog.open) printDialog.close();
  if (newDialog.open) newDialog.close('stay');
  measures.open = false;
  activityMode = next;
  const active = canDraw();
  const aquarium = next === 'akvarium';
  const workspace = activities.get(next);
  state = workspace?.state ?? blank();
  recovery = workspace ? workspace.recovery : active ? readDrawing(next) : null;
  mode = workspace?.mode ?? 'pen';
  history = workspace?.history ?? [];
  keyPoint = workspace?.keyPoint ?? [widthMm / 2, heightMm / 2];
  syncTool();
  drawKeyPoint();
  document.body.dataset.activity = next;
  $('workshop-title').textContent = aquarium ? 'Tegn en fisk' : 'Tegn og print';
  $('fish-steps').toggleAttribute('hidden', !aquarium);
  $('open').hidden = aquarium;
  $('fish-length-label').hidden = !aquarium;
  $('fish-length').hidden = !aquarium;
  $('size-tools').setAttribute('aria-label', aquarium ? 'Fiskens længste mål' : 'Størrelse');
  for (const [id, freeLabel, fishLabel, freeText, fishText] of [
    ['smaller', 'Gør tegningen mindre', 'Gør fisken 1 cm kortere', 'Mindre', '− 1 cm'],
    ['larger', 'Gør tegningen større', 'Gør fisken 1 cm længere', 'Større', '+ 1 cm'],
  ]) {
    $(id).setAttribute('aria-label', aquarium ? fishLabel : freeLabel);
    $(id).querySelector('span').textContent = aquarium ? fishText : freeText;
  }
  $('page-actions').hidden = $('studio').hidden = !active;
  $('availability').hidden = active;
  if (!active) {
    const unavailable = next === 'fejl';
    const saved = [...activities.values()].some(workspace => hasInk(workspace.state) || hasInk(workspace.recovery));
    $('activity-status').textContent = unavailable ? 'Venter på skolens server' :
      next === 'lukket' ? 'Læreren har lukket værkstedet.' : 'Åbner værkstedet …';
    $('activity-detail').textContent = [unavailable ? 'Vi prøver igen om lidt.' : '',
      saved ? 'Din tegning ligger stadig i fanen.' : ''].filter(Boolean).join(' ');
    $('activity-detail').hidden = !$('activity-detail').textContent;
  }
  model = null;
  view?.setModel(null);
  view?.reset();
  const suspended = activities.get(previous);
  status(active && (hasInk(suspended?.state) || hasInk(suspended?.recovery)) ?
    'Din tidligere tegning ligger stadig i fanen.' : '');
  updateDrawing();
  drawMeasures();
  if (moveFocus) (active ? recovery ? $('restore') : drawing : $('availability')).focus({preventScroll: true});
}

function refreshActivity() {
  if (policyRequest) return policyRequest;
  const generation = policyGeneration;
  policyRequest = (async () => {
    let next = 'fejl';
    try {
      const response = await fetch('/api/tegnprint/tilstand', {cache: 'no-store', mode: 'same-origin',
        redirect: 'error', signal: AbortSignal.timeout(2500)});
      if (response.ok) {
        const {mode: current} = await response.json();
        if (['lukket', 'akvarium', 'fri'].includes(current)) next = current;
      } else if (response.status === 404 && standaloneRequested) {
        next = 'fri';
      }
    } catch { /* A missing policy suspends the workshop until the next check. */ }
    if (generation === policyGeneration) setActivity(next);
  })().finally(() => { if (generation === policyGeneration) policyRequest = null; });
  return policyRequest;
}

function readPrintRecords() {
  const records = readStored(printKey);
  return Array.isArray(records) ? records.filter(record => typeof record?.signature === 'string' && typeof record.id === 'string') : [];
}

function savePrintRecord(record, result) {
  if (result) record.result = result;
  printRecords = [record, ...printRecords.filter(other => other.signature !== record.signature)].slice(0, 16);
  try { sessionStorage.setItem(printKey, JSON.stringify(printRecords)); }
  catch { /* The request and receipt are still kept in this tab. */ }
}

function countPoints(value) {
  return value.strokes.reduce((count, stroke) => count + stroke.points.length +
    (stroke.holes ?? []).reduce((sum, hole) => sum + hole.length, 0), value.draft.length);
}

function permitPoints(strokes, additional = 0) {
  if (countPoints({strokes, draft: state.draft}) + additional <= maximumPoints) return true;
  status(fullPaperMessage);
  return false;
}

function remember(previous) {
  history.push(previous);
  if (history.length > 40) history.shift();
}

function commit(next, previous = state) {
  if (next === previous) return;
  if (next.strokes !== previous.strokes || next.draft !== previous.draft) clearRejectedHole();
  remember(previous);
  state = next;
  if (hasInk(state)) recovery = null;
  saveDrawing();
  updateDrawing();
}

function undo() {
  if (!canDraw() || !history.length || interaction || printDialog.open || newDialog.open) return;
  clearRejectedHole();
  status();
  state = history.pop();
  if (state.draft.length) setMode('points');
  saveDrawing();
  updateDrawing();
  drawMeasures();
}

function closedPath({points, holes}) {
  return [points, ...(holes ?? [])].map(ring => `M${ring.map(point => point.join(',')).join('L')}Z`).join('');
}

function sheetPath(stroke) {
  if (stroke.closed && stroke.fill !== false && stroke.points.length >= 3) {
    return {path: closedPath(stroke), className: 'working-fill'};
  }
  const points = stroke.points.length === 1 ? [stroke.points[0], [stroke.points[0][0] + .001, stroke.points[0][1]]] : stroke.points;
  return {path: `M${points.map(point => point.join(',')).join('L')}${stroke.closed ? 'Z' : ''}`, className: 'working-line'};
}

function paperStrokes(value) {
  const strokes = [...value.strokes];
  if (value.draft.length) strokes.push({points: value.draft, closed: false});
  return strokes;
}

function currentStrokes() {
  const strokes = paperStrokes(state);
  if (interaction?.type === 'ink' && !interaction.stroke.cutout) strokes.push(interaction.stroke);
  return strokes;
}

function paperPath(stroke) {
  const path = svgElement('path');
  path.setAttribute('d', sheetPath(stroke).path);
  return path;
}

function drawHoleTrace() {
  const active = interaction?.stroke?.cutout ? interaction.stroke : null;
  const trace = active ?? rejectedHole;
  cutoutTrace.classList.toggle('is-rejected', Boolean(trace && !active));
  if (!trace) {
    cutoutTrace.replaceChildren();
    return;
  }
  const halo = paperPath(trace);
  halo.setAttribute('class', 'cutout-halo');
  cutoutTrace.replaceChildren(halo, paperPath(trace));
  if (!active) return;
  const closing = interaction.closingCutout;
  if (closing) {
    const ends = [closing.points.at(-1), closing.points[0]];
    const join = paperPath({points: ends, closed: false});
    const joinHalo = join.cloneNode();
    join.setAttribute('class', 'cutout-closure');
    joinHalo.setAttribute('class', 'cutout-closure cutout-halo');
    cutoutTrace.append(joinHalo, join);
  }
  const start = svgElement('circle');
  start.setAttribute('class', 'cutout-start');
  start.setAttribute('cx', active.points[0][0]);
  start.setAttribute('cy', active.points[0][1]);
  start.setAttribute('r', '2.5');
  cutoutTrace.append(start);
}

function rejectHole(stroke, message) {
  rejectedHole = stroke;
  drawHoleTrace();
  status(message);
}

function clearRejectedHole() {
  if (!rejectedHole) return;
  rejectedHole = null;
  drawHoleTrace();
  status();
}

function drawSheet() {
  const fills = [], lines = [];
  const strokes = currentStrokes();
  const joins = strokes.some(stroke => stroke.joinsFill) ? engine?.joinedFills?.(strokes, {lineWidthMm}) ?? [] : [];
  const joined = new Map(joins.map(({stroke, regions}) => [stroke, regions]));
  for (const [index, stroke] of strokes.entries()) {
    if (stroke.cutout) continue;
    const node = svgElement('path');
    const shape = sheetPath(stroke);
    node.setAttribute('d', shape.path);
    node.setAttribute('class', shape.className);
    if (stroke.inkEdge) node.classList.add('ink-edge');
    if (stroke.joinsFill) node.classList.add('joining-line');
    if (stroke === interaction?.stroke) node.classList.add('is-tracing');
    else node.dataset.stroke = index < state.strokes.length ? String(index) : 'draft';
    node.setAttribute('stroke-width', stroke.lineWidth ?? lineWidthMm);
    node.setAttribute('stroke-linecap', stroke.lineCap ?? 'round');
    node.setAttribute('stroke-linejoin', stroke.lineJoin ?? 'round');
    (shape.className === 'working-fill' ? fills : lines).push(node);
    const regions = joined.get(stroke);
    if (regions?.length) {
      const fill = svgElement('path');
      fill.setAttribute('d', regions.map(closedPath).join(''));
      fill.setAttribute('class', 'working-fill joined-fill');
      if (node.dataset.stroke !== undefined) fill.dataset.stroke = node.dataset.stroke;
      fills.push(fill);
    }
  }
  working.replaceChildren(...fills, ...lines);
  const cutouts = strokes.some(stroke => stroke.cutout) ? engine?.visibleCutouts?.(strokes, {lineWidthMm}) ?? [] : [];
  cutoutShapes.replaceChildren(...cutouts.map(({stroke, regions}) => {
    const node = svgElement('path');
    node.setAttribute('d', regions.map(closedPath).join(''));
    node.dataset.stroke = String(state.strokes.indexOf(stroke));
    return node;
  }));
  if (cutouts.length) working.setAttribute('mask', 'url(#paper-cutouts)');
  else working.removeAttribute('mask');
  drawHoleTrace();
}

function appliedPaperCutouts(strokes) {
  return strokes.some(stroke => stroke.cutout) ? engine?.appliedCutouts?.(strokes, {lineWidthMm}) ?? [] : [];
}

function eraseTarget([x, y], pointerType) {
  const point = new DOMPoint(x, y);
  const hole = Array.from(cutoutShapes.children).findLast(path => path.isPointInFill(point));
  if (hole) return hole.dataset.stroke;
  const paths = Array.from(working.children).reverse();
  const ink = paths.find(path =>
    (path.classList.contains('working-fill') && path.isPointInFill(point)) ||
    ((path.classList.contains('working-line') || path.classList.contains('ink-edge')) && path.isPointInStroke(point)));
  if (ink) return ink.dataset.stroke;
  const {a, b} = drawing.getScreenCTM();
  const stylusOrTouch = pointerType === 'pen' || pointerType === 'touch';
  const margin = (stylusOrTouch ? 15 : 5) / Math.hypot(a, b);
  return paths.find(path => {
    if (!path.classList.contains('working-line') || state.strokes[Number(path.dataset.stroke)]?.closed) return false;
    const width = path.getAttribute('stroke-width');
    // Let SVG test the extra reach in every direction, including at diagonal ends.
    path.setAttribute('stroke-width', String(Number(width) + 2 * margin));
    try { return path.isPointInStroke(point); }
    finally { path.setAttribute('stroke-width', width); }
  })?.dataset.stroke;
}

function eraseAt(point, pointerType) {
  const target = eraseTarget(point, pointerType);
  if (target === undefined) {
    status('Der er ikke noget at slette her.');
    return;
  }
  const draft = target === 'draft';
  const index = Number(target);
  const next = draft ? {...state, draft: []} : {...state, strokes: state.strokes.filter((_, position) => position !== index)};
  if (draft || !state.strokes[index].cutout) {
    if (!next.draft.length && !next.strokes.some(stroke => !stroke.cutout)) {
      next.strokes = [];
    } else {
      const kept = new Set(appliedPaperCutouts(paperStrokes(next)));
      const orphaned = new Set(appliedPaperCutouts(paperStrokes(state)).filter(stroke => !kept.has(stroke)));
      next.strokes = next.strokes.filter(stroke => !orphaned.has(stroke));
    }
  }
  status();
  commit(next);
}

function editPaths() {
  const paths = state.strokes.flatMap((stroke, index) => stroke.editable ? [{points: stroke.points, index}] : []);
  if (state.draft.length) paths.push({points: state.draft, index: -1});
  return paths;
}

function drawVertices() {
  const visible = mode === 'points' ? editPaths() : [];
  const existing = new Map([...nodes.children].map(node => [node.dataset.id, node]));
  const matrix = drawing.getScreenCTM();
  const screenScale = matrix ? Math.hypot(matrix.a, matrix.b) || 1 : 1;
  const hitSize = 22 / screenScale;
  const visualSize = 6 / screenScale;
  for (const path of visible) for (const [index, point] of path.points.entries()) {
    const key = `${path.index}:${index}`;
    let node = existing.get(key);
    if (!node) {
      node = svgElement('g');
      node.dataset.id = key;
      node.dataset.path = path.index;
      node.dataset.vertex = index;
      node.setAttribute('tabindex', '0');
      node.setAttribute('role', 'button');
      const hit = svgElement('circle');
      hit.setAttribute('class', 'hit-area');
      const handle = svgElement('circle');
      handle.setAttribute('class', 'handle');
      node.append(hit, handle);
      nodes.append(node);
    }
    existing.delete(key);
    const first = path.index === -1 && index === 0;
    node.setAttribute('class', first ? 'vertex is-start' : 'vertex');
    node.classList.toggle('is-dragging', interaction?.type === 'vertex' && interaction.path === path.index && interaction.vertex === index);
    node.setAttribute('aria-label', first && state.draft.length >= 3 ? 'Første punkt. Luk figur med Enter' : `Punkt ${index + 1}. Flyt med piletaster`);
    node.setAttribute('transform', `translate(${point.join(' ')})`);
    node.firstElementChild.setAttribute('r', hitSize);
    node.lastElementChild.setAttribute('r', visualSize);
  }
  for (const node of existing.values()) node.remove();
}

function drawControls() {
  const aquarium = activityMode === 'akvarium';
  const active = hasInk(state);
  const ready = Boolean(model?.bounds && !geometryFailed);
  const looseParts = aquarium && ready && model.components > 1;
  $('restore').hidden = !recovery || active;
  $('new').hidden = !active;
  $('undo').disabled = !history.length || Boolean(interaction);
  $('hole').disabled = !canUseHole();
  $('print').disabled = !canDraw() || !ready || pendingModel || looseParts || Boolean(interaction);
  $('finish-tools').hidden = mode !== 'points' || !state.draft.length;
  $('finish-open').disabled = state.draft.length < 2;
  $('finish-closed').disabled = state.draft.length < 3;
  $('measure-readout').hidden = aquarium || !ready || !active;
  $('measure-readout').textContent = ready && !aquarium ? dimensions(model.bounds) : '';
  $('rotate-tools').hidden = !ready || !view;
  $('height-tools').hidden = aquarium || !ready;
  measures.hidden = aquarium;
  $('preview-footer').hidden = !ready || !active;
  const size = longest(model?.bounds);
  $('smaller').disabled = pendingModel || Boolean(interaction) || (aquarium ? state.fishLengthCm <= fishMinCm : size <= Number($('size').min) + .01);
  $('larger').disabled = pendingModel || Boolean(interaction) || (aquarium ? state.fishLengthCm >= fishMaxCm : size >= Number($('size').max) - .01);
  const fishLength = `${state.fishLengthCm} cm`;
  if (aquarium && $('fish-length').value !== fishLength) $('fish-length').value = fishLength;
  $('preview-scale').textContent = aquarium ? '1 cm' : '10 mm';
  $('preview-empty').hidden = ready || active || Boolean(interaction);
  $('preview').setAttribute('aria-hidden', String(!ready || !view));
  const note = engineFailed ? '3D kunne ikke åbne. Prøv at genindlæse fanen.' : geometryFailed ?
    '3D kunne ikke laves af tegningen. Prøv Fortryd eller tegn videre.' : looseParts && !pendingModel ?
      'Forbind delene, så fisken hænger sammen.' : viewFailed ?
      '3D-visningen kan ikke vises på denne computer.' : '';
  $('preview-note').textContent = note;
  $('preview-note').hidden = !note;
}

function updateDrawing() {
  if (mode === 'hole' && !hasInk(state)) {
    mode = 'pen';
    syncTool();
  }
  pendingModel = Boolean(engine);
  drawSheet();
  drawVertices();
  drawControls();
  if (!pendingModel || modelFrame) return;
  modelFrame = requestAnimationFrame(rebuildModel);
}

function rebuildModel() {
  modelFrame = 0;
  try {
    model = buildModel();
    geometryFailed = false;
  } catch {
    model = null;
    geometryFailed = true;
  }
  pendingModel = false;
  if (view) {
    try { view.setModel(model); }
    catch {
      view.dispose();
      view = null;
      viewFailed = true;
    }
  }
  drawMeasures(document.activeElement === $('size') ? 'size' : undefined);
  drawControls();
}

function buildModel(sizeMm) {
  if (!canDraw()) return null;
  const strokes = currentStrokes();
  if (activityMode === 'akvarium') {
    return buildFishModel(strokes, state.fishLengthCm * 10, !interaction);
  }
  return engine.buildModel({strokes, lineWidthMm, minLineWidthMm, scale: state.scale, sizeMm, depthMm: state.depth});
}

function buildFishModel(strokes, sizeMm, suspension = true) {
  return engine.buildModel({strokes, lineWidthMm, minLineWidthMm, sizeMm, depthMm: fishDepthMm, sizeBy: 'diameter', suspension});
}

function unsafeFishHole(strokes, candidate) {
  const first = candidate ?? appliedPaperCutouts(strokes)[0];
  if (!first) return null;
  const retry = {stroke: first, message: 'Tegn hullet igen med god plads til kanten.'};
  let scale;
  try { ({scale} = buildFishModel(strokes, fishMinCm * 10)); }
  catch { return retry; }
  if (!(scale > 0)) return retry;
  // Keep every remaining opening printable even when the pupil chooses 2 cm.
  const options = {lineWidthMm, only: candidate, minWall: fishMinWallMm / scale, minOpening: fishMinHoleMm / scale};
  const stroke = engine.unsafeVisibleCutout(strokes, options);
  if (!stroke) return null;
  const tooSmall = engine.unsafeVisibleCutout(strokes, {...options, only: stroke, minWall: 0});
  if (candidate) {
    const message = tooSmall ? 'Tegn hullet lidt større, så det kan printes.' : 'Placér hullet længere fra kanten og andre huller.';
    return {stroke, message, fitOptions: tooSmall ? options : null};
  }
  const reason = tooSmall ? 'Hullet er blevet for lille til print.' : 'Hullet ligger for tæt på kanten eller et andet hul.';
  const message = `${reason} Fortryd ændringen, eller slet hullet og lav det igen.`;
  return {stroke, message};
}

function setMode(next) {
  if (!canDraw() || interaction || mode === next) return;
  if (next === 'hole' && !canUseHole()) return;
  clearRejectedHole();
  if (next === 'pen' && state.draft.length) finish(false, true);
  if (mode === 'hole' || next === 'hole' || mode === 'erase' || next === 'erase') status();
  mode = next;
  syncTool();
  drawVertices();
  drawControls();
}

function syncTool() {
  $('pen').setAttribute('aria-pressed', String(mode === 'pen'));
  $('points').setAttribute('aria-pressed', String(mode === 'points'));
  $('hole').setAttribute('aria-pressed', String(mode === 'hole'));
  $('erase').setAttribute('aria-pressed', String(mode === 'erase'));
  $('hole-instruction').hidden = mode !== 'hole';
  $('erase-instruction').hidden = mode !== 'erase';
  drawing.dataset.tool = mode;
  if (mode === 'hole') drawing.setAttribute('aria-describedby', 'hole-instruction');
  else if (mode === 'erase') drawing.setAttribute('aria-describedby', 'erase-instruction');
  else drawing.removeAttribute('aria-describedby');
}

function canUseHole() {
  return !pendingModel && !geometryFailed && Boolean(model?.bounds && engine?.canCutHole && engine?.appliedCutouts);
}

function cutHole(stroke, round = false) {
  clearRejectedHole();
  const strokes = currentStrokes();
  if (!engine.canCutHole(strokes, stroke, {lineWidthMm})) {
    const message = round ? 'Tryk et sted med plads til hele hullet.' : 'Tegn hele hullet inde i figuren uden at krydse stregen.';
    rejectHole(stroke, message);
    return;
  }
  let failed = activityMode === 'akvarium' && unsafeFishHole([...strokes, stroke], stroke);
  let adjusted = false;
  if (!round && failed?.fitOptions) {
    const fitted = engine.fitSmallCutout(strokes, stroke, failed.fitOptions);
    if (fitted && !unsafeFishHole([...strokes, fitted], fitted)) {
      adjusted = fitted !== stroke;
      stroke = fitted;
      failed = null;
    }
  }
  if (failed) {
    rejectHole(failed.stroke, failed.message);
    return;
  }
  status(adjusted ? 'Hullet er gjort større, så det kan printes.' : '');
  commit({...state, strokes: [...state.strokes, stroke]});
}

function cutRoundHole([x, y]) {
  if (!canUseHole() || !permitPoints(state.strokes, 24)) {
    drawHoleTrace();
    return;
  }
  const radius = activityMode === 'akvarium' ?
    Math.max(7, (fishMinHoleMm / 2 + .15) / (model.scale * fishMinCm / state.fishLengthCm)) : 7;
  const points = Array.from({length: 24}, (_, index) => {
    const angle = index * Math.PI / 12;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  });
  cutHole({points, closed: true, cutout: true}, true);
}

function finish(closed, allowDot = false) {
  if (!canDraw()) return;
  if (state.draft.length < (closed ? 3 : allowDot ? 1 : 2)) return;
  if (closed && !state.draft.slice(2).some(point => nonCollinear(state.draft[0], state.draft[1], point))) {
    status('Flyt et punkt væk fra stregen, så figuren kan lukkes.');
    return;
  }
  status();
  commit({...state, draft: [], strokes: [...state.strokes, {points: state.draft, closed, editable: true}]});
}

function nonCollinear([ax, ay], [bx, by], [cx, cy]) {
  return Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) > .1;
}

function placePoint(point) {
  if (state.draft.some(existing => distance(existing, point) < .5)) return;
  if (!permitPoints(state.strokes, 1)) return;
  status();
  commit({...state, draft: [...state.draft, point]});
}

function movePoint(value, path, vertex, point) {
  const change = points => points.map((existing, index) => index === vertex ? point : existing);
  if (path === -1) return {...value, draft: change(value.draft)};
  return {...value, strokes: value.strokes.map((stroke, index) => index === path ? {...stroke, points: change(stroke.points)} : stroke)};
}

function fromPointer(event) {
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(drawing.getScreenCTM().inverse());
  return [point.x, point.y];
}

function onSheet(event) {
  if (!canDraw() || interaction || event.button !== 0 || !event.isPrimary) return;
  const point = fromPointer(event);
  const node = event.target.closest('.vertex');
  if (!node && distance(point, within(point)) > .02) return;
  const seed = {id: event.pointerId, start: point, client: [event.clientX, event.clientY], before: state};
  if (node && mode === 'points') {
    const path = Number(node.dataset.path), vertex = Number(node.dataset.vertex);
    interaction = {...seed, type: 'vertex', path, vertex, original: (path === -1 ? state.draft : state.strokes[path].points)[vertex]};
  } else if (mode === 'points') {
    interaction = {...seed, type: 'point'};
  } else if (mode === 'erase') {
    interaction = {...seed, type: 'erase'};
  } else {
    if (mode === 'hole' && !canUseHole()) return;
    if (!permitPoints(state.strokes, 1)) return;
    const stroke = {points: [within(point)], closed: false};
    if (mode === 'hole') stroke.cutout = true;
    interaction = {...seed, type: 'ink', stroke, limit: maximumPoints - countPoints(state)};
  }
  clearRejectedHole();
  event.preventDefault();
  drawing.setPointerCapture(event.pointerId);
  if (interaction.stroke?.cutout) { status(); drawHoleTrace(); drawControls(); }
  else if (interaction.type === 'ink') updateDrawing();
  else if (interaction.type === 'vertex') drawVertices();
  else if (interaction.type === 'erase') drawControls();
}

function followPointer(event) {
  if (!interaction || event.pointerId !== interaction.id) return;
  if (interaction.type === 'erase') {
    interaction.moved ||= distance(interaction.client, [event.clientX, event.clientY]) >= 12;
    return;
  }
  if (interaction.type === 'ink') {
    const points = interaction.stroke.points;
    const events = event.getCoalescedEvents?.();
    const tapSlop = event.pointerType === 'mouse' ? 4 : 12;
    let changed = false;
    for (const sample of events?.length ? events : [event]) {
      if (interaction.stroke.cutout) interaction.moved ||= distance(interaction.client, [sample.clientX, sample.clientY]) >= tapSlop;
      if (points.length >= interaction.limit) break;
      const point = within(fromPointer(sample));
      if (distance(points.at(-1), point) < .75) continue;
      points.push(point);
      changed = true;
    }
    if (changed && interaction.stroke.cutout) {
      const closing = interaction.moved && points.length < interaction.limit && closeFreehand(interaction.stroke, event);
      interaction.closingCutout = closing?.closed ? closing : null;
      drawHoleTrace();
    } else if (changed) updateDrawing();
  } else if (interaction.type === 'vertex') {
    if (!interaction.moved && distance(interaction.client, [event.clientX, event.clientY]) < 4) return;
    interaction.moved = true;
    const point = within(fromPointer(event).map((value, axis) => value + interaction.original[axis] - interaction.start[axis]));
    state = movePoint(interaction.before, interaction.path, interaction.vertex, point);
    updateDrawing();
  }
}

function sampleAlongStroke(points, index, step, remaining) {
  let current = points[index];
  for (let nextIndex = index + step; nextIndex >= 0 && nextIndex < points.length; nextIndex += step) {
    const next = points[nextIndex];
    const segment = distance(current, next);
    if (segment >= remaining) {
      return current.map((value, axis) => value + (next[axis] - value) * remaining / segment);
    }
    remaining -= segment;
    current = next;
  }
  return current;
}

function canBridgeCutoutGap(points) {
  const start = points[0], end = points.at(-1);
  const gap = distance(start, end);
  const length = points.reduce((sum, point, index) => index ? sum + distance(points[index - 1], point) : sum, 0);
  if (gap > .42 * length) return false;

  // Both ends must lead into the proposed connection, unlike an open U.
  // Interpolate along each end so sparse touch samples use the same distance.
  const sampleDistance = .08 * length;
  const outgoing = sampleAlongStroke(points, 0, 1, sampleDistance);
  const incoming = sampleAlongStroke(points, points.length - 1, -1, sampleDistance);
  const [gapX, gapY] = [start[0] - end[0], start[1] - end[1]];
  const pointsIntoGap = ([fromX, fromY], [toX, toY]) => {
    const [dx, dy] = [toX - fromX, toY - fromY];
    return dx * gapX + dy * gapY > .2 * gap * Math.hypot(dx, dy);
  };
  return pointsIntoGap(start, outgoing) && pointsIntoGap(incoming, end);
}

function closeFreehand(stroke, event) {
  const {points} = stroke;
  if (points.length < 3) return stroke;
  const {a, b} = drawing.getScreenCTM();
  const screenScale = Math.hypot(a, b);
  const stylusOrTouch = event.pointerType === 'pen' || event.pointerType === 'touch';
  const snap = ((stylusOrTouch ? 22 : 16) + (stroke.cutout ? 6 : 0)) / screenScale;
  const start = points[0];
  const release = fromPointer(event);
  const nearRelease = distance(start, release) <= snap && distance(start, points.at(-1)) <= snap;

  // A small overlap after touching the start is still a loop. Keep the join
  // only when the pen has travelled a short distance since that return.
  const join = Math.min(snap, lineWidthMm);
  const overlap = (stylusOrTouch ? 44 : 34) / screenScale;
  let end = points.length - 1, nearest = join, travelled = distance(release, points[end]);
  for (let index = end; index >= 2 && travelled <= overlap; index--) {
    const gap = distance(start, points[index]);
    if (gap < nearest) { nearest = gap; end = index; }
    travelled += distance(points[index], points[index - 1]);
  }
  if (!nearRelease && nearest === join && !(stroke.cutout && canBridgeCutoutGap(points))) return stroke;
  // Skip the samples around the join so a line overlapping itself can cut.
  while (end > 0 && distance(start, points[end]) <= join) end--;
  if (end < 2) return stroke;

  // A larger curve traced back over itself can still reach the start. Its
  // signed area, like a nearly straight stroke's, is too small to fill.
  let twiceArea = 0, reach = 0;
  const [ox, oy] = start;
  for (let index = 1; index <= end; index++) {
    const [ax, ay] = points[index - 1], [bx, by] = points[index];
    twiceArea += (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);
    reach = Math.max(reach, distance(start, points[index]));
  }
  if (Math.abs(twiceArea) <= 2 * lineWidthMm * reach) return stroke;
  const closed = {points: points.slice(0, end + 1), closed: true};
  return stroke.cutout ? {...closed, cutout: true} : {...closed, inkEdge: true};
}

function stopPointer(event) {
  if (!interaction || event.pointerId !== interaction.id) return;
  followPointer(event);
  const completed = interaction;
  interaction = null;
  if (completed.type === 'point') {
    if (distance(completed.client, [event.clientX, event.clientY]) < 12) placePoint(within(fromPointer(event)));
  } else if (completed.type === 'erase') {
    if (!completed.moved) eraseAt(within(fromPointer(event)), event.pointerType);
    drawControls();
    return;
  } else if (completed.type === 'vertex') {
    if (completed.moved) commit(state, completed.before);
    else if (completed.path === -1 && completed.vertex === 0 && state.draft.length >= 3) finish(true);
  } else {
    const {points} = completed.stroke;
    const full = points.length >= completed.limit;
    const stroke = full ? completed.stroke : closeFreehand(completed.stroke, event);
    if (stroke.cutout) {
      if (stroke.closed) cutHole(stroke);
      else if (!completed.moved) cutRoundHole(within(completed.start));
      else rejectHole(stroke, full ? fullPaperMessage : 'Tegn lidt længere rundt om hullet.');
      drawControls();
      return;
    }
    status(full ? fullPaperMessage : '');
    commit({...state, strokes: [...state.strokes, stroke.closed ? stroke : {...stroke, joinsFill: true}]});
  }
  updateDrawing();
}

function cancelPointer(event) {
  if (!interaction || event.pointerId !== interaction.id) return;
  const cutting = interaction.stroke?.cutout;
  state = interaction.before;
  interaction = null;
  if (cutting) { drawHoleTrace(); drawControls(); }
  else updateDrawing();
}

function withMeasure(field, raw) {
  if (activityMode !== 'fri') return state;
  const value = measure(field, raw);
  if (field === 'depth') return value === state.depth ? state : {...state, depth: value};
  if (!model?.bounds || Math.abs(value - longest(model.bounds)) < .005) return state;
  try {
    const sized = buildModel(value);
    return {...state, scale: sized.scale};
  } catch {
    status('Prøv en anden størrelse.');
    return state;
  }
}

function nudgeLength(direction) {
  if (activityMode === 'akvarium') {
    const fishLengthCm = clamp(state.fishLengthCm + direction, fishMinCm, fishMaxCm);
    if (fishLengthCm !== state.fishLengthCm) commit({...state, fishLengthCm});
  } else {
    commit(withMeasure('size', longest(model?.bounds) * (1.2 ** direction)));
  }
}

function drawMeasures(except) {
  const size = longest(model?.bounds);
  if (except !== 'size') $('size').value = size ? String(Math.round(size * 10) / 10) : '';
  if (except !== 'depth') $('depth').value = String(state.depth);
  if (except !== 'height-grip') $('height-grip').value = state.depth;
  $('height-grip').setAttribute('aria-valuetext', `${state.depth} millimeter`);
  $('raise').disabled = state.depth >= Number($('depth').max);
  $('lower').disabled = state.depth <= Number($('depth').min);
}

function bindMeasure(id, field) {
  const input = $(id);
  const setting = field === 'size' ? 'scale' : 'depth';
  let before = null;
  let edited = false;
  input.addEventListener('input', () => {
    if (activityMode !== 'fri') return;
    edited = true;
    const raw = input.valueAsNumber;
    if (!Number.isFinite(raw) || raw < Number(input.min) || raw > Number(input.max)) return;
    const next = withMeasure(field, raw);
    if (next === state) return;
    before ??= state[setting];
    state = next;
    saveDrawing();
    updateDrawing();
  });
  const finishChange = () => {
    if (!edited || activityMode !== 'fri') return;
    const raw = input.valueAsNumber;
    if (Number.isFinite(raw) && (raw < Number(input.min) || raw > Number(input.max))) {
      input.value = String(measure(field, raw));
      before ??= state[setting];
      state = withMeasure(field, raw);
      saveDrawing();
      updateDrawing();
    }
    if (before !== null && before !== state[setting]) remember({...state, [setting]: before});
    before = null;
    edited = false;
    if (!pendingModel) drawMeasures();
    drawControls();
  };
  input.addEventListener('change', finishChange);
  input.addEventListener('blur', finishChange);
}

function dimensions(bounds) {
  if (activityMode === 'akvarium') return `Længste mål ${number.format(bounds.diameter / 10)} cm`;
  return `${number.format(bounds.width)} × ${number.format(bounds.height)} × ${number.format(bounds.depth)} mm`;
}

async function chooseSVG() {
  const selected = $('file').files[0];
  $('file').value = '';
  if (!selected || activityMode !== 'fri') return;
  if (selected.size > 2_000_000) {
    status('Filen fylder for meget. Vælg en mindre SVG-fil.');
    return;
  }
  const generation = ++importGeneration;
  try {
    if (!engine) status('Åbner tegningen …');
    await engineReady;
    if (generation !== importGeneration) return;
    if (!engine) {
      status('SVG kunne ikke åbnes. Prøv at genindlæse fanen.');
      return;
    }
    const content = await selected.text();
    if (generation !== importGeneration) return;
    const {strokes, warnings} = engine.importSVG(content, {widthMm, heightMm});
    if (!strokes.length) {
      status('Filen har ingen figurer, vi kan åbne. Prøv en anden SVG-fil.');
      return;
    }
    const merged = [...state.strokes, ...strokes];
    if (!permitPoints(merged)) return;
    commit({...state, strokes: merged});
    status(warnings.length ? 'SVG åbnet. Nogle dele af filen kunne ikke komme med.' : 'SVG åbnet.');
  } catch {
    if (generation === importGeneration) status('Filen kunne ikke åbnes. Prøv en anden SVG-fil.');
  }
}

function setPrintView(title, message, options = {}) {
  const {send, sendDisabled = false, cancel = 'Tegn videre', measure: actualSize = ''} = options;
  $('print-title').textContent = title;
  $('print-message').textContent = message;
  $('print-measure').textContent = actualSize;
  $('print-measure').hidden = !actualSize;
  $('print-cancel').textContent = cancel;
  $('print-cancel').disabled = sending;
  $('download').hidden = !canDownload();
  $('download').disabled = sending;
  $('send').hidden = !send;
  $('send').textContent = send ?? '';
  $('send').disabled = sending || sendDisabled;
}

function canDownload() {
  return activityMode !== 'akvarium' || !printApi?.canSubmitPrint();
}

function startPrint() {
  if (!canDraw() || $('print').disabled || printDialog.open) return;
  try {
    if (activityMode === 'akvarium' && state.strokes.some(stroke => stroke.cutout)) {
      const failed = unsafeFishHole(currentStrokes());
      if (failed) {
        rejectHole(failed.stroke, failed.message);
        return;
      }
    }
    const sendable = !model.componentBounds.some(bounds => longest(bounds) < minPrintPieceMm - .01);
    submission = {stl: engine.exportSTL(model), actualSize: dimensions(model.bounds), sendable, activity: activityMode};
  } catch {
    status('Tegningen kunne ikke gøres klar til print. Prøv Fortryd eller tegn videre.');
    return;
  }
  const parts = model.components > 1 ? ' Tegningen består af flere løse dele.' : '';
  const guidance = 'En del er meget lille. Gør tegningen større, eller få hjælp til at printe den.';
  const preview = $('print-preview');
  try {
    const picture = view?.snapshot?.();
    preview.hidden = !picture;
    if (picture) preview.src = picture;
  } catch { preview.hidden = true; }
  if (printApi?.canSubmitPrint()) {
    const message = submission.sendable ? `Vil du sende tegningen til skolens printkø?${parts}` : guidance;
    setPrintView(submission.sendable ? 'Send til print?' : 'En del er meget lille', message,
      {send: 'Ja, send', sendDisabled: !submission.sendable, measure: submission.actualSize});
  } else {
    const message = submission.sendable ? `Hent din printfil. En voksen kan hjælpe med at printe den.${parts}` : guidance;
    setPrintView('Hent din tegning', message, {measure: submission.actualSize});
  }
  printDialog.showModal();
  $('print-cancel').focus();
}

async function confirmActivity(job) {
  if (policyRequest) await policyRequest;
  if (job !== submission) return false;
  await refreshActivity();
  return job === submission && job.activity === activityMode && printDialog.open;
}

async function download() {
  const job = submission;
  if (!job || sending || !canDownload() || !await confirmActivity(job) || sending || job !== submission || !canDownload()) return;
  submission = null;
  const url = URL.createObjectURL(new Blob([job.stl], {type: 'model/stl'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = printName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status('Din printfil er hentet.');
  printDialog.close();
}

async function getPrintRecord(stl) {
  const hash = await crypto.subtle.digest('SHA-256', stl);
  const signature = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return printRecords.find(record => record.signature === signature) ?? {signature, id: crypto.randomUUID()};
}

async function send() {
  if (!submission?.sendable || sending || !printApi?.canSubmitPrint()) return;
  const job = submission;
  sending = true;
  setPrintView('Sender tegningen …', 'Vent på svar fra printværkstedet.', {cancel: 'Vent …'});
  $('print-title').focus();
  try {
    if (!await confirmActivity(job)) return;
    job.record ??= await getPrintRecord(job.stl);
    if (job !== submission) return;
    const record = job.record;
    const cached = Boolean(record.result);
    savePrintRecord(record);
    const result = record.result ?? await printApi.submitPrint({stl: job.stl, filename: printName, requestId: record.id, activity: job.activity});
    savePrintRecord(record, result);
    if (job !== submission) return;
    sending = false;
    if (result.state === 'waiting') {
      setPrintView('Printet venter på forbindelse', 'Tegningen er gemt på computeren. Den bliver sendt, når forbindelsen er tilbage.');
    } else {
      const receipt = result.id.slice(0, 8).toUpperCase();
      setPrintView(cached ? 'Tegningen er allerede i printkøen' : 'Tegningen er modtaget',
        `Afleveringsnummer ${receipt}. Vis nummeret til en voksen, hvis I skal finde printet.`);
    }
  } catch (error) {
    if (job !== submission) return;
    sending = false;
    if (error.code === 'closed') {
      await refreshActivity();
      if (job !== submission) return;
      setPrintView('Printværkstedet er lukket', canDownload() ?
        'Tegningen er stadig åben. Hent din printfil, eller spørg en voksen.' : 'Tegningen er stadig åben. Spørg en voksen.');
    } else if (error.code === 'rejected' || error.code === 'invalid' || error.code === 'unavailable') {
      setPrintView('Tegningen blev ikke sendt', canDownload() ? 'Hent din printfil, eller spørg en voksen.' : 'Spørg en voksen.');
    } else {
      setPrintView('Printværkstedet svarede ikke', 'Prøv igen for at få svar på samme aflevering.', {send: 'Prøv igen'});
    }
  }
  $('print-title').focus();
}

function freshPaper({keepUndo = false} = {}) {
  importGeneration++;
  interaction = null;
  rejectedHole = null;
  if (keepUndo) remember(state);
  else history = [];
  state = blank();
  recovery = null;
  saveDrawing();
  setMode('pen');
  measures.open = false;
  keyPoint = [widthMm / 2, heightMm / 2];
  drawKeyPoint();
  model = null;
  view?.setModel(null);
  view?.reset();
  status();
  updateDrawing();
}

function drawKeyPoint() {
  $('crosshair').setAttribute('cx', keyPoint[0]);
  $('crosshair').setAttribute('cy', keyPoint[1]);
}

window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  document.activeElement?.blur();
  sending = false;
  submission = null;
  newDrawingActivity = null;
  if (printDialog.open) printDialog.close();
  if (newDialog.open) newDialog.close('stay');
  drawingEntry = prepareDrawingEntry();
  freshPaper();
  setActivity('henter');
  activities.clear();
  policyGeneration++;
  policyRequest = null;
  refreshActivity();
});

$('pen').addEventListener('click', () => setMode('pen'));
$('hole').addEventListener('click', () => setMode('hole'));
$('erase').addEventListener('click', () => setMode('erase'));
$('points').addEventListener('click', () => setMode('points'));
$('undo').addEventListener('click', undo);
$('open').addEventListener('click', () => { if (activityMode === 'fri') $('file').click(); });
$('file').addEventListener('change', chooseSVG);
$('finish-open').addEventListener('click', () => { finish(false); drawing.focus({preventScroll: true}); });
$('finish-closed').addEventListener('click', () => { finish(true); drawing.focus({preventScroll: true}); });
$('new').addEventListener('click', () => {
  if (!canDraw()) return;
  newDrawingActivity = activityMode;
  newDialog.returnValue = '';
  newDialog.showModal();
});
newDialog.addEventListener('close', () => {
  if (newDialog.open) return;
  const startNew = newDrawingActivity === activityMode && newDialog.returnValue === 'new';
  newDrawingActivity = null;
  if (!startNew) return;
  freshPaper({keepUndo: true});
  drawing.focus({preventScroll: true});
});
$('restore').addEventListener('click', () => {
  if (!canDraw() || !recovery || hasInk(state)) return;
  state = recovery;
  recovery = null;
  history = [];
  saveDrawing();
  setMode(state.draft.length ? 'points' : 'pen');
  drawMeasures();
  updateDrawing();
  drawing.focus({preventScroll: true});
});

drawing.addEventListener('pointerdown', onSheet);
drawing.addEventListener('pointermove', followPointer);
drawing.addEventListener('pointerup', stopPointer);
drawing.addEventListener('pointercancel', cancelPointer);
drawing.addEventListener('lostpointercapture', cancelPointer);
new ResizeObserver(drawVertices).observe(drawing);

const arrows = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
drawing.addEventListener('keydown', event => {
  if (!canDraw() || interaction) return;
  const node = event.target.closest('.vertex');
  const direction = Object.hasOwn(arrows, event.key) ? arrows[event.key] : null;
  const activate = event.key === 'Enter' || event.key === ' ' || (mode === 'erase' && event.key === 'Delete');
  if (!direction && !activate) return;
  event.preventDefault();
  if (node) {
    const path = Number(node.dataset.path), vertex = Number(node.dataset.vertex);
    if (direction) {
      const original = (path === -1 ? state.draft : state.strokes[path].points)[vertex];
      const point = within(original.map((value, axis) => value + direction[axis] * (event.shiftKey ? 10 : 2)));
      if (distance(point, original)) commit(movePoint(state, path, vertex, point));
    } else if (path === -1 && vertex === 0) {
      finish(true);
      drawing.focus({preventScroll: true});
    }
  } else if (direction) {
    keyPoint = within(keyPoint.map((value, axis) => value + direction[axis] * (event.shiftKey ? 16 : 5)));
    drawKeyPoint();
  } else if (mode === 'points') {
    placePoint(keyPoint);
  } else if (mode === 'hole') {
    cutRoundHole(keyPoint);
  } else if (mode === 'erase') {
    if (!event.repeat) eraseAt(keyPoint);
  } else if (permitPoints(state.strokes, 1)) {
    commit({...state, strokes: [...state.strokes, {points: [keyPoint], closed: false}]});
  }
});
document.addEventListener('keydown', event => {
  if ((!event.ctrlKey && !event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z' || event.target.matches?.('input, textarea')) return;
  event.preventDefault();
  undo();
});

bindMeasure('size', 'size');
bindMeasure('depth', 'depth');
bindMeasure('height-grip', 'depth');
$('smaller').addEventListener('click', () => nudgeLength(-1));
$('larger').addEventListener('click', () => nudgeLength(1));
$('raise').addEventListener('click', () => commit(withMeasure('depth', state.depth + 1)));
$('lower').addEventListener('click', () => commit(withMeasure('depth', state.depth - 1)));
$('rotate-left').addEventListener('click', () => view?.rotate(-46, 0));
$('rotate-right').addEventListener('click', () => view?.rotate(46, 0));
$('reset-view').addEventListener('click', () => view?.reset());
$('print').addEventListener('click', startPrint);
$('download').addEventListener('click', download);
$('send').addEventListener('click', send);
$('print-cancel').addEventListener('click', () => { if (!sending) printDialog.close(); });
printDialog.addEventListener('cancel', event => { if (sending) event.preventDefault(); });
printDialog.addEventListener('close', () => {
  if (printDialog.open) return;
  submission = null;
  $('print-preview').hidden = true;
  $('print-preview').removeAttribute('src');
});
measures.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !measures.open) return;
  measures.open = false;
  measures.querySelector('summary').focus();
});

refreshActivity();
setInterval(refreshActivity, 4000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshActivity(); });
window.addEventListener('focus', refreshActivity);
import('./print.js').then(api => { printApi = api; }).catch(() => { /* STL still works without the queue adapter. */ });
const engineReady = import('./vendor/tegnprint-engine.js').then(api => {
  engine = api;
  try { view = engine.createPreview($('preview')); }
  catch { viewFailed = true; }
  updateDrawing();
}).catch(() => { engineFailed = true; drawControls(); });

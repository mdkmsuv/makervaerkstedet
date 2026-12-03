import {drawMeshPreview} from './mesh-preview.js';
import {sketchArc} from './sketch-arc.js';
import {FREEHAND_STROKE_LIMIT, FREEHAND_TOTAL_SAMPLES, freehandOutline, setupFreehandStroke, simplifyFreehand} from './sketch-freehand.js';
import {changeSketchSegment, moveSketchHandle, sketchHandles, sketchIsClosed, sketchOutline, sketchSegments} from './sketch-points.js';
import {freehandTraces, restoreSketchVertices, SKETCH_BOUNDS, SKETCH_POINT_LIMIT} from './sketch-project.js';

const [radiusLimit, heightLimit] = SKETCH_BOUNDS;
const pointLimit = SKETCH_POINT_LIMIT;
const pointBounds = SKETCH_BOUNDS;
const moveMessages = {
  bounds:'Flyt punktet inden for gitteret.',
  'same-point':'Der er allerede et punkt her. Vælg et nyt sted.',
  straight:'Buen skal gå gennem tre punkter. Flyt punktet væk fra den lige linje.',
  outside:'Buen går uden for gitteret. Prøv en anden placering.',
  capacity:'Fortryd et punkt for at gøre plads til lukkebuen.',
};
const svgNamespace = 'http://www.w3.org/2000/svg';
const formatSize = new Intl.NumberFormat('da', {maximumFractionDigits: 2});
const pathFor = points => points.length ? 'M' + points.map(([x, y]) => `${x} ${heightLimit - y}`).join('L') : '';

export function setupShapeSketch({worker, canOpen, onPlace, focusModel, sketchGuide}) {
  const control = name => document.getElementById(`revolve-${name}`);
  const dialog = control('dialog');
  const board = control('board');
  const radiusField = control('radius');
  const heightField = control('height');
  const angleField = control('angle');
  const depthField = control('depth');
  const widthField = control('stroke-width');
  const strokeStyle = control('style-stroke');
  const undo = control('undo');
  const drawingLine = control('line');
  const brush = control('brush');
  const freehandDraft = control('freehand-draft');
  const freehandPicks = control('freehand-picks');
  const freehandSelection = control('freehand-selection');
  const freehandSelect = control('freehand-select');
  const freehandChoice = control('freehand-choice');
  const freehandRemove = control('freehand-remove');
  const place = control('place');
  const status = control('status');
  const dots = control('points');
  const canvas = control('preview-canvas');
  const previewMessage = control('preview-message');
  const previewSize = control('preview-size');
  const toolHint = control('tool-hint');
  const toolButtons = {line:control('tool-line'), arc:control('tool-arc'), edit:control('tool-edit'), freehand:control('tool-freehand')};
  const editPicker = control('edit-point');
  const segmentLayer = control('segments');
  const changeSegmentButton = control('change-segment');
  const guideMark = control('guide-point');
  const ghost = control('ghost');
  let vertices = [];
  const pointHistory = [];
  let selectedPart = '';
  let pointDrag = null;
  let freehand = [];
  const freehandHistory = [];
  let selectingStroke = false;
  let selectedStroke = null;
  let editing = null;
  let practice = null;
  let drawingFreehand = false;
  let tool = 'line';
  let via = null;
  let turning = true;
  let serial = 0;
  let previewTimer;
  let previewMesh = null;
  let workerFailed = false;

  const isClosed = () => sketchIsClosed(vertices);
  const drawingAsStroke = () => tool === 'freehand' && strokeStyle.checked;
  const placeLabel = () => editing ? 'Opdater figur' : 'Sæt på pladen';
  const freehandUndoLabel = () => freehandHistory.at(-1)?.action === 'remove' ? 'Fortryd fjernelse'
    : freehand.length > 1 ? 'Fortryd sidste streg' : 'Fortryd streg';
  function rememberFreehand(action, index = null) {
    freehandHistory.push({action, index, strokes:freehand});
    if (freehandHistory.length > 64) freehandHistory.shift();
  }
  function makeFreehand(trace) {
    const line = simplifyFreehand(trace);
    return line.length ? {trace, line, outline:freehandOutline(trace)} : null;
  }
  function sketchSettings() {
    if (tool === 'freehand') {
      const traces = freehand.map(ink => ink.trace);
      return {type:'freehand', ...(traces.length === 1 ? {trace:traces[0]} : {traces}), style:strokeStyle.checked ? 'stroke' : 'filled',
        height:depthField.valueAsNumber, width:widthField.validity.valid ? widthField.valueAsNumber : Number(widthField.defaultValue)};
    }
    return {type:turning ? 'revolve' : 'points', vertices:vertices.map(({point, bend}) => ({point, bend})), closed:isClosed(),
      ...(turning ? {degrees:angleField.valueAsNumber} : {height:depthField.valueAsNumber})};
  }
  function currentSegment(segments) {
    if (!selectedPart.startsWith('segment-')) return null;
    return (segments ?? sketchSegments(vertices)).find(segment => segment.key === selectedPart) ?? null;
  }
  function currentHandle(handles = sketchHandles(vertices)) {
    return handles.find(handle => handle.key === selectedPart) ?? (currentSegment() ? null : handles.at(-1));
  }
  function rememberPoints(label) {
    pointHistory.push({label, vertices});
    if (pointHistory.length > pointLimit) pointHistory.shift();
  }
  const describePoint = ([x, y]) => turning ? `${x} mm fra aksen og ${y} mm over bunden.`
    : `${x} mm fra venstre og ${y} mm fra bunden.`;
  function setFields([radius, height]) {
    radiusField.value = radius;
    heightField.value = height;
  }
  function pendingPointEdit() {
    if (tool !== 'edit') return false;
    const handle = currentHandle();
    return Boolean(handle && (handle.point[0] !== radiusField.valueAsNumber || handle.point[1] !== heightField.valueAsNumber));
  }
  function refreshPointEditState() {
    place.disabled = !previewMesh || pendingPointEdit();
    showNextStep();
  }

  function showNextStep() {
    if (tool === 'freehand') {
      if (drawingFreehand) toolHint.textContent = drawingAsStroke() ? 'Tegn stregen.' : 'Tegn rundt om kanten.';
      else if (selectingStroke) toolHint.textContent = selectedStroke === null
        ? 'Vælg en streg på gitteret eller i listen.' : 'Vælg Fjern streg, eller vælg en anden streg.';
      else if (practice?.traceGoal && !drawingAsStroke()) toolHint.textContent = 'Vælg Streg til bogstavet.';
      else if (freehand.length > (practice?.traceGoal ?? Infinity)) toolHint.textContent = 'Ekstra streg? Brug Vælg streg.';
      else if (previewMesh) toolHint.textContent = `Tegn videre, eller vælg ${placeLabel()}.`;
      else if (drawingAsStroke() && !widthField.validity.valid) {
        const preserved = freehand.length === 1 ? 'Stregen er bevaret.' : 'Stregerne er bevaret.';
        toolHint.textContent = freehand.length ? `Ret stregbredden. ${preserved}` : 'Ret stregbredden.';
      } else if (freehand.length && !depthField.validity.valid) toolHint.textContent = 'Ret figurens højde. Tegningen er bevaret.';
      else if (!drawingAsStroke() && freehand.some(ink => !ink.outline.length)) toolHint.textContent = 'Vælg Streg for at bruge alle stregerne.';
      else if (freehand.length) toolHint.textContent = 'Se status i 3D-forhåndsvisningen.';
      else toolHint.textContent = 'Hold musen nede for at tegne.';
    } else if (tool === 'edit') {
      const segment = currentSegment();
      if (pointDrag?.moved) toolHint.textContent = 'Slip punktet for at se ændringen i 3D.';
      else if (pendingPointEdit()) toolHint.textContent = 'Vælg Flyt punkt for at bruge de nye mål.';
      else if (segment) toolHint.textContent = segment.bend
        ? 'Træk i buepunktet, eller vælg det i listen.' : 'Vælg Gør til bue for at bøje stregen.';
      else toolHint.textContent = 'Træk et punkt, eller ret dets mål.';
    } else if (practice?.traceGoal) {
      toolHint.textContent = 'Vælg Frihånd for at starte.';
    } else if (isClosed()) {
      toolHint.textContent = previewMesh ? `Vælg ${placeLabel()}, eller brug Fortryd.` : 'Brug Fortryd for at bygge videre.';
    } else if (via) {
      toolHint.textContent = 'Sæt buens slutpunkt.';
    } else if (!vertices.length) {
      toolHint.textContent = 'Sæt det første punkt på gitteret.';
    } else if (previewMesh) {
      const next = tool === 'arc' ? 'Sæt et buepunkt' : 'Tegn videre';
      toolHint.textContent = `${next}, eller vælg ${placeLabel()}.`;
    } else {
      toolHint.textContent = tool === 'line' ? 'Sæt næste punkt.' : 'Sæt et punkt på buen og derefter slutpunktet.';
    }
  }

  function showBrushWidth() {
    const width = widthField.validity.valid ? widthField.valueAsNumber : .55;
    brush.setAttribute('stroke-width', width);
    freehandDraft.setAttribute('stroke-width', drawingAsStroke() ? width : .55);
    for (const path of freehandPicks.children) path.setAttribute('stroke-width', drawingAsStroke() ? width + 1.8 : 2);
  }

  function plot(plotVertices = vertices) {
    const drawingMode = tool === 'freehand';
    const stroke = drawingAsStroke();
    const closed = sketchIsClosed(plotVertices);
    const points = drawingMode ? [] : sketchOutline(plotVertices);
    const line = pathFor(points);
    const filledPaths = [], paths = [];
    if (drawingMode) for (const ink of freehand) {
      if (!stroke && ink.outline.length) {
        const filled = pathFor(ink.outline) + 'Z';
        filledPaths.push(filled);
        paths.push(filled);
      } else paths.push(pathFor(ink.line));
    }
    control('fill').setAttribute('d', points.length >= 3 ? line + 'Z' : '');
    control('freehand-fills').replaceChildren(...filledPaths.map(d => {
      const path = document.createElementNS(svgNamespace, 'path');
      path.setAttribute('d', d);
      return path;
    }));
    drawingLine.setAttribute('d', stroke ? '' : drawingMode ? paths.join(' ') : line);
    brush.setAttribute('d', stroke ? paths.join(' ') : '');
    drawFreehandSelection(drawingMode && selectingStroke ? paths : [], stroke);
    freehandDraft.setAttribute('d', '');
    showBrushWidth();
    ghost.setAttribute('d', '');
    guideMark.toggleAttribute('hidden', drawingMode || !via);
    if (via && !drawingMode) {
      guideMark.setAttribute('x', via[0] - .95);
      guideMark.setAttribute('y', heightLimit - via[1] - .95);
    }
    const anchors = drawingMode ? [] : closed ? plotVertices.slice(0, -1) : plotVertices;
    if (tool === 'edit') {
      segmentLayer.replaceChildren(...sketchSegments(plotVertices).map(drawSegment));
      dots.replaceChildren(...sketchHandles(plotVertices).map(drawHandle));
    } else {
      segmentLayer.replaceChildren();
      dots.replaceChildren(...anchors.map(({point:[x, y]}, i) => circle(x, heightLimit - y, i === anchors.length - 1 ? 1.05 : .75)));
    }
  }

  function drawFreehandSelection(paths, stroke) {
    freehandPicks.replaceChildren(...paths.map((d, index) => {
      const path = document.createElementNS(svgNamespace, 'path');
      path.setAttribute('d', d);
      path.setAttribute('data-freehand-index', index);
      path.toggleAttribute('data-filled', !stroke && freehand[index].outline.length > 0);
      return path;
    }));
    freehandSelection.setAttribute('d', paths[selectedStroke] ?? '');
    freehandSelection.toggleAttribute('data-stroke', stroke);
  }

  function circle(x, y, radius) {
    const dot = document.createElementNS(svgNamespace, 'circle');
    dot.setAttribute('cx', x);
    dot.setAttribute('cy', y);
    dot.setAttribute('r', radius);
    return dot;
  }
  function drawHandle({key, kind, point:[x, height]}) {
    const y = heightLimit - height;
    const group = document.createElementNS(svgNamespace, 'g');
    group.setAttribute('data-sketch-handle', key);
    group.toggleAttribute('data-selected', key === selectedPart);
    const hit = circle(x, y, 2.3);
    hit.classList.add('sketch-hit');
    const marker = kind === 'bend' ? document.createElementNS(svgNamespace, 'rect') : circle(x, y, 1.15);
    marker.classList.add('sketch-marker');
    if (kind === 'bend') {
      marker.classList.add('sketch-bend');
      marker.setAttribute('x', x - 1.1); marker.setAttribute('y', y - 1.1);
      marker.setAttribute('width', 2.2); marker.setAttribute('height', 2.2); marker.setAttribute('rx', .35);
    }
    group.append(hit, marker);
    return group;
  }
  function drawSegment({key, points}) {
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', pathFor(points));
    path.setAttribute('data-sketch-segment', key);
    path.toggleAttribute('data-selected', key === selectedPart);
    return path;
  }
  function editOptions(label, options) {
    const group = document.createElement('optgroup');
    group.label = label;
    group.append(...options.map(({key, label}) => new Option(label, key, false, key === selectedPart)));
    return group;
  }

  function render(message = '') {
    const drawingMode = tool === 'freehand';
    const stroke = drawingAsStroke();
    const closed = isClosed();
    const practiceHint = drawingMode ? practice?.freehand : practice?.hint;
    let segment = null;
    if (tool === 'edit') {
      const handles = sketchHandles(vertices);
      const segments = sketchSegments(vertices);
      segment = currentSegment(segments);
      selectedPart = (segment ?? currentHandle(handles))?.key ?? '';
      editPicker.replaceChildren(editOptions('Punkter', handles), editOptions('Streger', segments));
    }
    plot();
    const showStrokeTools = drawingMode && freehand.length > 0;
    const picking = showStrokeTools && selectingStroke;
    undo.disabled = drawingMode ? !freehand.length && !freehandHistory.length : !pointHistory.length && !via;
    undo.textContent = drawingMode ? freehandUndoLabel() : via ? 'Fortryd punkt' : pointHistory.at(-1)?.label ?? 'Fortryd punkt';
    toolButtons.edit.disabled = !vertices.length;
    for (const [mode, button] of Object.entries(toolButtons)) button.setAttribute('aria-pressed', tool === mode);
    board.toggleAttribute('data-freehand', drawingMode);
    board.toggleAttribute('data-stroke-select', picking);
    board.toggleAttribute('data-point-edit', tool === 'edit');
    dialog.toggleAttribute('data-editing', tool === 'edit');
    dialog.toggleAttribute('data-stroke-tools', showStrokeTools);
    control('edit-picker').hidden = tool !== 'edit';
    control('segment-controls').hidden = !segment;
    changeSegmentButton.textContent = segment?.bend ? 'Gør til linje' : 'Gør til bue';
    control('add').textContent = tool === 'edit' ? 'Flyt punkt' : 'Sæt punkt';
    control('point-form').hidden = drawingMode || Boolean(segment);
    control('freehand-settings').hidden = !drawingMode;
    control('freehand-actions').hidden = !showStrokeTools;
    control('freehand-picker').hidden = !picking;
    freehandSelect.textContent = picking ? 'Tegn videre' : 'Vælg streg';
    freehandSelect.setAttribute('aria-expanded', picking);
    if (picking) {
      freehandChoice.replaceChildren(new Option('Vælg streg', '', false, selectedStroke === null),
        ...freehand.map((_, index) => new Option(`Streg ${index + 1}`, String(index), false, index === selectedStroke)));
    }
    freehandRemove.disabled = selectedStroke === null;
    control('stroke-width-settings').hidden = !stroke;
    control('stroke-width-label').textContent = freehand.length > 1 ? 'Bredde på alle streger (mm)' : 'Stregbredde (mm)';
    control('controls').toggleAttribute('data-open-stroke', stroke);
    control('intro').textContent = tool === 'edit'
      ? 'Vælg et punkt eller en streg på gitteret. Træk i de blå hjørner eller orange buepunkter.' : picking
      ? 'Vælg den streg, du vil fjerne. Vælg Tegn videre for at tegne igen.' : practiceHint || (stroke
      ? 'Tegn en eller flere streger. Slip musen mellem hver streg.' : drawingMode
      ? 'Tegn rundt om en kant. Hver streg lukkes, når du slipper musen.'
      : 'Klik rundt langs kanten af en form. Det sidste punkt forbindes automatisk med det første.');
    refreshPointEditState();
    const last = vertices.at(-1)?.point;
    const count = vertices.length - Number(closed);
    const handle = tool === 'edit' ? currentHandle() : null;
    status.textContent = message || (segment ? `${segment.label} er valgt.`
      : handle ? `${handle.label} er valgt. Det ligger ${describePoint(handle.point)}`
      : picking && selectedStroke !== null ? `Streg ${selectedStroke + 1} er valgt.`
      : drawingMode ? (freehand.length ? `${freehand.length} ${freehand.length === 1 ? 'streg' : 'streger'} i skitsen.` : '')
      : closed ? 'Profilen er lukket.' : last
      ? `${count} ${count === 1 ? 'punkt' : 'punkter'}. Sidste punkt er ${describePoint(last)}`
      : '');
  }

  function showPreview(message, mesh = null) {
    previewMesh = mesh;
    canvas.hidden = !mesh;
    previewMessage.hidden = Boolean(mesh);
    previewMessage.textContent = message;
    const scaleNote = editing?.scaled ? ' før skalering' : '';
    previewSize.textContent = mesh ? `${mesh.size.map(size => formatSize.format(size)).join(' × ')} mm${scaleNote}` : '';
    if (mesh) drawMeshPreview(canvas, [{...mesh, color:'#397e96'}], {elevation: 1.65});
    refreshPointEditState();
  }

  function updatePreview() {
    clearTimeout(previewTimer);
    const requestId = ++serial;
    if (workerFailed) {
      showPreview('3D-værkstedet kunne ikke beregne figuren. Prøv at åbne siden igen.');
      return;
    }
    const drawingMode = tool === 'freehand';
    const stroke = drawingAsStroke();
    if (drawingFreehand) {
      showPreview('Slip musen for at se figuren.');
      return;
    }
    if (pointDrag?.moved) {
      showPreview('Slip punktet for at se ændringen i 3D.');
      return;
    }
    if (via && !drawingMode) {
      showPreview('Forhåndsvisningen opdateres, når buen er færdig.');
      return;
    }
    if (stroke && !widthField.validity.valid) {
      showPreview('Vælg en stregbredde fra 1 til 12 mm.');
      return;
    }
    const profiles = drawingMode ? freehand.map(ink => stroke ? ink.line : ink.outline) : [sketchOutline(vertices)];
    if (!drawingMode && isClosed()) profiles[0].pop();
    if (!profiles.length || profiles.some(profile => profile.length < (stroke ? 2 : 3))) {
      if (stroke) showPreview('Tegn en streg for at se den her.');
      else if (drawingMode) showPreview(freehand.length ? 'En udfyldt form skal omslutte en flade.' : 'Tegn en form for at se den her.');
      else showPreview('Sæt mindst 3 punkter for at se figuren.');
      return;
    }
    const heightOrAngle = turning ? angleField : depthField;
    if (!heightOrAngle.validity.valid) {
      showPreview(turning ? 'Vælg en drejning fra 1° til 360°.' : 'Vælg en højde fra 1 til 100 mm.');
      return;
    }
    showPreview('Beregner figuren …');
    const value = heightOrAngle.valueAsNumber;
    const settings = turning ? {degrees:value} : {height:value, ...(stroke ? {strokeWidth:widthField.valueAsNumber} : {})};
    previewTimer = setTimeout(() => {
      if (dialog.open && requestId === serial) worker.postMessage({type:'sketch-preview', requestId, profiles, ...settings});
    }, 140);
  }

  function addPoint(point) {
    if (isClosed()) {
      render('Profilen er lukket.');
      return;
    }
    if (vertices.length >= pointLimit) {
      render(`Profilen har ${pointLimit} punkter. Brug Fortryd, eller vælg ${placeLabel()}.`);
      return;
    }
    const existing = vertices.findIndex(({point:[x, y]}) => x === point[0] && y === point[1]);
    const closing = existing === 0 && vertices.length >= 2
      && (via !== null || (tool === 'line' && sketchOutline(vertices).length >= 3));
    if (existing >= 0 && !closing) {
      render('Der er allerede et punkt her. Vælg et nyt sted.');
      return;
    }
    if (tool === 'arc' && vertices.length && !via) {
      via = point;
      setFields(point);
      render(`Buepunktet er sat ${describePoint(point)}`);
      updatePreview();
      return;
    }
    let arc = null;
    if (via) {
      const result = sketchArc(vertices.at(-1).point, via, point, pointBounds);
      if (result.issue) {
        render(result.issue === 'straight' ? 'Punkterne ligger på en lige linje. Prøv et andet slutpunkt.'
          : 'Buen går uden for gitteret. Prøv et andet slutpunkt, eller fortryd buepunktet.');
        return;
      }
      arc = result.points;
    }
    rememberPoints(arc ? 'Fortryd bue' : 'Fortryd punkt');
    vertices = [...vertices, {point:closing ? vertices[0].point : point, arc, bend:via}];
    via = null;
    setFields(point);
    render();
    updatePreview();
  }

  function openSketch(turnProfile, edit = null) {
    if (!canOpen()) return false;
    const settings = edit?.settings;
    const freehandEdit = settings?.type === 'freehand';
    const restored = settings && !freehandEdit ? restoreSketchVertices(settings) : [];
    if (!restored) return false;
    turning = turnProfile;
    editing = edit;
    practice = editing ? null : sketchGuide(turning ? 'revolve' : 'draw');
    vertices = restored;
    pointHistory.length = 0;
    selectedPart = '';
    cancelPointDrag();
    freehand = freehandEdit ? freehandTraces(settings).map(makeFreehand).filter(Boolean) : [];
    freehandHistory.length = 0;
    selectingStroke = false;
    selectedStroke = null;
    drawingFreehand = false;
    cancelFreehand();
    tool = freehandEdit ? 'freehand' : editing ? 'edit' : 'line';
    via = null;
    control('point-form').reset();
    angleField.value = settings?.degrees ?? angleField.defaultValue;
    depthField.value = settings?.height ?? depthField.defaultValue;
    widthField.value = settings?.width ?? widthField.defaultValue;
    if (settings?.style === 'stroke') strokeStyle.checked = true;
    else control('style-filled').checked = true;
    control('title').textContent = editing ? 'Ret skitse' : turning ? 'Drej profil om akse' : 'Tegn en figur';
    place.textContent = placeLabel();
    control('axis').toggleAttribute('hidden', !turning);
    control('flat-ruler').toggleAttribute('hidden', turning);
    control('radius-label').textContent = turning ? 'Afstand fra aksen (mm)' : 'Fra venstre (mm)';
    control('height-label').textContent = turning ? 'Højde (mm)' : 'Fra bunden (mm)';
    control('angle-settings').hidden = !turning;
    control('depth-settings').hidden = turning;
    toolButtons.freehand.hidden = turning;
    if (tool === 'edit' && currentHandle()) setFields(currentHandle().point);
    render();
    updatePreview();
    dialog.showModal();
    control('title').focus();
    return true;
  }
  control('open').onclick = () => openSketch(true);
  document.getElementById('draw-shape-open').onclick = () => openSketch(false);
  function boardCoordinates(event, inverse = board.getScreenCTM()?.inverse()) {
    if (!inverse) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
    return [point.x, heightLimit - point.y];
  }
  function boardPoint(event) {
    const point = boardCoordinates(event);
    if (!point) return null;
    const [radius, height] = point.map(Math.round);
    if (radius < 0 || radius > radiusLimit || height < 0 || height > heightLimit) return null;
    return [radius, height];
  }
  board.addEventListener('click', event => {
    if (tool === 'freehand' && selectingStroke) {
      const hit = event.target.closest('[data-freehand-index]');
      selectedStroke = hit ? Number(hit.getAttribute('data-freehand-index')) : null;
      render();
      if (hit) freehandChoice.focus();
      return;
    }
    if (tool !== 'line' && tool !== 'arc') return;
    const point = boardPoint(event);
    if (point) addPoint(point);
  });
  board.addEventListener('pointermove', event => {
    if (!via || tool !== 'arc') return;
    const end = boardPoint(event);
    const arc = end && sketchArc(vertices.at(-1).point, via, end, pointBounds);
    ghost.setAttribute('d', pathFor(arc?.points ?? []));
  });
  board.addEventListener('pointerleave', () => { if (!drawingFreehand) ghost.setAttribute('d', ''); });

  function chooseSketchPart(part) {
    selectedPart = part.key;
    if (part.kind !== 'segment') setFields(part.point);
    render();
  }
  editPicker.onchange = () => {
    const part = [...sketchHandles(vertices), ...sketchSegments(vertices)].find(item => item.key === editPicker.value);
    if (!part) return;
    const refresh = pointDrag?.moved;
    cancelPointDrag();
    chooseSketchPart(part);
    if (refresh) updatePreview();
  };
  changeSegmentButton.onclick = () => {
    const segment = currentSegment();
    if (!segment || tool !== 'edit') return;
    const result = changeSketchSegment(vertices, segment, pointLimit, pointBounds);
    if (result.issue) { render(moveMessages[result.issue]); return; }
    rememberPoints('Fortryd stregtype');
    vertices = result.vertices;
    render(segment.bend ? 'Buen er nu en linje.' : 'Linjen er nu en bue. Træk i buepunktet for at justere den.');
    updatePreview();
  };
  function pointProposal(event) {
    const position = boardCoordinates(event);
    if (!position) return {issue:'bounds'};
    const {handle, start} = pointDrag;
    const point = handle.point.map((value, axis) => value + Math.round(position[axis] - start[axis]));
    return moveSketchHandle(vertices, handle, point, pointBounds);
  }
  function cancelPointDrag() {
    const pointer = pointDrag?.pointer;
    pointDrag = null;
    if (pointer !== undefined && board.hasPointerCapture(pointer)) board.releasePointerCapture(pointer);
  }
  function finishPointMove(result, refresh = false) {
    const changed = result.vertices && result.vertices !== vertices;
    if (changed) {
      rememberPoints('Fortryd flytning');
      vertices = result.vertices;
    }
    const handle = currentHandle();
    if (handle) setFields(handle.point);
    const message = result.issue ? moveMessages[result.issue]
      : changed && handle ? `${handle.label} er flyttet til ${describePoint(handle.point)}` : '';
    render(message);
    if (changed || refresh) updatePreview();
  }
  board.addEventListener('pointerdown', event => {
    if (tool !== 'edit' || pointDrag || event.button !== 0 || !event.isPrimary) return;
    const target = event.target.closest('[data-sketch-handle]');
    if (!target) {
      const selected = event.target.closest('[data-sketch-segment]')?.getAttribute('data-sketch-segment');
      const segment = selected && sketchSegments(vertices).find(item => item.key === selected);
      if (segment) {
        event.preventDefault();
        chooseSketchPart(segment);
      }
      return;
    }
    const handle = sketchHandles(vertices).find(item => item.key === target?.getAttribute('data-sketch-handle'));
    const start = handle && boardCoordinates(event);
    if (!start) return;
    board.setPointerCapture(event.pointerId);
    pointDrag = {pointer:event.pointerId, handle, start, moved:false};
    event.preventDefault();
    chooseSketchPart(handle);
  });
  board.addEventListener('pointermove', event => {
    if (pointDrag?.pointer !== event.pointerId) return;
    const proposal = pointProposal(event);
    if (!pointDrag.moved && proposal.vertices === vertices) return;
    if (!pointDrag.moved) {
      pointDrag.moved = true;
      updatePreview();
    }
    plot(proposal.vertices ?? vertices);
  });
  board.addEventListener('pointerup', event => {
    if (pointDrag?.pointer !== event.pointerId) return;
    const proposal = pointProposal(event);
    const refresh = pointDrag.moved;
    cancelPointDrag();
    finishPointMove(proposal, refresh);
  });
  function interruptedPoint(event) {
    if (pointDrag?.pointer !== event.pointerId) return;
    const refresh = pointDrag.moved;
    cancelPointDrag();
    finishPointMove({vertices}, refresh);
  }
  board.addEventListener('pointercancel', interruptedPoint);
  board.addEventListener('lostpointercapture', interruptedPoint);

  const cancelFreehand = setupFreehandStroke(board, {
    sampleBudget() {
      if (!dialog.open || tool !== 'freehand' || selectingStroke) return 0;
      const remaining = FREEHAND_TOTAL_SAMPLES - freehand.reduce((count, ink) => count + ink.trace.length, 0);
      if (remaining >= 2 && freehand.length < FREEHAND_STROKE_LIMIT) return remaining;
      status.textContent = 'Skitsen har mange streger eller detaljer. Fjern en streg for at få plads.';
      return 0;
    },
    pointAt: boardCoordinates,
    bounds: pointBounds,
    onStart() {
      drawingFreehand = true;
      render();
      updatePreview();
    },
    onMove(points) {
      freehandDraft.setAttribute('d', pathFor(points));
      if (!drawingAsStroke()) ghost.setAttribute('d', pathFor([points.at(-1), points[0]]));
    },
    onFinish(points, issue) {
      drawingFreehand = false;
      const ink = makeFreehand(points);
      if (ink) {
        rememberFreehand('add');
        freehand = [...freehand, ink];
      }
      let message = '';
      if (issue === 'full') message = 'Stregen har mange detaljer. Tegn en enklere form.';
      else if (issue === 'cancelled') message = 'Tegningen blev afbrudt. Tegn igen.';
      else if (!ink) message = drawingAsStroke()
        ? 'Hold musen nede, og træk for at tegne en streg.' : 'Hold musen nede, og tegn rundt om en flade.';
      render(message);
      updatePreview();
    },
  });
  freehandSelect.onclick = () => {
    if (drawingFreehand) {
      cancelFreehand();
      drawingFreehand = false;
      updatePreview();
    }
    selectingStroke = !selectingStroke;
    selectedStroke = null;
    render();
  };
  freehandChoice.onchange = () => {
    selectedStroke = freehandChoice.value === '' ? null : Number(freehandChoice.value);
    render();
  };
  freehandRemove.onclick = () => {
    if (tool !== 'freehand' || !selectingStroke || !freehand[selectedStroke]) return;
    const removed = selectedStroke;
    rememberFreehand('remove', removed);
    freehand = freehand.filter((_, index) => index !== removed);
    selectedStroke = null;
    if (!freehand.length) selectingStroke = false;
    render(`Streg ${removed + 1} er fjernet.`);
    (selectingStroke ? freehandChoice : undo).focus();
    updatePreview();
  };
  for (const [mode, button] of Object.entries(toolButtons)) button.onclick = () => {
    if (mode === tool) return;
    const changingDrawingMode = mode === 'freehand' || tool === 'freehand';
    const cancelledMove = pointDrag?.moved;
    cancelPointDrag();
    if (drawingFreehand) {
      cancelFreehand();
      drawingFreehand = false;
    }
    tool = mode;
    const cancelPoint = (mode === 'line' || mode === 'edit') && via;
    if (cancelPoint) {
      via = null;
      setFields(vertices.at(-1).point);
    }
    if (mode === 'edit' && currentHandle()) setFields(currentHandle().point);
    render(mode === 'freehand' && vertices.length
      ? 'Punkttegningen er bevaret. Vælg Linje eller Bue for at fortsætte den.' : '');
    if (changingDrawingMode || cancelPoint || cancelledMove) updatePreview();
  };
  control('point-form').onsubmit = event => {
    event.preventDefault();
    const point = [radiusField.valueAsNumber, heightField.valueAsNumber];
    if (tool === 'edit') {
      const handle = currentHandle();
      const refresh = pointDrag?.moved;
      cancelPointDrag();
      if (handle) finishPointMove(moveSketchHandle(vertices, handle, point, pointBounds), refresh);
    } else if (tool !== 'freehand') addPoint(point);
  };
  undo.onclick = () => {
    const hadFocus = document.activeElement === undo;
    cancelPointDrag();
    let message = '';
    if (tool === 'freehand') {
      if (drawingFreehand) {
        cancelFreehand();
        drawingFreehand = false;
      } else {
        const previous = freehandHistory.pop();
        freehand = previous?.strokes ?? freehand.slice(0, -1);
        if (previous?.action === 'remove') {
          if (selectingStroke) selectedStroke = previous.index;
          message = 'Stregen er gendannet.';
        }
        if (selectedStroke !== null && selectedStroke >= freehand.length) selectedStroke = null;
        if (!freehand.length) selectingStroke = false;
      }
    }
    else {
      if (via) via = null;
      else if (pointHistory.length) vertices = pointHistory.pop().vertices;
      if (tool === 'edit' && !vertices.length) tool = 'line';
      setFields((tool === 'edit' ? currentHandle()?.point : vertices.at(-1)?.point) ?? [0, 0]);
    }
    render(message);
    if (undo.disabled && hadFocus) toolButtons[tool].focus();
    updatePreview();
  };
  control('freehand-settings').addEventListener('change', () => {
    if (drawingFreehand) {
      cancelFreehand();
      drawingFreehand = false;
    }
    render();
    updatePreview();
  });
  widthField.addEventListener('input', () => { showBrushWidth(); updatePreview(); });
  radiusField.addEventListener('input', refreshPointEditState);
  heightField.addEventListener('input', refreshPointEditState);
  angleField.addEventListener('input', updatePreview);
  depthField.addEventListener('input', updatePreview);
  control('close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    cancelPointDrag();
    cancelFreehand();
    drawingFreehand = false;
    editing = null;
    clearTimeout(previewTimer);
    serial++;
    previewMesh = null;
  });
  place.onclick = () => {
    if (!previewMesh || pendingPointEdit()) return;
    const message = onPlace(previewMesh, sketchSettings(), editing?.id ?? null);
    if (message) { render(message); return; }
    dialog.close();
    focusModel();
  };
  worker.addEventListener('message', ({data}) => {
    if (!dialog.open || data.requestId !== serial) return;
    if (data.type === 'sketch-result') showPreview('', data.mesh);
    if (data.type === 'sketch-error') showPreview(data.message);
  });
  worker.addEventListener('error', () => {
    workerFailed = true;
    if (dialog.open) updatePreview();
  });
  return (id, settings, scaled) => openSketch(settings.type === 'revolve', {id, settings, scaled});
}

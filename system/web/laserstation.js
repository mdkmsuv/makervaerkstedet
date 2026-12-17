'use strict';
// Laserstation: afleveringer fra serverens kø lægges på laserpladen og sendes til laseren eller Beam Studio.

const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';
const OP_LABEL = { cut: 'Skær', 'engrave-line': 'Gravér streger', 'engrave-fill': 'Gravér flader' };
const STATUS_LABEL = { received: 'Modtaget', ready: 'Gennemset' };
const GAP = 4;
const MARGIN = 5;
const STORE_KEY = 'laserstation-plade';

let state = null;
let jobs = [];
let queueRead = 0;
let savedPlate = null;
const pendingDrawings = new Map();
let selected = null;
let drag = null;
let busy = false;
let scene = null;
let photoData = null;
let photoSize = null;
let calibrationCorners = [];
let regionMode = 'pick';
let drawing = [];
let editingRegions = [];
let selectedRegion = null;
let sceneSerial = 0;
let regionSaving = false;
let plateEditSerial = 0;
let photoReadSerial = 0;
let deliveryState = null;
let nextTarget = 'job-list';
let completionIds = null;
let completing = false;
const plate = new Map(); // id -> {id, name, short, x, y, rotation, geometry, nodes}

// --- hjælpere -----------------------------------------------------------------------
async function api(route, data) {
  const options = data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
  if (route === '/api/station/state' || route === '/api/station/jobs' || route.endsWith('/geometry')) {
    options.cache = 'no-store';
    options.signal = AbortSignal.timeout(route.endsWith('/state') ? 6000 : 15000);
  }
  let response;
  try {
    response = await fetch(route, options);
  } catch {
    if (route === '/api/station/login') throw new Error('Laserstationen svarer ikke. Kontrollér forbindelsen.');
    throw new Error(data === undefined
      ? 'Laserstationen svarer ikke. Kontrollér forbindelsen.'
      : 'Svaret mangler. Kontrollér opgavens status, før du prøver igen.');
  }
  let body = {};
  try { body = await response.json(); } catch { /* tomt svar */ }
  if (response.status === 401) {
    showLogin();
    throw new Error(body?.error || 'Log ind igen.');
  }
  if (!response.ok) throw new Error(body?.error || `Fejl ${response.status}`);
  return body;
}

function el(name, attrs = {}, text) {
  const node = document.createElementNS(SVGNS, name);
  for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function html(name, attrs = {}, text) {
  const node = document.createElement(name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'className') node.className = value; else node.setAttribute(key, value === true ? '' : value);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ikke vigtigt */ }
}

function load(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

function duration(seconds) {
  const s = Math.max(1, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  if (h) return `${h} t ${m} min`;
  if (m) return `${m} min ${rest} s`;
  return `${rest} s`;
}

const mm = (v) => `${Math.round(v)}`;
const snap = (v) => Math.round(v * 2) / 2;

// --- geometri (samme regler som app/laser_plate.py) -----------------------------------
function rotatedSize(g, rotation) {
  return rotation % 180 ? [g.height, g.width] : [g.width, g.height];
}

function placeMatrix(bbox, x, y, rotation) {
  const [bx, by, bx2, by2] = bbox;
  const bw = bx2 - bx;
  const bh = by2 - by;
  if (rotation === 90) return [0, 1, -1, 0, x + bh + by, y - bx];
  if (rotation === 180) return [-1, 0, 0, -1, x + bw + bx, y + bh + by];
  if (rotation === 270) return [0, -1, 1, 0, x - by, y + bw + bx];
  return [1, 0, 0, 1, x - bx, y - by];
}

function boxOf(item) {
  const [w, h] = rotatedSize(item.geometry, item.rotation);
  return [item.x, item.y, item.x + w, item.y + h];
}

function overlaps(a, b, gap = 0) {
  return a[0] < b[2] + gap && b[0] < a[2] + gap && a[1] < b[3] + gap && b[1] < a[3] + gap;
}

function currentMaterial() {
  return state.materials.find((m) => m.id === $('material').value) || state.materials[0];
}

function plateProblems() {
  const bed = state.bed;
  const byItem = new Map();
  const list = []; // stopper filen
  const warnings = []; // vises, men stopper ikke
  const items = [...plate.values()];
  items.forEach((item, index) => {
    const b = boxOf(item);
    if (b[0] < -0.01 || b[1] < -0.01 || b[2] > bed.width + 0.01 || b[3] > bed.height + 0.01) {
      list.push(`${item.short} ligger uden for laserens område.`);
      byItem.set(item.id, true);
    }
    for (const other of items.slice(0, index)) {
      if (overlaps(b, boxOf(other))) {
        warnings.push(`${item.short} overlapper ${other.short}. Du kan stadig sende pladen.`);
        byItem.set(item.id, true);
        byItem.set(other.id, true);
      }
    }
  });
  const material = currentMaterial();
  if (material && !material.cut && items.some((i) => i.geometry.operations.includes('cut'))) {
    list.push(`${material.name} kan kun graveres, men der er skæringer på pladen.`);
  }
  return { list, warnings, byItem };
}

function freeSpot(geometry, ignoreId) {
  const others = [...plate.values()].filter((i) => i.id !== ignoreId).map(boxOf);
  for (const rotation of [0, 90]) {
    const [w, h] = rotatedSize(geometry, rotation);
    for (let y = MARGIN; y + h <= state.bed.height - MARGIN + 1e-9; y += 2) {
      for (let x = MARGIN; x + w <= state.bed.width - MARGIN + 1e-9; x += 2) {
        const b = [x, y, x + w, y + h];
        if (!others.some((o) => overlaps(b, o, GAP - 1e-6))) return { x, y, rotation };
      }
    }
  }
  return null;
}

// --- pladen ---------------------------------------------------------------------------
function svgPoint(event) {
  const svg = $('bed');
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  return point.matrixTransform(svg.getScreenCTM().inverse());
}

function renderBed() {
  const svg = $('bed');
  const { width, height } = state.bed;
  svg.setAttribute('viewBox', `-24 -14 ${width + 38} ${height + 28}`);
  svg.replaceChildren();
  const defs = el('defs');
  const hatch = el('pattern', { id: 'excluded-hatch', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
  hatch.append(el('rect', { width: 8, height: 8, fill: '#fff7f7', 'fill-opacity': '.65' }), el('line', { x1: 0, y1: 0, x2: 0, y2: 8, stroke: '#c62b2f', 'stroke-opacity': '.5', 'stroke-width': 3 }));
  defs.append(hatch); svg.append(defs);
  svg.append(el('rect', { class: 'sheet', x: 0, y: 0, width, height }));
  if (scene) {
    svg.append(el('image', { class: 'material-image', href: scene.imageUrl || `/api/station/material/image/${encodeURIComponent(scene.id)}`, x: 0, y: 0, width, height, preserveAspectRatio: 'none' }));
    renderRegions(svg);
  }
  const grid = el('g', { 'aria-hidden': 'true' });
  for (let x = 50; x < width; x += 50) grid.append(el('line', { class: 'grid', x1: x, y1: 0, x2: x, y2: height }));
  for (let y = 50; y < height; y += 50) grid.append(el('line', { class: 'grid', x1: 0, y1: y, x2: width, y2: y }));
  for (let x = 0; x <= width; x += 100) grid.append(el('text', { class: 'ruler', x, y: -4, 'text-anchor': 'middle' }, x ? `${x}` : '0 mm'));
  for (let y = 100; y <= height; y += 100) grid.append(el('text', { class: 'ruler', x: -4, y: y + 2, 'text-anchor': 'end' }, `${y}`));
  grid.append(el('path', { class: 'origin', d: 'M0 0 L9 0 L0 9 Z' }));
  svg.append(grid);
  const items = el('g', { id: 'items' });
  for (const item of plate.values()) items.append(renderItem(item));
  svg.append(items);
  plateChanged(false);
}

function renderItem(item) {
  const group = el('g', { class: 'item', 'data-id': item.id });
  const content = el('g');
  for (const part of item.geometry.parts) {
    content.append(el('path', { d: part.d, class: part.op, 'fill-rule': part.fillRule, transform: part.transform ? `matrix(${part.transform.join(' ')})` : null }));
  }
  for (const image of item.geometry.images) {
    content.append(el('image', { href: image.href, width: image.width, height: image.height, preserveAspectRatio: 'none', opacity: '0.85', transform: image.transform ? `matrix(${image.transform.join(' ')})` : null }));
  }
  const box = el('rect', { class: 'box', tabindex: '0', role: 'button' });
  const label = el('text', { class: 'label' }, item.short);
  group.append(content, box, label);
  item.nodes = { group, content, box, label };
  updateItem(item);

  box.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || regionMode !== 'pick' || busy) return;
    select(item.id);
    const p = svgPoint(event);
    drag = { item, dx: p.x - item.x, dy: p.y - item.y, moved: false };
    box.setPointerCapture(event.pointerId);
    group.classList.add('dragging');
    event.preventDefault();
  });
  box.addEventListener('pointermove', (event) => {
    if (!drag || drag.item !== item) return;
    const p = svgPoint(event);
    const x = snap(p.x - drag.dx);
    const y = snap(p.y - drag.dy);
    if (x !== item.x || y !== item.y) {
      item.x = x;
      item.y = y;
      drag.moved = true;
      plateEditSerial++;
      plateChanged();
      updateItem(item);
    }
  });
  const end = () => {
    if (!drag || drag.item !== item) return;
    const moved = drag.moved;
    drag = null;
    group.classList.remove('dragging');
    if (moved) plateChanged();
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  box.addEventListener('focus', () => select(item.id));
  box.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (busy) return;
    if (moves[event.key]) {
      item.x = snap(item.x + moves[event.key][0]);
      item.y = snap(item.y + moves[event.key][1]);
      updateItem(item);
      plateChanged();
    } else if (event.key === 'r' || event.key === 'R') {
      rotate(item);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      removeFromPlate(item.id);
    } else if (event.key === 'Escape') {
      select(null);
      box.blur();
    } else {
      return;
    }
    event.preventDefault();
  });
  return group;
}

function updateItem(item) {
  const { content, box, label } = item.nodes;
  content.setAttribute('transform', `matrix(${placeMatrix(item.geometry.bbox, item.x, item.y, item.rotation).join(' ')})`);
  const [x0, y0, x1, y1] = boxOf(item);
  box.setAttribute('x', x0);
  box.setAttribute('y', y0);
  box.setAttribute('width', x1 - x0);
  box.setAttribute('height', y1 - y0);
  box.setAttribute('aria-label', `${item.name}. ${mm(x1 - x0)} × ${mm(y1 - y0)} mm, ${mm(x0)} mm fra venstre og ${mm(y0)} mm fra toppen.`);
  label.setAttribute('x', x0 + 1);
  label.setAttribute('y', y0 > 9 ? y0 - 2 : y1 + 7);
}

function select(id) {
  selected = id && plate.has(id) ? id : null;
  for (const item of plate.values()) item.nodes?.group.classList.toggle('selected', item.id === selected);
  $('rotate').disabled = !selected;
  $('remove').disabled = !selected;
}

function rotate(item) {
  const [x0, y0, x1, y1] = boxOf(item);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  item.rotation = (item.rotation + 90) % 360;
  const [w, h] = rotatedSize(item.geometry, item.rotation);
  item.x = snap(cx - w / 2);
  item.y = snap(cy - h / 2);
  updateItem(item);
  plateChanged();
}

function removeFromPlate(id) {
  const item = plate.get(id);
  if (!item) return;
  item.nodes?.group.remove();
  plate.delete(id);
  if (selected === id) select(null);
  plateChanged();
  renderJobs();
}

function plateChanged(resetResults = true) {
  if (resetResults) { deliveryState = null; plateEditSerial++; }
  const { list, warnings, byItem } = plateProblems();
  for (const item of plate.values()) item.nodes?.group.classList.toggle('problem', byItem.has(item.id));
  const problems = $('problems');
  problems.replaceChildren(...list.map((text) => html('li', {}, text)), ...warnings.map((text) => html('li', { className: 'warning' }, text)));
  problems.hidden = !list.length && !warnings.length;
  const count = plate.size;
  if (!count) {
    $('bed-status').textContent = 'Vælg afleveringer i listen for at lægge dem på pladen.';
  } else {
    const boxes = [...plate.values()].map(boxOf);
    const right = Math.max(...boxes.map((b) => b[2]));
    const bottom = Math.max(...boxes.map((b) => b[3]));
    $('bed-status').textContent = `${count} ${count === 1 ? 'elevprodukt' : 'elevprodukter'} på pladen. Brugt område: ${mm(right)} × ${mm(bottom)} mm fra nulpunktet.`;
  }
  const blocked = !count || list.length > 0 || busy || !!photoData || !!savedPlate || pendingDrawings.size > 0;
  $('queue-count').hidden = Boolean(savedPlate);
  $('bed-status').hidden = Boolean(savedPlate);
  const transfer = state.directTransfer || {};
  $('check').disabled = blocked;
  $('open').disabled = blocked;
  // Uden direkte overførsel er Åbn i Beam Studio den eneste, tydelige vej.
  $('send-transfer').hidden = !transfer.available;
  $('send-transfer').disabled = blocked || !transfer.available;
  $('open').className = transfer.available ? 'secondary' : 'primary';
  $('transfer-gate').hidden = !!transfer.available;
  $('transfer-gate').textContent = transfer.available ? '' : transfer.message || 'Direkte overførsel til laseren er ikke sat op.';
  $('auto-place').disabled = !count || busy;
  $('clear').disabled = !count || busy;
  if (resetResults) {
    $('check-result').textContent = '';
    $('check-result').className = 'result';
    $('open-result').textContent = '';
    $('open-result').className = 'result';
    $('transfer-result').textContent = '';
    $('transfer-result').className = 'result';
  }
  if (!savedPlate) store(STORE_KEY, { items: [...plate.values()].map(({ id, x, y, rotation }) => ({ id, x, y, rotation })) });
  updateQueueCount();
  renderNextStep(list);
}

// Guidance describes the current state; it never triggers a production action.
function renderNextStep(problems = plateProblems().list) {
  let title, detail, target;
  if (busy) {
    title = 'Arbejder …'; detail = 'Vent på resultatet af den handling, du har valgt.';
  } else if (pendingDrawings.size) {
    title = 'Henter tegninger …';
    detail = 'Du kan fortsætte, når de valgte tegninger er vist på pladen.';
  } else if (photoData) {
    title = 'Gør materialefotoet færdigt'; detail = 'Markér de fire hjørner og kontrollér højden. Vælg Brug foto, eller Annullér foto for at fortsætte uden.'; target = 'calibration';
  } else if (!plate.size && !$('queue-error').hidden) {
    title = savedPlate ? 'Opdatér for at gendanne pladen' : 'Opdatér afleveringerne';
    detail = savedPlate ? 'Den gemte placering er bevaret. Hent alle tegninger, før du fortsætter.'
      : jobs.length ? 'Listen viser den senest hentede kø.' : 'Afleveringerne kunne ikke hentes.';
    target = 'refresh';
  } else if (savedPlate) {
    title = 'Henter den gemte plade …';
    detail = 'Venter på tegningerne i køen.';
  } else if (!plate.size) {
    title = '1. Vælg afleveringer';
    detail = jobs.length ? 'Søg på afleveringsnummer, eller vælg en klasse. Sæt flueben ved de opgaver, du vil lægge på pladen.' : 'Eleverne sender fra laserværkstedet på deres computer. Opdatér køen, når en elev har fået en afleveringskvittering.';
    target = jobs.length ? 'job-list' : 'refresh';
  } else if (problems.length) {
    title = 'Kontrollér materiale og placering'; detail = problems[0]; target = 'problems';
  } else if (deliveryState) {
    title = '3. Start ved laseren';
    detail = deliveryState === 'sent' ? 'Filen er sendt. Laseren er ikke startet. Start ved maskinen, og afslut afleveringerne, når produkterne er færdige.' : 'Pladen er åbnet i Beam Studio. Start derfra, og afslut afleveringerne, når produkterne er færdige.';
    target = 'done-step';
  } else if (state.directTransfer?.available) {
    title = '2. Vælg materiale og send'; detail = 'Vælg det materiale, der ligger i laseren, og vælg Send til laseren eller Åbn i Beam Studio.'; target = 'send-transfer';
  } else {
    title = '2. Vælg materiale og åbn i Beam Studio'; detail = 'Vælg det materiale, der ligger i laseren, og vælg Åbn i Beam Studio.'; target = 'open';
  }
  $('next-title').textContent = title;
  $('next-detail').textContent = detail;
  nextTarget = target;
  $('next-action').disabled = !target || $(target).hidden;
}

function locateNextStep() {
  const target = $(nextTarget);
  if (!target || target.hidden) return;
  for (let parent = target.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
  if (!target.matches('button,input,select,[tabindex]')) target.tabIndex = -1;
  target.scrollIntoView({ block: 'center', behavior: 'auto' });
  target.focus({ preventScroll: true });
}

function payload(extra = {}) {
  return { material: $('material').value, items: [...plate.values()].map(({ id, x, y, rotation }) => ({ id, x, y, rotation })), ...(scene ? { sceneId: scene.id, sceneRevision: scene.revision } : {}), ...extra };
}

// --- køen -----------------------------------------------------------------------------
function jobName(job) {
  return `${job.student} (${job.classroom}), ${job.project}`;
}

// Build and validate the drawing off-screen. A failed read cannot leave a
// job in the production payload without a matching, visible drawing.
async function prepareItem(job, spot) {
  const geometry = await api(`/api/station/jobs/${job.id}/geometry`);
  if (!Array.isArray(geometry?.bbox) || geometry.bbox.length !== 4 || !geometry.bbox.every(Number.isFinite)
      || ![geometry.width, geometry.height].every(n => Number.isFinite(n) && n >= 0)
      || !Array.isArray(geometry.operations) || !geometry.operations.length
      || !geometry.operations.every(op => Object.hasOwn(OP_LABEL, op))
      || !Array.isArray(geometry.parts) || !Array.isArray(geometry.images)
      || (!geometry.parts.length && !geometry.images.length)
      || !geometry.parts.every(part => typeof part?.d === 'string' && part.d.trim() && geometry.operations.includes(part.op))
      || !geometry.images.every(image => typeof image?.href === 'string' && image.href && geometry.operations.includes(image.op))) {
    throw new Error('Tegningen kunne ikke vises. Prøv at hente den igen.');
  }
  const place = spot || freeSpot(geometry);
  const item = {
    id: job.id, name: jobName(job), short: `${job.student}: ${job.project}`, geometry,
    x: place ? place.x : MARGIN, y: place ? place.y : MARGIN, rotation: place ? place.rotation : 0,
  };
  return {item, group: renderItem(item), fits: Boolean(place)};
}

async function addToPlate(job, request) {
  const {item, group, fits} = await prepareItem(job);
  if (pendingDrawings.get(job.id) !== request) return;
  if (savedPlate || $('station').hidden || !jobs.some(j => j.id === job.id && !j.needsChoice)) {
    throw new Error('Hent køen igen, før du vælger en tegning.');
  }
  if (plate.has(job.id)) return;
  $('items').append(group);
  plate.set(job.id, item);
  plateChanged();
  if (!fits) setStatus(`Der er ikke plads til ${item.short}. Flyt, drej eller tag noget af pladen.`);
}

function setStatus(text) {
  $('bed-status').textContent = text;
}

function receiptNumber(id) {
  return id.slice(0, 8).toUpperCase();
}

function filteredJobs() {
  const classroom = $('class-filter').value;
  const query = $('search').value.trim().toLocaleLowerCase('da');
  const code = query.replace(/[\s-]/g, '');
  const byNumber = /^[a-f0-9]{8}$/.test(code);
  const items = jobs.filter(job => (classroom === 'all' || job.classroom === classroom) &&
    (byNumber ? job.id.startsWith(code) : `${job.student} ${job.project}`.toLocaleLowerCase('da').includes(query)));
  return {items, byNumber};
}

function renderJobs() {
  const classes = [...new Set(jobs.map((j) => j.classroom))].sort((a, b) => a.localeCompare(b, 'da'));
  const filter = $('class-filter');
  const chosen = filter.value;
  filter.replaceChildren(html('option', { value: 'all' }, 'Alle klasser'), ...classes.map((c) => html('option', { value: c }, c)));
  filter.value = classes.includes(chosen) ? chosen : 'all';
  const visible = filteredJobs();
  const list = $('job-list');
  const active = list.contains(document.activeElement) && document.activeElement;
  const row = active && active.closest('li.job');
  const rowId = row && row.querySelector('input').id;
  const action = row && [...row.querySelectorAll('button')].indexOf(active);
  list.replaceChildren(...visible.items.map(renderJob));
  if (rowId) {
    const input = $(rowId);
    const target = action === -1 ? input : input?.closest('li.job').querySelectorAll('button')[action];
    (target && !target.disabled ? target : $('search')).focus({preventScroll:true});
  }
  $('queue-empty').hidden = visible.items.length > 0;
  $('queue-empty').textContent = jobs.length ? 'Ingen afleveringer passer til filteret.' : 'Der er ingen afleveringer, der venter.';
  updateQueueCount(visible);
  renderNextStep();
}

function updateQueueCount({items, byNumber} = filteredJobs()) {
  const count = items.length;
  const label = count === jobs.length ? count + (count === 1 ? ' aflevering' : ' afleveringer') : count + ' af ' + jobs.length + ' vist';
  $('queue-count').textContent = byNumber && count > 1
    ? 'Flere afleveringer har samme nummer. Kontrollér elev og projekt.'
    : `${label} · ${plate.size} på pladen`;
}

function renderJob(job) {
  const onPlate = plate.has(job.id);
  const li = html('li', { className: `job${onPlate ? ' on-plate' : ''}` });
  const pending = pendingDrawings.has(job.id);
  const box = html('input', { type: 'checkbox', id: `job-${job.id}`, checked: onPlate || pending,
    disabled: pending || job.needsChoice && !onPlate });
  const label = html('label', { for: `job-${job.id}` });
  label.append(html('span', { className: 'project' }, job.project));
  const when = new Date(job.created);
  const date = Number.isNaN(when.getTime()) ? '' : ` · ${when.toLocaleDateString('da-DK', { day: 'numeric', month: 'short' })}`;
  const who = html('span', { className: 'who' }, `${job.student} · ${job.classroom}${date} `);
  if (STATUS_LABEL[job.status]) who.append(html('span', { className: 'status' }, STATUS_LABEL[job.status]));
  label.append(who, html('span', {className:'receipt'}, 'Nr. ' + receiptNumber(job.id)));
  li.append(box, label);
  const ops = html('div', { className: 'ops' });
  for (const [op, count] of Object.entries(job.operations)) if (count > 0 && OP_LABEL[op]) ops.append(html('span', { className: `op ${op}` }, OP_LABEL[op]));
  const finish = html('button', { type: 'button', className: 'quiet small', title: 'Fjern afleveringen fra køen, når den er skåret eller graveret' }, 'Afslut');
  finish.addEventListener('click', () => reviewCompletion([job.id], [jobName(job)]));
  ops.append(finish);
  li.append(ops);
  const error = html('p', { className: 'job-error', role: 'status' });
  for (const image of job.images.filter((i) => !i.mode)) {
    const choice = html('div', { className: 'choice' });
    choice.append(html('p', {}, `Billedet «${image.name}» skal graveres. Vælg hvordan:`));
    const buttons = html('div', { className: 'buttons' });
    const raster = html('button', { type: 'button', title: 'Graveres som et gråtonebillede' }, 'Som foto');
    const vector = html('button', { type: 'button', title: 'Kun billedets konturer graveres som streger', disabled: !image.hasTrace }, 'Som streger');
    raster.addEventListener('click', () => chooseImage(job, image, 'raster', error));
    vector.addEventListener('click', () => chooseImage(job, image, 'vector', error));
    buttons.append(raster, vector);
    choice.append(buttons);
    li.append(choice);
  }
  li.append(error);
  box.addEventListener('change', async () => {
    error.textContent = '';
    if (box.checked) {
      const hadFocus = document.activeElement === box;
      const request = {};
      pendingDrawings.set(job.id, request);
      box.disabled = true;
      plateChanged(false);
      let failure = '';
      try {
        await addToPlate(job, request);
      } catch (e) {
        failure = e.message;
      }
      if (pendingDrawings.get(job.id) !== request) return;
      pendingDrawings.delete(job.id);
      // A filter or a fresh queue response may have replaced the original row.
      const current = $(box.id);
      if (current) {
        const row = current.closest('li.job');
        current.checked = plate.has(job.id);
        current.disabled = !current.checked && jobs.some(j => j.id === job.id && j.needsChoice);
        row.classList.toggle('on-plate', current.checked);
        row.querySelector('.job-error').textContent = failure;
      } else if (failure) {
        $('queue-error').textContent = 'Nr. ' + receiptNumber(job.id) + ' · ' + failure;
        $('queue-error').hidden = false;
      }
      plateChanged(false);
      if (hadFocus && document.activeElement === document.body && !$('station').hidden) {
        (current && !current.disabled ? current : $('search')).focus({preventScroll:true});
      }
    } else {
      removeFromPlate(job.id);
    }
  });
  return li;
}

async function chooseImage(job, image, mode, error) {
  try {
    plateChanged();
    await api(`/api/station/jobs/${job.id}/image-mode`, { imageId: image.id, mode });
    await loadJobs();
  } catch (e) {
    error.textContent = e.message;
  }
}

async function loadJobs() {
  const read = ++queueRead;
  $('refresh').setAttribute('aria-busy', 'true');
  try {
    const data = await api('/api/station/jobs');
    if (read !== queueRead || $('station').hidden) return;
    if (!Array.isArray(data?.jobs) || !data.jobs.every(job => typeof job?.id === 'string'
      && typeof job.classroom === 'string' && typeof job.project === 'string' && typeof job.student === 'string'
      && Array.isArray(job.images) && job.operations && typeof job.operations === 'object')) {
      throw new Error('Køen gav et ufuldstændigt svar.');
    }
    if (savedPlate && !await restorePlate(savedPlate, data.jobs, read)) return;
    if (read !== queueRead || $('station').hidden) return;
    jobs = data.jobs;
    $('queue-error').hidden = true;
    $('restore-reset').hidden = true;
    const ids = new Set(jobs.map((j) => j.id));
    for (const id of [...plate.keys()]) if (!ids.has(id)) removeFromPlate(id);
    renderJobs();
  } catch (e) {
    if (read !== queueRead || $('station').hidden) return;
    $('queue-error').textContent = (e.message || 'Køen svarer ikke.') + ' Vælg Opdatér for at hente køen igen.';
    $('queue-error').hidden = false;
    $('restore-reset').hidden = !savedPlate;
    renderNextStep();
  } finally {
    if (read === queueRead) $('refresh').removeAttribute('aria-busy');
  }
}

async function restorePlate(saved, available, read) {
  const ready = new Map();
  for (const previous of saved.items) {
    if (read !== queueRead || saved !== savedPlate) return false;
    const job = available.find(candidate => candidate.id === previous?.id);
    if (!job || job.needsChoice || ready.has(job.id) || ![previous.x, previous.y].every(Number.isFinite)
        || ![0, 90, 180, 270].includes(previous.rotation)) {
      throw new Error('En gemt opgave er ikke klar i køen.');
    }
    try {
      ready.set(job.id, await prepareItem(job, previous));
    } catch {
      throw new Error('Tegning nr. ' + receiptNumber(job.id) + ' kunne ikke hentes.');
    }
  }
  if (read !== queueRead || saved !== savedPlate || $('station').hidden) return false;
  const fragment = document.createDocumentFragment();
  for (const entry of ready.values()) fragment.append(entry.group);
  $('items').replaceChildren(fragment);
  plate.clear();
  for (const [id, entry] of ready) plate.set(id, entry.item);
  savedPlate = null;
  select(null);
  plateChanged(false);
  return true;
}

$('restore-reset').addEventListener('click', () => {
  if (!savedPlate || !window.confirm('Start med en tom plade? Den gemte placering fjernes fra denne computer. Afleveringerne bliver i køen.')) return;
  queueRead++;
  savedPlate = null;
  $('restore-reset').hidden = true;
  $('queue-error').hidden = true;
  plateChanged(false);
  $('refresh').focus();
  void loadJobs();
});

// --- materiale og handlinger --------------------------------------------------------
function renderMaterials() {
  const select = $('material');
  const cutting = html('optgroup', { label: 'Skæring og gravering' });
  const engraving = html('optgroup', { label: 'Kun gravering' });
  for (const m of state.materials) (m.cut ? cutting : engraving).append(html('option', { value: m.id }, m.name));
  select.replaceChildren(cutting, engraving);
  const saved = load('laserstation-materiale');
  select.value = state.materials.some((m) => m.id === saved) ? saved : (state.materials.find((m) => m.id === 'wood_3mm') || state.materials[0]).id;
  $('preset-source').textContent = `FLUX' egne indstillinger til ${state.bed.machine} fra ${state.presetSource.split(',')[0]}.`;
  renderPreset();
}

function renderPreset() {
  const material = currentMaterial();
  const info = $('preset-info');
  info.replaceChildren();
  const row = (title, preset, note) => {
    info.append(html('dt', {}, title));
    const dd = html('dd', {}, preset ? `${preset.power} % · ${preset.speed} mm/s${preset.repeat > 1 ? ` · ${preset.repeat} gange` : ''}` : 'Kan ikke bruges');
    if (preset) dd.append(html('small', {}, preset.name));
    if (note) dd.append(html('small', {}, note));
    info.append(dd);
  };
  row('Skæring', material.cutPreset);
  row('Gravering', material.engravePreset, 'Streger graveres højst med 50 mm/s.');
}

async function checkPlate() {
  const result = $('check-result');
  const request = payload();
  const fingerprint = JSON.stringify(request);
  const editSerial = plateEditSerial;
  busy = true;
  plateChanged(false);
  result.className = 'result';
  result.textContent = 'FLUX beregner laserjobbet …';
  try {
    const data = await api('/api/station/plate/check', request);
    if (editSerial !== plateEditSerial || fingerprint !== JSON.stringify(payload())) return;
    if (data.problems.length) {
      result.className = 'result warn';
      result.textContent = data.problems.join(' ');
    } else if (data.flux) {
      result.className = 'result ok';
      result.textContent = `Beregnet tid: ca. ${duration(data.flux.seconds)}. FLUX har lavet jobbet uden fejl.`;
    } else {
      result.className = 'result warn';
      result.textContent = data.fluxError || 'Tiden kunne ikke beregnes.';
    }
  } catch (e) {
    if (editSerial !== plateEditSerial || fingerprint !== JSON.stringify(payload())) return;
    result.className = 'result warn';
    result.textContent = e.message;
  } finally {
    busy = false;
    plateChanged(false);
  }
}

async function openPlate() {
  const result = $('open-result');
  const editSerial = plateEditSerial;
  busy = true;
  plateChanged(false);
  result.className = 'result';
  result.textContent = 'Gemmer pladen og åbner Beam Studio …';
  try {
    const data = await api('/api/station/plate/open', payload());
    const time = data.flux ? ` Beregnet tid: ca. ${duration(data.flux.seconds)}.` : '';
    result.className = data.opened ? 'result ok' : 'result warn';
    result.replaceChildren(
      document.createTextNode(data.opened ? `Pladen er åbnet i Beam Studio.${time} ` : `${data.openError || 'Beam Studio kunne ikke åbnes.'}${time} `),
      html('br'), html('code', {}, data.file),
    );
    if (!data.flux && data.fluxError) result.append(html('br'), document.createTextNode(data.fluxError));
    await loadState();
    if (data.opened && editSerial === plateEditSerial) deliveryState = 'beam';
  } catch (e) {
    result.className = 'result warn';
    result.textContent = e.message;
  } finally {
    busy = false;
    plateChanged(false);
  }
}

// Ét klik: lav laserfilen og send den. Laseren startes altid ved maskinen.
async function sendTransfer() {
  if (!state.directTransfer?.available || busy || !plate.size) return;
  const request = payload();
  const fingerprint = JSON.stringify(request);
  const editSerial = plateEditSerial;
  const changed = () => editSerial !== plateEditSerial || fingerprint !== JSON.stringify(payload());
  const result = $('transfer-result');
  deliveryState = null;
  busy = true;
  plateChanged(false);
  result.className = 'result';
  result.textContent = 'Laver laserfilen …';
  try {
    const prepared = await api('/api/station/transfer/prepare', request);
    if (changed()) return;
    result.textContent = 'Sender laserfilen …';
    // A timeout can still mean that the file arrived; never retry automatically.
    const data = await api('/api/station/transfer/send', payload({ transferId: prepared.transferId, confirmed: true }));
    if (changed()) return;
    result.className = data.sent ? 'result ok' : 'result warn';
    result.textContent = data.sent ? `Laserfilen er sendt${prepared.seconds == null ? '' : ` · ca. ${duration(prepared.seconds)}`}. Laseren er ikke startet. Start ved maskinen.` : 'Laserfilen blev ikke sendt.';
    if (data.sent) deliveryState = 'sent';
    loadState().catch(() => {});
  } catch (e) {
    if (changed()) return;
    result.className = 'result warn';
    result.textContent = `${e.message} Kontrollér laseren, og prøv igen, eller brug Åbn i Beam Studio.`;
  } finally {
    busy = false;
    plateChanged(false);
  }
}

function completionNames(last) {
  return last.ids.map((id, index) => {
    const job = jobs.find(job => job.id === id);
    return job ? jobName(job) : last.names?.length === last.ids.length ? last.names[index] : `Aflevering ${id.slice(0, 8).toUpperCase()}`;
  });
}

function renderLastPlate() {
  const last = state.lastPlate;
  $('done-step').hidden = !last;
  if (!last) return;
  $('done-list').replaceChildren(...completionNames(last).map((n) => html('li', {}, n)));
}

// Uden argumenter: den seneste plade. Ellers de afleveringer, der er valgt i køen.
function reviewCompletion(ids = state.lastPlate?.ids, names = state.lastPlate ? completionNames(state.lastPlate) : []) {
  if (busy || completing || !ids?.length) return;
  completionIds = [...ids];
  $('complete-list').replaceChildren(...ids.map((id, i) => {
    const name = names[i] || 'Aflevering';
    const number = receiptNumber(id);
    return html('li', {}, name === 'Aflevering ' + number ? name : name + ' · Nr. ' + number);
  }));
  $('complete-result').textContent = '';
  $('confirm-done').disabled = false;
  $('complete-dialog').showModal();
}

async function markDone() {
  if (busy || completing || !$('complete-dialog').open || !completionIds) return;
  const ids = [...completionIds];
  const result = $('done-result');
  completing = busy = true;
  $('complete-dialog').querySelectorAll('button').forEach(button => button.disabled = true);
  $('complete-result').textContent = 'Afslutter afleveringerne …';
  plateChanged(false);
  try {
    const data = await api('/api/station/plate/done', { ids });
    for (const id of ids) removeFromPlate(id);
    result.className = 'result ok';
    result.textContent = `${data.marked} ${data.marked === 1 ? 'aflevering er' : 'afleveringer er'} afsluttet. Historikken er bevaret.`;
    $('station-message').textContent = result.textContent;
    $('station-message').hidden = false;
    $('complete-dialog').close();
    completionIds = null;
    try {
      await loadState();
      await loadJobs();
    } catch {
      $('station-message').textContent += ' Oversigten kunne ikke opdateres. Opdatér køen før næste plade.';
    }
  } catch (e) {
    // Status may have been applied to only part of the plate. Reload the
    // persisted station state so a retry contains only unfinished jobs.
    try {
      await loadState();
      await loadJobs();
    } catch { /* Keep the current plate if the queue is still offline. */ }
    result.className = 'result warn';
    result.textContent = e.message;
    $('complete-result').textContent = `${e.message} Gå tilbage og kontrollér listen, før du prøver igen.`;
    completionIds = null;
  } finally {
    completing = busy = false;
    $('complete-dialog').querySelectorAll('button').forEach(button => button.disabled = false);
    $('confirm-done').disabled = !completionIds;
    plateChanged(false);
  }
}

async function autoPlace() {
  if (!plate.size) return;
  const sceneAtRequest = scene ? `${scene.id}:${scene.revision}` : null;
  const ids = [...plate.keys()];
  const fingerprint = JSON.stringify(payload());
  const editSerial = plateEditSerial;
  try {
    const data = await api('/api/station/place', { ids, ...(scene ? { sceneId: scene.id, sceneRevision: scene.revision } : {}) });
    if (editSerial !== plateEditSerial || fingerprint !== JSON.stringify(payload()) || sceneAtRequest !== (scene ? `${scene.id}:${scene.revision}` : null) || ids.join(',') !== [...plate.keys()].join(',')) return;
    for (const place of data.placements) {
      const item = plate.get(place.id);
      Object.assign(item, { x: place.x, y: place.y, rotation: place.rotation });
      updateItem(item);
    }
    plateChanged();
    if (data.unplaced.length) {
      const names = data.unplaced.map((id) => plate.get(id)?.short).filter(Boolean);
      setStatus(`Der var ikke plads til: ${names.join(', ')}. Tag dem af pladen og skær dem på en ny plade.`);
    }
  } catch (e) {
    if (editSerial !== plateEditSerial) return;
    setStatus(e.message);
  }
}

// --- materialefoto og lærerens områder -----------------------------------------------
function cloneRegions(regions) {
  return regions.map((r) => ({ id: r.id, source: r.source || 'manual', points: r.points.map((p) => [...p]), holes: (r.holes || []).map((h) => h.map((p) => [...p])) }));
}

function materialMessage(text, warn = false, id = 'region-result') {
  const node = $(id);
  node.textContent = text;
  node.className = `result${warn ? ' warn' : ''}`;
}

function renderMaterial() {
  const active = !!scene;
  if (active || photoData) $('photo-options').open = true;
  $('material-mode').textContent = active ? 'Materialefoto' : 'Manuel plade';
  $('material-mode').classList.toggle('approved', active);
  $('region-workflow').hidden = !active;
  $('calibration').hidden = !photoData;
  $('material-note').textContent = `Fotoet er en hjælp til placeringen. Du kan tegne brugbare områder og huller, hvis du vil. ${(scene?.warnings || []).join(' ')}`;
  $('material-clear').disabled = !active || busy;
  $('region-list').replaceChildren(...editingRegions.map((r, index) => {
    const li = html('li', { className: selectedRegion === r.id ? 'selected' : '' });
    const choose = html('button', { type: 'button', className: 'region-select' }, `Område ${index + 1} · tegnet · ${r.holes.length} udelukket`);
    choose.addEventListener('click', () => { selectedRegion = r.id; renderMaterial(); renderBed(); });
    const remove = html('button', { type: 'button', className: 'quiet small' }, 'Slet');
    remove.disabled = regionSaving;
    remove.addEventListener('click', () => { if (regionSaving) return; sceneSerial++; editingRegions.splice(index, 1); selectedRegion = null; saveRegions(); });
    li.append(choose, remove);
    return li;
  }));
  for (const [mode, id] of [['pick', 'region-pick'], ['usable', 'region-usable'], ['hole', 'region-hole']]) $(id).classList.toggle('active', regionMode === mode);
  $('region-finish').disabled = drawing.length < 3;
  $('region-undo').disabled = !drawing.length;
  $('region-instruction').textContent = regionMode === 'pick' ? 'Vælg et område for at flytte dets hjørner. Kontrollér kanter og huller.' : regionMode === 'hole' ? 'Vælg først et brugbart område, klik så mindst tre punkter inden i det, og afslut polygonen.' : 'Klik mindst tre punkter langs materialets brugbare kant, og afslut polygonen.';
  plateChanged(false);
}

function regionPath(points) { return points.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join(' ') + ' Z'; }
function renderRegions(svg) {
  const group = el('g', { id: 'material-regions' });
  for (const region of editingRegions) {
    const path = el('path', { class: `usable-region${region.id === selectedRegion ? ' selected' : ''}`, d: [regionPath(region.points), ...region.holes.map(regionPath)].join(' '), 'fill-rule': 'evenodd' });
    path.addEventListener('pointerdown', (event) => { if (regionMode === 'pick') { selectedRegion = region.id; renderMaterial(); renderBed(); event.stopPropagation(); } });
    group.append(path);
    region.holes.forEach((hole) => group.append(el('path', { class: 'excluded-region', d: regionPath(hole) })));
    if (region.id === selectedRegion && regionMode === 'pick') {
      const rings = [region.points, ...region.holes];
      rings.forEach((ring, ringIndex) => ring.forEach((point, vertexIndex) => {
        const handle = el('circle', { class: 'region-handle', cx: point[0], cy: point[1], r: 5, tabindex: 0, role: 'button', 'aria-label': `Flyt hjørne ${vertexIndex + 1}` });
        handle.addEventListener('pointerdown', (event) => { if (event.button !== 0 || regionSaving) return; handle.setPointerCapture(event.pointerId); event.stopPropagation(); });
        handle.addEventListener('pointermove', (event) => {
          if (!handle.hasPointerCapture(event.pointerId)) return;
          const p = svgPoint(event);
          ring[vertexIndex] = [Math.max(0, Math.min(state.bed.width, snap(p.x))), Math.max(0, Math.min(state.bed.height, snap(p.y)))];
          sceneSerial++;
          point[0] = ring[vertexIndex][0]; point[1] = ring[vertexIndex][1];
          handle.setAttribute('cx', point[0]); handle.setAttribute('cy', point[1]);
          path.setAttribute('d', [regionPath(region.points), ...region.holes.map(regionPath)].join(' '));
          plateChanged();
        });
        handle.addEventListener('pointerup', (event) => { if (handle.hasPointerCapture(event.pointerId)) { handle.releasePointerCapture(event.pointerId); saveRegions(); } });
        group.append(handle);
      }));
    }
  }
  if (drawing.length) group.append(el('polyline', { class: 'drawing-region', points: drawing.map((p) => p.join(',')).join(' ') }));
  svg.append(group);
}

function drawBedPoint(event) {
  if (regionMode === 'pick' || event.button !== 0 || !scene || regionSaving) return;
  const p = svgPoint(event);
  if (p.x < 0 || p.y < 0 || p.x > state.bed.width || p.y > state.bed.height) return;
  drawing.push([snap(p.x), snap(p.y)]);
  sceneSerial++;
  plateChanged();
  renderBed(); renderMaterial();
  event.preventDefault();
}

function finishRegion() {
  if (drawing.length < 3 || regionSaving) return;
  if (regionMode === 'hole') {
    const region = editingRegions.find((r) => r.id === selectedRegion);
    if (!region) { materialMessage('Vælg først et brugbart område.', true); return; }
    region.holes.push(drawing);
  } else {
    const id = `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    editingRegions.push({ id, source: 'manual', points: drawing, holes: [] });
    selectedRegion = id;
  }
  drawing = [];
  sceneSerial++;
  regionMode = 'pick';
  saveRegions();
}

async function saveRegions() {
  if (!scene || regionSaving) return;
  regionSaving = true;
  const serial = ++sceneSerial;
  const request = { sceneId: scene.id, revision: scene.revision, regions: cloneRegions(editingRegions) };
  plateChanged();
  renderBed(); renderMaterial();
  try {
    const data = await api('/api/station/material/regions', request);
    if (serial !== sceneSerial || scene?.id !== request.sceneId) return;
    scene = data.scene;
    editingRegions = cloneRegions(scene.regions || []);
    materialMessage('Områderne er gemt.');
    renderBed(); renderMaterial();
  } catch (e) {
    if (serial === sceneSerial) {
      editingRegions = cloneRegions(scene.regions || []);
      materialMessage(`${e.message} Områderne blev ikke gemt.`, true);
      renderBed();
    }
  } finally {
    regionSaving = false;
    renderMaterial();
  }
}

function renderPhotoPreview() {
  const preview = $('photo-preview');
  if (!photoData || !photoSize) return;
  preview.setAttribute('viewBox', `0 0 ${photoSize.width} ${photoSize.height}`);
  preview.replaceChildren(el('image', { href: photoData, width: photoSize.width, height: photoSize.height }), ...calibrationCorners.map((p, i) => el('circle', { cx: p[0], cy: p[1], r: Math.max(5, photoSize.width / 100), class: 'corner-mark' })));
  const labels = ['øverst venstre', 'øverst højre', 'nederst højre', 'nederst venstre'];
  $('calibration-step').textContent = calibrationCorners.length < 4 ? `Klik hjørne ${calibrationCorners.length + 1}: ${labels[calibrationCorners.length]}.` : 'Fire hjørner markeret. Vælg Brug foto.';
  $('photo-submit').disabled = calibrationCorners.length !== 4 || !Number.isFinite(Number($('material-height').value)) || Number($('material-height').value) < 0;
}

async function loadMaterialPhoto(file) {
  if (!file) return;
  const readSerial = ++photoReadSerial;
  sceneSerial++;
  plateChanged();
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 8 * 1024 * 1024) { materialMessage('Vælg et PNG- eller JPEG-foto på højst 8 MB.', true, 'photo-result'); return; }
  const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Fotoet kunne ikke læses.')); reader.readAsDataURL(file); });
  const image = await new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error('Fotoet kunne ikke åbnes.')); img.src = dataUrl; });
  if (readSerial !== photoReadSerial) return;
  photoData = dataUrl; photoSize = { width: image.naturalWidth, height: image.naturalHeight }; calibrationCorners = [];
  plateChanged();
  $('calibration').hidden = false;
  materialMessage('Markér alle fire pladehjørner på fotoet.', false, 'photo-result');
  renderPhotoPreview();
}

async function submitPhoto() {
  if (!photoData || calibrationCorners.length !== 4) return;
  const serial = ++sceneSerial;
  $('photo-submit').disabled = true;
  materialMessage('Kalibrerer fotoet …', false, 'photo-result');
  try {
    const data = await api('/api/station/material/image', { image: photoData, corners: calibrationCorners, heightMm: Number($('material-height').value), confirmed: true });
    if (serial !== sceneSerial) return;
    scene = data.scene; editingRegions = cloneRegions(scene.regions || []); selectedRegion = null; plateChanged();
    photoData = null; calibrationCorners = []; $('material-photo').value = '';
    materialMessage('Fotoet er lagt på pladen. Placér emnerne på det.', false, 'photo-result');
    renderMaterial(); renderBed();
  } catch (e) { if (serial === sceneSerial) materialMessage(e.message, true, 'photo-result'); renderPhotoPreview(); }
}

// --- login og opstart ----------------------------------------------------------------
function showLogin() {
  queueRead++;
  pendingDrawings.clear();
  jobs = [];
  $('job-list').replaceChildren();
  $('queue-error').hidden = true;
  $('queue-empty').hidden = true;
  $('restore-reset').hidden = true;
  $('refresh').removeAttribute('aria-busy');
  $('class-filter').replaceChildren(html('option', {value:'all'}, 'Alle klasser'));
  $('search').value = '';
  $('login-code').value = '';
  if ($('complete-dialog').open) $('complete-dialog').close();
  completionIds = null;
  $('loading').hidden = true;
  $('station').hidden = true;
  $('logout').hidden = true;
  $('login-panel').hidden = false;
  $('login-code').focus();
}

async function loadState() {
  const result = await api('/api/station/state');
  if (typeof result?.loggedIn !== 'boolean' || typeof result.bed?.machine !== 'string'
      || ![result.bed.width, result.bed.height].every(n => Number.isFinite(n) && n > 0)
      || (result.loggedIn && (typeof result.presetSource !== 'string' || !Array.isArray(result.materials)
          || !result.materials.length || !result.materials.every(m => m && typeof m.id === 'string')))) {
    throw new IncompleteStationState();
  }
  state = result;
  if (!$('station').hidden) plateChanged(false);
  if (state.materialScene?.id !== scene?.id || state.materialScene?.revision !== scene?.revision) {
    scene = state.materialScene || null;
    sceneSerial++;
    if (!$('station').hidden) plateChanged();
    editingRegions = cloneRegions(scene?.regions || []);
    selectedRegion = null;
    drawing = [];
    regionMode = 'pick';
    if (!$('station').hidden) { renderMaterial(); renderBed(); }
  }
  renderLastPlate();
  if (!$('station').hidden) renderNextStep();
  return state;
}

async function showStation() {
  $('loading').hidden = true;
  $('login-panel').hidden = true;
  $('station').hidden = false;
  $('logout').hidden = false;
  const saved = plate.size ? null : load(STORE_KEY);
  savedPlate = Array.isArray(saved?.items) && saved.items.length ? saved : null;
  renderMaterials();
  renderMaterial();
  renderBed();
  await loadJobs();
}

class IncompleteStationState extends Error {}
let starting = false;
async function start() {
  if (starting) return;
  starting = true;
  const retry = $('station-retry');
  retry.setAttribute('aria-disabled', 'true');
  $('station-loading-message').textContent = 'Åbner laserstationen …';
  $('loading').hidden = false;
  try {
    await loadState();
    $('machine-note').textContent = `${state.bed.machine} · ${state.bed.width} × ${state.bed.height} mm`;
    retry.hidden = true;
    if (state.loggedIn) {
      await showStation();
      if (!$('station').hidden && document.activeElement === document.body) $('next-action').focus();
    } else showLogin();
  } catch (error) {
    $('station').hidden = true;
    $('logout').hidden = true;
    $('login-panel').hidden = true;
    $('loading').hidden = false;
    $('station-loading-message').textContent = error instanceof IncompleteStationState
      ? 'Laserstationen gav et ufuldstændigt svar.'
      : 'Laserstationen svarer ikke. Kontrollér forbindelsen.';
    retry.hidden = false;
  } finally {
    retry.removeAttribute('aria-disabled');
    starting = false;
  }
}

$('station-retry').addEventListener('click', start);
$('maker-laser')?.addEventListener('maker:laser-open', () => {
  if (!$('loading').hidden && !$('station-retry').hidden) void start();
  else if (!$('login-panel').hidden) $('login-code').focus();
});

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  if (submit.disabled || starting) return;
  submit.disabled = true;
  $('login-error').textContent = '';
  const field = $('login-code');
  try {
    await api('/api/station/login', { code: field.value });
    field.value = '';
    $('login-panel').hidden = true;
    await start();
  } catch (e) {
    $('login-error').textContent = e.message;
    field.focus();
    field.select();
  } finally {
    submit.disabled = false;
  }
});

$('logout').addEventListener('click', async () => {
  await api('/api/station/logout', {}).catch(() => {});
  plate.clear();
  select(null);
  showLogin();
});

$('material').addEventListener('change', () => {
  store('laserstation-materiale', $('material').value);
  renderPreset();
  plateChanged();
});
$('refresh').addEventListener('click', loadJobs);
$('class-filter').addEventListener('change', renderJobs);
$('search').addEventListener('input', renderJobs);
$('auto-place').addEventListener('click', autoPlace);
$('rotate').addEventListener('click', () => { if (selected) rotate(plate.get(selected)); });
$('remove').addEventListener('click', () => { if (selected) removeFromPlate(selected); });
$('clear').addEventListener('click', () => {
  for (const id of [...plate.keys()]) removeFromPlate(id);
});
$('check').addEventListener('click', checkPlate);
$('send-transfer').addEventListener('click', sendTransfer);
$('open').addEventListener('click', openPlate);
$('mark-done').addEventListener('click', () => reviewCompletion());
$('confirm-done').addEventListener('click', markDone);
$('complete-dialog').addEventListener('cancel', event => { if (completing) event.preventDefault(); });
$('station-help').addEventListener('click', () => $('station-help-dialog').showModal());
$('next-action').addEventListener('click', locateNextStep);
document.querySelectorAll('[data-station-close]').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.stationClose === 'complete-dialog' && completing) return;
  $(button.dataset.stationClose).close();
}));
$('bed').addEventListener('pointerdown', (event) => { if (regionMode !== 'pick') drawBedPoint(event); else if (event.target === $('bed') || event.target.classList.contains('sheet')) select(null); });
$('material-photo').addEventListener('change', (event) => loadMaterialPhoto(event.target.files[0]).catch((e) => materialMessage(e.message, true, 'photo-result')));
$('photo-preview').addEventListener('pointerdown', (event) => {
  if (!photoData || calibrationCorners.length >= 4 || event.button !== 0) return;
  const point = $('photo-preview').createSVGPoint(); point.x = event.clientX; point.y = event.clientY;
  const p = point.matrixTransform($('photo-preview').getScreenCTM().inverse());
  if (p.x < 0 || p.y < 0 || p.x > photoSize.width || p.y > photoSize.height) return;
  calibrationCorners.push([Math.round(p.x), Math.round(p.y)]); renderPhotoPreview();
});
$('calibration-reset').addEventListener('click', () => { calibrationCorners = []; renderPhotoPreview(); });
$('calibration-cancel').addEventListener('click', () => { photoReadSerial++; sceneSerial++; photoData = null; photoSize = null; calibrationCorners = []; $('material-photo').value = ''; renderMaterial(); materialMessage('', false, 'photo-result'); });
$('material-height').addEventListener('input', renderPhotoPreview);
$('photo-submit').addEventListener('click', submitPhoto);
$('material-clear').addEventListener('click', async () => {
  try {
    await api('/api/station/material/clear', {});
    sceneSerial++; scene = null; editingRegions = []; selectedRegion = null; drawing = []; regionMode = 'pick';
    plateChanged();
    materialMessage('Materialefotoet er fjernet. Du arbejder nu på en manuel plade.'); renderMaterial(); renderBed();
  } catch (e) { materialMessage(e.message, true); }
});
for (const [id, mode] of [['region-pick', 'pick'], ['region-usable', 'usable'], ['region-hole', 'hole']]) {
  $(id).addEventListener('click', () => { drawing = []; regionMode = mode; renderMaterial(); renderBed(); });
}
$('region-finish').addEventListener('click', finishRegion);
$('region-undo').addEventListener('click', () => { drawing.pop(); renderBed(); renderMaterial(); });

setInterval(() => {
  if (!drag && !busy && document.visibilityState === 'visible' && !$('maker-laser')?.hidden
      && !$('station').hidden && !$('refresh').hasAttribute('aria-busy')) loadJobs();
}, 30000);

start();

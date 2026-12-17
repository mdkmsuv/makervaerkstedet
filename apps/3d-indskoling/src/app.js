import { printFlow } from './print.js';
import { laserFlow } from './laser.js';
import { decorationGuide, layerSample } from './decoration.js';
import { startMark, lesson } from './lesson.js';
import {
  gapHint,
  bridgeHints,
  setup,
  artwork,
  item,
  preview,
  contains,
  shift,
  bounds,
  stroke,
  fillHole,
  ink,
  supported,
  erase,
  svgD,
  stl,
  union,
  area,
  vector,
  rnd,
} from './geometry.js';
import { shapeOptions, makeIdeas } from './ideas.js';
import { icons, icon } from './icons.js';
import { camera } from './view.js';
import { attach, checkSize, hosted } from './project.js';
const $ = (id) => document.getElementById(id);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const checked = (b, v) => b.setAttribute('aria-pressed', String(v));
const bind = (id, fn) => ($(id).onclick = fn);
let timer;
function tell(msg) {
  clearTimeout(timer);
  $('toast').hidden = false;
  $('toast').textContent = msg;
  timer = setTimeout(() => ($('toast').hidden = true), 3400);
}
async function boot() {
  icons();
  await setup();
  const ideas = makeIdeas(),
    shapes = shapeOptions(),
    view = camera($('world'));
  const tools = [
    ['pencil', 'Tegn'],
    ['fill', 'Fyld'],
    ['relief', 'Pynt'],
    ['erase', 'Visk ud'],
    ['shapes', 'Flere'],
  ];
  const d = $('drawing'),
    dlg = $('dialog');
  let cursor = [60, 50],
    moving = -1;
  const narrow = window.matchMedia('(max-width:770px)');
  const edit = document.querySelector('.edit');
  function positionSteps() {
    if (narrow.matches) edit.after($('toast'));
    else document.body.append($('toast'));
    for (const steps of [$('steps'), $('ornamentHelp')]) {
      if (narrow.matches) edit.querySelector('.panelHead').after(steps);
      else $('rotate').before(steps);
    }
  }
  function returnToDrawing() {
    if (narrow.matches) edit.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  // Keep the drawing visible if a child has just scrolled down to the 3D view.
  for (const id of ['tools', 'pop', 'brushes', 'layers', 'ornamentHelp']) {
    $(id).addEventListener('click', returnToDrawing);
  }
  $('switch').addEventListener('click', () => {
    if (narrow.matches)
      document.querySelector('.preview').scrollIntoView({ block: 'center', behavior: 'instant' });
  });
  positionSteps();
  narrow.addEventListener('change', positionSteps);
  const start = () => ({ items: [], height: 12 });
  const lessonOptions = window.ElevhubApp?.lesson;
  let tracingAllowed = lessonOptions?.tegn_efter !== false;
  let doc = start(),
    guide = 0,
    showGuide = tracingAllowed,
    layer = 0,
    helpPynt = tracingAllowed,
    split = false,
    tips = [];
  const examples = ideas.map((o) => union(o.items));
  const outlines = examples.map(svgD);
  const markers = examples.map((loops) => startMark(loops.flat()));
  const challenges = [
    'Giv din dino et ansigt.',
    'Lav dine egne solstråler.',
    'Byg en rude til piloten.',
    'Find på et ansigt til katten.',
    'Lav et mønster på bladene.',
    'Tegn et bogstav i hjertet.',
  ];
  const hole = shapes.length - 1;
  const sampleLayers = ideas.map(layerSample);
  function show(items) {
    const sample = showGuide && !items.length;
    $('figureTitle').textContent = sample ? 'Eksempel' : 'Min figur';
    $('rotate').hidden = $('cam').hidden = !(sample || items.length);
    $('empty3').hidden = sample || !!items.length;
    const current = sample ? ideas[guide].items : items;
    $('layerNames').classList.toggle('sampleLayers', sample);
    $('nameBase').disabled = $('nameTop').disabled = sample;
    const visible = !!current.length;
    $('split').disabled = !visible && !split;
    $('rotate').hidden = split || !visible;
    view.set(sample && split ? sampleLayers[guide] : current, doc.height, wood);
    separateView(current.some((o) => o.level > 0));
  }
  function plot(items) {
    const outline =
      showGuide && (!layer || !items.length)
        ? `<path id="guideLines" d="${outlines[guide]}" stroke="#8688ad" stroke-width=".92" stroke-linecap="round" stroke-dasharray="1.7 2" fill="none"/>`
        : '';
    const marks = tips
      .map(
        (pair) =>
          `<path d="M${pair.join('L')}" stroke-dasharray="1.4 1.4"/>` +
          pair.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.1" fill="#ffe5ab"/>`).join(''),
      )
      .join('');
    d.innerHTML =
      outline +
      (showGuide && !items.length && tool === 'pencil' ? markers[guide] : '') +
      artwork(items) +
      (layer && helpPynt && tool === 'relief' && items.length
        ? decorationGuide(items, showGuide ? ideas[guide].name : null)
        : '') +
      `<g id="tips" fill="none" stroke="#ad4a0b" stroke-width=".9">${marks}</g>`;
  }
  let prev = [],
    next = [],
    tool = 'pencil',
    brush = 1,
    stamp = 0,
    wood = false,
    drag = null,
    changed = 0,
    snapshot = doc,
    editingHeight = false;
  const radius = () => [0.95, 2.1, 4.2][brush];

  function button(container, markup, fn, label) {
    const b = document.createElement('button');
    b.innerHTML = markup;
    if (label) {
      b.title = label;
      b.setAttribute('aria-label', label);
    }
    b.onclick = fn;
    container.append(b);
    return b;
  }
  function state() {
    $('undo').disabled = !prev.length;
    $('redo').disabled = !next.length;
    $('finish').disabled = !doc.items.length;
    $('empty').hidden = showGuide || !!doc.items.length;
    checked($('free'), !showGuide);
    checked($('guide'), showGuide);
    checked($('baseLayer'), !layer);
    checked($('topLayer'), !!layer);
    checked($('nameBase'), !layer);
    checked($('nameTop'), !!layer);
    const base = doc.items.filter((o) => !o.level),
      ornaments = doc.items.filter((o) => o.level);
    $('baseLayer').querySelector('.mini').innerHTML =
      (base.length ? preview(base) : icon('short')) + (layer ? icon('lock') : '');
    $('topLayer').querySelector('.mini').innerHTML = ornaments.length ? preview(ornaments) : icon('relief');
    d.dataset.layer = layer;
    $('hintPynt').innerHTML = icon('eye') + (helpPynt ? 'Skjul hjælp' : 'Vis prikker');
    checked($('hintPynt'), helpPynt);
    $('hintPynt').hidden = !doc.items.length;
    $('ornamentHelp').hidden = tool !== 'relief';
    $('height').value = doc.height;
    $('height').style.setProperty('--at', ((doc.height - 2) / 23) * 100 + '%');
    $('height').setAttribute('aria-valuetext', doc.height + ' millimeter');
    $('lower').disabled = doc.height <= 2;
    $('higher').disabled = doc.height >= 25;
    for (const [i, b] of [...$('ideas').children].entries()) checked(b, showGuide && guide === i);
    if (
      hosted &&
      Date.now() - changed < 1000 &&
      window.ElevhubProjectSession?.saveState()?.ready &&
      !$('status').classList.contains('error')
    )
      $('status').textContent = 'Ændringer venter på at blive gemt.';
  }
  function steps() {
    $('steps').hidden = !showGuide || !!layer;
    if (!showGuide || layer) return;
    const built = doc.items.some((o) => o.level > 0 || o.solid);
    const closed = !built && union(doc.items).some((loop) => area(loop) < 0);
    const active = built ? 2 : closed ? 1 : 0;
    [...$('steps').children].forEach((el, i) =>
      el.setAttribute('aria-current', i === active ? 'step' : 'false'),
    );
  }
  function render() {
    plot(doc.items);
    steps();
    drawCursor();
    show(doc.items);
    state();
  }
  function remember(old) {
    prev.push(old);
    if (prev.length > 60) prev.shift();
    next = [];
    changed = Date.now();
  }
  function commit(v) {
    if (!checkSize(v.items)) {
      tell('Arket er fyldt. Gem det, eller visk lidt ud.');
      render();
      return;
    }
    remember(doc);
    doc = v;
    tips = [];
    render();
  }
  function put(items) {
    commit({ ...doc, items });
  }
  function select(t) {
    if (drag) cancel();
    if (t === 'relief') layer = 1;
    if (t === 'pencil' || t === 'fill') layer = 0;
    tool = t;
    moving = -1;
    d.dataset.tool = t;
    $('brush').hidden = true;
    [...$('tools').children].forEach((b, i) =>
      checked(b, t === tools[i][0] || (t === 'move' && tools[i][0] === 'shapes')),
    );
    $('pop').hidden = true;
    plot(doc.items);
    drawCursor();
    steps();
    state();
  }
  function refreshBrush() {
    [...$('brushes').children].forEach((b, i) => checked(b, i === brush));
  }
  const activate = (i = -1) => {
    if (i >= 0) stamp = i;
    [...$('pop').children].forEach((b, j) => checked(b, j === stamp));
  };
  tools.forEach(([key, text]) =>
    button($('tools'), icon(key) + text, () => {
      const open = $('pop').hidden;
      select(key === 'shapes' ? (layer ? 'relief' : 'pencil') : key);
      $('toast').hidden = true;
      if (key === 'shapes') {
        $('pop').hidden = !open;
        activate();
      }
      if (key === 'fill') tell('Tryk i midten.');
      if (key === 'relief') pyntMessage();
      if (key === 'erase' && layer) tell('Du visker kun pynt ud.');
    }),
  );
  function pyntMessage() {
    if (!doc.items.length) return tell('Tegn bunden først.');
    if (!doc.items.some((o) => o.solid || o.level) && union(doc.items).some((loop) => area(loop) < 0))
      return tell('Tryk på Fyld først.');
    if (!d.querySelector('#pyntGuide')) return tell('Tegn pynt på din figur.');
    tell(
      showGuide && ideas[guide].name === 'Raket'
        ? 'Tegn det runde vindue.'
        : 'Tryk på prikkerne. Tegn efter stregen.',
    );
  }
  bind('baseLayer', () => {
    select('pencil');
    $('toast').hidden = true;
  });
  bind('topLayer', () => {
    select('relief');
    pyntMessage();
  });
  bind('hintPynt', () => {
    helpPynt = !helpPynt;
    select('relief');
    if (helpPynt) pyntMessage();
    else $('toast').hidden = true;
  });
  // A browser may suppress the click on the first quick tap after a swipe.
  // Activate a single stationary touch on release, keeping normal keyboard clicks.
  for (const group of [$('tools'), $('steps'), $('pop'), $('brushes'), $('layers'), $('drawMode')]) {
    let tap;
    group.addEventListener(
      'touchstart',
      (e) => {
        tap = e.touches.length === 1 ? e.touches[0] : null;
      },
      { passive: true },
    );
    group.addEventListener(
      'touchend',
      (e) => {
        const b = e.target.closest('button'),
          pt = e.changedTouches[0];
        if (
          b &&
          tap &&
          e.cancelable &&
          !e.touches.length &&
          Math.hypot(pt.clientX - tap.clientX, pt.clientY - tap.clientY) < 12
        ) {
          e.preventDefault();
          b.click();
        }
        tap = null;
      },
      { passive: false },
    );
  }
  for (const b of $('steps').children)
    b.onclick = () => {
      $('tools').children[tools.findIndex(([k]) => k === b.dataset.i)].click();
      returnToDrawing();
    };
  shapes.forEach(([name, pts], i) =>
    button(
      $('pop'),
      `<svg viewBox="-16 -16 32 32" aria-hidden="true"><path d="${svgD([pts])}" fill="${i === hole ? 'white' : ink}" stroke="#312545" stroke-width="1.25"/></svg>${name}`,
      () => {
        activate(i);
        select('shapes');
        d.focus({ preventScroll: true });
        tell(
          i === hole
            ? layer
              ? 'Lav et hul i pynten.'
              : 'Tryk, hvor hullet skal være.'
            : 'Hold nede, og træk.',
        );
      },
    ),
  );
  const move = button($('pop'), icon('move') + 'Flyt', () => {
    select('move');
    d.focus({ preventScroll: true });
    tell('Træk i en del.');
  });
  move.className = 'moveChoice';
  [7, 13, 21].forEach((s, i) =>
    button(
      $('brushes'),
      `<span style="width:${s}px;height:${s}px"></span>`,
      () => {
        brush = i;
        refreshBrush();
        if (tool !== 'erase') select(layer ? 'relief' : 'pencil');
      },
      ['Tynd streg', 'Mellem streg', 'Tyk streg'][i],
    ),
  );
  function drawingMode(guided, i = guide, fromIdea = false) {
    if (guided && !tracingAllowed) return;
    showGuide = guided;
    guide = i;
    helpPynt = guided;
    tips = [];
    select('pencil');
    $('toast').hidden = true;
    if (guided && fromIdea) tell(challenges[i]);
    if (!doc.items.length) mode(false);
    render();
    returnToDrawing();
  }
  ideas.forEach((o, i) => button($('ideas'), preview(o.items) + o.name, () => drawingMode(true, i, true)));
  bind('free', () => drawingMode(false));
  bind('guide', () => drawingMode(true));
  function applyTracingChoice(allowed) {
    tracingAllowed = allowed;
    const footer = $('ideas').closest('footer');
    const focused = document.activeElement;
    if (!allowed && (focused === $('guide') || footer.contains(focused))) {
      $('free').focus({ preventScroll: true });
    }
    $('guide').hidden = $('guide').disabled = footer.hidden = !allowed;
    if (!allowed && showGuide) {
      // The teacher changes the overlay only. Retain the child's layer, tool and history.
      showGuide = false;
      helpPynt = false;
      $('toast').hidden = true;
      if (!doc.items.length && split) mode(false);
    }
  }
  let checkingChoice = false;
  async function checkTracingChoice() {
    if (checkingChoice || document.hidden || drag || editingHeight) return;
    checkingChoice = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch('/_elevhub/valg.json', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) return;
      const { tegn_efter } = await response.json();
      if (typeof tegn_efter !== 'boolean' || tegn_efter === tracingAllowed || drag || editingHeight) return;
      applyTracingChoice(tegn_efter);
      render();
    } catch {
      // Keep the last confirmed choice while the local service is unavailable.
    } finally {
      clearTimeout(timeout);
      checkingChoice = false;
    }
  }
  function mode(isWood, showLayers = false) {
    split = showLayers;
    checked($('split'), split);
    document.querySelector('.separation').hidden = !split;
    $('stage').classList.toggle('split', split);
    wood = isWood;
    checked($('three'), !wood && !split);
    checked($('wood'), wood);
    $('stage').classList.toggle('wood', wood);
    document.querySelector('.modelslider').hidden = wood || split;
    document.querySelector('.woodinfo').hidden = !wood;
    show(doc.items);
    view.resetView();
  }
  bind('three', () => mode(false));
  bind('split', () => {
    $('spread').value = 100;
    mode(false, true);
    if ($('spread').disabled) tell('Du har en bund. Tegn pynt ovenpå.');
  });
  function separateView(hasPynt) {
    const value = Number($('spread').value) / 100;
    $('spread').style.setProperty('--at', value * 100 + '%');
    view.separate(split ? value : null);
    $('layerNames').hidden = !split || (value < 0.15 && hasPynt) || (!doc.items.length && !showGuide);
    $('layerNames').classList.toggle('onlyBase', !hasPynt);
    $('nameTop').textContent = hasPynt ? '2 · Pynt' : '+ Pynt';
    $('layerNames').style.setProperty('--shift', value * 20 + '%');
    $('together').disabled = $('apart').disabled = $('spread').disabled = !hasPynt;
    $('spread').setAttribute(
      'aria-valuetext',
      !hasPynt
        ? 'Kun bund'
        : value === 0
          ? 'Samlet'
          : value === 1
            ? 'Skilt ad'
            : Math.round(value * 100) + ' procent',
    );
  }
  const spread = (n) => {
    $('spread').value = n;
    separateView(doc.items.some((o) => o.level > 0) || (showGuide && !doc.items.length));
  };
  bind('nameBase', () => $('baseLayer').click());
  bind('nameTop', () => $('topLayer').click());
  bind('apart', () => spread(100));
  bind('together', () => spread(0));
  $('spread').oninput = (e) => spread(Number(e.target.value));
  bind('wood', () => mode(true));
  bind('home', view.resetView);
  bind('plus', () => view.magnify(1.22));
  bind('minus', () => view.magnify(1 / 1.22));
  const setH = (h) => commit({ ...doc, height: clamp(h, 2, 25) });
  bind('higher', () => setH(doc.height + 1));
  bind('lower', () => setH(doc.height - 1));
  $('height').oninput = (e) => {
    if (!editingHeight) remember(doc);
    editingHeight = true;
    changed = Date.now();
    doc = { ...doc, height: Number(e.target.value) };
    show(doc.items);
    state();
  };
  $('height').onchange = $('height').onblur = () => (editingHeight = false);
  function undo(a, b) {
    if (drag || !a.length) return;
    moving = -1;
    tips = [];
    b.push(doc);
    doc = a.pop();
    changed = Date.now();
    render();
    view.resetView();
  }
  bind('undo', () => undo(prev, next));
  bind('redo', () => undo(next, prev));
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      select(layer ? 'relief' : 'pencil');
      cancel();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const key = e.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        e.preventDefault();
        $(key === 'y' || e.shiftKey ? 'redo' : 'undo').click();
      }
      if (!hosted && ['s', 'o'].includes(key)) {
        e.preventDefault();
        if (key === 's') saveFile();
        else $('file').click();
      }
    }
  });
  function coords(e) {
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(d.getScreenCTM().inverse());
    return [rnd(clamp(pt.x, 0, 120)), rnd(clamp(pt.y, 0, 100))];
  }
  function hit(x, y, onlyLayer = false) {
    return doc.items.findLastIndex((o) => (!onlyLayer || o.level === layer) && contains(o.loops, x, y));
  }
  function ghost(x, y, e) {
    const size = d.getScreenCTM().a;
    const el = $('brush'),
      r = tool === 'erase' ? radius() * 1.7 : radius();
    el.hidden = !(tool === 'erase' || tool === 'pencil' || tool === 'relief') || e.pointerType === 'touch';
    el.style.width = el.style.height = r * 2 * size + 'px';
    el.style.background = tool === 'erase' ? (layer ? 'transparent' : '#ffffffbd') : ink;
    let rect = $('sheet').getBoundingClientRect();
    el.style.top = e.clientY - rect.top + 'px';
    el.style.left = e.clientX - rect.left + 'px';
  }
  function result() {
    const { pts, index, type, which, r } = drag,
      [x, y] = pts[0],
      [u, v] = pts.at(-1),
      list = doc.items;
    if (type === 'move') {
      const a = bounds([list[index]]);
      return supported(
        list.map((o, i) =>
          i === index ? shift(o, clamp(u - x, -a.l, 120 - a.r), clamp(v - y, -a.t, 100 - a.b)) : o,
        ),
      );
    }
    if (type === 'erase') return erase(list, stroke(pts, r * 1.7), drag.layer);
    let loops;
    if (type === 'shapes') {
      const dist = Math.hypot(u - x, v - y);
      const z = which === hole ? 1 : dist < 3 ? 1 : clamp(dist / 13, 0.35, 2.5);
      const mx = which === hole ? 3 : 15 * z;
      loops = [
        shapes[which][1].map(([a, b]) => [
          rnd(a * z + clamp(x, mx, 120 - mx)),
          rnd(b * z + clamp(y, mx, 100 - mx)),
        ]),
      ];
      if (which === hole) return erase(list, loops, drag.layer);
    } else loops = stroke(pts, r);
    if (drag.layer) return supported([...list, item(loops, 1)]);
    const piece = item(loops);
    if (type === 'shapes') piece.solid = true;
    return [...list.filter((o) => !o.level), piece, ...list.filter((o) => o.level)];
  }
  let lastDraw = 0;
  function live() {
    const { pts, type, r } = drag;
    const now = performance.now();
    if (type === 'pencil' || type === 'relief' || (type === 'erase' && !drag.layer)) {
      let p = pts.length === 1 ? [pts[0], [pts[0][0] + 0.01, pts[0][1]]] : pts;
      let path = d.querySelector('#draft');
      if (!path) {
        path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.id = 'draft';
        d.append(path);
      }
      path.setAttribute(
        'style',
        `stroke:${type === 'erase' ? 'white' : type === 'relief' ? '#086859' : ink};stroke-width:${type === 'erase' ? r * 3.4 : r * 2};stroke-linecap:round;stroke-linejoin:round;fill:none`,
      );
      path.setAttribute('d', 'M' + p.join('L'));
      if (now - lastDraw < 116) return;
    }
    const v = result();
    if (['move', 'shapes'].includes(type) || (type === 'erase' && drag.layer)) plot(v);
    if (now - lastDraw > 96) {
      lastDraw = now;
      show(v);
    }
  }
  function paint(x, y) {
    const list = doc.items;
    if (hit(x, y) !== -1) {
      tell('Her er allerede fyldt. Prøv Pynt.');
      return;
    }
    const loop = fillHole(list, x, y);
    if (loop) {
      const piece = item([loop]);
      piece.solid = true;
      put([piece, ...list]);
      tell('Prøv Pynt.');
      return;
    }
    const ends = gapHint(list, x, y);
    if (ends) {
      tips = [ends];
      select('pencil');
      render();
      tell('Tegn fra prik til prik.');
      return;
    }
    tell('Tegn hele vejen rundt først.');
  }
  function drawCursor() {
    d.querySelector('#cursor')?.remove();
    d.insertAdjacentHTML(
      'beforeend',
      `<g id="cursor" transform="translate(${cursor.join(' ')})" fill="none" stroke="#262438" stroke-width=".58"><circle r="3" stroke="white" stroke-width="1.5"/><circle r="3"/><path d="M-5 0H5M0 -5V5"/></g>`,
    );
  }
  d.onfocus = drawCursor;
  d.onkeydown = (e) => {
    if (
      drag ||
      e.ctrlKey ||
      e.metaKey ||
      !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(e.key)
    )
      return;
    e.preventDefault();
    $('toast').hidden = true;
    const [x, y] = cursor;
    if (e.key.startsWith('Arrow')) {
      const step = e.shiftKey ? 5 : 1;
      const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
      const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
      cursor = [clamp(x + dx, 0, 120), clamp(y + dy, 0, 100)];
      if (tool === 'move' && moving >= 0 && doc.items[moving]) {
        const a = bounds([doc.items[moving]]);
        put(
          supported(
            doc.items.map((o, i) =>
              i === moving ? shift(o, clamp(dx, -a.l, 120 - a.r), clamp(dy, -a.t, 100 - a.b)) : o,
            ),
          ),
        );
      }
      drawCursor();
      return;
    }
    if (tool === 'fill') return paint(x, y);
    if (tool === 'move') {
      moving = moving < 0 ? hit(x, y, true) : -1;
      tell(moving < 0 ? 'Vælg en del med Enter.' : 'Flyt med pilene. Tryk Enter, når du er klar.');
      return;
    }
    if (tool === 'relief' && hit(x, y) === -1) {
      tell(!doc.items.length ? 'Tegn bunden først.' : 'Tegn på din figur.');
      return;
    }
    if (tool === 'shapes' && stamp === hole && hit(x, y) < 0) {
      tell('Sæt hullet inde i din figur.');
      return;
    }
    drag = { pts: [cursor], type: tool, which: stamp, r: radius(), layer };
    const v = result();
    drag = null;
    if (JSON.stringify(v) === JSON.stringify(doc.items)) {
      if (layer && tool === 'erase') tell('Her er ingen pynt.');
      return;
    }
    put(v);
    if (tool === 'shapes' && stamp !== hole) {
      select('move');
      moving = doc.items.findLastIndex((o) => o.level === layer);
      tell('Flyt med pilene. Tryk Enter, når du er klar.');
    }
  };
  d.onpointerdown = (e) => {
    if (drag || !e.isPrimary || e.button !== 0) return;
    $('pop').hidden = true;
    d.querySelector('#startMark')?.remove();
    $('toast').hidden = true;
    const [x, y] = coords(e),
      i = hit(x, y, tool === 'move');
    cursor = [x, y];
    moving = -1;
    if (tool === 'fill') {
      paint(x, y);
      return;
    }
    if (tool === 'move' && i < 0) {
      tell('Tryk på den del, du vil flytte.');
      return;
    }
    if (tool === 'relief' && hit(x, y) === -1) {
      tell(!doc.items.length ? 'Tegn bunden først.' : 'Tegn på din figur.');
      return;
    }
    if (tool === 'shapes' && stamp === hole && i < 0) {
      tell('Sæt hullet inde i din figur.');
      return;
    }
    drag = { id: e.pointerId, pts: [[x, y]], index: i, type: tool, which: stamp, r: radius(), layer };
    d.setPointerCapture(e.pointerId);
    $('empty').hidden = true;
    if (tool !== 'shapes' || stamp === hole) live();
  };
  d.onpointermove = (e) => {
    const [x, y] = coords(e);
    ghost(x, y, e);
    if (!drag || drag.id !== e.pointerId) return;
    const last = drag.pts.at(-1);
    if (Math.hypot(x - last[0], y - last[1]) < 0.32 || drag.pts.length > 1800) return;
    drag.pts.push([x, y]);
    live();
  };
  d.onpointerleave = () => ($('brush').hidden = true);
  d.onpointerup = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const end = coords(e),
      last = drag.pts.at(-1);
    if (Math.hypot(end[0] - last[0], end[1] - last[1]) > 0.32) drag.pts.push(end);
    if (
      (drag.type === 'pencil' && drag.pts.length === 1) ||
      (drag.type === 'shapes' &&
        drag.which !== hole &&
        Math.hypot(...drag.pts.at(-1).map((a, i) => a - drag.pts[0][i])) < 3)
    ) {
      cancel();
      tell(tool === 'shapes' ? 'Træk fra midten og ud for at lave en form.' : 'Hold nede, og træk en streg.');
      return;
    }
    const v = result();
    const t = drag.type;
    drag = null;
    $('brush').hidden = true;
    if (JSON.stringify(v) !== JSON.stringify(doc.items)) put(v);
    else {
      render();
      if (layer && t === 'erase') tell('Her er ingen pynt.');
    }
    if (t === 'shapes') select('move');
  };
  function cancel() {
    if (drag) {
      drag = null;
      render();
    }
    $('brush').hidden = true;
  }
  d.onpointercancel = d.onlostpointercapture = cancel;
  window.addEventListener('blur', cancel);
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#pop,#tools')) $('pop').hidden = true;
  });
  const printing = import.meta.website ? null : printFlow(download);
  const laser = import.meta.website ? null : laserFlow(dlg, modal);
  function load(v, example = false) {
    laser?.reset();
    printing?.reset();
    dlg.replaceChildren();
    guide = 0;
    showGuide = example && tracingAllowed;
    helpPynt = showGuide;
    layer = 0;
    tips = [];
    stamp = 0;
    $('status').classList.remove('error');
    drag = null;
    cursor = [60, 50];
    moving = -1;
    doc = v;
    snapshot = v;
    prev = [];
    next = [];
    changed = 0;
    editingHeight = false;
    brush = 1;
    refreshBrush();
    if (dlg.open) dlg.close();
    $('toast').hidden = true;
    select('pencil');
    mode(false);
    render();
  }
  let firstReset = true;
  const adapter = attach({
    get: () => doc,
    load: (v, reset) => {
      load(v, reset && firstReset);
      firstReset = false;
    },
    prepare: () => {
      printing?.prepare();
      laser?.prepare();
    },
    idle: () => !printing?.busy() && !laser?.busy() && !drag && !editingHeight && Date.now() - changed > 850,
  });
  function modal(title, html = '') {
    if (dlg.open) dlg.close();
    $('toast').hidden = true;
    dlg.innerHTML = `<div class="row"><h2 id="modalTitle">${title}</h2><button id="close" aria-label="Luk">${icon('close')}</button></div>${html}`;
    bind('close', () => dlg.close());
    dlg.showModal();
  }
  function option(i, title, text, fn) {
    const b = button(dlg, icon(i) + `<span><b>${title}</b><small>${text}</small></span>`, fn);
    b.className = 'choice';
    return b;
  }
  function confirmChange(title, description, fn, label) {
    modal(
      title,
      `<p>${description}</p><div class="row"><button id="keep" class="light">Tilbage</button><button id="ok" class="primary">${label}</button></div>`,
    );
    bind('keep', () => dlg.close());
    bind('ok', () => {
      dlg.close();
      fn();
    });
  }
  function download(blob, suffix) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download =
      (adapter.name() || 'Min figur')
        .replace(/[^a-zA-Z0-9æøåÆØÅ _-]/g, '')
        .trim()
        .slice(0, 75) + suffix;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  function saveFile() {
    download(adapter.export(), adapter.extension);
    snapshot = doc;
    tell('Din tegning er hentet.');
  }
  if (!hosted) {
    bind('open', () => {
      modal('Mine projekter');
      option('folder', 'Åbn en tegning', 'Tegn videre', () => {
        $('file').click();
      });
      option('download', 'Gem min tegning', 'Gem på computeren', () => {
        dlg.close();
        saveFile();
      });
      if (import.meta.website)
        dlg.insertAdjacentHTML(
          'beforeend',
          '<p class="note">Udviklet af Mathias Kusk Damgaard. Kreditering: Klostermarksskolen. <a href="kildekode.zip" download>Kildekode og licenser · GPL-3.0-or-later</a></p>',
        );
    });
    $('file').onchange = async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        await adapter.validateImport(f);
        const open = async () => {
          await adapter.import(f);
          tell('Din tegning er åben.');
        };
        if (doc !== snapshot)
          confirmChange(
            'Åbn tegningen?',
            'Det, du lige har tegnet, er ikke gemt. Åbn kun, hvis du vil erstatte det.',
            open,
            'Åbn',
          );
        else await open();
      } catch (err) {
        modal('Filen kunne ikke åbnes');
        const p = document.createElement('p');
        p.textContent = err.message;
        dlg.append(p);
      }
    };
    window.addEventListener('beforeunload', (e) => {
      if (doc !== snapshot) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }
  bind('new', async () => {
    if (hosted) {
      firstReset = false;
      const s = window.ElevhubProjectSession;
      if (s && (await s.finish())) await s.begin();
      return;
    }
    if (doc === snapshot) load(start());
    else
      confirmChange(
        'Nyt projekt?',
        'Du kan få tegningen tilbage med Fortryd.',
        () => {
          showGuide = false;
          helpPynt = false;
          layer = 0;
          mode(false);
          commit(start());
          view.resetView();
          select('pencil');
        },
        'Nyt projekt',
      );
  });
  function help() {
    modal(layer ? 'Sådan laver du pynt' : 'Se her');
    lesson(dlg, !!layer);
  }
  bind('help', help);
  bind('showPynt', help);
  bind('finish', () => {
    if (!doc.items.length) return;
    const a = bounds(doc.items),
      parts = union(doc.items).filter((l) => area(l) > 0).length;
    const mm = (n) => n.toLocaleString('da-DK', { maximumFractionDigits: 1 });
    const height = doc.height;
    modal(
      'Min figur',
      `<div class="sample">${preview(doc.items)}</div>${parts > 1 ? `<p class="warning">Du har ${parts} dele. Skal de hænge sammen?</p>` : ''}`,
    );
    if (parts > 1 && parts <= 60)
      option('pencil', 'Vis hvor', 'Tegn en bro mellem delene.', () => {
        tips = bridgeHints(doc.items) || [];
        dlg.close();
        select('pencil');
        render();
        returnToDrawing();
        tell('Tegn fra prik til prik.');
      });
    function exportFigure(asWood) {
      try {
        download(asWood ? vector(doc.items) : stl(doc.items, doc.height), asWood ? '.svg' : '.stl');
        dlg.close();
        tell('Filen er hentet. Vis den til din lærer.');
      } catch {
        if (dlg.querySelector('[role="alert"]')) return;
        const error = document.createElement('p');
        error.setAttribute('role', 'alert');
        error.textContent = 'Filen kunne ikke laves. Prøv at gøre tegningen enklere.';
        dlg.append(error);
      }
    }
    if (import.meta.website) {
      // The layer view separates the parts on screen only. Its file is the assembled model.
      const get = button(dlg, icon('download') + (wood ? 'Hent SVG' : 'Hent STL'), () => exportFigure(wood));
      get.id = 'download-figure';
      get.className = 'primary';
    } else {
      let send;
      if (wood) {
        send = laser
          ? button(dlg, icon('log') + 'Send til laserkø', () => laser.open(doc.items, parts))
          : button(dlg, icon('download') + 'Hent SVG', () => exportFigure(true));
        send.id = laser ? 'send-laser' : 'download-wood';
      } else {
        send = button(dlg, icon('printer') + 'Send til print', () => {
          dlg.close();
          const name = window.ElevhubProjectSession?.naming()?.title || adapter.name() || 'Min figur';
          printing.open(doc, name, parts);
        });
        send.id = 'send-print';
      }
      send.className = 'primary';
      option('folder', 'Gem min tegning', 'Gem på computeren', () => {
        dlg.close();
        if (hosted) $('save').click();
        else saveFile();
      });
      option('cube', 'Til en voksen', 'Hent en fil til 3D eller træ', () => {
        modal(
          'Til en voksen',
          `<div class="sample">${preview(doc.items)}<span>${mm(a.w)} × ${mm(a.h)} mm<br>${mm(height)} mm høj i 3D</span></div>${parts > 1 ? `<p class="warning">Tegningen har ${parts} separate dele.</p>` : ''}`,
        );
        if (hosted)
          option('download', 'Hent projektfil', 'Til videre arbejde i værkstedet', () => {
            dlg.close();
            saveFile();
          });
        const make = (asWood) =>
          option(
            asWood ? 'log' : 'cube',
            asWood ? 'Hent til træ' : 'Hent til 3D-print',
            asWood ? 'SVG · kant og gravering' : 'STL · én farve',
            () => exportFigure(asWood),
          );
        make(wood);
        make(!wood);
        dlg.insertAdjacentHTML(
          'beforeend',
          '<p class="note">Tjek mål, huller og samlinger. Her henter du kun filer.</p><p class="note">Makerværkstedet · Udviklet af Mathias Kusk Damgaard. Kreditering: Klostermarksskolen. GPL-3.0-or-later.</p>',
        );
      });
    }
  });
  applyTracingChoice(tracingAllowed);
  if (hosted && lessonOptions) {
    setInterval(checkTracingChoice, 3000);
    document.addEventListener('visibilitychange', checkTracingChoice);
    window.addEventListener('pageshow', checkTracingChoice);
  }
  select('pencil');
  refreshBrush();
  render();
}
boot().catch((err) => {
  console.error(err);
  window.ElevhubProjectStartupError = 'Værkstedet kunne ikke åbne. Prøv igen.';
  tell(window.ElevhubProjectStartupError);
});

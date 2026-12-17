import { icon } from './icons.js';
import { ink } from './geometry.js';

// The lesson owns a separate SVG. It cannot change a child's project.
const outline = 'M 51,17 C 83,4 102,34 92,62 C 84,87 41,90 28,67 C 15,47 26,23 51,17 Z';
const smile = 'M 45,56 Q 60,74 76,56';
const steps = [
  ['pencil', 'Tegn hele vejen rundt.'],
  ['fill', 'Tryk i midten.'],
  ['relief', 'Lav øjne og mund.'],
];
function stamp(name, id, size) {
  return `<g id="${id}" aria-hidden="true"><g transform="scale(${size})">${icon(name).replace('<svg ', '<svg x="-3" y="-21" width="24" height="24" ')}</g></g>`;
}
export function startMark(points) {
  const score = ([x, y]) => Math.hypot(x - 41, y - 25) + (y < 15 ? 100 : 0);
  const pt = points.reduce((best, p) => (score(p) < score(best) ? p : best));
  return `<g id="startMark" transform="translate(${pt.join(' ')})" pointer-events="none">
   <circle r="3" fill="#ffd357" stroke="#483756" stroke-width=".6"/><circle r="1.1" fill="#483756"/>
   ${stamp('pencil', 'tip', 0.71)}
 </g>`;
}
const synth = window.speechSynthesis;
function danish() {
  return synth?.getVoices().find((v) => v.localService && v.lang.toLowerCase().startsWith('da'));
}
danish();
export function lesson(dlg, pyntOnly = false) {
  const el = (id) => dlg.querySelector('#' + id);
  dlg.insertAdjacentHTML(
    'beforeend',
    `
 <div id="lesson">
  <svg id="demo" viewBox="0 0 120 92" aria-hidden="true">
   <path d="${outline}" stroke="#858aaa" stroke-width="1" stroke-dasharray="2 2" fill="none"/>
   <path id="ring" d="${outline}" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>
   <g id="dotHints" fill="#ffdb63" stroke="#674714" stroke-width=".6">
    <circle cx="45" cy="40" r="3"/><circle cx="75" cy="40" r="3"/>
    <path d="${smile}" fill="none" stroke="#ffe292" stroke-dasharray="2 2" stroke-width="1.7"/>
   </g>
   <g id="face" fill="${ink}" stroke="#096052" stroke-width="1">
    <g id="eyes"><circle cx="45" cy="40" r="4"/><circle cx="75" cy="40" r="4"/></g>
    <path d="${smile}" id="smile" fill="none" stroke-width="3" stroke-linecap="round"/>
   </g>
   ${stamp('pencil', 'pen', 1)}${stamp('fill', 'bucket', 1)}
  </svg>
  <div id="say" aria-live="polite"></div>
  <div class="row"><button id="again" class="light">${icon('undo')}Igen</button><button id="try" class="primary">${icon('pencil')}Min tur</button></div>
 </div>`,
  );
  const clamp = (t) => Math.max(0, Math.min(1, t));
  const ring = el('ring'),
    mouth = el('smile'),
    pen = el('pen'),
    bucket = el('bucket');
  const trace = (path, progress) => {
    const len = path.getTotalLength(),
      pos = path.getPointAtLength(len * progress);
    path.setAttribute('stroke-dasharray', len + ' ' + (len + 1));
    path.setAttribute('stroke-dashoffset', len * (1 - progress));
    pen.setAttribute('transform', `translate(${pos.x} ${pos.y})`);
  };
  let frame,
    last = -1,
    spoken = false;
  const update = (time) => {
    const i = time < 4 ? 0 : time < 6.4 ? 1 : 2;
    const cue = pyntOnly && time >= 8 ? 3 : i;
    el('dotHints').style.display = pyntOnly ? '' : 'none';
    if (last !== cue) {
      last = cue;
      const [key, message] = pyntOnly
        ? ['relief', cue === 2 ? 'Tryk på de to prikker.' : 'Tegn et smil.']
        : steps[i];
      el('say').innerHTML = icon(key) + message;
      if (spoken) {
        const voice = danish();
        if (voice) {
          const u = new SpeechSynthesisUtterance(message);
          u.voice = voice;
          u.lang = 'da-DK';
          u.rate = 0.9;
          synth.speak(u);
        }
      }
    }
    trace(ring, clamp((time - 0.45) / 3.2));
    ring.setAttribute('fill', time >= 5.1 ? ink : 'none');
    pen.style.display = i === 1 || time > 9.7 ? 'none' : '';
    bucket.style.display = i === 1 ? '' : 'none';
    bucket.setAttribute('transform', `translate(56 ${57 - 6 * Math.min(1, Math.abs(time - 5.1) * 2)})`);
    const eyes = el('eyes').children;
    eyes[0].style.display = time >= 6.9 ? '' : 'none';
    eyes[1].style.display = time >= 7.6 ? '' : 'none';
    el('face').style.display = i === 2 ? '' : 'none';
    if (i === 2) {
      trace(mouth, clamp((time - 8) / 1.5));
      if (time < 8) pen.setAttribute('transform', time < 7.2 ? 'translate(45 40)' : 'translate(75 40)');
    }
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    if (spoken) synth?.cancel();
  };
  const play = () => {
    stop();
    last = -1;
    spoken = !!danish();
    const start = performance.now();
    const step = (now) => {
      const time = pyntOnly ? 6.4 + (now - start) / 1900 : (now - start) / 1000;
      update(time);
      if (dlg.open && time < 10) frame = requestAnimationFrame(step);
    };
    step(start);
  };
  el('try').onclick = () => {
    dlg.close();
    if (matchMedia('(max-width:770px)').matches)
      document.querySelector('.edit').scrollIntoView({ block: 'start' });
  };
  el('again').onclick = play;
  dlg.addEventListener('close', stop, { once: true });
  play();
}

const map = {
  layers: '<path d="M2 7 12 2 22 7 12 12Z" fill="#85e5cf"/><path d="m2 12 10 5 10-5M2 17l10 5 10-5"/>',
  trace:
    '<path d="M12 21C9 18 2 13 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 5-7 10-10 13Z" stroke-width="2.5" stroke-dasharray="2 3.2" fill="#ffe6aa"/>',
  lock: '<rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 1 1 10 0v3M12 15v2"/>',
  printer:
    '<path d="M6 9V3h12v6M6 18H3a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-3M6 14h12v8H6zM17 11.6h1.5M9 17h6M9 19.5h4"/>',
  new: '<path d="M13 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8l5 5v4M13 3v6h6M18 15v7m-3.5-3.5h7"/>',
  folder:
    '<path d="M3 17V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v3M3 18l2-7h17l-2 7a2 2 0 0 1-2 2H5q-3 0-2-2Z"/>',
  play: '<circle cx="12" cy="12" r="10" fill="#ffe18b"/><path d="M10 7.5 16 12 10 16.5Z" fill="#292942"/>',
  short:
    '<path d="M2 14 12 9 22 14 12 19Z" fill="#8ae3cd"/><path d="M2 14V18L12 23 22 18V14L12 19Z" fill="#27ae96"/><path d="M12 19V23"/>',
  tall: '<path d="M2 6 12 1 22 6 12 11Z" fill="#8ae3cd"/><path d="M2 6V18L12 23 22 18V6L12 11Z" fill="#27ae96"/><path d="M12 11V23"/>',
  help: '<circle cx="12" cy="12" r="9.5"/><path d="M9 9a3 3 0 1 1 4.5 2.6Q12 12 12 14m0 3v.2"/>',
  check: '<path d="m4.5 12 5 5L20 6.7" stroke-width="3"/>',
  undo: '<path d="M4 10h10a6 6 0 0 1 0 12h-2M9.5 4.5 4 10l5.5 5.5" transform="translate(0 -1)"/>',
  redo: '<path d="M4 10h10a6 6 0 0 1 0 12h-2M9.5 4.5 4 10l5.5 5.5" transform="translate(24 -1) scale(-1 1)"/>',
  cube: '<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10"/>',
  log: '<path d="M4 6 16 3q5-1 6 6t-3 9L8 21"/><ellipse cx="7" cy="13.5" rx="5.3" ry="7.5" transform="rotate(-13 7 13.5)"/><ellipse cx="7" cy="13.5" rx="1.8" ry="3.3" transform="rotate(-13 7 13.5)"/><path d="m13 8 4-1m-2 6 5-1"/>',
  home: '<path d="m3 11 9-8 9 8v9h-6v-6H9v6H3Z"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  height: '<path d="M5 2h14M5 22h14M12 6v12m-4-8 4-4 4 4m-8 4 4 4 4-4"/>',
  rotate: '<path d="M6 8a10 5 0 1 0 12 0M3 7l4 1-1 4m7-7v6m0 4v4"/>',
  eye: '<path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3.5"/>',
  relief:
    '<path d="M2 16 12 11 22 16 12 22Z" fill="#67d5bf"/><path d="M12 2 14.6 7.2 20.3 8 16 12.1 17 18 12 15.1 7 18 8 12.1 3.7 8 9.4 7.2Z" fill="#ffc852"/>',
  pencil:
    '<path d="m3 21 1.5-6L17 2.5q1-1 3.2 1.3t1.3 3.3L9 19.5Z" fill="#ffc852"/><path d="m3 21 1.5-6L9 19.5Z" fill="#fff"/><path d="m14 5.5 4.5 4.5m-2-7 4.5 4.5" stroke="#32314e"/><path d="M3 21l1.5-.5-1-1Z" fill="#32314e"/>',
  shapes:
    '<rect x="2" y="3" rx="2" width="12" height="12" fill="#9b81ff"/><circle cx="15.5" cy="14.5" r="6.5" fill="#ffb452"/>',
  fill: '<path d="m5 3 10 10M2 12l9-9 9 9-8 8q-1 1-2 0Z" fill="#9dd9ff"/><path d="M2 12h18l-8 8q-1 1-2 0Z" fill="#39d4b8"/><path d="M19.5 15.5q-5 6 0 6t0-6" fill="#3ecab9"/><path d="M4 2h1l7 7"/>',
  erase:
    '<path d="M8 21 2 15 14 3q1-1 2 0l6 6-12 12Z" fill="#ff9bb9"/><path d="M8 21 2 15l5-5 7 7-4 4Z" fill="#fff4e6"/><path d="M10 21h11"/>',
  move: '<path d="M12 2v20M2 12h20M9 5l3-3 3 3m4 4 3 3-3 3M5 9l-3 3 3 3m4 4 3 3 3-3"/><circle cx="12" cy="12" r="3" fill="#8bbfff"/>',
  bulb: '<path fill="#ffd04d" d="M9 17c0-3-4-4-4-8a7 7 0 0 1 14 0c0 4-4 5-4 8Z"/><path d="M9 19h6m-5 2.5h4M10 10l2 2 2-2m-2 2v5M1 7l1 1M22 8l1-1"/>',
  close: '<path d="M5 5l14 14m0-14L5 19"/>',
  download: '<path d="M12 2v13m-5-5 5 5 5-5M3 16v5h18v-5"/>',
  scribble: '<path d="M3 19C-2 8 13 1 12 10S1 23 10 14s9-2 6 2 2 3 5-2"/>',
  sound: '<path d="M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14"/>',
};
export const icon = (k) =>
  `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="${['short', 'tall', 'play', 'pencil', 'relief', 'fill', 'shapes', 'erase', 'move', 'bulb'].includes(k) ? '#30304c' : 'currentColor'}" stroke-width="${['short', 'tall', 'play', 'pencil', 'relief', 'fill', 'shapes', 'erase', 'bulb'].includes(k) ? 1.55 : 2}" stroke-linecap="round" stroke-linejoin="round">${map[k]}</svg>`;
export function icons() {
  document.querySelectorAll('[data-i]').forEach((n) => n.insertAdjacentHTML('afterbegin', icon(n.dataset.i)));
}

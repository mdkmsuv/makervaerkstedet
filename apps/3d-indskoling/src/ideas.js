import { clean, path, item, oval, rnd, stroke } from './geometry.js';
export const heartPath =
  'M60 86 C52 80 20 57 20 35 C20 15 43 4 60 26 C77 4 100 15 100 35 C100 57 68 80 60 86Z';
export function makeIdeas() {
  let a = [];
  const add = (loop, level = 1) => a.push(item(clean([loop]), level));
  const line = (d, level) => add(path(d), level);
  const dot = (x, y, r, s = r, level) => add(oval(x, y, r, s), level);
  const mark = (d, r = 1, level = 1) => a.push(item(stroke(path(d), r), level));
  const idea = (name) => {
    const out = { name, items: a };
    a = [];
    return out;
  };
  const eye = (x, y, r = 3, level = 2) => {
    dot(x, y, r, r * 1.14, level);
    dot(x - r * 0.21, y - r * 0.36, r * 0.29, r * 0.29, level + 1);
  };
  function smile(x, y, w, lev = 2) {
    mark(`M${x - w} ${y} q${w} ${w * 1.38} ${2 * w} 0`, 1.05, lev);
  }
  function face(x, y, w) {
    eye(x - w, y);
    eye(x + w, y);
    smile(x, y + 3, 4.7);
    for (let dx of [-w - 4, w + 4]) dot(x + dx, y + 6, 3.8, 2.1, 2);
  }
  const ideas = [];
  // Examples are visual references only. The project never receives these pieces.
  line('M62 23 Q59 5 54 8 Q47 9 44 24 L47 32 Z', 0);
  line('M48 30 Q31 17 30 25 Q29 34 36 42 L46 40Z', 0);
  line('M38 43 Q19 35 22 44 Q22 51 30 56 L38 54Z', 0);
  line('M28 56 Q14 53 16 60 Q18 67 22 68 L31 65Z', 0);
  line(
    'M11 55 C22 69 29 60 35 42 C38 27 46 15 63 13 C81 10 92 19 95 33 C108 34 114 40 112 50 C111 60 101 65 85 64 Q83 73 79 78 L80 86 Q80 91 75 91 L67 91 Q62 91 62 86 L62 82 Q54 84 47 82 L46 87 Q45 91 40 91 H31 Q27 91 28 86 L30 78 C16 76 8 68 7 57 Q6 51 11 55Z',
    1,
  );
  line('M58 78 C61 68 68 59 83 63 Q82 71 77 76 Q70 81 58 78Z', 2);
  line('M50 61 Q58 65 63 61 Q67 60 66 64 Q62 72 51 68 Q45 66 50 61Z', 2);
  dot(45, 46, 3.9, 4.7, 2);
  dot(39.5, 55, 2.6, 2.9, 2);
  dot(32, 63, 2.15, 2.4, 2);
  eye(73, 34.8, 4.1, 2);
  dot(67, 43.8, 5, 3.05, 2);
  dot(103, 43, 1.4, 1.7, 2);
  mark('M80 48Q84 54 91 50', 1.22, 2);
  ideas.push(idea('Dino'));
  for (let i = 0; i < 10; i++) {
    let p = (i * Math.PI) / 5;
    dot(60 + 33 * Math.cos(p), 50 + 33 * Math.sin(p), 10, 10, 0);
  }
  dot(60, 50, 31, 31, 1);
  face(60, 47, 12);
  ideas.push(idea('Sol'));
  line('M41 78 Q23 82 32 69 L38 51 54 48 53 72Z', 0);
  line('M79 78 Q97 82 88 69 L82 51 66 48 67 72Z', 0);
  line('M47 64 Q46 81 60 95 Q74 81 73 64Z', 0);
  line('M53 68 Q52 80 60 86 Q68 80 67 68Z', 1);
  line('M43 69C34 42 46 15 60 6C74 15 86 42 77 69Q60 76 43 69Z', 1);
  line('M44 28Q50 13 60 6Q70 13 76 28Q60 32 44 28Z', 2);
  dot(60, 46, 11, 11, 2);
  dot(60, 46, 8, 8, 3);
  dot(57, 43, 2.5, 2.5, 4);
  ideas.push(idea('Raket'));
  line('M18 45Q14 6 22 11L43 25Q60 21 77 25L98 11Q106 6 102 45C118 99 2 99 18 45Z', 0);
  line('M24 37 23 19 37 29 Z', 1);
  line('M96 37 97 19 83 29 Z', 1);
  dot(60, 61, 23, 17, 1);
  eye(42, 49);
  eye(78, 49);
  dot(60, 56, 4.8, 3, 2);
  smile(55, 60, 5);
  smile(65, 60, 5);
  for (let y of [59, 65]) {
    mark(`M13 ${y}l18 1`, 0.9);
    mark(`M89 ${y}l18 1`, 0.9);
  }
  ideas.push(idea('Kat'));
  for (let i = 0; i < 7; i++) {
    const p = (i * 2 * Math.PI) / 7 - Math.PI / 2;
    dot(60 + 26 * Math.cos(p), 51 + 26 * Math.sin(p), 17, 17, 0);
  }
  dot(60, 51, 23, 23, 1);
  face(60, 48, 10);
  ideas.push(idea('Blomst'));
  line(heartPath, 0);
  face(60, 43, 13);
  mark('M28 35Q29 27 36 25', 2.2);
  ideas.push(idea('Hjerte'));
  return ideas;
}
export function shapeOptions() {
  return [
    ['Cirkel', oval(0, 0, 13)],
    [
      'Firkant',
      [
        [-12, -12],
        [12, -12],
        [12, 12],
        [-12, 12],
      ],
    ],
    [
      'Trekant',
      [
        [0, -14],
        [14, 11],
        [-14, 11],
      ],
    ],
    ['Hul', oval(0, 0, 3)],
  ];
}

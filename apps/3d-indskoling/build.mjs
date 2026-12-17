import { build } from 'esbuild';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
const read = (p) => readFile(p, 'utf8');
const out = await build({
  entryPoints: ['src/app.js'],
  write: false,
  bundle: true,
  format: 'iife',
  target: 'es2022',
  platform: 'browser',
  loader: { '.wasm': 'binary' },
  external: ['node:module'],
  define: { 'import.meta.url': '"file:///manifold.js"' },
  minify: true,
  legalComments: 'inline',
});
const js = out.outputFiles[0].text,
  html = await read('src/index.html'),
  css = await read('src/style.css');
const font = await readFile('node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2');
const licenses =
  '3D-værksted Indskoling · GPL-3.0-or-later\nUdviklet af Mathias Kusk Damgaard. Kreditering: Klostermarksskolen.\n\nManifold 3.5.4 · Copyright The Manifold Authors\n' +
  (await read('node_modules/manifold-3d/LICENSE')) +
  '\nNunito\n' +
  (await read('node_modules/@fontsource-variable/nunito/LICENSE'));
await mkdir('web/vendor', { recursive: true });
await mkdir('dist', { recursive: true });
await writeFile('web/style.css', css.replace('nunito.woff2', 'vendor/nunito.woff2'));
await writeFile('web/vendor/nunito.woff2', font);
await writeFile('web/vendor/licenses.txt', licenses);
await writeFile('web/vendor/app.js', js);
await writeFile(
  'web/index.html',
  html
    .replace('<html lang="da">', '<html lang="da" data-school-theme="red">')
    .replace('<style>/*STYLE*/</style>', '<link rel="stylesheet" href="style.css">')
    .replace('<script>/*APP*/</script>', '<script src="vendor/app.js"></script>'),
);
await writeFile(
  'dist/3D-vaerksted-Indskoling.html',
  html
    .replace('/*STYLE*/', () =>
      css.replace('nunito.woff2', 'data:font/woff2;base64,' + font.toString('base64')),
    )
    .replace('/*APP*/', () => js.replace(/<\/script/gi, '<\\/script'))
    .replace(
      '</body>',
      () => '<template>' + licenses.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</template></body>',
    ),
);

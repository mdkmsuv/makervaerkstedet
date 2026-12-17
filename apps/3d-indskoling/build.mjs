import { build } from 'esbuild';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
const read = (p) => readFile(p, 'utf8');
const website = process.argv.includes('--website');
const out = await build({
  entryPoints: ['src/app.js'],
  write: false,
  bundle: true,
  format: 'iife',
  target: 'es2022',
  platform: 'browser',
  loader: { '.wasm': 'binary' },
  external: ['node:module'],
  define: { 'import.meta.url': '"file:///manifold.js"', 'import.meta.website': String(website) },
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
const target = website ? 'dist/website' : 'web';
await mkdir(`${target}/vendor`, { recursive: true });
await writeFile(`${target}/style.css`, css.replace('nunito.woff2', 'vendor/nunito.woff2'));
await writeFile(`${target}/vendor/nunito.woff2`, font);
await writeFile(`${target}/vendor/licenses.txt`, licenses);
await writeFile(`${target}/vendor/app.js`, js);
const page = html
  .replace('<style>/*STYLE*/</style>', '<link rel="stylesheet" href="style.css">')
  .replace('<script>/*APP*/</script>', '<script src="vendor/app.js"></script>');
if (website) {
  const { createHash } = await import('node:crypto');
  const version = createHash('sha256').update(js).digest('hex').slice(0, 12);
  const site = page
    .replace(/<dialog id="print-dialog"[\s\S]*?<\/dialog>\n/, '')
    .replace('<head>', '<head>\n' + (await read('src/website-head.html')).trim())
    .replace(
      '<span data-school-name>Makerværkstedet</span>',
      ' · <a class="oversigt" href="../" aria-label="Tilbage til værkstederne">Værksteder</a>',
    )
    .replace('src="vendor/app.js"', `src="vendor/app.js?v=${version}"`);
  if (/send til (print|laser)|print-dialog|\/api\/(jobs|print\/colours|laser\/submit)/i.test(site + js))
    throw Error('Hjemmesiden må ikke indeholde køaflevering.');
  const mark = html.match(/<svg class="brand-mark".*?<\/svg>/)[0];
  await writeFile(
    `${target}/ikon.svg`,
    mark.replace('<svg class="brand-mark"', '<svg xmlns="http://www.w3.org/2000/svg"'),
  );
  await writeFile(`${target}/index.html`, site);
} else {
  await writeFile(
    'web/index.html',
    page.replace('<html lang="da">', '<html lang="da" data-school-theme="red">'),
  );
  await mkdir('dist', { recursive: true });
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
}

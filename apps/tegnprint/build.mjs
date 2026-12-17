import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--dependencies')) throw new Error('Use --dependencies with an existing node_modules directory');
const require = createRequire(import.meta.url);
const dependencies = args.length ? path.resolve(args[1]) : path.dirname(path.dirname(require.resolve('esbuild/package.json')));
const pins = { 'clipper-lib': '6.4.2', three: '0.183.2', esbuild: '0.28.2' };
for (const [name, version] of Object.entries(pins)) {
  const manifest = JSON.parse(await readFile(path.join(dependencies, name, 'package.json'), 'utf8'));
  if (manifest.version !== version) throw new Error(`Expected ${name} ${version}, got ${manifest.version}`);
}
const { build } = require(path.join(dependencies, 'esbuild'));
await build({
  absWorkingDir: root,
  entryPoints: ['apps/tegnprint/src/engine.mjs'],
  nodePaths: [dependencies],
  outfile: 'apps/tegnprint/web/vendor/tegnprint-engine.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'external',
  define: { 'process.env.NODE_ENV': '"production"' },
});

console.log('Tegn og print: web/vendor/tegnprint-engine.js');

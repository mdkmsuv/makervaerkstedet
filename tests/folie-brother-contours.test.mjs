import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const source = name => fileURLToPath(new URL('../apps/folie/web/' + name, import.meta.url));

test('Brother checks the complete cut geometry before export', async t => {
  const bundle = await build({
    entryPoints: [source('brother.js')], bundle: true, write: false, globalName: 'Brother',
  });
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addScriptTag({path: source('assets/workshop-fonts/text-fonts.js')});
  await page.addScriptTag({content: bundle.outputFiles[0].text});

  const check = (...paths) => page.evaluate(paths => {
    const items = paths.map((d, index) => ({name: 'Del ' + (index + 1), d, op: 'cut'}));
    const state = {...Brother.MATS.standard, mat: 'standard', name: 'Konturer', items};
    const issues = Brother.brotherIssues(state);
    const svg = issues.length ? null : Brother.exportBrotherSVG(state);
    return {issues, svg, paths: items.map(item => item.d)};
  }, paths);

  const rectangle = 'M10 10H60V40H10Z';
  for (const [name, other] of [
    ['same path', rectangle],
    ['opposite direction', 'M10 10V40H60V10Z'],
    ['different first corner', 'M60 10V40H10V10Z'],
    ['relative commands, reversed from another corner', 'm60 40v-30h-50v30z'],
    ['start in the middle of an edge', 'M35 10H60V40H10V10Z'],
  ]) {
    await t.test(name, async () => {
      for (const pair of [[rectangle, other], [other, rectangle]]) {
        const result = await check(...pair);
        assert.deepEqual(result.paths, pair);
        assert.equal(result.issues.length, 1);
        assert.match(result.issues[0], /Del 2.*oven på.*Del 1/);
      }
    });
  }

  await t.test('distinct paths remain separate and unchanged in the SVG', async () => {
    const paths = [
      rectangle,
      'M10.001 10h50v30h-50z', // small offset
      'M35 10h50v30h-50z',     // partial overlap
      'M10 10H60V40Z',         // same bounds, different shape
      'M10 10H60V40H10',       // missing the closing edge
      'M10 40H60V10H10',       // same open stroke, opposite direction
      rectangle + ' M20 20H30V30H20Z', // an extra inner contour
      rectangle + ' M21 20H31V30H21Z', // same outer contour, shifted hole
      'M10 10C10 50 50 50 50 10Z',
      'M10 10C15 50 45 50 50 10Z',    // same bounds, distinct curve
    ];
    const result = await check(...paths);
    assert.deepEqual(result.issues, []);
    assert.deepEqual([...result.svg.matchAll(/<path d="([^"]+)"/g)].map(match => match[1]), paths);
  });

  await t.test('reordered, reversed contours keep the same cut geometry', async () => {
    const result = await check(rectangle + ' M20 20H30V30H20Z', 'M20 20V30H30V20Z M10 10V40H60V10Z');
    assert.match(result.issues[0], /Del 2.*oven på.*Del 1/);
  });
});

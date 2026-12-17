'use strict';

// Run from produkt with node tests/test_laser_outline_browser.cjs.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const origin = 'http://laser.test';
const web = path.join(root, 'apps/laser/web');

// Serve the editor directly from source. No network, server, pupil storage or queue.
async function serveEditor(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin || request.method() !== 'GET') return route.abort();
  if (url.pathname === '/school-theme.js') return route.fulfill({status: 204});
  if (url.pathname === '/assets/metrophobic-latin.ttf')
    return route.fulfill({path: path.join(root, 'system/web', url.pathname)});
  if (url.pathname === '/laser.html')
    return route.fulfill({path: path.join(web, 'laservaerksted/index.html')});
  if (/^\/(laservaerksted|assets\/workshop-fonts)\//.test(url.pathname))
    return route.fulfill({path: path.join(web, url.pathname)});
  return route.fulfill({status: 404});
}

const snapshot = page => page.evaluate(async () => JSON.parse(await (await window.ElevhubProjectAdapter.export()).text()));
const load = (page, file) => page.evaluate(async file => {
  await window.ElevhubProjectAdapter.import(new Blob([JSON.stringify(file)]));
}, file);

async function drawing(page, objects) {
  const file = await snapshot(page);
  file.project = {name: 'Prøvetegning', objects, selectedIds: [objects[0].id]};
  await load(page, file);
  return snapshot(page);
}

// Probe rendered SVG geometry in drawing millimetres, including the transform
// from a saved 0–100 path back to the physical size of the selected object.
const contains = (locator, points) => locator.evaluate((node, points) => {
  const matrix = node.getScreenCTM().inverse().multiply(node.ownerSVGElement.getScreenCTM());
  return points.map(([x, y]) => node.isPointInFill(new DOMPoint(x, y).matrixTransform(matrix)));
}, points);

const back = {id: 'part-1', name: 'Bagest', type: 'rect', process: 'engrave', x: 30, y: 30, width: 40, height: 40};
const front = {...back, id: 'part-2', name: 'Forrest', x: 50, y: 50, process: 'cut'};

async function testOutline(page) {
  const frame = {...back, type: 'path', width: 60, fillRule: 'evenodd', pathData: 'M0 0H100V100H0Z M25 25H75V75H25Z'};
  const before = await drawing(page, [frame, {...front, x: 130}]);
  const open = page.locator('.action-strip #offsetButton');
  const distance = page.locator('#offsetDistance');
  const preview = page.locator('#offsetPreview .offset-line');
  const ready = page.locator('#insertOffsetButton:enabled');
  await open.click();
  await ready.waitFor();
  await distance.fill('0');
  await page.locator('#offsetStatus.error').waitFor();
  assert.ok(await page.locator('#insertOffsetButton').isDisabled(), 'Invalid distance must invalidate the previous preview');
  await page.locator('#cancelOffsetButton').click();
  assert.deepEqual(await snapshot(page), before, 'Cancel must preserve the project and selection');
  assert.ok(await page.locator('#undoButton').isDisabled());

  await open.click();
  await ready.waitFor();
  // The old dialog's close event runs after a synchronous reopen. It must
  // leave the new preview editable and the new cut available for insertion.
  await page.evaluate(() => new Promise(resolve => {
    const dialog = document.querySelector('#offsetDialog');
    dialog.addEventListener('close', () => resolve(), {once: true});
    dialog.close();
    document.querySelector('#offsetButton').click();
  }));
  await distance.fill('2.5');
  await ready.waitFor();
  assert.equal(await preview.evaluate(node => node.getBBox().width), 65, 'A reopened preview must use the new distance');
  await page.locator('#offsetCorners').selectOption('miter');
  await page.locator('#offsetHoles').uncheck();
  await ready.waitFor();
  assert.deepEqual(await contains(preview, [[60, 50], [27.6, 27.6]]), [true, true], 'Outside only, sharp corners');
  await page.locator('#offsetHoles').check();
  await ready.waitFor();
  const box = await preview.evaluate(node => {
    const {x, y, width, height} = node.getBBox();
    return [x, y, width, height];
  });
  assert.deepEqual(box, [27.5, 27.5, 65, 45], 'Preview expands each outside edge by 2.5 mm');
  const points = [[47.4, 50], [47.6, 50], [72.4, 50], [72.6, 50], [60, 42.4], [60, 42.6], [60, 57.4], [60, 57.6]];
  const expected = [true, false, false, true, true, false, false, true];
  assert.deepEqual(await contains(preview, points), expected, 'The 30 × 20 mm hole contracts to 25 × 15 mm');
  assert.deepEqual(await snapshot(page), before, 'Preview must not edit the drawing');
  await ready.click();
  const after = await snapshot(page);
  const {objects, selectedIds} = after.project;
  assert.equal(objects.length, 3);
  const outline = objects.find(o => selectedIds.includes(o.id));
  assert.ok(outline, 'The newly inserted outline must be selected');
  assert.deepEqual(selectedIds, [outline.id]);
  assert.deepEqual(objects.filter(o => o !== outline), before.project.objects, 'Both original actions and paths must survive');
  assert.deepEqual([outline.type, outline.process, outline.closed], ['path', 'cut', true]);
  assert.deepEqual([outline.x, outline.y, outline.width, outline.height], box);
  const cut = page.locator(`#objectLayer [data-object-id="${outline.id}"] path.process-cut`);
  assert.deepEqual(await contains(cut, points), expected, 'Inserted cut must match the preview');
  await page.locator('#undoButton').click();
  assert.deepEqual(await snapshot(page), before);
  await page.locator('#redoButton').click();
  assert.deepEqual(await snapshot(page), after);
  await load(page, after);
  assert.deepEqual(await snapshot(page), after, 'Reopening a saved outline must preserve the drawing');

  // The rounded tips of a star fall between the editor's displayed tenths of a millimetre.
  await drawing(page, [{...back, type: 'star', x: 94, y: 54, width: 62, height: 62}]);
  await open.click();
  await distance.fill('3');
  await ready.click();
  const curved = await snapshot(page);
  const edge = curved.project.objects.at(-1);
  assert.ok([edge.x, edge.y, edge.width, edge.height].some(value => !Number.isInteger(10 * value)));
  await load(page, curved);
  assert.deepEqual(await snapshot(page), curved, 'The saved star outline must keep its exact size and position');
}

async function testRotatedGroupAndEdge(page) {
  const group = {...back, id: 'group', name: 'Skilt', type: 'group', x: 80, y: 40,
    width: 60, height: 20, rotation: 90, children: [
      {...back, x: 0, y: 0, width: 14, height: 20},
      {...front, type: 'text', process: 'engrave', x: 38, y: 0, width: 22, height: 20, text: 'Å'}
    ]};
  const before = await drawing(page, [group]);
  const open = page.locator('#offsetButton');
  const distance = page.locator('#offsetDistance');
  const ready = page.locator('#insertOffsetButton:enabled');
  await open.click();
  await distance.fill('2');
  await page.locator('#offsetHoles').uncheck();
  await ready.waitFor();
  const sources = page.locator('#offsetPreview .offset-source');
  assert.equal(await sources.count(), 2);
  const letter = await sources.nth(1).evaluate(node => {
    const point = node.getPointAtLength(0);
    return [point.x, point.y];
  });
  assert.ok(letter[0] > 99 && letter[0] < 123 && letter[1] > 57 && letter[1] < 81, 'Rotated glyph position');
  await ready.click();
  const [original, line] = (await snapshot(page)).project.objects;
  assert.deepEqual(original, before.project.objects[0]);
  const cut = page.locator(`#objectLayer [data-object-id="${line.id}"] path.process-cut`);
  assert.deepEqual(await contains(cut, [[98.1, 25], [97.9, 25], [110, 50], letter]), [true, false, false, true],
    'Offset both rotated children without bridging the gap');

  const nearEdge = await drawing(page, [{...back, x: 1}]);
  await open.click();
  await distance.fill('1');
  await ready.waitFor();
  await distance.fill('1.1');
  await page.locator('#offsetStatus.error').waitFor();
  assert.match(await page.locator('#offsetStatus').innerText(), /tegneflad/);
  assert.ok(await page.locator('#insertOffsetButton').isDisabled(), 'The cut would cross the left edge by 0.1 mm');
  await page.keyboard.press('Escape');
  await page.locator('#offsetDialog').waitFor({state: 'hidden'});
  assert.deepEqual(await snapshot(page), nearEdge);
}

async function testGeometry(page) {
  await drawing(page, [back, front]);
  const open = page.locator('.action-strip #geometryButton');
  const panel = page.locator('#geometryPanel');
  await open.click();
  assert.equal(await page.locator('[data-boolean]').count(), 5);
  assert.equal(await panel.locator('[data-boolean]:disabled').count(), 5);
  assert.ok((await panel.locator('#geometryMessage').innerText()).trim());
  await page.locator('#closeGeometryButton').click();
  await page.locator('#desktopPartsList input[data-object-id="part-2"]').click();
  const before = await snapshot(page);
  assert.deepEqual(before.project.selectedIds, [back.id, front.id]);

  // Overlapping parts share a single cut. Round corners stay inside the mitre.
  await page.locator('#offsetButton').click();
  await page.locator('#offsetDistance').fill('3');
  await page.locator('#offsetCorners').selectOption('round');
  await page.locator('#insertOffsetButton:enabled').click();
  const outlined = (await snapshot(page)).project;
  const line = outlined.objects.find(o => !before.project.selectedIds.includes(o.id));
  assert.deepEqual(outlined.objects.filter(o => o !== line), before.project.objects);
  assert.deepEqual([line.x, line.y, line.width, line.height], [27, 27, 66, 66]);
  assert.equal((line.pathData.match(/[Mm]/g) || []).length, 1, 'No internal seams or duplicate cuts');
  const cut = page.locator(`#objectLayer [data-object-id="${line.id}"] path.process-cut`);
  assert.deepEqual(await contains(cut, [[27.1, 27.1], [30, 30], [60, 60], [40, 80]]), [false, true, true, false]);
  await page.locator('#undoButton').click();
  assert.deepEqual(await snapshot(page), before);

  // Sample the back only, overlap, front only and an empty corner of the bounding box.
  const points = [[40, 40], [60, 60], [80, 80], [40, 80]];
  const operations = {
    combine:   [true,  false, true,  false],
    unite:     [true,  true,  true,  false],
    subtract:  [true,  false, false, false],
    intersect: [false, true,  false, false],
    exclude:   [true,  false, true,  false]
  };
  for (const [kind, expected] of Object.entries(operations)) {
    if (!await panel.isVisible()) await open.click();
    const button = panel.locator(`[data-boolean="${kind}"]`);
    assert.ok(await button.locator('svg').first().isVisible(), kind + ' illustration');
    await button.click();
    const {objects, selectedIds} = (await snapshot(page)).project;
    assert.equal(objects.length, 1, kind);
    assert.deepEqual(selectedIds, [objects[0].id]);
    assert.equal(objects[0].geometryKind, kind);
    assert.deepEqual(await contains(page.locator('#objectLayer path.geometry-node'), points), expected, kind);
    await page.locator('#undoButton').click();
    assert.deepEqual(await snapshot(page), before, kind + ' undo');
  }
}

(async () => {
  const browser = await chromium.launch({headless: true,
    channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined)});
  try {
    const page = await browser.newPage({viewport: {width: 1366, height: 768}});
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', serveEditor);
    await page.goto(origin + '/laser.html');
    await testOutline(page);
    await testRotatedGroupAndEdge(page);
    await testGeometry(page);
    assert.deepEqual(errors, []);
    console.log('PASS Laser outline, millimetres, holes, undo, reopen, rotated text, edges and five shape operations');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

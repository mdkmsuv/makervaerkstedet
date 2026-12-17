// Run from the app directory. The SDK test targets only a temporary sdk/preview.py instance.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const sdk = process.argv.includes('--preview');
const errors = [];
async function run(browser) {
  const p = await browser.newPage({ viewport: { width: 1366, height: 768 }, hasTouch: true });
  p.setDefaultTimeout(7500);
  p.on('pageerror', (err) => errors.push(err.message));
  p.on('request', (req) => {
    if (/^https?:/.test(req.url()) && (!sdk || new URL(req.url()).origin !== 'http://127.0.0.1:8893'))
      errors.push(req.url());
  });
  const title = 'Prøve' + Date.now().toString().slice(-7);
  const name = async (t) => {
    await p.fill('#project-classroom', '2Test');
    await p.fill('#project-student', 'Test');
    await p.fill('#project-title', t);
    await p.click('#project-start-confirm');
  };
  const saved = () =>
    p.waitForFunction(
      async () => ElevhubProjectSession.saveState().stored && !(await ElevhubProjectSession.dirty()),
    );
  const text = (t) => p.getByText(t, { exact: true }).first().click();
  const click = (s) => p.locator(s).click();
  const empty = () => p.isDisabled('#finish');
  const draw = async (...points) => {
    const box = await p.locator('#drawing').boundingBox();
    const pos = ([x, y]) => [box.x + (x * box.width) / 120, box.y + (y * box.height) / 100];
    if (points.length === 1) return p.mouse.click(...pos(points[0]));
    await p.mouse.move(...pos(points[0]));
    await p.mouse.down();
    for (const pt of points.slice(1)) await p.mouse.move(...pos(pt), { steps: 6 });
    await p.mouse.up();
  };
  const url = sdk
    ? 'http://127.0.0.1:8893/'
    : pathToFileURL(path.resolve('dist/3D-vaerksted-Indskoling.html')).href;
  await p.goto(url);
  if (sdk) await name(title);
  await p.waitForSelector('#ideas button');
  assert.equal(await p.textContent('#new'), 'Nyt projekt');
  assert.equal(await p.textContent('#open'), 'Mine projekter');
  assert.equal(await p.textContent('#figureTitle'), 'Eksempel');
  assert(await p.isVisible('#startMark'));
  await click('#help');
  await p.waitForSelector('#ring');
  await click('#again');
  await click('#try');
  assert(await empty());
  await require('./layers.cjs')(p, sdk, draw);
  if (sdk) {
    let allowed = false;
    const policy = '**/_elevhub/valg.json';
    await p.route(policy, (route) => route.fulfill({ json: { tegn_efter: allowed } }));
    await p.waitForSelector('#guide', { state: 'hidden' });
    assert(await p.isHidden('#ideas'));
    assert(await p.isHidden('#steps'));
    assert(await p.isVisible('#empty3'));
    await p.locator('#ideas button').first().evaluate((button) => button.click());
    assert.equal(await p.getAttribute('#free', 'aria-pressed'), 'true');
    await draw([32, 24], [67, 60]);
    const before = await p.evaluate(() => ElevhubProjectAdapter.signature());
    allowed = true;
    await p.waitForSelector('#guide');
    assert.equal(await p.getAttribute('#free', 'aria-pressed'), 'true');
    await click('#guide');
    await click('#topLayer');
    allowed = false;
    await p.waitForSelector('#guide', { state: 'hidden' });
    assert.equal(await p.getAttribute('#drawing', 'data-layer'), '1');
    assert.equal(await p.evaluate(() => ElevhubProjectAdapter.signature()), before);
    await click('#undo');
    assert(await empty());
    allowed = true;
    await p.waitForSelector('#guide');
    await p.unroute(policy);
    await click('#guide');
    console.log('Teacher tracing controls, free drawing, active layer and undo OK');
  }
  for (const t of ['Sol', 'Kat', 'Blomst', 'Hjerte', 'Raket', 'Dino']) {
    await text(t);
    await click('#wood');
    await click('#three');
    await text('Fyld');
    await draw([60, 50]);
    assert(await empty());
    await text('Pynt');
    await draw([60, 50]);
    assert(await empty());
  }
  await text('Flere');
  await text('Cirkel');
  await draw([60, 50]);
  assert(await empty());
  await text('Tegn');
  await draw([60, 50]);
  assert(await empty());
  await draw([53, 22], [30, 22], [30, 75], [90, 75], [90, 22], [67, 22]);
  await click('#steps [data-i=fill]');
  await draw([60, 50]);
  assert.equal(await p.locator('#tips circle').count(), 2);
  assert.equal(await p.getAttribute('#drawing', 'data-tool'), 'pencil');
  await draw([53, 22], [67, 22]);
  assert.equal(await p.textContent('#steps [aria-current=step]'), 'Fyld');
  await click('#undo');
  await click('#undo');
  assert(await empty());
  await draw([30, 20], [90, 20], [90, 80], [30, 80], [30, 20]);
  assert(!(await empty()));
  assert.equal(await p.textContent('#figureTitle'), 'Min figur');
  await text('Fyld');
  await draw([60, 50]);
  await text('Pynt');
  await draw([45, 40]);
  await draw([75, 40]);
  await draw([45, 56], [52, 62], [60, 64], [68, 62], [75, 56]);
  await click('#baseLayer');
  await text('Flere');
  await text('Hul');
  await draw([60, 28]);
  await click('#undo');
  await click('#redo');
  await click('#higher');
  await text('Kat');
  await click('#free');
  await click('#wood');
  await click('#three');
  assert.equal(await p.inputValue('#height'), '13');
  const get = async (t, ext) => {
    await click('#finish');
    assert.equal(await p.locator('#dialog .warning').count(), 0);
    if (t !== 'Gem min tegning') await text('Til en voksen');
    const event = p.waitForEvent('download');
    await text(t);
    const f = await event;
    const file = await f.path();
    assert(f.suggestedFilename().endsWith('.' + ext));
    if (process.env.TEST_OUT) await f.saveAs(path.join(process.env.TEST_OUT, 'own.' + ext));
    return fs.readFile(file);
  };
  const model = await get('Hent til 3D-print', 'stl');
  assert.equal(model.length, 84 + model.readUInt32LE(80) * 50);
  const svg = String(await get('Hent til træ', 'svg'));
  assert(svg.includes('id="skaer"') && svg.includes('id="graver"'));
  const data = await get(sdk ? 'Hent projektfil' : 'Gem min tegning', 'mkv');
  const doc = JSON.parse(data);
  assert.equal(doc.items.length, 5);
  assert.equal(doc.items.filter((x) => x.level === 1).length, 3);
  assert(!data.includes('color') && !data.includes('guide'));
  await require('./laser.cjs')(p, sdk, svg, title, draw);
  await require('./printing.cjs')(p, sdk, model, title);
  if (sdk) {
    await saved();
    assert(
      await p.evaluate(async () => {
        const a = ElevhubProjectAdapter,
          before = a.signature();
        for (const f of [
          '{',
          JSON.stringify({ app: 'other', schema: 1, height: 12, items: [] }),
          JSON.stringify({ ...JSON.parse(before), height: 100 }),
        ]) {
          try {
            await a.import(new Blob([f]));
            return false;
          } catch {}
        }
        return before === a.signature();
      }),
    );
    await p.route('**/_elevhub/projekter/api/save?*', (route) => route.fulfill({ status: 503, body: '{}' }));
    await click('#lower');
    await p.waitForSelector('#status.error');
    assert(!(await empty()));
    await p.unroute('**/_elevhub/projekter/api/save?*');
    await click('#save');
    await saved();
    console.log('SDK autosave, failed write and retry OK');
    await click('#new');
    await name('Næste');
    assert(await empty());
    assert(await p.isDisabled('#undo'));
    await click('#open');
    const frame = p.frameLocator('#elevhub-project-dialog iframe');
    await frame
      .getByRole('button', { name: 'Åbn her: ' + title, exact: true })
      .first()
      .click();
    await p.waitForSelector('#finish:enabled');
    assert.equal(await p.evaluate(() => JSON.parse(ElevhubProjectAdapter.signature()).items.length), 5);
  } else {
    await click('#higher');
    await click('#new');
    assert.equal(await p.textContent('#modalTitle'), 'Nyt projekt?');
    assert.equal(await p.textContent('#ok'), 'Nyt projekt');
    await click('#keep');
    assert(!(await empty()));
    await click('#new');
    await click('#ok');
    assert(await empty());
    await click('#undo');
    assert(!(await empty()));
    await click('#undo');
    await click('#new');
    assert(await empty());
    await click('#open');
    assert.equal(await p.textContent('#modalTitle'), 'Mine projekter');
    await p.setInputFiles('#file', {
      name: 'test.3dindskoling.mkv',
      mimeType: 'application/json',
      buffer: data,
    });
    await p.waitForSelector('#finish:enabled');
    assert.deepEqual(await get('Gem min tegning', 'mkv'), data);
  }
  await click('#help');
  await click('#try');
  assert(!(await empty()));
  await text('Tegn');
  await draw([10, 42], [10, 56]);
  await click('#finish');
  await text('Vis hvor');
  assert.equal(await p.locator('#tips circle').count(), 2);
  await click('#finish');
  assert(await p.isVisible('#dialog .warning'));
  await click('#close');
  await draw([10, 50], [34, 50]);
  await click('#finish');
  assert.equal(await p.locator('#dialog .warning').count(), 0);
  await click('#close');
  await p.setViewportSize({ width: 390, height: 844 });
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await p.getByText('Blomst', { exact: true }).tap();
  await p.tap('#steps [data-i=fill]');
  const sheet = await p.locator('#drawing').boundingBox();
  assert(sheet.y >= 0 && sheet.y + sheet.height <= 844);
  assert.equal(await p.getAttribute('#drawing', 'data-tool'), 'fill');
  await p.getByText('Flere', { exact: true }).tap();
  await p.getByText('Trekant', { exact: true }).tap();
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('Enter');
  await p.keyboard.press('ArrowLeft');
  assert.equal(await p.getAttribute('#drawing', 'data-tool'), 'move');
  assert.deepEqual(errors, []);
  console.log(
    sdk ? 'SDK preview' : 'Standalone',
    'guides, drawing, relief, hole, undo, STL, SVG, project, hints, keyboard and narrow layout OK',
  );
}
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  try {
    await run(b);
  } finally {
    await b.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

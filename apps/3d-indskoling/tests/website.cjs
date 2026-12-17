// Test the public build only. Never allow calls to a school server or a print queue.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function check(browser, url, width) {
  const p = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true });
  p.setDefaultTimeout(9000);
  const errors = [];
  p.on('pageerror', (err) => errors.push(err.message));
  await p.route(/^https?:/, (route) => {
    const request = route.request();
    if (request.method() === 'GET' && request.url().startsWith(url.href)) return route.continue();
    errors.push(request.url());
    return route.abort();
  });
  await p.goto(url.href);
  await p.waitForSelector('#ideas button');
  assert(await p.isDisabled('#finish'));
  await p.click('#free');
  const point = async (x, y) =>
    p.locator('#drawing').evaluate(
      (svg, coords) => {
        const pt = new DOMPoint(...coords).matrixTransform(svg.getScreenCTM());
        return [pt.x, pt.y];
      },
      [x, y],
    );
  await p.mouse.move(...(await point(28, 20)));
  await p.mouse.down();
  for (const xy of [
    [94, 20],
    [94, 82],
    [28, 82],
    [28, 20],
  ]) {
    await p.mouse.move(...(await point(...xy)), { steps: 6 });
  }
  await p.mouse.up();
  await p.locator('#tools').getByText('Fyld', { exact: true }).click();
  await p.mouse.click(...(await point(60, 50)));
  await p.click('#topLayer');
  await p.mouse.click(...(await point(48, 41)));
  const get = async (mode, format) => {
    await p.click('#' + mode);
    await p.click('#finish');
    assert.equal(await p.locator('#print-dialog,#send-print,#print-colours').count(), 0);
    const dialog = p.locator('#dialog');
    assert.doesNotMatch(await dialog.innerText(), /send til print|til en voksen|farve/i);
    assert.deepEqual(await dialog.locator('button:not(#close)').allTextContents(), ['Hent ' + format]);
    const action = dialog.getByRole('button', { name: 'Hent ' + format, exact: true });
    const box = await action.boundingBox();
    assert(box.height >= 44 && box.x >= 0 && box.x + box.width <= width);
    if (process.env.TEST_OUT)
      await p.screenshot({ path: path.join(process.env.TEST_OUT, mode + '-' + width + '.png') });
    const event = p.waitForEvent('download');
    await action.tap();
    const f = await event;
    assert(f.suggestedFilename().endsWith('.' + format.toLowerCase()));
    assert(await dialog.isHidden());
    return fs.readFile(await f.path());
  };
  const model = await get('three', 'STL');
  assert(model.length > 84 && model.length === 84 + 50 * model.readUInt32LE(80));
  const drawing = await get('wood', 'SVG');
  assert.match(drawing.toString(), /<svg .*width="[0-9.]+mm"/);
  for (const id of ['skaer', 'graver']) assert(drawing.includes('id="' + id + '"'));
  assert.deepEqual(await get('split', 'STL'), model);
  assert.deepEqual(await get('wood', 'SVG'), drawing);
  assert.deepEqual(await get('three', 'STL'), model);
  await p.click('#open');
  const event = p.waitForEvent('download');
  await p.getByText('Gem min tegning', { exact: true }).click();
  assert((await event).suggestedFilename().endsWith('.3dindskoling.mkv'));
  assert.deepEqual(errors, []);
  await p.close();
  console.log('Website', width, 'STL, SVG, layer view, local projects and no queue OK');
}

(async () => {
  const url = process.argv.includes('--live')
    ? new URL('https://skoleværkstedet.dk/makervaerkstedet/3d-indskoling/')
    : pathToFileURL(path.resolve('dist/website/index.html'));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  try {
    for (const width of [1366, 390]) await check(browser, url, width);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

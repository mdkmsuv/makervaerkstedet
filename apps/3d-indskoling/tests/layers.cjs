// The same assertions run in the standalone file and with the SDK project bridge.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
module.exports = async function checkLayers(p, sdk, draw) {
  const click = (id) => p.click('#' + id);
  const tool = (name) => p.locator('#tools').getByText(name, { exact: true }).click();
  const tipCount = () => p.locator('#pyntGuide circle').count();
  const file = async (stl = false) => {
    await click('finish');
    if (stl || sdk) await p.getByText('Til en voksen', { exact: true }).click();
    const event = p.waitForEvent('download');
    await p
      .getByText(stl ? 'Hent til 3D-print' : sdk ? 'Hent projektfil' : 'Gem min tegning', { exact: true })
      .click();
    const raw = await fs.readFile(await (await event).path());
    return stl ? raw : JSON.parse(raw);
  };
  await click('free');
  assert(await p.isVisible('#empty'));
  assert(await p.isVisible('#empty3'));
  assert.equal(await p.locator('#guideLines,#startMark').count(), 0);
  await draw([28, 20], [94, 20], [94, 82], [28, 82], [28, 20]);
  await tool('Fyld');
  await draw([60, 50]);
  const base = await file(),
    plain = await file(true);
  assert(base.items.length && base.items.every((o) => !o.level));
  await tool('Pynt');
  assert.equal(await tipCount(), 0);
  await click('hintPynt');
  assert((await tipCount()) > 0);
  await click('showPynt');
  await p.waitForSelector('#dotHints');
  assert.match(await p.textContent('#modalTitle'), /pynt/);
  await click('try');
  assert.deepEqual(await file(), base);
  await click('guide');
  await click('topLayer');
  assert((await tipCount()) > 0);
  await click('hintPynt');
  assert.equal(await tipCount(), 0);
  await click('hintPynt');
  assert.deepEqual(await file(), base);
  await draw([46, 41]);
  await draw([74, 41]);
  await draw([49, 53], [60, 60], [71, 53]);
  const decorated = await file(),
    print = await file(true);
  assert.equal(decorated.items.filter((o) => o.level).length, 3);
  assert.deepEqual(
    decorated.items.filter((o) => !o.level),
    base.items,
  );
  await click('split');
  assert(await p.isVisible('#layerNames'));
  await click('together');
  assert(await p.isHidden('#layerNames'));
  await click('apart');
  assert(await p.isVisible('#layerNames'));
  assert.deepEqual(await file(), decorated);
  assert.deepEqual(await file(true), print);
  await tool('Visk ud');
  assert.equal(await p.getAttribute('#drawing', 'data-layer'), '1');
  await draw([15, 40], [104, 40]); // Cross both eyes and both edges of the model.
  const mouth = await file();
  assert.deepEqual(
    mouth.items.filter((o) => !o.level),
    base.items,
  );
  assert.equal(mouth.items.filter((o) => o.level).length, 1);
  await draw([49, 53], [60, 60], [71, 53]);
  assert.deepEqual(await file(), base);
  assert.deepEqual(await file(true), plain);
  await draw([60, 31]); // Even after the last mark disappears there is no fallback to erasing the base.
  assert.deepEqual(await file(), base);
  await click('undo');
  assert.deepEqual(await file(), mouth);
  await click('undo');
  assert.deepEqual(await file(), decorated);
  await click('redo');
  await click('undo');
  await click('baseLayer');
  await tool('Visk ud');
  await draw([54, 72]);
  assert.notDeepEqual(
    (await file()).items.filter((o) => !o.level),
    base.items,
  );
  await click('undo');
  assert.deepEqual(await file(), decorated);
  await click('three');
  await click('free');
  assert.deepEqual(await file(), decorated);
  for (let i = 0; i < 5; i++) await click('undo');
  assert(await p.isDisabled('#finish'));
  await click('guide');
  console.log('Free drawing, decoration hints, split view and layer-only erasure OK');
};

// Called from browser.cjs. Every simulated job is intercepted before it can leave the browser.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
module.exports = async function checkPrinting(p, sdk, model, title) {
  const red = { hex: '#E84142', name: 'Rød', ready: 0 },
    blue = { hex: '#3678DC', name: 'Blå', ready: 1 };
  let colours = [red, blue, { hex: 'unsafe', name: 'Forkert' }],
    result = 'lost';
  const calls = [];
  await p.route('**/api/print/colours', (r) =>
    colours ? r.fulfill({ json: { colours } }) : r.fulfill({ status: 503, json: {} }),
  );
  await p.route('**/api/jobs', async (r) => {
    const req = r.request();
    calls.push({ headers: req.headers(), payload: req.postDataBuffer() });
    if (result === 'lost') return r.abort('failed');
    if (result === 'unavailable') {
      colours = [blue];
      return r.fulfill({ status: 409, json: { code: 'colour_unavailable' } });
    }
    if (result === 'closed') return r.fulfill({ status: 423, json: {} });
    if (result === 'waiting')
      return r.fulfill({ status: 202, json: { queued: true, code: 'colour_unavailable' } });
    if (result === 'invalid') return r.fulfill({ status: 200, json: {} });
    return r.fulfill({ status: 201, json: { id: 'afe01234deff', status: 'queued' } });
  });
  const click = (id) => p.click('#' + id);
  const choice = (name) => p.getByRole('radio', { name, exact: true });
  const open = async () => {
    await click('finish');
    await click('send-print');
  };
  const expectTitle = async (text) => p.locator('#print-title').filter({ hasText: text }).waitFor();
  await open();
  await choice('Blå').waitFor();
  assert.equal(await p.locator('#print-colour-options input').count(), sdk ? 3 : 6);
  assert(await p.isDisabled('#print-yes'));
  assert(await p.locator('#print-figure').evaluate((el) => el.classList.contains('unknown')));
  await choice('Blå').check();
  assert(!(await p.locator('#print-figure').evaluate((el) => el.classList.contains('unknown'))));
  assert.equal(await p.locator('#print-colour-options input:checked').count(), 1);
  assert.equal(calls.length, 0);
  if (!sdk) {
    const event = p.waitForEvent('download');
    await click('print-yes');
    const f = await event;
    assert.match(f.suggestedFilename(), /Blå.stl$/);
    assert.deepEqual(await fs.readFile(await f.path()), model);
    assert.equal(calls.length, 0);
    return;
  }
  for (const [width, height] of [
    [320, 568],
    [667, 375],
  ]) {
    await p.setViewportSize({ width, height });
    const box = await p.locator('#print-yes').boundingBox();
    assert(box.y >= 0 && box.y + box.height <= height);
    assert(await p.locator('#print-yes').evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  await p.setViewportSize({ width: 1366, height: 768 });
  await click('print-no');
  assert.equal(calls.length, 0);
  await open();
  await choice('Rød').check();
  await click('print-yes');
  await expectTitle('Vi mangler svar');
  const first = calls[0];
  assert.deepEqual(first.payload, model);
  assert.equal(first.headers['x-colour'], red.hex);
  assert.equal(first.headers['x-quality'], 'standard');
  assert.equal(decodeURIComponent(first.headers['x-filename']), title + '.stl');
  assert.match(first.headers['x-request-id'], /^[0-9a-f-]{36}$/);
  await click('print-no');
  await open();
  await expectTitle('Vi mangler svar');
  result = 'invalid';
  await click('print-yes');
  await expectTitle('Vi mangler svar');
  result = 'ok';
  await click('print-yes');
  await expectTitle('Din figur er modtaget');
  assert.match(await p.textContent('#print-message'), /AFE01234/);
  assert.equal(calls.length, 3);
  assert(
    calls.every(
      (c) => c.headers['x-request-id'] === first.headers['x-request-id'] && c.headers['x-colour'] === red.hex,
    ),
  );
  await click('print-no');
  await open();
  await expectTitle('Din figur er modtaget');
  assert(await p.isHidden('#print-yes'));
  await click('print-no');
  await click('higher');
  await open();
  await choice('Rød').check();
  result = 'unavailable';
  await click('print-yes');
  await p.locator('#print-warning').waitFor();
  await choice('Blå').waitFor();
  assert(await p.isDisabled('#print-yes'));
  await choice('Blå').check();
  result = 'waiting';
  await click('print-yes');
  await expectTitle('Gemt i udbakken');
  assert.notEqual(calls[3].headers['x-request-id'], calls[4].headers['x-request-id']);
  assert.equal(calls[4].headers['x-colour'], blue.hex);
  await click('print-no');
  await open();
  await click('print-yes');
  await expectTitle('Gemt i udbakken');
  assert.equal(calls[5].headers['x-request-id'], calls[4].headers['x-request-id']);
  await click('print-no');
  await click('higher');
  colours = null;
  await open();
  await p.locator('#print-message').filter({ hasText: 'Ingen farver' }).waitFor();
  await choice('Vælg for mig').check();
  result = 'closed';
  await click('print-yes');
  await expectTitle('Print er lukket');
  assert.equal(calls[6].headers['x-colour'], 'any');
  await click('print-no');
  await click('undo');
  await click('undo');
  assert.equal(await p.inputValue('#height'), '13');
  console.log('Single colour, receipts, retry IDs, unavailable filament, pending delivery and closure OK');
};

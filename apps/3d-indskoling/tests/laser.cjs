const assert = require('node:assert/strict');
const fs = require('node:fs/promises');

module.exports = async function checkLaser(p, sdk, svg, title, draw) {
  const click = (id) => p.click('#' + id);
  const calls = [];
  let answer = 'lost';
  await p.route('**/api/laser/submit', async (route) => {
    const req = route.request();
    calls.push(req.postDataJSON());
    if (answer === 'lost') return route.abort();
    if (answer === 'closed') return route.fulfill({ status: 423, json: {} });
    if (answer === 'legacy')
      return route.fulfill({ status: 400, json: { error: 'Læreren har lukket Laser lige nu.' } });
    if (answer === 'rejected') return route.fulfill({ status: 400, json: {} });
    if (answer === 'invalid') return route.fulfill({ status: 200, json: {} });
    if (answer === 'waiting') return route.fulfill({ status: 202, json: { queued: true } });
    return route.fulfill({ json: { id: 'a0b1c2d3'.repeat(4), duplicate: true } });
  });
  const before = sdk && (await p.evaluate(() => ElevhubProjectAdapter.signature()));
  const open = async () => {
    await click('finish');
    assert.equal(await p.locator('#send-print').count(), 0);
    await click('send-laser');
    assert(await p.isHidden('#print-dialog'));
  };
  const heading = (text) => p.locator('#modalTitle').filter({ hasText: text }).waitFor();
  await click('wood');
  if (!sdk) {
    await click('finish');
    assert.equal(await p.locator('#send-print,#send-laser').count(), 0);
    const event = p.waitForEvent('download');
    await click('download-wood');
    assert.equal(String(await fs.readFile(await (await event).path())), svg);
    assert.equal(calls.length, 0);
    await click('three');
    return;
  }
  await open();
  assert((await p.textContent('#laser-owner')).includes(title));
  assert.match(await p.textContent('#laser-status'), /Pynten graveres/);
  for (const [width, height] of [
    [320, 568],
    [667, 375],
    [1366, 768],
  ]) {
    await p.setViewportSize({ width, height });
    const box = await p.locator('#laser-yes').boundingBox();
    assert(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
  }
  await click('laser-back');
  assert.equal(calls.length, 0);
  await open();
  await click('laser-yes');
  await heading('Vi mangler svar');
  const first = calls[0];
  assert.equal(first.projekt, title);
  assert.equal(first.klasse, '2Test');
  assert.equal(first.elevnavn, 'Test');
  assert.match(first.requestId, /^[0-9a-f-]{36}$/);
  assert.match(first.svg, /data-laservaerksted="1"/);
  const paths = (s) => Array.from(s.matchAll(/<path [^>]*?\bd="([^"]+)"/g), (match) => match[1]);
  assert.deepEqual(paths(first.svg), paths(svg));
  assert.match(first.svg, /data-operation="engrave-line"/);
  assert.match(first.svg, /data-operation="cut"/);
  await click('laser-back');
  await open();
  await heading('Vi mangler svar');
  for (const [result, text] of [
    ['invalid', 'Vi mangler svar'],
    ['legacy', 'Laserkøen er lukket'],
    ['closed', 'Laserkøen er lukket'],
    ['rejected', 'Tegningen blev afvist'],
    ['waiting', 'Gemt i udbakken'],
    ['ok', 'Modtaget i laserkøen'],
  ]) {
    answer = result;
    await click('laser-yes');
    await heading(text);
  }
  assert.equal(calls.length, 7);
  for (const payload of calls) assert.deepEqual(payload, first);
  assert.match(await p.textContent('#laser-status'), /A0B1C2D3/);
  assert(await p.isHidden('#laser-yes'));
  await click('laser-back');
  assert.equal(await p.evaluate(() => ElevhubProjectAdapter.signature()), before);
  await click('split');
  await click('finish');
  assert(await p.isVisible('#send-print'));
  assert.equal(await p.locator('#send-laser').count(), 0);
  await click('close');
  await click('wood');
  await open();
  await heading('Modtaget i laserkøen');
  await click('laser-back');
  await click('topLayer');
  await draw([36, 32]);
  await open();
  await click('laser-yes');
  await heading('Modtaget i laserkøen');
  assert.notEqual(calls.at(-1).requestId, first.requestId);
  assert.notEqual(calls.at(-1).svg, first.svg);
  await click('laser-back');
  await click('undo');
  await click('baseLayer');
  await click('three');
  assert.equal(await p.evaluate(() => ElevhubProjectAdapter.signature()), before);
  console.log('Laser confirmation, SVG, closing, retries, deduplication and view switching OK');
};

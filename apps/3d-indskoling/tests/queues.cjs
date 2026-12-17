// Only invoked by queues.py. Require its unique temporary preview before drawing or submitting.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

async function run(browser) {
  const [port, nonce, mode] = process.argv.slice(2);
  assert(/^\d+$/.test(port) && /^[a-f0-9]{32}$/.test(nonce));
  const origin = 'http://127.0.0.1:' + port;
  const p = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  p.setDefaultTimeout(7500);
  const health = await (await p.request.get(origin + '/api/runtime/health')).json();
  assert.equal(health.testInstance, nonce);
  assert.equal(health.app, '3d-indskoling');
  const online = mode === 'online';
  const click = (id) => p.click('#' + id);
  const responses = [];
  p.on('response', (r) => {
    if (r.request().method() === 'POST' && r.url().startsWith(origin + '/api/'))
      responses.push([new URL(r.url()).pathname, r.status()]);
  });
  await p.goto(origin);
  await p.fill('#project-classroom', '1Test');
  await p.fill('#project-student', 'Test');
  await p.fill('#project-title', 'Figur ' + mode);
  await click('project-start-confirm');
  await click('free');
  const box = await p.locator('#drawing').boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await p.mouse.move(x - 70, y - 70);
  await p.mouse.down();
  for (const [dx, dy] of [
    [70, -70],
    [70, 70],
    [-70, 70],
    [-70, -70],
  ])
    await p.mouse.move(x + dx, y + dy, { steps: 5 });
  await p.mouse.up();
  await p.locator('#tools').getByText('Fyld', { exact: true }).click();
  await p.mouse.click(x, y);
  await click('topLayer');
  await p.mouse.click(x - 25, y - 15);
  await p.mouse.click(x + 25, y - 15);
  await click('wood');
  await click('finish');
  await click('send-laser');
  assert.equal(responses.length, 0);
  await click('laser-yes');
  await p.getByText(online ? 'Modtaget i laserkøen' : 'Gemt i udbakken', { exact: true }).waitFor();
  if (!online) {
    await click('laser-yes');
    await p.getByText('Gemt i udbakken', { exact: true }).waitFor();
  }
  await click('laser-back');
  await click(online ? 'split' : 'three');
  await click('finish');
  await click('send-print');
  await p.locator('#print-colour-options input[value="' + (online ? '#3678DC' : 'any') + '"]').check();
  await click('print-yes');
  await p
    .locator('#print-title')
    .filter({ hasText: online ? 'Din figur er modtaget' : 'Gemt i udbakken' })
    .waitFor();
  assert.deepEqual(
    responses,
    online
      ? [
          ['/api/laser/submit', 200],
          ['/api/jobs', 201],
        ]
      : [
          ['/api/laser/submit', 202],
          ['/api/laser/submit', 202],
          ['/api/jobs', 202],
        ],
  );
  console.log(mode, responses);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

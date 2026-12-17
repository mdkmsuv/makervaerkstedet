const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const root = path.join(__dirname, '..');
const start = fs.readFileSync(path.join(root, 'ansible/roles/kiosk/templates/start.html.j2'), 'utf8');
const creative = fs.readFileSync(path.join(root, 'server/elevhub/web/assets/creative-hub.js'), 'utf8');
assert.doesNotMatch(start, /OFFLINE_APPS|LOKALE_APP_URLER\.(microbit)|LOKALE_APP_URLER\['3dprint'\]/);
assert.match(start, /127\.0\.0\.1:8790\/apps/);
assert.match(start, /installeredeApps = \[\]; katalogKlar = false/);
assert.match(start, /local_start: app\.start/);
assert.match(start, /if \(app.local_start\) return adresse\(app\)/);
assert.match(start, /const INTERNET_APP = \{id: 'internet'/);
assert.match(start, /id="catalog-error"[^>]+role="alert"/);
assert.match(creative, /connection\(ok,offlineMode=false\)/);
assert.match(creative, /app\.requires_internet\s*\?\s*'Kræver internet'/);
console.log('kiosk installed offline catalog contract: ok');

test('invalid status and app entries reject before the kiosk applies the policy', async () => {
  const source = start.match(/async function meld\(visning\) \{[\s\S]*?\n\}/)[0];
  let reply;
  const meld = vm.runInNewContext(`(${source})`, {
    AbortController, setTimeout, clearTimeout, HUB: 'https://school.example.test', UI_TOKEN: 'synthetic-kiosk', COMPUTER: 'test',
    fetch: async () => ({ok: true, status: 200, json: async () => reply}),
  });
  const internet = {id: 'internet', aaben: true};
  for (reply of [null, {}, {apps: null}, {apps: [null]}, {apps: [internet, null]},
                 {apps: [{id: 'internet', aaben: 'false'}]}, {apps: [{aaben: true}]}]) {
    await assert.rejects(meld('start'), {name: 'Error'});
  }
  for (reply of [{apps: []}, {apps: [internet, {id: 'scratch', aaben: false}]}]) {
    assert.equal(await meld('start'), reply);
  }
});

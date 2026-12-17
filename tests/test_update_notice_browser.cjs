'use strict';
// node tests/test_update_notice_browser.cjs
// Render the actual teacher panel. Playwright fulfils every request in memory.
// Login/logout are simulated. Any other write, including a manual update check, fails the test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const web = path.resolve(__dirname, '../system/linux-elevhub/server/elevhub/web');
const origin = 'http://127.0.0.1:18879';
const endpoints = ['/api/admin/server-update', '/api/admin/updates', '/api/admin/apps'];
const output = process.env.ELEVHUB_TEST_OUTPUT;

function status() {
  const hash = 'a'.repeat(64), catalog = 'b'.repeat(64), computer = 'test-pc-01';
  const student = {role:'student', platform:'debian-amd64'};
  const server = {schema:1, available:true, installed_version:'2.1.0-20261212.1',
    state:'available', candidate:{version:'2.1.0-20261216.1', manifest_sha256:'c'.repeat(64), size:1024000},
    command_id:null, code:null, downloaded_bytes:0, total_bytes:1024000, updated_at:null, queues_paused:null};
  const computers = {schema:1, revision:1, unbound_devices:[], catalog_errors:[],
    catalog:[{...student, component:'studentcore', version:'2.1.0~20261216.2', orderable:true, manifest_sha256:hash}],
    devices:[{...student, device:computer, desired:[], update_hashes:[hash],
      installed:[{component:'studentcore', version:'2.1.0~20261212.1'}]}]};
  const apps = {schema:1, revision:1, catalog_sha256:catalog, jobs:[], defaults:[], catalog_errors:[],
    catalog:[{catalog_sha256:catalog, descriptor:{id:'folie', navn:'Folie', description:'Tegn til folieskæring.',
      version:'1.1.0', offline:true, kraever_internet:false}}],
    devices:[{device:computer, capable:true, inventory_known:true, update_ids:['folie'],
      installed:[{id:'folie', state:'installed', version:'1.0.2'}]}]};
  return {server, computers, apps};
}

async function fixture(browser, options, run) {
  const context = await browser.newContext({viewport:options.viewport || {width:1366,height:768},
    locale:'da-DK', serviceWorkers:'block', reducedMotion:'reduce'});
  const page = await context.newPage();
  const data = status(), errors = [], failures = new Set(), reads = new Set();
  const {server, computers, apps} = data;
  const replies = {
    [endpoints[0]]:server, [endpoints[1]]:computers, [endpoints[2]]:apps,
    '/api/admin/updates/source':{schema:1, enabled:false, state:'idle'},
    '/api/admin/school-profile':{revision:1, profile:{school_name:'Prøveskolen', colour:'#226541'}, fonts:[]},
    '/api/laerer/oversigt':{computere:[{navn:'Test-pc-01', online:true, visning:'start'}], apps:[], pause:{paused:false}},
    '/api/laerer/lokale-paneler':{}, '/api/laerer/system':{server:{release_id:server.installed_version}, tls:{}},
    '/api/makerspace/print-access':{blocked:[]},
    '/api/makerspace/printer-status':{printers:[]}, '/api/makerspace/state':{sources:{printers:'ok'}, inventory:[]}
  };
  let signedIn = false;
  page.setDefaultTimeout(5500);
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.install();
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), name = url.pathname;
    if (url.origin === origin) {
      if (request.method() === 'POST' && ['/api/laerer/login','/api/laerer/logout'].includes(name)) {
        signedIn = name.endsWith('/login');
        return route.fulfill({json:{ok:true}});
      }
      if (request.method() === 'GET') {
        if (name === '/api/laerer/session') return route.fulfill({json:{logget_ind:signedIn,kode_valgt:true,lokal:false}});
        if (Object.hasOwn(replies,name)) {
          if (!signedIn) errors.push('Read before login: ' + name);
          reads.add(name);
          if (failures.has(name)) return route.fulfill({status:503, json:{error:'unavailable'}});
          return route.fulfill({json:replies[name]});
        }
        const file = path.resolve(web, name === '/' ? 'kontrolpanel.html' : '.' + name);
        if (file.startsWith(web + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile())
          return route.fulfill({path:file});
        if (name === '/favicon.ico') return route.fulfill({status:204});
      }
    }
    errors.push(request.method() + ' ' + name);
    return route.abort();
  });
  const modal = page.locator('#update-notice'), open = page.locator('#update-notice-open');
  async function cycle(action) {
    const responses = endpoints.map(endpoint => page.waitForResponse(origin + endpoint));
    await action();
    for (const response of await Promise.all(responses)) await response.finished();
    await page.clock.runFor(1000);
  }
  async function login() {
    await page.locator('#password').fill('synthetic-only');
    await cycle(() => page.locator('#login-submit').press('Enter'));
    await page.locator('#panel').waitFor();
  }
  const poll = () => cycle(() => page.clock.fastForward(16000));
  async function shot(name) {
    if (!output) return;
    fs.mkdirSync(output, {recursive:true});
    await page.screenshot({path:path.join(output, name + '.png')});
  }
  try {
    await page.goto(origin + '/' + (options.hash || ''));
    await page.locator('#password').waitFor();
    assert.equal(reads.size, 0);
    await run({page, data, failures, modal, open, login, poll, shot});
  } finally {
    await context.close();
    assert.deepEqual(errors, [], 'No panel errors, unmocked requests or update orders');
  }
}

const targets = [
  ['#serveropdatering', '#server-update-title'],
  ['#opdateringer', '#updates-title'],
  ['#katalog', '#apps-title']
];
const focus = page => page.evaluate(() => document.activeElement.id);
const links = modal => modal.locator('a:visible').evaluateAll(nodes => nodes.map(node => node.hash).sort());
const quiet = ({server, computers, apps}) => {
  Object.assign(server, {state:'current', candidate:null, published_version:server.installed_version});
  computers.devices[0].update_hashes = [];
  apps.devices[0].update_ids = [];
};

async function journey({page, modal, open, login, poll, shot}) {
  await login();
  await modal.waitFor();
  assert.equal(await focus(page), 'update-notice-later');
  assert.deepEqual(await links(modal), targets.map(([hash]) => hash).sort());
  const message = await modal.innerText();
  for (const label of ['2.1.0-20261216.1','2.1.0~20261216.2','Folie 1.1.0']) assert(message.includes(label), label);
  assert.doesNotMatch(message, /test-pc-01|[a-f0-9]{64}/i);
  const warning = await page.locator('#update-notice-warning').innerText();
  for (const word of [/print/i, /laser/i, /gem/i]) assert.match(warning, word);
  await shot('laerer-opdateringer');
  await page.keyboard.press('Enter'); // Ikke nu
  await modal.waitFor({state:'hidden'});
  assert.equal(await focus(page), 'update-notice-open');
  await poll();
  assert(await modal.isHidden(), 'Polling interrupted the teacher again');
  await shot('laerer-forside');
  await open.press('Enter');
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  assert.equal(await focus(page), 'update-notice-open');
  for (const [hash, heading] of targets) {
    await open.press('Enter');
    await modal.locator('a[href="' + hash + '"]').press('Enter');
    await page.locator(heading).waitFor();
    assert.equal(new URL(page.url()).hash, hash);
    assert(await modal.isHidden());
    await page.goBack();
    await open.waitFor();
    assert(await modal.isHidden(), 'Back must not trigger another popup');
  }
  await page.locator('#logout').click();
  await page.locator('#password').waitFor();
  assert(await modal.isHidden() && await open.isHidden());
}

async function mobile({page, modal, open, login, poll, failures, shot}) {
  await login();
  await modal.waitFor();
  assert(await modal.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot('laerer-mobil');
  await page.keyboard.press('Shift+Tab');
  assert(await modal.locator('a:focus').count(), 'Keyboard should reach a notice link');
  failures.add(endpoints[0]); // Remove server and the focused app link, leaving the computer update.
  failures.add(endpoints[2]);
  await poll();
  assert.deepEqual(await links(modal), ['#opdateringer']);
  assert.equal(await focus(page), 'update-notice-later');
  failures.add(endpoints[1]);
  await poll();
  assert(await modal.isHidden() && await open.isHidden(), 'Stale updates were still offered');
}

async function published({page, data, modal, open, login, poll, shot}) {
  quiet(data);
  await login();
  assert(await open.isHidden() && await modal.isHidden(), 'Version differences alone are not update eligibility');
  data.server.published_version = '2.1.0-20261217.1';
  await poll();
  await modal.waitFor();
  assert.deepEqual(await links(modal), ['#serveropdatering']);
  const message = await modal.innerText();
  assert(message.includes(data.server.published_version));
  assert.match(message, /en ny opdatering/i);
  assert.match(message, /søg efter opdatering/i);
  assert.doesNotMatch(message, /elevcomputer/i);
  await shot('laerer-ny-version');
  await modal.locator('a:visible').click();
  await page.locator('#server-update-check').waitFor();
  const hint = page.locator('#server-update-published');
  await hint.waitFor();
  assert.match(await hint.innerText(), /søg efter opdatering/i);
  assert(await page.locator('#server-update-check').isEnabled());
  assert(await page.locator('#server-update-install').isHidden());
}

async function main() {
  const browser = await chromium.launch({headless:true,
    channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined)});
  try {
    await fixture(browser, {}, journey);
    await fixture(browser, {viewport:{width:390,height:844}}, mobile);
    await fixture(browser, {viewport:{width:844,height:390}}, async ({page, modal, login}) => {
      await login();
      await modal.waitFor();
      assert(await modal.evaluate(dialog => {
        const {top, bottom} = dialog.getBoundingClientRect();
        const focus = document.activeElement.getBoundingClientRect();
        return dialog.contains(document.activeElement) && focus.top >= top && focus.bottom <= bottom;
      }), 'Initial keyboard focus must stay visible in a short window');
      await page.keyboard.press('Tab');
      assert(await modal.locator('a:focus').count());
      await page.keyboard.press('Escape');
      await modal.waitFor({state:'hidden'});
    });
    await fixture(browser, {}, published);
    await fixture(browser, {hash:'#katalog'}, async ({page, modal, login, poll}) => {
      await login();
      await page.locator('#apps-title').waitFor();
      await poll();
      assert(await modal.isHidden(), 'Do not interrupt an open task');
    });
    console.log('PASS teacher update notice, dismissal, links, eligibility, stale replies, mobile and logout');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

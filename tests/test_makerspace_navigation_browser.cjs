'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {AxeBuilder} = require('@axe-core/playwright');

const origin = 'http://127.0.0.1:18881';
const web = path.resolve(__dirname, '../system/linux-elevhub/server/elevhub/web');
const state = {
  machines: [{id: 'station-1', name: 'Sybord', location: 'Lokale 1', version: 1}], workflows: [{id: 'manual-1', name: 'Klargøring', kind: 'manual'}], jobs: [],
  observed_machines: [], templates: {},
  printer_administration: {
    status: 'ok', queue: {id: 'print', paused: false, version: 1}, models: [], bed_types: [],
    printers: [], workflow_jobs: [],
  },
  laser_administration: {status: 'ok', stations: [], jobs: []},
};

async function main() {
  const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined)});
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 900}});
    const page = await context.newPage();
    const out = process.env.MKV_BROWSER_REPORT;
    if (out) fs.mkdirSync(out, {recursive: true});
    await page.clock.install();
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const {pathname} = new URL(route.request().url());
      if (route.request().method() !== 'GET') {
        writes.push(pathname);
        return route.abort();
      }
      if (pathname === '/api/makerspace/state') return route.fulfill({json: state});
      const file = pathname === '/makerspace' ? 'makerspace.html' : pathname.slice(1);
      if (/^makerspace(?:-[a-z-]+)?\.(?:html|css|js)$/.test(file)) return route.fulfill({path: path.join(web, file)});
      return route.fulfill({status: 404});
    });
    await page.goto(origin + '/makerspace');
    const nav = page.getByRole('navigation', {name: 'Maskiner og opgaver'});

    await nav.getByRole('link', {name: 'Print', exact: true}).waitFor({timeout: 5000});
    assert.equal(await page.locator('#print-workflows-title').isVisible(), true);
    await page.getByText('Printkøen er åben.', {exact: false}).waitFor();
    if (out) await page.screenshot({path: path.join(out, 'maskiner-print-desktop.png'), fullPage: true});
    assert.equal(await page.locator('#printer-form').isHidden(), true);
    assert.equal(await page.locator('#print-workflow-bindings').isHidden(), true);
    const printSettings = page.getByText('Vælg arbejdsgang for en printer', {exact: true});
    await printSettings.press('Enter');
    assert.equal(await page.locator('#print-workflow-bindings').isVisible(), true);
    await nav.getByRole('link', {name: 'Laser', exact: true}).press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'lasers-title');
    assert.equal(await page.locator('#laser-form').isHidden(), true);
    await page.getByText('Administrér laserstationer', {exact: true}).press('Enter');
    assert.equal(await page.locator('#laser-form').isVisible(), true);
    await nav.getByRole('link', {name: 'Opsætning', exact: true}).press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'setup-heading');
    assert.equal(await page.locator('#printer-form').isHidden(), true);
    assert.equal(await page.locator('#machine-form').isHidden(), true);
    assert.equal(await page.locator('#workflow-form').isHidden(), true);
    if (out) await page.screenshot({path: path.join(out, 'maskinopsaetning-desktop.png'), fullPage: true});
    const edit = page.getByRole('region',{name:'Manuelle stationer'}).getByRole('button',{name:'Redigér',exact:true});
    await edit.press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'machine-name');
    assert.equal(await page.locator('#machine-name').inputValue(), 'Sybord');
    await page.locator('#machine-cancel').press('Enter');
    assert.equal(await edit.evaluate(button => document.activeElement === button), true);
    const addPrinter = page.getByRole('button', {name: 'Tilføj printer', exact: true});
    await addPrinter.press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'printer-name');
    await page.locator('#printer-cancel').press('Enter');
    assert.equal(await addPrinter.evaluate(button => document.activeElement === button), true);
    await page.getByRole('button', {name: 'Ny arbejdsgang', exact: true}).press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'workflow-name');
    await page.locator('#workflow-cancel').press('Enter');
    await page.getByRole('button', {name: 'Ny station', exact: true}).press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'machine-name');
    await page.locator('#machine-name').fill('Ugemt navn');
    await page.locator('#machine-workflow').selectOption('manual-1');
    await nav.getByRole('link', {name: 'Manuelle opgaver', exact: true}).press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'jobs-title');
    state.jobs.push({title: 'Ny manuel prøveopgave', status: 'active'});
    state.workflows=[];
    await page.clock.fastForward(16000);
    await page.getByRole('heading', {name: 'Ny manuel prøveopgave'}).waitFor({timeout: 5000});
    await page.goBack();
    await page.waitForFunction(() => document.activeElement?.id === 'setup-heading');
    assert.equal(await page.locator('#machine-name').inputValue(), 'Ugemt navn');
    assert.equal(await page.locator('#machine-workflow').inputValue(), 'manual-1');
    await page.goto(origin + '/makerspace#printers-title');
    assert.equal(await page.locator('#printers-title').isVisible(), true);
    await page.setViewportSize({width: 320, height: 844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await nav.getByRole('link', {name: 'Print', exact: true}).click();
    await page.getByText('Printkøen er åben.', {exact: false}).waitFor();
    await printSettings.press('Enter');
    if (out) await page.screenshot({path: path.join(out, 'maskiner-print-mobil.png'), fullPage: true});
    const findings = await new AxeBuilder({page}).include('#machine-nav').include('#printopgaver').analyze();
    assert.deepEqual(findings.violations.map(item => item.id), []);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('PASS machine task navigation, keyboard, Back, draft, deep link, mobile, axe');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

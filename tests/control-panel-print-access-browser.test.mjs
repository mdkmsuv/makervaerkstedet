import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {AxeBuilder} from '@axe-core/playwright';
import {chromium} from 'playwright';

const base = 'https://control.example.test';
const web = fileURLToPath(new URL('../system/linux-elevhub/server/elevhub/web/', import.meta.url));
const endpoint = '/api/makerspace/print-access';

test('the control panel opens only the requested print access and handles a failed attempt', async () => {
  const browser = await chromium.launch({channel: 'chrome'});
  try {
    const context = await browser.newContext({viewport: {width: 320, height: 844}});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const posts = [];
    const until = Date.now() / 1000 + 3600;
    const id = 'a'.repeat(32);
    const ipv6 = '2001:db8:1111:2222:3333:4444:5555:6666';
    let overviewAvailable = true;
    let needsReview = true;
    let blocked = [
      {id, computer: '192.0.2.2', blocked_until: until},
      {id: 'b'.repeat(32), computer: ipv6, blocked_until: until}
    ];
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== base) return route.abort();
      const send = json => route.fulfill({json});
      if (url.pathname === '/api/laerer/session') return send({logget_ind: true});
      if (url.pathname === '/api/laerer/oversigt') return overviewAvailable
        ? send({computere: [{navn: 'Værksted 02', ip: '192.0.2.2'}], apps: []})
        : route.fulfill({status: 503, json: {}});
      if (url.pathname === '/api/makerspace/printer-status') {
        const observed_at = Date.now() / 1000;
        return send({
          sources: {printers: 'ok'},
          print_review_url: 'https://print.example.test:8781/laerer',
          inventory: [
            {adapter: 'bambu', source_id: 'orange', name: 'Orange printer', status: needsReview ? 'attention' : 'ready', observed_at},
            {adapter: 'bambu', source_id: 'white', name: 'Hvid printer', status: needsReview ? 'bed' : 'ready', observed_at},
            {adapter: 'bambu', source_id: 'green', name: 'Grøn printer', status: 'preparing', observed_at},
            {adapter: 'bambu', source_id: 'old', name: 'Gammel observation', status: 'attention', observed_at: observed_at - 3600}
          ]
        });
      }
      if (url.pathname === endpoint) {
        if (req.method() === 'POST') {
          posts.push(req.postDataJSON());
          if (posts.length === 1) return route.fulfill({status: 503, json: {error: 'Midlertidig fejl'}});
          blocked = blocked.filter(row => row.id !== req.postDataJSON().id);
        }
        return send({blocked});
      }
      if (url.pathname.startsWith('/api/')) return send({});
      try {
        await route.fulfill({path: path.join(web, url.pathname === '/kontrolpanel' ? 'kontrolpanel.html' : url.pathname.slice(1))});
      } catch {
        await route.fulfill({status: 404});
      }
    });

    await page.goto(base + '/kontrolpanel#printopgaver');
    const alert = page.getByRole('region', {name:'Printere der skal ses til'});
    await alert.getByText('Orange printer', {exact:true}).waitFor({timeout:3000});
    assert.equal(await alert.getByText('Hvid printer', {exact:true}).isVisible(), true);
    assert.equal(await alert.getByText('Gammel observation', {exact:true}).count(), 0);
    assert.deepEqual((await new AxeBuilder({page}).include('#print-review-notice').analyze()).violations.map(v => v.id), []);
    const reviewLink = alert.getByRole('link', {name:'Se printerstatus',exact:true});
    await reviewLink.press('Enter');
    await page.waitForFunction(()=>document.activeElement?.id==='printer-status-heading');
    const printerStatus = page.locator('#printer-summary');
    await printerStatus.getByText('Orange printer', {exact: true}).waitFor();
    assert.equal(await printerStatus.getByRole('link', {name: 'Kontrollér printeren Orange printer'}).getAttribute('href', {timeout: 1500}),
      '#printer-orange');
    assert.equal(await printerStatus.getByRole('link', {name: 'Kontrollér printeren Hvid printer'}).getAttribute('href'),
      '#printer-white');
    assert.equal(await printerStatus.getByRole('link', {name: 'Kontrollér printeren Grøn printer'}).count(), 0);
    assert.equal(await printerStatus.getByRole('link', {name: 'Kontrollér printeren Gammel observation'}).count(), 0);
    await page.goBack();
    await page.waitForFunction(()=>document.activeElement?.id==='print-review-notice-link');
    needsReview = false;
    await page.getByRole('button',{name:'Hent printstatus',exact:true}).click();
    await alert.waitFor({state:'hidden',timeout:5000});
    await page.getByRole('link',{name:'Status og adgang',exact:true}).press('Enter');
    const section = page.getByRole('region', {name: 'Printadgang', exact: true});
    const button = section.getByRole('button', {name: 'Ophæv blokering for Værksted 02'});
    await button.waitFor();
    const other = section.getByRole('button', {name: 'Ophæv blokering for ' + ipv6});
    assert.equal(await other.isVisible(), true);
    assert.equal(await section.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    assert.deepEqual((await new AxeBuilder({page}).include('#print-blocks-heading').include('#print-blocks-list').analyze()).violations.map(v => v.id), []);
    await button.press('Enter');
    await section.getByRole('alert').getByText(/Ophævelsen kunne ikke bekræftes/).waitFor();
    assert.equal(await button.evaluate(node => document.activeElement === node), true);
    await page.keyboard.press('Enter');
    await section.getByText('Printadgangen er åbnet for Værksted 02.').waitFor();
    assert.equal(await button.count(), 0);
    assert.equal(await other.isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'print-blocks-heading');
    assert.deepEqual(posts, [{id}, {id}]);
    overviewAvailable = false;
    await page.reload();
    await other.waitFor();
    assert.equal(await other.isEnabled(), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the queue is repaired in place even when a legacy teacher URL is configured', async () => {
  const browser = await chromium.launch({channel: 'chrome'});
  try {
    const context = await browser.newContext({viewport:{width:1366,height:768}});
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [], outside = [], writes = [];
    let available = false;
    const job = {id:'a'.repeat(32),filename:'Testmodel.stl'};
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const req=route.request(), url = new URL(req.url());
      const send = json => route.fulfill({json});
      if (url.origin !== base) {outside.push(url.origin); return route.abort();}
      if (url.pathname === '/api/laerer/session') return send({logget_ind:true});
      if (url.pathname === '/api/laerer/oversigt') return send({computere:[], apps:[]});
      if (url.pathname === '/api/makerspace/printer-status') return send({
        sources:{printers:'unavailable'},print_review_url:'https://print.example.test:8781/laerer'
      });
      if (url.pathname === '/api/makerspace/print-queue') {
        if (!available) return route.fulfill({status:503, json:{error:'Prøv igen.'}});
        if (req.method() === 'POST') {
          writes.push(req.postDataJSON());
          if (writes.length === 1) return route.fulfill({status:409,json:{error:'Hent igen.'}});
          return send({id:job.id, status:'cancelled'});
        }
        return send({jobs:writes.length < 2 ? [job] : []});
      }
      if (url.pathname.startsWith('/api/')) return send({});
      const file = url.pathname === '/kontrolpanel' ? 'kontrolpanel.html' : url.pathname.slice(1);
      try { await route.fulfill({path:path.join(web,file)}); } catch { await route.fulfill({status:404}); }
    });
    await page.goto(base + '/kontrolpanel#teacher-queue');
    await page.locator('#waiting-print-fallback').waitFor();
    assert.equal(await page.locator('a[href*="print.example.test"]').count(),0);
    await page.getByText('Printerstatus mangler.',{exact:false}).waitFor();
    available = true;
    await page.getByRole('button',{name:'Hent printstatus',exact:true}).click();
    const remove = page.getByRole('button',{name:'Fjern fra køen · Testmodel.stl · AAAAAAAA',exact:true});
    await remove.waitFor();
    page.once('dialog', d=>d.dismiss());
    await remove.press('Enter');
    assert.equal(writes.length,0);
    page.on('dialog', d=>d.accept());
    await remove.click();
    await page.getByText('Printet venter ikke længere i køen.').waitFor();
    await remove.click();
    await page.getByText('Ingen print venter i køen.').waitFor();
    assert.deepEqual(writes, [{id:job.id,confirmed:true},{id:job.id,confirmed:true}]);
    assert.deepEqual(outside,[]);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

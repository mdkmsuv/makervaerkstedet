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
      if (url.pathname === '/api/makerspace/state') {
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
      'https://print.example.test:8781/laerer#printer-orange');
    assert.equal(await printerStatus.getByRole('link', {name: 'Kontrollér printeren Hvid printer'}).getAttribute('href'),
      'https://print.example.test:8781/laerer#printer-white');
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

test('the control panel opens the protected print queue even when printer status is unavailable', async () => {
  const browser = await chromium.launch({channel: 'chrome'});
  try {
    const context = await browser.newContext({viewport: {width: 320, height: 844}});
    const page = await context.newPage();
    const printOrigin = 'https://print.example.test:8781';
    let releaseTeacherState, teacherStateRequested;
    const teacherStateGate = new Promise(resolve => { releaseTeacherState=resolve; });
    const firstTeacherState = new Promise(resolve => { teacherStateRequested=resolve; });
    const printWeb = fileURLToPath(new URL('../system/web/', import.meta.url));
    const writes = [];
    let configured = true, unavailableOverview = false;
    let printSession = false;
    let jobs = [{id: 'first', filename: 'Første model.stl', status: 'queued', created: 1},
      {id: 'second', filename: 'Anden model.stl', status: 'queued', created: 2}];
    await page.route('**/*', async route => {
      const request = route.request();
      const {origin, pathname} = new URL(request.url());
      if (![base, printOrigin].includes(origin)) return route.abort();
      const send = json => route.fulfill({json});
      if (origin === base && pathname === '/api/laerer/session') return send({logget_ind: true});
      if (origin === base && pathname === '/api/makerspace/state' && unavailableOverview) return route.fulfill({status:503,json:{}});
      if (origin === base && pathname === '/api/makerspace/state') return send({
        sources: {printers: 'unavailable'}, ...(configured && {print_review_url: printOrigin + '/laerer'})
      });
      if (origin === base && pathname === '/api/makerspace/print-queue') return route.fulfill({status:503,json:{error:'Køen er ikke tilgængelig'}});
      if (origin === printOrigin && pathname === '/api/auth/status') return send({teacher: printSession});
      if (origin === printOrigin && pathname === '/api/auth/login') {
        assert.deepEqual(request.postDataJSON(), {code: 'syntetisk-kode'});
        printSession = true;
        return send({ok: true});
      }
      if (origin === printOrigin && pathname === '/api/state') {
        if (printSession) {
          teacherStateRequested();
          await teacherStateGate;
        }
        return send({printers: [], colours: [], paused: true, demo: true, jobs: printSession ? jobs : []});
      }
      if (origin === printOrigin && pathname === '/api/jobs/resolve') {
        assert.equal(printSession, true);
        const body = request.postDataJSON();
        writes.push(body);
        if (writes.length === 1) return route.fulfill({status: 409, json: {error: 'Printet kunne ikke fjernes. Prøv igen.'}});
        jobs = jobs.filter(job => job.id !== body.id);
        return send({ok: true});
      }
      if (pathname.startsWith('/api/')) return send({});
      const file = pathname === '/kontrolpanel' ? 'kontrolpanel.html'
        : pathname === '/laerer' ? 'index.html' : pathname.slice(1);
      await route.fulfill({path: path.join(origin === base ? web : printWeb, file)}).catch(() => route.fulfill({status: 404}));
    });

    await page.goto(base + '/kontrolpanel');
    const printerEntry=page.getByRole('link',{name:/^3D-printere/});
    await printerEntry.press('Enter');
    await page.waitForURL(/#printopgaver$/,{timeout:5000});
    const printerNavigation=page.getByRole('navigation',{name:'Printeropgaver'});
    await printerNavigation.getByRole('link',{name:'Status og adgang',exact:true}).press('Enter');
    await page.getByRole('region',{name:'Printadgang',exact:true}).waitFor();
    await page.getByText('Printerstatus kunne ikke hentes.', {exact: false}).waitFor();
    await printerNavigation.getByRole('link', {name: 'Printopgaver', exact: true}).press('Enter');
    const queueLink = page.getByRole('link', {name: 'Åbn køen i Printværkstedet', exact:true});
    await queueLink.waitFor({timeout: 2500});
    assert.equal(await queueLink.evaluate(link => link.getBoundingClientRect().height >= 44
      && link.getBoundingClientRect().right <= innerWidth), true);
    await page.getByText('Brug Printværkstedets lærerkode.',{exact:true}).waitFor();
    assert.deepEqual((await new AxeBuilder({page}).include('[data-view="printere"]').analyze()).violations.map(({id}) => id), []);
    await queueLink.press('Enter');
    await page.waitForURL(printOrigin + '/laerer#teacher-queue');
    assert.equal(await page.getByRole('button', {name: 'Fjern fra køen'}).count(), 0);
    await page.getByLabel('Lærerkode').fill('syntetisk-kode');
    await page.getByRole('button', {name: 'Åbn', exact: true}).click();
    const heading = page.getByRole('heading', {name: 'Print i kø', exact: true});
    try {
      await firstTeacherState;
      assert.equal(await heading.isHidden(),true,'Vent på lærerens køstatus før overskriften får fokus');
    } finally { releaseTeacherState(); }
    await heading.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Print i kø');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator(':focus').getAttribute('data-resolve'), 'first');
    await page.waitForResponse(response => new URL(response.url()).pathname === '/api/state');
    assert.equal(await page.locator(':focus').getAttribute('data-resolve'), 'first');
    const queue = page.getByRole('region', {name: 'Print i kø'});
    const remove = queue.getByRole('button', {name: 'Fjern fra køen: Første model.stl'});
    assert.equal(await remove.evaluate(button => button.getBoundingClientRect().height >= 44), true);
    await page.keyboard.press('Enter');
    const selectedRow = queue.locator('.attention-row').filter({has: page.getByRole('button', {name: 'Fjern fra køen: Første model.stl'})});
    await selectedRow.getByRole('alert').getByText('Printet kunne ikke fjernes. Prøv igen.').waitFor();
    assert.equal(await remove.evaluate(button => document.activeElement === button), true);
    assert.deepEqual((await new AxeBuilder({page}).include('#teacher-queue').include('#teacher-queue-error').analyze()).violations.map(({id}) => id), []);
    await page.keyboard.press('Enter');
    await queue.getByText('Første model.stl', {exact: true}).waitFor({state: 'hidden'});
    assert.equal(await queue.getByText('Anden model.stl', {exact: true}).isVisible(), true);
    assert.deepEqual(writes, [{id: 'first', result: 'cancelled'}, {id: 'first', result: 'cancelled'}]);
    await page.waitForFunction(() => document.activeElement?.textContent === 'Print i kø');

    await page.goBack();
    await queueLink.waitFor();
    configured = false;
    await page.getByRole('button', {name: 'Hent printstatus', exact: true}).click();
    await page.getByText('Printkøens adresse er ikke sat op.', {exact: false}).waitFor();
    assert.equal(await queueLink.count(), 0);
    unavailableOverview = true;
    await page.getByRole('button', {name: 'Hent printstatus', exact: true}).click();
    await page.getByText('Printværkstedets adresse kunne ikke hentes. Vælg Hent printstatus igen.',{exact:true}).waitFor({timeout:3000});
    unavailableOverview = false; configured = true;
    await page.getByRole('button', {name: 'Hent printstatus', exact: true}).click();
    await queueLink.waitFor({timeout:3000});
  } finally {
    await browser.close();
  }
});

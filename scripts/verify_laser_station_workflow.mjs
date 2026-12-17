// Headless regression checks for the teacher operated laser station.
// Uses a private static server and Playwright route mocks only.
import { createServer } from 'node:http';
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = process.cwd();
const webRoot = path.resolve(root, 'system/web') + path.sep;
const {source_aliases: aliases} = require('../REPOSITORY-LAYOUT.json');
const checks = [];
const errors = [];
const assert = (value, message) => { if (!value) throw Error(message); };
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const readWeb = async (pathname) => {
  const file = path.resolve(webRoot, `.${pathname}`);
  if (!file.startsWith(webRoot)) throw Error('unsafe static path');
  const alias = aliases['web/' + path.relative(webRoot, file).split(path.sep).join('/')];
  return readFile(alias ? path.resolve(root, alias) : file);
};

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url || '/', 'http://localhost').pathname;
  try {
    if (pathname === '/makervaerkstedet.html') {
      const [start, laser] = await Promise.all([readFile(path.resolve(webRoot, 'makervaerkstedet.html'), 'utf8'), readFile(path.resolve(webRoot, 'laserstation.html'), 'utf8')]);
      const body = laser.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1]?.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '') || '';
      response.setHeader('Content-Type', 'text/html');
      response.end(start.replace('<!--LASER_BODY-->', body).replace('<!--MAKER_SETTINGS-->', JSON.stringify({ adminUrl: 'https://school.example:8780/' })));
      return;
    }
    response.setHeader('Content-Type', mime[path.extname(pathname)] || 'application/octet-stream');
    response.end(await readWeb(pathname === '/' ? '/makervaerkstedet.html' : pathname));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(path.join(root, '.runtime', 'laser-station-check-'));
const browser = await chromium.launchPersistentContext(profile, { headless: true, channel: 'chrome' });
const page = browser.pages()[0] || await browser.newPage();
page.setDefaultTimeout(12000);
page.on('pageerror', error => errors.push(error.message));
page.on('requestfailed', request => errors.push(`request: ${request.url()} ${request.failure()?.errorText || ''}`));
const apiRequests = [];
page.on('request', request => { if (request.url().includes('/api/station/')) apiRequests.push(`${request.method()} ${new URL(request.url()).pathname}`); });

const reportDir = process.env.MKV_BROWSER_REPORT;
if (reportDir) await mkdir(reportDir, {recursive:true});
const screenshot = async name => {
  if (reportDir) await page.screenshot({path:path.join(reportDir, name+'.png')});
};
let loggedIn = false;
let queueTest = '';
let secondDrawing = 'ok';
let secondReads = 0;
const submittedId = 'a1b2c3d4'+'0'.repeat(24);
let doneAttempts = 0;
let lastSaved = false, finished = false;
const doneBodies = [];
let directAvailable = false;
const job = { id: submittedId, student: 'Asta', classroom: '6A', project: 'Skilt', created: '2026-10-09T08:00:00Z', status: 'queued', needsChoice: false, images: [], operations: { cut: 1, engrave: 0 } };
const stationState = () => ({ loggedIn, server: 'Teststation', presetSource: 'test-presets, 2026', bed: { machine: 'Beambox II', width: 600, height: 375 }, materials: [{ id: 'birch', name: 'Krydsfiner', cut: true }, { id: 'label', name: 'Testmateriale', cut: false }], directTransfer: { available: directAvailable, message: directAvailable ? 'Klar til overførsel.' : 'Åbn filen i Beam Studio.' }, materialScene: null, lastPlate: lastSaved && !finished ? { ids: [submittedId], names: ['Asta (6A), Skilt'] } : null });

try {
  await page.route('**/api/station/**', async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const body = method === 'POST' ? JSON.parse(route.request().postData() || '{}') : {};
    let payload = {};
    let status = 200;
    if (url.pathname === '/api/station/state') payload = stationState();
    else if (url.pathname === '/api/station/login') { loggedIn = true; payload = { ok: true }; }
    else if (url.pathname === '/api/station/jobs') {
      const byTitle = {...job, id: 'b'.repeat(32), student:'Bo', project:'A1B2C3D4'};
      const sameNumber = {...job, id: submittedId.slice(0,8)+'1'.repeat(24), student:'Eva', project:'Bogmærke'};
      const list = queueTest === 'two' ? [byTitle, job] : queueTest === 'collision' ? [byTitle, job, sameNumber] : [job];
      payload = queueTest === 'broken' ? {} : {jobs: loggedIn && !finished ? list : []};
    }
    else if (url.pathname === '/api/station/jobs/'+submittedId+'/geometry') payload = { width: 50, height: 30, bbox: [0, 0, 50, 30], operations: ['cut'], parts: [{ d: 'M0 0 H50 V30 H0 Z', op: 'cut', fillRule: 'evenodd' }], images: [] };
    else if (url.pathname === '/api/station/jobs/'+'b'.repeat(32)+'/geometry') {
      secondReads++;
      if (secondDrawing === 'error') { status = 503; payload = {error:'Midlertidig fejl'}; }
      else if (secondDrawing !== 'empty') {
        payload = { width:20, height:20, bbox:[0,0,20,20],
          operations:['cut'], parts:[{d:'M0 0 H20 V20 H0 Z',op:'cut',fillRule:'evenodd'}], images:[] };
        if (secondDrawing === 'incomplete') delete payload.operations;
      }
    }
    else if (url.pathname === '/api/station/plate/check') payload = { problems: [], flux: { seconds: 12 } };
    else if (url.pathname === '/api/station/plate/approve') payload = { approvalToken: 'approval-1' };
    else if (url.pathname === '/api/station/transfer/prepare') { directAvailable = true; payload = { transferId: 'transfer-1', directTransfer: { available: true, message: 'Klar til overførsel.' }, seconds: 12 }; }
    else if (url.pathname === '/api/station/transfer/send') { lastSaved = true; payload = { sent: true }; }
    else if (url.pathname === '/api/station/plate/open') { lastSaved = true; payload = { opened: true, file: 'C:/laser/job-1.svg' }; }
    else if (url.pathname === '/api/station/plate/done') {
      doneAttempts += 1; doneBodies.push(body);
      if (doneAttempts === 1) { status = 500; payload = { error: 'Midlertidig fejl' }; }
      else { finished = true; payload = { marked: body.ids.length }; }
    } else if (url.pathname === '/api/station/material/regions') payload = { scene: null };
    else payload = {};
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });
  });

  const check = async (name, fn) => { await fn(); checks.push(name); console.log(`PASS ${name}`); };
  await page.goto(`${base}/makervaerkstedet.html#laser`);
  await page.waitForFunction(() => document.querySelector('#login-panel')?.hidden === false);

  await check('teacher login exposes next-step guidance and help dialog', async () => {
    await page.locator('#login-code').fill('test-code');
    await page.locator('#login-form').press('Enter');
    await page.waitForFunction(() => document.querySelector('#station')?.hidden === false);
    await page.locator('#refresh').click();
    assert(await page.locator('#next-title').textContent().then(x => x.trim()), 'next-step title is empty');
    await page.locator('#station-help').click();
    assert(await page.locator('#station-help-dialog').evaluate(node => node.open), 'help dialog did not open');
    await page.locator('[data-station-close="station-help-dialog"]').first().click();
  });

  await check('queue, optional photo controls and desktop widths are usable', async () => {
    await page.waitForFunction(() => document.querySelectorAll('#job-list .job').length === 1 || document.querySelector('#queue-error')?.textContent);
    assert(await page.locator('#job-list .job').count() === 1, `mock queue job missing: ${await page.locator('#queue-error').textContent()}`);
    assert(await page.locator('#photo-options').getAttribute('open') === null, 'optional photo options are expanded by default');
    assert(await page.locator('#analyze-material').count() === 0, 'removed analysis control is still present');
    assert(await page.locator('#material-photo').count() === 1, 'manual photo input is missing');
    assert(await page.locator('#material-note').textContent().then(text => text.includes('Fotoet')), 'manual material guidance is missing');
    assert(await page.locator('.preset-details').first().getAttribute('open') === null, 'advanced preset details are expanded by default');
    for (const [width, height] of [[1366, 768], [1280, 720], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await screenshot('station-'+width);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `horizontal overflow at ${width}px`);
    }
  });

  await check('station matches receipt numbers exactly and distinguishes collisions and incomplete replies', async () => {
    await page.setViewportSize({width:1366,height:768});
    const search = page.locator('#search');
    await page.locator('#refresh').focus();
    queueTest='two';
    await page.locator('#refresh').click();
    await page.waitForFunction(()=>document.querySelectorAll('#job-list .job').length===2);
    await search.fill('A1B2-C3D4');
    const matches=page.locator('#job-list .job');
    assert(await matches.count()===1 && (await matches.first().innerText()).includes('Asta'), 'name shadowed receipt');
    assert((await matches.first().innerText()).includes('A1B2C3D4'), 'receipt number absent');
    await matches.first().getByRole('button',{name:'Afslut'}).click();
    assert((await page.locator('#complete-list').innerText()).includes('A1B2C3D4'), 'receipt absent in confirmation');
    await page.keyboard.press('Escape');
    assert(!doneAttempts, 'closing confirmation affected queue');
    queueTest='collision';
    await page.locator('#refresh').click();
    await page.waitForFunction(()=>document.querySelectorAll('#job-list .job').length===2);
    assert(await page.locator('#job-list input:checked').count()===0, 'ambiguous receipt selected a job');
    assert((await page.locator('#queue-count').innerText()).includes('samme nummer'), 'no collision message');
    await screenshot('station-nummer');
    queueTest='broken';
    await page.locator('#refresh').click();
    await page.locator('#queue-error').waitFor();
    assert((await page.locator('#queue-error').innerText()).includes('Opdatér'), 'no actionable failure message');
    await search.fill('Asta');
    assert(await matches.count()===1,'invalid response replaced previous queue');
    queueTest='';
    await search.fill('');
    await page.locator('#refresh').click();
    await page.waitForFunction(()=>document.querySelector('#queue-error').hidden && document.querySelectorAll('#job-list .job').length===1);
    await page.locator('#job-list input').focus();
    await page.evaluate(()=>document.querySelector('#refresh').click());
    await page.waitForFunction(()=>document.activeElement?.id?.startsWith('job-') && !document.querySelector('#refresh').hasAttribute('aria-busy'));
    assert(await page.locator('#job-list input').evaluate(node=>node===document.activeElement),'lost job focus after refresh');
  });

  await check('a slow drawing keeps keyboard focus and tracks a refreshed search result', async () => {
    const geometryPath = base+'/api/station/jobs/'+submittedId+'/geometry';
    const box = page.locator('#job-list input');
    for (const mode of ['fail','filter','keyboard']) {
      let release;
      const delay = new Promise(resolve=>release=resolve);
      await page.route(geometryPath, async route=>{
        await delay;
        return mode==='fail' ? route.fulfill({json:{}}) : route.fallback();
      },{times:1});
      await box.focus();
      await box.press('Space');
      await page.waitForFunction(()=>document.querySelector('#job-list input').disabled);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      if (mode==='filter') await page.locator('#search').fill('Asta');
      const response=page.waitForResponse(geometryPath);
      release();
      await response;
      await page.waitForFunction(()=>!document.querySelector('#job-list input').disabled);
      if (mode==='filter') {
        assert(await page.locator('#search').evaluate(node=>node===document.activeElement),'search lost focus');
      } else {
        assert(await box.evaluate(node=>node===document.activeElement),'waiting lost keyboard focus');
      }
      assert(await box.isChecked()===(mode!=='fail'), 'row selection and drawing disagree');
      assert(await page.locator('#bed .box').count()===(mode==='fail'?0:1),'wrong visible drawing');
      if (mode!=='fail') await box.uncheck();
      await page.locator('#search').fill('');
    }
  });

  await check('selecting a queued job is ready to send without any approval', async () => {
    assert(await page.locator('#approve-placement, #approve-material, #prepare-transfer').count() === 0, 'removed approval controls are still present');
    await page.locator('#job-list input[type="checkbox"]').check();
    await page.waitForFunction(() => document.querySelector('#open')?.disabled === false);
    assert((await page.locator('#next-title').textContent()).includes('Beam Studio'), 'a placed job did not guide to Beam Studio');
    await page.locator('#bed .box').focus();
    await page.locator('#bed .box').press('ArrowRight');
    assert(await page.locator('#open').isEnabled(), 'moving a product locked the plate');
    await page.locator('.preset-details summary').click();
    await page.locator('#check').click();
    await page.waitForFunction(() => document.querySelector('#check-result')?.textContent.includes('Beregnet tid'));
  });

  await check('Beam Studio is always offered and direct transfer is one click', async () => {
    assert(await page.locator('#send-transfer').isHidden(), 'send should be hidden when direct transfer is unavailable');
    assert(await page.locator('#open').isEnabled(), 'Åbn i Beam Studio should be enabled');
    directAvailable = true; // the station reloads its state after opening
    await page.locator('#open').click();
    await page.waitForFunction(() => document.querySelector('#open-result')?.textContent.includes('Beam Studio'));
    await page.waitForFunction(() => { const send = document.querySelector('#send-transfer'); return !send.hidden && !send.disabled; });
    assert(await page.locator('#open').isEnabled(), 'Åbn i Beam Studio disappeared when direct transfer became available');
    await page.locator('#send-transfer').click();
    await page.waitForFunction(() => document.querySelector('#transfer-result')?.textContent.includes('sendt'));
    await page.waitForFunction(() => !document.querySelector('#next-action').disabled && document.querySelector('#next-title').textContent.includes('Start ved laseren'));
  });

  await check('completion requires review, captures immutable ids, and retries after failure', async () => {
    await page.locator('#mark-done').click();
    assert(await page.locator('#complete-dialog').evaluate(node => node.open), 'completion review did not open');
    assert(await page.locator('#complete-list').textContent().then(x => x.includes('Asta')), 'completion review omitted job name');
    await page.locator('[data-station-close="complete-dialog"]').first().click();
    assert(doneAttempts === 0, 'cancel sent completion request');
    await page.locator('#mark-done').click();
    await page.locator('#confirm-done').click();
    await page.waitForFunction(() => document.querySelector('#done-result')?.textContent.includes('Midlertidig fejl'));
    assert(doneBodies.length === 1 && JSON.stringify(doneBodies[0].ids) === JSON.stringify([submittedId]), 'failed completion did not capture expected ids');
    await page.locator('[data-station-close="complete-dialog"]').first().click();
    await page.locator('#mark-done').click();
    await page.locator('#confirm-done').click();
    await page.waitForFunction(() => !document.querySelector('#complete-dialog').open && document.querySelector('#station-message').textContent.includes('1 aflevering er afsluttet'));
    // The receipt precedes the final state + queue refresh. Let that finish
    // before priming localStorage for the independent cold-start scenario.
    await page.waitForFunction(()=>!document.querySelector('#queue-empty').hidden &&
      !document.querySelector('#refresh').hasAttribute('aria-busy') && !document.querySelector('#next-action').disabled);
    assert(doneAttempts === 2, 'completion retry did not reach the mock endpoint');
    assert(doneBodies.every(body => JSON.stringify(body.ids) === JSON.stringify([submittedId])), 'retry changed completion ids');
  });

  await check('a saved layout survives first load with a missing queue response', async () => {
    finished=false;
    lastSaved=false;
    queueTest='broken';
    const saved={items:[{id:submittedId,x:16,y:24,rotation:0}]};
    await page.evaluate(value=>localStorage.setItem('laserstation-plade',JSON.stringify(value)),saved);
    const writes=apiRequests.filter(r=>r.startsWith('POST')).length;
    await page.reload();
    await page.locator('#queue-error').waitFor();
    assert((await page.locator('#next-title').innerText()).includes('Opdatér'), 'next step ignored queue failure');
    const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('laserstation-plade')));
    assert(JSON.stringify(stored)===JSON.stringify(saved),'a failed read cleared the layout');
    queueTest='';
    await page.locator('#refresh').click();
    await page.locator('#bed .box').waitFor();
    assert(await page.locator('#job-list input:checked').count()===1,'saved layout did not restore');
    assert(apiRequests.filter(r=>r.startsWith('POST')).length===writes,'queue recovery replayed an operation');
    await screenshot('station-gendannet');
  });

  await check('restoring two drawings is atomic when the second reply fails or is incomplete', async () => {
    queueTest='two';
    secondDrawing='empty';
    directAvailable=true;
    const saved={items:[{id:submittedId,x:16,y:24,rotation:0},{id:'b'.repeat(32),x:90,y:66,rotation:90}]};
    await page.evaluate(value=>localStorage.setItem('laserstation-plade',JSON.stringify(value)),saved);
    const writes=apiRequests.filter(r=>r.startsWith('POST')).length;
    await page.reload();
    await page.waitForFunction(()=>!document.querySelector('#station').hidden && !document.querySelector('#refresh').hasAttribute('aria-busy'));
    for (const kind of ['empty','error','incomplete']) {
      if (kind!=='empty') {
        secondDrawing=kind;
        await page.locator('#refresh').click();
        await page.waitForFunction(()=>!document.querySelector('#refresh').hasAttribute('aria-busy'));
      }
      assert(await page.locator('#bed .box').count()===0, 'only a part of the layout was shown');
      assert(await page.evaluate(()=>payload().items.length===0), 'unrendered drawings reached the plate');
      for (const id of ['check','open','send-transfer']) assert(await page.locator('#'+id).isDisabled(),'incomplete plate usable: '+id);
      assert((await page.locator('#queue-error').innerText()).includes('Opdatér'), 'missing recovery instructions');
      const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('laserstation-plade')));
      assert(JSON.stringify(stored)===JSON.stringify(saved),'a partial drawing changed saved positions');
      await screenshot('station-manglende-tegning');
    }
    page.once('dialog', d=>d.dismiss());
    await page.locator('#restore-reset').click();
    assert(await page.evaluate(()=>JSON.parse(localStorage.getItem('laserstation-plade')).items.length===2),'cancel reset lost the drawings');
    secondDrawing='ok';
    await page.locator('#refresh').click();
    await page.waitForFunction(()=>document.querySelectorAll('#bed .box').length===2);
    assert(await page.evaluate(()=>payload().items.length===2),'not all items were restored');
    assert(await page.locator('#job-list input:checked').count()===2 && await page.locator('#open').isEnabled(), 'complete plate not restored');
    assert(secondReads===4,'missing or duplicate drawing requests');
    assert(apiRequests.filter(r=>r.startsWith('POST')).length===writes,'retry repeated a queue action');
    await screenshot('station-begge-tegninger');
    await page.locator('#material').selectOption('label');
    assert(await page.locator('#open').isDisabled() && await page.locator('#send-transfer').isDisabled(), 'incompatible material enabled actions');
    assert((await page.locator('#next-title').innerText()).includes('materiale') &&
      (await page.locator('#next-detail').innerText()).includes('Testmateriale'), 'material error only suggested moving drawings');
    await page.locator('#material').selectOption('birch');
    assert(await page.locator('#open').isEnabled(), 'material correction did not clear the error');
  });

  assert(!errors.length, `browser errors: ${errors.join('; ')}`);
  const result = { passed: checks.length, checks, errors, doneBodies };
  await writeFile(process.env.LASER_STATION_CHECK_OUTPUT || path.join(root, '.runtime', 'laser-station-checks.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  const runtimeRoot = path.resolve(root, '.runtime') + path.sep;
  const profilePath = path.resolve(profile);
  if (!profilePath.startsWith(runtimeRoot) || !path.basename(profilePath).startsWith('laser-station-check-')) throw Error('Refusing to remove a profile outside the test folder');
  await rm(profilePath, { recursive: true, force: true });
}

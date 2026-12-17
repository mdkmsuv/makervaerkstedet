'use strict';
// Actual app bytes, exact package manifests and installed runtime. No legacy editor handlers.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const root = path.resolve(__dirname, '..');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const report = {startedAt: new Date().toISOString(), scope: process.env.MKV_INSTALLED_APP_FILTER || 'all-five-installed-apps', flows: [], projectFlows: [], failures: [], errors: [], missing: [], console: [], responses: [], appearance: []};
let child, browser, urls, stderr = '';
// The fixture runs as on the pupil computer: natively on Linux, in WSL on
// Windows. A Windows PC without a WSL distribution sets MKV_QA_PYTHON to run
// it natively; the fixture then replaces two Linux-only checks and says so.
const nativePython = process.platform === 'win32' ? process.env.MKV_QA_PYTHON : 'python3';
function python(args, stdio) {
  if (nativePython) return spawn(nativePython, args, {cwd: root, stdio, windowsHide: true});
  const filter = process.env.MKV_INSTALLED_APP_FILTER ? ['MKV_INSTALLED_APP_FILTER=' + process.env.MKV_INSTALLED_APP_FILTER] : [];
  return spawn('wsl.exe', ['-u', 'root', '--cd', root, '--', 'env', ...filter, 'python3', ...args], {stdio, windowsHide: true});
}

async function namedStart(page, title) {
  await page.locator('#project-classroom').fill('QA-6');
  await page.locator('#project-student').fill('Syntetisk elev');
  await page.locator('#project-title').fill(title);
  await page.locator('#project-start-confirm').click();
  await page.waitForFunction(() => !document.querySelector('#elevhub-project-dialog')?.open);
}
async function saved(page, click) {
  const response = page.waitForResponse(r => r.url().includes('/_elevhub/projekter/api/save?') && r.request().method() === 'POST');
  await click(); const reply = await response;
  assert.equal(reply.status(), 200, await reply.text());
  return reply.json();
}
async function exported(page) {
  return page.evaluate(async () => await (await window.ElevhubProjectAdapter.export()).text());
}
const workshopFonts = ['metrophobic','archivo-black','bebas-neue','bungee','dm-mono','old-standard-tt',
  'patrick-hand','permanent-marker','rye','sniglet','stardos-stencil','unifrakturmaguntia'];

async function workshopFontPicker(page) {
  const picker = page.getByRole('combobox', {name:'Skrifttype', exact:true});
  assert.equal(await picker.count(), 1, 'Text properties include a font picker');
  assert.deepEqual(await picker.locator('option').evaluateAll(options => options.map(option => option.value)), workshopFonts);
  return picker;
}

async function openFontProject(page, content) {
  await page.evaluate(content => window.ElevhubProjectAdapter.import(new Blob([content])), content);
}

function svgFontPaths(svg) {
  assert.doesNotMatch(svg, /<text\b|NaN/);
  return [...svg.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map(match => {
    assert(match[1].split(/(?=M)/i).every(contour => /z$/i.test(contour.trim())), 'Font outlines are closed');
    return match[1];
  });
}

async function testLaserFonts(page) {
  await page.locator('[data-add-type="text"]').click();
  const picker = await workshopFontPicker(page);
  const input = page.locator('#textContent');
  assert(await input.evaluate(field => document.activeElement === field), 'Adding text focuses the text field');
  await input.fill('Skole ÆØÅ æøå 2026');
  await input.press('Tab');
  await picker.selectOption('archivo-black');
  await page.waitForFunction(() => [...document.fonts].some(font =>
    font.family === 'WorkshopFont-archivo-black' && font.status === 'loaded'));
  const project = JSON.parse(await exported(page));
  const source = project.project.objects.find(object => object.type === 'text');
  assert.equal(source.font, 'archivo-black');
  await page.locator('#undoButton').click();
  assert.equal(await picker.inputValue(), 'metrophobic');

  // Test every emitted shape and nested font selection in one isolated submission.
  const children = workshopFonts.map((key, index) => {
    const object = {...source, id: 'test-font-' + index, name: key, x: 5, y: 5};
    if (key === 'metrophobic') delete object.font;
    else object.font = key;
    return object;
  });
  project.project.objects = [{...source, id:'test-font-group', name:'Skrifttypeprøve', type:'group',
    x:10, y:10, width:70, height:30, children}];
  project.project.selectedIds = ['test-font-group'];
  await openFontProject(page, JSON.stringify(project));
  const reopened = JSON.parse(await exported(page));
  assert.deepEqual(reopened.project.objects[0].children.map(object => object.font), children.map(object => object.font));

  let submission;
  await page.route('**/api/laser/submit', route => {
    submission = route.request().postDataJSON();
    return route.fulfill({status:202, json:{queued:true,requestId:submission.requestId}});
  });
  await page.locator('#reviewButton').click();
  await page.locator('#reviewStudentName').fill('Syntetisk elev');
  await page.locator('#reviewClass').fill('QA-6');
  const reply = page.waitForResponse(response => new URL(response.url()).pathname === '/api/laser/submit');
  await page.locator('#submitTestButton').click();
  assert.equal((await reply).status(), 202);
  await page.locator('#successHeading').filter({hasText:'venter på forbindelse'}).waitFor();
  const paths = svgFontPaths(submission.svg);
  assert.equal(paths.length, workshopFonts.length);
  assert.equal(new Set(paths).size, workshopFonts.length);
}

async function testFolieFonts(page) {
  await page.locator('#add-text').click();
  const picker = await workshopFontPicker(page);
  for (let step = 0; step < 2; step++) {
    await page.locator('#workspace').press('Shift+ArrowRight');
    await page.locator('#workspace').press('Shift+ArrowDown');
  }
  const input = page.locator('#text-value');
  await input.fill('ÆØÅ æøå');
  await input.press('Tab');
  const paths = new Set();
  for (const key of workshopFonts) {
    if (key !== 'metrophobic') {
      await picker.selectOption(key);
      await page.waitForFunction(key => document.querySelector('#text-font').value === key &&
        document.querySelector('#text-font-status').textContent === '', key);
      assert((await exported(page)).includes('&quot;font&quot;:&quot;' + key + '&quot;'), key + ' is saved');
    }
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-button').click()]);
    const svg = await fs.promises.readFile(await download.path(), 'utf8');
    const [outline] = svgFontPaths(svg);
    assert(outline, key + ' exports a contour');
    paths.add(outline);
  }
  assert.equal(paths.size, workshopFonts.length);
  const project = await exported(page);
  await openFontProject(page, project);
  await page.locator('#object-list button').filter({hasText:'ÆØÅ æøå'}).click();
  assert.equal(await picker.inputValue(), 'unifrakturmaguntia');
  await input.fill('Folie ÆØÅ');
  await input.press('Tab');
  await page.waitForFunction(() => document.querySelector('#object-list').textContent.includes('Folie ÆØÅ'));
  assert((await exported(page)).includes('&quot;font&quot;:&quot;unifrakturmaguntia&quot;'));
  await page.locator('#delete').click();
}

async function testFolieDrawingTools(page) {
  const shapeLabels = page.locator('.tool-grid [data-add] span');
  assert.deepEqual(await shapeLabels.allTextContents(), [
    'Firkant', 'Afrundet', 'Cirkel', 'Oval', 'Trekant', 'Stjerne', 'Hjerte',
    'Rombe', 'Femkant', 'Sekskant', 'Pil', 'Mærke'
  ]);
  assert.equal(await page.getByRole('button', {name:'Gravér', exact:false}).count(), 0);
  assert.equal(await page.getByRole('button', {name:'Send til læreren'}).count(), 0);
  await page.getByRole('button', {name:'Trekant', exact:true}).click();
  const align = page.getByRole('button', {name:'Juster', exact:true});
  const panel = page.getByRole('dialog', {name:'Juster', exact:true});
  const reference = panel.getByLabel('Juster i forhold til');
  await align.click();
  assert.equal(await reference.inputValue(),'page');
  assert(await reference.locator('option[value=selection]').isDisabled());
  assert(await panel.locator('#align-distribute').isHidden());
  const beforeAlignment=await exported(page);
  await reference.evaluate(node=>{node.value='selection';node.dispatchEvent(new Event('change'));});
  assert.match(await panel.locator('#align-help').innerText(),/mindst to/);
  assert(await panel.getByRole('button',{name:'Venstre',exact:true}).isDisabled());
  assert.equal(await exported(page),beforeAlignment,'one part is never silently aligned to the whole mat');
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name:'Oval', exact:true}).click();
  const triangle = page.getByRole('checkbox', {name:'Markér Trekant', exact:true});
  await triangle.press('Space');
  assert.equal(await triangle.isChecked(), true);
  assert.equal(await triangle.evaluate(control => document.activeElement === control), true);

  await align.click();
  assert.equal(await reference.inputValue(),'selection');
  assert(await reference.locator('option[value=selection]').isEnabled());
  await reference.selectOption('page');
  await panel.getByRole('button', {name:'Venstre', exact:true}).click();
  await page.keyboard.press('Escape');
  assert.equal(await align.evaluate(control => document.activeElement === control), true);
  const bounds = () => page.locator('#items .visible-shape path').evaluateAll(paths =>
    paths.map(path => { const {x, y, width, height} = path.getBBox(); return {x, y, width, height}; }));
  assert((await bounds()).every(box => Math.abs(box.x) < 0.02), 'Both parts align to the mat edge');

  const workspace = page.locator('#workspace');
  await workspace.press('Control+d');
  assert.equal(await page.locator('#export-button').isEnabled(), false, 'Identical contours would cut twice');
  assert.match(await page.locator('#drawing-issues').textContent(), /ligger præcis oven på/);
  await workspace.press('Shift+ArrowRight');
  await workspace.press('Control+d');
  const placed = await bounds();
  assert.equal(placed.length, 6);
  assert(Math.abs(placed[2].x - 5) < 0.02 && Math.abs(placed[4].x - 10) < 0.02, 'Ctrl+D repeats the last move');
  await page.locator('#undo').click();
  assert.equal((await bounds()).length, 4);
  await page.locator('#redo').click();
  assert.equal((await bounds()).length, 6);

  const parts = page.locator('#object-list');
  await parts.getByRole('button', {name:/^Trekant/}).first().click();
  const before = (await bounds())[0];
  await page.getByRole('button', {name:'Drej 90 grader mod højre'}).click();
  assert(Math.abs((await bounds())[0].height - before.width) < 0.02);
  await page.locator('#undo').click();
  await page.locator('#zoom-in').click();
  await page.getByRole('button', {name:'Vis hele tegningen', exact:true}).click();
  assert.equal(await page.locator('#zoom-value').textContent(), '100 %');

  await page.getByRole('button', {name:'Se skærelinjer', exact:true}).click();
  const preview = page.getByRole('dialog', {name:'Dine skærelinjer'});
  const [cutterFile] = await Promise.all([page.waitForEvent('download'),
    preview.getByRole('button', {name:'SVG til Brother', exact:false}).click()]);
  const svg = await fs.promises.readFile(await cutterFile.path(), 'utf8');
  assert.match(svg, /width="296mm" height="298mm"/);
  assert.equal((svg.match(/<path\b/g) || []).length, 6);
  assert.doesNotMatch(svg, /engrave|<text\b|<image\b/);
  await preview.getByRole('button', {name:'Tegn videre'}).click();
  await workspace.press('Control+a');
  await page.locator('#delete').click();

  await page.getByRole('button', {name:'Trekant', exact:true}).click();
  await workspace.press('Control+d');
  const handle = await page.locator('#selection [data-rotate]').boundingBox();
  const center = await page.locator('#items .visible-shape path').first().evaluate(path => {
    const {x, y, width, height} = path.getBBox();
    const point = new DOMPoint(x + width / 2, y + height / 2).matrixTransform(path.getScreenCTM());
    return {x:point.x, y:point.y};
  });
  const handlePoint = {x:handle.x + handle.width / 2, y:handle.y + handle.height / 2};
  assert.equal(await page.evaluate(({x, y}) => document.elementFromPoint(x, y)?.hasAttribute('data-rotate'), handlePoint),
    true, 'The rotation handle stays reachable near the mat edge');
  await page.mouse.move(handlePoint.x, handlePoint.y);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  await page.mouse.move(center.x - (handlePoint.y - center.y), center.y + (handlePoint.x - center.x), {steps: 4});
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await workspace.press('Control+d');
  const rotated = await bounds();
  assert.equal(rotated.length, 3);
  assert(Math.abs(rotated[1].height - rotated[0].width) < 0.02, 'Dragging the handle turns the copy 90°');
  assert(Math.abs(rotated[2].width - rotated[0].width) < 0.02, 'Ctrl+D repeats the turn');
  await workspace.press('Control+a');
  await page.locator('#delete').click();
}

async function newContext() {
  const context = await browser.newContext({viewport: {width: 1440, height: 950}});
  await context.route('**/*', async route => {
    const target = new URL(route.request().url());
    // Fulfil only the launcher's fixed policy/control requests with public QA
    // fixture payloads; never contact another WSL service or a school hub.
    if (target.origin === 'http://127.0.0.1:8790' || target.origin === 'https://127.0.0.1:8773') {
      const headers = {'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Headers':'*', 'Access-Control-Allow-Methods':'GET,POST,OPTIONS', 'Access-Control-Allow-Private-Network':'true'};
      if (route.request().method() === 'OPTIONS') return route.fulfill({status:204, headers});
      const endpoint = target.pathname === '/apps' ? urls.catalogue : target.pathname === '/api/status' ? urls.policy : null;
      const body = endpoint ? await (await context.request.get(endpoint)).text() : JSON.stringify({ok:true});
      return route.fulfill({status:200, contentType:'application/json', headers, body});
    }
    return /^https?:$/.test(target.protocol) && !['localhost', '127.0.0.1'].includes(target.hostname) ? route.abort() : route.continue();
  });
  return context;
}
async function appearance(page, id, isApp = true) {
  const api = isApp ? '/api/school-appearance' : '/_elevhub/projekter/api/config';
  const reply = await page.request.get(new URL(api, page.url()).href); assert.equal(reply.status(),200);
  const value = await reply.json(), profile = isApp ? value : value.appearance;
  assert.equal(profile.school_name, 'Syntetisk QA-skole'); assert.equal(profile.font, 'manrope');
  assert.equal(profile.brand, '#157347');
  await page.getByText('Syntetisk QA-skole', {exact:true}).first().waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.school-logo,[data-school-logo],#school-logo')].some(img => img.complete && img.naturalWidth === 64 && img.naturalHeight === 48 && img.getBoundingClientRect().width > 0 && img.getBoundingClientRect().height > 0));
  await page.waitForFunction(() => /Manrope|SchoolProfile/.test(getComputedStyle(document.body).fontFamily));
  await page.evaluate(() => document.fonts.ready);
  const state = await page.evaluate(() => ({family:getComputedStyle(document.body).fontFamily,
    fonts:[...document.fonts].map(font=>({family:font.family,status:font.status})),
    logos:[...document.querySelectorAll('.school-logo,[data-school-logo],#school-logo')].filter(img=>img.getBoundingClientRect().width>0).map(img=>({src:img.currentSrc,width:img.naturalWidth,height:img.naturalHeight})),
    resources:performance.getEntriesByType('resource').filter(resource=>/\.ttf(?:$|\?)/.test(resource.name)).map(resource=>resource.name)}));
  assert(state.fonts.some(font => /Manrope|SchoolProfile/.test(font.family) && font.status === 'loaded'), 'Selected school font must actually load');
  const fontURL = state.resources.find(url=>/\/school-profile-assets\/managed-[a-f0-9]{64}\.ttf$/.test(url)) || state.resources.find(url=>/Manrope\.ttf/.test(url)); assert(fontURL, 'Rendered UI must retrieve the bundled Manrope font');
  const bytes = await page.request.get(fontURL); assert.equal(bytes.status(),200);
  const expected = createHash('sha256').update(fs.readFileSync(path.join(root,'system/linux-elevhub/server/elevhub/web/assets/Manrope.ttf'))).digest('hex');
  assert.equal(createHash('sha256').update(await bytes.body()).digest('hex'),expected, 'Loaded UI font is the pinned native Manrope bytes');
  if (isApp) {
    const logo = await page.request.get(new URL('/school-appearance/logo',page.url()).href); assert.equal(logo.status(),200); assert.match(logo.headers()['content-type'],/^image\/png/);
    assert.equal((await logo.body()).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  }
  report.appearance.push({surface:id, logicalFont:profile.font, ...state, fontSHA256:expected});
}
function diagnostics(page,id) {
  page.on('pageerror', error => report.errors.push({app: id, error: error.message}));
  page.on('console', message => {if (message.type() === 'error') report.console.push({app:id, error:message.text()});});
  page.on('response', response => {if (response.status() === 404) report.missing.push({app: id, url: response.url()});});
}
async function microbitUnsyncedWork(context) {
  // Synthetic editor boundary only. An edit stays in the frame until saveproject.
  const page = await context.newPage();
  diagnostics(page,'microbit');
  await page.route('https://makecode.microbit.org/**', route => route.fulfill({
    contentType:'text/html', body:`<!doctype html><html lang="da"><title>Lokalt prøvefelt</title>
      <input aria-label="Kode" id="code">
      <script>
      let project;
      const code = document.querySelector('#code');
      const host = location.ancestorOrigins[0];
      function send(data) { parent.postMessage(data, host); }
      addEventListener('message', ({data,origin}) => {
        if (origin!==host || data.type!=='pxteditor') return;
        if(data.action==='newproject') {
          project={header:{name:'Prøve'},text:{'pxt.json':'{}','main.ts':''}}; code.value='';
        }
        if(data.action==='importproject') {
          project=data.project; code.value=project.text['main.ts'];
        }
        if(data.action==='saveproject') {
          project.text['main.ts']=code.value;
          send({type:'pxthost', action:'workspacesave', project});
        }
        send({type:'pxteditor', id:data.id, success:true});
      });
      send({type:'pxthost', action:'workspacesync'});
      </script></html>`
  }));
  try {
    await page.goto(urls.microbit);
    await namedStart(page, 'Mit program');
    const save = page.locator('#elevhub-project-save');
    const meta = await saved(page, () => save.click());
    const code = page.frameLocator('#editor').locator('#code');
    await code.fill('basic.showNumber(5)');
    assert.equal(await page.evaluate(() => ElevhubProjectSession.dirty()), false, 'the unflushed edit is still in the frame');
    await page.locator('#elevhub-project-open').click();
    const shelf = page.frameLocator('#elevhub-project-dialog iframe');
    await shelf.getByRole('button',{name:'Åbn her: ' + meta.name, exact:true}).click({timeout:6000});
    await page.locator('#project-finish-continue').click({timeout:5000});
    assert.equal(await code.inputValue(), 'basic.showNumber(5)');
    const saveStatus = page.locator('#elevhub-project-bar [role=status]');
    assert.equal(await saveStatus.textContent(),'Du har ændringer, som ikke er gemt.');
    assert.equal(await page.evaluate(() => ElevhubProjectSession.dirty()),true);
    if(process.env.MKV_BROWSER_REPORT) await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT, 'microbit-preserved.png')});
    await saved(page, () => save.click());
    await saveStatus.filter({hasText:'Gemt på denne computer'}).waitFor({timeout:3000});
    assert.equal(await page.evaluate(() => ElevhubProjectSession.dirty()),false);
    // Seed a valid interrupted copy, then make an edit only the editor knows about.
    await page.evaluate(async () => {
      const blob = await ElevhubProjectAdapter.export();
      await new Promise((resolve,reject) => {
        const opening = indexedDB.open('elevhub-workshop-recovery',1);
        opening.onsuccess = () => {
          const db = opening.result;
          const tx = db.transaction('copies','readwrite');
          tx.objectStore('copies').put({kind:'microbit',blob,naming:ElevhubProjectSession.naming(),saved:null},location.pathname);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
      });
    });
    await page.reload();
    await namedStart(page, 'Mit andet program');
    await code.fill('basic.showNumber(6)');
    await page.locator('#elevhub-project-recover').click({timeout:5000});
    await page.locator('#project-finish-continue').click({timeout:5000});
    assert.equal(await code.inputValue(), 'basic.showNumber(6)');
    report.microbitNative.unsyncedEditInSimulatedFrame = 'preserved on open and restore';
  } finally { await page.close(); }
}

async function microbitLayout(page) {
  const layouts = [];
  report.microbitNative={onlineMakeCode:'Blocked; external editor and completed native project session remain untested',layouts};
  for (const viewport of [{width:1366,height:768},{width:1920,height:1080}]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const state = await page.evaluate(() => {
      const box = selector => {const r=document.querySelector(selector).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom};};
      return {header:box('.school-identity'),frame:box('#editor'),bar:box('#elevhub-project-bar'),logo:box('.school-logo'),
        title:document.querySelector('.school-identity h1').textContent,school:document.querySelector('[data-school-name]').textContent,
        documentWidth:document.documentElement.scrollWidth,modal:document.querySelector('#elevhub-project-dialog').open,
        barFont:getComputedStyle(document.querySelector('#elevhub-project-bar')).fontFamily,
        buttonFont:getComputedStyle(document.querySelector('#elevhub-project-save')).fontFamily,
        headerFont:getComputedStyle(document.querySelector('.school-identity')).fontFamily};
    });
    const first=page.locator('dialog[open] button').first(); await first.focus(); const tab=[];
    for(let index=0;index<7;index++){
      tab.push(await page.evaluate(()=>({id:document.activeElement.id,tag:document.activeElement.tagName,inModal:Boolean(document.activeElement.closest('#elevhub-project-dialog'))})));
      await page.keyboard.press('Tab');
    }
    assert(tab.some(item=>item.id==='project-start-retry'),'Offline startup modal keeps its retry action keyboard accessible');
    layouts.push({viewport,...state,tab});
    if(process.env.MKV_BROWSER_REPORT)await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,`microbit-${viewport.width}-native.png`),fullPage:true});
  }
  await page.setViewportSize({width:1440,height:950});
  for(const state of layouts){
    assert.equal(state.title,'micro:bit'); assert.equal(state.school,'Syntetisk QA-skole');
    assert(state.logo.width>0 && state.logo.height>0 && state.logo.height<=48);
    assert(state.logo.y>=state.header.y && state.logo.bottom<=state.header.bottom,'Whole PNG logo remains inside the native identity header');
    assert.equal(state.bar.y,0,'Native project bar starts at the viewport top without obsolete fixed-bar padding');
    assert(Math.abs(state.header.y-state.bar.bottom)<=1,'Native identity header follows the project bar without overlap or blank padding');
    assert(/Manrope|SchoolProfile/.test(state.barFont),'Native project bar uses the selected school UI font');
    assert(/Manrope|SchoolProfile/.test(state.buttonFont),'Native project buttons use the selected school UI font');
    assert(Math.abs(state.frame.y-state.header.bottom)<=1,'MakeCode frame follows the compact native header without a gap');
    assert(Math.abs(state.frame.bottom-state.viewport.height)<=2,'MakeCode frame consumes the remaining viewport');
    assert(state.frame.height>state.viewport.height/2); assert(state.documentWidth<=state.viewport.width,'Native outer document fits the viewport');
  }
}
async function checkRejectedOpen(page, kind, meta) {
  // A damaged archive entry must never take the pupil to "discard" first.
  const laser = kind === 'laser';
  const open = page.locator(laser ? '#openProjectButton' : '#import-button');
  const dialog = page.locator('#elevhub-project-dialog');
  const problem = dialog.locator('#project-library-error');
  if (laser) await page.locator('[data-add-type="rect"]').click();
  else await page.getByRole('button',{name:'Trekant', exact:true}).click();
  const drawing = () => page.evaluate(async () => ({
    signature: await window.ElevhubProjectAdapter.signature(),
    name: window.ElevhubProjectAdapter.name(), dirty: await window.ElevhubProjectSession.dirty()
  }));
  const before = await drawing();
  assert.equal(before.dirty, true);
  const info = '**/_elevhub/projekter/api/open-info?*';
  const file = '**/_elevhub/projekter/api/file?*';
  await page.route(info, async route => {
    const response = await route.fetch();
    const data = await response.json();
    assert.equal(data.project.id, meta.id);
    delete data.editable;
    await route.fulfill({response, json:data});
  });
  const test = async body => {
    await page.route(file, route => route.fulfill({status:200, body}));
    await open.click();
    const shelf = page.frameLocator('#elevhub-project-dialog iframe');
    await shelf.getByRole('button',{name:'Åbn her: ' + meta.name, exact:true}).click({timeout:8000});
    await problem.waitFor({timeout:5000});
    assert.equal(await dialog.locator('#project-finish-discard').count(),0);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'project-library-error');
    assert.doesNotMatch(await problem.innerText(), /SyntaxError|Unexpected token|JSON\.parse/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await drawing(), before);
    await page.unroute(file);
  };
  await test('ulæselig fil');
  if (!laser) {
    const svg = await exported(page);
    assert.match(svg,/data-workshop="vinyl"/);
    await test(svg.replace('data-workshop="vinyl"', 'data-workshop="laser"'));
  }
  await page.unroute(info);
}

async function checkInstalledPrintReceipt(page) {
  // Synthetic receipts only. The fixture refuses any contact with school equipment.
  const posts = [];
  const submit = async route => {
    const headers = route.request().headers();
    posts.push({file:decodeURIComponent(headers['x-filename']), id:headers['x-request-id'], colour:headers['x-colour']});
    if (posts.length === 1) return route.fulfill({status:201, json:{id:'', status:'queued'}});
    return route.fulfill({status:201, json:{id:posts.length === 2 ? 'a'.repeat(32) : 'b'.repeat(32),status:'queued'}});
  };
  await page.route('**/api/jobs', submit);
  try {
    const open = page.locator('#send-print'), dialog = page.locator('#print-dialog');
    const colours = page.waitForResponse(response => response.url().endsWith('/api/print/colours'));
    await open.click();
    assert.equal((await colours).status(), 200);
    await dialog.getByRole('radio', {name:'Blå',exact:true}).check();
    await dialog.getByRole('button', {name:'Send til printkøen'}).click();
    await dialog.getByText('Printet blev ikke bekræftet').waitFor();
    assert(await dialog.locator('#print-receipt').isHidden());
    await dialog.getByRole('button', {name:'Prøv igen'}).press('Enter');
    await dialog.getByText('Din model er modtaget').waitFor();
    assert.deepEqual(posts[0], posts[1]);
    assert.equal(posts[1].file, 'Installeret-3D.stl');
    assert.equal(posts[1].colour, '#3678DC');
    assert.equal(await dialog.locator('#print-number').textContent(), 'AAAAAAAA');
    await page.keyboard.press('Escape');
    await open.click();
    await dialog.getByText('Modellen er allerede sendt').waitFor();
    const another = dialog.getByRole('button', {name:'Send en ekstra kopi'});
    assert(await another.isDisabled());
    await dialog.getByRole('radio', {name:'Rød'}).check();
    assert(await another.isEnabled());
    assert.equal(posts.length, 2);
    await another.press('Enter');
    await dialog.getByText('Din model er modtaget').waitFor();
    assert.notEqual(posts[1].id, posts[2].id);
    assert.equal(posts[2].colour, '#E84142');
    await page.keyboard.press('Escape');
    await open.click();
    await dialog.getByRole('radio', {name:'Blå'}).check();
    assert(await another.isDisabled());
    assert.equal(await dialog.locator('#print-number').textContent(), 'AAAAAAAA');
    assert.equal(posts.length, 3);
    await page.keyboard.press('Escape');
    report.printReceipts = {localColours:true, sameRequestOnMissingReceipt:true, separateCopy:true};
  } finally { await page.unroute('**/api/jobs', submit); }
}

async function model3dLayout(page, project) {
  // School website skins describe document pages. Their late generic main
  // rule must not turn the installed editor into a centred article column.
  await page.route('**/school-appearance/website.css', async route => {
    const response = await route.fetch();
    await route.fulfill({response, body: await response.text() + '\nmain{max-width:1504px;margin:auto;padding:0 32px}@media(max-width:1150px){main{padding:0 24px}}'});
  });
  // Successful import removes the query from the URL; reopening explicitly
  // avoids racing that history update with a plain reload.
  await page.goto(urls['3dprint'] + '?elevhub_project=' + project.id);
  await page.waitForFunction(() => document.querySelector('#object-list')?.children.length === 1);
  const scene = JSON.parse(await exported(page)).scene;
  await page.locator('#workspace').focus();
  await page.keyboard.press('Control+a');
  report.model3dLayout = [];
  for (const viewport of [{width:1920,height:1080}, {width:1366,height:768}, {width:1280,height:720}, {width:768,height:1024}]) {
    await page.setViewportSize(viewport);
    await page.waitForFunction(() => {
      const canvas = document.querySelector('#canvas canvas'), host = document.querySelector('#canvas');
      return canvas && Math.abs(canvas.width / devicePixelRatio - host.clientWidth) <= 1 && Math.abs(canvas.height / devicePixelRatio - host.clientHeight) <= 1;
    });
    const layout = await page.evaluate(() => {
      const box = selector => {const r=document.querySelector(selector).getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
      return {editor:box('.editor'),workspace:box('#workspace'),canvas:box('#canvas canvas'),properties:box('#selection-controls'),status:box('.status-bar'),send:box('#send-print'),snap:box('.snap-control'),scrollWidth:document.documentElement.scrollWidth};
    });
    report.model3dLayout.push({viewport,...layout});
    if (process.env.MKV_BROWSER_REPORT) await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,`3dprint-layout-${viewport.width}.png`),fullPage:true});
    assert.equal(layout.editor.x,0,'School article margins must not centre the 3D editor');
    assert.equal(layout.editor.width,viewport.width,'3D editor must use the whole viewport width');
    assert.equal(layout.canvas.right,layout.workspace.right,'Canvas must fill its workspace');
    assert.equal(layout.properties.right,viewport.width,'The selected figure panel must reach the right edge');
    assert(layout.status.bottom <= viewport.height + 1,'Status must fit below the canvas');
    for (const control of [layout.send,layout.snap]) assert(control.x>=0 && control.right<=viewport.width && control.y>=0 && control.bottom<=viewport.height,'Editor controls must stay on screen');
    assert.equal(layout.scrollWidth,viewport.width,'Editor must not introduce horizontal page scrolling');
    assert.equal(await page.evaluate(() => document.activeElement.id),'workspace','Resize must preserve project keyboard focus');
    assert.equal(await page.locator('#object-list button[aria-pressed=true]').count(),1,'Resize must preserve the selected object');
    assert.deepEqual(JSON.parse(await exported(page)).scene,scene,'Resize must preserve the editable project');
  }
}

async function checkInstalledPrintVideo(page) {
  await page.setViewportSize({width:1024,height:708});
  const ready = () => page.waitForFunction(() => !document.getElementById('download').disabled);
  const length = page.locator('[data-size="0"]');
  await length.fill('40');
  await length.press('Enter');
  await ready();
  const position = page.locator('#position-details');
  if (!(await position.evaluate(details => details.open))) await position.locator('summary').click();
  const x = page.locator('[data-position="0"]');
  await x.fill('80');
  await x.press('Enter');
  await ready();
  const before = JSON.parse(await exported(page)).scene;
  await page.locator('#download').click();
  const warning = page.getByRole('dialog', {name:'Tjek før print', exact:true});
  const name = page.locator('#name-dialog[open]');
  await warning.or(name).waitFor();
  if (await name.isVisible()) {
    await name.locator('#model-name').fill('Printprøve');
    await name.locator('#name-submit').click();
  }
  const source = page.waitForResponse(response => response.url().endsWith('/print/1.webm'));
  const open = warning.getByRole('button', {name:'Se video', exact:true});
  await open.press('Enter');
  assert.equal((await source).status(), 206);
  const player = page.getByRole('dialog', {name:'Flyt figuren ind på pladen', exact:true});
  await player.getByRole('button', {name:'Afspil video', exact:true}).press('Enter');
  await page.waitForFunction(() => document.getElementById('guide-demo-video').currentTime > 0.1);
  if (process.env.MKV_BROWSER_REPORT) {
    await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT, '3dprint-warning-video.png')});
  }
  await player.getByRole('button', {name:'Tilbage til printtjekket', exact:true}).press('Enter');
  assert(await warning.isVisible());
  assert(await open.evaluate(button => button === document.activeElement));
  assert.deepEqual(JSON.parse(await exported(page)).scene, before);
  report.printVideo = {played:true, returnedToWarning:true, originalScenePreserved:true};
  await warning.getByRole('button', {name:'Tilbage til modellen', exact:true}).click();
}

async function run(id, flow) {
  if (process.env.MKV_INSTALLED_APP_FILTER && process.env.MKV_INSTALLED_APP_FILTER !== id) return;
  const context = await newContext();
  const page = await context.newPage();
  diagnostics(page,id);
  try {
    const response = await page.goto(urls[id]); assert.equal(response.status(), 200);
    report.responses.push({app:id, url:response.url(), headers:response.headers()});
    await page.waitForFunction(() => window.ElevhubApp && window.ElevhubProjectAdapter && window.ElevhubProjectSession, null, {timeout: 45000});
    assert.equal(await page.evaluate(() => window.ElevhubApp.id), id);
    assert.equal(await page.evaluate(() => window.ElevhubProjectAdapter.type), id, 'Installed metadata and editor project mode must agree');
    await flow(page);
    report.projectFlows.push(id);
    await appearance(page,id);
    if(id==='microbit') {await microbitLayout(page); await microbitUnsyncedWork(context);}
    if (process.env.MKV_BROWSER_REPORT) await page.screenshot({path: path.join(process.env.MKV_BROWSER_REPORT, id + '-installed.png'), fullPage: true});
    report.flows.push(id); console.log('PASS installed ' + id);
  } catch (error) {
    report.failures.push({app: id, error: error.stack, state: await page.evaluate(() => ({title:document.title, status:document.querySelector('#status')?.textContent, adapter:typeof window.ElevhubProjectAdapter, startup:window.ElevhubProjectStartupError})).catch(() => null)}); console.error('FAIL installed ' + id + ': ' + error.message);
    if (process.env.MKV_BROWSER_REPORT) await page.screenshot({path: path.join(process.env.MKV_BROWSER_REPORT, id + '-failed.png'), fullPage: true}).catch(() => {});
  } finally {await context.close();}
}

async function launcherAndShelf() {
  const context = await newContext();
  for (const [id,url] of [['start',urls['home']],['shelf',urls.shelf]]) {
    const page = await context.newPage();
    diagnostics(page,id);
    try {
      assert.equal((await page.goto(url)).status(),200);
      await appearance(page,id,false);
      if (id === 'start') {
        await page.waitForFunction(() => document.querySelectorAll('[data-app]').length >= 5);
        assert.equal(await page.locator('[data-app]').count(),5);
      } else {
        const cards = page.locator('article.project');
        await cards.nth(4).waitFor({timeout:5000});
        assert.equal(await cards.count(),5, 'All five locally saved projects, including the test frame, appear on the shelf');
        await cards.getByRole('heading',{name:'Mit program',exact:true}).waitFor({timeout:3000});
      }
      report.flows.push(id); console.log('PASS profile ' + id);
      if (process.env.MKV_BROWSER_REPORT) await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,id+'-profile.png'),fullPage:true});
    } catch(error) {
      report.failures.push({app:id,error:error.stack}); console.error('FAIL profile '+id+': '+error.message);
      if (process.env.MKV_BROWSER_REPORT) await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,id+'-failed.png'),fullPage:true}).catch(()=>{});
    }
    await page.close();
  }
  await context.close();
}

async function main() {
  if (process.env.MKV_BROWSER_REPORT) fs.mkdirSync(process.env.MKV_BROWSER_REPORT, {recursive: true});
  child = python(['-B', 'tests/fixtures/installed_app_server.py'], ['ignore', 'pipe', 'pipe']);
  report.fixture = process.platform !== 'win32' ? 'linux' : nativePython ? 'windows-native (link-safe manifest walk and root-ownership check replaced)' : 'wsl';
  child.stderr.on('data', data => stderr += data);
  urls = await new Promise((resolve, reject) => {
    let buffer = ''; const timer = setTimeout(() => reject(Error('Installed fixture startup timeout: ' + stderr)), 240000);
    child.stdout.on('data', data => {buffer += data; for (const line of buffer.split('\n')) {try {const value = JSON.parse(line); if (value.shelf) {clearTimeout(timer); resolve(value);}} catch {}}});
    child.once('exit', code => {clearTimeout(timer); reject(Error('Installed fixture exited ' + code + ': ' + stderr));});
  });
  browser = await chromium.launch({headless: true, channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined)});
  report.browser = browser.version();
  await run('laser', async page => {
    await namedStart(page, 'Installeret laser');
    await page.locator('#newProjectButton').click(); await page.locator('#confirmNewProjectButton').click();
    await page.locator('[data-add-type="rect"]').click();
    const expected = JSON.parse(await exported(page)); assert.equal(expected.project.objects.length, 1);
    const meta = await saved(page, () => page.locator('#saveProjectButton').click());
    await page.evaluate(() => window.ElevhubProjectSession.reset());
    assert.notDeepEqual(JSON.parse(await exported(page)).project.objects, expected.project.objects, 'Reset removes the previous pupil drawing and restores the starter');
    await page.goto(urls.laser + '?elevhub_project=' + meta.id);
    await page.waitForFunction(() => document.querySelector('#objectLayer')?.childElementCount === 1);
    const reopened = JSON.parse(await exported(page));
    const geometry = object => ({...object, rounded: Boolean(object.rounded)});
    assert.deepEqual(reopened.project.objects.map(geometry), expected.project.objects.map(geometry));
    await checkRejectedOpen(page, 'laser', meta);
    await page.goto(urls.laser + '?elevhub_project=' + meta.id);
    await page.waitForFunction(() => document.querySelector('#objectLayer')?.childElementCount === 1);
    await testLaserFonts(page);
  });
  await run('folie', async page => {
    await namedStart(page, 'Installeret folie');
    await testFolieFonts(page);
    await testFolieDrawingTools(page);
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--school-brand') === '#157347');
    await page.locator('#library-button').click();
    await page.getByRole('button', {name: 'Tilføj skæremotiv', exact: true}).click();
    await page.waitForFunction(() => document.querySelector('#library-status')?.textContent.includes('er tilføjet'));
    await page.getByRole('button', {name: 'Tegn videre', exact: true}).click();
    const expected = await exported(page); assert.match(expected, /<svg/);
    const meta = await saved(page, () => page.locator('#save-project').click());
    await page.evaluate(() => window.ElevhubProjectSession.reset());
    assert.equal(await page.locator('#items > g').count(), 0);
    await page.goto(urls.folie + '?elevhub_project=' + meta.id);
    await page.waitForFunction(() => document.querySelector('#items')?.childElementCount > 0);
    assert.match(await exported(page), /<path/);
    await checkRejectedOpen(page, 'folie', meta);
  });
  await run('3dprint', async page => {
    await namedStart(page, 'Installeret 3D');
    await page.locator('#empty-ideas').click();
    await page.locator('[data-guide=snemand]').click();
    const guideNext = page.locator('#guide-next');
    for (let step = 1; step < 6; step++) {
      await guideNext.press('Enter');
      if (await page.locator('#guide-nudge').isVisible()) await guideNext.press('Enter');
    }
    const showVideo = page.getByRole('button', {name:'Se video', exact:true});
    const videoResponse = page.waitForResponse(response => response.url().endsWith('/snemand/6.webm'));
    await showVideo.press('Enter');
    assert.equal((await videoResponse).status(), 206, 'The local gateway serves the requested byte range');
    const video = page.locator('#guide-demo-video');
    await page.getByRole('button', {name:'Afspil video', exact:true}).press('Enter');
    await page.waitForFunction(() => document.getElementById('guide-demo-video').currentTime > 0.1);
    await page.getByRole('button', {name:'Sæt på pause', exact:true}).press('Enter');
    const timeline = page.getByRole('slider', {name:'Tid i videoen', exact:true});
    assert.equal(await timeline.isEnabled(), true);
    if (process.env.MKV_BROWSER_REPORT) {
      await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT, '3dprint-guide-video.png')});
    }
    await timeline.press('End');
    const targetTime = await timeline.evaluate(control => control.valueAsNumber);
    assert(targetTime > 8, 'The timeline can jump to the end of the video');
    await page.waitForFunction(target => {
      const media = document.getElementById('guide-demo-video');
      return !media.seeking && Math.abs(media.currentTime - target) < 0.1;
    }, targetTime, {timeout: 6000});
    report.guideVideo = {step:'Snemand 6 af 8', requestedTime:targetTime, actualTime:await video.evaluate(media => media.currentTime)};
    await page.getByRole('button', {name:'Fortsæt videoen', exact:true}).press('Enter');
    await page.waitForFunction(() => document.getElementById('guide-demo-video').ended);
    await page.getByRole('button', {name:'Afspil igen', exact:true}).press('Enter');
    await page.waitForFunction(() => {
      const media = document.getElementById('guide-demo-video');
      return !media.paused && media.currentTime > 0 && media.currentTime < 2;
    });
    await page.keyboard.press('Escape');
    assert(await showVideo.evaluate(button => button === document.activeElement));
    assert.equal(await page.locator('#guide-count').textContent(), 'Trin 6 af 8');
    assert.equal(await page.locator('#object-list button').count(), 0);
    await page.locator('#guide-close').click();
    await page.locator('[data-add=box]:not([data-mode])').click();
    await page.waitForFunction(() => document.querySelector('#object-list')?.children.length === 1);
    const expected = JSON.parse(await exported(page)); assert.equal(expected.format, 'makervaerkstedet-3d-project');
    await page.locator('#project-menu > summary').click();
    const meta = await saved(page, () => page.locator('#project-save').click());
    await page.evaluate(() => window.ElevhubProjectSession.reset());
    assert.equal(await page.locator('#object-list button').count(), 0);
    await page.goto(urls['3dprint'] + '?elevhub_project=' + meta.id);
    await page.waitForFunction(() => document.querySelector('#object-list')?.children.length === 1);
    assert.deepEqual(JSON.parse(await exported(page)).scene, expected.scene);
    await checkInstalledPrintReceipt(page);
    await model3dLayout(page, meta);
    await checkInstalledPrintVideo(page);
  });
  await run('scratch', async page => {
    await page.waitForFunction(() => document.querySelector('#creative-app-header [data-school-name]')?.textContent === 'Syntetisk QA-skole');
    await namedStart(page, 'Installeret Scratch');
    await page.setViewportSize({width:1366,height:708});
    const ideas = page.locator('#creative-app-header > button');
    await ideas.press('Enter');
    const help = page.getByRole('dialog',{name:'Lav dit eget spil'});
    await help.getByText('Fang stjernen',{exact:true}).click();
    await help.getByText('Kom i gang',{exact:true}).press('Enter');
    assert.equal(await help.locator('details[open]').count(),1);
    assert.equal(await help.locator('li:visible').count(),3);
    assert.equal(await help.evaluate(el=>el.scrollHeight<=el.clientHeight),true);
    if(process.env.MKV_BROWSER_REPORT) await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'scratch-hjaelp.png')});
    await page.keyboard.press('Escape');
    await help.waitFor({state:'hidden',timeout:3000});
    assert(await ideas.evaluate(el=>document.activeElement===el));
    const sprite = page.getByPlaceholder('Navn', {exact: true}); await sprite.fill('Installeret kat'); await sprite.press('Enter');
    await page.waitForFunction(() => window.ElevhubProjectAdapter.signature().includes('Installeret kat'));
    const meta = await saved(page, () => page.locator('#elevhub-project-save').click());
    const file = await page.request.get(urls.scratch + '_elevhub/projekter/api/file?id=' + meta.id);
    const bytes = await file.body(); assert.equal(bytes.subarray(0, 2).toString(), 'PK');
    // Python stdlib verifies ZIP contents; no new browser/test dependencies.
    const zip = python(['-c', 'import io,json,sys,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); p=json.loads(z.read("project.json")); assert any(t["name"]=="Installeret kat" for t in p["targets"]); assert any(n.endswith(".svg") for n in z.namelist()); assert any(n.endswith(".wav") for n in z.namelist())'], ['pipe', 'ignore', 'pipe']);
    let zipError='';zip.stderr.on('data', d=>zipError+=d); const checked=new Promise(resolve=>zip.once('exit', resolve)); zip.stdin.end(bytes); assert.equal(await checked,0,zipError);
    await page.goto(urls.scratch + '?elevhub_project=' + meta.id);
    await page.waitForFunction(() => window.ElevhubProjectAdapter?.signature().includes('Installeret kat'));
  });
  await run('microbit', async page => {
    assert.match(await page.locator('#editor').getAttribute('src'), /^https:\/\/makecode.microbit.org/);
    const result = await page.evaluate(async () => {try {await window.ElevhubProjectAdapter.prepareSave(); return '';} catch (error) {return error.message;}});
    assert.match(result, /kræver internet/);
    const response = await page.request.get(urls.microbit + '_elevhub/projekter/api/list');
    assert(!(await response.json()).projects.some(p => p.kind === 'microbit'), 'Offline shell must not fabricate a project');
  });
  if (!process.env.MKV_INSTALLED_APP_FILTER) await launcherAndShelf();
  assert.deepEqual(report.missing, [], 'All installed package assets must exist');
  assert.deepEqual(report.errors, [], 'No unhandled app errors');
  assert.deepEqual(report.failures, [], 'Every installed app flow must pass');
}
main().then(() => {report.status = 'passed';}).catch(error => {report.status = 'failed'; report.failure = error.stack; console.error(error); process.exitCode = 1;}).finally(async () => {
  await browser?.close();
  if (child) {
    const exited = child.exitCode === null ? new Promise(resolve => child.once('exit', resolve)) : Promise.resolve();
    if (urls) await fetch(urls.cleanup, {method: 'POST'}).catch(error => {report.cleanupError = error.message; child.kill();}); else child.kill();
    const timer = setTimeout(() => child.kill(), 15000); await exited; clearTimeout(timer);
  }
  report.finishedAt = new Date().toISOString();
  if (process.env.MKV_BROWSER_REPORT) fs.writeFileSync(path.join(process.env.MKV_BROWSER_REPORT, 'installed-apps.json'), JSON.stringify(report, null, 2) + '\n');
});

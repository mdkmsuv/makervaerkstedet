const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '../../..');
const web = path.join(root, 'system/linux-elevhub/server/elevhub/web');
const origin = 'http://127.0.0.1:38786';
const descriptor = JSON.parse(readFileSync(path.join(process.env.MKV_TEST_APP_REPO || root, 'apps/tegnprint/app.json'), 'utf8'));
const appURL = descriptor.start;
const app = {id:descriptor.id, navn:descriptor.navn, type:'lokal', aaben:true, klar:true, i_brug:0};

async function main() {
  assert.equal(descriptor.offline, false, 'the installed app requires a confirmed teacher policy');
  const python = process.env.ELEVHUB_TEST_PYTHON || (process.platform === 'win32' ? path.join(root, '.venv/Scripts/python.exe') : 'python3');
  const kioskHTML = execFileSync(python, ['-B', '-c', 'import runpy, sys; sys.stdout.buffer.write(runpy.run_path(sys.argv[1])["render"]())', path.join(__dirname, 'kiosk_browser_fixture.py')]);
  const browser = await chromium.launch({headless:true, channel:'chrome'});
  try {
    const context = await browser.newContext({viewport:{width:1004,height:768}});
    let mode = 'lukket', installed = true, hubStatus = 200, launchMode = null, rejectWrite = false, pending = null, pendingOverview = null;
    const optionRequests = [], launches = [];
    const errors = [];
    const teacher = await context.newPage(), student = await context.newPage();
    for (const page of [teacher, student]) page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === '/kontrolpanel') return route.fulfill({body:readFileSync(path.join(web, 'kontrolpanel.html')), contentType:'text/html'});
        if (url.pathname === '/start.html') return route.fulfill({body:kioskHTML, contentType:'text/html'});
        if (url.pathname === '/api/laerer/session') return route.fulfill({json:{logget_ind:true}});
        if (url.pathname === '/api/laerer/oversigt') {
          const json = {apps:[{...app, aaben:mode !== 'lukket'}], computere:[], tegnprint_mode:mode};
          if (pendingOverview) await pendingOverview;
          return route.fulfill({json});
        }
        if (url.pathname === '/api/laerer/tegnprint') {
          const {mode:requested} = route.request().postDataJSON();
          optionRequests.push(requested);
          if (pending) await pending;
          if (rejectWrite) return route.fulfill({status:409, json:{error:'Prøv igen.'}});
          mode = requested;
          return route.fulfill({json:{version:1, mode}});
        }
        if (url.pathname.startsWith('/api/')) return route.fulfill({status:404, json:{}});
        try { return await route.fulfill({path:path.join(web, url.pathname.slice(1))}); }
        catch { return route.fulfill({status:404, body:''}); }
      }
      if (url.hostname === 'school.example.test' && url.pathname === '/api/status') {
        const {visning} = route.request().postDataJSON();
        if (visning !== 'start') launches.push(visning);
        const activeMode = visning === 'tegnprint' ? launchMode ?? mode : mode;
        return route.fulfill({status:hubStatus, json:{apps:[{...app, aaben:activeMode !== 'lukket'}], tegnprint_mode:activeMode}, headers:{'Access-Control-Allow-Origin':'*'}});
      }
      if (url.origin === 'http://127.0.0.1:8790') {
        const headers = {'Access-Control-Allow-Origin':'*'};
        if (url.pathname === '/apps') {
          return route.fulfill({headers, json:{apps:installed ? [descriptor] : []}});
        }
        if (url.pathname === '/finish') return route.fulfill({headers, json:{id:'a'.repeat(32), state:'completed'}});
      }
      if (url.href === appURL) return route.fulfill({body:'Synthetic Tegn og print'});
      return route.abort();
    });
    await teacher.goto(origin + '/kontrolpanel');
    await teacher.getByRole('link', {name:/elevernes adgang/i}).and(teacher.locator('#home-lesson-access')).click();
    await student.goto(origin + '/start.html');
    const teacherCard = teacher.locator('#apps-list article').filter({has:teacher.getByRole('heading',{name:'Tegn og print'})});
    const choose = name => teacherCard.getByRole('button', {name, exact:true});
    const studentCard = student.locator('#apps [data-app=tegnprint]');
    const status = teacherCard.getByRole('status');
    const waitStatus = text => status.filter({hasText:text}).waitFor({timeout:8000});
    const waitConfirmed = name => waitStatus(new RegExp(`^(?:Senest bekræftet af serveren|Valgt nu): ${name}\\.$`));
    const waitStudent = name => student.getByRole('button',{name,exact:true}).waitFor();
    await waitConfirmed('Lukket');
    assert.equal(await choose('Lukket').getAttribute('aria-pressed'), 'true');
    await student.locator('#ingen').waitFor();
    assert.equal(await studentCard.count(), 0);

    let releaseWrite;
    pending = new Promise(resolve => {releaseWrite = resolve;});
    await choose('Fyld akvariet').focus();
    await teacher.keyboard.press('Enter');
    await waitStatus(/gemmer/i);
    assert.equal(await choose('Lukket').getAttribute('aria-pressed'), 'true', 'pending write preserves the confirmed choice');
    releaseWrite(); pending = null;
    await waitConfirmed('Fyld akvariet');
    await waitStudent('Åbn Fyld akvariet');
    assert.equal(await studentCard.locator('svg').count(), 1, 'one fish pictogram on the workshop card');
    assert.equal(await teacher.evaluate(() => document.activeElement.dataset.tegnprintMode), 'akvarium');
    if (process.env.TEGNPRINT_START_SCREENSHOTS) {
      await teacherCard.screenshot({path:path.join(process.env.TEGNPRINT_START_SCREENSHOTS, 'teacher-akvarium.png')});
      await studentCard.screenshot({path:path.join(process.env.TEGNPRINT_START_SCREENSHOTS, 'student-akvarium.png')});
    }
    if (process.env.TEGNPRINT_START_AXE === '1') {
      const AxeBuilder = require('@axe-core/playwright').default;
      const a11y = await Promise.all([new AxeBuilder({page:teacher}).include('#apps-list').analyze(), new AxeBuilder({page:student}).include('#apps').analyze()]);
      assert.deepEqual(a11y.flatMap(report => report.violations.map(({id}) => id)), []);
    }

    hubStatus = 503;
    const outage = student.locator('#fejl').filter({hasText:/^Skoleserveren (?:er ikke tilgængelig|svarer ikke)\./});
    await outage.waitFor();
    assert.equal(await studentCard.count(), 0, 'the runtime closes the app during the outage');
    await student.reload();
    await outage.waitFor();
    assert.equal(await studentCard.count(), 0, 'a fresh offline browser lacks a confirmed choice');
    hubStatus = 200;
    await waitStudent('Åbn Fyld akvariet');
    installed = false;
    await student.locator('#ingen').waitFor();
    installed = true;
    await waitStudent('Åbn Fyld akvariet');

    rejectWrite = true;
    await choose('Fri tegning').click();
    await teacher.getByRole('alert').filter({hasText:'Prøv igen.'}).waitFor();
    assert.equal(await choose('Fyld akvariet').getAttribute('aria-pressed'), 'true');
    rejectWrite = false;
    await choose('Fri tegning').click();
    await waitConfirmed('Fri tegning');
    await waitStudent('Åbn Tegn og print');
    assert.equal(await studentCard.count(), 1);
    assert.equal(await student.getByRole('button',{name:'Åbn Fyld akvariet',exact:true}).count(), 0);

    await teacher.waitForFunction(() => !document.getElementById('refresh').disabled);
    let releaseOverview;
    pendingOverview = new Promise(resolve => {releaseOverview = resolve;});
    const overviewRequested = teacher.waitForRequest(url => url.url().endsWith('/api/laerer/oversigt'));
    await teacher.getByRole('button',{name:'Hent ny status',exact:true}).click();
    await overviewRequested;
    await choose('Fyld akvariet').click();
    await waitConfirmed('Fyld akvariet');
    releaseOverview(); pendingOverview = null;
    await teacher.waitForFunction(() => !document.getElementById('refresh').disabled);
    assert.equal(await choose('Fyld akvariet').getAttribute('aria-pressed'), 'true', 'a stale read cannot undo the newer confirmed choice');
    await waitStudent('Åbn Fyld akvariet');
    const fish = student.getByRole('button',{name:'Åbn Fyld akvariet',exact:true});
    launchMode = 'lukket';
    await fish.click();
    await student.locator('#fejl').filter({hasText:/kan ikke åbnes lige nu/i}).waitFor();
    assert.equal(student.url(), origin + '/start.html', 'freshly closed mode blocks the stale card');
    launchMode = null;
    await waitStudent('Åbn Fyld akvariet');
    launchMode = 'fri';
    await fish.focus();
    await student.keyboard.press('Enter');
    await student.waitForURL(appURL);
    assert.deepEqual(launches, ['tegnprint','tegnprint']);
    assert.deepEqual(optionRequests, ['akvarium','fri','fri','akvarium']);
    assert.deepEqual(errors, []);
    console.log('Tegn og print browser: bekræftet lærervalg, fejlhåndtering, kort, offline, installation og tastaturstart: OK');
  } finally {
    await browser.close();
  }
}

main().catch(error => {console.error(error); process.exitCode = 1;});

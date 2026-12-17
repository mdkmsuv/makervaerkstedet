'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {AxeBuilder} = require('@axe-core/playwright');

const web = path.resolve(__dirname, '../system/web');
const root = path.dirname(__dirname);
const plateWeb = path.join(root,'system/linux-elevhub/server/elevhub/web');
const {source_aliases:aliases} = require('../REPOSITORY-LAYOUT.json');
const station = 'http://127.0.0.1:8790';
const school = 'https://school.example:8780';
const oldPrint = 'https://print.example:8780/laerer';

async function openStation(browser, settings, server, appearance = {}, origin = station) {
  const context = await browser.newContext({viewport:{width:1366,height:768},colorScheme:'light'});
  const page = await context.newPage();
  const errors = [];
  const laserHtml = fs.readFileSync(path.join(web, 'laserstation.html'),'utf8');
  const laserBody = laserHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)[1];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(origin + '/**', async route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file === 'makervaerkstedet.html') {
      const body = fs.readFileSync(path.join(web,file),'utf8')
        .replace('<!--MAKER_SETTINGS-->',JSON.stringify(settings))
        .replace('<!--LASER_BODY-->',laserBody);
      return route.fulfill({contentType:'text/html; charset=utf-8',body});
    }
    if (file === 'api/station/state') {
      if (server === 'waiting') return;
      return route.fulfill({json:{server:server || '', loggedIn:false,
        bed:{machine:'Teststation',width:600,height:375},materials:[{id:'wood',name:'Træ'}],presetSource:'Test'}});
    }
    if (file === 'api/station/school-appearance') return route.fulfill({json:appearance});
    const alias = aliases['web/'+file];
    const asset = alias ? path.join(root,alias) : path.join(web,file);
    if (fs.existsSync(asset) && fs.statSync(asset).isFile()) return route.fulfill({path:asset});
    return route.fulfill({status:404});
  });
  await page.goto(origin + '/makervaerkstedet.html');
  return {context,page,errors};
}

async function checkQueueRedirect(browser) {
  const origin = 'http://127.0.0.1:49173', queue = 'http://127.0.0.1:8767';
  const hub = 'https://127.0.0.1:8780', target = hub + '/ryd-plade';
  const {context,page,errors} = await openStation(browser,{adminUrl:''},queue,{},origin);
  try {
    await context.setOffline(true);
    page.setDefaultTimeout(5000);
    const writes = [];
    page.on('request', r => { if (r.method() !== 'GET') writes.push(r.url()); });
    await context.route(queue+'/ryd-plade', r => r.fulfill({status:302, headers:{Location:target}}));
    // Playwright routes skip the second hop. Let Chrome inherit the fragment
    // itself and fulfil only the redirected document via the DevTools protocol.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Fetch.enable',{patterns:[{urlPattern:target,resourceType:'Document'}]});
    cdp.on('Fetch.requestPaused', ({requestId}) => cdp.send('Fetch.fulfillRequest',{
      requestId, responseCode:200, responseHeaders:[{name:'Content-Type',value:'text/html; charset=utf-8'}],
      body:fs.readFileSync(path.join(plateWeb,'print-plates.html'),'base64')
    }));
    await context.route(hub+'/**', route => {
      const file = new URL(route.request().url()).pathname.slice(1);
      if (file === 'api/printplader') return route.fulfill({json:{plates:[
        {id:'p1',name:'Testprinter',status:'waiting',token:require('node:crypto').randomBytes(16).toString('hex')}
      ]}});
      if (['print-plates.js','print-plates.css','assets/metrophobic-latin.ttf'].includes(file))
        return route.fulfill({path:path.join(plateWeb,file)});
      return route.abort();
    });
    const link = page.getByRole('link',{name:/Ryd printplade/});
    await link.waitFor();
    assert.equal(await link.getAttribute('href'),queue+'/ryd-plade#forside=49173');
    await link.press('Enter');
    await page.getByRole('button',{name:'Jeg har ryddet pladen på Testprinter',exact:true}).waitFor();
    assert.equal(page.url(),target+'#forside=49173');
    const back = page.getByRole('link',{name:/Til lasercomputerens startside/});
    assert.equal(await back.getAttribute('href'),origin+'/makervaerkstedet.html#printplade');
    await page.keyboard.press('Tab');
    assert.equal(await back.evaluate(el=>el.matches(':focus-visible')),true);
    await page.keyboard.press('Enter');
    await page.locator('#maker-plates-card:focus-visible').waitFor();
    assert.equal(page.url(),origin+'/makervaerkstedet.html#printplade');
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

async function main() {
  const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined)});
  try {
    const appearance = {theme:'green',brand:'#7452a1',brand_dark:'#553879'};
    const {context,page,errors} = await openStation(browser,{adminUrl:school+'/',printUrl:oldPrint},undefined,appearance);
    const admin = page.getByRole('link',{name:/^Lærerpanel/});
    await admin.waitFor({timeout:3000});
    assert.equal(await admin.getAttribute('href'),school+'/#forside=8790');
    assert.equal(await page.getByRole('link',{name:/Ryd printplade/}).getAttribute('href'),school+'/ryd-plade#forside=8790');
    assert.equal(await page.locator('#maker-print-card').isVisible(),false);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.maker-header')).backgroundColor==='rgb(85, 56, 121)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),1366);
    assert.deepEqual((await new AxeBuilder({page}).analyze()).violations.map(item=>item.id),[]);
    if (process.env.MKV_BROWSER_REPORT) {
      fs.mkdirSync(process.env.MKV_BROWSER_REPORT,{recursive:true});
      await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'lasercomputer-1366.png'),fullPage:true});
    }
    await page.setViewportSize({width:1920,height:1080});
    assert.equal(await page.evaluate(()=>document.body.getBoundingClientRect().height>=innerHeight),true);
    if (process.env.MKV_BROWSER_REPORT) {
      await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'lasercomputer-desktop.png'),fullPage:true});
    }
    const plates = page.getByRole('link',{name:/Ryd printplade/});
    let plateWrites = 0;
    await context.route(school+'/**',route=>{
      const request=route.request(), url=new URL(request.url());
      if(url.pathname==='/api/printplader'){
        if(request.method()!=='GET')plateWrites++;
        return route.fulfill({json:{plates:[{id:'p1',name:'Testprinter',status:'waiting',token:require('node:crypto').randomBytes(16).toString('hex')}]}});
      }
      if(/^\/(?:ryd-plade|print-plates\.(?:css|js))$/.test(url.pathname)){
        return route.fulfill({path:path.join(plateWeb,url.pathname==='/ryd-plade'?'print-plates.html':url.pathname.slice(1))});
      }
      return route.fulfill({status:404});
    });
    await page.setViewportSize({width:1366,height:768});
    await plates.press('Enter');
    await page.getByRole('button',{name:'Jeg har ryddet pladen på Testprinter',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1366);
    assert.deepEqual((await new AxeBuilder({page}).analyze()).violations.map(item=>item.id),[]);
    await page.getByRole('link',{name:/Til lasercomputerens startside/}).press('Enter',{timeout:3000});
    await page.waitForFunction(()=>document.activeElement?.id==='maker-plates-card');
    assert.equal(plateWrites,0);
    const laser = page.getByRole('link',{name:/Laserstation/});
    await laser.press('Enter');
    const login = page.locator('#login-code');
    await login.waitFor({timeout:4000});
    assert.equal(await login.evaluate(el=>document.activeElement===el),true);
    if (process.env.MKV_BROWSER_REPORT) {
      await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'lasercomputer-login.png'),fullPage:true});
    }
    assert.deepEqual((await new AxeBuilder({page}).analyze()).violations.map(item=>item.id),[]);
    await page.getByRole('button',{name:'← Forside',exact:true}).press('Enter');
    await laser.waitFor();
    assert.equal(await laser.evaluate(el=>document.activeElement===el),true);
    assert.deepEqual(errors,[]);
    await context.close();
    await checkQueueRedirect(browser);

    const recovery = await openStation(browser,{adminUrl:school+'/'},school);
    const stationPage = recovery.page, requests = [];
    let reads = 0, scripts = 0;
    stationPage.on('request',req=>{
      if (req.url()===station+'/laserstation.js') scripts++;
      if (req.url().includes('/api/station/') && req.method()!=='GET') requests.push(req.method());
    });
    let unblock;
    const slowReply = new Promise(resolve=>unblock=resolve);
    await stationPage.route(station+'/api/station/state',async route=>{
      reads++;
      if (reads === 1) return route.abort('failed');
      if (reads === 2) return route.fulfill({status:200,body:''});
      if (reads === 3) await slowReply;
      return route.fallback();
    });
    const launcher = stationPage.getByRole('link',{name:/Laserstation/});
    await launcher.press('Enter');
    const stationRetry = stationPage.getByRole('button',{name:'Prøv igen',exact:true});
    await stationRetry.waitFor({timeout:5000});
    assert.match(await stationPage.locator('#loading').innerText(),/Laserstationen svarer ikke/);
    assert.doesNotMatch(await stationPage.locator('#loading').innerText(),/fetch|undefined|JSON/i);
    assert.deepEqual((await new AxeBuilder({page:stationPage}).analyze()).violations.map(item=>item.id),[]);
    if (process.env.MKV_BROWSER_REPORT) {
      await stationPage.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'laserstation-afbrudt.png'),fullPage:true});
    }
    await stationRetry.press('Enter');
    await stationPage.waitForFunction(()=>document.querySelector('#loading').innerText.includes('ufuldstændigt'),null,{timeout:3500});
    assert.equal(await stationRetry.evaluate(el=>document.activeElement===el),true);
    await stationPage.locator('#maker-back').press('Enter');
    await launcher.press('Enter');
    await stationPage.waitForFunction(()=>document.querySelector('#station-retry')?.getAttribute('aria-disabled')==='true',null,{timeout:2500});
    await stationRetry.press('Enter');
    unblock();
    await stationPage.waitForFunction(()=>document.activeElement?.id==='login-code',null,{timeout:3500});
    assert.equal(reads,3);
    assert.equal(scripts,1);
    assert.deepEqual(recovery.errors,[]);
    assert.deepEqual(requests,[]);
    await recovery.context.close();

    const discovered = await openStation(browser,{adminUrl:'',printUrl:oldPrint},school,{theme:'yellow'});
    await discovered.page.waitForFunction(url=>document.getElementById('maker-admin-card').href===url,school+'/#forside=8790');
    assert.equal(await discovered.page.locator('#maker-print-card').isVisible(),false);
    await discovered.page.waitForFunction(()=>getComputedStyle(document.querySelector('.maker-header')).backgroundColor==='rgb(112, 70, 0)');
    await discovered.context.close();

    const legacy = await openStation(browser,{adminUrl:'',printUrl:oldPrint});
    const retry = legacy.page.getByRole('button',{name:'Prøv igen'});
    await retry.waitFor();
    assert.equal(await legacy.page.locator('#maker-print-card').count(),0);
    assert.equal(await legacy.page.locator('#maker-admin-card').getAttribute('href'),null);
    assert.equal(await legacy.page.locator('#maker-plates-card').getAttribute('href'),null);
    assert.equal(await legacy.page.getByRole('link').count(),1);
    assert.deepEqual((await new AxeBuilder({page:legacy.page}).analyze()).violations.map(item=>item.id),[]);
    if (process.env.MKV_BROWSER_REPORT) {
      await legacy.page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'lasercomputer-uden-server.png'),fullPage:true});
    }
    await legacy.page.route(station+'/api/station/state',r=>r.fulfill({json:{server:school}}));
    await retry.press('Enter');
    await legacy.page.waitForFunction(()=>document.activeElement?.id==='maker-admin-card');
    assert.equal(await retry.isVisible(),false);
    assert.equal(await legacy.page.locator('#maker-admin-card').getAttribute('href'),school+'/#forside=8790');
    assert.equal(await legacy.page.locator('#maker-plates-card').getAttribute('href'),school+'/ryd-plade#forside=8790');
    assert.deepEqual(legacy.errors,[]);
    await legacy.context.close();

    const delayed = await openStation(browser,{adminUrl:'',printUrl:oldPrint},'waiting');
    await delayed.page.getByText('Finder lærerpanelets adresse …',{exact:true}).waitFor({timeout:1500});
    await delayed.page.getByRole('button',{name:'Prøv igen'}).waitFor({timeout:5000});
    assert.equal(await delayed.page.getByRole('link').count(),1);
    assert.equal(await delayed.page.locator('#maker-print-card').count(),0);
    assert.deepEqual(delayed.errors,[]);
    await delayed.context.close();
    console.log('PASS laser computer launcher, queue redirect, keyboard return, desktop, axe, discovery, timeout and retry without obsolete print links');
  } finally {
    await browser.close();
  }
}

module.exports = {openStation, station};
if (require.main === module) main().catch(error=>{console.error(error);process.exitCode=1;});

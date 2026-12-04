'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {AxeBuilder} = require('@axe-core/playwright');

const web = path.resolve(__dirname, '../system/web');
const root = path.dirname(__dirname);
const {source_aliases:aliases} = require('../REPOSITORY-LAYOUT.json');
const station = 'http://127.0.0.1:8790';
const school = 'https://school.example:8780';
const oldPrint = 'https://print.example:8780/laerer';

async function openStation(browser, settings, server, appearance = {}) {
  const context = await browser.newContext({viewport:{width:320,height:844},colorScheme:'light'});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(station + '/**', async route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file === 'makervaerkstedet.html') {
      const body = fs.readFileSync(path.join(web,file),'utf8')
        .replace('<!--MAKER_SETTINGS-->',JSON.stringify(settings))
        .replace('<!--LASER_BODY-->','<p id="station-test-body">Laserkø</p>');
      return route.fulfill({contentType:'text/html; charset=utf-8',body});
    }
    if (file === 'api/station/state') {
      if (server === 'waiting') return;
      return route.fulfill({json:{server}});
    }
    if (file === 'api/station/school-appearance') return route.fulfill({json:appearance});
    if (file === 'laserstation.js') return route.fulfill({contentType:'text/javascript',body:'document.body.dataset.laserLoaded = "true";'});
    const alias = aliases['web/'+file];
    const asset = alias ? path.join(root,alias) : path.join(web,file);
    if (fs.existsSync(asset) && fs.statSync(asset).isFile()) return route.fulfill({path:asset});
    return route.fulfill({status:404});
  });
  await page.goto(station + '/makervaerkstedet.html');
  return {context,page,errors};
}

async function main() {
  const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined)});
  try {
    const appearance = {theme:'green',brand:'#7452a1',brand_dark:'#553879'};
    const {context,page,errors} = await openStation(browser,{adminUrl:school+'/kontrolpanel',printUrl:oldPrint},undefined,appearance);
    const admin = page.getByRole('link',{name:/^Lærerpanel/});
    await admin.waitFor({timeout:3000});
    assert.equal(await admin.getAttribute('href'),school+'/kontrolpanel#forside=8790');
    assert.equal(await page.getByRole('link',{name:/Ryd printplade/}).getAttribute('href'),school+'/ryd-plade#forside=8790');
    assert.equal(await page.locator('#maker-print-card').isVisible(),false);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.maker-header')).backgroundColor==='rgb(85, 56, 121)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),320);
    assert.deepEqual((await new AxeBuilder({page}).analyze()).violations.map(item=>item.id),[]);
    if (process.env.MKV_BROWSER_REPORT) {
      fs.mkdirSync(process.env.MKV_BROWSER_REPORT,{recursive:true});
      await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'lasercomputer-mobil.png'),fullPage:true});
    }
    await page.setViewportSize({width:1366,height:900});
    assert.equal(await page.evaluate(()=>document.body.getBoundingClientRect().height>=innerHeight),true);
    if (process.env.MKV_BROWSER_REPORT) {
      await page.screenshot({path:path.join(process.env.MKV_BROWSER_REPORT,'lasercomputer-desktop.png'),fullPage:true});
    }
    const plates = page.getByRole('link',{name:/Ryd printplade/});
    const plateWeb = path.join(root,'system/linux-elevhub/server/elevhub/web');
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
    await page.setViewportSize({width:320,height:844});
    await plates.press('Enter');
    await page.getByRole('button',{name:'Jeg har ryddet pladen på Testprinter',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
    assert.deepEqual((await new AxeBuilder({page}).analyze()).violations.map(item=>item.id),[]);
    await page.getByRole('link',{name:/Til lasercomputerens startside/}).press('Enter',{timeout:3000});
    await page.waitForFunction(()=>document.activeElement?.id==='maker-plates-card');
    assert.equal(plateWrites,0);
    const laser = page.getByRole('link',{name:/Laserstation/});
    await laser.press('Enter');
    await page.locator('#station-test-body').waitFor();
    await page.locator('body[data-laser-loaded=true]').waitFor();
    await page.getByRole('button',{name:/Til lasercomputerens startside/}).press('Enter');
    await laser.waitFor();
    assert.equal(await laser.evaluate(el=>document.activeElement===el),true);
    assert.deepEqual(errors,[]);
    await context.close();

    const discovered = await openStation(browser,{adminUrl:'',printUrl:oldPrint},school,{theme:'yellow'});
    await discovered.page.waitForFunction(url=>document.getElementById('maker-admin-card').href===url,school+'/kontrolpanel#forside=8790');
    assert.equal(await discovered.page.locator('#maker-print-card').isVisible(),false);
    await discovered.page.waitForFunction(()=>getComputedStyle(document.querySelector('.maker-header')).backgroundColor==='rgb(112, 70, 0)');
    await discovered.context.close();

    const legacy = await openStation(browser,{adminUrl:'',printUrl:oldPrint});
    await legacy.page.locator('#maker-print-card').waitFor();
    assert.equal(await legacy.page.locator('#maker-print-card').getAttribute('href'),oldPrint+'#forside=8790');
    assert.equal(await legacy.page.locator('#maker-admin-card').getAttribute('href'),null);
    await legacy.context.close();

    const delayed = await openStation(browser,{adminUrl:'',printUrl:oldPrint},'waiting');
    await delayed.page.getByText('Finder lærerpanelets adresse …',{exact:true}).waitFor({timeout:1500});
    await delayed.page.locator('#maker-print-card').waitFor({timeout:5000});
    assert.equal(await delayed.page.locator('#maker-print-card').getAttribute('href'),oldPrint+'#forside=8790');
    await delayed.context.close();
    console.log('PASS laser computer launcher, keyboard return, mobile, axe, discovery, timeout and print fallback');
  } finally {
    await browser.close();
  }
}

module.exports = {openStation, station};
if (require.main === module) main().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {AxeBuilder}=require('@axe-core/playwright');
const teacherBrowser=require('../../../tests/teacher_browser.cjs');

teacherBrowser(async ({info,page,out})=>{
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(7500);
  const data={server:{release_id:'2.1.0-1',expected_client_release:'2.1.0-2'},tls:{
    certificate:{status:'expiring_30_days',not_after:'2026-12-27T00:00:00Z'},
    ca:{status:'valid',not_after:'2030-01-26T00:00:00Z'}
  }};
  let status=200;
  await page.route('**/api/laerer/system',route=>route.fulfill({status,json:status===200?data:{error:'No data'}}));
  await page.goto(info.url+'/#serveropdatering');
  await page.locator('#password').fill(info.code);
  await page.locator('#login-submit').press('Enter');
  const facts=page.locator('#server-facts'),warning=page.locator('#server-certificate-warning');
  await warning.filter({hasText:'punkt 12'}).waitFor();
  assert.equal(await facts.isVisible(),false);
  await page.locator('#server-details > summary').press('Enter');
  for(const name of ['2.1.0-1','2.1.0-2','Udløber inden 30 dage','Gyldigt'])assert.ok((await facts.innerText()).includes(name));
  const refresh=async()=>{
    const done=page.waitForResponse(r=>r.url().endsWith('/api/laerer/system'));
    await page.locator('#refresh-server-facts').press('Enter');
    await (await done).finished();
    await page.waitForFunction(()=>!document.getElementById('refresh-server-facts').disabled);
  };
  const cells=await facts.locator('dd').evaluateAll(nodes=>nodes.map(node=>{
    const {width,top,bottom}=node.getBoundingClientRect();
    return {width,top,bottom};
  }));
  assert.equal(cells.length,4);
  assert.ok(cells.every(({width,top},i)=>width>100 && (!i||top>=cells[i-1].bottom)),JSON.stringify(cells));
  if(out)await page.screenshot({path:path.join(out,'server-detaljer-1366.png'),fullPage:true});
  const result=await new AxeBuilder({page}).include('#server-details').analyze();
  assert.deepEqual(result.violations.map(v=>v.id),[]);
  data.tls.ca.status='expired';
  await refresh();
  assert.match(await warning.innerText(),/CA-certifikat/);
  assert.doesNotMatch(await warning.innerText(),/punkt 12/);
  data.tls.ca.status='expiring_365_days';
  data.tls.certificate.status='valid';
  await refresh();
  assert.match(await warning.innerText(),/CA udløber/);
  data.tls.ca.status='valid';
  await refresh();
  assert.equal(await warning.isVisible(),false);
  data.tls.certificate.status='expiring_30_days';
  await refresh();
  assert.ok(await warning.isVisible());
  status=503;
  await refresh();
  assert.equal(await warning.isVisible(),false);
  assert.equal(await warning.textContent(),'');
  assert.doesNotMatch(await facts.innerText(),/Gyldigt/);
  await facts.filter({hasText:'kunne ikke hentes'}).waitFor();
  status=401;
  await refresh();
  await page.locator('#login').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'password');
  assert.equal(await facts.textContent(),'');
  assert.deepEqual(errors,[]);
  console.log('PASS integrated server details, certificate warnings, unavailable and expired session');
});

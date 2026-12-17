// Isolated TLS services with synthetic drawings. No laser client or export.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {AxeBuilder} = require('@axe-core/playwright');
const teacherBrowser = require('./teacher_browser.cjs');

teacherBrowser(async ({info,context,page,out})=>{
  const errors = [], sent = [];
  page.on('pageerror', e=>errors.push(e.message));
  page.setDefaultTimeout(7500);
  const api=info.url+'/api/makerspace/';
  const get=async resource=>(await context.request.get(api+resource)).json();
  const post=async (action,params,expected_version=0)=>{
    const response=await context.request.post(api+'commands',{headers:{Origin:info.url},
      data:{action,params,expected_version,request_id:randomUUID().replaceAll('-','')}});
    assert.ok(response.ok(),action+' '+response.status());
    return (await response.json()).result;
  };
  const button=(name,area=page)=>area.getByRole('button',{name,exact:true});
  const confirm=async (name,expected)=>{
    const d=page.getByRole('dialog');
    await d.waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Annullér');
    assert.ok((await d.innerText()).includes(expected));
    await button(name,d).press('Enter');
  };
  const snap=async label=>{
    if(out)await page.screenshot({path:path.join(out,label+'.png')});
    const result=await new AxeBuilder({page}).include('[data-view="laser"]').analyze();
    assert.deepEqual(result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),[]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  await page.goto(info.url+'/#laserstationer');
  await page.locator('#password').fill(info.code);
  await page.locator('#login-submit').press('Enter');
  await button('Ny laserstation').waitFor();
  const template=(await get('state')).templates.laser;
  const draft=await post('workflow.create',{definition:{...template,name:'Tegninger i 3.A'}});
  await post('workflow.publish',{id:draft.id},draft.version);
  await button('Ny laserstation').click();
  await page.locator('#laser-id').fill('laser-proeve');
  await page.locator('#laser-name').fill('Prøvestation');
  await button('Gem laserstation').click();
  await page.locator('#laser-stations').getByText(/Inaktiv/).waitFor();
  await button('Redigér station').click();
  assert.ok(await page.locator('#laser-id').evaluate(n=>n.readOnly));
  await page.locator('#laser-enabled').check();
  await button('Gem laserstation').click();
  await page.locator('#laser-stations').getByText(/· Aktiv/).waitFor();
  await page.locator('#laser-stations select').selectOption({index:1});
  await button('Brug arbejdsgang').click();
  await button('Fjern arbejdsgang').waitFor();
  await snap('station-1366');

  await page.getByRole('link',{name:'Afleveringer',exact:true}).click();
  const detail=page.locator('#inbox-detail');
  const doubles='**/api/makerspace/laser-inbox/jobs?**';
  await page.route(doubles,async route=>{
    const term=new URL(route.request().url()).searchParams.get('query');
    if(term!=='A0FBA0FB')return route.continue();
    return route.fulfill({json:{classrooms:['4.A'],nextCursor:null,jobs:['A','B'].map((suffix,n)=>({
      id:'a0fba0fb'+suffix.toLowerCase().repeat(24), status:'received', student:'Test ' + suffix,
      classroom:'4.A', project:'Lige numre ' + n, payload_available:false
    }))}});
  });
  await page.locator('#laser-search').fill('A0FBA0FB');
  await page.getByText('Flere afleveringer har samme nummer.',{exact:false}).waitFor({timeout:4000});
  assert.equal(await page.locator('.inbox-choice[aria-current]').count(),0);
  assert.equal(await detail.isHidden(),true);
  await page.locator('.inbox-choice').last().click();
  await detail.getByText('Lige numre 1',{exact:true}).waitFor();
  await page.unroute(doubles);
  await page.locator('#laser-search').fill('Nøgle');
  await detail.getByText('Nøgle',{exact:true}).waitFor();
  const chosen=page.locator('.inbox-choice').filter({hasText:'Nøgle'});
  const receipt=(await chosen.getAttribute('data-job')).slice(0,8).toUpperCase();
  await detail.getByText(new RegExp('Nr\\. ' + receipt)).waitFor();
  const lookup=page.waitForResponse(r=>new URL(r.url()).searchParams.get('query')===receipt);
  await page.locator('#laser-search').fill(receipt);
  assert.equal((await lookup).status(),200);
  await page.waitForFunction(()=>document.querySelectorAll('.inbox-choice').length===1);
  await chosen.getByText(new RegExp(receipt)).waitFor({timeout:5000});
  await detail.getByText('Knyt til en laserstation',{exact:true}).click();
  await button('Knyt til station').click();
  await confirm('Knyt til Prøvestation','Nøgle · Elev 6 · 3.A · Nr. '+receipt);
  await button('Bekræft trin').waitFor();
  assert.equal(await button('Markér færdig').count(),0);
  await snap('bundet-tegning-1366');

  // Lose the response after the server accepted the first step.
  await page.route(api+'commands',async route=>{
    const command=route.request().postDataJSON();
    sent.push(command);
    assert.equal(command.action,'laser.job.advance');
    const response=await route.fetch();
    assert.equal(response.status(),200);
    if(sent.length===1)return route.abort();
    return route.fulfill({response});
  });
  await button('Bekræft trin').click();
  await confirm('Bekræft trin','Nøgle · Elev 6 · 3.A');
  await button('Hent svar igen').waitFor();
  assert.equal(await button('Bekræft trin').isDisabled(),true);
  await snap('mistet-svar-1366');
  await button('Hent svar igen').click();
  await page.getByText('Opgaven er opdateret.',{exact:true}).waitFor();
  assert.equal(sent.length,2);
  assert.deepEqual(sent[0],sent[1]);
  const pageData=await get('laser-inbox/jobs?limit=6&query=N%C3%B8gle&status=open');
  assert.equal(pageData.jobs[0].workflow.version,2);
  assert.equal(pageData.jobs[0].workflow.step.action,'approve');
  await button('Annullér køopgave').click();
  await button('Annullér',page.getByRole('dialog')).click();
  assert.equal(sent.length,2);
  assert.deepEqual(errors,[]);
  console.log('PASS station, binding on the selected drawing, safe cancellation, retry after lost receipt');
});

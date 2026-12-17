// Real teacher panel, local synthetic station and drawings. No laser requests escape this fixture.
'use strict';
const assert=require('node:assert/strict');
const teacherBrowser=require('../../../tests/teacher_browser.cjs');

teacherBrowser(async({info,page})=>{
  const errors=[], commands=[];
  const station={id:'laser-lokal',name:'Prøvestation',location:'Skole',enabled:false,model:'fhexa1',version:4};
  const config={status:'ok',stations:[station]};
  const id='a'.repeat(32);
  const flow={id,workflow_name:'Skitse',version:1,physical_done:false,production_authorized:false,handoff_claimed:false,
    step:{action:'produce',id:'prepare-laser',label:'Klargør'}};
  const drawing={id,student:'Test',classroom:'3.A',project:'Skilt',status:'received',linked:true,station_id:station.id,
    payload_available:true,workflow_version:1,workflow:flow};
  let offline=false,answer='ok';
  page.setDefaultTimeout(7500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/makerspace/state',route=>offline ? route.abort('failed') :
    route.fulfill({json:{laser_administration:config,workflows:[]}}));
  await page.route('**/api/makerspace/laser-inbox/**',route=>{
    if(route.request().url().endsWith('/preview'))return route.fulfill({contentType:'image/svg+xml',
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"></svg>'});
    return route.fulfill({json:{jobs:[drawing],stations:[station],classrooms:['3.A']}});
  });
  await page.route('**/api/makerspace/commands',route=>{
    const cmd=route.request().postDataJSON();
    commands.push(cmd);
    if(answer==='offline')return route.fulfill({status:503,json:{error:'Prøv igen.'}});
    if(answer==='conflict')return route.fulfill({status:409,json:{error:'Stationen er ændret.'}});
    const result={id:answer==='wrong' ? 'other' : cmd.params.id,version:cmd.expected_version+1};
    return route.fulfill({json:{action:cmd.action,ok:true,result}});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const refresh=async()=>{
    await page.locator('#laser-refresh').press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#laser-refresh').disabled);
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'laser-refresh');
  };
  await page.goto(info.url+'/#laserstationer');
  await page.fill('#password',info.code);
  await page.locator('#login-submit').press('Enter');
  await button('Redigér station').waitFor();
  offline=true;
  await refresh();
  assert.ok(await button('Ny laserstation').isDisabled());
  assert.match(await page.locator('#laser-error').innerText(),/Forbindelsen blev afbrudt/);
  assert.equal(await button('Redigér station').count(),0);
  offline=false;
  await refresh();
  await button('Ny laserstation').click();
  await page.fill('#laser-id','laser-ny');
  await page.fill('#laser-name','Lokal prøve');
  await page.selectOption('#laser-model','fhexa1');
  answer='offline';
  await button('Gem laserstation').click();
  const retry=page.locator('#laser-retry');
  await retry.waitFor();
  assert.equal(await retry.evaluate(node=>node.tabIndex),0);
  assert.equal(commands[0].action,'laser.station.create');
  assert.equal(commands[0].params.id,'laser-ny');
  assert.equal(commands[0].params.enabled,false);
  assert.equal(commands[0].expected_version,0);
  assert.ok(await button('Gem laserstation').isDisabled());
  assert.match(await page.locator('#laser-error').innerText(),/Afklar sidste laserændring/);
  answer='wrong';
  await retry.press('Enter');
  await page.locator('#laser-error').filter({hasText:'ikke bekræftes'}).waitFor();
  assert.ok(await retry.isVisible());
  answer='ok';
  await retry.press('Enter');
  await page.locator('#laser-feedback').filter({hasText:'Lokal prøve er gemt'}).waitFor();
  assert.deepEqual(commands[0],commands[1]);
  assert.deepEqual(commands[0],commands[2]);
  await button('Redigér station').click();
  await page.fill('#laser-name','Ny placering');
  station.version++;
  await refresh();
  answer='conflict';
  await button('Gem laserstation').click();
  await page.locator('#laser-error').filter({hasText:'Stationen er ændret'}).waitFor();
  assert.equal(commands.at(-1).expected_version,4);
  assert.equal(await page.inputValue('#laser-name'),'Ny placering');
  await page.locator('#laser-name').press('Escape');
  assert.ok(await page.locator('#laser-form').isHidden());

  await page.getByRole('link',{name:'Afleveringer',exact:true}).click();
  const step=button('Tillad klargøring til laser'), retryStep=button('Hent svar igen');
  await step.waitFor();
  assert.equal(await button('Markér færdig').count(),0);
  answer='wrong';
  await step.click();
  await page.getByRole('dialog').getByRole('button',{name:'Tillad klargøring til laser'}).click();
  await retryStep.waitFor();
  assert.ok(await step.isDisabled());
  const before=commands.at(-1);
  assert.equal(before.params.step_id,'prepare-laser');
  answer='ok';
  flow.production_authorized=true;
  flow.step={id:'collect',label:'Afhent',action:'collect'};
  flow.version=drawing.workflow_version=2;
  await retryStep.click();
  await page.getByText(/Afventer laserstationen/).waitFor();
  assert.deepEqual(commands.at(-1),before);
  assert.equal(await button('Bekræft udført arbejde').count(),0);
  flow.handoff_claimed=true;
  await page.locator('#inbox-refresh').click();
  await button('Bekræft udført arbejde').waitFor();
  flow.physical_done=true;
  await page.locator('#inbox-refresh').click();
  await button('Bekræft afhentning').waitFor();
  flow.step={id:'clear',label:'Ryd',action:'clear'};
  await page.locator('#inbox-refresh').click();
  await button('Jeg har ryddet laserområdet').waitFor();
  assert.equal(await button('Annullér køopgave').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS laser outage, saved version, exact retry, mismatched receipt, handoff and cleanup controls');
});

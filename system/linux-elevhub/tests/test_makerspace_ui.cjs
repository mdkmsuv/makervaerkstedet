/* Small DOM fixture for the makerspace editor; no browser or network needed. */
const assert = require('node:assert/strict');
const teacherBrowser = require('../../../tests/teacher_browser.cjs');

const template = {name:'Manuel station', kind:'manual', steps:[
  {id:'submit',label:'Indsend opgave',role:'operator',action:'submit'},
  {id:'prepare',label:'Forbered arbejdsplads',role:'teacher',action:'prepare'},
  {id:'approve',label:'Godkend opgaven',role:'teacher',action:'approve'},
  {id:'produce',label:'Gennemfør fysisk arbejde',role:'teacher',action:'produce'},
  {id:'collect',label:'Aflever eller afhent',role:'operator',action:'collect'},
  {id:'clear',label:'Ryd arbejdsplads',role:'teacher',action:'clear'}
]};
const state = {machines:[{id:'m1',version:2,name:'Station',location:'Rum 1',enabled:true,workflow_id:'w1'}], workflows:[{id:'w1',version:4,name:'Gammel',kind:'manual',draft:template,active_revision:1,active_steps:template.steps,revisions:[1],has_unpublished_changes:true},{id:'w-print',version:2,name:'Printforløb',kind:'3d_print',draft:template,active_revision:2,active_steps:template.steps,revisions:[1,2],has_unpublished_changes:false}], jobs:[{id:'j1',version:1,title:'Låst opgave',machine_id:'m1',workflow_id:'w1',workflow_revision:1,definition:template,step_index:1,status:'active'}], printer_administration:{status:'ok',printers:[{id:'p1',workflow:{id:'w-print',revision:1}}],workflow_jobs:[{id:'pj1',workflow_id:'w-print',workflow_revision:1,status:'queued'}]}, laser_administration:{status:'unknown',stations:[],jobs:[]}, observed_machines:[{id:'m1',name:'Station',supported:true,status:'online',online:true,observed_at:Date.now()/1000-180}], templates:{manual:template, '3d_print':template, laser:template}};
teacherBrowser(async ({info,page})=>{
  const errors=[], calls=[];
  let reply, stateLoads=0, failState=false, stalled;
  page.setDefaultTimeout(7500);
  page.on('pageerror',err=>errors.push(err.message));
  await page.clock.install();
  await page.route('**/api/makerspace/state',route=>{
    stateLoads++;
    if(stalled) {
      const queued=stalled;
      stalled=null;
      queued(route);
      return;
    }
    return failState ? route.abort('failed') : route.fulfill({json:state});
  });
  await page.route('**/api/makerspace/commands',route=>{
    const command=route.request().postDataJSON();
    calls.push(command);
    const mode=reply;
    reply=undefined;
    if(mode==='conflict')return route.fulfill({status:409,json:{error:'Konflikt i kladden'}});
    if(mode==='lost')return route.abort('failed');
    if(mode==='invalid')return route.fulfill({contentType:'application/json',body:'{'});
    return route.fulfill({json:{ok:true,action:command.action,result:{id:'local'}}});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const tab=name=>page.getByRole('link',{name,exact:true}).click();
  const status=page.locator('#task-status'), error=page.locator('#task-error');
  const retry=page.locator('#retry-command');
  const settled=()=>page.waitForFunction(()=>!document.getElementById('state-refresh').disabled);
  const refresh=async()=>{
    await page.locator('#state-refresh').click();
    await settled();
  };
  await page.goto(info.url+'/#arbejdsgange');
  await page.fill('#password',info.code);
  await page.locator('#login-submit').press('Enter');
  await status.filter({hasText:'Opdateret'}).waitFor();
  assert.match(await page.locator('#workflows').innerText(),/Ny kladde med 6 trin/);
  assert.match(await page.locator('#workflows').innerText(),/1 manuel station/);
  assert.equal(await page.locator('#workflows [data-action=workflow-rollback]').count(),1);
  assert.equal(await page.locator('#workflows [data-action=workflow-rollback]').getAttribute('data-revision'),'1');
  assert.match(await page.locator('#observed').textContent(),/Gammel/);

  await page.locator('#workflow-reset').click();
  await page.fill('#workflow-name','Redigeres');
  const steps=page.locator('#workflow-steps .step-row');
  assert.equal(await steps.count(),6);
  assert.equal(await steps.first().locator('[data-field=role]').inputValue(),'operator');
  assert.equal(await steps.first().locator('[data-field=action]').inputValue(),'submit');
  const before=stateLoads;
  await page.clock.fastForward(16000);
  assert.equal(stateLoads,before,'draft blocks automatic reload');
  await page.locator('#workflow-cancel').click();
  await page.locator('#nav a[data-v=forside]').click();
  await page.clock.fastForward(17000);
  assert.equal(stateLoads,before,'no hidden workflow or home page inventory requests');
  await page.goBack();
  await page.waitForFunction(()=>!!document.querySelector('#workflows h3')?.getClientRects().length);
  await settled();
  await tab('Manuelle stationer');
  await refresh();
  await page.locator('#machines-title').focus();

  // A slow poll must not undo changes seen by a newer explicit refresh.
  const snapshot=structuredClone(state);
  const pending=new Promise(resolve=>{stalled=resolve;});
  await page.clock.fastForward(16000);
  const delayed=await Promise.race([pending,new Promise((_,reject)=>{
    const t=setTimeout(()=>reject(Error('missing poll')),3000);t.unref();
  })]);
  state.machines[0].name='Nyeste station';
  await refresh();
  await page.locator('#machines h3').filter({hasText:'Nyeste station'}).waitFor();
  await delayed.fulfill({json:snapshot});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#machines h3').textContent(),'Nyeste station');

  state.observed_machines[0].observed_at=await page.evaluate(()=>Date.now()/1000-1);
  await refresh();
  assert.match(await page.locator('#observed').textContent(),/lige nu/);
  failState=true;
  await page.locator('#machines-title').focus();
  await page.clock.fastForward(130000);
  await status.filter({hasText:'Kan ikke hente'}).waitFor();
  assert.match(await page.locator('#observed').textContent(),/Gammel/);
  failState=false;
  await refresh();
  assert.match(await status.textContent(),/Opdateret/);

  await tab('Arbejdsgange');
  await page.locator('#workflow-reset').click();
  await page.fill('#workflow-name','Ny manuel');
  await button('Gem arbejdsgang').click();
  await page.locator('#workflow-form').waitFor({state:'hidden'});
  assert.equal(calls.at(-1).params.definition.steps[3].action,'produce');
  assert.equal(calls.at(-1).params.definition.steps[4].role,'operator');
  await page.locator('#workflow-reset').click();
  await page.fill('#workflow-name','Behold mig');
  reply='conflict';
  await button('Gem arbejdsgang').click();
  await error.filter({hasText:'Konflikt'}).waitFor();
  await settled();
  assert.equal(await page.inputValue('#workflow-name'),'Behold mig');

  await tab('Manuelle opgaver');
  await page.fill('#job-title','Anden kladde');
  await tab('Manuelle stationer');
  for(const mode of ['lost','invalid']) {
    await page.locator('#machine-reset').click();
    await page.fill('#machine-name','Forsøg');
    reply=mode;
    await button('Gem station').click();
    await retry.waitFor();
    await settled();
    const first=calls.at(-1), count=calls.length;
    await page.fill('#machine-name','Ændret navn');
    await button('Gem station').click();
    await error.filter({hasText:'Afklar den sidste ændring'}).waitFor();
    assert.equal(calls.length,count);
    if(mode==='lost')await page.fill('#machine-name','Forsøg');
    await retry.click();
    await retry.waitFor({state:'hidden'});
    await settled();
    assert.deepEqual(calls.at(-1),first);
    assert.equal(await page.inputValue('#machine-name'),mode==='lost'?'':'Ændret navn');
    assert.equal(await page.inputValue('#workflow-name'),'Behold mig');
    assert.equal(await page.inputValue('#job-title'),'Anden kladde');
  }

  state.workflows[0].draft={...template,steps:template.steps.map(s=>({...s,id:'new-'+s.id}))};
  await tab('Manuelle opgaver');
  await refresh();
  await button('Bekræft trin').click();
  await settled();
  assert.equal(calls.at(-1).params.step_id,'prepare','use the job’s original revision');
  assert.deepEqual(errors,[]);
  console.log('PASS mounted tasks, polling, stale observations, pinned steps, retries and unresolved edits');
});
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const teacherBrowser=require('./teacher_browser.cjs');

teacherBrowser(async ({info,page,out})=>{
  const errors=[], deletes=[], updates=[], searches=[];
  let late, offline=false;
  const sample=(digit,name)=>({digest:digit.repeat(64),generation:digit.repeat(32),filename:name,
    size:2048,integrity:'present',quality:'standard'});
  const model=sample('a','Øvelse.stl');
  const storage={warning:true,pending_deletions:[],used_bytes:50000000,free_bytes:900000000,quota_bytes:1073741824};
  let files=[model,{...sample('b','<script> & "Model".stl'),in_use:true},{...sample('c','Mangler.stl'),integrity:'missing'}];
  let policy={version:9,retention_days:90,quota_bytes:storage.quota_bytes};
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(7500);
  await page.route('**/api/makerspace/print-control/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/issues'))return route.fulfill({json:{jobs:[{
      id:'f'.repeat(32),filename:model.filename,model:model.filename,status:'failed',message:'Stoppet'
    }]}});
    if(route.request().method()==='GET'){
      searches.push(url.searchParams);
      if(late)return late(route);
      if(offline)return route.fulfill({status:503,json:{error:'Prøv senere.'}});
      const number=Number(url.searchParams.get('page'));
      const data={files,storage,policy,total:16,has_more:number<3,recovery:{preserved_count:1}};
      return route.fulfill({json:data});
    }
    const body=route.request().postDataJSON();
    if(url.pathname.endsWith('/delete')){
      deletes.push(body);
      if(deletes.length===1)return route.abort();
      const digest=url.pathname.split('/').at(-2);
      files=files.filter(item=>item.digest!==digest);
      storage.pending_deletions=[];
      return route.fulfill({json:{request_id:body.request_id,digest,status:'completed'}});
    }
    if(url.pathname.endsWith('/policy')){
      updates.push(body);
      if(updates.length===1){
        policy={...policy,version:10,retention_days:body.retention_days};
        return route.abort();
      }
      if(updates.length===3){
        policy={...policy,version:11,retention_days:22};
        return route.fulfill({status:409,json:{error:'Konflikt'}});
      }
      return route.fulfill({json:{policy}});
    }
    return route.abort();
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const list=page.locator('#library-list');
  const dialog=page.getByRole('dialog');
  const days=page.locator('#library-days');
  const settled=()=>page.waitForFunction(()=>document.querySelector('#library-refresh')?.disabled===false);
  const refresh=async()=>{await page.locator('#library-refresh').press('Enter');await settled();};
  const retry=button('Tjek sletningen');
  const confirm=()=>dialog.getByRole('button',{name:'Slet model'}).press('Enter');
  await page.goto(info.url+'/#printbibliotek');
  await page.fill('#password',info.code);
  await page.locator('#login-submit').press('Enter');
  await list.getByText('Øvelse.stl').waitFor();
  assert.equal(await list.locator('script').count(),0);
  assert.ok((await list.innerText()).includes('<script> & "Model".stl'));
  assert.ok(await list.getByRole('button',{name:'Slet · <script>',exact:false}).isDisabled());
  assert.ok(await button('Send til køen · Mangler.stl').isDisabled());
  assert.ok(await page.locator('#library-warning').isVisible());
  assert.ok(await button('Næste').isEnabled());

  await button('Slet · Øvelse.stl').click();
  await page.keyboard.press('Escape');
  assert.equal(deletes.length,0);
  await button('Slet · Øvelse.stl').click();
  await confirm();
  await retry.waitFor();
  await settled();
  assert.ok(await button('Slet · Øvelse.stl').isDisabled());
  assert.ok(await button('Send til køen · Øvelse.stl').isDisabled());
  assert.equal(deletes[0].generation,model.generation);
  await page.goto(info.url+'/#printfejl');
  await page.getByRole('link',{name:'Find model'}).click();
  await retry.waitFor();
  assert.equal(await page.inputValue('#library-search'),model.filename);
  await retry.press('Enter');
  await confirm();
  await retry.waitFor({state:'hidden'});
  await settled();
  assert.deepEqual(deletes[1],deletes[0]);
  assert.ok(deletes[0].confirmed);
  storage.pending_deletions=[{digest:'d'.repeat(64),generation:'d'.repeat(32),request_id:'e'.repeat(32)}];
  await page.reload();
  await retry.waitFor();
  await retry.press('Enter');
  await confirm();
  await retry.waitFor({state:'hidden'});
  await settled();
  assert.equal(deletes[2].generation,'d'.repeat(32));
  assert.equal(deletes[2].request_id,'e'.repeat(32));
  await page.getByText('Plads og opbevaring',{exact:true}).press('Enter');
  assert.equal(await page.inputValue('#library-quota'),'1024');
  await days.fill('17');
  await button('Gem opbevaring').click();
  await page.locator('#policy-status').filter({hasText:'Svaret mangler'}).waitFor();
  await refresh();
  assert.equal(await days.inputValue(),'17');
  await button('Gem opbevaring').press('Enter');
  await page.locator('#policy-status').filter({hasText:'Reglen er gemt'}).waitFor();
  await settled();
  assert.equal(updates[0].expected_version,9);
  assert.deepEqual(updates[0],updates[1]);
  await days.fill('16');
  await button('Gem opbevaring').press('Enter');
  await page.locator('#policy-status').filter({hasText:'En anden'}).waitFor();
  assert.equal(updates[2].expected_version,10);
  assert.equal(await days.inputValue(),'16');
  if(out)await page.screenshot({path:path.join(out,'filbibliotek-konflikt-1366.png'),fullPage:true});
  await button('Fortryd ændringer').press('Enter');
  await settled();
  assert.equal(await days.inputValue(),'22');
  assert.ok(await button('Gem opbevaring').isDisabled());
  await page.fill('#library-search','ØVNING');
  await settled();
  for(let n=2;n<=3;n++){
    await button('Næste').click();
    await settled();
    assert.equal(searches.at(-1).get('query'),'ØVNING');
    assert.equal(searches.at(-1).get('page'),String(n));
  }
  offline=true;
  await refresh();
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'library-refresh');
  assert.equal(await list.innerText(),'');
  assert.ok(await page.locator('#library-warning').isHidden());
  assert.equal(await page.locator('#library-storage').textContent(),'');
  offline=false;
  const pending=new Promise(resolve=>{late=resolve;});
  await page.locator('#library-refresh').click();
  const response=await pending;
  await button('Log ud').click();
  await page.locator('#password').waitFor();
  await response.fulfill({json:{files:[model],total:1,policy,storage}}).catch(()=>{});
  assert.equal(await list.count(),0);
  assert.ok(!(await page.locator('body').textContent()).includes(model.filename));
  assert.deepEqual(errors,[]);
  console.log('PASS library names, search, recovery, storage, policy conflict, idempotent retries, expiry and logout');
});

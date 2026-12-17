'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const teacherBrowser=require('../tests/teacher_browser.cjs');

teacherBrowser(async ({info,page})=>{
  const printer={id:'one',name:'Prøve',version:3,location:'Lokale',model:'P1S',host:'192.0.2.6',
    serial:'AB123',enabled:true,bed_type:'Textured PEI Plate'};
  const config={status:'ok',printers:[printer],models:['P1S','H2D'],bed_types:[printer.bed_type]};
  const errors=[], commands=[];
  let expired=false, loads=0, hold;
  page.setDefaultTimeout(7500);
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/api/makerspace/state',route=>{
    loads++;
    assert.equal(route.request().method(),'GET');
    return expired ? route.fulfill({status:401,json:{error:'Log ind igen.'}}) :
      route.fulfill({json:{printer_administration:config}});
  });
  await page.route('**/api/makerspace/commands',route=>{
    const cmd=route.request().postDataJSON();
    commands.push(cmd);
    if(hold)return hold(route);
    return route.fulfill({json:{ok:true,action:cmd.action,
      result:{id:cmd.params.id||'new',version:cmd.expected_version+1}}});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const form=page.locator('#printer-form'), code=page.locator('#printer-access-code');
  const enabled=page.locator('#printer-enabled');
  const login=async()=>{
    await page.fill('#password',info.code);
    await page.locator('#login-submit').press('Enter');
    await button('Redigér Prøve').waitFor();
  };
  const draft=async model=>{
    await page.locator('#printer-add').click();
    assert.equal(await code.inputValue(),'');
    assert.equal(await enabled.isChecked(),false);
    assert.ok(await enabled.isDisabled());
    await page.fill('#printer-name','Ny '+model);
    await page.selectOption('#printer-model',model);
    await page.fill('#printer-location','Nyt rum');
    await page.selectOption('#printer-bed-type',printer.bed_type);
    await page.fill('#printer-serial','ABC123');
    await page.fill('#printer-host','192.0.2.8');
    await code.fill(randomUUID());
  };
  const save=async()=>{
    await page.locator('#printer-save').press('Enter');
    await form.waitFor({state:'hidden'});
    await page.waitForFunction(()=>!document.getElementById('printer-refresh').disabled);
    assert.equal(await code.inputValue(),'');
    return commands.at(-1);
  };
  await page.goto(info.url+'/#printeropsaetning');
  assert.equal(loads,0,'no printer settings before authentication');
  await login();
  await draft('P1S');
  await code.press('Escape');
  assert.ok(await form.isHidden());
  assert.equal(await code.inputValue(),'');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'printer-add');
  assert.equal(commands.length,0);
  for(const model of ['P1S','H2D']){
    await draft(model);
    const created=await save();
    assert.equal(created.action,'printer.create');
    assert.equal(created.expected_version,0);
    assert.equal(created.params.model,model);
    assert.equal(created.params.enabled,false);
    assert.ok(created.params.access_code);
  }
  await button('Redigér Prøve').click();
  assert.equal(await code.inputValue(),'');
  assert.ok(await enabled.isChecked());
  await page.fill('#printer-name','Prøve 2');
  const edit=await save();
  assert.equal(edit.action,'printer.update');
  assert.equal(edit.expected_version,3);
  assert.equal(edit.params.access_code,'');
  assert.equal(edit.params.enabled,true);

  await draft('P1S');
  expired=true;
  await page.locator('#printer-refresh').click();
  await page.locator('#password').waitFor();
  assert.equal(await code.count(),0);
  assert.equal(await page.locator('#printers').count(),0);
  // A stale successful response must not restore a signed-out view.
  expired=false;
  await login();
  await draft('P1S');
  const pending=new Promise(resolve=>{hold=resolve;});
  await page.locator('#printer-save').click();
  const late=await pending;
  await button('Log ud').click();
  await page.locator('#password').waitFor();
  await late.fulfill({json:{ok:true,action:'printer.create',result:{id:'late',version:1}}}).catch(()=>{});
  assert.equal(await code.count(),0);
  assert.equal(await page.locator('#printer-feedback').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS printer settings, disabled new printers, blank edit, Escape, 401 and late response');
});

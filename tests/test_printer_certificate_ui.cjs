// Certificate UI is part of Printeropsætning. All device commands terminate in this fixture.
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const teacherBrowser=require('./teacher_browser.cjs');

teacherBrowser(async ({info,page,out})=>{
  const lost=new Set(['confirm','cancel']), posts=[], errors=[];
  const old='a'.repeat(64), fresh='b'.repeat(64);
  const channel={status:'confirmation_required',pending:{old_fingerprint:old,new_fingerprint:fresh}};
  const printer={id:'mini',name:'Mini',location:'Lokale',version:2,model:'A1 mini',host:'192.0.2.40',
    serial:'S1',enabled:false,bed_type:'Textured PEI Plate',certificate_repair_available:true,
    certificate_trust:{channels:{mqtt:channel,ftp:{status:'trusted',pinned_fingerprint:old}}}};
  const operation={id:'mini',channel:'mqtt',expected_version:1,request_id:'e'.repeat(32),
    actor:'teacher:'+'f'.repeat(32),status:'error',error:'Printeropsætningen er ændret.'};
  const config={status:'ok',printers:[printer],models:[printer.model],bed_types:[printer.bed_type],
    certificate_operations:[operation]};
  page.setDefaultTimeout(7500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/makerspace/state',route=>route.fulfill({json:{printer_administration:config}}));
  await page.route('**/api/makerspace/commands',route=>{
    const cmd=route.request().postDataJSON();
    posts.push(cmd);
    const kind=cmd.action.split('.').at(-1);
    if(lost.delete(kind))return route.abort('failed');
    const result={id:printer.id,version:printer.version};
    if(kind==='confirm'){
      Object.assign(result,{channel:'mqtt',fingerprint:fresh,reconnected:false});
      printer.certificate_trust.channels.mqtt={status:'trusted',pinned_fingerprint:fresh};
    }else if(kind==='probe'){
      Object.assign(result,{channels:printer.certificate_trust.channels,identity:{serial:printer.serial}});
    }else if(kind==='cancel'){
      Object.assign(result,{operation_request_id:operation.request_id,cancelled:true,trust_preserved:true});
      config.certificate_operations=[];
    }
    return route.fulfill({json:{ok:true,action:cmd.action,result}});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  async function answer(name,accept){
    const waiting=page.waitForEvent('dialog');
    const pressed=button(name).press('Enter');
    const prompt=await waiting;
    assert.ok(prompt.message().includes(printer.name));
    if(accept)await prompt.accept();else await prompt.dismiss();
    await pressed;
  }
  const retry=page.locator('#printer-retry'), feedback=page.locator('#printer-feedback');
  async function repeat(name,message){
    const start=posts.length;
    await answer(name,false);
    assert.equal(posts.length,start);
    await answer(name,true);
    await retry.waitFor();
    await page.waitForFunction(()=>document.activeElement?.id==='printer-retry');
    assert.match(await page.locator('#printer-error').innerText(),/Forbindelsen blev afbrudt/);
    await page.keyboard.press('Enter');
    await feedback.filter({hasText:message}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('#printer-refresh').disabled);
    assert.equal(posts.length,start+2);
    const request=posts[start];
    assert.match(request.request_id,/^[a-f0-9]{32}$/);
    assert.deepEqual(posts.at(-1),request);
    assert.equal(request.expected_version,printer.version);
    return request.params;
  }
  await page.goto(info.url+'/#printeropsaetning');
  await page.fill('#password',info.code);
  await page.locator('#login-submit').press('Enter');
  await page.getByText('Se nyt printercertifikat',{exact:true}).press('Enter');
  const card=page.locator('#printers article');
  const text=await card.innerText();
  assert.ok(text.includes(fresh)&&text.includes(old));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(out)await page.screenshot({path:path.join(out,'printercertifikater-1366.png'),fullPage:true});
  const approval=await repeat('Bekræft MQTT-certifikat','pladen');
  assert.equal(approval.repair,true);
  assert.equal(approval.channel,'mqtt');
  assert.equal(approval.fingerprint,fresh);
  assert.equal(await button('Bekræft MQTT-certifikat').count(),0);
  await button('Kontrollér certifikater').click();
  await feedback.filter({hasText:'er kontrolleret'}).waitFor();
  await page.waitForFunction(()=>!document.querySelector('#printer-refresh').disabled);
  assert.equal(posts.at(-1).action,'printer.certificate.probe');
  assert.equal(posts.at(-1).expected_version,2);
  const end=await repeat('Afslut gammelt forsøg','er bevaret');
  assert.equal(end.operation_actor,operation.actor);
  assert.equal(end.operation_request_id,operation.request_id);
  assert.equal(await button('Afslut gammelt forsøg').count(),0);
  await button('Log ud').click();
  await page.locator('#password').waitFor();
  assert.ok(!(await page.locator('body').textContent()).includes(fresh));
  assert.deepEqual(errors,[]);
  console.log('PASS printer certificates, explicit confirmation, stale record, exact retries, receipt and logout');
});

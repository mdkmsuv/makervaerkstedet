/* Rendered server-update journey. Every API write is intercepted; no installer runs. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {default:AxeBuilder} = require('@axe-core/playwright');
const root = path.resolve(__dirname,'..');
const web = path.join(root,'system/linux-elevhub/server/elevhub/web');
const origin = 'http://127.0.0.1:18879';
const endpoint = '/api/admin/server-update';
const hash = 'a'.repeat(64);
let browser, count=0;
const output = process.env.ELEVHUB_TEST_OUTPUT;
const read = name => fs.existsSync(path.join(web,name)) ? fs.readFileSync(path.join(web,name),'utf8') : '';
async function fixture(entry='kontrolpanel.html',viewport={width:1366,height:900},options={}) {
  const context=await browser.newContext({viewport});
  const page=await context.newPage(), sent=[], reads=[], errors=[], receipts=new Map();
  const state={schema:1,available:true,installed_version:'2.1.0-20261117.2',candidate:null,state:'idle',command_id:null,code:null,downloaded_bytes:0,total_bytes:0,updated_at:null,queues_paused:null};
  const control={status:200,offline:false,sessionOffline:false,drop:false,badReceipt:false,oldSnapshot:null,postStatus:202};
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:read(entry)});
    if(u.pathname===endpoint && r.method()==='GET'){
      reads.push('server');
      if(control.offline)return route.abort();
      if(control.status===503)return route.fulfill({status:503,contentType:'text/html',body:'Service unavailable'});
      return route.fulfill({status:control.status,json:control.status===200?(control.oldSnapshot||state):{error:'authentication_required'}});
    }
    if(u.pathname.startsWith(endpoint+'/') && r.method()==='POST'){
      const body=r.postDataJSON();sent.push({path:u.pathname,body});
      assert.match(body.command_id,/^[a-f0-9-]{36}$/);
      assert([endpoint+'/check',endpoint+'/install'].includes(u.pathname));
      assert.deepEqual(Object.keys(body).sort(),(u.pathname.endsWith('/check')?['command_id']:['command_id','confirmation','manifest_sha256']).sort());
      if(u.pathname.endsWith('/install')){assert.equal(body.confirmation,'OPDATER SERVER');assert.equal(body.manifest_sha256,hash);}
      if(control.holdResponse)await control.holdResponse;
      if(control.postStatus!==202)return route.fulfill({status:control.postStatus,json:{error:'candidate_changed'}});
      let receipt=receipts.get(body.command_id);
      if(!receipt){receipt={schema:1,accepted:true,command_id:body.command_id};receipts.set(body.command_id,receipt);state.command_id=body.command_id;state.state=u.pathname.endsWith('/check')?'checking':'downloading';}
      if(control.drop){control.drop=false;return route.abort();}
      return route.fulfill({status:202,json:control.badReceipt?{...receipt,command_id:'wrong'}:receipt});
    }
    if(u.pathname.startsWith('/api/') && r.method()!=='GET')throw Error('Unexpected write: '+u.pathname);
    if(u.pathname==='/api/admin/updates')return route.fulfill({json:{schema:1,revision:1,catalog:[],devices:[],catalog_errors:[],unbound_devices:[]}});
    if(u.pathname==='/api/admin/updates/source')return route.fulfill({json:{schema:1,enabled:false,state:'idle'}});
    if(options.realAuth && u.pathname==='/api/laerer/system')return route.fulfill({json:{server:{},tls:{}}});
    if(options.realAuth && u.pathname==='/api/laerer/session')return control.sessionOffline?route.abort():route.fulfill({json:{logget_ind:true,kode_valgt:true,lokal:false}});
    if(options.realAuth && u.pathname==='/api/laerer/oversigt')return route.fulfill({json:{computere:[],apps:[],pause:{paused:false}}});
    if(options.realAuth && u.pathname==='/api/makerspace/state')return route.fulfill({json:{sources:{printers:'ok'},inventory:[]}});
    if(options.realAuth && u.pathname==='/kontrolpanel.js')return route.fulfill({contentType:'application/javascript',body:read(u.pathname.slice(1))});
    if(options.realAuth && u.pathname==='/app-admin.js')return route.fulfill({contentType:'application/javascript',body:'window.AppAdmin={start(){},stop(){}};'});
    if(options.realAuth && u.pathname==='/school-profile.js')return route.fulfill({contentType:'application/javascript',body:'window.SchoolProfile={start(){},stop(){}};'});
    if(['/kontrolpanel.js','/app-admin.js','/school-profile.js'].includes(u.pathname))return route.fulfill({contentType:'application/javascript',body:''});
    const name=u.pathname.slice(1);
    return route.fulfill({contentType:name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/plain',body:read(name)});
  });
  async function activate(on=true){await page.evaluate(on=>{
    document.getElementById('panel').hidden=!on;
    const login=document.getElementById('login');if(login)login.hidden=on;
    const nav=document.getElementById('nav');if(nav)nav.hidden=!on;
    document.getElementById('app-shell')?.classList.toggle('signed-in',on);
    const card=document.getElementById('server-update-card');
    document.querySelectorAll('[data-view]').forEach(e=>e.hidden=!e.contains(card));
    if(window.ServerUpdate)window.ServerUpdate.onAuthFailure(()=>{document.getElementById('panel').hidden=true;document.getElementById('login').hidden=false;window.UpdateAdmin.stop();});
    if(on)window.UpdateAdmin.start();else window.UpdateAdmin.stop();
  },on);}
  async function refresh(){const response=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==='GET');await page.locator('#server-update-refresh').click();await(await response).finished();await page.waitForTimeout(30);}
  async function available(){Object.assign(state,{state:'available',candidate:{version:'2.1.0-20261117.3',manifest_sha256:hash,size:1024*1024},total_bytes:1024*1024});await refresh();}
  async function confirm(){await page.locator('#server-update-install').click();await page.locator('#server-update-confirm').waitFor();await page.locator('#server-update-confirm-submit').click();}
  async function load(){await page.goto(origin+'/fixture#serveropdatering');}
  await load();
  return {context,page,state,control,sent,reads,receipts,errors,activate,refresh,available,confirm,load};
}
async function check(name,fn){await fn();count++;console.log('PASS '+name);}
(async()=>{try{
  browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
  await check('Teacher panel lifecycle, search and explicit confirmation',async()=>{
    const f=await fixture();try{
      assert.equal(await f.page.locator('#server-update-card').count(),1,'Only one server card is mounted');
      assert.equal(f.reads.length,0);assert.equal(f.sent.length,0);
      await f.activate();await f.page.locator('#server-update-status').filter({hasText:'Søg'}).waitFor();
      await f.page.waitForFunction(()=>document.querySelector('#updates-order')?.textContent.includes('Ingen elevcomputere er tilknyttet endnu.'));
      const card=f.page.locator('#server-update-card');
      assert.match(await card.innerText(),/Serverpakken opdaterer hovedserveren, printkøen og laserkøen sammen/);
      const versions=card.locator('details').filter({has:card.page().locator('#server-update-installed')});
      assert.equal(await versions.evaluate(e=>e.open),false);
      await versions.locator('summary').click();
      assert.equal(await card.locator('#server-update-installed').innerText(),'2.1.0-20261117.2');
      assert.match(await versions.innerText(),/Signerede serverudgivelser fra mdkmsuv\/makervaerkstedet/);
      await versions.locator('summary').click();
      assert.equal(await card.locator('#server-update-queues').isVisible(),false);
      assert.equal(await card.locator('#server-update-next').isVisible(),false);
      assert(f.reads.length>0);assert.equal(f.sent.length,0,'Opening the panel never searches or installs');
      await f.page.locator('#server-update-check').click();await f.page.locator('#server-update-status').filter({hasText:'Søger'}).waitFor();
      assert.equal(f.sent.length,1);assert.equal(f.sent[0].path,endpoint+'/check');
      await f.available();
      const nextVersions=f.page.locator('#server-update-next');
      await nextVersions.waitFor({timeout:3000});
      assert.equal(await nextVersions.locator('#server-update-from').innerText(),'2.1.0-20261117.2');
      assert.equal(await nextVersions.locator('#server-update-to').innerText(),'2.1.0-20261117.3');
      await f.page.locator('#server-update-install').click();
      assert.equal(await f.page.evaluate(()=>document.activeElement.id),'server-update-confirm-cancel');
      assert.match(await f.page.locator('#server-update-confirm').innerText(),/Luk programmet Elevhub skoleadmin på hovedserveren/);
      assert.match(await f.page.locator('#server-update-confirm').innerText(),/Lad dette lærerpanel stå åbent/);
      assert.match(await f.page.locator('#server-update-confirm').innerText(),/printkøen og laserkøen lukker.*begge køer åbner automatisk/is);
      assert.match(await f.page.locator('#server-update-confirm').innerText(),/Kun serverprogrammet genstarter/);
      assert.equal(await f.page.getByRole('heading',{name:'Før du starter',exact:true}).isVisible(),true);
      assert.equal(await f.page.getByRole('heading',{name:'Mens serveren opdateres',exact:true}).isVisible(),true);
      assert.equal(await f.page.locator('#server-update-confirm-version').innerText(),'Fra 2.1.0-20261117.2 til 2.1.0-20261117.3.');
      await f.page.locator('#server-update-confirm-cancel').click();
      assert.equal(f.sent.length,1);assert.equal(await f.page.evaluate(()=>document.activeElement.id),'server-update-install');
      await f.confirm();await f.page.locator('#server-update-status').filter({hasText:'Henter'}).waitFor();
      assert.equal(f.sent.length,2);assert.equal(f.sent[1].path,endpoint+'/install');
      await f.activate(false);const before=f.reads.length;await f.page.waitForTimeout(50);assert.equal(f.reads.length,before);assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  });
  await check('An open confirmation recovers from a lost connection and requires fresh consent for a changed version',async()=>{
    const f=await fixture();try{
      await f.page.clock.install();
      await f.activate();await f.available();
      const open=f.page.locator('#server-update-install'),submit=f.page.locator('#server-update-confirm-submit');
      const message=f.page.locator('#server-update-confirm-version');
      await open.click();
      const versions=await message.innerText();
      await submit.focus();
      f.control.offline=true;
      await f.page.clock.fastForward(15000);
      await message.filter({hasText:'Venter på ny serverstatus'}).waitFor();
      assert.equal(await f.page.evaluate(()=>document.activeElement.id),'server-update-confirm-cancel');
      assert.equal(await submit.isDisabled(),true);
      f.control.offline=false;
      await f.page.clock.fastForward(2000);
      await message.filter({hasText:versions}).waitFor();
      assert.equal(await f.page.evaluate(()=>document.activeElement.id),'server-update-confirm-cancel');
      assert.equal(await submit.isEnabled(),true);
      f.state.installed_version='2.1.0-20261117.1';
      await f.page.clock.fastForward(15000);
      await message.filter({hasText:'Annullér'}).waitFor();
      assert.equal(await submit.isDisabled(),true);
      await f.page.locator('#server-update-confirm-form').evaluate(form=>form.requestSubmit());
      assert.equal(f.sent.length,0);
      await f.page.keyboard.press('Escape');
      await open.click();
      assert.match(await message.innerText(),/Fra 2.1.0-20261117.1 til 2.1.0-20261117.3/);
      f.state.candidate.manifest_sha256='b'.repeat(64);
      await f.page.clock.fastForward(15000);
      await message.filter({hasText:'Annullér'}).waitFor();
      assert.equal(await submit.isDisabled(),true);
      assert.equal(f.sent.length,0);
    }finally{await f.context.close();}
  });
  await check('A slow search or installation receipt shows that the request is being sent',async()=>{
    const f=await fixture();let release;
    try{
      await f.activate();
      const status=f.page.locator('#server-update-status');
      for(const action of ['check','install']){
        if(action==='install')await f.available();
        f.control.holdResponse=new Promise(resolve=>{release=resolve;});
        if(action==='check')await f.page.locator('#server-update-check').click();
        else await f.confirm();
        await status.filter({hasText:action==='check'?'Beder serveren søge':'Sender bestillingen'}).waitFor();
        assert.equal(await f.page.locator('#server-update-retry').isVisible(),false);
        assert.equal(await f.page.locator('#server-update-install').isVisible(),false);
        assert.equal(await f.page.evaluate(()=>document.activeElement.id),'server-update-status');
        release();
        await status.filter({hasText:action==='check'?'Søger efter en ny':'Henter serverpakken'}).waitFor();
      }
      assert.deepEqual(f.sent.map(item=>item.path),[endpoint+'/check',endpoint+'/install']);
    }finally{release?.();await f.context.close();}
  });
  await check('Download, expected disconnect, login recovery and backend-confirmed completion',async()=>{
    const f=await fixture();try{
      await f.activate();await f.available();await f.confirm();await f.page.locator('#server-update-status').filter({hasText:'Henter'}).waitFor();
      Object.assign(f.state,{state:'downloading',downloaded_bytes:524288,total_bytes:1048576});await f.refresh();assert.equal(await f.page.locator('#server-update-progress').getAttribute('value'),'524288');
      f.state.state='installing';f.state.queues_paused=true;await f.refresh();assert.equal(await f.page.locator('#server-update-progress').isVisible(),false);
      assert.equal(await f.page.getByRole('heading',{name:'Printkø og laserkø',exact:true}).isVisible(),true);
      assert.match(await f.page.locator('#server-update-queues').innerText(),/Vedligeholdelse er i gang/);
      f.control.offline=true;await f.page.locator('#server-update-refresh').click();await f.page.locator('#server-update-status').filter({hasText:'Henter status igen automatisk'}).waitFor();assert.equal(await f.page.locator('#server-update-install').isEnabled(),false);
      assert.match(await f.page.locator('#server-update-queues').innerText(),/Senest kendte/);
      f.control.offline=false;f.control.status=401;await f.page.locator('#server-update-refresh').click();await f.page.locator('#login').waitFor();
      assert((await f.page.evaluate(()=>sessionStorage.getItem('makervaerkstedet.server-update.v1'))),'Operation identity survives login');
      f.control.status=200;await f.activate();Object.assign(f.state,{state:'succeeded',installed_version:'2.1.0-20261117.2'});await f.refresh();assert.doesNotMatch(await f.page.locator('#server-update-status').innerText(),/er opdateret til/);
      f.state.installed_version='2.1.0-20261117.3';await f.refresh();assert.match(await f.page.locator('#server-update-status').innerText(),/er opdateret til 2\.1\.0-20261117\.3/);assert.match(await f.page.locator('#server-update-queues').innerText(),/stadig blokeret.+Kontakt IT/);
      assert.match(await f.page.locator('#server-update-overview').textContent(),/stadig blokeret/);
      assert.equal(await f.page.locator('#server-update-status.confirmed').count(),0);
      f.state.queues_paused=null;await f.refresh();
      assert.match(await f.page.locator('#server-update-queues').innerText(),/kan ikke bekræfte.+Tjek print- og laserkøen/);
      assert.equal(await f.page.locator('#server-update-status.confirmed').count(),0);
      f.state.queues_paused=false;await f.refresh();assert.match(await f.page.locator('#server-update-queues').innerText(),/åbne for nye job/);
      assert.match(await f.page.locator('#server-update-overview').textContent(),/Ved seneste kontrol var printkøen og laserkøen åbne/);
      assert.equal(await f.page.locator('#server-update-status.confirmed').count(),1);
      assert.equal(f.sent.length,1,'Reconnect and login never resubmit an install');
      const accessible=await new AxeBuilder({page:f.page}).include('#server-update-card').analyze();assert.deepEqual(accessible.violations.map(v=>v.id),[]);
      if(output){fs.mkdirSync(output,{recursive:true});await f.page.locator('#server-update-card').screenshot({path:path.join(output,'server-update-succeeded.png')});}
    }finally{await f.context.close();}
  });
  await check('Lost receipt survives reload and can only resend the same command',async()=>{
    const f=await fixture();try{
      await f.activate();await f.available();f.control.oldSnapshot=structuredClone(f.state);f.control.drop=true;await f.confirm();await f.page.locator('#server-update-retry').waitFor();
      const original=structuredClone(f.sent[0]);await f.load();await f.activate();await f.page.locator('#server-update-retry').waitFor();await f.page.locator('#server-update-retry').click();
      await f.page.locator('#server-update-retry').waitFor({state:'hidden'});assert.deepEqual(f.sent[1],original);assert.equal(f.receipts.size,1);
    }finally{await f.context.close();}
  });
  await check('School admin lock explains how to retry only after confirmed preflight refusal',async()=>{
    const f=await fixture();try{
      await f.activate();await f.available();
      Object.assign(f.state,{state:'failed',code:'school_admin_open',queues_paused:false});await f.refresh();
      const help='Luk programmet Elevhub skoleadmin på hovedserveren, og prøv igen. Eleverne har stadig adgang til serveren.';
      assert.equal(await f.page.locator('#server-update-error').innerText(),help);
      assert.match(await f.page.locator('#server-update-status').innerText(),/ikke startet/);
      assert((await f.page.locator('#server-update-overview').textContent()).includes(help));
      if(output)await f.page.locator('#server-update-card').screenshot({path:path.join(output,'server-update-school-admin-open.png')});
      Object.assign(f.state,{state:'interrupted',code:'installer_completion_unconfirmed'});await f.refresh();
      assert.doesNotMatch(await f.page.locator('#server-update-status').innerText(),/stadig adgang|skoleadmin/i);
      assert.equal(await f.page.locator('#server-update-error').isVisible(),false);assert.equal(f.sent.length,0);
    }finally{await f.context.close();}
  });
  await check('Locked program folder explains how to retry without claiming a school admin window',async()=>{
    const f=await fixture();try{
      await f.activate();await f.available();
      Object.assign(f.state,{state:'failed',code:'program_folder_in_use',queues_paused:false});await f.refresh();
      const help=await f.page.locator('#server-update-error').innerText();
      assert.match(help,/programmappe/);assert.match(help,/Søg efter opdatering/);assert.match(help,/kontakt IT/i);assert.doesNotMatch(help,/skoleadmin/);
      assert.match(await f.page.locator('#server-update-status').innerText(),/ikke startet/);
      assert((await f.page.locator('#server-update-overview').textContent()).includes(help));
      if(output)await f.page.locator('#server-update-card').screenshot({path:path.join(output,'server-update-folder-in-use.png')});
    }finally{await f.context.close();}
  });
  await check('The teacher overview follows an installation through an outage and reload',async()=>{
    for (const viewport of [{width:1366,height:768},{width:1920,height:1080}]) {
      const f=await fixture('kontrolpanel.html',viewport,{realAuth:true});
      const overview=f.page.locator('#server-update-overview');
      try{
        await f.page.locator('#panel').waitFor();await f.available();await f.confirm();
        await f.page.locator('#server-update-status').filter({hasText:'Henter'}).waitFor();
        await f.page.getByRole('link',{name:'Forside',exact:true}).click();
        await overview.filter({hasText:'Hovedserveren henter'}).waitFor();
        const link=overview.getByRole('link',{name:'Se server- og køstatus'});
        await link.focus();await f.page.keyboard.press('Enter');
        await f.page.waitForFunction(()=>document.activeElement.id==='server-update-title');
        assert.equal(await f.page.locator('#server-update-card').isVisible(),true);
        assert.equal(f.sent.length,1,'Viewing details must never send another command');
        await f.page.goBack();await overview.waitFor();
        {
          await f.page.waitForFunction(()=>document.activeElement?.closest('#server-update-overview'));
          const bounds=await link.boundingBox();
          assert(bounds.y>=0 && bounds.y<viewport.height,'Return link must be in the viewport');
        }
        f.control.status=503;await overview.filter({hasText:'Henter status igen automatisk'}).waitFor();
        assert.equal(await f.page.locator('#server-update-download').isHidden(),true);
        const accessible=await new AxeBuilder({page:f.page}).include('#server-update-overview').analyze();
        assert.deepEqual(accessible.violations.map(v=>v.id),[]);
        await overview.scrollIntoViewIfNeeded();
        if(output)await f.page.screenshot({path:path.join(output,'panel-'+viewport.width+'-overview-offline.png')});
        f.control.sessionOffline=true;await f.page.reload();
        await f.page.locator('#status').filter({hasText:'Henter status igen automatisk'}).waitFor();
        Object.assign(f.state,{state:'succeeded',installed_version:f.state.candidate.version});
        f.control.sessionOffline=false;f.control.status=200;
        await overview.filter({hasText:'er opdateret til'}).waitFor();
        assert.match(await overview.innerText(),/kan ikke bekræfte, om begge køer er åbne/);
        f.control.sessionOffline=true;await f.page.reload();
        const status=f.page.locator('#status');
        await status.filter({hasText:'Forbindelsen til lærerpanelet kunne ikke oprettes.'}).waitFor();
        assert.doesNotMatch(await status.innerText(),/opdateringen kan stadig køre/i);
        f.control.sessionOffline=false;
        await f.page.locator('#session-retry').press('Enter');
        await f.page.locator('#panel').waitFor();
        assert.equal(await f.page.locator('#session-retry').isHidden(),true);
        assert.equal(f.sent.length,1);assert.deepEqual(f.errors,[]);
      }finally{await f.context.close();}
    }
  });
  await check('Failed, interrupted, unavailable, malicious and stale states fail closed',async()=>{
    const f=await fixture();try{
      await f.activate();await f.available();Object.assign(f.state,{state:'failed',code:'signature_failed',queues_paused:false});await f.refresh();assert.equal(await f.page.locator('#server-update-install').isEnabled(),false);assert.match(await f.page.locator('#server-update-error').innerText(),/Hent status/);
      f.state.state='interrupted';await f.refresh();assert.match(await f.page.locator('#server-update-status').innerText(),/afklaret|afbrudt/);
      assert.equal(await f.page.locator('#server-update-check').innerText(),'Afklar opdateringen');assert.equal(await f.page.locator('#server-update-check').isEnabled(),true);
      Object.assign(f.state,{state:'idle',available:false});await f.refresh();assert.equal(await f.page.locator('#server-update-check').isEnabled(),false);
      Object.assign(f.state,{state:'available',available:true,candidate:{version:'<img src=x onerror="window.injected=true">',manifest_sha256:hash,size:20}});await f.refresh();assert.equal(await f.page.locator('#server-update-card img').count(),0);assert.equal(await f.page.evaluate(()=>Boolean(window.injected)),false);
      f.state.schema=99;await f.refresh();assert.equal(await f.page.locator('#server-update-install').isEnabled(),false);assert.equal(f.sent.length,0);
      Object.assign(f.state,{schema:1,installed_version:null});await f.refresh();assert.equal(await f.page.locator('#server-update-install').isEnabled(),false);assert.match(await f.page.locator('#server-update-status').innerText(),/ukendt/);
      f.state.installed_version=f.state.candidate.version;await f.refresh();
      assert.equal(await f.page.locator('#server-update-next').isHidden(),true);
      assert.match(await f.page.locator('#server-update-status').innerText(),/allerede installeret/);
      f.state.installed_version='2.1.0-20261117.2';await f.refresh();f.control.postStatus=409;await f.confirm();await f.page.locator('#server-update-error').filter({hasText:'afvist'}).waitFor();assert.equal(f.sent.length,1);assert.equal(f.receipts.size,0);assert.equal(await f.page.locator('#server-update-retry').isVisible(),false);
    }finally{await f.context.close();}
  });
  await check('Interrupted reconciliation only checks; retained download is informational after confirmed success',async()=>{
    const f=await fixture();try{
      await f.activate();await f.available();Object.assign(f.state,{state:'interrupted',command_id:'12345678-1234-4234-8234-123456789abc'});await f.refresh();
      assert.match(await f.page.locator('#server-update-status').innerText(),/Afklar opdateringen.*tidligere installation/);
      const reads=f.sent.length;await f.refresh();assert.equal(f.sent.length,reads,'GET refresh remains read-only');
      await f.page.locator('#server-update-check').click();await f.page.locator('#server-update-status').filter({hasText:'Søger'}).waitFor();assert.equal(f.sent.length,1);assert.equal(f.sent[0].path,endpoint+'/check');
      f.state.state='interrupted';await f.refresh();assert.match(await f.page.locator('#server-update-status').innerText(),/Kontakt IT/);
      Object.assign(f.state,{state:'succeeded',installed_version:f.state.candidate.version,code:'download_retained'});await f.refresh();
      assert.match(await f.page.locator('#server-update-status').innerText(),/er opdateret til/);assert.equal(await f.page.locator('#server-update-error').isVisible(),false);
      assert.match(await f.page.locator('#server-update-detail').textContent(),/Opdateringen lykkedes.*installationsfil.*bevaret/i);assert.doesNotMatch(await f.page.locator('#server-update-detail').textContent(),/Fejlkode/);
      await f.page.locator('#server-update-card details').filter({has:f.page.locator('#server-update-installed')}).locator('summary').click();
      if(output)await f.page.locator('#server-update-card').screenshot({path:path.join(output,'server-update-retained-download.png')});
    }finally{await f.context.close();}
  });
  await check('Teacher panel routes 401 to normal login and password focus',async()=>{
    for(const viewport of [{width:1366,height:768},{width:1920,height:1080}]){
      const f=await fixture('kontrolpanel.html',viewport,{realAuth:true});try{
        await f.page.locator('#panel').waitFor();await f.available();await f.confirm();await f.page.locator('#server-update-status').filter({hasText:'Henter'}).waitFor();
        const identity=f.sent[0].body.command_id;f.control.status=401;await f.refresh();await f.page.locator('#login').waitFor();
        const loginField='password';assert.equal(await f.page.evaluate(()=>document.activeElement.id),loginField);
        assert.match(await f.page.locator('#status').innerText(),/Log ind igen.*serveropdateringens resultat/);
        assert((await f.page.evaluate(()=>sessionStorage.getItem('makervaerkstedet.server-update.v1'))).includes(identity));assert.equal(f.sent.length,1);assert.deepEqual(f.errors,[]);
        if(output)await f.page.screenshot({path:path.join(output,'panel-'+viewport.width+'-real-login.png')});
      }finally{await f.context.close();}
    }
  });
  await check('Small-screen confirmation, stable keyboard focus and scoped accessibility',async()=>{
    const f=await fixture('kontrolpanel.html',{width:390,height:844});try{
      await f.activate();await f.available();await f.refresh();assert.equal(await f.page.evaluate(()=>document.activeElement.id),'server-update-refresh');
      await f.page.locator('#server-update-install').click();const box=await f.page.locator('#server-update-confirm').boundingBox();assert(box.x>=0 && box.x+box.width<=390 && box.height<=844);
      const result=await new AxeBuilder({page:f.page}).include('#server-update-confirm').analyze();assert.deepEqual(result.violations.map(v=>v.id),[]);
      if(output){fs.mkdirSync(output,{recursive:true});await f.page.screenshot({path:path.join(output,'server-update-confirm-small.png'),fullPage:true});}
      await f.page.keyboard.press('Escape');assert.equal(await f.page.evaluate(()=>document.activeElement.id),'server-update-install');
    }finally{await f.context.close();}
  });
  console.log('PASS '+count+' rendered server-update checks');
}catch(e){console.error(e);process.exitCode=1;}finally{await browser?.close();}})();

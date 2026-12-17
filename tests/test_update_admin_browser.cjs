/* Current teacher update UI; all API writes are intercepted, never installed. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const web = path.join(root, 'system/linux-elevhub/server/elevhub/web');
const html = fs.readFileSync(path.join(web, 'kontrolpanel.html'), 'utf8');
const script = fs.readFileSync(path.join(web, 'update-admin.js'), 'utf8');
const css = fs.readFileSync(path.join(web, 'kontrolpanel.css'), 'utf8');
const origin = 'http://127.0.0.1:8877';
const hashes = {student:'a'.repeat(64), rollback:'b'.repeat(64), server:'c'.repeat(64), laser:'d'.repeat(64)};
let checks = 0;
async function check(name, fn) {await fn(); checks++; console.log('PASS '+name);}

(async()=>{
  const browser = await chromium.launch({headless:true,
    ...(process.env.TEST_CHROMIUM ? {executablePath:process.env.TEST_CHROMIUM} :
      {channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform==='win32'?'chrome':undefined)})});
  const errors = [];
  async function fixture(options={}) {
    const context=await browser.newContext({viewport:{width:1366,height:900}});
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
    const sent=[], reads=[], receipts=new Map();
    const state={schema:1,revision:7,catalog_errors:[{component:'<img src=x onerror="window.injected=true">',code:'untrusted_manifest'}],
      catalog:[
        {manifest_sha256:hashes.student,component:'studentcore',version:'2026.10.21',role:'student',platform:'debian-amd64',orderable:true,rollback_required:false},
        {manifest_sha256:hashes.rollback,component:'studentcore',version:'2026.10.20',role:'student',platform:'debian-amd64',orderable:true,rollback_required:true},
        {manifest_sha256:hashes.server,component:'server',version:'2026.10.21',role:'server',platform:'windows-amd64',orderable:false},
        {manifest_sha256:hashes.laser,component:'laser',version:'2026.10.21',role:'laser_station',platform:'windows-amd64',orderable:false}],
      devices:[
        {device:'elev-01',role:'student',platform:'debian-amd64',installed:[{component:'studentcore',version:'2026.10.20'}],desired:[],result:null,last_seen:'2026-11-14T08:00:00Z'},
        {device:'server-01',role:'server',platform:'windows-amd64',installed:[],desired:[],result:null,last_seen:null},
        {device:'laser-01',role:'laser_station',platform:'windows-amd64',installed:[{component:'laser',version:'2026.10.21'}],desired:[],result:null,last_seen:null}],
      unbound_devices:['pc-new']};
    const source={schema:1,enabled:true,state:'ready',active_sequence:12,seen_sequence:12,last_success:'2026-11-14T08:00:00Z'};
    const control={readStatus:200,nextError:null,dropNext:false,badReceipt:false};
    let releaseRead;
    const gate=options.delayRead?new Promise(resolve=>{releaseRead=resolve;}):Promise.resolve();
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:html});
      if(url.pathname==='/update-admin.js')return route.fulfill({contentType:'application/javascript',body:script});
      // Authentication/navigation is covered by the real-handler teacher journey.
      // Here the complete current DOM hosts the isolated UpdateAdmin lifecycle.
      if(url.pathname==='/kontrolpanel.js')return route.fulfill({contentType:'application/javascript',body:''});
      if(url.pathname==='/kontrolpanel.css')return route.fulfill({contentType:'text/css',body:css});
      if(url.pathname.startsWith('/api/') && request.method()==='POST') {
        const body=request.postDataJSON();sent.push({path:url.pathname,body});
        assert(['/api/admin/updates','/api/admin/updates/bind','/api/admin/updates/refresh'].includes(url.pathname),'Only current update commands may be sent');
        if(control.postGate)await control.postGate;
        if(control.nextError){const failure=control.nextError;control.nextError=null;return route.fulfill({status:failure.status,json:{error:failure.code}});}
        let receipt=receipts.get(body.command_id);
        if(!receipt){
          if(url.pathname==='/api/admin/updates/refresh')receipt={schema:1,command_id:body.command_id,accepted:true};
          else {
            state.revision++;
            receipt={schema:1,command_id:body.command_id,revision:state.revision};
            if(url.pathname==='/api/admin/updates')for(const name of body.devices)state.devices.find(d=>d.device===name).desired=[{component:body.component,hash:body.manifest_sha256,revision:state.revision,available:true}];
            if(url.pathname==='/api/admin/updates/bind')state.unbound_devices=state.unbound_devices.filter(device=>device!==body.device);
          }
          receipts.set(body.command_id,receipt);
        }
        if(control.dropNext){control.dropNext=false;return route.abort('failed');}
        return route.fulfill({json:control.badReceipt?{...receipt,command_id:'wrong-receipt'}:receipt});
      }
      if(url.pathname==='/api/admin/updates') {
        reads.push('updates');await gate;
        if(control.nextReadGate){const pendingRead=control.nextReadGate;control.nextReadGate=null;await pendingRead;}
        return route.fulfill({status:control.readStatus,json:control.readStatus===200?state:{error:'authentication_required'}});
      }
      if(url.pathname==='/api/admin/updates/source'){reads.push('source');await gate;return route.fulfill({json:source});}
      if(url.pathname.startsWith('/api/'))throw Error('Retired or unexpected API: '+url.pathname);
      return route.fulfill({status:200,body:''});
    });
    async function load(){
      await page.goto(origin+'/fixture');
      await page.evaluate(()=>{
        document.getElementById('panel').hidden=false;document.getElementById('nav').hidden=false;
        document.getElementById('app-shell').classList.add('signed-in');
      });
      await showComputerPage('opdateringer');
    }
    async function settled(){await page.waitForFunction(()=>document.querySelector('#updates-read-status').textContent.includes('Status hentet'));}
    async function start(){await page.evaluate(()=>window.UpdateAdmin.start());await page.locator('#simple-order').waitFor();await page.locator('#source-status').filter({hasText:'Seneste søgning'}).waitFor();}
    async function refresh(){
      const requested=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/admin/updates' && request.method()==='GET');
      await page.locator('#updates-refresh').click();await (await (await requested).response()).finished();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await settled();
    }
    async function backgroundRead(){
      const response=await page.waitForResponse(r=>new URL(r.url()).pathname==='/api/admin/updates' && r.request().method()==='GET');
      await response.finished();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }
    async function selectStudent(){if(await page.locator('select[name=release]').count())await page.locator('[name=release]').selectOption(hashes.student);await page.locator('[name=device][value="elev-01"]').check();}
    async function confirmOrder(){
      await page.locator('#send-computer-update').click();
      await page.locator('#computer-update-confirm-submit').click();
    }
    async function showComputerPage(name){
      await page.evaluate(name=>{
        document.querySelectorAll('[data-view]').forEach(n=>n.hidden=n.dataset.view!=='computere');
        document.querySelectorAll('[data-computer-page]').forEach(n=>n.hidden=n.dataset.computerPage!==name);
      },name);
    }
    await load();return {context,page,state,source,control,sent,reads,receipts,releaseRead,load,start,settled,refresh,backgroundRead,selectStudent,confirmOrder,showComputerPage};
  }
  try {
    const fx=await fixture();const {page,state,sent,control}=fx;
    await check('No feed or version reads before authorized start; current panel renders safe text',async()=>{
      assert.deepEqual(fx.reads,[]);assert.equal(sent.length,0);
      await fx.start();await page.getByRole('heading',{name:'Opdatér computere',exact:true}).waitFor();
      assert.equal(await page.locator('#updates-status').innerText(),'');assert.equal(await page.locator('#updates-read-status').innerText(),'');
      assert.equal(await page.locator('#updates-content img').count(),0);assert.equal(await page.evaluate(()=>Boolean(window.injected)),false);
      assert.match(await page.locator('#updates-content').innerText(),/Installeret:/);
      assert.equal(await page.locator('#send-computer-update').isDisabled(),true);
      assert.equal(sent.length,0,'Opening status must not order or install anything');
      if(process.env.ELEVHUB_TEST_OUTPUT){fs.mkdirSync(process.env.ELEVHUB_TEST_OUTPUT,{recursive:true});await page.screenshot({path:path.join(process.env.ELEVHUB_TEST_OUTPUT,'updates-current.png')});}
    });
    await check('First contact and a report without versions have distinct guidance',async()=>{
      const snapshot=await fixture();
      try{
        const student=snapshot.state.devices[0];
        student.installed=[];
        student.last_seen=null;
        await snapshot.start();
        const card=snapshot.page.locator('#updates-content article').filter({has:snapshot.page.getByRole('heading',{name:student.device,exact:true})});
        assert.match(await card.innerText(),/Afventer første status.+Tænd computeren/);
        student.last_seen='2026-11-14T08:00:00Z';
        await snapshot.refresh();
        assert.match(await card.innerText(),/sendt status uden versionsoplysninger/);
        assert.doesNotMatch(await card.innerText(),/Afventer første status/);
        assert.equal(snapshot.sent.length,0);
      }finally{await snapshot.context.close();}
    });
    await check('Select all acts only on visible compatible computers and never sends by itself',async()=>{
      const group=await fixture();
      try{
        const {page,state,sent,control}=group;
        const student=state.devices[0];
        await page.evaluate(()=>{window.UpdateNotice=new Map();});
        student.update_hashes=[hashes.student,hashes.rollback,hashes.laser];
        state.devices.push({...student,device:'elev-02'}, {...student,device:'anden-platform',platform:'windows-amd64'});
        await group.start();
        const notices=()=>page.evaluate(()=>window.UpdateNotice.get('computers'));
        assert.deepEqual(await notices(),['Elevsystem 2026.10.21']);
        const orderForm=page.locator('#simple-order');
        const first=orderForm.getByRole('checkbox',{name:'elev-01',exact:true});
        await first.waitFor();
        assert.equal(await first.evaluate(input=>document.getElementById(input.getAttribute('aria-describedby'))?.textContent),'Installeret version: 2026.10.20');
        assert.equal(await orderForm.evaluate(form=>Boolean(form.compareDocumentPosition(document.getElementById('source-refresh')) & Node.DOCUMENT_POSITION_FOLLOWING)),true);
        const all=page.getByRole('checkbox',{name:'Vælg alle 2 computere'});
        const send=page.locator('#send-computer-update');
        await all.focus();
        await all.press('Space');
        assert.equal(await send.innerText(),'Send til 2 computere');
        assert.equal(await all.isChecked(),true);
        const dialog=page.getByRole('dialog',{name:'Send opdateringen?'});
        const cancel=dialog.getByRole('button',{name:'Annullér'});
        await send.press('Enter');
        await dialog.waitFor({timeout:3000});
        assert.equal(await cancel.evaluate(node=>document.activeElement===node),true);
        assert.deepEqual(await dialog.getByRole('listitem').allTextContents(),['elev-01','elev-02']);
        assert.match(await dialog.innerText(),/Elevsystem 2026\.10\.21.+2 computere/);
        assert.match(await dialog.innerText(),/gemme.+genstarter.+gå tabt/);
        await page.keyboard.press('Escape');
        assert.equal(await send.evaluate(node=>document.activeElement===node),true);
        await send.click();await cancel.click();
        assert.equal(await send.evaluate(node=>document.activeElement===node),true);
        assert.equal(await all.isChecked(),true);
        assert.equal(sent.length,0);
        assert.deepEqual(await notices(),['Elevsystem 2026.10.21']);
        await all.uncheck();
        assert.equal(await send.isDisabled(),true);
        await all.check();
        state.devices.push({...student,device:'elev-03'});
        await group.refresh();
        const expanded=page.getByRole('checkbox',{name:'Vælg alle 3 computere'});
        assert.equal(await expanded.evaluate(el=>el.indeterminate),true);
        assert.equal(await page.getByRole('checkbox',{name:'elev-03'}).isChecked(),false);
        await page.getByRole('checkbox',{name:'elev-02'}).uncheck();
        assert.equal(await send.innerText(),'Send til 1 computer');
        assert.equal(sent.length,0);
        let releaseOrder;
        control.postGate=new Promise(resolve=>{releaseOrder=resolve;});
        await send.press('Enter');
        assert.deepEqual(await dialog.getByRole('listitem').allTextContents(),['elev-01']);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'computer-update-confirm-submit');
        await page.keyboard.press('Enter');
        const feedback=page.locator('#updates-status');
        try {
          await feedback.getByText('Sender bestillingen …',{exact:true}).waitFor({timeout:3000});
          assert.equal(await feedback.evaluate(node=>document.activeElement===node),true);
          assert.deepEqual(await notices(),[]);
        } finally {releaseOrder();}
        await page.locator('#updates-status').filter({hasText:'Bestillingen er gemt'}).waitFor();
        assert.deepEqual(sent[0].body.devices,['elev-01']);
      }finally{await group.context.close();}
    });
    await check('Confirmation survives a heartbeat, expires on a changed order or failed status, and closes on logout',async()=>{
      const snapshot=await fixture();
      const {page,state,sent,control}=snapshot;
      const dialog=page.locator('#computer-update-confirm');
      const open=()=>page.locator('#send-computer-update').click();
      const notices=()=>page.evaluate(()=>window.UpdateNotice.get('computers'));
      async function refreshDuringReview(change){
        let resume;
        control.nextReadGate=new Promise(resolve=>{resume=resolve;});
        const read=snapshot.backgroundRead();
        try{
          await page.locator('#updates-refresh').click();
          await open();
          change();
        }finally{resume();}
        await read;
      }
      try{
        await page.evaluate(()=>{window.UpdateNotice=new Map();});
        await snapshot.start();await snapshot.selectStudent();
        assert.deepEqual(await notices(),[],'older servers give no evidence of an upgrade');
        const student=state.devices[0];
        student.update_hashes=[hashes.student];
        await refreshDuringReview(()=>{student.last_seen='2026-11-14T08:13:00Z';});
        assert.equal(await dialog.isVisible(),true);
        assert.deepEqual(await notices(),['Elevsystem 2026.10.21']);
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'send-computer-update');
        await refreshDuringReview(()=>{state.revision++;});
        assert.equal(await dialog.isVisible(),false);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'updates-status');
        assert.match(await page.locator('#updates-status').innerText(),/ikke sendt/);
        await refreshDuringReview(()=>{student.installed[0].version='2026.10.21';student.update_hashes=[];});
        assert.equal(await dialog.isVisible(),false);
        assert.deepEqual(await notices(),[]);
        await refreshDuringReview(()=>{control.readStatus=401;});
        assert.equal(await dialog.isVisible(),false);
        assert.deepEqual(await notices(),[]);
        control.readStatus=200;student.installed[0].version='2026.10.20';student.update_hashes=[hashes.student];
        await snapshot.refresh();await open();
        assert.deepEqual(await notices(),['Elevsystem 2026.10.21']);
        await page.evaluate(()=>window.UpdateAdmin.stop());
        assert.equal(await dialog.isVisible(),false);
        assert.deepEqual(await notices(),[]);
        assert.equal(sent.length,0);
      }finally{await snapshot.context.close();}
    });
    await check('Windows requires signed role installers; rollback catalog entries are not offered',async()=>{
      assert.equal(await page.locator('#update-all-computers').count(),0,'One computer needs no group selection');
      assert.equal(await page.locator('select[name=release]').count(),0,'One release needs no dropdown');
      assert.equal(await page.locator('[name=release]').inputValue(),hashes.student);
      assert.equal(await page.locator('[name=device][value="server-01"]').count(),0);
      assert.equal(await page.locator('[name=device][value="laser-01"]').count(),0);
      await page.locator('#other-device-summary').click();
      assert.match(await page.locator('#other-device-status').innerText(),/laserstation opdateres på stationen/);
      assert.doesNotMatch(await page.locator('#other-device-status').innerText(),/Tænd computeren/);
      assert.equal(sent.length,0);
    });
    await check('Order binds exact catalog hash, revision and selected device; desired is not installed',async()=>{
      await fx.selectStudent();await fx.confirmOrder();
      await page.waitForFunction(()=>document.querySelector('#updates-status').textContent.includes('Bestillingen er gemt'));
      assert.equal(sent.length,1);assert.match(sent[0].body.command_id,/^[a-f0-9-]{36}$/);
      assert.deepEqual({...sent[0].body,command_id:null},{command_id:null,expected_revision:7,devices:['elev-01'],component:'studentcore',manifest_sha256:hashes.student,rollback_manifest_sha256:null});
      assert.equal(state.devices[0].installed[0].version,'2026.10.20');
      const card=page.locator('#updates-content article').filter({has:page.getByRole('heading',{name:'elev-01',exact:true})});
      assert.match(await card.innerText(),/Installeret:.*2026\.10\.20/);
      assert.match(await card.innerText(),/Bestilt:.*2026\.10\.21/);
    });
    await check('Device binding uses explicit role/platform and current revision',async()=>{
      await fx.showComputerPage('computere');
      const waiting=page.locator('#computer-enrollment-notice');
      await waiting.getByText('1 computer venter på at blive tilknyttet.',{exact:true}).waitFor();
      assert.equal(await waiting.getByRole('link',{name:'Tilknyt computere'}).getAttribute('href'),'#tilknyt-computere');
      await fx.showComputerPage('tilknyt-computere');
      const card=page.locator('#binding-content [data-bind="pc-new"]');
      await card.locator('select').selectOption('laser_station',{timeout:2000});
      await card.locator('button').click();
      await page.locator('#binding-feedback').getByText('pc-new er tilknyttet som Laserstation.').waitFor();
      await page.getByText('Ingen computere venter på at blive tilknyttet.',{exact:true}).waitFor();
      assert.equal(await waiting.evaluate(notice=>notice.hidden),true);
      await page.getByText('Tænd computeren, forbind den til skolens netværk', {exact:false}).waitFor();
      assert.equal(sent[1].path,'/api/admin/updates/bind');
      assert.deepEqual({...sent[1].body,command_id:null},{command_id:null,expected_revision:8,device:'pc-new',role:'laser_station',platform:'windows-amd64'});
      assert.equal(await page.locator('#binding-feedback').evaluate(n=>document.activeElement===n),true);
      await fx.showComputerPage('opdateringer');
    });
    await check('Device binding with a lost reply offers a same-ID retry in the device panel',async()=>{
      const snapshot=await fixture();
      try{
        await snapshot.start();await snapshot.showComputerPage('tilknyt-computere');
        snapshot.control.dropNext=true;
        await snapshot.page.locator('#binding-content [data-bind="pc-new"] button').click();
        const retry=snapshot.page.getByRole('button',{name:'Tjek tilknytningen',exact:true});
        await retry.waitFor();
        assert.equal(await retry.evaluate(n=>document.activeElement===n),true);
        assert.equal(await snapshot.page.locator('#binding-content [data-bind="pc-new"] button').isDisabled(),true);
        await retry.click();
        await snapshot.page.getByText('pc-new er tilknyttet som Elevcomputer.',{exact:true}).waitFor();
        assert.deepEqual(snapshot.sent[0],snapshot.sent[1]);
        assert.equal(snapshot.state.revision,8);
      }finally{await snapshot.context.close();}
    });
    await check('Device binding displays progress before offering a retry',async()=>{
      const {context,page,control,start,showComputerPage}=await fixture();
      let reply;
      try{
        await start();await showComputerPage('tilknyt-computere');
        control.postGate=new Promise(resolve=>{reply=resolve;});
        await page.locator('#binding-content [data-bind="pc-new"] button').click();
        const status=page.locator('#binding-feedback');
        await status.getByText('Tilknytter pc-new …').waitFor({timeout:2000});
        assert.equal(await status.evaluate(n=>document.activeElement===n),true);
        assert.equal(await page.locator('#binding-retry').isVisible(),false);
        await showComputerPage('opdateringer');
        assert.match(await page.locator('#updates-pending-binding').innerText(),/Tilknytningen er ved at blive sendt/);
        await showComputerPage('tilknyt-computere');reply();
        await status.getByText('pc-new er tilknyttet som Elevcomputer.').waitFor();
      }finally{reply?.();await context.close();}
    });
    await check('Revision conflict sends no implicit new order; stale controls wait for a fresh snapshot',async()=>{
      let releaseSnapshot;control.nextReadGate=new Promise(resolve=>{releaseSnapshot=resolve;});
      control.nextError={status:409,code:'update_revision_conflict'};
      const previousRevision=state.revision;state.revision++;const count=sent.length;
      await fx.selectStudent();await fx.confirmOrder();
      await page.locator('#updates-status').filter({hasText:'Bestillingen er ændret'}).waitFor();
      assert.equal(sent.at(-1).body.expected_revision,previousRevision);
      assert.equal(await page.locator('#simple-order button').isDisabled(),true);
      assert.equal(await page.locator('#updates-retry-request').isVisible(),false);
      releaseSnapshot();await page.waitForFunction(()=>document.querySelector('#simple-order button')?.disabled===false);
      await fx.backgroundRead();
      assert.match(await page.locator('#updates-status').innerText(),/Bestillingen er ændret/);assert.equal(await page.locator('#updates-read-status').innerText(),'');
      assert.equal(sent.length,count+1,'Fetching current revision must not resend a refused order');
    });
    await check('Lost receipt survives reload; retry uses the same command ID and cannot duplicate revision',async()=>{
      control.dropNext=true;await fx.selectStudent();await fx.confirmOrder();await page.locator('#updates-retry-request').waitFor();
      const applied=structuredClone(sent.at(-1)), revision=state.revision;
      assert.equal(await page.locator('#simple-order button').isDisabled(),true);
      control.readStatus=503;await fx.backgroundRead();
      assert.match(await page.locator('#updates-read-status').innerText(),/Status kunne ikke hentes/);
      assert.match(await page.locator('#updates-status').innerText(),/Svaret mangler/);assert.equal(await page.locator('#updates-retry-request').isEnabled(),true);
      control.readStatus=200;await fx.load();await fx.start();await page.locator('#updates-retry-request').click();
      await page.locator('#updates-retry-request').waitFor({state:'hidden'});
      assert.deepEqual(sent.at(-1),applied);assert.equal(state.revision,revision);
    });
    await check('Mismatched receipt remains unresolved; same-ID clarification preserves the accepted order',async()=>{
      control.badReceipt=true;await fx.selectStudent();await fx.confirmOrder();await page.locator('#updates-retry-request').waitFor();
      const applied=structuredClone(sent.at(-1)),revision=state.revision;control.badReceipt=false;
      await page.locator('#updates-retry-request').click();await page.locator('#updates-retry-request').waitFor({state:'hidden'});
      assert.deepEqual(sent.at(-1),applied);assert.equal(state.revision,revision);
    });
    await check('Source search is explicit; disabled source cannot dispatch',async()=>{
      const count=sent.length;await page.locator('#source-refresh').click();await page.locator('#updates-status').filter({hasText:'Søgningen er bestilt'}).waitFor();
      assert.equal(sent.length,count+1);assert.equal(sent.at(-1).path,'/api/admin/updates/refresh');
      assert.deepEqual(Object.keys(sent.at(-1).body),['command_id']);
      fx.source.enabled=false;await fx.refresh();await page.waitForFunction(()=>document.querySelector('#source-refresh').disabled);
      assert.match(await page.locator('#source-status').innerText(),/slået fra på serveren.+IT-ansvarlige/);
      assert.equal(sent.length,count+1);fx.source.enabled=true;await fx.refresh();
    });
    await check('An explicitly unavailable search does not lock the approved computer updates',async()=>{
      const snapshot=await fixture();
      try{
        const {page,source,control,sent}=snapshot;
        await snapshot.start();
        await snapshot.selectStudent();
        for(const code of ['update_source_unavailable','update_source_disabled']){
          control.nextError={status:503,code};
          source.enabled=code!=='update_source_disabled';
          const rejected=page.waitForResponse(r=>r.url().endsWith('/updates/refresh') && r.status()===503);
          await page.locator('#source-refresh').click();
          await rejected;
          await page.locator('#updates-status').filter({hasText:'Søgningen kan ikke startes'}).waitFor();
          await page.waitForFunction(()=>!document.querySelector('#send-computer-update').disabled);
          assert.equal(await page.locator('#updates-retry-request').isVisible(),false);
        }
        await snapshot.confirmOrder();
        await page.locator('#updates-status').filter({hasText:'Bestillingen er gemt'}).waitFor();
        assert.deepEqual(sent.map(r=>r.path),['/api/admin/updates/refresh','/api/admin/updates/refresh','/api/admin/updates']);
      }finally{await snapshot.context.close();}
    });
    await check('Failed/recovery reports are observations; viewing or refreshing never retries installation',async()=>{
      state.devices[0].result={state:'failed',revision:10,code:'recovery_required'};const count=sent.length;
      await fx.refresh();assert.match(await page.locator('#updates-content').innerText(),/Seneste forsøg mislykkedes/);
      await page.locator('#pc-summary-elev-01').click();assert.match(await page.locator('#pc-details-elev-01').innerText(),/Fejlkode: recovery_required/);
      assert.equal(sent.length,count);assert.equal(state.devices[0].installed[0].version,'2026.10.20');
    });
    await check('Background refresh preserves the chosen release, computers, open details and focus',async()=>{
      state.catalog.push({...state.catalog[0],component:'updater',manifest_sha256:'e'.repeat(64)});
      await fx.refresh();await page.locator('#update-release').selectOption(hashes.student);
      await page.locator('#update-pc-elev-01').check();
      await page.locator('#update-release').focus();
      state.devices[0].last_seen='2026-11-14T08:13:00Z';
      const read=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/admin/updates');
      // Trigger the normal background timer without clicking or shifting focus.
      await read;await page.waitForFunction(()=>document.getElementById('pc-details-elev-01').textContent.match(/[.:]13/));
      assert.equal(await page.evaluate(()=>document.activeElement.id),'update-release');
      assert.equal(await page.locator('#update-release').inputValue(),hashes.student);
      assert.equal(await page.locator('#update-pc-elev-01').isChecked(),true);
      assert.equal(await page.locator('#pc-details-elev-01').getAttribute('open'),'');
    });
    await check('Expired authentication disables stale controls and never sends a new order',async()=>{
      const count=sent.length;control.readStatus=401;await page.locator('#updates-refresh').click();
      await page.locator('#updates-read-status').filter({hasText:'Log ind igen'}).waitFor();
      assert.equal(await page.locator('#simple-order button').isDisabled(),true);assert.equal(sent.length,count);
    });
    await page.evaluate(()=>window.UpdateAdmin.stop());await fx.context.close();
    await check('Results arriving after logout cannot render or dispatch; restart can fetch a fresh snapshot',async()=>{
      const delayed=await fixture({delayRead:true});const requested=delayed.page.waitForRequest('**/api/admin/updates');
      await delayed.page.evaluate(()=>window.UpdateAdmin.start());await requested;
      await delayed.page.evaluate(()=>window.UpdateAdmin.stop());delayed.releaseRead();
      await delayed.page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,100)));
      assert.equal(await delayed.page.locator('#simple-order').count(),0);assert.equal(delayed.sent.length,0);
      await delayed.start();assert.equal(delayed.sent.length,0);await delayed.page.evaluate(()=>window.UpdateAdmin.stop());await delayed.context.close();
    });
    assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:checks,failed:0,scope:'current control panel update API, pinned catalog/revision/role contracts, safe text, explicit source actions, same-ID retries and logout/auth races'}));
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

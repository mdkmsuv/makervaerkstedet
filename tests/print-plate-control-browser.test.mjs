import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {AxeBuilder} from '@axe-core/playwright';
import {chromium} from 'playwright';

const control = 'https://control.example.test';
const web = fileURLToPath(new URL('../system/linux-elevhub/server/elevhub/web/', import.meta.url));

test('a blocked plate opens its printer inside the teacher panel and returns signed out', async () => {
  const browser = await chromium.launch({channel: 'chrome'});
  try {
    const context = await browser.newContext({viewport:{width:1366,height:768}});
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    await page.clock.install();
    let session = false, stopped = false, cleared = false, disconnected = false, printing = false;
    const writes = [], errors = [], otherOrigins = [];
    let token = randomUUID().replaceAll('-', '');
    const job = randomUUID().replaceAll('-', '');
    const nextJob = randomUUID().replaceAll('-', '');
    const plateToken = randomUUID().replaceAll('-', '');
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== control) { otherOrigins.push(url.origin); return route.abort(); }
      const send = json => route.fulfill({json});
      if (request.method() === 'POST') {
        const data = request.postDataJSON();
        writes.push(url.pathname);
        if (url.pathname === '/api/laerer/login') {
          if (data.kode !== 'syntetisk-kode') return route.fulfill({status:403,json:{error:'Forkert lærerkode.'}});
          session = true;
        } else {
          assert.equal(session,true);
          if (url.pathname === '/api/makerspace/print-control/resolve') {
            assert.deepEqual(data,{id:'orange',job,result:'cancelled',confirmed:true});
            stopped = true;
          } else if (url.pathname === '/api/makerspace/print-control/release') {
            assert.equal(stopped,true);
            assert.deepEqual(data,{id:'orange',token,confirmed:true});
            cleared=true;
          } else if (url.pathname==='/api/laerer/logout') session=false;
          else assert.fail(url.pathname);
        }
        return send({ok:true});
      }
      if (url.pathname === '/api/printplader') return send({
        review_url:'https://print.example.test:8781/laerer',
        plates:[{id:'white',name:'Hvid printer',status:'waiting',token:plateToken},
          {id:'orange',name:'Orange printer',status:cleared?'clear':'blocked',token:''},
          {id:'green',name:'Grøn printer',status:'preparing',token:''},
          {id:'blue',name:'Blå printer',status:'starting',token:''}]
      });
      if(url.pathname === '/api/laerer/session')return send({logget_ind:session,kode_valgt:true});
      if(url.pathname === '/api/laerer/oversigt')return send({apps:[],computere:[]});
      if(url.pathname === '/api/makerspace/print-control/review/orange'){
        assert.equal(session,true);
        if(disconnected)return route.abort();
        return send({demo:true, paused:false,
          printer:{id:'orange',name:'Orange printer',model:'A1 mini',enabled:true},
          plate:{id:'orange',status:cleared?'clear':printing?'printing':stopped?'waiting':'blocked',
            token:stopped&&!printing&&!cleared?token:''},
          job:printing ? {id:nextJob,status:'printing',filename:'Ny model.stl'} :
            stopped ? null : {id:job,status:'attention',filename:'Testmodel.stl',resolution_options:['cancelled','failed']}
        });
      }
      if (url.pathname.startsWith('/api/')) return send({});
      const file = url.pathname === '/ryd-plade' ? 'print-plates.html' : url.pathname==='/' ? 'kontrolpanel.html' : url.pathname.slice(1);
      try { await route.fulfill({path:path.join(web,file)}); } catch { await route.fulfill({status:404}); }
    });
    await page.goto(control+'/ryd-plade#forside=8790');
    const card = name => page.getByRole('article').filter({hasText:name});
    const orange = card('Orange printer');
    const review = orange.getByRole('link',{name:'Kontrollér printeren Orange printer'});
    await review.waitFor();
    assert.equal(await card('Hvid printer').getByRole('link').count(),0);
    assert.equal(await card('Hvid printer').getByRole('button',{name:'Jeg har ryddet pladen på Hvid printer'}).isVisible(),true);
    assert.equal(await orange.getByRole('button').count(),0);
    await card('Grøn printer').getByText('Klargør næste print',{exact:true}).waitFor();
    await card('Blå printer').getByText('Afventer printstart',{exact:true}).waitFor();
    for(const printer of ['Grøn printer','Blå printer']) {
      assert.equal(await card(printer).getByRole('button').count(),0);
      assert.equal(await card(printer).getByRole('link').count(),0);
    }
    assert.deepEqual((await new AxeBuilder({page}).analyze()).violations.map(({id})=>id),[]);
    await review.press('Enter');
    await page.waitForURL(control+'/?fra=plader#printer-orange');
    assert.equal(await page.locator('#panel').isVisible(),false);
    await page.locator('#password').fill('forkert-kode');
    await page.locator('#login-submit').press('Enter');
    await page.getByText('Forkert lærerkode.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'password');
    await page.locator('#password').fill('syntetisk-kode');
    await page.locator('#login-submit').press('Enter');
    const heading=page.getByRole('heading',{name:'Orange printer'});
    await heading.waitFor();
    assert.equal(await heading.evaluate(n=>document.activeElement===n),true);
    const resolve=page.getByRole('button',{name:'Printet er stoppet',exact:true});
    const release=page.getByRole('button',{name:'Pladen er ryddet',exact:true});
    assert.equal(await release.count(),0);
    await resolve.focus();
    disconnected=true;
    await page.clock.fastForward(5000);
    await page.getByText('Status ukendt',{exact:true}).waitFor({timeout:11000});
    assert.equal(await resolve.count(),0);
    disconnected=false;
    await page.getByRole('button',{name:'Hent printerstatus igen'}).press('Enter');
    await resolve.press('Enter');
    await page.getByRole('dialog').getByRole('button',{name:'Printet er stoppet'}).press('Enter');
    await release.waitFor();
    const feedbackAndFocus = () => page.locator('#review-feedback').evaluate(node =>
      [node.textContent, document.activeElement.id || document.activeElement.tagName]);
    // A later poll fails after the resolution succeeded. The next print starts in the meantime.
    disconnected=true;
    await page.clock.fastForward(5000);
    await page.getByText('Status ukendt',{exact:true}).waitFor();
    const lostAfterResolve = await feedbackAndFocus();
    disconnected=false;
    printing=true;
    await page.getByRole('button',{name:'Hent printerstatus igen'}).press('Enter');
    await page.getByText('Printeren arbejder',{exact:true}).waitFor();
    const nextPrint = await feedbackAndFocus();
    printing=false;
    token=randomUUID().replaceAll('-', '');
    await page.clock.fastForward(5000);
    await release.press('Enter');
    // The release succeeds, but the first status request fails. The next poll recovers.
    disconnected=true;
    await page.getByRole('dialog').getByRole('button',{name:'Frigiv pladen'}).press('Enter');
    await page.getByText('Status ukendt',{exact:true}).waitFor();
    const lostAfterRelease = await feedbackAndFocus();
    disconnected=false;
    await page.clock.fastForward(5000);
    await page.getByText('Pladen er frigivet',{exact:true}).waitFor();
    assert.deepEqual({lostAfterResolve,nextPrint,lostAfterRelease,clear:await feedbackAndFocus()},{
      lostAfterResolve:['','review-refresh'],nextPrint:['','printer-review-heading'],
      lostAfterRelease:['','review-refresh'],clear:['','printer-review-heading']
    });
    await page.getByRole('link',{name:'Log ud og gå til plader'}).click();
    await page.waitForURL(control+'/ryd-plade#forside=8790');
    await orange.getByText('Pladen er frigivet',{exact:true}).waitFor();
    assert.equal(session,false);
    assert.deepEqual(writes,['/api/laerer/login','/api/laerer/login','/api/makerspace/print-control/resolve',
      '/api/makerspace/print-control/release','/api/laerer/logout']);
    assert.deepEqual(otherOrigins,[]);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('a late printer check and lost receipts leave the teacher with the current printer status', async () => {
  const browser = await chromium.launch({channel:'chrome'});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7500);
    const job = randomUUID().replaceAll('-', ''), token = randomUUID().replaceAll('-', '');
    let finishCheck;
    const delayed = new Promise(resolve => { finishCheck = resolve; });
    const writes = [], errors = [];
    let status = 'blocked', rejectRelease = true;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== control) return route.abort();
      const {pathname} = url;
      if (request.method() === 'POST') {
        writes.push([pathname, request.postDataJSON()]);
        if (pathname === '/api/makerspace/print-control/resolve') status = 'waiting';
        else if (pathname === '/api/makerspace/print-control/release') {
          if (rejectRelease) return route.fulfill({status:409,json:{error:'Kontrollér printeren igen.'}});
          status = 'clear';
        } else assert.fail(pathname);
        // The printer service applied the change, but its reply never reached the panel.
        return route.fulfill({status:503,json:{error:'Svaret mangler. Hent status, før du prøver igen.'}});
      }
      if (pathname === '/api/laerer/session') return route.fulfill({json:{logget_ind:true}});
      if (pathname === '/api/laerer/oversigt') return route.fulfill({json:{apps:[],computere:[]}});
      if (pathname === '/api/makerspace/print-control/review/white') {
        await delayed;
        return route.fulfill({json:{printer:{id:'white',name:'Hvid printer'},plate:{id:'white',status:'clear'}}});
      }
      if (pathname === '/api/makerspace/print-control/review/orange') return route.fulfill({json:{
        printer:{id:'orange',name:'Orange printer',model:'A1 mini',enabled:true},
        plate:{id:'orange',status,token:status==='waiting'?token:''},
        job:status==='blocked'?{id:job,status:'attention',filename:'Testmodel.stl',resolution_options:['cancelled']}:null
      }});
      if (pathname.startsWith('/api/')) return route.fulfill({json:{}});
      const file = pathname==='/' ? 'kontrolpanel.html' : pathname.slice(1);
      try { await route.fulfill({path:path.join(web,file)}); } catch { await route.fulfill({status:404}); }
    });
    const checking = page.waitForRequest('**/review/white');
    await page.goto(control+'/?fra=plader#printer-white');
    await checking;
    await page.goto(control+'/?fra=plader#printer-orange');
    await page.getByRole('heading',{name:'Orange printer'}).waitFor();
    finishCheck();
    const confirm = async (name, action) => {
      await page.getByRole('button',{name,exact:true}).press('Enter');
      const dialog = page.getByRole('dialog');
      await dialog.getByText('Orange printer',{exact:false}).waitFor();
      const refreshed = page.waitForResponse('**/review/orange');
      await dialog.getByRole('button',{name:action,exact:true}).press('Enter');
      await refreshed;
    };
    await confirm('Printet er stoppet','Printet er stoppet');
    await page.getByText('Pladen skal ryddes',{exact:true}).waitFor();
    const feedback = page.locator('#review-feedback');
    assert.equal(await feedback.textContent(),'');
    await confirm('Pladen er ryddet','Frigiv pladen');
    await page.getByRole('button',{name:'Pladen er ryddet',exact:true}).waitFor();
    assert.equal(await feedback.textContent(),'Kontrollér printeren igen.');
    rejectRelease = false;
    await confirm('Pladen er ryddet','Frigiv pladen');
    await page.getByText('Pladen er frigivet',{exact:true}).waitFor();
    assert.deepEqual(writes,[
      ['/api/makerspace/print-control/resolve',{id:'orange',job,result:'cancelled',confirmed:true}],
      ['/api/makerspace/print-control/release',{id:'orange',token,confirmed:true}],
      ['/api/makerspace/print-control/release',{id:'orange',token,confirmed:true}]
    ]);
    assert.equal(await feedback.textContent(),'');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'printer-review-heading');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

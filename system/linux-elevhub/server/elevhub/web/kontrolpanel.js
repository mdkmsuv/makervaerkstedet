/* Teacher panel using the currently deployed teacher and update APIs. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let active = false, generation = 0, timer, loading = false, reread = false;
  let computers=null, computerAppNames=new Map();
  const computerOrder=new Intl.Collator('da-DK',{numeric:true});
  let lessonChange=null, lessonRevision=0, lessonKey;
  const returnLinks=new Map();
  let mobileMenuOpen=false;
  const compactMenu=matchMedia('(max-width: 820px)');
  let pause=null, pauseSaving=false, pauseStale=false, pauseTarget=null, pauseRevision=0;
  let accessRevision = 0, opening = false, printerReadSequence = 0;
  const printerTools = {
    printeropsaetning: {fragment:'makerspace-printer-setup', title:'printers-title', content:'printer-form',
      label:'printeropsætningen', view:window.MakerspacePrinters},
    printopgaver: {fragment:'makerspace-print-tasks', title:'print-workflows-title', content:'print-workflow-jobs',
      label:'printopgaverne', view:window.MakerspacePrintWorkflows},
  };
  const mountedPrinterTools=new Map();
  const tegnprintModes = {lukket:'Lukket', akvarium:'Fyld akvariet', fri:'Fri tegning'};
  let tegnprintApp = null, tegnprintMode, tegnprintSaving = false, tegnprintRevision = 0;
  const printAccessRoute = '/api/makerspace/print-access';
  const el = (tag, text, cls) => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
  async function request(path, body) {
    const c = new AbortController(), timeout = setTimeout(() => c.abort(), 10000);
    try {
      const r = await fetch(path, {cache:'no-store', credentials:'same-origin', redirect:'error', signal:c.signal,
        ...(body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})});
      let d = {}; try { d = await r.json(); } catch {}
      if (!r.ok) { const e = new Error(typeof d.error === 'string' ? d.error : 'Serveren kunne ikke udføre handlingen.'); e.status = r.status; throw e; }
      return d;
    } finally { clearTimeout(timeout); }
  }
  function clearPrinterTools() {
    for (const {controller,api,content} of mountedPrinterTools.values()) {
      controller.abort(); api?.stop(); content.replaceChildren();
    }
    mountedPrinterTools.clear();
  }
  async function loadPrinterTool(route) {
    if (!active||!Object.hasOwn(printerTools,route)||mountedPrinterTools.has(route)) return;
    const tool=printerTools[route], controller=new AbortController();
    const section=document.querySelector(`[data-printer-page="${route}"]`);
    const status=section.querySelector('[data-tool-status]'), retry=section.querySelector('[data-tool-retry]');
    const content=section.querySelector('[data-printer-tool]');
    const instance={controller,content,api:null};
    mountedPrinterTools.set(route,instance);
    const timeout=setTimeout(()=>controller.abort(),8000);
    const retryHadFocus=document.activeElement===retry;
    const restoreRetryFocus=()=>retryHadFocus&&location.hash==='#'+route&&document.activeElement===document.body;
    status.textContent=`Henter ${tool.label} …`; retry.hidden=true;
    try {
      // Reuse the standalone markup without navigating away from the teacher panel.
      const response=await fetch('/makerspace',{signal:controller.signal,credentials:'same-origin',redirect:'error'});
      if (!response.ok) throw new Error('Maskinsiden kunne ikke hentes.');
      const page=new DOMParser().parseFromString(await response.text(),'text/html');
      if (mountedPrinterTools.get(route)!==instance) return;
      const fragment=page.getElementById(tool.fragment);
      if (!fragment?.querySelector('#'+tool.content)) throw new Error('Printerværktøjet mangler.');
      fragment.removeAttribute('aria-labelledby');
      const title=fragment.querySelector('#'+tool.title);
      if (route==='printopgaver') title.closest('.section-heading').remove();
      else title.remove();
      for (const button of fragment.querySelectorAll('button')) {
        button.classList.add('btn');
        if (button.classList.contains('primaer')) button.classList.add('primary');
      }
      content.replaceChildren(fragment);
      instance.api=tool.view.mount(fragment,()=>{
        signedIn(false); $('status').textContent=`Log ind igen for at se ${tool.label}.`; $('password').focus();
      });
      status.textContent='';
      if (restoreRetryFocus()) section.querySelector('h2').focus();
    } catch {
      if (mountedPrinterTools.get(route)!==instance) return;
      mountedPrinterTools.delete(route); content.replaceChildren();
      status.textContent=`Kunne ikke hente ${tool.label}.`; retry.hidden=false;
      if (restoreRetryFocus()) retry.focus();
    } finally {
      clearTimeout(timeout);
    }
  }
  async function refreshPrintJobs(event) {
    const button=event.currentTarget;
    const hadFocus=document.activeElement===button;
    button.disabled=true;
    try {
      const tool=mountedPrinterTools.get('printopgaver');
      await Promise.all([window.WaitingPrintQueue?.refresh(), refreshPrinters(generation),
        tool?.api?.refresh() ?? loadPrinterTool('printopgaver')]);
    } finally {
      button.disabled=false;
      if (active&&hadFocus&&document.activeElement===document.body&&button.getClientRects().length) button.focus({preventScroll:true});
    }
  }
  function syncMenu() {
    const mobile=compactMenu.matches;
    const showNavigation=active&&!$('app-shell').classList.contains('overview-home');
    $('section-navigation').hidden=!showNavigation;
    $('menu-toggle').hidden=!showNavigation||!mobile;
    $('menu-toggle').setAttribute('aria-expanded',String(mobileMenuOpen));
    $('nav').hidden=!showNavigation||(mobile&&!mobileMenuOpen);
  }
  function setHelp(open) {
    $('help').hidden=!open;
    $('help-toggle').setAttribute('aria-expanded',String(open));
    if(open)$('help-title').focus();
  }
  function view(moveFocus = false) {
    const hash = location.hash.slice(1);
    // Keep bookmarks from when updates lived under Teknik.
    const direct=hash==='printadgang' ? {view:'printere',heading:'print-blocks-heading'}
      : hash==='skaermpause' ? {view:'apps',heading:'pause-heading'} : null;
    const route=direct?.view ?? (hash==='teknik'?'serveropdatering':hash);
    const computerPages = Array.from(document.querySelectorAll('[data-computer-page]'));
    const computerPage = computerPages.find(node=>node.dataset.computerPage===route);
    const printerPages = Array.from(document.querySelectorAll('[data-printer-page]'));
    const printerPage = printerPages.find(node=>node.dataset.printerPage===route);
    const views = Array.from(document.querySelectorAll('[data-view]'));
    const selected = computerPage ? 'computere' : printerPage ? 'printere' : views.some(node => node.dataset.view === route) ? route : 'forside';
    $('app-shell').classList.toggle('overview-home',selected==='forside');
    syncMenu();
    $('refresh').hidden = !active || ['forside','vedligehold','serveropdatering'].includes(selected) || Boolean(computerPage&&route!=='computere') || Object.hasOwn(printerTools,route);
    for (const node of views) node.hidden = node.dataset.view !== selected;
    for (const page of computerPages) page.hidden = page !== computerPage;
    for (const page of printerPages) page.hidden = page !== printerPage;
    for (const link of document.querySelectorAll('[data-computer-link]')) {
      if (link.dataset.computerLink===computerPage?.dataset.computerPage) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    for (const link of document.querySelectorAll('[data-printer-link]')) {
      if (link.dataset.printerLink===printerPage?.dataset.printerPage) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    const navSection=['serveropdatering','skoleprofil'].includes(selected)?'vedligehold':selected;
    for (const link of document.querySelectorAll('#nav [data-v]')) {
      if (link.dataset.v === navSection) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    const currentLink=$('nav').querySelector('[aria-current="page"]');
    $('menu-section').textContent=currentLink?.textContent.trim() || 'Forside';
    if (active && moveFocus && hash !== 'main') {
      const current = views.find(node => !node.hidden);
      const heading = direct ? $(direct.heading)
        : printerPage?.querySelector('h2') || computerPage?.querySelector('h2') || current.querySelector('h1,h2');
      if (heading) { heading.tabIndex = -1; heading.focus(); }
    }
    if (active&&route==='printopgaver') void window.WaitingPrintQueue?.refresh();
    void loadPrinterTool(route);
  }
  function signedIn(on) {
    const leavingLogin = on && $('login').contains(document.activeElement);
    active = on; generation++; clearTimeout(timer); if (!on) {window.UpdateAdmin.stop(); window.AppAdmin.stop(); window.SchoolProfile.stop();}
    $('help-login-tip').hidden=on;
    $('help-tasks').hidden=!on;
    setHelp(false);
    if (!on) {
      clearPrinterTools();
      window.WaitingPrintQueue?.reset();
      accessRevision++; opening=false; reread=false;
      returnLinks.clear(); mobileMenuOpen=false;
      lessonRevision++; lessonChange=null;
      $('lesson-access-status').textContent='';
      renderLessonApps(null);
      pauseRevision++; pauseSaving=false; pauseStale=false; pauseTarget=null;
      $('pause-message').value='';
      $('pause-error').textContent='';
      renderPause(null);
      tegnprintRevision++; tegnprintSaving=false;
      renderTegnprint(null);
      $('tegnprint-error').textContent='';
      renderPrintQueueLink(null, 'Henter link til printkøen …');
      renderPrinterReviewNotice([]);
      computers=null; computerAppNames.clear();
      $('computer-search').value=''; $('computer-connection').value='all';
      renderComputers();
      $('print-blocks-list').replaceChildren();
      $('print-blocks-status').textContent='Henter elevernes printadgang …';
      printAccessError('');
    }
    $('panel').hidden = !on; $('login').hidden = on; $('setup').hidden = true; $('logout').hidden = !on; $('refresh').hidden = !on; syncMenu();
    $('app-shell').classList.toggle('signed-in',on); $('status').textContent = on ? '' : 'Log ind for at administrere værkstedet.';
    if (on) { view(leavingLogin); window.UpdateAdmin.start(); window.AppAdmin.start(); window.SchoolProfile.start(); void poll(generation); }
  }
  window.ServerUpdate?.onAuthFailure(()=>{signedIn(false);$('status').textContent='Log ind igen for at se serveropdateringens resultat.';$('password').focus();});
  window.WaitingPrintQueue?.onAuthFailure(()=>{signedIn(false);$('status').textContent='Log ind igen for at se printkøen.';$('password').focus();});
  window.WaitingPrintQueue?.onUnavailable(()=>void refreshPrinters(generation));
  function renderTegnprint(app, mode) {
    tegnprintApp = app;
    tegnprintMode = mode;
    $('tegnprint-card').hidden = !app;
    if (!app) return;
    const available = Object.hasOwn(tegnprintModes, mode);
    for (const button of $('tegnprint-card').querySelectorAll('[data-tegnprint-mode]')) {
      button.disabled = !available;
      button.setAttribute('aria-disabled', String(tegnprintSaving));
      button.setAttribute('aria-pressed', String(button.dataset.tegnprintMode === mode));
    }
    const status = $('tegnprint-status');
    const message = tegnprintSaving ? 'Gemmer valg …' : available
      ? `Valgt nu: ${tegnprintModes[mode]}.`
      : 'Valgene bliver tilgængelige, når serveren er opdateret.';
    if (status.textContent !== message) status.textContent = message;
  }
  function render(d, modeRevision, lessonPauseRevision, lessonAppRevision) {
    if (!Array.isArray(d.computere)) throw Error('Ugyldigt svar fra serveren.');
    const apps = Array.isArray(d.apps) ? d.apps : null;
    if (!tegnprintSaving && modeRevision === tegnprintRevision) renderTegnprint(apps?.find(app => app.id === 'tegnprint') || null, d.tegnprint_mode);
    if (!lessonChange?.sending && lessonAppRevision===lessonRevision) renderLessonApps(apps);
    if (!pauseSaving && lessonPauseRevision===pauseRevision) {
      pauseStale=false;
      if (pauseTarget!==null && typeof d.pause?.paused==='boolean') {
        const confirmed=d.pause.paused===pauseTarget;
        $('pause-error').textContent=confirmed ? '' : 'Skærmpausen blev ikke ændret. Du kan prøve igen.';
        if (confirmed && !pauseTarget) $('pause-message').value='';
        pauseTarget=null;
      }
      renderPause(d.pause);
    }
    computers=[...d.computere].sort((a,b)=>computerOrder.compare(a.navn,b.navn));
    computerAppNames=new Map((apps || []).map(app=>[app.id, app.navn]));
    renderComputers();
    $('updated-time').textContent = `Opdateret ${new Date().toLocaleTimeString('da-DK')}`;
  }
  function renderComputers() {
    const number=computers?.length || 0;
    const homeStatus=!computers ? 'Henter forbindelsesstatus …' : number
      ? computers.filter(c=>c.online).length+' af '+number+' har forbindelse'
      : 'Ingen elevcomputere har meldt sig endnu';
    $('home-computers').textContent=homeStatus;
    const search=$('computer-search').value.trim().toLocaleLowerCase('da-DK');
    const connection=$('computer-connection').value;
    const rows=(computers || []).filter(c=>(connection==='all' || c.online===(connection==='online'))
      && (c.navn || 'Computer').toLocaleLowerCase('da-DK').includes(search));
    const result=$('computer-result');
    const message=!number ? homeStatus : !rows.length ? 'Ingen computere matcher din søgning og det valgte filter.'
      : search || connection!=='all' ? 'Viser '+rows.length+' af '+number+' computere. '+homeStatus+'.'
      : homeStatus+'.';
    if (result.textContent!==message) result.textContent=message;
    $('computer-list').replaceChildren(...rows.map(computer=>{
      const row=el('li','','computer-row');
      const identity=el('div',''), state=el('div','','computer-state');
      identity.append(el('strong',computer.navn || 'Computer','computer-name'));
      if (computer.online && computer.visning) {
        const activity=computerAppNames.get(computer.visning);
        const description=computer.visning==='start' ? 'På startsiden' : activity ? 'I brug: '+activity : 'I et værksted';
        identity.append(el('p',description,'small muted'));
      }
      state.append(el('p',computer.online?'Har forbindelse':'Uden forbindelse','pill '+(computer.online?'ok':'off')));
      if (computer.online && !computer.bekraeftet) state.append(el('p','Afventer nye regler','small muted'));
      row.append(identity,state);
      return row;
    }));
  }
  function clockTime(timestamp) {
    if (!Number.isFinite(timestamp)) return '';
    const time=new Date(timestamp*1000);
    return Number.isFinite(time.getTime()) ? time.toLocaleTimeString('da-DK',{hour:'2-digit',minute:'2-digit'}) : '';
  }
  function renderLessonApps(apps) {
    const list=$('other-apps-list');
    const status=$('lesson-access-status');
    if (lessonChange && apps) {
      const current=apps.find(app=>app.id===lessonChange.id);
      status.textContent=current?.aaben===lessonChange.aaben
        ? lessonChange.name+(current.aaben?' er åbnet.':' er lukket.')
        : current ? 'Adgangen til '+lessonChange.name+' blev ikke ændret. Du kan prøve igen.'
        : lessonChange.name+' vises ikke længere på listen.';
      lessonChange=null;
    }
    const key=JSON.stringify(apps);
    const focused=list.contains(document.activeElement) ? document.activeElement.dataset.lessonApp : null;
    if (key!==lessonKey) {
      lessonKey=key;
      list.replaceChildren();
      const others=(apps || []).filter(app=>app.id!=='tegnprint');
      const ordered=[...others.filter(app=>app.type==='browser'),...others.filter(app=>app.type!=='browser')];
      for (const app of ordered) {
        const name=app.navn || app.id;
        const row=el('article','','lesson-access-row'), text=el('div','');
        const time=clockTime(app.lukket_indtil);
        const state=el('p','','lesson-state');
        state.id='lesson-state-'+app.id;
        state.append(el('span',app.aaben?'Åben':'Lukket','pill '+(app.aaben?'ok':'off')));
        if (app.aaben && app.i_brug>0) {
          const users=app.i_brug===1 ? '1 elevcomputer' : app.i_brug+' elevcomputere';
          state.append(' ',el('span','I brug på '+users,'small muted'));
        } else if (!app.aaben) {
          const description=app.type==='browser' ? 'Indtil en lærer åbner'
            : time ? 'Åbner automatisk kl. '+time : '';
          if (description) state.append(' ',el('span',description,'small muted'));
        }
        text.append(el('h3',name),state);
        if (app.klar===false) text.append(el('p','Afventer lokal installation','small muted'));
        const button=el('button',app.aaben?'Luk':'Åbn','btn');
        button.type='button';
        button.dataset.lessonApp=app.id;
        button.setAttribute('aria-label',button.textContent+' '+name);
        button.setAttribute('aria-describedby',state.id);
        button.addEventListener('click',()=>void changeApp(app));
        row.append(text,button);
        list.append(row);
      }
      if (!apps) list.append(el('p','Status for værksteder og internet er ikke tilgængelig.','small muted'));
      else if (!apps.length) list.append(el('p','Ingen værksteder er tilknyttet endnu.','small muted'));
    }
    const buttons=Array.from(list.querySelectorAll('button'));
    for (const button of buttons) button.setAttribute('aria-disabled',String(Boolean(lessonChange)));
    if (focused && document.activeElement===document.body) {
      const target=buttons.find(button=>button.dataset.lessonApp===focused);
      if (target) target.focus({preventScroll:true});
      else { $('pupil-access-heading').tabIndex=-1; $('pupil-access-heading').focus({preventScroll:true}); }
    }
  }
  async function changeApp(app) {
    if (!active || lessonChange) return;
    const name=app.navn || app.id;
    if (app.aaben && app.i_brug) {
      const users=app.i_brug===1 ? '1 elevcomputer bruger '+name : app.i_brug+' elevcomputere bruger '+name;
      if (!confirm(users+'. Eleverne sendes til startsiden og kan miste arbejde, som ikke er gemt. Luk alligevel?')) return;
    }
    const g=generation;
    lessonChange={id:app.id,aaben:!app.aaben,name,sending:true}; lessonRevision++;
    for (const button of $('other-apps-list').querySelectorAll('button')) button.setAttribute('aria-disabled','true');
    $('lesson-access-status').textContent='Sender ændringen for '+name+' …';
    try {
      await request('/api/laerer/app',{id:app.id,aaben:!app.aaben});
    } catch (e) {
      if (active && g===generation && e.status===401) {
        signedIn(false);
        $('status').textContent='Log ind igen for at fortsætte.';
        $('password').focus();
      }
    } finally {
      if (active && g===generation) {
        lessonChange.sending=false; lessonRevision++;
        $('lesson-access-status').textContent='Henter den aktuelle adgang til '+name+' …';
        await refresh(true);
      }
    }
  }
  async function changeTegnprint(mode) {
    if (tegnprintSaving || !tegnprintApp || !Object.hasOwn(tegnprintModes, mode) || mode === tegnprintMode) return;
    if (mode === 'lukket' && tegnprintApp.i_brug && !confirm('Elever bruger Tegn og print lige nu. Vil du lukke værkstedet?')) return;
    const g = generation;
    let confirmedMode = tegnprintMode;
    tegnprintSaving = true;
    tegnprintRevision++;
    $('tegnprint-error').textContent = '';
    renderTegnprint(tegnprintApp, confirmedMode);
    try {
      const receipt = await request('/api/laerer/tegnprint', {mode});
      if (!Object.hasOwn(tegnprintModes, receipt.mode)) throw new Error('Serveren svarede ikke som forventet.');
      confirmedMode = receipt.mode;
    } catch (e) {
      if (!active || g !== generation) return;
      if (e.status === 401) {
        signedIn(false);
        $('status').textContent = 'Log ind igen for at fortsætte.';
        $('password').focus();
      } else $('tegnprint-error').textContent = `Valget kunne ikke bekræftes. ${e.message}`;
    } finally {
      if (active && g === generation) {
        tegnprintSaving = false;
        tegnprintRevision++;
        renderTegnprint(tegnprintApp, confirmedMode);
        await refresh();
      }
    }
  }
  function renderPauseNotice(fresh) {
    const notice=$('home-pause-notice');
    if(!pause?.paused){
      if(notice.contains(document.activeElement))$('home-lesson-access').focus({preventScroll:true});
      notice.hidden=true;
      return;
    }
    const ends=clockTime(pause.until);
    const message=fresh ? 'Skærmpausen er aktiv.'+(ends?' Slutter automatisk kl. '+ends+'.':'')
      : 'Senest kendte status viste en aktiv skærmpause.';
    const summary=$('home-pause-summary');
    notice.hidden=false;
    if(summary.textContent!==message)summary.textContent=message;
  }
  function renderPause(state) {
    pause=typeof state?.paused==='boolean' ? state : null;
    const time=pause?.paused ? clockTime(pause.until) : '';
    const status=pauseSaving ? 'Ændrer skærmpausen …'
      : pauseStale ? 'Skærmpausens aktuelle status kunne ikke hentes.'+
        (pause?.paused?' Senest kendte status viste en aktiv skærmpause.':'')+' Vælg Hent pausens status.'
      : pauseTarget!==null || !pause ? 'Skærmpausens status afventer serverens svar.'
      : pause.paused ? 'Skærmpausen er aktiv.'+(time?' Slutter automatisk kl. '+time+'.':'')
      : 'Pauser alle elevskærme i op til en time.';
    if ($('pause-state').textContent!==status) $('pause-state').textContent=status;
    const options=$('pause-message-options');
    const messageHadFocus=options.contains(document.activeElement);
    options.hidden=!pause||pause.paused;
    if(options.hidden)options.open=false;
    $('pause-message').disabled=!pause || pauseSaving || pauseStale || pauseTarget!==null;
    const button=$('pause-toggle');
    button.disabled=!pause;
    button.setAttribute('aria-disabled',String(pauseSaving || pauseStale || pauseTarget!==null));
    button.textContent=pause?.paused ? 'Afslut skærmpause' : 'Start skærmpause';
    const readAgain=$('pause-read-again');
    const readAgainHadFocus=document.activeElement===readAgain;
    readAgain.hidden=!pauseStale;
    if(!button.disabled && ((messageHadFocus && options.hidden) || (readAgainHadFocus && readAgain.hidden))) {
      button.focus({preventScroll:true});
    }
    renderPauseNotice(!pauseStale && pauseTarget===null);
  }
  async function changePause() {
    if (!active || !pause || pauseSaving || pauseStale || pauseTarget!==null) return;
    const g=generation, paused=!pause.paused;
    pauseSaving=true; pauseRevision++;
    $('pause-error').textContent='';
    renderPause(pause);
    try {
      const receipt=await request('/api/laerer/pause',paused?{paused,message:$('pause-message').value,expires_in:3600}:{paused});
      if (!active || g!==generation) return;
      if (receipt.pause?.paused!==paused) throw Error('Serverens svar kunne ikke bekræftes.');
      pause=receipt.pause; pauseStale=false;
      if (!paused) $('pause-message').value='';
    } catch (e) {
      if (!active || g!==generation) return;
      if (e.status===401) {
        signedIn(false);
        $('status').textContent='Log ind igen for at fortsætte.';
        $('password').focus();
      } else {
        pauseTarget=paused;
        $('pause-error').textContent='Ændringen kunne ikke bekræftes. Panelet henter skærmpausens status igen.';
      }
    } finally {
      if (active && g===generation) {
        pauseSaving=false; pauseRevision++;
        renderPause(pause);
        await refresh();
      }
    }
  }
  function renderPrinterReviewNotice(checks) {
    const notice=$('print-review-notice'), list=$('print-review-notice-list'), more=$('print-review-notice-more');
    if (!checks.length && notice.contains(document.activeElement)) $('print-jobs-heading').focus();
    notice.hidden=!checks.length;
    const visible=checks.slice(0,3).map(({printer,label})=>{
      const item=el('li',''), name=el('strong',printer.name || 'Printer');
      item.append(name, ' · '+label);
      return item;
    });
    if (JSON.stringify(visible.map(item=>item.textContent))!==JSON.stringify([...list.children].map(item=>item.textContent))) {
      list.replaceChildren(...visible);
    }
    more.hidden=checks.length<=visible.length;
    if (!more.hidden) more.textContent=`Se alle ${checks.length} under Printerstatus.`;
  }
  function renderPrinters(data) {
    const summary=$('printer-summary');
    const focused=summary.querySelector('a:focus')?.href;
    const restoreFocus=()=>{
      if (!focused) return;
      const link=Array.from(summary.querySelectorAll('a')).find(a=>a.href===focused);
      if (link) {
        link.focus({preventScroll:true});
        if (link.getBoundingClientRect().top < document.querySelector('header.top').getBoundingClientRect().bottom) {
          link.scrollIntoView({block:'center'});
        }
      } else $('printer-status-heading').focus();
    };
    summary.replaceChildren();
    if (data?.sources?.printers !== 'ok' || !Array.isArray(data.inventory)) {
      renderPrinterReviewNotice([]);
      $('printer-count').textContent=''; summary.append(el('p','Printerstatus kunne ikke hentes. Vælg Printeropsætning for at kontrollere forbindelsen.','small muted')); restoreFocus(); return;
    }
    const names={ready:'Klar',bed:'Pladen skal kontrolleres',printing:'Printer',preparing:'Klargør',attention:'Kræver kontrol',disabled:'Deaktiveret',offline:'Uden forbindelse',unknown:'Ukendt'};
    const now=Date.now();
    const rows=data.inventory.filter(p=>p.adapter==='bambu' || p.kind==='3d_print').map(printer=>{
      const when=typeof printer.observed_at==='number' ? printer.observed_at*1000 : Date.parse(printer.observed_at);
      const age=now-when, fresh=Number.isFinite(when) && age>=-60000 && age<=120000;
      const label=Object.hasOwn(names,printer.status) ? names[printer.status] : 'Ukendt';
      return {printer,when,fresh,needsReview:fresh && ['attention','bed'].includes(printer.status),
        label:fresh ? label : 'Status ukendt eller forældet'};
    });
    renderPrinterReviewNotice(rows.filter(row=>row.needsReview));
    $('printer-count').textContent=rows.length ? (rows.length===1?'1 printer':rows.length+' printere') : '';
    if (!rows.length) { summary.append(el('p','Ingen printere er registreret.','small muted')); restoreFocus(); return; }
    for (const {printer:p,when,fresh,label,needsReview} of rows) {
      const card=el('article','','printer-row'), text=el('div','');
      text.append(el('h3',p.name || 'Printer'));
      text.append(el('p',label,needsReview?'small printer-status-urgent':'small muted'));
      if ((!fresh || p.status==='offline' || p.status==='unknown') && Number.isFinite(when)) text.append(el('p','Senest observeret '+new Date(when).toLocaleString('da-DK'),'small muted'));
      card.append(text);
      if (needsReview) {
        if (data.print_review_url && p.source_id) {
          const review=el('a','Kontrollér printeren','btn printer-review');
          review.href=data.print_review_url+'#printer-'+encodeURIComponent(p.source_id);
          review.setAttribute('aria-label','Kontrollér printeren '+(p.name || p.source_id));
          card.append(review);
        } else {
          text.append(el('p','Åbn printeren i Printværkstedets læreroversigt.','small muted'));
        }
      }
      summary.append(card);
    }
    restoreFocus();
  }
  function renderPrintQueueLink(url, message) {
    const link = $('print-queue-link');
    if (url) {
      link.href = url + '#teacher-queue';
    } else {
      if (document.activeElement === link) $('waiting-print-heading').focus();
      link.removeAttribute('href');
    }
    link.hidden = !url;
    const status = $('print-queue-link-status');
    const notice = url ? 'Brug Printværkstedets lærerkode.' : message;
    if (status.textContent !== notice) status.textContent = notice;
  }
  async function refreshPrinters(g) {
    const read=++printerReadSequence;
    let data;
    try { data = await request('/api/makerspace/state'); } catch { data = null; }
    if (!active || g !== generation || read !== printerReadSequence) return;
    renderPrintQueueLink(data?.print_review_url, data ? 'Printkøens adresse er ikke sat op. Kontakt den it-ansvarlige.'
      : 'Printværkstedets adresse kunne ikke hentes. Vælg Hent printstatus igen.');
    renderPrinters(data);
  }
  function printAccessError(message) {
    const error=$('print-blocks-error');
    error.textContent=message;
    error.hidden=!message;
  }
  function renderPrintAccess(data, computers, message='') {
    if (!Array.isArray(data.blocked)) throw Error('Listen kunne ikke læses.');
    const list=$('print-blocks-list');
    const focused=list.contains(document.activeElement) && document.activeElement.dataset.block;
    $('print-blocks-status').textContent=message || (data.blocked.length ? '' : 'Ingen elevcomputere er blokeret.');
    const rows=data.blocked.map(block => {
      const matches=computers.filter(computer=>computer.ip===block.computer);
      const name=matches.length===1 && matches[0].navn ? matches[0].navn : block.computer;
      const card=el('article','','printer-row'), text=el('div','');
      const until=clockTime(block.blocked_until);
      const open=el('button','Ophæv blokering','btn');
      open.type='button';
      open.dataset.block=block.id;
      open.setAttribute('aria-label','Ophæv blokering for '+name);
      open.addEventListener('click',()=>void unblockPrintAccess(block, name, computers));
      text.append(el('h3',name),el('p',until?'Blokeret indtil kl. '+until:'Blokeret','small muted'));
      card.append(text,open);
      return card;
    });
    list.replaceChildren(...rows);
    if (focused) {
      const next=list.querySelector(`[data-block="${CSS.escape(focused)}"]`);
      (next || $('print-blocks-heading')).focus({preventScroll:true});
    }
  }
  async function refreshPrintAccess(g, computerList) {
    if (opening) return;
    const revision=++accessRevision;
    try {
      const [data, computers]=await Promise.all([request(printAccessRoute), computerList]);
      if (active && g===generation && revision===accessRevision) {
        renderPrintAccess(data, computers);
        printAccessError('');
      }
    } catch {
      if (active && g===generation && revision===accessRevision) {
        $('print-blocks-status').textContent='';
        $('print-blocks-list').querySelectorAll('button').forEach(button=>button.disabled=true);
        printAccessError('Printblokeringer kunne ikke hentes. Vælg Hent ny status.');
      }
    }
  }
  async function unblockPrintAccess(block, name, computers) {
    if (opening || !active) return;
    const g=generation;
    opening=true;
    accessRevision++;
    $('print-blocks-status').textContent='Åbner printadgang for '+name+' …';
    $('print-blocks-list').querySelectorAll('button').forEach(button=>button.disabled=true);
    printAccessError('');
    try {
      const data=await request(printAccessRoute,{id:block.id});
      if (!active || g!==generation) return;
      const stillBlocked=data.blocked.some(row=>row.computer===block.computer);
      const message=stillBlocked
        ? name+' har en ny printblokering. Kontrollér listen igen.'
        : 'Printadgangen er åbnet for '+name+'.';
      renderPrintAccess(data, computers, message);
      $('print-blocks-heading').focus({preventScroll:true});
    } catch {
      if (active && g===generation) {
        $('print-blocks-status').textContent='';
        printAccessError('Ophævelsen kunne ikke bekræftes. Vælg Hent ny status, eller prøv igen.');
        const buttons=$('print-blocks-list').querySelectorAll('button');
        buttons.forEach(button=>button.disabled=false);
        Array.from(buttons).find(button=>button.dataset.block===block.id)?.focus({preventScroll:true});
      }
    } finally { if (g===generation) opening=false; }
  }
  async function refresh(afterChange=false) {
    if (!active) return;
    if (loading) { reread ||= afterChange; return; }
    loading=true;
    const g=generation, modeRevision=tegnprintRevision, lessonPauseRevision=pauseRevision, lessonAppRevision=lessonRevision;
    $('refresh').disabled=true;
    $('pause-read-again').setAttribute('aria-disabled','true');
    const overview=request('/api/laerer/oversigt');
    const computerList=overview.then(d=>Array.isArray(d.computere)?d.computere:[],()=>[]);
    void refreshPrintAccess(g, computerList);
    try { const [d] = await Promise.all([overview, refreshPrinters(g)]); if(active && g===generation) { render(d, modeRevision, lessonPauseRevision, lessonAppRevision); $('status').textContent=''; } }
    catch(e) { if(g===generation) { if(e.status===401) { signedIn(false); $('status').textContent='Log ind igen for at fortsætte.'; } else {
      $('status').textContent='Status kunne ikke hentes. De viste oplysninger kan være forældede.';
      if(!pauseSaving && lessonPauseRevision===pauseRevision){pauseStale=true;renderPause(pause);}
    } } }
    finally {
      loading=false; $('refresh').disabled=false;
      $('pause-read-again').setAttribute('aria-disabled','false');
      if (reread) { reread=false; void refresh(); }
    }
  }
  async function poll(g) { await refresh(); if(active && g===generation) timer=setTimeout(()=>poll(g),17000); }
  async function start() {
    try { const s=await request('/api/laerer/session'); if(s.logget_ind) signedIn(true); else if(!s.kode_valgt) { signedIn(false); $('login').hidden=true; if(s.lokal) { $('setup').hidden=false; $('status').textContent='Vælg lærerkode på serveren.'; } else $('status').textContent='Lærerkoden skal først vælges på serveren.'; } else signedIn(false); }
    catch (error) {
      const reconnect=window.ServerUpdate?.reconnectMessage(error);
      $('status').textContent=reconnect || 'Serveren svarer ikke. Genindlæs siden, og prøv igen.';
      if (reconnect) timer=setTimeout(start,3000);
    }
  }
  $('login-form').addEventListener('submit',async e=> { e.preventDefault(); const b=$('login-submit'); b.disabled=true; try { await request('/api/laerer/login',{kode:$('password').value}); $('password').value=''; $('error').textContent=''; await start(); } catch(err) { $('error').textContent=err.message; } finally { b.disabled=false; } });
  $('setup-form').addEventListener('submit',async e=> { e.preventDefault(); const b=e.target.querySelector('button'); b.disabled=true; try { await request('/api/laerer/opsaet',{kode:$('setup-code').value,kode_igen:$('setup-confirm').value}); $('setup-code').value=''; $('setup-confirm').value=''; $('error').textContent=''; await start(); } catch(err) { $('error').textContent=err.message; } finally { b.disabled=false; } });
  $('logout').addEventListener('click',async()=>{try { await request('/api/laerer/logout',{}); signedIn(false); } catch(e) { $('error').textContent='Kunne ikke logge ud. Prøv igen.'; }});
  $('pause-toggle').addEventListener('click',()=>void changePause());
  $('pause-read-again').addEventListener('click',()=>void refresh());
  for (const button of $('tegnprint-card').querySelectorAll('[data-tegnprint-mode]')) {
    button.addEventListener('click', () => void changeTegnprint(button.dataset.tegnprintMode));
  }
  $('computer-search').addEventListener('input',renderComputers);
  $('computer-connection').addEventListener('change',renderComputers);
  $('refresh').addEventListener('click',()=>void refresh());
  $('print-jobs-refresh').addEventListener('click',event=>void refreshPrintJobs(event));
  for (const retry of document.querySelectorAll('[data-tool-retry]')) {
    retry.addEventListener('click',()=>void loadPrinterTool(retry.closest('[data-printer-page]').dataset.printerPage));
  }
  window.addEventListener('pagehide',()=>{clearPrinterTools();window.WaitingPrintQueue?.reset();});
  window.addEventListener('pageshow',event=>{
    if (event.persisted) view();
  });
  $('help-toggle').addEventListener('click',()=>setHelp($('help').hidden));
  $('help').addEventListener('keydown',event=>{
    if(event.key!=='Escape')return;
    event.preventDefault();setHelp(false);$('help-toggle').focus();
  });
  $('help').addEventListener('click',event=>{
    const link=event.target.closest('a[href^="#"]');
    if(!link||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    setHelp(false);
    if(link.hash===location.hash){event.preventDefault();view(true);}
  });
  document.querySelector('.skip').addEventListener('click', event => {
    event.preventDefault();
    $('main').focus();
  });
  $('panel').addEventListener('click',event=>{
    const link=event.target.closest('[data-view=forside] a[href^="#"], [data-view=vedligehold] a[href^="#"], #computer-enrollment-link, #print-review-notice-link, #app-go-computers, #app-go-bind');
    if (link && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      returnLinks.set(location.hash,{to:link.hash,link});
    }
  });
  $('menu-toggle').addEventListener('click',()=>{
    mobileMenuOpen=!mobileMenuOpen;syncMenu();
  });
  $('section-navigation').addEventListener('keydown',event=>{
    if(event.key==='Escape' && compactMenu.matches && mobileMenuOpen){
      event.preventDefault();mobileMenuOpen=false;syncMenu();$('menu-toggle').focus();
    }
  });
  $('nav').addEventListener('click',event=>{
    const link=event.target.closest('a[data-v]');
    if(compactMenu.matches && link?.hash===location.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey){
      mobileMenuOpen=false;syncMenu();view(true);
    }
  });
  compactMenu.addEventListener('change',()=>{
    const toggleHadFocus=document.activeElement===$('menu-toggle');
    mobileMenuOpen=compactMenu.matches && $('nav').contains(document.activeElement);
    syncMenu();
    if(active && toggleHadFocus && !compactMenu.matches)$('nav').querySelector('[aria-current="page"]')?.focus();
  });
  window.addEventListener('hashchange',event=>{
    mobileMenuOpen=false;syncMenu();
    if(!$('help').hidden)setHelp(false);
    const previous=returnLinks.get(location.hash);
    const returning=previous && new URL(event.oldURL).hash===previous.to;
    view(!returning);
    if (active && returning) {
      const link=previous.link.id?$(previous.link.id):previous.link;
      if(link?.getClientRects().length)link.focus();
      else view(true);
    }
  });
  $('printer-summary').replaceChildren(el('p','Henter printerstatus …','small muted'));
  void start();
})();

// Opened from the laser computer's start page (#forside=<port>): show a way back,
// so the laser station, 3D print and administration feel like one entrance.
(() => {
  'use strict';
  try {
    const opened = /^#forside=(\d{2,5})$/.exec(location.hash);
    if (opened) {
      sessionStorage.setItem('makervaerkstedet-forside', opened[1]);
      history.replaceState(null, '', location.pathname + location.search);
    }
    const port = sessionStorage.getItem('makervaerkstedet-forside') || '';
    if (!/^\d{2,5}$/.test(port)) return;
    const back = document.getElementById('forside-retur');
    // Only this computer's own start page can be the target.
    back.href = `http://127.0.0.1:${port}/makervaerkstedet.html#administration`;
    back.hidden = false;
  } catch { /* without session storage the button is simply not shown */ }
})();

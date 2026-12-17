/* Teacher panel using the currently deployed teacher and update APIs. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let active = false, generation = 0, timer, loading = false, reread = false;
  // The three independent status readers can finish in any order. The notice
  // has no order buttons and never initiates a search or installation.
  window.UpdateNotice = (() => {
    const dialog=$('update-notice'), open=$('update-notice-open'), later=$('update-notice-later');
    const home=document.querySelector('[data-view="forside"]');
    const groups=['server','computers','apps'];
    const releases=new Map();
    const storage='makervaerkstedet.update-notice.v1';
    const seen=new Set();
    let prompt;
    try {
      const saved=JSON.parse(sessionStorage.getItem(storage));
      if(Array.isArray(saved)) for(const key of saved.slice(-128)) if(typeof key==='string') seen.add(key);
    } catch { /* The page can remember a dismissal without browser storage. */ }
    const onHome=()=>active && !home.hidden && !$('panel').hidden;
    function remember(){
      for(const [group,labels] of releases) for(const label of labels) seen.add(group+'/'+label);
      try { sessionStorage.setItem(storage,JSON.stringify([...seen].slice(-128))); } catch { /* memory only */ }
    }
    function show(){
      if(!onHome() || !releases.size || document.querySelector('dialog[open]')) return;
      dialog.showModal();
      dialog.scrollTop=0;
      const target=dialog.scrollHeight>dialog.clientHeight ? $('update-notice-title') : later;
      target.focus({preventScroll:true});
    }
    function dismiss(){
      remember();
      dialog.close();
      if(onHome() && !open.hidden) open.focus({preventScroll:true});
    }
    function sync(){
      clearTimeout(prompt);
      open.hidden=!releases.size;
      if(!onHome() || !releases.size){
        if(dialog.open) dialog.close();
        return;
      }
      if(dialog.open){
        if(document.activeElement?.closest('li[hidden]')) later.focus();
        return;
      }
      const fresh=[...releases].some(([group,labels])=>labels.some(label=>!seen.has(group+'/'+label)));
      if(!fresh) return;
      // Combine replies without interrupting an action in another part of the panel.
      prompt=setTimeout(()=>{
        const focus=document.activeElement;
        if(document.hidden || !$('help').hidden || focus?.closest('a,button,input,textarea,select,summary')) return;
        show();
      },250);
    }
    function set(group,labels){
      if(!groups.includes(group)) return;
      const values=active ? [...new Set(labels)].sort() : [];
      if(JSON.stringify(values)===JSON.stringify(releases.get(group)||[])) return;
      if(values.length) releases.set(group,values); else releases.delete(group);
      const summary=$('update-notice-'+group);
      summary.closest('li').hidden=!values.length;
      summary.textContent=values.slice(0,3).join(', ')+(values.length>3?' og '+(values.length-3)+' flere':'');
      const server=releases.has('server'), pupils=releases.has('computers') || releases.has('apps');
      $('update-notice-title').textContent=[...releases.values()].flat().length===1?'Der er en ny opdatering':'Der er nye opdateringer';
      $('update-notice-warning').textContent=[
        server?'Når serverprogrammet genstarter, kan eleverne kortvarigt ikke sende nye print eller laseropgaver.':'',
        pupils?'Arbejdet på elevcomputerne kan blive afbrudt. Bed eleverne gemme først.':''
      ].filter(Boolean).join(' ');
      sync();
    }
    open.addEventListener('click',show);
    later.addEventListener('click',dismiss);
    dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
    dialog.addEventListener('click',event=>{
      if(event.target.closest('a') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) dismiss();
    });
    document.addEventListener('visibilitychange',sync);
    return {set,sync,reset(){for(const group of groups)set(group,[]);sync();}};
  })();
  let computers=null, computerAppNames=new Map();
  const computerOrder=new Intl.Collator('da-DK',{numeric:true});
  let lessonChange=null, lessonReceipt=null, lessonRevision=0, lessonKey;
  const returnLinks=new Map();
  let mobileMenuOpen=false;
  const fromPlates = new URLSearchParams(location.search).get('fra') === 'plader';
  const compactMenu=matchMedia('(max-width: 820px)');
  let pause=null, pauseSaving=false, pauseStale=false, pauseTarget=null, pauseRevision=0;
  let accessRevision = 0, opening = false, printerReadSequence = 0;
  const workshopTools = {
    printeropsaetning: {fragment:'makerspace-printer-setup', content:'printer-form',
      label:'printeropsætningen', view:window.MakerspacePrinters},
    printopgaver: {fragment:'makerspace-print-tasks', content:'print-workflow-jobs',
      label:'printopgaverne', view:window.MakerspacePrintWorkflows},
    laserstationer: {fragment:'makerspace-laser-tasks', content:'laser-stations',
      label:'laserstationerne', view:window.MakerspaceLasers},
    arbejdsgange: {fragment:'makerspace-manual', content:'workflow-steps',
      label:'arbejdsgangene', view:window.MakerspaceTasks},
  };
  const mountedTools=new Map();
  const taskRoutes = new Set(['arbejdsgange','manuelle-opgaver','stationer']);
  const bookmarks = new Map([
    ['teacher-queue','printopgaver'], ['printers-title','printeropsaetning'],
    ['print-workflows-title','printopgaver'], ['lasers-title','laserstationer'], ['laseropgaver','laser'],
    ['jobs-title','manuelle-opgaver'], ['maskinopsaetning','stationer'],
    ['setup-heading','stationer'], ['machines-title','stationer'], ['workflows-title','arbejdsgange'],
    ['observed-title','stationer'], ['teknik','serveropdatering'], ['server-update-card','serveropdatering'],
    ['server-update-title','serveropdatering']
  ]);
  let currentRoute = '', showsPrinterStatus = false;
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
  function clearWorkshopTools() {
    for (const {controller,api,content} of mountedTools.values()) {
      controller.abort(); api?.stop(); content.replaceChildren();
    }
    mountedTools.clear();
  }
  async function loadWorkshopTool(route,moveFocus=false) {
    if (!active||!Object.hasOwn(workshopTools,route)) return;
    const existing = mountedTools.get(route);
    if(existing) {
      if(route==='arbejdsgange') existing.api?.show(currentRoute,moveFocus);
      if(route==='laserstationer'||route==='printopgaver') await existing.api?.refresh();
      return;
    }
    const tool=workshopTools[route], controller=new AbortController();
    const section=document.querySelector(`[data-workshop="${route}"]`);
    const status=section.querySelector('[data-tool-status]'), retry=section.querySelector('[data-tool-retry]');
    const content=section.querySelector('[data-workshop-tool]');
    const instance={controller,content,api:null};
    mountedTools.set(route,instance);
    const timeout=setTimeout(()=>controller.abort(),8000);
    const retryHadFocus=document.activeElement===retry;
    const restoreRetryFocus=()=>retryHadFocus&&!section.closest('[hidden]')&&document.activeElement===document.body;
    status.textContent=`Henter ${tool.label} …`; retry.hidden=true;
    try {
      const response=await fetch('/panel-vaerktoejer',{signal:controller.signal,credentials:'same-origin',redirect:'error'});
      if (!response.ok) throw new Error('Maskinsiden kunne ikke hentes.');
      const page=new DOMParser().parseFromString(await response.text(),'text/html');
      if (mountedTools.get(route)!==instance) return;
      const fragment=page.getElementById(tool.fragment)?.content?.firstElementChild;
      if (!fragment?.querySelector('#'+tool.content)) throw new Error('Værktøjet mangler.');
      for (const button of fragment.querySelectorAll('button')) {
        button.classList.add('btn');
        if (button.classList.contains('primaer')) button.classList.add('primary');
      }
      content.replaceChildren(fragment);
      instance.api=tool.view.mount(fragment,()=>{
        signedIn(false); $('status').textContent=`Log ind igen for at se ${tool.label}.`; $('password').focus();
      });
      status.textContent='';
      if(route==='arbejdsgange' && taskRoutes.has(currentRoute)) {
        const heading=section.closest('.view').querySelector('h1');
        instance.api.show(currentRoute, restoreRetryFocus() || moveFocus && document.activeElement===heading);
      } else if (restoreRetryFocus()) section.querySelector('h2')?.focus();
    } catch {
      if (mountedTools.get(route)!==instance) return;
      mountedTools.delete(route); content.replaceChildren();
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
      const tool=mountedTools.get('printopgaver');
      await Promise.all([window.WaitingPrintQueue?.refresh(), refreshPrinters(generation),
        tool?.api?.refresh() ?? loadWorkshopTool('printopgaver')]);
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
  // Keep the technical readout beside the server update, away from daily tasks.
  let factsRead = 0;
  function resetServerFacts() {
    factsRead++;
    $('server-details').open=false;
    $('server-facts').replaceChildren();
    $('server-certificate-warning').hidden=true;
    $('server-certificate-warning').textContent='';
    $('refresh-server-facts').disabled=false;
  }
  async function serverFacts() {
    const id=++factsRead, epoch=generation;
    const root=$('server-facts'), warning=$('server-certificate-warning'), retry=$('refresh-server-facts');
    const focused=document.activeElement===retry;
    retry.disabled=true;
    root.setAttribute('aria-busy','true');
    const row=(title,value)=>{
      const item=el('div','');
      item.append(el('dt',title),el('dd',value || 'Ukendt'));
      root.append(item);
    };
    const labels={valid:'Gyldigt',expiring_365_days:'Udløber inden for et år',
      expiring_30_days:'Udløber inden 30 dage',expired:'Udløbet',not_yet_valid:'Ikke gyldigt endnu'};
    try {
      const data=await request('/api/laerer/system');
      if(!active || id!==factsRead || epoch!==generation)return;
      root.replaceChildren();
      row('Serverversion',data.server?.release_id);
      row('Forventet elevversion',data.server?.expected_client_release);
      const notes=[];
      const caInvalid=['expired','not_yet_valid'].includes(data.tls?.ca?.status);
      for (const [field,title] of [['certificate','Servercertifikat'],['ca','Skolens lokale CA']]) {
        const cert=data.tls?.[field] || {};
        const date=typeof cert.not_after==='string' && new Date(cert.not_after);
        const expires=date && Number.isFinite(date.getTime()) ? date.toLocaleDateString('da-DK') : '';
        const status=Object.hasOwn(labels,cert.status)?labels[cert.status]:'Status ukendt';
        row(title,[status,expires].filter(Boolean).join(' · '));
        const invalid=['expired','not_yet_valid'].includes(cert.status);
        if(field==='ca' && (invalid || ['expiring_30_days','expiring_365_days'].includes(cert.status))){
          notes.push(invalid ? 'Bed skolens it-ansvarlige kontrollere det lokale CA-certifikat og serverens ur.' :
            'Skolens lokale CA udløber' + (expires ? ' den '+expires : ' snart') + '. Aftal fornyelse med skolens it-ansvarlige.');
        }else if(field==='certificate' && !caInvalid && (invalid || cert.status==='expiring_30_days')) {
          notes.push(cert.status==='not_yet_valid' ? 'Kontrollér serverens ur og servercertifikatet.' :
            'Forny servercertifikatet via punkt 12 i skoleadministrationen på serveren.');
        }
      }
      warning.textContent=notes.join(' ');
      warning.hidden=!notes.length;
    } catch(error) {
      if(!active || id!==factsRead || epoch!==generation)return;
      if(error.status===401){
        signedIn(false);
        $('status').textContent='Log ind igen for at se serverstatus.';
        $('password').focus();
        return;
      }
      root.replaceChildren();
      warning.hidden=true;
      warning.textContent='';
      row('Status','Oplysningerne kunne ikke hentes. Prøv igen.');
    } finally {
      if(id===factsRead) {
        root.removeAttribute('aria-busy');
        retry.disabled=false;
        if(focused && document.activeElement===document.body && currentRoute==='serveropdatering')retry.focus();
      }
    }
  }
  $('refresh-server-facts').addEventListener('click',serverFacts);
  function view(moveFocus = false) {
    const hash = location.hash.slice(1) ||
      (new URLSearchParams(location.search).get('vis') === 'printopgaver' ? 'printopgaver' : '');
    const review = /^printer-([A-Za-z0-9][A-Za-z0-9_-]{0,79})$/.exec(hash);
    // Keep bookmarks from when updates lived under Teknik.
    const direct=hash==='printadgang' ? {view:'printere',heading:'print-blocks-heading'}
      : hash==='skaermpause' ? {view:'apps',heading:'pause-heading'} : null;
    const route = review ? 'kontrol' : direct?.view ?? bookmarks.get(hash) ?? hash;
    currentRoute=route;
    if (route==='apps' && pause?.paused) schedulePoll(generation);
    const isManual=taskRoutes.has(route);
    const isLaser=route==='laser' || route==='laserstationer';
    if (!isManual) mountedTools.get('arbejdsgange')?.api?.pause();
    for(const page of document.querySelectorAll('[data-laser-page]')) page.hidden=page.dataset.laserPage!==route;
    for(const link of document.querySelectorAll('[data-laser-link], [data-task-link]')){
      if((link.dataset.laserLink || link.dataset.taskLink)===route) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    const computerPages = Array.from(document.querySelectorAll('[data-computer-page]'));
    const computerPage = computerPages.find(node=>node.dataset.computerPage===route);
    const printerPages = Array.from(document.querySelectorAll('[data-printer-page]'));
    const printerPage = printerPages.find(node=>node.dataset.printerPage===route && (route!=='kontrol'||review));
    const printerTab = review ? 'printere' : route === 'printfejl' ? 'printopgaver' : printerPage?.dataset.printerPage;
    const views = Array.from(document.querySelectorAll('[data-view]'));
    const selected = isManual ? 'arbejdsgange' : isLaser ? 'laser' : computerPage ? 'computere' : printerPage ? 'printere' : views.some(node => node.dataset.view === route) ? route : 'forside';
    showsPrinterStatus = selected === 'forside' || route === 'printere' || route === 'printopgaver';
    $('app-shell').classList.toggle('overview-home',selected==='forside');
    syncMenu();
    $('refresh').hidden = !active || ['forside','vedligehold','serveropdatering'].includes(selected) || Boolean(computerPage&&route!=='computere') || Object.hasOwn(workshopTools,route)
      || (printerPage && route !== 'printere') || isLaser || isManual;
    for (const node of views) node.hidden = node.dataset.view !== selected;
    window.UpdateNotice.sync();
    for (const page of computerPages) page.hidden = page !== computerPage;
    for (const page of printerPages) page.hidden = page !== printerPage;
    for (const link of document.querySelectorAll('[data-computer-link]')) {
      if (link.dataset.computerLink===computerPage?.dataset.computerPage) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    for (const link of document.querySelectorAll('[data-printer-link]')) {
      if (link.dataset.printerLink===printerTab) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    const navSection=['serveropdatering','skoleprofil','arbejdsgange'].includes(selected)?'vedligehold':selected;
    for (const link of document.querySelectorAll('#nav [data-v]')) {
      if (link.dataset.v === navSection) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    const currentLink=$('nav').querySelector('[aria-current="page"]');
    $('menu-section').textContent=currentLink?.textContent.trim() || 'Forside';
    if (active && moveFocus && hash !== 'main') {
      const current = views.find(node => !node.hidden);
      const laserTitle = isLaser && current.querySelector('[data-laser-page]:not([hidden]) h2');
      const heading = direct ? $(direct.heading) : laserTitle ||
        printerPage?.querySelector('h2') || computerPage?.querySelector('h2') || current.querySelector('h1,h2');
      if (heading) { heading.tabIndex = -1; heading.focus(); }
    }
    if (active&&route==='serveropdatering') void serverFacts();
    if (active&&route==='printopgaver') void window.WaitingPrintQueue?.refresh();
    if (active) window.PanelTools?.open(printerPage || selected === 'laser' ? route : '', review?.[1], () => {
      signedIn(false);
      $('status').textContent = 'Log ind igen for at fortsætte.';
      $('password').focus();
    });
    void loadWorkshopTool(isManual?'arbejdsgange':route,moveFocus);
  }
  function signedIn(on) {
    // Submitting disables the login button, which can move focus to the body.
    const leavingLogin = on && (!$('login').hidden || !$('setup').hidden || Boolean(location.hash));
    active = on; generation++; clearTimeout(timer); if (!on) {window.UpdateAdmin.stop(); window.AppAdmin.stop(); window.SchoolProfile.stop();}
    if (!on) window.UpdateNotice.reset();
    $('plade-retur').hidden = !fromPlates;
    $('plade-retur').textContent = on ? 'Log ud og gå til plader' : '← Til printplader';
    if (fromPlates) $('forside-retur').hidden = true;
    $('help-login-tip').hidden=on;
    $('help-tasks').hidden=!on;
    setHelp(false);
    if (!on) {
      currentRoute='';
      resetServerFacts();
      clearWorkshopTools();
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
      window.PanelTools?.stop();
      $('printer-summary').replaceChildren(el('p','Henter printerstatus …','small muted'));
      $('printer-count').textContent='';
      $('home-printer-status').hidden=true;
      $('print-source-warning').hidden=true;
      renderPrinterReviewNotice([]);
      computers=null; computerAppNames.clear();
      $('computer-search').value=''; $('computer-connection').value='all';
      renderComputers();
      $('print-blocks-list').replaceChildren();
      $('print-blocks-status').textContent='Henter elevernes printadgang …';
      printAccessError('');
      renderLocalTeacherPanels({});
      window.SchoolShell?.reset();
    }
    $('panel').hidden = !on; $('login').hidden = on; $('setup').hidden = true; $('logout').hidden = !on; $('refresh').hidden = !on; syncMenu();
    $('app-shell').classList.toggle('signed-in',on); $('status').textContent = on ? '' : 'Log ind for at administrere værkstedet.';
    if (on) { view(leavingLogin); window.UpdateAdmin.start(); window.AppAdmin.start(); window.SchoolProfile.start(); void poll(generation); void showLocalTeacherPanels(generation); }
  }
  function renderLocalTeacherPanels({laser}) {
    const item=$('local-teacher-laser'), link=item.querySelector('a');
    item.hidden=typeof laser!=='string'||!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/?$/.test(laser);
    if(item.hidden) link.removeAttribute('href');
    else link.href=laser;
  }
  async function showLocalTeacherPanels(epoch) {
    try {
      const links=await request('/api/laerer/lokale-paneler');
      if(active&&epoch===generation)renderLocalTeacherPanels(links);
    } catch { /* The integrated panel remains available if a local link cannot be loaded. */ }
  }
  window.ServerUpdate?.onAuthFailure(reason=>{
    signedIn(false);
    $('status').textContent=reason==='restart' ? 'Log ind igen for at kontrollere serveren.' :
      'Log ind igen for at se serveropdateringens resultat.';
    $('password').focus();
  });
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
    computers=[...d.computere].sort((a,b)=>computerOrder.compare(a.navn,b.navn));
    const apps = Array.isArray(d.apps) ? d.apps : null;
    if (!tegnprintSaving && modeRevision === tegnprintRevision) renderTegnprint(apps?.find(app => app.id === 'tegnprint') || null, d.tegnprint_mode);
    if (!lessonChange?.sending && lessonAppRevision===lessonRevision) renderLessonApps(apps);
    if (!pauseSaving && lessonPauseRevision===pauseRevision) {
      pauseStale=false;
      if (pauseTarget!==null && typeof d.pause?.paused==='boolean') {
        const confirmed=d.pause.paused===pauseTarget;
        $('pause-error').textContent=confirmed ? '' : 'Skærmpausen blev ikke ændret. Du kan prøve igen.';
        if (confirmed) $('pause-message').value='';
        pauseTarget=null;
      }
      if (pause?.paused && d.pause?.paused===false) $('pause-message').value='';
      renderPause(d.pause);
    }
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
  function localReadiness(app, expanded) {
    const data=app.lokal_status;
    if (!app.aaben || !Number.isInteger(data?.online) || data.online<1 ||
        !Number.isInteger(data.klar) || data.klar<0 || data.klar>data.online) return null;
    const groups=[
      [data.ikke_klar,'Værksted ikke klar'],
      [data.afventer,'Afventer nye regler'],
      [data.ukendt,'Mangler svar fra værkstedet']
    ];
    if (!groups.every(([names])=>Array.isArray(names) && names.every(name=>typeof name==='string')) ||
        groups.reduce((count,[names])=>count+names.length,data.klar)!==data.online) return null;
    const label=data.klar+' af '+data.online+' klar';
    if (data.klar===data.online) return el('span',label,'lesson-ready small muted');
    const details=el('details','','lesson-ready small');
    const summary=el('summary',label);
    summary.dataset.readiness=app.id;
    summary.setAttribute('aria-label',label+' · '+app.navn);
    details.open=expanded.has(app.id);
    details.append(summary);
    for (const [names,text] of groups) {
      if (names.length) details.append(el('p',text+' – '+[...names].sort(computerOrder.compare).join(', ')));
    }
    return details;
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
      lessonReceipt={id:lessonChange.id, open:current?.aaben};
      lessonChange=null;
    } else if (lessonReceipt && (!apps || apps.find(app=>app.id===lessonReceipt.id)?.aaben!==lessonReceipt.open)) {
      // Another teacher or an automatic reopening superseded this receipt.
      status.textContent='';
      lessonReceipt=null;
    }
    const key=JSON.stringify(apps);
    const focused=list.contains(document.activeElement) ? document.activeElement.dataset.lessonApp : null;
    const summaryId=list.contains(document.activeElement) ? document.activeElement.dataset.readiness : null;
    const headingId=list.contains(document.activeElement) ? document.activeElement.dataset.lessonHeading : null;
    if (key!==lessonKey) {
      const expanded=new Set(Array.from(list.querySelectorAll('details[open] [data-readiness]'),s=>s.dataset.readiness));
      lessonKey=key;
      list.replaceChildren();
      const others=(apps || []).filter(app=>app.id!=='tegnprint');
      const ordered=[...others.filter(app=>app.type==='browser'),...others.filter(app=>app.type!=='browser')];
      for (const app of ordered) {
        const name=app.navn || app.id;
        const row=el('article','','lesson-access-row'), text=el('div','');
        const time=clockTime(app.lukket_indtil);
        const state=el('div','','lesson-state');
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
        const heading=el('h3',name);
        heading.tabIndex=-1;
        heading.dataset.lessonHeading=app.id;
        const readiness=localReadiness(app,expanded);
        if (readiness) state.append(readiness);
        text.append(heading,state);
        if (!readiness && app.klar===false) text.append(el('p','Afventer lokal installation','small muted'));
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
    if (headingId && document.activeElement===document.body) {
      const current=Array.from(list.querySelectorAll('h3')).find(h=>h.dataset.lessonHeading===headingId);
      (current || $('pupil-access-heading')).focus({preventScroll:true});
    }
    if (summaryId && document.activeElement===document.body) {
      const toggle=Array.from(list.querySelectorAll('summary')).find(s=>s.dataset.readiness===summaryId);
      const heading=buttons.find(b=>b.dataset.lessonApp===summaryId)?.closest('article').querySelector('h3');
      (toggle || heading || $('pupil-access-heading')).focus({preventScroll:true});
    }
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
    lessonReceipt=null;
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
  function renderPauseScreens() {
    const details=$('pause-screens'), summary=$('pause-screens-toggle');
    const fresh=pause?.paused && !pauseStale && !pauseSaving && pauseTarget===null;
    const listed=fresh && computers ? computers : [];
    const online=listed.filter(c=>c.online===true);
    const offline=listed.filter(c=>c.online!==true).map(c=>c.navn);
    const waiting=online.filter(c=>!Number.isInteger(pause.version)
      || c.pause_ack?.version!==pause.version || c.pause_ack?.shown!==true).map(c=>c.navn);
    const count=online.length-waiting.length;
    const status=!fresh || !computers ? '' : !online.length ? 'Ingen elevcomputere er online.'
      : online.length===1 ? (count ? 'Den tilsluttede skærm har bekræftet pausen.' : 'Afventer svar fra den tilsluttede skærm.')
      : count+' af '+online.length+' tilsluttede skærme har bekræftet pausen.';
    const hadFocus=details.contains(document.activeElement);
    const labels=[];
    if(waiting.length)labels.push(waiting.length+' uden bekræftelse');
    if(offline.length)labels.push(offline.length+' offline');
    details.hidden=!labels.length;
    if(details.hidden)details.open=false;
    const label=labels.length?'Se '+labels.join(' og '):'';
    if(summary.textContent!==label)summary.textContent=label;
    for(const [id,title,names] of [['pause-waiting','Afventer svar',waiting],['pause-offline','Offline',offline]]) {
      const field=$(id), text=names.length?title+' – '+names.join(', '):'';
      if(field.textContent!==text)field.textContent=text;
      field.hidden=!names.length;
    }
    if(details.hidden && hadFocus && active) {
      const target=$('pause-toggle').disabled ? $('pause-heading') : $('pause-toggle');
      target.focus({preventScroll:true});
    }
    return status;
  }
  function renderPause(state) {
    pause=typeof state?.paused==='boolean' ? state : null;
    const time=pause?.paused ? clockTime(pause.until) : '';
    const screens=renderPauseScreens();
    const status=pauseSaving ? 'Ændrer skærmpausen …'
      : pauseStale ? 'Skærmpausens aktuelle status kunne ikke hentes.'+
        (pause?.paused?' Senest kendte status viste en aktiv skærmpause.':'')+' Vælg Hent pausens status.'
      : pauseTarget!==null || !pause ? 'Skærmpausens status afventer serverens svar.'
      : pause.paused ? 'Skærmpausen er aktiv.'+(time?' Slutter automatisk kl. '+time+'.':'')+(screens?' '+screens:'')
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
      $('pause-message').value='';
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
        schedulePoll(g);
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
    const warning = $('print-source-warning');
    const home = $('home-printer-status');
    home.hidden = true;
    warning.hidden = true;
    if (data?.sources?.printers !== 'ok' || !Array.isArray(data.inventory)) {
      renderPrinterReviewNotice([]);
      warning.textContent = 'Printerstatus mangler. Vælg Hent printstatus for at prøve igen.';
      warning.hidden = false;
      $('printer-count').textContent='';
      summary.append(el('p','Printerstatus kunne ikke hentes. Vælg Hent ny status for at prøve igen.','small muted'));
      restoreFocus();
      return;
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
    const checks=rows.filter(row=>row.needsReview);
    renderPrinterReviewNotice(checks);
    home.hidden = !checks.length;
    home.textContent = checks.length === 1 ? '1 printer kræver kontrol' : checks.length + ' printere kræver kontrol';
    $('printer-count').textContent=rows.length ? (rows.length===1?'1 printer':rows.length+' printere') : '';
    if (!rows.length) { summary.append(el('p','Ingen printere er registreret.','small muted')); restoreFocus(); return; }
    for (const {printer:p,when,fresh,label,needsReview} of rows) {
      const card=el('article','','printer-row'), text=el('div','');
      text.append(el('h3',p.name || 'Printer'));
      text.append(el('p',label,needsReview?'small printer-status-urgent':'small muted'));
      if ((!fresh || p.status==='offline' || p.status==='unknown') && Number.isFinite(when)) text.append(el('p','Senest observeret '+new Date(when).toLocaleString('da-DK'),'small muted'));
      card.append(text);
      if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(p.source_id || '')) {
        const label = needsReview ? 'Kontrollér printeren' : 'Vis printer';
        const review = el('a', label, 'btn printer-review' + (needsReview ? ' primary' : ''));
        review.href = '#printer-' + p.source_id;
        review.setAttribute('aria-label', label + ' ' + (p.name || p.source_id));
        card.append(review);
      }
      summary.append(card);
    }
    restoreFocus();
  }
  async function refreshPrinters(g) {
    const read=++printerReadSequence;
    let data;
    try { data = await request('/api/makerspace/printer-status'); }
    catch (error) {
      if (error.status===401 && g===generation && active) {
        signedIn(false);
        $('status').textContent='Log ind igen for at se printerstatus.';
        $('password').focus();
        return;
      }
      data = null;
    }
    if (!active || g !== generation || read !== printerReadSequence) return;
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
    const refreshFocused=document.activeElement===$('refresh');
    $('refresh').disabled=true;
    $('pause-read-again').setAttribute('aria-disabled','true');
    const overview=request('/api/laerer/oversigt');
    const computerList=overview.then(d=>Array.isArray(d.computere)?d.computere:[],()=>[]);
    if (currentRoute==='printere') void refreshPrintAccess(g, computerList);
    try { const [d] = await Promise.all([overview, showsPrinterStatus && refreshPrinters(g)]); if(active && g===generation) { render(d, modeRevision, lessonPauseRevision, lessonAppRevision); $('status').textContent=''; } }
    catch(e) { if(g===generation) { if(e.status===401) { signedIn(false); $('status').textContent='Log ind igen for at fortsætte.'; $('password').focus(); } else {
      $('status').textContent='Status kunne ikke hentes. De viste oplysninger kan være forældede.';
      for (const item of $('other-apps-list').querySelectorAll('.lesson-ready')) {
        if (item.contains(document.activeElement)) item.closest('article').querySelector('h3').focus({preventScroll:true});
        item.hidden=true;
      }
      lessonKey=undefined;
      if(!pauseSaving && lessonPauseRevision===pauseRevision){pauseStale=true;renderPause(pause);}
    } } }
    finally {
      loading=false; $('refresh').disabled=false;
      if (refreshFocused && active && g===generation && document.activeElement===document.body) {
        $('refresh').focus({preventScroll:true});
      }
      $('pause-read-again').setAttribute('aria-disabled','false');
      if (reread) { reread=false; void refresh(); }
    }
  }
  function schedulePoll(g) {
    if(!active || g!==generation)return;
    clearTimeout(timer);
    timer=setTimeout(()=>poll(g),currentRoute==='apps' ? (pause?.paused ? 4000 : 7000) : 17000);
  }
  async function poll(g) { await refresh(); schedulePoll(g); }
  let checkingSession = false;
  async function start() {
    if (checkingSession) return;
    checkingSession = true;
    const retry = $('session-retry');
    const restore = document.activeElement === retry;
    retry.disabled = true;
    try {
      const session = await request('/api/laerer/session');
      if (typeof session.logget_ind !== 'boolean') throw new Error('Ugyldig loginstatus');
      retry.hidden = true;
      $('error').textContent = '';
      if (session.logget_ind) {
        signedIn(true);
      } else {
        signedIn(false);
        if (!session.kode_valgt) {
          $('login').hidden = true;
          if (session.lokal) {
            $('setup').hidden = false;
            $('status').textContent = 'Vælg lærerkode på serveren.';
            if (restore) $('setup-code').focus();
          } else $('status').textContent = 'Lærerkoden skal først vælges på serveren.';
        } else if (restore) $('password').focus();
      }
    } catch (error) {
      const reconnect = window.ServerUpdate?.reconnectMessage(error);
      $('status').textContent = reconnect || 'Forbindelsen til lærerpanelet kunne ikke oprettes.';
      retry.hidden = Boolean(reconnect);
      if (reconnect) timer = setTimeout(start, 3000);
      else if (!error.status && error.name !== 'AbortError') console.error('Lærerpanel', error.message);
    } finally {
      checkingSession = false;
      retry.disabled = false;
      if (restore && !retry.hidden) retry.focus();
    }
  }
  $('session-retry').addEventListener('click', () => void start());
  $('login-form').addEventListener('submit',async event => {
    event.preventDefault();
    const button=$('login-submit'), password=$('password');
    if (button.disabled) return;
    button.disabled = true;
    $('error').textContent = '';
    try {
      await request('/api/laerer/login', {kode:password.value});
      password.value = '';
      await start();
    } catch (error) {
      $('error').textContent = error.status ? error.message : 'Serveren svarer ikke. Prøv at logge ind igen.';
      password.focus();
      password.select();
    } finally { button.disabled = false; }
  });
  $('setup-form').addEventListener('submit',async e=> { e.preventDefault(); const b=e.target.querySelector('button'); b.disabled=true; try { await request('/api/laerer/opsaet',{kode:$('setup-code').value,kode_igen:$('setup-confirm').value}); $('setup-code').value=''; $('setup-confirm').value=''; $('error').textContent=''; await start(); } catch(err) { $('error').textContent=err.message; } finally { b.disabled=false; } });
  async function logout(destination) {
    if ($('logout').disabled) return;
    $('logout').disabled = true;
    try {
      await window.SchoolShell?.reset();
      await request('/api/laerer/logout', {});
      signedIn(false);
      $('error').textContent = '';
      if (destination) location.replace(destination);
      else $('password').focus();
    } catch { $('error').textContent = 'Kunne ikke logge ud. Prøv igen.'; }
    finally { $('logout').disabled = false; }
  }
  $('logout').addEventListener('click', () => void logout());
  $('plade-retur').addEventListener('click', event => {
    if (!active) return;
    event.preventDefault();
    void logout($('plade-retur').href);
  });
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
    retry.addEventListener('click',()=>void loadWorkshopTool(retry.closest('[data-workshop]').dataset.workshop,true));
  }
  window.addEventListener('pagehide',()=>{clearWorkshopTools();window.WaitingPrintQueue?.reset();window.PanelTools?.stop();});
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
    const link=event.target.closest('#server-update-overview a[href^="#"], [data-view=forside] a[href^="#"], [data-view=vedligehold] a[href^="#"], #computer-enrollment-link, #print-review-notice-link, .printer-review, #app-go-computers, #app-go-bind');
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
    if (active && showsPrinterStatus) void refreshPrinters(generation);
    if (active && currentRoute==='printere') void refreshPrintAccess(generation, computers || []);
    if (active && returning) {
      const link=previous.link.id?$(previous.link.id):previous.link.isConnected ? previous.link
        : Array.from(document.querySelectorAll('a.printer-review')).find(item => item.hash === previous.to);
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
    if (opened && Number(opened[1]) > 0 && Number(opened[1]) <= 65535) {
      sessionStorage.setItem('makervaerkstedet-forside', opened[1]);
      history.replaceState(null, '', location.pathname + location.search);
    }
    const port = sessionStorage.getItem('makervaerkstedet-forside') || '';
    if (!/^\d{2,5}$/.test(port) || Number(port)<1 || Number(port)>65535) return;
    if (new URLSearchParams(location.search).get('fra') === 'plader') {
      document.getElementById('plade-retur').href = '/ryd-plade#forside=' + port;
      return;
    }
    const back = document.getElementById('forside-retur');
    // Only this computer's own start page can be the target.
    back.href = `http://127.0.0.1:${port}/makervaerkstedet.html#administration`;
    back.hidden = false;
  } catch { /* without session storage the button is simply not shown */ }
})();

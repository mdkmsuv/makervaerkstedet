/* The authenticated panel requests one persistent server operation, never an EXE URL. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  if (!$('server-update-card')) return;
  const endpoint = '/api/admin/server-update';
  const storage = 'makervaerkstedet.server-update.v1';
  const states = new Set(['idle','checking','available','current','downloading','verifying','installing','succeeded','failed','interrupted']);
  const running = new Set(['checking','downloading','verifying','installing']);
  const installation = new Set(['downloading','verifying','installing']);
  const schoolAdminHelp = 'Luk programmet Elevhub skoleadmin på hovedserveren, og prøv igen. Eleverne har stadig adgang til serveren.';
  const folderInUseHelp = 'Luk programmer og vinduer på hovedserveren, der bruger serverens programmappe. Vælg derefter Søg efter opdatering. Kontakt IT, hvis du har brug for hjælp.';
  const waitingForServer = 'Forbindelsen til hovedserveren er afbrudt. Opdateringen kan stadig køre. Henter status igen automatisk …';
  const unavailable = error => [502,503,504].includes(error.status) || error.status === undefined && error.message !== 'invalid_response';
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
  const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const version = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
  let active=false, busy=false, reading=false, stale=true, epoch=0, timer, readController;
  let data=null, pending=null, tracking=null, confirmation=null, authFailure=null;
  let authLost=false, disconnected=false, error='', notice='';
  function validPending(value) {
    if (!value || !uuid(value.body?.command_id)) return false;
    if (value.path === endpoint+'/check') return Object.keys(value.body).length === 1;
    return value.path === endpoint+'/install' && Object.keys(value.body).length === 3
      && value.body.confirmation === 'OPDATER SERVER' && hash(value.body.manifest_sha256) && version(value.target_version);
  }
  try {
    const saved=JSON.parse(sessionStorage.getItem(storage)||'null');
    if (validPending(saved?.pending)) pending=saved.pending;
    if (uuid(saved?.tracking?.command_id) && version(saved.tracking.target_version)) tracking=saved.tracking;
  } catch { /* Invalid local state cannot authorize a request. */ }
  function persist() {
    try {
      if (pending || tracking) sessionStorage.setItem(storage,JSON.stringify({pending,tracking}));
      else sessionStorage.removeItem(storage);
    } catch { /* The in-memory identity remains available on this page. */ }
  }
  function validate(value) {
    if (!value || value.schema !== 1 || typeof value.available !== 'boolean' || !states.has(value.state)
      || !(value.installed_version === null || version(value.installed_version))
      || !(value.command_id === null || uuid(value.command_id))
      || !(value.code === null || typeof value.code === 'string' && value.code.length <= 200)
      || !(value.updated_at === null || typeof value.updated_at === 'string' && value.updated_at.length < 80 && Number.isFinite(Date.parse(value.updated_at)))
      || !(value.queues_paused === null || typeof value.queues_paused === 'boolean')
      || !Number.isSafeInteger(value.downloaded_bytes) || value.downloaded_bytes < 0
      || !Number.isSafeInteger(value.total_bytes) || value.total_bytes < 0
      || !(value.candidate === null || version(value.candidate?.version) && hash(value.candidate.manifest_sha256)
        && Number.isSafeInteger(value.candidate.size) && value.candidate.size > 0)
      || value.state === 'available' && value.candidate === null) throw Error('invalid_response');
    return value;
  }
  async function request(path,body,controller=new AbortController()) {
    const timeout=setTimeout(()=>controller.abort(),10000);
    try {
      const response=await fetch(path,{cache:'no-store',credentials:'same-origin',redirect:'error',signal:controller.signal,
        ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
      if ([502,503,504].includes(response.status)) throw Object.assign(Error('server_unavailable'),{status:response.status});
      const text=await response.text();
      let value;try { if (text.length > 65536) throw Error();value=JSON.parse(text); } catch { throw Error('invalid_response'); }
      if (!response.ok) { const e=Error(typeof value.error === 'string' ? value.error : 'request_refused');e.status=response.status;throw e; }
      return {value,status:response.status};
    } finally { clearTimeout(timeout); }
  }
  function targetVersion() {
    return data?.candidate?.version || (tracking?.command_id === data?.command_id ? tracking.target_version : null);
  }
  function success() { return data?.state === 'succeeded' && !!targetVersion() && data.installed_version === targetVersion(); }
  function waitingForUpdate() {
    return installation.has(data?.state) || pending?.path === endpoint+'/install'
      || Boolean(tracking && !tracking.settled && (!data || tracking.command_id !== data.command_id));
  }
  function canInstall() {
    return active && !busy && !pending && !stale && data?.available && data.state === 'available'
      && data.candidate && version(data.installed_version) && data.candidate.version !== data.installed_version;
  }
  function canConfirm() {
    return canInstall() && confirmation?.manifest_sha256 === data.candidate.manifest_sha256
      && confirmation.version === data.candidate.version && confirmation.installed_version === data.installed_version;
  }
  function publishedHint() {
    // The catalog can announce a release. Only the server worker's own
    // completed check can make that release installable.
    return active && !stale && !busy && !pending && data?.available && !authLost && data.queues_paused!==true &&
      ['idle','current','succeeded'].includes(data.state) && (data.state!=='succeeded' || success()) &&
      version(data.published_version) && /^\d+\.\d+\.\d+-\d{8}\.\d+$/.test(data.published_version) &&
      data.published_version!==data.installed_version
      ? data.published_version : null;
  }
  function showAvailability() {
    const hint=publishedHint();
    const message=$('server-update-published');
    message.hidden=!hint;
    $('update-notice-check').hidden=!hint;
    message.textContent=hint ? 'Version '+hint+' er udgivet. Vælg Søg efter opdatering for at kontrollere serverpakken.' : '';
    const next=canInstall() ? data.candidate.version : hint;
    window.UpdateNotice?.set('server',next ? [next] : []);
  }
  function sync() {
    const installable=canInstall();
    $('server-update-next').hidden=!installable;
    $('server-update-check').textContent=data?.state === 'interrupted' ? 'Afklar opdateringen' : 'Søg efter opdatering';
    $('server-update-check').hidden=Boolean(pending || running.has(data?.state) || installable);
    $('server-update-check').disabled=!active || busy || !!pending || stale || !data?.available || running.has(data.state) || data.state === 'succeeded' && !success();
    $('server-update-install').hidden=Boolean(pending) || data?.state !== 'available' || !data?.candidate || !data.available;
    $('server-update-install').disabled=!installable;
    // A read can be coalesced without disabling the focused status button.
    $('server-update-refresh').disabled=!active;
    $('server-update-refresh').setAttribute('aria-busy',String(reading));
    $('server-update-retry').hidden=!pending || busy;
    $('server-update-retry').disabled=!active || busy || reading;
    const allowed=canConfirm();
    const submit=$('server-update-confirm-submit');
    if (!allowed && document.activeElement === submit) $('server-update-confirm-cancel').focus();
    submit.disabled=!allowed;
    if ($('server-update-confirm').open && confirmation) {
      const description=allowed ? 'Fra '+confirmation.installed_version+' til '+confirmation.version+'.'
        : stale ? 'Venter på ny serverstatus. Du kan vente her eller annullere.'
        : 'Opdateringen har ændret sig. Vælg Annullér for at se den aktuelle version.';
      const message=$('server-update-confirm-version');
      if (message.textContent !== description) message.textContent=description;
    }
  }
  function render() {
    $('server-update-installed').textContent=data?.installed_version || 'Ukendt';
    $('server-update-from').textContent=data?.installed_version || '';
    $('server-update-to').textContent=data?.candidate?.version || '';
    $('server-update-candidate').hidden=!data?.candidate;
    $('server-update-candidate').textContent=data?.candidate ? 'Kontrolleret udgivelse: '+data.candidate.version : '';
    const schoolAdminOpen=data?.state === 'failed' && data.code === 'school_admin_open';
    const folderInUse=data?.state === 'failed' && data.code === 'program_folder_in_use';
    const blockedHelp=schoolAdminOpen ? schoolAdminHelp : folderInUse ? folderInUseHelp : '';
    let status='Søg for at se, om der er en ny serverpakke.';
    if (data) status=({idle:status,checking:'Søger efter en ny serverpakke …',
      available:data.candidate?.version===data.installed_version ? 'Den fundne version er allerede installeret.' : 'En opdatering er klar.',
      current:data.installed_version ? (publishedHint() ? 'Serveren kører version '+data.installed_version+'.' :
        'Serveren har den seneste kontrollerede version ('+data.installed_version+').') : 'Den installerede version er ukendt. Hent status igen.',
      downloading:'Henter serverpakken …',verifying:'Kontrollerer serverpakken …',
      installing:'Installerer serverpakken. Forbindelsen til lærerpanelet kan kortvarigt forsvinde.',
      succeeded:success()?'Hovedserveren er opdateret til '+targetVersion()+'.':'Resultatet er ikke afklaret: den installerede version matcher ikke opdateringen.',
      failed:blockedHelp?'Serveropdateringen blev ikke startet.':'Serveropdateringen blev ikke gennemført.',interrupted:'Resultatet er uafklaret. Vælg Afklar opdateringen for at tjekke den tidligere installation. Kontakt IT, hvis resultatet stadig er uafklaret.'})[data.state];
    if (data && !data.available) status='Serveropdatering fra panelet er ikke tilgængelig på denne installation.';
    if (data?.state === 'available' && !version(data.installed_version)) status='Den installerede serverversion er ukendt. Hent serverstatus, eller kontakt IT, før du opdaterer.';
    if (notice) status=notice;
    if (busy && pending) status=pending.path.endsWith('/install') ? 'Sender bestillingen til serveren …'
      : data?.state === 'interrupted' ? 'Beder serveren tjekke den tidligere installation …' : 'Beder serveren søge efter opdateringer …';
    else if (pending) status='Serverens svar mangler. Vælg Tjek min bestilling for at tjekke, om serveren modtog den.';
    if (disconnected) status=waitingForUpdate()
      ? waitingForServer
      : 'Forbindelsen til serveren mangler. Hent serverstatus igen.';
    if (authLost) status='Log ind igen for at se opdateringens resultat. En igangværende opdatering fortsætter.';
    if ($('server-update-status').textContent !== status) $('server-update-status').textContent=status;
    const failure=blockedHelp && !stale ? blockedHelp
      : data?.state === 'failed' ? 'Hent status, før du søger efter en ny opdatering. Kontakt IT, hvis fejlen gentager sig.' : '';
    $('server-update-error').textContent=error || failure;
    $('server-update-error').hidden=!(error || failure);
    const paused=data?.queues_paused;
    const terminal=['failed','interrupted','succeeded'].includes(data?.state);
    let queueStatus = terminal
      ? 'Panelet kan ikke bekræfte, om begge køer er åbne. Tjek print- og laserkøen, før eleverne sender nye job.'
      : 'Køstatus er ikke oplyst.';
    if (paused === true) {
      queueStatus = terminal
        ? 'Ved seneste kontrol var nye job stadig blokeret. Tjek print- og laserkøen. Kontakt IT, hvis de stadig er lukkede.'
        : 'Vedligeholdelse er i gang. Nye job må vente, til serveren åbner køerne igen.';
    } else if (paused === false) queueStatus = 'Ved seneste kontrol var printkøen og laserkøen åbne for nye job.';
    if (stale && typeof paused === 'boolean') queueStatus = 'Senest kendte køstatus: '+(paused ? 'lukket for nye job.' : 'åben for nye job.');
    $('server-update-queue-panel').hidden=typeof paused !== 'boolean' && !terminal && data?.state !== 'installing';
    if ($('server-update-queues').textContent !== queueStatus) $('server-update-queues').textContent=queueStatus;
    $('server-update-status').classList.toggle('confirmed',success() && paused === false && !stale && !pending);
    const overview=$('server-update-overview');
    let summary='';
    if (disconnected && waitingForUpdate()) summary=waitingForServer;
    else if (!stale && !authLost) {
      if (installation.has(data?.state)) summary={
        downloading:'Hovedserveren henter opdateringen …',
        verifying:'Hovedserveren kontrollerer opdateringen …',
        installing:'Hovedserveren installerer opdateringen. Lærerpanelet kan kortvarigt miste forbindelsen.'
      }[data.state];
      else if (blockedHelp) summary=status+' '+blockedHelp;
      else if (tracking?.command_id === data?.command_id && ['succeeded','failed','interrupted'].includes(data?.state)) summary=status;
    }
    if (summary && terminal && !stale && !authLost) summary+=' '+queueStatus;
    const overviewStatus=$('server-update-summary');
    if (overviewStatus.textContent !== summary) overviewStatus.textContent=summary;
    overview.hidden=!summary;
    showAvailability();
    const progress=!stale && data?.state === 'downloading' && data.total_bytes > 0 && data.downloaded_bytes <= data.total_bytes;
    $('server-update-download').hidden=!progress;
    if (progress) {
      $('server-update-progress').max=data.total_bytes;$('server-update-progress').value=data.downloaded_bytes;
      const mb=value=>new Intl.NumberFormat('da-DK',{maximumFractionDigits:1}).format(value/1048576);
      $('server-update-bytes').textContent=mb(data.downloaded_bytes)+' af '+mb(data.total_bytes)+' MB hentet';
    }
    const detail=data?.code === 'download_retained' && success() ? 'Opdateringen lykkedes. Installationsfilen er bevaret til senere oprydning.' : data?.code ? 'Fejlkode: '+data.code : '';
    $('server-update-detail').textContent=[data?.command_id ? 'Anmodning: '+data.command_id : '',detail,
      data?.updated_at ? 'Seneste serverstatus: '+new Date(data.updated_at).toLocaleString('da-DK') : ''].filter(Boolean).join(' · ') || 'Ingen tekniske oplysninger endnu.';
    sync();
  }
  function schedule() {
    clearTimeout(timer);
    if (active) timer=setTimeout(()=>void refresh(),pending || running.has(data?.state) || disconnected ? 2000 : 15000);
  }
  function unauthorized(reason='update') {
    authLost=true;stale=true;
    if ($('server-update-confirm').open) $('server-update-confirm').close();
    render();
    if (authFailure) authFailure(reason);
  }
  async function refresh(preserveError=false) {
    if (!active || reading) return;
    const run=epoch;reading=true;readController=new AbortController();sync();
    try {
      const next=validate((await request(endpoint,undefined,readController)).value);
      if (!active || run !== epoch) return;
      if (pending && next.command_id === pending.body.command_id) {
        if (pending.path.endsWith('/install')) tracking={command_id:pending.body.command_id,target_version:pending.target_version};
        pending=null;
      }
      data=next;stale=false;authLost=false;disconnected=false;if (!preserveError) error='';notice='';
      if (uuid(next.command_id) && next.candidate && installation.has(next.state))
        tracking={command_id:next.command_id,target_version:next.candidate.version};
      if (tracking?.command_id === next.command_id && ['succeeded','failed','interrupted'].includes(next.state))
        tracking.settled=true;
      persist();render();
    } catch (e) {
      if (!active || run !== epoch) return;
      stale=true;
      if (e.status === 401) unauthorized();
      else {
        disconnected=unavailable(e);
        error=disconnected ? '' : e.message === 'invalid_response' ? 'Serverstatus kunne ikke læses. Hent status igen; der startes ingen ny opdatering.' : 'Serverstatus kunne ikke hentes. Prøv at hente status igen.';
        render();
      }
    } finally { reading=false;readController=null;sync();schedule(); }
  }
  async function send(command) {
    if (!active || busy) return;
    busy=true;pending=command;stale=true;error='';notice='';persist();render();
    try {
      const {value,status}=await request(command.path,command.body);
      if (status !== 202 || value.schema !== 1 || value.accepted !== true || value.command_id !== command.body.command_id) throw Error('invalid_response');
      if (command.path.endsWith('/install')) tracking={command_id:command.body.command_id,target_version:command.target_version};
      else tracking=null;
      pending=null;persist();notice='Anmodningen er modtaget. Henter serverstatus …';
    } catch (e) {
      if (e.status === 401) unauthorized();
      else if (e.status >= 400 && e.status < 500) { pending=null;persist();error='Anmodningen blev afvist. Hent serverstatus, før du prøver igen.'; }
      // Unknown response retains the exact request identity, including across reload/login.
    } finally { busy=false;render();schedule(); }
    if (active && pending && !authLost) $('server-update-retry').focus();
    if (active && !pending) await refresh(true);
  }
  function closeConfirmation() {
    confirmation=null;$('server-update-confirm').close();
    if (active && $('server-update-card').getClientRects().length) {
      if (canInstall()) $('server-update-install').focus();
      else focusStatus();
    }
  }
  function focusStatus() {
    $('server-update-status').tabIndex=-1;
    $('server-update-status').focus();
  }
  $('server-update-check').onclick=()=>{
    if (!$('server-update-check').disabled) {
      focusStatus();
      void send({path:endpoint+'/check',body:{command_id:crypto.randomUUID()}});
    }
  };
  $('server-update-refresh').onclick=()=>void refresh();
  $('server-update-retry').onclick=()=>{if (pending && !busy) {focusStatus();void send(pending);}};
  $('server-update-install').onclick=()=>{
    if (!canInstall()) return;
    confirmation={manifest_sha256:data.candidate.manifest_sha256,version:data.candidate.version,installed_version:data.installed_version};
    $('server-update-confirm').showModal();sync();$('server-update-confirm-cancel').focus();
  };
  $('server-update-confirm-cancel').onclick=closeConfirmation;
  $('server-update-confirm').addEventListener('cancel',event=>{event.preventDefault();closeConfirmation();});
  window.addEventListener('hashchange',()=>queueMicrotask(()=>{
    if ($('server-update-confirm').open && !$('server-update-card').getClientRects().length) closeConfirmation();
  }));
  $('server-update-confirm-form').onsubmit=event=>{
    event.preventDefault();
    if (!canConfirm()) return;
    const command={path:endpoint+'/install',body:{command_id:crypto.randomUUID(),manifest_sha256:confirmation.manifest_sha256,confirmation:'OPDATER SERVER'},target_version:confirmation.version};
    closeConfirmation();focusStatus();void send(command);
  };
  const restartTools=$('restart-tools');
  const restartDialog=$('restart-confirm');
  const restartOpen=$('restart-open');
  const restartRecheck=$('restart-recheck');
  const restartState=$('restart-state');
  const restartInput=$('restart-confirmation');
  const restartButton=$('restart-submit');
  const restartWord='GENSTART HELE SERVEREN';
  const restartPath='/api/laerer/server-restart';
  let restartSent=false, restartReading=false;
  async function checkRestart(){
    if(!active||!restartTools.open||restartSent||restartReading)return;
    restartReading=true;
    const run=epoch;
    restartRecheck.hidden=true;
    restartOpen.disabled=true;
    restartState.textContent='Kontrollerer, om genstart er tilgængelig …';
    try{
      const {value}=await request(restartPath);
      if(!active||run!==epoch)return;
      restartOpen.disabled=value.available!==true;
      restartState.textContent=value.available===true?'':'Genstart fra panelet er ikke tilgængelig. Brug genstartsgenvejen på hovedserveren.';
    }catch(error){
      if(active&&run===epoch) {
        if(error.status===401)return unauthorized('restart');
        restartRecheck.hidden=false;
        restartState.textContent='Status kunne ikke hentes. Prøv igen.';
      }
    }finally{if(run===epoch)restartReading=false;}
  }
  if(restartTools){
    restartTools.addEventListener('toggle',()=>void checkRestart());
    restartRecheck.onclick=()=>{restartState.focus();void checkRestart();};
    restartOpen.onclick=()=>{
      restartInput.value='';restartButton.disabled=true;
      restartDialog.showModal();
    };
    $('restart-cancel').onclick=()=>restartDialog.close();
    restartDialog.addEventListener('close',()=>{restartInput.value='';restartButton.disabled=true;});
    restartInput.addEventListener('input',()=>{restartButton.disabled=restartInput.value!==restartWord;});
    $('restart-form').onsubmit=async event=>{
      event.preventDefault();
      if(!active||restartSent||restartOpen.disabled||!restartDialog.open||restartInput.value!==restartWord)return;
      const run=epoch;
      restartSent=true;restartOpen.disabled=true;
      restartDialog.close();
      restartState.textContent='Sender bestillingen …';restartState.focus();
      try{
        const response=await fetch(restartPath,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
          headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmation:restartWord}),signal:AbortSignal.timeout(10000)});
        if(!active||run!==epoch)return;
        if(response.status===401)return unauthorized('restart');
        const value=await response.json();
        if(!active||run!==epoch)return;
        if(response.status===503&&value.accepted===false){
          restartSent=false;restartRecheck.hidden=false;
          restartState.textContent='Serveren afviste bestillingen. Kontrollér, om genstart er tilgængelig, før du prøver igen.';
          return;
        }
        if(response.status!==202||value.accepted!==true)throw Error('restart_unconfirmed');
        restartState.textContent='Bestillingen er modtaget. Vent på, at Windows-serveren kommer tilbage.';
      }catch(error){
        if(active&&run===epoch)restartState.textContent='Serveren bekræftede ikke, om genstarten blev bestilt. Kontrollér serveren, før du prøver igen.';
      }
    };
  }
  window.ServerUpdate={
    reconnectMessage(error){return waitingForUpdate() && unavailable(error) ? waitingForServer : '';},
    start(){if (active) return;active=true;epoch++;authLost=false;render();void refresh();},
    stop(){
      active=false;stale=true;epoch++;clearTimeout(timer);readController?.abort();
      showAvailability();
      if ($('server-update-confirm').open) closeConfirmation();
      if(restartTools){restartDialog.close();restartInput.value='';restartButton.disabled=true;restartTools.open=false;restartOpen.disabled=true;restartRecheck.hidden=true;restartSent=false;restartReading=false;restartState.textContent='';}
      sync();
    },
    onAuthFailure(callback){authFailure=callback;}
  };
  render();
})();

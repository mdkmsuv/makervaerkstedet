/* Teacher-authorized update requests; no device credentials in the browser. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const names = {studentcore:'Elevsystem',scratch:'Scratch',datatraener:'Datatræner',matchbox:'Vinduesstyring',updater:'Opdateringstjeneste',server:'Hovedserver',laser:'Laserstation'};
  const roles = {student:'Elevcomputer',server:'Hovedserver',laser_station:'Laserstation'};
  const bindingPath = '/api/admin/updates/bind';
  const storage = 'makervaerkstedet.simple-update.pending.v1';
  const sourceDisabled='Søgning efter nye opdateringer er slået fra på serveren. Bed skolens IT-ansvarlige om at slå den til.';
  const sourceUnavailable='Søgning efter nye versioner er midlertidigt utilgængelig.';
  const unknownResult = 'Svaret mangler. Vælg “Tjek min bestilling” for at få svar på det, du allerede har sendt.';
  const unknownBinding = 'Svaret mangler. Vælg “Tjek tilknytningen” for at få svar på det, du allerede har sendt.';
  let active=false, busy=false, stale=true, timer, generation=0, state=null, source=null, pending=null;
  let bindingKey=null, readSequence=0;
  try {
    const saved=JSON.parse(sessionStorage.getItem(storage)||'null');
    if (saved && ['/api/admin/updates',bindingPath,'/api/admin/updates/refresh','/api/admin/updates/cancel-migration'].includes(saved.path) && /^[a-f0-9-]{36}$/.test(saved.body?.command_id || '')) pending=saved;
  } catch { /* An invalid saved request is never sent. */ }
  function persist(){try{if(pending)sessionStorage.setItem(storage,JSON.stringify(pending));else sessionStorage.removeItem(storage);}catch{/* Same-page retry remains available. */}}
  const eligible = (device,release) => release && device.role===release.role && device.platform===release.platform;
  const computerCount = count => count===1 ? '1 computer' : count+' computere';
  const studentRelease = release => release.orderable===true && !release.rollback_required && release.role==='student';
  const releaseLabel = release => (names[release.component]||release.component)+' '+release.version;
  const orderDialog=$('computer-update-confirm');
  let review=null;
  const feedbackFor = path => $(path===bindingPath?'binding-feedback':'updates-status');
  const retryFor = path => $(path===bindingPath?'binding-retry':'updates-retry-request');
  const unknownFor = path => path===bindingPath?unknownBinding:unknownResult;
  const date = value => {
    const time=new Date(value);
    return value && Number.isFinite(time.getTime()) ? time.toLocaleString('da-DK',{dateStyle:'short',timeStyle:'short'}) : '';
  };
  function updateNotice(){
    const labels=new Set();
    if(active && !stale && !pending && state){
      for(const release of state.catalog){
        if(studentRelease(release) && state.devices.some(device=>eligible(device,release) &&
          Array.isArray(device.update_hashes) && device.update_hashes.includes(release.manifest_sha256))){
          labels.add(releaseLabel(release));
        }
      }
    }
    window.UpdateNotice?.set('computers',[...labels]);
  }
  function sync(){
    updateNotice();
    const bindingPending=pending?.path===bindingPath;
    $('updates-retry-request').hidden=!pending || bindingPending || busy;
    $('binding-retry').hidden=!bindingPending || busy;
    $('updates-pending-binding').hidden=!bindingPending;
    $('binding-pending-update').hidden=!pending || bindingPending;
    $('pending-binding-text').textContent=busy?'Tilknytningen er ved at blive sendt.':'Afklar først den afventende tilknytning.';
    $('pending-update-text').textContent=busy?'Bestillingen er ved at blive sendt.':'Afklar først den afventende bestilling.';
    for (const id of ['updates-retry-request','binding-retry','updates-refresh','binding-refresh']) $(id).disabled=busy || !active;
    $('source-refresh').disabled=busy || !!pending || !active || !source?.enabled || source.state==='refreshing';
    const locked=!active || busy || !!pending || stale;
    for (const root of [$('updates-order'),$('updates-device-state'),$('binding-content')]) {
      root.querySelectorAll('button,select,input').forEach(el=>{el.disabled=locked;});
    }
    const form=$('simple-order');
    if(form){
      const count=form.querySelectorAll('[name=device]:checked').length;
      const all=$('update-all-computers');
      if(all){
        const total=form.querySelectorAll('[name=device]').length;
        all.checked=count===total;
        all.indeterminate=count>0 && count<total;
      }
      const button=$('send-computer-update');
      button.disabled=locked || !form.elements.release.value || !count;
      button.textContent=count?'Send til '+computerCount(count):'Send opdatering';
    }
    if(review && !currentReview())expireReview();
  }
  async function request(path,body,milliseconds=10000){
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),milliseconds);
    try{
      const response=await fetch(path,{cache:'no-store',redirect:'error',credentials:'same-origin',signal:controller.signal,...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
      let data; try{data=await response.json();}catch{throw new Error('unreadable_response');}
      if(!response.ok){const error=new Error(typeof data.error==='string'?data.error:'unknown_error');error.status=response.status;throw error;}
      return data;
    }finally{clearTimeout(timeout);}
  }
  const enrollmentForm=$('enrollment-form');
  const enrollPath='/api/admin/enrollment/';
  let issuingCode=false, downloadingConnection=false, codeTimer, codeDeadline=0;
  function enrollmentMessage(message, error=false){
    const status=$('enrollment-status');
    status.textContent=message;
    status.classList.toggle('error',error);
  }
  function clearEnrollmentCode(){
    clearTimeout(codeTimer);
    codeDeadline=0;
    $('enrollment-result').hidden=true;
    $('enrollment-code').value='';
    $('enrollment-result-name').textContent='';
    $('enrollment-copy-status').textContent='';
  }
  if(enrollmentForm){
    const name=$('enrollment-computer'), submit=$('enrollment-submit'), code=$('enrollment-code');
    const codePattern=/^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){2}$/;
    const expireCode=()=>{
      const hadFocus=$('enrollment-result').contains(document.activeElement);
      clearEnrollmentCode();
      enrollmentMessage('Tilkoblingskoden er udløbet. Opret en ny kode.');
      if(hadFocus)submit.focus();
    };
    const invalid=message=>{
      name.setAttribute('aria-invalid','true');
      enrollmentMessage(message,true);
      if(enrollmentForm.contains(document.activeElement))name.focus();
    };
    name.addEventListener('input',()=>{
      name.removeAttribute('aria-invalid');
      if(!issuingCode)enrollmentMessage('');
    });
    enrollmentForm.addEventListener('submit',async event=>{
      event.preventDefault();
      if(issuingCode||!active)return;
      const computer=name.value.trim();
      if(!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(computer)){
        invalid(computer?'Ret computernavnet efter vejledningen.':'Skriv et computernavn.');
        return;
      }
      clearEnrollmentCode();
      issuingCode=true;
      const epoch=generation;
      submit.setAttribute('aria-disabled','true');
      name.readOnly=true;
      enrollmentMessage('Opretter tilkoblingskode …');
      try{
        const result=await request(enrollPath+'code',{computer},25000);
        if(!active||epoch!==generation)return;
        if(result.computer!==computer||!codePattern.test(result.code)||!Number.isSafeInteger(result.expires_in)||result.expires_in<=0||result.expires_in>3600)throw Error('invalid_response');
        code.value=result.code;
        $('enrollment-result-name').textContent=computer;
        codeDeadline=Date.now()+result.expires_in*1000;
        const end=new Date(codeDeadline).toLocaleTimeString('da-DK',{hour:'2-digit',minute:'2-digit'});
        $('enrollment-validity').textContent=`Gyldig indtil kl. ${end}. En ny kode til samme computer erstatter den tidligere kode.`;
        codeTimer=setTimeout(expireCode,result.expires_in*1000);
        $('enrollment-result').hidden=false;
        enrollmentMessage('Tilkoblingskoden er klar.');
        if(enrollmentForm.contains(document.activeElement))code.focus();
      }catch(error){
        if(!active||epoch!==generation)return;
        if(error.message==='computer_already_enrolled'){
          invalid(`${computer} er allerede tilmeldt. Brug “Afmeld en elevcomputer”, hvis den skal tilmeldes igen.`);
        }else if(error.message==='invalid_computer_name'){
          invalid('Ret computernavnet efter vejledningen.');
        }else{
          enrollmentMessage({
            enrollment_codes_full:'Der er for mange aktive koder. Prøv igen, når nogle af koderne er udløbet.',
            enrollment_register_full:'Der er ikke plads til flere computere i skolens enhedsregister.',
            enrollment_busy:'En tilmeldingshandling er i gang. Vent et øjeblik, og prøv igen.',
            enrollment_unavailable:'Tilmeldingstjenesten svarer ikke. Tjek hovedserveren, og prøv igen.',
          }[error.message] || (error.status===401?'Log ind igen for at oprette en kode.':'Svaret kom ikke frem. Opret en ny kode til samme computer, og brug den nye kode.'),true);
        }
      }finally{
        if(epoch===generation){issuingCode=false;submit.removeAttribute('aria-disabled');name.readOnly=false;}
      }
    });
    $('enrollment-copy').addEventListener('click',async()=>{
      if(Date.now()>=codeDeadline){expireCode();return;}
      const current=code.value;
      try{
        await navigator.clipboard.writeText(current);
        if(code.value===current)$('enrollment-copy-status').textContent='Koden er kopieret.';
      }catch{
        if(code.value!==current)return;
        code.focus();code.select();
        $('enrollment-copy-status').textContent='Kopiér den markerede kode. På mobil kan du holde fingeren på koden og vælge Kopiér.';
      }
    });
    $('enrollment-next').addEventListener('click',()=>{
      clearEnrollmentCode();
      enrollmentMessage('');
      name.value='';
      name.focus();
    });
    const revoke=$('enrollment-revoke'), device=$('enrollment-device'), open=$('enrollment-revoke-open');
    const dialog=$('enrollment-revoke-confirm'), confirmName=$('enrollment-revoke-name');
    const cancel=$('enrollment-revoke-cancel'), revokeSubmit=$('enrollment-revoke-submit');
    const revokeStatus=$('enrollment-revoke-status'), revokeError=$('enrollment-revoke-error');
    let removing=false, revokedVersionChanged=false;
    async function readDevices(){
      const epoch=generation;
      device.disabled=true;
      open.disabled=true;
      try{
        const value=await request(enrollPath+'devices');
        if(!active||epoch!==generation)return;
        device.replaceChildren(new Option(value.devices.length?'Vælg en computer':'Ingen tilmeldte computere',''),
          ...value.devices.map(({computer,version})=>{
            const option=new Option(computer,computer);
            option.dataset.version=version;
            return option;
          }));
        device.disabled=!value.devices.length;
        if(revokeStatus.textContent==='Henter den aktuelle enhedsliste …')revokeStatus.textContent='Enhedslisten er opdateret.';
      }catch(error){
        if(!active||epoch!==generation)return;
        device.replaceChildren(new Option('Enhedslisten kunne ikke hentes',''));
        revokeStatus.textContent=error.status===401?'Log ind igen for at se enhederne.':'Luk afsnittet, og åbn det igen for at hente listen.';
      }
    }
    revoke.addEventListener('toggle',()=>{
      if(revoke.open&&active){revokeStatus.textContent='';void readDevices();}
    });
    device.addEventListener('change',()=>{open.disabled=!device.value;revokeStatus.textContent='';});
    open.addEventListener('click',()=>{
      if(!device.value)return;
      $('enrollment-revoke-help').textContent=`${device.value} mister adgang til skolens server, indtil den tilmeldes igen.`;
      confirmName.value='';revokeError.textContent='';revokeSubmit.disabled=true;revokedVersionChanged=false;
      dialog.showModal();
    });
    confirmName.addEventListener('input',()=>{
      revokeSubmit.disabled=removing||revokedVersionChanged||confirmName.value!==device.value;
      if(!revokedVersionChanged)revokeError.textContent='';
    });
    cancel.addEventListener('click',()=>dialog.close());
    dialog.addEventListener('close',()=>{
      if(active&&revokedVersionChanged&&revoke.open){
        revokeStatus.textContent='Henter den aktuelle enhedsliste …';
        revoke.querySelector('summary').focus();
        void readDevices();
        revokedVersionChanged=false;
      }
    });
    dialog.addEventListener('cancel',event=>{if(removing)event.preventDefault();});
    $('enrollment-revoke-form').addEventListener('submit',async event=>{
      event.preventDefault();
      const computer=device.value, version=device.selectedOptions[0]?.dataset.version;
      if(removing||revokedVersionChanged||!active||!computer||!version||confirmName.value!==computer)return;
      const epoch=generation;
      removing=true;cancel.disabled=true;revokeSubmit.disabled=true;confirmName.readOnly=true;
      revokeError.textContent='Afmelder computeren …';
      try{
        await request(enrollPath+'revoke',{computer,confirmation:computer,version},25000);
        if(!active||epoch!==generation)return;
        dialog.close();
        if(name.value.trim()===computer&&name.hasAttribute('aria-invalid')){
          name.removeAttribute('aria-invalid');enrollmentMessage('');name.focus();
        }else revoke.querySelector('summary').focus();
        revokeStatus.textContent=`${computer} er afmeldt.`;
        void readDevices();void refresh();
      }catch(error){
        if(!active||epoch!==generation)return;
        revokedVersionChanged=error.message==='enrollment_changed';
        revokeError.textContent=revokedVersionChanged?'Tilmeldingen er ændret. Luk dialogen for at hente den aktuelle liste.'
          : error.message==='enrollment_busy'?'En tilmeldingshandling er i gang. Vent et øjeblik, og prøv igen.'
          : error.status===401?'Log ind igen for at fortsætte.'
          : 'Afmeldingen kunne ikke bekræftes. Luk dialogen, og hent enhedslisten igen.';
      }finally{
        removing=false;cancel.disabled=false;confirmName.readOnly=false;
        revokeSubmit.disabled=revokedVersionChanged||confirmName.value!==device.value;
      }
    });
    const connectionDownload=$('school-connection-download');
    connectionDownload.addEventListener('click',async event=>{
      event.preventDefault();
      if(downloadingConnection||!active)return;
      downloadingConnection=true;connectionDownload.setAttribute('aria-disabled','true');
      const epoch=generation, status=$('school-connection-status');
      status.textContent='Henter skolens forbindelsesfil …';
      try{
        const file=await request(enrollPath+'connection');
        if(!active||epoch!==generation)return;
        if(file.kind!=='elevhub-school-connection')throw Error('invalid_response');
        const url=URL.createObjectURL(new Blob([JSON.stringify(file,null,2)+'\n'],{type:'application/json'}));
        const link=Object.assign(document.createElement('a'),{href:url,download:'school-connection.json'});
        link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
        status.textContent='Forbindelsesfilen er klar. Kopiér den til USB.';
      }catch(error){
        if(active&&epoch===generation)status.textContent=error.status===401?'Log ind igen for at hente filen.':'Forbindelsesfilen kunne ikke hentes. Prøv igen.';
      }finally{
        if(epoch===generation){downloadingConnection=false;connectionDownload.removeAttribute('aria-disabled');}
      }
    });
    $('enrollment-check').addEventListener('click',async()=>{
      const epoch=generation, status=$('enrollment-check-status');
      status.textContent='Kontrollerer …';
      try{
        const value=await request(enrollPath+'check');
        if(!value.ready)throw Error('invalid_response');
        if(active&&epoch===generation)status.textContent='Skoleopsætningen og skolens certifikat kunne læses.';
      }catch(error){
        if(active&&epoch===generation)status.textContent=error.status===401?'Log ind igen for at kontrollere opsætningen.':'Opsætningen kunne ikke kontrolleres. Tjek tilmeldingstjenesten, og prøv igen.';
      }
    });
  }
  function deviceCard(device){
    const installed=device.installed.map(i=>escape(names[i.component]||i.component)+' '+escape(i.version)).join(' · ');
    const orders=device.desired.map(item=>{
      const release=state.catalog.find(r=>r.manifest_sha256===item.hash);
      const label=escape(names[item.component]||item.component)+(release?' '+escape(release.version):'');
      return label+(item.available?'':' (afventer en tilgængelig opdatering)');
    });
    const result=device.result;
    let outcome='';
    if(result?.state==='failed') outcome='Seneste forsøg mislykkedes. Tjek computeren, før du prøver igen.';
    if(result?.state==='succeeded') outcome='Computeren har meldt seneste forsøg gennemført.';
    const migration=device.migration?`<form data-cancel-migration="${escape(device.device)}"><p>Computeren skifter til apps fra Appkataloget. Hvis skiftet gentagne gange fejler, kan du stoppe nye forsøg.</p><button id="stop-migration-${escape(device.device)}" type="submit" class="btn migration-retry-stop" aria-label="Stop genforsøg på ${escape(device.device)}">Stop genforsøg</button></form>`:'';
    const reported=date(device.last_seen);
    const versionStatus=installed ? 'Installeret: '+installed
      : device.last_seen ? 'Computeren har sendt status uden versionsoplysninger.'
      : 'Afventer første status.'+(device.role==='student'?' Tænd computeren, og forbind den til skolens netværk.':'');
    return `<article class="system-liste"><h4>${escape(device.device)}</h4><p>${versionStatus}</p>${orders.length?'<p>Bestilt: '+orders.join(' · ')+'</p>':''}${outcome?'<p>'+outcome+'</p>':''}${reported||result?.code?`<details id="pc-details-${escape(device.device)}"><summary id="pc-summary-${escape(device.device)}">Flere oplysninger</summary>${reported?'<p>Seneste kontakt: '+escape(reported)+'</p>':''}${result?.code?'<p>Fejlkode: '+escape(result.code)+'</p>':''}</details>`:''}${migration}</article>`;
  }
  function showWaitingComputers(count){
    const notice=$('computer-enrollment-notice');
    if(notice){
      const status=$('computer-enrollment-count');
      const summary=count===1?'1 computer venter på at blive tilknyttet.':count+' computere venter på at blive tilknyttet.';
      if(count && status.textContent!==summary)status.textContent=summary;
      if(!count && notice.contains(document.activeElement))$('computer-search').focus({preventScroll:true});
      notice.hidden=!count;
    }
    const badge=count?` (${count})`:'';
    if($('binding-count').textContent!==badge)$('binding-count').textContent=badge;
  }
  function renderBindings(devices){
    showWaitingComputers(devices.length);
    const key=JSON.stringify(devices);
    if(key===bindingKey)return;
    bindingKey=key;
    const root=$('binding-content');
    const focus=root.contains(document.activeElement)?document.activeElement.id:'';
    const rolesByDevice=new Map([...root.querySelectorAll('[data-bind]')].map(form=>[form.dataset.bind,form.elements.role.value]));
    if($('binding-instructions'))$('binding-instructions').hidden=!devices.length;
    if($('binding-help'))$('binding-help').open=!devices.length;
    root.innerHTML=devices.length?devices.map(device=>{
      const name=escape(device), selected=rolesByDevice.get(device) || 'student';
      const options=Object.entries(roles).map(([role,label])=>`<option value="${role}"${role===selected?' selected':''}>${label}</option>`).join('');
      return `<form data-bind="${name}"><strong>${name}</strong><label for="bind-role-${name}">Computertype<select id="bind-role-${name}" aria-label="Computertype for ${name}" name="role">${options}</select></label><button id="bind-pc-${name}" class="btn primary" aria-label="Tilknyt ${name}" type="submit">Tilknyt</button></form>`;
    }).join(''):'<p>Ingen computere venter på at blive tilknyttet.</p>';
    if(focus)($(focus)||$('binding-title')).focus({preventScroll:true});
  }
  function render(){
    const root=$('updates-content'), previous=$('update-release')?.value || '';
    const focus=root.contains(document.activeElement)?document.activeElement.id:'';
    const opened=[...root.querySelectorAll('details[open]')].map(d=>d.id);
    const checked=new Set([...root.querySelectorAll('[name=device]:checked')].map(input=>input.value));
    const releases=state.catalog.filter(studentRelease);
    const chosen=releases.find(r=>r.manifest_sha256===previous) || (releases.length===1 ? releases[0] : null);
    if(previous && chosen?.manifest_sha256!==previous)checked.clear();
    const label=r=>escape(releaseLabel(r));
    const releaseField=releases.length===1
      ? `<input type="hidden" name="release" id="update-release" value="${escape(chosen.manifest_sha256)}"><p class="update-release-summary"><span>Opdatering</span><strong>${label(chosen)}</strong></p>`
      : `<label for="update-release">Hvad skal opdateres?</label> <select required name="release" id="update-release"><option value="">Vælg en opdatering</option>${releases.map(r=>`<option value="${escape(r.manifest_sha256)}"${r===chosen?' selected':''}>${label(r)}</option>`).join('')}</select>`;
    const students=state.devices.filter(d=>d.role==='student');
    const compatible=students.filter(d=>eligible(d,chosen));
    const selectAll=compatible.length>1 ? `<label class="device-choice"><input type="checkbox" id="update-all-computers"> Vælg alle ${compatible.length} computere</label>` : '';
    const checks=compatible.map(device=>{
      const name=escape(device.device);
      const current=device.installed.find(item=>item.component===chosen.component)?.version;
      const version=current ? 'Installeret version: '+escape(current) : 'Ingen version meldt tilbage endnu.';
      return `<div class="update-device-option"><label class="device-choice"><input type="checkbox" name="device" id="update-pc-${name}" value="${name}" aria-describedby="update-pc-version-${name}" ${checked.has(device.device)?'checked':''}> ${name}</label><p class="small muted" id="update-pc-version-${name}">${version}</p></div>`;
    }).join('');
    const choices=chosen ? checks ? '<fieldset><legend>Vælg elevcomputere</legend>'+selectAll+checks+'</fieldset>' : '<p>Ingen af de tilknyttede elevcomputere kan modtage denne opdatering.</p>' : '';
    const form=releases.length && students.length ? `<form id="simple-order">${releaseField}${choices}<p class="update-send-hint">Bed eleverne gemme deres arbejde, før du sender opdateringen.</p><button class="btn primary primaer" id="send-computer-update" type="submit">Send opdatering</button></form>`
      : students.length ? '<p>Der er ingen godkendte opdateringer til elevcomputerne lige nu.</p>' : '<p>Ingen elevcomputere er tilknyttet endnu.</p>';
    const otherDevices=state.devices.filter(d=>d.role!=='student');
    const stationRelease=state.catalog.find(r=>r.role==='laser_station' && r.platform==='windows-amd64' && !r.rollback_required);
    const others=otherDevices.length||stationRelease?`<details id="other-device-status"><summary id="other-device-summary">Server og laserstationer</summary>${stationRelease?'<p>En separat laserstation opdateres på stationen med installationsfilen til version '+escape(stationRelease.version)+'.</p>':''}${otherDevices.map(deviceCard).join('')}</details>`:'';
    const warnings=state.catalog_errors.map(e=>escape(names[e.component]||e.component||'Opdatering')+' · '+escape(e.code||'ukendt fejl')).join('<br>');
    $('updates-order').innerHTML=form;
    $('updates-device-state').innerHTML=`${students.length?`<section><h3>Status på elevcomputerne</h3>${students.map(deviceCard).join('')}</section>`:''}${others}${warnings?`<details id="release-errors"><summary id="release-error-summary">Nogle opdateringer kunne ikke godkendes</summary><p>Søg igen, eller giv en IT-ansvarlig disse oplysninger.</p><p>${warnings}</p></details>`:''}`;
    for(const id of opened)if($(id))$(id).open=true;
    sync();
    if(focus){
      const target=$(focus);
      if(target && !target.disabled && target.type!=='hidden')target.focus({preventScroll:true});
      else { $('updates-status').tabIndex=-1; $('updates-status').focus({preventScroll:true}); }
    }
  }
  $('updates-content').addEventListener('change',event=>{
    if(event.target.name==='release')render();
    else if(event.target.id==='update-all-computers'){
      for(const device of event.target.form.querySelectorAll('[name=device]'))device.checked=event.target.checked;
      sync();
    }else if(event.target.name==='device')sync();
  });
  async function refreshSource(){
    if(!active)return;const epoch=generation;
    try{
      const next=await request('/api/admin/updates/source');
      if(!active||epoch!==generation)return;
      if(next.schema!==1||typeof next.enabled!=='boolean'||!['idle','refreshing','ready','failed'].includes(next.state))throw Error('unreadable_response');
      source=next;
      const last=date(next.last_success);
      const label={idle:'Der er endnu ikke søgt efter opdateringer.',refreshing:'Søger efter opdateringer …',ready:last?'Seneste søgning: '+last+'.':'Søgningen er gennemført.',failed:'Søgningen mislykkedes. Prøv igen, eller kontakt en IT-ansvarlig.'};
      $('source-status').textContent=next.enabled ? label[next.state] : sourceDisabled;
    }catch(error){if(!active||epoch!==generation)return;source=null;$('source-status').textContent=error.message==='update_source_unavailable'?sourceUnavailable:'Status for søgningen kunne ikke hentes. Tjek forbindelsen.';}
    sync();
  }
  async function refresh(manual=false){
    if(!active||busy)return;const epoch=generation, read=++readSequence;
    try{
      const next=await request('/api/admin/updates');
      if(!active||epoch!==generation||read!==readSequence)return;
      if(next.schema!==1||!Number.isSafeInteger(next.revision)||!Array.isArray(next.devices)||!Array.isArray(next.catalog)||!Array.isArray(next.catalog_errors)||!Array.isArray(next.unbound_devices))throw Error('unreadable_response');
      const changed=JSON.stringify(next)!==JSON.stringify(state);
      state=next;stale=false;
      renderBindings(next.unbound_devices);
      if(changed)render();else sync();
      if(pending&&!busy){
        const status=feedbackFor(pending.path), unknown=unknownFor(pending.path);
        if(status.textContent!==unknown)status.textContent=unknown;
      }
      $('updates-read-status').textContent=manual?'Status hentet.':'';
      $('binding-read-status').textContent=manual?'Computerlisten er opdateret.':'';
    }catch(error){
      if(!active||epoch!==generation||read!==readSequence)return;
      stale=true;
      $('updates-read-status').textContent=error.status===401?'Log ind igen for at se opdateringer.':'Status kunne ikke hentes. Tjek forbindelsen og prøv igen.';
      showWaitingComputers(0);
      $('binding-read-status').textContent=error.status===401?'Log ind igen for at se computerlisten.':'Computerlisten kunne ikke hentes. Tjek forbindelsen, og hent listen igen.';
      sync();
    }
  }
  async function send(command){
    if(!active||busy)return;
    const binding=command.path===bindingPath, status=feedbackFor(command.path);
    const retry=retryFor(command.path);
    const bindingHadFocus=binding && ($('binding-content').contains(document.activeElement)||document.activeElement===retry);
    const computerOrder=command.path==='/api/admin/updates';
    const orderHadFocus=computerOrder && (document.activeElement===$('send-computer-update')||document.activeElement===retry);
    busy=true;pending=command;readSequence++;persist();sync();
    if(binding){
      status.textContent=`Tilknytter ${command.body.device} …`;
      if(bindingHadFocus&&status.getClientRects().length)status.focus({preventScroll:true});
    }else if(computerOrder){
      status.textContent='Sender bestillingen …';
      if(orderHadFocus&&status.getClientRects().length)status.focus({preventScroll:true});
    }
    try{
      const receipt=await request(command.path,command.body);
      const isSource=command.path==='/api/admin/updates/refresh';
      if(receipt.command_id!==command.body.command_id||receipt.schema!==1||(isSource?receipt.accepted!==true:!Number.isSafeInteger(receipt.revision)))throw Error('unreadable_response');
      pending=null;persist();stale=true;
      if(binding)status.textContent=`${command.body.device} er tilknyttet som ${roles[command.body.role]}.`;
      else if(isSource)status.textContent='Søgningen er bestilt.';
      else if(command.path.endsWith('/cancel-migration'))status.textContent='Genforsøg er stoppet på serveren. En igangværende installation kan stadig blive afsluttet. Hent computerens status, før du bestiller igen.';
      else status.textContent='Bestillingen er gemt. Afventer svar fra '+computerCount(command.body.devices.length)+'.';
    }catch(error){
      if(command.path==='/api/admin/updates/refresh' && error.status===503 &&
        ['update_source_disabled','update_source_unavailable'].includes(error.message)){
        pending=null;persist();
        status.textContent='Søgningen kan ikke startes lige nu.';
      }else if(error.status>=400&&error.status<500&&error.status!==401){pending=null;persist();stale=true;status.textContent=({
        update_revision_conflict:binding?'Computerlisten er ændret. Tjek den nye liste, og vælg igen.':'Bestillingen er ændret. Tjek den nye status, og vælg igen.',
        migration_not_pending:'Skiftet til Appkataloget er allerede afsluttet eller stoppet.',
        updater_bridge_required:'Opdatér først opdateringstjenesten på de valgte computere.',
        legacy_core_baseline_required:'Elevsystemet skal først opdateres på de valgte computere. Kontakt en IT-ansvarlig.',
        legacy_scratch_suppressed:'Brug Appkataloget til Scratch på disse computere.',
        migration_pending_apps:'Der er appbestillinger i gang. Vent, til computerne har svaret.',
        migration_in_progress:'Computeren er allerede ved at skifte til apps fra Appkataloget.'
      }[error.message] || (binding?'Enheden kunne ikke tilknyttes. Tjek enhedslisten, og prøv igen.':'Opdateringen blev afvist. Tjek de valgte computere, eller kontakt en IT-ansvarlig.'));}
      else status.textContent=unknownFor(command.path);
    }finally{busy=false;sync();}
    if(pending&&active&&retry.getClientRects().length&&(!binding||document.activeElement===status||document.activeElement===document.body))retry.focus();
    if(!pending){
      if(active && document.activeElement===document.body && status.getClientRects().length){status.tabIndex=-1;status.focus({preventScroll:true});}
      await refresh();
      if(!binding)await refreshSource();
    }
  }
  function selectedOrder(){
    const form=$('simple-order');
    if(!active || busy || pending || stale || !state || !form)return null;
    const release=state.catalog.find(r=>r.manifest_sha256===form.elements.release.value && studentRelease(r));
    const devices=[...form.querySelectorAll('[name=device]:checked')].map(input=>input.value);
    if(!release || !devices.length)return null;
    const targets=devices.map(name=>state.devices.find(d=>d.device===name));
    if(targets.some(device=>!device || !eligible(device,release)))return null;
    // Contact timestamps change during polling without changing the order.
    return {version:release.version,platform:release.platform,
      installed:targets.map(device=>device.installed.find(item=>item.component===release.component)?.version),
      body:{expected_revision:state.revision,devices,component:release.component,
        manifest_sha256:release.manifest_sha256,rollback_manifest_sha256:null}};
  }
  function currentReview(){
    return orderDialog.open && review && JSON.stringify(review)===JSON.stringify(selectedOrder());
  }
  function closeReview(target){
    review=null;
    orderDialog.close();
    $(target)?.focus();
  }
  function expireReview(){
    $('updates-status').textContent='Opdateringen blev ikke sendt. Tjek den aktuelle status, og vælg igen.';
    $('updates-status').tabIndex=-1;
    closeReview('updates-status');
  }
  $('computer-update-confirm-cancel').addEventListener('click',()=>closeReview('send-computer-update'));
  orderDialog.addEventListener('cancel',event=>{event.preventDefault();closeReview('send-computer-update');});
  window.addEventListener('hashchange',()=>{if(review)closeReview();});
  $('computer-update-confirm-form').addEventListener('submit',event=>{
    event.preventDefault();
    if(!review)return;
    if(!currentReview()){expireReview();return;}
    const body=review.body;
    closeReview('send-computer-update');
    void send({path:'/api/admin/updates',body:{...body,command_id:crypto.randomUUID()}});
  });
  $('updates-content').addEventListener('submit',event=>{
    event.preventDefault();if(busy||pending||stale||!state)return;
    const form=event.target;
    if(form.dataset.cancelMigration!==undefined){
      const device=state.devices.find(d=>d.device===form.dataset.cancelMigration);
      if(!device?.migration){$('updates-status').textContent='Overgangen er ikke længere afventende. Hent status igen.';return;}
      void send({path:'/api/admin/updates/cancel-migration',body:{command_id:crypto.randomUUID(),expected_revision:state.revision,
        device:device.device,core_manifest_sha256:device.migration.core_manifest_sha256,migration_revision:device.migration.revision}});return;
    }
    if(form.id!=='simple-order' || review)return;
    review=selectedOrder();
    if(!review){$('updates-status').textContent='Vælg en opdatering og mindst én computer, den passer til.';return;}
    const {devices,component}=review.body;
    $('computer-update-confirm-detail').textContent=releaseLabel({component,version:review.version})+' til '+computerCount(devices.length)+'.';
    $('computer-update-confirm-help').textContent='Bed eleverne gemme deres arbejde først. Under installationen genstarter elevsystemet. Arbejde, der ikke er gemt, kan gå tabt.';
    $('computer-update-confirm-targets').replaceChildren(...devices.map(name=>{
      const item=document.createElement('li');item.textContent=name;return item;
    }));
    orderDialog.showModal();
    $('computer-update-confirm-cancel').focus();
  });
  $('binding-content').addEventListener('submit',event=>{
    event.preventDefault();
    if(busy||pending||stale||!state)return;
    const form=event.target;
    const role=form.elements.role.value, platform=role==='student'?'debian-amd64':'windows-amd64';
    void send({path:bindingPath,body:{command_id:crypto.randomUUID(),expected_revision:state.revision,device:form.dataset.bind,role,platform}});
  });
  $('binding-refresh').addEventListener('click',()=>void refresh(true));
  $('binding-retry').addEventListener('click',()=>{if(pending?.path===bindingPath)void send(pending);});
  $('updates-refresh').addEventListener('click',()=>{void refresh(true);void refreshSource();});
  $('source-refresh').addEventListener('click',()=>{if(!busy&&!pending&&source?.enabled)void send({path:'/api/admin/updates/refresh',body:{command_id:crypto.randomUUID()}});});
  $('updates-retry-request').addEventListener('click',()=>{if(pending&&pending.path!==bindingPath)void send(pending);});
  async function poll(epoch){await Promise.all([refresh(),refreshSource()]);if(active&&epoch===generation)timer=setTimeout(()=>void poll(epoch),15000);}
  window.UpdateAdmin={
    start(){
      window.ServerUpdate?.start();if(active)return;active=true;generation++;
      if(pending)feedbackFor(pending.path).textContent=unknownFor(pending.path);
      void poll(generation);sync();
    },
    stop(){
      window.ServerUpdate?.stop();active=false;generation++;clearTimeout(timer);stale=true;
      if(review)closeReview();
      bindingKey=null;$('binding-content').replaceChildren();showWaitingComputers(0);
      if($('binding-instructions'))$('binding-instructions').hidden=true;
      if($('binding-help'))$('binding-help').open=false;
      $('binding-read-status').textContent='Henter computerlisten …';$('binding-feedback').textContent='';sync();
      if(enrollmentForm){
        clearEnrollmentCode();enrollmentMessage('');issuingCode=false;
        enrollmentForm.reset();$('enrollment-computer').readOnly=false;
        $('enrollment-computer').removeAttribute('aria-invalid');$('enrollment-submit').removeAttribute('aria-disabled');
        $('enrollment-revoke-confirm').close();$('enrollment-revoke').open=false;
        downloadingConnection=false;$('school-connection-download').removeAttribute('aria-disabled');
        $('enrollment-device').replaceChildren(new Option('Henter computere …',''));
        $('enrollment-device').disabled=$('enrollment-revoke-open').disabled=true;
        for(const id of ['enrollment-revoke-status','school-connection-status','enrollment-check-status'])$(id).textContent='';
      }
    },
  };
})();

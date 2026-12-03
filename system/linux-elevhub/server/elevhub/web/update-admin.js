/* Teacher-authorized update requests; no device credentials in the browser. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const names = {studentcore:'Elevsystem',scratch:'Scratch',datatraener:'Datatræner',matchbox:'Vinduesstyring',updater:'Opdateringstjeneste',server:'Hovedserver',laser:'Laserstation'};
  const roles = {student:'Elevcomputer',server:'Hovedserver',laser_station:'Laserstation'};
  const storage = 'makervaerkstedet.simple-update.pending.v1';
  const sourceDisabled='Søgning efter nye opdateringer er slået fra på serveren. Bed skolens IT-ansvarlige om at slå den til.';
  const sourceUnavailable='Serveren kan ikke søge efter opdateringer lige nu. Prøv igen senere.';
  const unknownResult = 'Svaret mangler. Vælg “Tjek min bestilling” for at få svar på det, du allerede har sendt.';
  let active=false, busy=false, stale=true, timer, generation=0, state=null, source=null, pending=null;
  try {
    const saved=JSON.parse(sessionStorage.getItem(storage)||'null');
    if (saved && ['/api/admin/updates','/api/admin/updates/bind','/api/admin/updates/refresh','/api/admin/updates/cancel-migration'].includes(saved.path) && /^[a-f0-9-]{36}$/.test(saved.body?.command_id || '')) pending=saved;
  } catch { /* An invalid saved request is never sent. */ }
  function persist(){try{if(pending)sessionStorage.setItem(storage,JSON.stringify(pending));else sessionStorage.removeItem(storage);}catch{/* Same-page retry remains available. */}}
  const eligible = (device,release) => release && device.role===release.role && device.platform===release.platform;
  const computerCount = count => count===1 ? '1 computer' : count+' computere';
  const date = value => {
    const time=new Date(value);
    return value && Number.isFinite(time.getTime()) ? time.toLocaleString('da-DK',{dateStyle:'short',timeStyle:'short'}) : '';
  };
  function sync(){
    $('updates-retry-request').hidden=!pending;
    $('updates-retry-request').disabled=busy || !active;
    $('updates-refresh').disabled=busy;
    $('source-refresh').disabled=busy || !!pending || !active || !source?.enabled || source.state==='refreshing';
    const locked=!active || busy || !!pending || stale;
    $('updates-content').querySelectorAll('button,select,input').forEach(el=>{el.disabled=locked;});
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
  }
  async function request(path,body){
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),10000);
    try{
      const response=await fetch(path,{cache:'no-store',redirect:'error',credentials:'same-origin',signal:controller.signal,...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
      let data; try{data=await response.json();}catch{throw new Error('unreadable_response');}
      if(!response.ok){const error=new Error(typeof data.error==='string'?data.error:'unknown_error');error.status=response.status;throw error;}
      return data;
    }finally{clearTimeout(timeout);}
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
  function render(){
    const root=$('updates-content'), previous=$('update-release')?.value || '';
    const focus=root.contains(document.activeElement)?document.activeElement.id:'';
    const opened=[...root.querySelectorAll('details[open]')].map(d=>d.id);
    const checked=new Set([...root.querySelectorAll('[name=device]:checked')].map(input=>input.value));
    const bindings=new Map([...root.querySelectorAll('[data-bind]')].map(f=>[f.dataset.bind,f.elements.role.value]));
    const releases=state.catalog.filter(r=>r.orderable===true && !r.rollback_required && r.role==='student');
    const chosen=releases.find(r=>r.manifest_sha256===previous) || (releases.length===1 ? releases[0] : null);
    if(previous && chosen?.manifest_sha256!==previous)checked.clear();
    const label=r=>escape(names[r.component]||r.component)+' '+escape(r.version);
    const releaseField=releases.length===1
      ? `<input type="hidden" name="release" id="update-release" value="${escape(chosen.manifest_sha256)}"><p><b>Opdatering:</b> ${label(chosen)}</p>`
      : `<label for="update-release">Hvad skal opdateres?</label> <select required name="release" id="update-release"><option value="">Vælg en opdatering</option>${releases.map(r=>`<option value="${escape(r.manifest_sha256)}"${r===chosen?' selected':''}>${label(r)}</option>`).join('')}</select>`;
    const students=state.devices.filter(d=>d.role==='student');
    const compatible=students.filter(d=>eligible(d,chosen));
    const selectAll=compatible.length>1 ? `<label class="device-choice"><input type="checkbox" id="update-all-computers"> Vælg alle ${compatible.length} computere</label>` : '';
    const checks=compatible.map(d=>`<label class="device-choice"><input type="checkbox" name="device" id="update-pc-${escape(d.device)}" value="${escape(d.device)}" ${checked.has(d.device)?'checked':''}> ${escape(d.device)}</label>`).join('');
    const choices=chosen ? checks ? '<fieldset><legend>Vælg elevcomputere</legend>'+selectAll+checks+'</fieldset>' : '<p>Ingen af de tilknyttede elevcomputere kan modtage denne opdatering.</p>' : '';
    const form=releases.length && students.length ? `<form id="simple-order">${releaseField}${choices}<button class="btn primary primaer" id="send-computer-update" type="submit">Send opdatering</button></form>`
      : students.length ? '<p>Der er ingen godkendte opdateringer til elevcomputerne lige nu.</p>' : '<p>Ingen elevcomputere er tilknyttet endnu.</p>';
    const unbound=state.unbound_devices.map(d=>`<form data-bind="${escape(d)}"><label for="bind-role-${escape(d)}">${escape(d)}</label> <select id="bind-role-${escape(d)}" name="role" aria-label="Type for ${escape(d)}"><option value="student">Elevcomputer</option><option value="server">Hovedserver</option><option value="laser_station">Laserstation</option></select> <button id="bind-pc-${escape(d)}" class="btn sekundaer" type="submit">Tilknyt computer</button></form>`).join('');
    const otherDevices=state.devices.filter(d=>d.role!=='student');
    const stationRelease=state.catalog.find(r=>r.role==='laser_station' && r.platform==='windows-amd64' && !r.rollback_required);
    const others=otherDevices.length||stationRelease?`<details id="other-device-status"><summary id="other-device-summary">Server og laserstationer</summary>${stationRelease?'<p>En separat laserstation opdateres på stationen med installationsfilen til version '+escape(stationRelease.version)+'.</p>':''}${otherDevices.map(deviceCard).join('')}</details>`:'';
    const warnings=state.catalog_errors.map(e=>escape(names[e.component]||e.component||'Opdatering')+' · '+escape(e.code||'ukendt fejl')).join('<br>');
    root.innerHTML=`<section class="system-liste"><h3>Send en opdatering</h3>${form}</section>${unbound?`<details id="unbound-computers"><summary id="unbound-summary">Tilknyt nye computere (${state.unbound_devices.length})</summary>${unbound}</details>`:''}${students.length?`<section><h3>Status på elevcomputerne</h3>${students.map(deviceCard).join('')}</section>`:''}${others}${warnings?`<details id="release-errors"><summary id="release-error-summary">Nogle opdateringer kunne ikke godkendes</summary><p>Søg igen, eller giv en IT-ansvarlig disse oplysninger.</p><p>${warnings}</p></details>`:''}`;
    for(const f of root.querySelectorAll('[data-bind]'))if(bindings.has(f.dataset.bind))f.elements.role.value=bindings.get(f.dataset.bind);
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
    if(!active||busy)return;const epoch=generation;
    try{
      const next=await request('/api/admin/updates');
      if(!active||epoch!==generation)return;
      if(next.schema!==1||!Number.isSafeInteger(next.revision)||!Array.isArray(next.devices)||!Array.isArray(next.catalog)||!Array.isArray(next.catalog_errors)||!Array.isArray(next.unbound_devices))throw Error('unreadable_response');
      const changed=JSON.stringify(next)!==JSON.stringify(state);
      state=next;stale=false;if(changed)render();else sync();
      if(pending && !busy && $('updates-status').textContent!==unknownResult)$('updates-status').textContent=unknownResult;
      $('updates-read-status').textContent=manual?'Status hentet.':'';
    }catch(error){if(!active||epoch!==generation)return;stale=true;$('updates-read-status').textContent=error.status===401?'Log ind igen for at se opdateringer.':'Status kunne ikke hentes. Tjek forbindelsen og prøv igen.';sync();}
  }
  async function send(command){
    if(!active||busy)return;busy=true;pending=command;persist();sync();
    try{
      const receipt=await request(command.path,command.body);
      const isSource=command.path==='/api/admin/updates/refresh';
      if(receipt.command_id!==command.body.command_id||receipt.schema!==1||(isSource?receipt.accepted!==true:!Number.isSafeInteger(receipt.revision)))throw Error('unreadable_response');
      pending=null;persist();stale=true;$('updates-status').textContent=command.path.endsWith('/cancel-migration')?'Genforsøg er stoppet på serveren. En igangværende installation kan stadig blive afsluttet. Hent computerens status, før du bestiller igen.':isSource?'Søgningen er bestilt.':command.path.endsWith('/bind')?'Computeren er tilknyttet.':'Bestillingen er gemt. Afventer svar fra '+computerCount(command.body.devices.length)+'.';
    }catch(error){
      if(command.path==='/api/admin/updates/refresh' && error.status===503 &&
        ['update_source_disabled','update_source_unavailable'].includes(error.message)){
        pending=null;persist();
        $('updates-status').textContent='Søgningen kan ikke startes lige nu.';
      }else if(error.status>=400&&error.status<500&&error.status!==401){pending=null;persist();stale=true;$('updates-status').textContent=({
        update_revision_conflict:'Bestillingen er ændret. Tjek den nye status, og vælg igen.',
        migration_not_pending:'Skiftet til Appkataloget er allerede afsluttet eller stoppet.',
        updater_bridge_required:'Opdatér først opdateringstjenesten på de valgte computere.',
        legacy_core_baseline_required:'Elevsystemet skal først opdateres på de valgte computere. Kontakt en IT-ansvarlig.',
        legacy_scratch_suppressed:'Brug Appkataloget til Scratch på disse computere.',
        migration_pending_apps:'Der er appbestillinger i gang. Vent, til computerne har svaret.',
        migration_in_progress:'Computeren er allerede ved at skifte til apps fra Appkataloget.'
      }[error.message] || 'Opdateringen blev afvist. Tjek de valgte computere, eller kontakt en IT-ansvarlig.');}
      else $('updates-status').textContent=unknownResult;
    }finally{busy=false;sync();}
    if(pending&&active)$('updates-retry-request').focus();
    if(!pending){await refresh();await refreshSource();if(active && document.activeElement===document.body){$('updates-status').tabIndex=-1;$('updates-status').focus({preventScroll:true});}}
  }
  $('updates-content').addEventListener('submit',event=>{
    event.preventDefault();if(busy||pending||stale||!state)return;
    const form=event.target;
    if(form.dataset.cancelMigration!==undefined){
      const device=state.devices.find(d=>d.device===form.dataset.cancelMigration);
      if(!device?.migration){$('updates-status').textContent='Overgangen er ikke længere afventende. Hent status igen.';return;}
      void send({path:'/api/admin/updates/cancel-migration',body:{command_id:crypto.randomUUID(),expected_revision:state.revision,
        device:device.device,core_manifest_sha256:device.migration.core_manifest_sha256,migration_revision:device.migration.revision}});return;
    }
    if(form.dataset.bind!==undefined){
      const role=form.elements.role.value, platform=role==='student'?'debian-amd64':'windows-amd64';
      void send({path:'/api/admin/updates/bind',body:{command_id:crypto.randomUUID(),expected_revision:state.revision,device:form.dataset.bind,role,platform}});return;
    }
    if(form.id!=='simple-order')return;
    const release=state.catalog.find(r=>r.manifest_sha256===form.elements.release.value&&r.orderable===true&&!r.rollback_required&&r.role==='student');
    const devices=[...form.querySelectorAll('[name=device]:checked')].map(x=>x.value);
    if(!release||!devices.length){$('updates-status').textContent='Vælg en udgivelse og mindst én computer.';return;}
    if(devices.some(name=>{const d=state.devices.find(x=>x.device===name);return !d||d.role!==release.role||d.platform!==release.platform;})){$('updates-status').textContent='Udgivelsen passer ikke til alle valgte computere. Vælg computere med samme rolle og platform.';return;}
    void send({path:'/api/admin/updates',body:{command_id:crypto.randomUUID(),expected_revision:state.revision,devices,component:release.component,manifest_sha256:release.manifest_sha256,rollback_manifest_sha256:null}});
  });
  $('updates-refresh').addEventListener('click',()=>{void refresh(true);void refreshSource();});
  $('source-refresh').addEventListener('click',()=>{if(!busy&&!pending&&source?.enabled)void send({path:'/api/admin/updates/refresh',body:{command_id:crypto.randomUUID()}});});
  $('updates-retry-request').addEventListener('click',()=>{if(pending)void send(pending);});
  async function poll(epoch){await Promise.all([refresh(),refreshSource()]);if(active&&epoch===generation)timer=setTimeout(()=>void poll(epoch),15000);}
  window.UpdateAdmin={start(){window.ServerUpdate?.start();if(active)return;active=true;generation++;if(pending)$('updates-status').textContent=unknownResult;void poll(generation);sync();},stop(){window.ServerUpdate?.stop();active=false;generation++;clearTimeout(timer);sync();}};
})();

/* School-selected software; successful requests are never installed status. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id), endpoint='/api/admin/apps';
  const esc = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const key='mkv.app-order.v1';
  let active=false,epoch=0,readSequence=0,timer,busy=false,stale=true,state=null,pending=null,confirmation=null,last='';
  const selected=new Set();let defaultDraft=null, returnFocus='', showOrders=false;
  try {const saved=JSON.parse(sessionStorage.getItem(key)||'null');if(saved&&[endpoint+'/order',endpoint+'/defaults'].includes(saved.path)&&/^[a-f0-9-]{36}$/.test(saved.body?.command_id||''))pending=saved;}catch{}
  function persist(){try{if(pending)sessionStorage.setItem(key,JSON.stringify(pending));else sessionStorage.removeItem(key);}catch{}}
  const missingReceipt='Svaret mangler. Vælg “Tjek min bestilling” for at få svar.';
  function message(text){if($('apps-status').textContent!==text)$('apps-status').textContent=text;}
  function readStatus(text){if($('apps-read-status').textContent!==text)$('apps-read-status').textContent=text;}
  const computerCount=count=>count===1?'1 computer':count+' computere';
  const actions={install:'Installér',update:'Opdatér',remove:'Fjern'};
  const commandLabel=(action,count)=>`${actions[action]} ${action==='remove'?'fra':'på'} ${computerCount(count)}`;
  async function request(path,body){
    const response=await fetch(path,{credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    const value=await response.json();if(!response.ok){const error=Error(value.error||'request_failed');error.status=response.status;throw error;}return value;
  }
  const isReady=device=>device.capable && device.inventory_known;
  const readyDevices=()=>state.devices.filter(isReady);
  function devices(){return (state?.devices||[]).filter(d=>selected.has(d.device));}
  function inventory(device,id){return device.installed.find(item=>item.id===id);}
  function present(device,id){const item=inventory(device,id);return item&&item.state!=='absent';}
  function targets(app,action){
    return devices().filter(d=>{
      if(action==='remove')return present(d,app.id);
      if(action==='install')return !present(d,app.id);
      const current=inventory(d,app.id);
      return current?.state==='installed' && (Array.isArray(d.update_ids)
        ? d.update_ids.includes(app.id) : current.version!==app.version);
    }).map(d=>d.device);
  }
  function updateNotice(){
    const labels=new Set();
    if(active && !stale && !pending && state?.catalog_sha256 && !state.catalog_errors.length){
      const ids=new Set(readyDevices().flatMap(d=>Array.isArray(d.update_ids)?d.update_ids:[]));
      for(const {descriptor:app,retired} of state.catalog){
        if(!retired && ids.has(app.id))labels.add(app.navn+' '+app.version);
      }
    }
    window.UpdateNotice?.set('apps',[...labels]);
  }
  function sync(){
    updateNotice();
    const locked=!active||busy||!!pending||stale;
    $('apps-retry').hidden=!pending||busy;$('apps-retry').disabled=!active||busy;
    $('apps-refresh').disabled=busy;
    $('apps-content').querySelectorAll('input:not(#app-search),button').forEach(el=>el.disabled=locked||el.dataset.unavailable==='true');
    const changed=confirmation && confirmation.body.expected_revision!==state?.revision;
    $('apps-confirm-submit').disabled=locked || !!changed;
    if(changed && $('apps-confirm').open){
      $('apps-confirm-target-block').hidden=true;
      $('apps-confirm-detail').textContent='Status har ændret sig. Luk vinduet, og tjek de valgte computere igen.';
    }
  }
  function card(entry,scope){
    const app=entry.descriptor,installed=scope.filter(d=>present(d,app.id));
    const partial=installed.filter(d=>inventory(d,app.id)?.state==='incomplete').length;
    const unknown=scope.filter(d=>!d.inventory_known).length;
    const coverage=scope.length===1 ? (unknown?'Appstatus er ukendt på 1 computer':partial?'Installationen er ufuldstændig':installed.length?'Appen er installeret':'Appen er ikke installeret') :
      `${unknown?'Mindst ':''}${installed.length} af ${scope.length} ${selected.size?'valgte':'tilknyttede'} computere har appen${partial?` · ${partial} med ufuldstændig installation`:''}${unknown?`. Appstatus er ukendt på ${computerCount(unknown)}`:''}`;
    const detail=scope.length?coverage+'.':'Ingen computere har rapporteret endnu.';
    const blocked=devices().some(d=>!isReady(d));
    const commands=Object.keys(actions).map(action=>{
      const names=targets(app,action);if(!names.length||entry.retired&&action!=='remove')return '';
      const button=`<button id="app-${esc(app.id)}-${action}" type="button" class="${action==='remove'?'sekundaer':'primaer'}" data-app="${esc(app.id)}" data-action="${action}" data-unavailable="${blocked}">${commandLabel(action,names.length)}</button>`;
      return action==='remove'?`<details class="app-remove"><summary id="remove-options-${esc(app.id)}">Fjern appen</summary>${button}</details>`:button;
    }).join('');
    const versions=installed.map(d=>`${d.device}: ${inventory(d,app.id).version||'version ukendt'}`).join(' · ');
    // offline = usable without the school server; kraever_internet = needs the internet itself.
    const reach=app.kraever_internet?(app.offline?'Kræver internetforbindelse':'Kræver internetforbindelse og forbindelse til skoleserveren')
      :app.offline?'Kan bruges uden internet':'Kræver forbindelse til skoleserveren';
    return `<article class="catalog-card" data-catalog-app="${esc(app.id)}"><h4>${esc(app.navn)}</h4><p>${esc(app.description)}</p><p class="catalog-version">${entry.retired?'Udgået af kataloget':'Tilgængelig version '+esc(app.version)} · ${reach}</p><p>${esc(detail)}</p>${commands?`<div class="admin-actions">${commands}</div>`:''}${versions?`<details><summary id="app-versions-${esc(app.id)}">Versioner på computere</summary><p>${esc(versions)}</p></details>`:''}</article>`;
  }
  function render(){
    if(!state)return;
    const container=$('apps-content'),focus=container.contains(document.activeElement)?document.activeElement.id:null;
    const detailKey=node=>(node.closest('[data-catalog-app]')?.dataset.catalogApp||'')+'|'+node.querySelector('summary')?.textContent;
    const opened=new Set([...container.querySelectorAll('details[open]')].map(detailKey));
    const pickerOpen=$('app-device-picker')?.open ?? true;
    const known=new Set(state.devices.map(d=>d.device));
    for(const device of selected)if(!known.has(device))selected.delete(device);
    const scope=selected.size?devices():state.devices;
    const installed=state.catalog.filter(e=>scope.some(d=>present(d,e.descriptor.id)));
    const partlyInstalled=installed.some(e=>scope.some(d=>!present(d,e.descriptor.id)));
    const available=state.catalog.filter(e=>!e.retired&&!installed.includes(e));
    const checks=state.devices.map(d=>`<label class="device-choice"><input id="app-device-${esc(d.device)}" type="checkbox" name="app-device" value="${esc(d.device)}" ${selected.has(d.device)?'checked':''}> <span><strong>${esc(d.device)}</strong><small>${!d.inventory_known?'Afventer første appstatus':d.capable?'Klar':'Appstyring er ikke klar'}${!isReady(d)&&d.last_seen?' · Seneste svar '+esc(new Date(d.last_seen).toLocaleString('da-DK')):''}</small></span></label>`).join('');
    const errors=state.catalog_errors.length?'<p class="fejl">Nogle apps mangler i kataloget. Kontakt en IT-ansvarlig, hvis de fortsat mangler.</p>':'';
    const unavailable=devices().filter(d=>!isReady(d));
    const guidance=[];
    if(unavailable.some(d=>!d.inventory_known))guidance.push('Tænd computere, der afventer første appstatus, og forbind dem til skolens netværk.');
    if(unavailable.some(d=>d.inventory_known && !d.capable))guidance.push('Kontrollér opdateringstjenesten under <a id="app-go-computers" href="#opdateringer">Elevsystem</a>.');
    if(unavailable.length && unavailable.length<selected.size)guidance.push('Fjern markeringen ved '+unavailable.map(d=>esc(d.device)).join(', ')+' for at fortsætte med de klare computere.');
    const selectHelp=guidance.join(' ');
    const jobs=state.jobs.slice(0,24).map(j=>`<li><strong>${esc(state.catalog.find(e=>e.descriptor.id===j.app_id)?.descriptor.navn||j.app_id)}</strong> · ${esc(j.device)} · ${{install:'Installation',update:'Opdatering',remove:'Afinstallation'}[j.action]}: ${{queued:'bestilt, afventer computer',succeeded:'computeren har meldt færdig',failed:'mislykkedes. Tjek computeren og hent status igen',superseded:'afløst af en nyere bestilling'}[j.state]||'status ukendt'}</li>`).join('');
    const history=jobs?`<details id="app-order-history"><summary id="app-jobs-summary">Seneste appbestillinger</summary><ul class="app-job-list">${jobs}</ul></details>`:'';
    const defaults=defaultDraft||new Set(state.defaults);
    const choices=state.catalog.filter(e=>!e.retired).map(e=>`<label class="device-choice"><input id="default-app-${esc(e.descriptor.id)}" type="checkbox" name="default-app" value="${esc(e.descriptor.id)}" ${defaults.has(e.descriptor.id)?'checked':''}> ${esc(e.descriptor.navn)}</label>`).join('');
    const ready=readyDevices();
    const group=ready.length>1 ? `<label class="device-choice app-select-ready"><input type="checkbox" id="app-select-ready"> <span>Vælg alle, der er klar (${ready.length})</span></label>` : '';
    const picker=checks
      ? `<details id="app-device-picker"${pickerOpen?' open':''}>
          <summary id="app-device-summary">Vælg elevcomputere <span>${selected.size} valgt</span></summary>
          <fieldset><legend class="sr-only">Vælg elevcomputere</legend>${group}<div class="app-device-grid">${checks}</div></fieldset>
        </details>`
      : '<p>Ingen elevcomputere er tilknyttet. <a id="app-go-bind" href="#tilknyt-computere">Tilknyt computere</a>.</p>';
    $('app-targets').innerHTML=errors+picker+(selectHelp?`<p>${selectHelp}</p>`:'')+history;
    $('app-selection-helper').hidden=!checks;
    const selection=selected.size ? computerCount(selected.size)+' valgt.' : 'Vælg computere for at ændre deres apps.';
    if($('app-selection-count').textContent!==selection)$('app-selection-count').textContent=selection;
    $('app-change-computers').textContent=selected.size?'Skift computere':'Vælg computere';
    const selectReady=$('app-select-ready');
    if(selectReady){
      const count=ready.filter(d=>selected.has(d.device)).length;
      selectReady.checked=count===ready.length;
      selectReady.indeterminate=count>0 && count<ready.length;
    }
    $('app-results').innerHTML=`<section data-app-section aria-labelledby="installed-apps-title"><h3 id="installed-apps-title">${partlyInstalled?'Installeret på mindst én computer':'Installerede apps'}</h3><div class="catalog-grid">${installed.map(e=>card(e,scope)).join('')||'<p>Ingen apps er registreret installeret i dette udvalg.</p>'}</div></section><section data-app-section aria-labelledby="available-apps-title"><h3 id="available-apps-title">Kan installeres</h3><div class="catalog-grid">${available.map(e=>card(e,scope)).join('')||'<p>Der er ingen yderligere apps i det godkendte katalog.</p>'}</div></section>`;
    $('app-defaults-and-settings').innerHTML=`<details><summary id="app-defaults-summary">Apps til nye elevcomputere</summary><p>Disse valg installeres på nye tilknyttede computere, når opdateringstjenesten er klar. Eksisterende computere ændres gennem knapperne ovenfor.</p><form id="apps-defaults"><fieldset><legend>Standardvalg</legend>${choices||'<p>Afventer et godkendt katalog.</p>'}</fieldset><button id="app-defaults-save" class="sekundaer" type="submit" data-unavailable="${!state.catalog_sha256}">Gem standardvalg</button></form></details>`;
    $('app-catalog-browse').hidden=false;
    filterApps();
    sync();
    container.querySelectorAll('details').forEach(node=>{if(opened.has(detailKey(node)))node.open=true;});
    if(showOrders && $('app-order-history'))$('app-order-history').open=true;
    if(focus && focus!==document.activeElement?.id){
      const target=$(focus) || (focus==='app-select-ready' || focus.startsWith('app-device-') ? $('app-device-summary') : null);
      if(target && !target.disabled && !target.closest('[hidden]'))target.focus({preventScroll:true});
      else focusStatus();
    }
  }
  function filterApps(){
    const query=$('app-search').value.trim().toLocaleLowerCase('da-DK');
    const updates=$('app-filter').value==='updates';
    const filtered=Boolean(query || updates);
    let shown=0;
    for(const section of $('app-results').querySelectorAll('[data-app-section]')){
      let matches=0;
      for(const entry of section.querySelectorAll('[data-catalog-app]')){
        const name=entry.querySelector('h4').textContent.toLocaleLowerCase('da-DK');
        const ready=entry.querySelector('[data-action="update"][data-unavailable="false"]')!==null;
        entry.hidden=!name.includes(query) || (updates && !ready);
        if(!entry.hidden)matches++;
      }
      section.hidden=filtered && !matches;
      shown+=matches;
    }
    const summary=!filtered?'':shown?'Viser '+shown+(shown===1?' app.':' apps.')
      : updates && !selected.size?'Vælg mindst én elevcomputer for at se, hvilke apps der kan opdateres.'
      : query && updates?'Ingen apps, der matcher søgningen, kan opdateres på de valgte computere.'
      : query?'Ingen apps matcher din søgning.':'Der er ingen apps, som kan opdateres på de valgte computere lige nu.';
    if($('app-filter-summary').textContent!==summary)$('app-filter-summary').textContent=summary;
  }
  $('app-search').addEventListener('input',filterApps);
  $('app-filter').addEventListener('change',filterApps);
  $('app-change-computers').addEventListener('click',event=>{
    const picker=$('app-device-picker');
    if(!picker || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
    event.preventDefault();
    picker.open=true;$('app-device-summary').focus();
  });
  function focusStatus(){
    const target=$('apps-status').textContent?$('apps-status'):$('apps-title');
    target.tabIndex=-1;target.focus();
  }
  function closeConfirmation(){
    confirmation=null;$('apps-confirm').close();
    const origin=document.getElementById(returnFocus);
    if(origin && !origin.disabled)origin.focus({preventScroll:true});else focusStatus();
    returnFocus='';
  }
  async function refresh(manual=false){
    if(!active||busy)return;
    const run=epoch,sequence=++readSequence;
    try{
      const next=await request(endpoint);
      if(!active||run!==epoch||sequence!==readSequence)return;
      if(next.schema!==1||!Number.isSafeInteger(next.revision)||!Array.isArray(next.catalog)||!Array.isArray(next.devices)||!Array.isArray(next.jobs)||!Array.isArray(next.defaults)||!Array.isArray(next.catalog_errors))throw Error('invalid_response');
      state=next;stale=false;
      const encoded=JSON.stringify(next);
      if(encoded!==last){last=encoded;render();}else sync();
      readStatus(manual?'Appstatus hentet.':'');
    }catch(error){
      if(!active||run!==epoch||sequence!==readSequence)return;
      stale=true;
      readStatus(error.status===401?'Log ind igen for at se appkataloget.':'Appstatus kunne ikke hentes. Hent status igen, før du bestiller ændringer.');
      sync();
    }
  }
  async function send(command){
    if(!active||busy)return;
    const run=epoch,defaults=command.path.endsWith('/defaults');
    busy=true;pending=command;readSequence++;
    persist();
    message(defaults?'Gemmer standardvalget …':'Sender bestillingen …');
    focusStatus();sync();
    try{
      const receipt=await request(command.path,command.body);
      if(receipt.command_id!==command.body.command_id||!Number.isSafeInteger(receipt.revision))throw Error('invalid_response');
      pending=null;persist();stale=true;
      if(defaults)defaultDraft=null;
      else {showOrders=true;if($('app-order-history'))$('app-order-history').open=true;}
      if(active&&run===epoch)message(defaults?'Standardvalget er gemt.':'Bestillingen er gemt. Afventer svar fra '+computerCount(command.body.devices.length)+'.');
    }catch(error){
      if(error.status>=400&&error.status<500&&error.status!==401){
        pending=null;persist();stale=true;
        if(active&&run===epoch)message(error.status===409?'Status er ændret. Hent status og vælg handlingen igen.':'Bestillingen blev afvist. Kontrollér de valgte computere og hent status igen.');
      }else if(active&&run===epoch)message(error.status===401?'Log ind igen, og afklar derefter samme bestilling.':missingReceipt);
    }finally{busy=false;sync();}
    if(active && run===epoch){
      if(pending){
        if(document.activeElement===$('apps-status') || document.activeElement===document.body)$('apps-retry').focus();
      }else await refresh();
    }
  }
  $('apps-content').addEventListener('change',event=>{
    const input=event.target;
    if(input.name==='app-device'){
      if(input.checked)selected.add(input.value);
      else selected.delete(input.value);
      render();
    }else if(input.id==='app-select-ready'){
      for(const device of readyDevices()){
        if(input.checked)selected.add(device.device);
        else selected.delete(device.device);
      }
      render();
    }else if(input.name==='default-app'){
      defaultDraft=new Set([...$('apps-content').querySelectorAll('[name=default-app]:checked')].map(x=>x.value));
    }
  });
  $('apps-content').addEventListener('click',event=>{
    const button=event.target.closest('[data-action]');if(!button||busy||pending||stale)return;
    const entry=state.catalog.find(e=>e.descriptor.id===button.dataset.app);if(!entry)return;
    const action=button.dataset.action,names=targets(entry.descriptor,action);if(!names.length)return;
    returnFocus=button.id;
    confirmation={path:endpoint+'/order',body:{command_id:crypto.randomUUID(),expected_revision:state.revision,devices:names,app_id:entry.descriptor.id,action,catalog_sha256:entry.catalog_sha256}};
    $('apps-confirm-title').textContent=actions[action]+' '+entry.descriptor.navn+'?';
    $('apps-confirm-submit').textContent=commandLabel(action,names.length);
    $('apps-confirm-detail').classList.toggle('update-warning',action==='update');
    $('apps-confirm-detail').textContent=action==='remove'?'Appen fjernes. Gemte projekter bevares.'
      : action==='update'?'Version '+entry.descriptor.version+'. Opdateringen kan kortvarigt afbryde appen og andre lokale værksteder på de valgte computere. Bed eleverne gemme deres arbejde og lukke værkstederne først.'
      : 'Version '+entry.descriptor.version+'. Bed eleverne gemme deres arbejde først.';
    $('apps-confirm-target-block').hidden=false;
    $('apps-confirm-targets-heading').textContent=computerCount(names.length);
    const targetsList=$('apps-confirm-targets');
    targetsList.replaceChildren(...names.map(name=>{
      const item=document.createElement('li');item.textContent=name;return item;
    }));
    if(names.length>6)targetsList.tabIndex=0;else targetsList.removeAttribute('tabindex');
    $('apps-confirm').showModal();$('apps-confirm-cancel').focus();
  });
  $('apps-content').addEventListener('submit',event=>{if(event.target.id!=='apps-defaults')return;event.preventDefault();if(busy||pending||stale)return;void send({path:endpoint+'/defaults',body:{command_id:crypto.randomUUID(),expected_revision:state.revision,catalog_sha256:state.catalog_sha256,apps:[...event.target.querySelectorAll('[name=default-app]:checked')].map(x=>x.value)}});});
  $('apps-confirm-form').addEventListener('submit',event=>{event.preventDefault();if(confirmation && !$('apps-confirm-submit').disabled){const command=confirmation;confirmation=null;$('apps-confirm').close();returnFocus='';void send(command);}});
  $('apps-confirm-cancel').onclick=closeConfirmation;
  $('apps-confirm').addEventListener('cancel',event=>{event.preventDefault();closeConfirmation();});
  $('apps-content').addEventListener('toggle',event=>{if(event.target.id==='app-order-history')showOrders=event.target.open;},true);
  $('apps-refresh').onclick=()=>void refresh(true);$('apps-retry').onclick=()=>pending&&void send(pending);
  async function poll(run){await refresh();if(active&&run===epoch)timer=setTimeout(()=>void poll(run),15000);}
  window.AppAdmin={start(){if(active)return;active=true;epoch++;if(pending)message(missingReceipt);void poll(epoch);sync();},stop(){active=false;stale=true;epoch++;clearTimeout(timer);if($('apps-confirm').open)$('apps-confirm').close();$('app-search').value='';$('app-filter').value='all';filterApps();sync();}};
})();

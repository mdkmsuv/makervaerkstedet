'use strict';
window.MakerspaceTasks = {mount(container, onAuthFailure) {
const $ = id => container.querySelector('#' + id);
const controllers = new Set();
const lifecycle = new AbortController();
let shown = false;
let state = {machines:[], workflows:[], jobs:[], observed_machines:[], templates:{}};
let busy = false, generation = 0, initialized = false;
let pollTimer = null, ageTimer = null, pollInFlight = false, machineDirty = false, workflowDirty = false, pageGone = false, loadSequence = 0;
let machineEditVersion = null, workflowEditVersion = null;
let uncertainCommand = null;
const setupOpeners = {};
const ACTIONS = ['machine.create','machine.update','workflow.create','workflow.edit','workflow.publish','workflow.rollback','job.create','job.advance'];
function text(value){ return value === null || value === undefined ? '' : String(value); }
function setError(message){ $('task-error').textContent = message || ''; }
function empty(parent, message){ parent.replaceChildren(); const p=document.createElement('p'); p.className='empty'; p.textContent=message; parent.append(p); }
function button(label, action, value){ const b=document.createElement('button'); b.type='button'; b.className='btn sekundaer'; b.textContent=label; if(action)b.dataset.action=action; if(value)b.dataset.value=value; return b; }
function api(path, data){
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),8000); controllers.add(controller); const g=generation;
  const request=fetch(path,{cache:'no-store',redirect:'error',signal:controller.signal,...(data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})})
    .then(async response=>{let payload;try{payload=await response.json()}catch{const e=new Error('Serverens svar kunne ikke læses.');if(!response.ok)e.status=response.status;throw e} if(!response.ok){const e=new Error(payload.error||'Serveren kunne ikke gennemføre handlingen.');e.status=response.status;throw e}return {payload,g};})
    .catch(e=>{if(e.name==='AbortError')throw new Error('Serveren svarede ikke i tide. Kontrollér status, før du prøver igen.');throw e;}).finally(()=>{clearTimeout(timer);controllers.delete(controller)});
  return request;
}
function editorIsActive(){
  return (machineDirty && !$('machine-form').closest('[hidden]')) ||
    (workflowDirty && !$('workflow-form').closest('[hidden]')) || container.contains(document.activeElement) && Boolean(document.activeElement.closest('form,button,select,input'));
}
async function load(options={}){
  const poll=options.poll===true;
  if(pageGone || (poll && (!shown || busy || editorIsActive() || pollInFlight)))return false;
  if(poll)pollInFlight=true; const sequence=++loadSequence;
  try { const result=await api('/api/makerspace/state'); if(result.g!==generation||sequence!==loadSequence)return false; if(poll && (busy || editorIsActive()))return false; state=result.payload||state; render(); if(!initialized){setError('');resetMachine();resetWorkflow();initialized=true} $('task-status').textContent='Opdateret kl. '+new Date().toLocaleTimeString('da-DK'); return true; }
  catch(e){if(sequence===loadSequence && !pageGone){$('task-status').textContent='Kan ikke hente ny status. Prøv igen.';if(e.status===401){generation++;onAuthFailure();}}throw e;}
  finally { if(poll)pollInFlight=false; }
}
function schedulePoll(){clearTimeout(pollTimer);if(pageGone||document.hidden||!shown)return;pollTimer=setTimeout(async()=>{try{await load({poll:true})}catch{}finally{schedulePoll()}},15000);pollTimer.unref?.()}
function workflowName(id){const w=state.workflows.find(item=>item.id===id);return w?w.name:'Ingen arbejdsgang';}
const KIND_LABELS={manual:'Manuel station','3d_print':'3D-print',laser:'Laser'}, ROLE_LABELS={operator:'Deltager',teacher:'Lærer'}, JOB_LABELS={active:'I gang',queued:'I kø',done:'Færdig'};
function renderSelects(){
  const machineWorkflow=$('machine-workflow'), jobMachine=$('job-machine'); const currentWorkflow=machineWorkflow.value, currentMachine=jobMachine.value;
  if (!machineDirty) {
    machineWorkflow.replaceChildren(new Option('Ingen arbejdsgang',''));
    state.workflows.filter(w=>w.kind==='manual').forEach(w=>machineWorkflow.add(new Option(w.name,w.id)));
    machineWorkflow.value=currentWorkflow;
  }
  jobMachine.replaceChildren(new Option('Vælg station','')); state.machines.filter(m=>m.enabled && state.workflows.some(w=>w.id===m.workflow_id&&w.active_revision)).forEach(m=>jobMachine.add(new Option(m.name,m.id))); jobMachine.value=currentMachine;
  const ready=jobMachine.options.length>1;
  $('job-empty').hidden=ready;
  $('job-form').hidden=!ready;
}
function renderMachines(){const root=$('machines');root.replaceChildren();if(!state.machines.length){empty(root,'Ingen manuelle stationer er registreret endnu.');return}state.machines.forEach(m=>{const card=document.createElement('article');card.className='item '+(m.enabled?'active':'');const h=document.createElement('h3');h.textContent=m.name;card.append(h);const p=document.createElement('p');p.textContent=m.location+' · '+(m.enabled?'Aktiv':'Inaktiv')+' · '+workflowName(m.workflow_id);card.append(p);const actions=document.createElement('div');actions.className='item-actions';const edit=button('Redigér','machine-edit',m.id);actions.append(edit);card.append(actions);root.append(card)})}
function workflowImpact(id){const manual=state.machines.filter(m=>m.workflow_id===id).length;const printers=state.printer_administration?.printers||[];const lasers=state.laser_administration?.stations||[];const knownPrinters=state.printer_administration?.status==='ok'&&Array.isArray(state.printer_administration?.printers),knownLasers=state.laser_administration?.status==='ok'&&Array.isArray(state.laser_administration?.stations);const printerCount=printers.filter(m=>m.workflow?.id===id).length;const laserCount=lasers.filter(m=>m.workflow?.id===id).length;const manualJobs=state.jobs.filter(j=>j.workflow_id===id&&j.status!=='done').length;const printJobs=(state.printer_administration?.workflow_jobs||[]).filter(j=>j.workflow_id===id&&j.status!=='done').length;const laserJobs=(state.laser_administration?.jobs||[]).filter(j=>j.workflow_id===id&&j.status!=='done').length;return {manual,printers:printerCount,lasers:laserCount,jobs:manualJobs+printJobs+laserJobs,unknownPrinters:!knownPrinters,unknownLasers:!knownLasers};}
function workflowChanges(id){
  const {manual,printers,lasers,jobs,unknownPrinters,unknownLasers}=workflowImpact(id);
  const notes=[];
  if(manual) notes.push(manual===1 ? '1 manuel station bruger ændringerne ved næste opgave.' :
    manual+' manuelle stationer bruger ændringerne ved næste opgave.');
  if(printers) notes.push(printers===1 ? 'Vælg også den nye revision på printeren.' :
    'Vælg også den nye revision på de '+printers+' printere.');
  if(lasers) notes.push(lasers===1 ? 'Vælg også den nye revision på laserstationen.' :
    'Vælg også den nye revision på de '+lasers+' laserstationer.');
  if(jobs) notes.push(jobs===1 ? '1 igangværende opgave beholder sin revision.' :
    jobs+' igangværende opgaver beholder deres revision.');
  if((unknownPrinters && !unknownLasers)||(unknownLasers && !unknownPrinters))
    notes.push(unknownPrinters ? 'Printerstatus er ukendt.' : 'Laserstatus er ukendt.');
  else if(unknownPrinters && unknownLasers) notes.push('Printer- og laserstatus er ukendt.');
  return notes.join(' ');
}
function renderWorkflows(){
  const root=$('workflows');
  root.replaceChildren();
  if(!state.workflows.length){empty(root,'Der er ingen arbejdsgange endnu.');return}
  state.workflows.forEach(w=>{
    const card=document.createElement('article');
    card.className='item '+(w.active_revision?'active':'');
    const heading=document.createElement('h3');
    heading.textContent=w.name;
    card.append(heading);
    const line=message=>{
      const p=document.createElement('p');
      p.textContent=message;
      card.append(p);
    };
    const draftCount=w.draft?.steps?.length || 0;
    const activeCount=w.active_steps?.length || 0;
    const draft=!w.active_revision || w.has_unpublished_changes;
    line((KIND_LABELS[w.kind]||'Ukendt type')+' · '+(w.active_revision ?
      'Aktiv revision '+w.active_revision+' · '+activeCount+' trin' : 'Kladde · '+draftCount+' trin'));
    if(w.active_revision && draft){
      line('Ny kladde med '+draftCount+' trin er klar til aktivering.');
      const impact=workflowChanges(w.id);
      if(impact)line(impact);
    }
    const actions=document.createElement('div');
    actions.className='item-actions';
    actions.append(button('Redigér','workflow-edit',w.id),button('Kopiér','workflow-copy',w.id));
    if(draft)actions.append(button('Aktivér','workflow-publish',w.id));
    card.append(actions);
    const earlier=(w.revisions||[]).filter(revision=>revision!==w.active_revision);
    if(earlier.length){
      const details=document.createElement('details');
      const summary=document.createElement('summary');
      summary.textContent='Andre revisioner';
      const choices=document.createElement('div');
      choices.className='item-actions';
      for(const revision of earlier.slice().reverse()){
        const rollback=button('Brug revision '+revision,'workflow-rollback',w.id);
        rollback.dataset.revision=revision;
        choices.append(rollback);
      }
      details.append(summary,choices);
      card.append(details);
    }
    root.append(card);
  });
}
function renderJobs(){const root=$('jobs');root.replaceChildren();if(!state.jobs.length){empty(root,'Ingen manuelle opgaver er startet endnu.');return}state.jobs.forEach(j=>{const card=document.createElement('article');card.className='item';const h=document.createElement('h3');h.textContent=j.title;card.append(h);const p=document.createElement('p');const machine=state.machines.find(m=>m.id===j.machine_id);const steps=Array.isArray(j.definition?.steps)?j.definition.steps:[];const step=steps[j.step_index];p.textContent=(machine?machine.name:'Ukendt station')+' · '+(JOB_LABELS[j.status]||'Status ukendt')+' · revision '+text(j.workflow_revision);card.append(p);if(step){const current=document.createElement('p');current.textContent='Aktuelt trin: '+text(step.label)+' · '+(ROLE_LABELS[step.role]||'Ukendt ansvar');card.append(current)}const actions=document.createElement('div');actions.className='item-actions';if(j.status!=='done'&&step){const next=button('Bekræft trin','job-advance',j.id);actions.append(next)}card.append(actions);root.append(card)})}
function observationTime(value){const date=typeof value==='number'&&Number.isFinite(value)?new Date(value*1000):typeof value==='string'?new Date(value):null;if(!date||Number.isNaN(date.valueOf())||date.getTime()>Date.now())return null;return date}
function observationAgeText(m){const date=observationTime(m.observed_at),age=date?Date.now()-date.getTime():null,stale=age===null||age>120000;return {text:'Observeret: '+(date?date.toLocaleString('da-DK'):'ukendt')+' · '+(age===null?'Alder ukendt':age<60000?'lige nu':Math.floor(age/60000)+' min siden')+(stale?' · Gammel eller ukendt status':''),stale}}
function updateObservationAges(){const root=$('observed');(state.observed_machines||[]).forEach((m,index)=>{const observed=root.children[index]?.children?.[2];if(!observed)return;const age=observationAgeText(m);observed.textContent=age.text;observed.className=age.stale?'stale-observation':''})}
function scheduleAgeRefresh(){clearTimeout(ageTimer);if(pageGone||!shown)return;ageTimer=setTimeout(()=>{updateObservationAges();scheduleAgeRefresh()},30000);ageTimer.unref?.()}
function renderObserved(){const root=$('observed');clearTimeout(ageTimer);root.replaceChildren();if(!state.observed_machines?.length){empty(root,'Ingen maskiner har sendt status endnu.');return}state.observed_machines.forEach(m=>{const card=document.createElement('article');card.className='item';const h=document.createElement('h3');h.textContent=m.name||m.id||'Ukendt maskine';card.append(h);const p=document.createElement('p');p.textContent=m.supported?'Kendt maskine · ':'Ukendt maskine · ';p.append(document.createTextNode(text(m.status === 'unknown' ? 'Fysisk status ukendt' : (m.online ? 'Online' : 'Offline'))+' · '+text(m.status||'Status ikke oplyst')));card.append(p);const observed=document.createElement('p');const age=observationAgeText(m);observed.textContent=age.text;observed.className=age.stale?'stale-observation':'';card.append(observed);root.append(card)});scheduleAgeRefresh()}
function render(){renderSelects();renderMachines();renderWorkflows();renderJobs();renderObserved();}
function showSetupEditor(type,title,opener) {
  setupOpeners[type]=opener;
  $(type+'-editor-title').textContent=title;
  $(type+'-form').hidden=false;
  $(type+'-reset').hidden=true;
  $(type+'-name').focus();
}
function closeSetupEditor(type) {
  const form=$(type+'-form');
  if (form.hidden) return;
  const restoreFocus=document.activeElement===document.body || form.contains?.(document.activeElement);
  form.hidden=true;
  const add=$(type+'-reset');
  add.hidden=false;
  const opener=setupOpeners[type];
  delete setupOpeners[type];
  if (restoreFocus) (opener?.isConnected && !opener.disabled ? opener : add).focus();
}
function resetMachine(){ machineEditVersion=null;$('machine-id').value='';$('machine-name').value='';$('machine-location').value='';$('machine-enabled').checked=false;$('machine-workflow').value='';machineDirty=false; }
function editMachine(id,opener){const m=state.machines.find(x=>x.id===id);if(!m)return;machineEditVersion=m.version;$('machine-id').value=m.id;$('machine-name').value=m.name;$('machine-location').value=m.location;$('machine-enabled').checked=!!m.enabled;$('machine-workflow').value=m.workflow_id||'';machineDirty=false;showSetupEditor('machine','Redigér '+m.name,opener)}
const ROLES=[['operator','Deltager'],['teacher','Lærer']], STEP_ACTIONS=[['submit','Indsend'],['prepare','Forbered'],['approve','Godkend'],['produce','Producer'],['collect','Aflever eller afhent'],['clear','Ryd arbejdsplads']];
function selectField(field, choices, value){const select=document.createElement('select');select.dataset.field=field;select.required=true;choices.forEach(([v,label])=>select.add(new Option(label,v)));select.value=text(value);return select}
function stepRow(step={}){
  const row=document.createElement('div');row.className='step-row';
  row.dataset.id=step.id||'step-'+crypto.randomUUID().replaceAll('-','');
  const label=document.createElement('input');label.dataset.field='label';label.placeholder='Trinnets navn';
  label.ariaLabel='Trinnets navn';label.maxLength=100;label.value=text(step.label);label.required=true;
  const role=selectField('role',ROLES,step.role||'operator');role.ariaLabel='Ansvar for trinnet';
  const action=selectField('action',STEP_ACTIONS,step.action||'prepare');action.ariaLabel='Trinnets handling';
  row.append(label,role,action);
  const controls=document.createElement('div');controls.className='step-controls';
  const up=button('Op'),down=button('Ned'),remove=button('Fjern');
  const changed=()=>{workflowDirty=true;$('workflow-validation').textContent=''};
  up.ariaLabel='Flyt trinnet op';down.ariaLabel='Flyt trinnet ned';remove.ariaLabel='Fjern trinnet';
  up.addEventListener('click',()=>{
    if(!row.previousElementSibling)return;
    changed();
    row.parentNode.insertBefore(row,row.previousElementSibling);
    up.focus();
  });
  down.addEventListener('click',()=>{
    if(!row.nextElementSibling)return;
    changed();
    row.parentNode.insertBefore(row.nextElementSibling,row);
    down.focus();
  });
  remove.addEventListener('click',()=>{
    const adjacent=row.nextElementSibling||row.previousElementSibling;
    changed();
    row.remove();
    (adjacent?.querySelector('[data-field="label"]')||$('add-step')).focus();
  });
  controls.append(up,down,remove);row.append(controls);
  return row;
}
function readSteps(){return Array.from($('workflow-steps').children).map((row,index)=>({id:row.dataset.id||'step-'+(index+1),label:row.querySelector('[data-field="label"]').value,role:row.querySelector('[data-field="role"]').value,action:row.querySelector('[data-field="action"]').value}))}
function templateSteps(kind){const definition=state.templates?.[kind];return Array.isArray(definition?.steps)?definition.steps:[]}
const draftsByKind=new Map();
let displayedKind='manual';
function resetWorkflow(){
  draftsByKind.clear();
  displayedKind='manual';
  $('workflow-validation').textContent='';workflowEditVersion=null;$('workflow-id').value='';$('workflow-name').value='';$('workflow-kind').value='manual';$('workflow-steps').replaceChildren(...templateSteps('manual').map(stepRow));if(!$('workflow-steps').children.length)$('workflow-steps').append(stepRow());workflowDirty=false; }
function fillWorkflow(id,copy,opener){$('workflow-validation').textContent='';const w=state.workflows.find(x=>x.id===id);if(!w)return;
  draftsByKind.clear();
  displayedKind=w.kind;
  workflowEditVersion=copy?null:w.version;$('workflow-id').value=copy?'':w.id;$('workflow-name').value=copy?w.name+' (kopi)':w.name;$('workflow-kind').value=w.kind;$('workflow-steps').replaceChildren(...(w.draft?.steps||[]).map(stepRow));if(!w.draft?.steps?.length)$('workflow-steps').append(...templateSteps(w.kind).map(stepRow));workflowDirty=false;showSetupEditor('workflow',copy?'Kopiér '+w.name:'Redigér '+w.name,opener)}
async function command(action,params,expectedVersion){
  if(busy)return false;
  const key=JSON.stringify({action,params,expected_version:expectedVersion});
  if(uncertainCommand && uncertainCommand.key!==key){setError('Afklar den sidste ændring, før du foretager en ny.');return false;}
  const payload=uncertainCommand?.payload || {action,params,expected_version:expectedVersion,request_id:crypto.randomUUID().replaceAll('-','')};
  busy=true;
  setError('');
  const locked=Array.from(container.querySelectorAll('form :enabled,button:enabled'));
  locked.forEach(control=>{control.disabled=true});
  try{
    const response=await api('/api/makerspace/commands',payload);
    if(response.g!==generation)return false;
    if(response.payload?.ok!==true || response.payload?.action!==payload.action || typeof response.payload?.result?.id!=='string')throw new Error('Ændringen kunne ikke bekræftes.');
    uncertainCommand=null;$('retry-command').hidden=true;
    generation++;
    try{await load()}catch(e){setError('Ændringen er gemt, men overblikket kunne ikke opdateres. Genindlæs siden.')}
    return true;
  }catch(e){
    if(pageGone)return false;
    if(!e.status||e.status>=500){uncertainCommand={key,payload};$('retry-command').hidden=false;setError('Vi mangler svar fra serveren. Vælg Afklar sidste ændring, så den ikke udføres to gange.');}
    else{
      uncertainCommand=null;$('retry-command').hidden=true;
      if(e.status===401){generation++;onAuthFailure();return false;}
      if(e.status===409){setError(e.message||'Data er ændret. Vælg Redigér igen for at hente den nye version.');generation++;try{await load()}catch(loadError){setError(loadError.message)}}
      else setError(e.message);
    }
    return false;
  }finally{
    busy=false;
    for(const control of locked)if(control.isConnected)control.disabled=false;
  }
}
$('retry-command').addEventListener('click',async()=>{
  if(!uncertainCommand)return;
  const p=uncertainCommand.payload;
  if(await command(p.action,p.params,p.expected_version))clearAppliedForm(p.action,p.params);
});
function machineParams(){const value={name:$('machine-name').value,location:$('machine-location').value,enabled:$('machine-enabled').checked,workflow_id:$('machine-workflow').value||null};if($('machine-id').value)value.id=$('machine-id').value;return value;}
function workflowParams(){const value={definition:{name:$('workflow-name').value,kind:$('workflow-kind').value,steps:readSteps()}};if($('workflow-id').value)value.id=$('workflow-id').value;return value;}
function clearAppliedForm(action,params){
  // Clear only the submitted form, and only if it has not been edited since.
  if(['machine.create','machine.update'].includes(action) && JSON.stringify(machineParams())===JSON.stringify(params)) { resetMachine(); closeSetupEditor('machine'); }
  if(['workflow.create','workflow.edit'].includes(action) && JSON.stringify(workflowParams())===JSON.stringify(params)) { resetWorkflow(); closeSetupEditor('workflow'); }
  if(action==='job.create' && $('job-machine').value===params.machine_id && $('job-title').value===params.title)$('job-title').value='';
}
async function machineSubmit(e){e.preventDefault();const params=machineParams(),action=params.id?'machine.update':'machine.create';if(await command(action,params,params.id?machineEditVersion:0))clearAppliedForm(action,params);}
async function workflowSubmit(e){e.preventDefault();const params=workflowParams(),action=params.id?'workflow.edit':'workflow.create';if(await command(action,params,params.id?workflowEditVersion:0))clearAppliedForm(action,params);}
async function jobSubmit(e){e.preventDefault();const params={machine_id:$('job-machine').value,title:$('job-title').value};if(await command('job.create',params,0))clearAppliedForm('job.create',params);}
async function validateWorkflow(){
  if(busy)return;
  const definition=workflowParams().definition, fingerprint=JSON.stringify(definition);
  const control=$('workflow-validate');control.disabled=true;$('workflow-validation').textContent='Kontrollerer kladden …';
  try{const result=await api('/api/makerspace/workflows/validate',{definition});if(result.g!==generation||fingerprint!==JSON.stringify(workflowParams().definition))return;
    $('workflow-validation').textContent=result.payload?.valid===true?'Kladden er gyldig. Gem den, før den aktiveres.':'Kladden kunne ikke valideres.';
  }catch(e){if(e.status===401){generation++;onAuthFailure();return;}if(fingerprint===JSON.stringify(workflowParams().definition))$('workflow-validation').textContent=e.status?e.message:'Kladden kunne ikke kontrolleres. Kontrollér forbindelsen, og prøv igen.';}
  finally{control.disabled=busy;}
}
$('workflow-validate').addEventListener('click',validateWorkflow);
$('state-refresh').addEventListener('click',async()=>{if(busy)return;const control=$('state-refresh');control.disabled=true;try{await load()}catch{}finally{control.disabled=busy;}});
container.addEventListener('click',e=>{const b=e.target.closest('[data-action]');if(!b)return;const id=b.dataset.value;const action=b.dataset.action;if(action==='machine-edit')editMachine(id,b);if(action==='workflow-edit')fillWorkflow(id,false,b);if(action==='workflow-copy')fillWorkflow(id,true,b);if(action==='workflow-publish')command('workflow.publish',{id},state.workflows.find(x=>x.id===id)?.version);if(action==='workflow-rollback'&&/^\d+$/.test(b.dataset.revision||''))command('workflow.rollback',{id,revision:Number(b.dataset.revision)},state.workflows.find(x=>x.id===id)?.version);if(action==='job-advance'){const job=state.jobs.find(x=>x.id===id);const steps=Array.isArray(job?.definition?.steps)?job.definition.steps:[];const step=steps[job?.step_index];if(job&&step)command('job.advance',{id,step_id:step.id,confirmed:true},job.version)}});
$('machine-form').addEventListener('submit',machineSubmit);
$('machine-form').addEventListener('input',()=>{machineDirty=true;});
$('machine-reset').addEventListener('click',()=>{resetMachine(); showSetupEditor('machine','Ny station');});
$('machine-cancel').addEventListener('click',()=>{resetMachine(); closeSetupEditor('machine');});
$('workflow-form').addEventListener('submit',workflowSubmit);
$('workflow-form').addEventListener('input',()=>{workflowDirty=true;$('workflow-validation').textContent='';});
$('workflow-reset').addEventListener('click',()=>{resetWorkflow(); showSetupEditor('workflow','Ny arbejdsgang');});
$('workflow-cancel').addEventListener('click',()=>{resetWorkflow(); closeSetupEditor('workflow');});
$('workflow-kind').addEventListener('change',()=>{
  workflowDirty=true;
  $('workflow-validation').textContent='';
  if($('workflow-id').value)return;
  draftsByKind.set(displayedKind,readSteps());
  displayedKind=$('workflow-kind').value;
  const steps=draftsByKind.get(displayedKind) || templateSteps(displayedKind);
  $('workflow-steps').replaceChildren(...steps.map(stepRow));
});
$('add-step').addEventListener('click',()=>{workflowDirty=true;$('workflow-validation').textContent='';const newStep=stepRow();$('workflow-steps').append(newStep);newStep.querySelector('[data-field="label"]').focus()});
$('job-form').addEventListener('submit',jobSubmit);

function stop(){
  shown=false;pageGone=true;generation++;loadSequence++;
  lifecycle.abort();
  clearTimeout(pollTimer);clearTimeout(ageTimer);
  for(const controller of controllers)controller.abort();
  controllers.clear();
}
function pause(){
  shown=false;
  clearTimeout(pollTimer);
  clearTimeout(ageTimer);
}
function show(route, moveFocus){
  if(pageGone)return;
  for(const page of container.querySelectorAll('[data-manual-page]')){
    page.hidden=page.dataset.manualPage!==route;
    if(!page.hidden && moveFocus)page.querySelector('h2').focus();
  }
  if(shown)return;
  shown=true;
  if(!initialized || (!busy && !editorIsActive())) {
    load().catch(error=>{
      if(!pageGone && error.status!==401 && !initialized) setError('Ingen data at vise. Vælg Hent ny status.');
    }).finally(schedulePoll);
  }else schedulePoll();
  scheduleAgeRefresh();
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)clearTimeout(pollTimer);
  else schedulePoll();
},{signal:lifecycle.signal});
return {show,pause,stop};
}};

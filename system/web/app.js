const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const statusText={workflow_wait:'Venter på læreren',queued:'I kø',preparing:'Klargør modellen',dispatching:'Sender til printer',starting:'Starter snart',printing:'Printer',recovering:'Kontrollerer printerens job',attention:'Spørg din lærer',done:'Færdig!',failed:'Kunne ikke printes',cancelled:'Afbrudt'};
const printerText={offline:'Ikke forbundet',disabled:'Ikke i brug',ready:'Klar til print',printing:'Printer lige nu',preparing:'Klargør et print',bed:'Venter på ryddet plade',attention:'Venter på læreren'};
const qualityText={fast:'Hurtig',standard:'Standard',beautiful:'Smuk'};
let state=null, connected=false, file=null, fileData=null, colour='any', quality='standard', submitting=false, requestId=null, recentJob=null;
let fileSelection=0;
let unconfirmedUpload=null;
let rejectedForMaintenance=false;
// Keep a receipt across reloads in this tab, never for the next pupil on this PC.
const mine=new Set();
let recentReceipt=null;
try{
  sessionStorage.removeItem('pv_admin');
  localStorage.removeItem('pv_jobs');
  localStorage.removeItem('pv_receipt');
}catch{}
try{
  const saved=JSON.parse(sessionStorage.getItem('pv_jobs')||'[]');
  if(Array.isArray(saved)) for(const id of saved.slice(-100)) if(typeof id==='string') mine.add(id);
  const receipt=JSON.parse(sessionStorage.getItem('pv_receipt')||'null');
  if(receipt && mine.has(receipt.id) && typeof receipt.filename==='string' && typeof receipt.status==='string'){
    recentReceipt=receipt;
    recentJob=receipt.id;
  }
}catch{}
const uuid=()=>crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(20)),v=>v.toString(16).padStart(2,'0')).join('');
const swatch=(hex,extra='')=>`<span class="swatch ${extra}" style="--swatch:${esc(hex)}" aria-hidden="true"></span>`;
const printerName=id=>state?.printers.find(p=>p.id===id)?.name||'Afventer printer';
const colourName=hex=>state?.colours.find(c=>c.hex===hex)?.name||'Valgt farve';
// Keep the student's palette tied to live, enabled printers, with at most four colours.
function availableColours(snapshot=state){
  const printers=(snapshot?.printers||[]).filter(p=>p.enabled&&p.status!=='offline'&&p.status!=='disabled');
  return (snapshot?.colours||[]).filter(c=>printers.some(p=>c.printers.includes(p.id)&&p.colours.includes(c.hex))).slice(0,4);
}

async function readState(){
  const response=await fetch('/api/state',{cache:'no-store',credentials:'same-origin'});
  if(!response.ok)throw new Error('Kan ikke hente printkøen.');
  return response.json();
}
function showError(id,message){
  if(id==='upload-error')rejectedForMaintenance=false;
  $(id).textContent=message;$(id).hidden=!message;
}
function renderColours(){
  const focusValue=document.activeElement?.dataset.colour;
  const available=availableColours();
  $('colours').innerHTML=available.length?`<button class="colour-option any ${colour==='any'?'selected':''}" data-colour="any" aria-pressed="${colour==='any'}"><span class="any-icon" aria-hidden="true"></span><span><strong>Vælg for mig</strong><small>Én farve fra en ledig printer</small></span></button>`+available.map(c=>`<button class="colour-option ${colour===c.hex?'selected':''}" data-colour="${c.hex}" aria-pressed="${colour===c.hex}" aria-label="${esc(c.name)}${c.ready?', ledig printer':', kan sættes i kø'}" title="${esc(c.name)} · ${c.ready?'Ledig printer':'Venter på en ledig printer'}">${swatch(c.hex)}<span>${esc(c.name)}</span></button>`).join(''):'';
  $('colours').hidden=!available.length;
  if(focusValue)$('colours').querySelector(`[data-colour="${CSS.escape(focusValue)}"]`)?.focus({preventScroll:true});
  $('colour-help').hidden=available.length>0 && (colour==='any' || available.some(c=>c.hex===colour));
  $('colour-help').textContent=!available.length ? 'Der er ingen tilgængelige farver lige nu.' :
    'Din valgte farve er ikke tilgængelig længere. Vælg en ny.';
}
function renderPrinters(){
  $('ready-count').textContent=state.printers.length?`${state.ready} ${state.ready===1?'ledig':'ledige'}`:'Ikke sat op';
  $('printers').innerHTML=state.printers.length?state.printers.map(p=>`<div class="printer"><div class="printer-top"><span class="printer-mark" aria-hidden="true">${esc(p.model==='A1 mini'?'mini':p.model)}</span><div><strong class="printer-title">${esc(p.name)}</strong><span class="printer-state ${p.status}">${printerText[p.status]||'Status ukendt'}${p.status==='printing'?` · ${p.progress}%`:''}</span></div></div><div class="printer-swatches" aria-hidden="true">${p.colours.map(c=>swatch(c)).join('')}</div>${p.status==='printing'?`<div class="progress" role="progressbar" aria-label="Printstatus" aria-valuenow="${p.progress}" aria-valuemin="0" aria-valuemax="100"><span style="--progress:${p.progress}%"></span></div>`:''}</div>`).join(''):'<p class="small-note">Læreren skal forbinde skolens printere, før vi kan printe.</p>';
}
function renderQueue(){
  const jobs=state.jobs.filter(j=>j.status==='queued').sort((a,b)=>a.created-b.created);
  $('queue-count').textContent=String(jobs.length);
  $('open-queue').hidden=jobs.length===0;
  $('queue-list').innerHTML=jobs.length?jobs.map(j=>{const label=j.filename||'Printopgave';return `<article class="queue-row"><span class="queue-file" aria-hidden="true">STL</span><div class="queue-name"><strong title="${esc(label)}">${esc(label)}</strong><small>${esc(qualityText[j.quality])} · ${(j.meta?.size||[]).map(v=>Number(v).toLocaleString('da-DK')).join(' × ')} mm${mine.has(j.id)?' · Dit print':''}</small></div><div class="queue-colour">${j.colour||j.actual_colour?swatch(j.actual_colour||j.colour):'<span class="any-icon" style="width:20px;height:20px" aria-hidden="true"></span>'}<span>${j.colour?esc(colourName(j.colour)):'Vælg for mig'}</span></div><span class="status-pill queued">I kø</span><span class="queue-printer">${esc(printerName(j.printer_id))}</span></article>`}).join(''):'<div class="queue-empty">Der er ingen print i kø lige nu.</div>';
  const active=state.jobs.filter(j=>['workflow_wait','preparing','dispatching','starting','printing','recovering','attention'].includes(j.status));
  const liveRecent=recentJob&&state.jobs.find(j=>j.id===recentJob);
  const recent=liveRecent ? (liveRecent.filename || recentReceipt?.id!==liveRecent.id || !recentReceipt?.filename ? liveRecent : {...liveRecent,filename:recentReceipt.filename}) : (recentReceipt?.id===recentJob ? recentReceipt : null);
  const shown=[...(recent?[recent]:[]),...active,...jobs].filter((j,i,all)=>all.findIndex(v=>v.id===j.id)===i).slice(0,5);
  $('mini-queue-summary').textContent=`${state.paused?'Vedligeholdelse · ':''}${jobs.length} i kø · ${active.length} i gang`;
  $('mini-queue-list').innerHTML=shown.length?shown.map(j=>`<div class="mini-queue-row ${j.id===recentJob?'is-mine':''}"><strong>${esc(j.filename||'Printopgave')}</strong><span>${j.id===recentJob?'Dit seneste print · ':''}${esc(j.id===recentJob&&!liveRecent?'Modtaget':j.isolated&&!j.physical_resolved?'Afventer fysisk kontrol':statusText[j.status]||'Modtaget')}${j.printer_id?' · '+esc(printerName(j.printer_id)):''}</span></div>`).join(''):'<p class="small-note">Her vises dit print, når du har sendt det.</p>';
}
function renderSend(){
  const available=availableColours();
  const validColour=available.length>0&&(colour==='any'||available.some(c=>c.hex===colour));
  const retrying = !!requestId && requestId === unconfirmedUpload;
  const held = state?.paused === true;
  for(const field of document.querySelectorAll('[data-colour], [data-quality]')) field.disabled = submitting || retrying;
  $('remove-file').disabled = submitting;
  $('send-button').disabled = !file || submitting || !connected || (!retrying && (held || state?.print_access?.allowed===false || !validColour || !state?.printers.length));
  $('send-button').innerHTML=submitting?'Sender din model…':retrying?'Hent svar på indsendelsen':'Send til print <span aria-hidden="true">↗</span>';
  if(!file){$('send-title').textContent='Vælg en model';$('send-help').textContent='Vælg en STL-fil for at komme i gang.';return}
  $('send-title').textContent=`${qualityText[quality]} · ${colour==='any'?'Printeren vælger farven':colourName(colour)}`;
  const ready=colour==='any'?state?.ready:available.find(c=>c.hex===colour)?.ready;
  $('send-help').textContent=!connected?'Venter på forbindelsen til værkstedet.':!available.length?'Afventer en tilkoblet printer med PLA.':!validColour?'Vælg en farve, der er tilgængelig.':ready?'Vi finder en ledig printer, som din model passer til.':'Printet starter, når en passende printer er ledig.';
  // A retry may still retrieve an accepted receipt after a lost response.
  if(connected&&state?.print_access?.message)$('send-help').textContent=state.print_access.message;
  if(retrying && !submitting)$('send-help').textContent='Hent svaret, før du ændrer farve eller kvalitet.';
  if(connected&&held)$('send-help').textContent=retrying?'Serveren er under vedligeholdelse. Du kan hente svaret på din tidligere indsendelse.':'Serveren er under vedligeholdelse. Behold siden åben, og send din model, når køen åbner igen.';
}
let lastReceiptMarkup=null;
function renderReceipt(){
  if(!recentJob)return;
  const live=state.jobs.find(j=>j.id===recentJob);
  const job=live ? (live.filename || recentReceipt?.id!==live.id || !recentReceipt?.filename ? live : {...live,filename:recentReceipt.filename}) : (recentReceipt?.id===recentJob ? recentReceipt : null);
  if(!job)return;
  const unresolved=job.isolated&&!job.physical_resolved;
  const needsTeacher=unresolved||['failed','attention','recovering'].includes(job.status);
  const text=!live ? 'Vi har modtaget modellen. Den seneste status kan ikke ses lige nu.' : unresolved?'Printets fysiske status er uafklaret. Spørg din lærer.':job.status==='queued'?'Din model er i kø. Du behøver ikke holde siden åben.':job.status==='done'?`Dit print er færdigt på ${printerName(job.printer_id)}. Spørg din lærer, før du henter det.`:job.status==='cancelled'?'Printet er afbrudt. Spørg din lærer.':job.status==='printing'?`Din model bliver printet på ${printerName(job.printer_id)}.`:needsTeacher?'Spørg din lærer om hjælp til dit print.':`Vi gør din model klar. ${job.printer_id?printerName(job.printer_id):'Printeren vælges automatisk.'}`;
  $('print-confirmation-filename').textContent=job.filename||'Printopgave';
  $('print-confirmation-status').textContent=text;
  $('print-confirmation-demo').hidden=!state.demo;
  $('receipt').hidden=false;
  const markup=`<strong>${esc(!live?'Modtaget':needsTeacher?'Afventer læreren':statusText[job.status])}</strong>${esc(text)}${state.demo?'<br><small>Dette er en demonstration. Der bliver ikke printet fysisk.</small>':''}<br><button class="secondary" id="new-print">Lav et print mere</button>`;
  // Replacing an unchanged button on every poll loses keyboard focus.
  if(markup!==lastReceiptMarkup){
    const restore=document.activeElement?.id==='new-print';
    $('receipt').innerHTML=markup;
    lastReceiptMarkup=markup;
    if(restore)$('new-print').focus({preventScroll:true});
  }
}
async function poll(){
  try{const next=await readState();const previous=state;state=next;connected=true;$('connection-error').hidden=true;$('demo-banner').hidden=!state.demo;
    if(JSON.stringify(availableColours(previous))!==JSON.stringify(availableColours()))renderColours();
    renderPrinters();renderQueue();renderSend();renderReceipt();
    if(rejectedForMaintenance && state.paused===false){
      const errorFocused=document.activeElement===$('upload-error');
      showError('upload-error','');
      if(errorFocused && !$('send-button').disabled)$('send-button').focus();
    }
  }catch{
    connected=false;
    $('connection-error').hidden=false;
    renderSend();
  }
  finally{setTimeout(poll,2500)}
}

async function selectFile(selected, imported=false){
  if(!selected||submitting)return;
  if(unconfirmedUpload) {
    const message='Hent først svar på det print, du allerede har sendt.';
    if(imported)throw Error(message);
    showError('upload-error',message);
    return;
  }
  clearFile();
  const selection=fileSelection;
  showError('upload-error','');
  if(!selected.name.toLowerCase().endsWith('.stl')){showError('upload-error','Vælg en STL-fil. Den slutter med .stl.');return}
  if(selected.size>25*1024*1024){showError('upload-error','Filen er for stor. Vælg en STL-fil på højst 25 MB.');return}
  if(!selected.size){showError('upload-error','Filen er tom. Eksportér din model igen.');return}
  let buffer,size;
  try{
    buffer=await selected.arrayBuffer();if(selection!==fileSelection)return;
    size=window.modelPreview.validate(buffer);
  }catch(error){
    if(selection!==fileSelection)return;
    const message='Filen kan ikke bruges. Gem modellen som STL igen fra dit tegneprogram, eller spørg din lærer.';
    if(imported)throw Error(message);
    showError('upload-error',message);return;
  }
  file=selected;fileData=buffer;requestId=uuid();
  $('dropzone').hidden=true;$('file-preview').hidden=false;$('file-name').textContent=file.name;
  $('file-size').textContent=`${size.map(v=>v.toLocaleString('da-DK',{maximumFractionDigits:1})).join(' × ')} mm`;
  try{window.modelPreview.load(fileData,colour==='any'?'#c62b2f':colour)}
  catch(error){$('model-canvas').textContent='Filen er klar. Denne computer kan ikke vise modellen i 3D.'}
  renderSend();
  if(!imported && (document.activeElement===document.body || document.activeElement===$('dropzone')))
    $('remove-file').focus({preventScroll:true});
}
function clearFile(){fileSelection++;file=null;fileData=null;requestId=null;$('file-input').value='';$('dropzone').hidden=false;$('file-preview').hidden=true;window.modelPreview?.clear();renderSend()}
window.ElevhubImportFile=async selected=>{if(!/\.stl$/i.test(selected.name)||!selected.size||selected.size>25*1024*1024)throw Error('Vælg en STL-fil på højst 25 MB.');await selectFile(selected,true);};
$('file-input').addEventListener('change',event=>selectFile(event.target.files[0]));
$('remove-file').addEventListener('click',()=>{
  if(submitting)return;
  if(unconfirmedUpload&&!confirm('Dit print kan allerede være i kø. Vil du fjerne filen uden at hente svaret?'))return;
  unconfirmedUpload=null;
  clearFile();
  showError('upload-error','');
  $('dropzone').focus();
});
$('dropzone').addEventListener('click',()=>$('file-input').click());
['dragenter','dragover'].forEach(type=>$('dropzone').addEventListener(type,event=>{event.preventDefault();$('dropzone').classList.add('dragging')}));
['dragleave','drop'].forEach(type=>$('dropzone').addEventListener(type,event=>{event.preventDefault();$('dropzone').classList.remove('dragging')}));
$('dropzone').addEventListener('drop',event=>{if(event.dataTransfer.files.length!==1){showError('upload-error','Vælg én STL-fil ad gangen.');return}selectFile(event.dataTransfer.files[0])});
$('colours').addEventListener('click',event=>{const button=event.target.closest('[data-colour]');if(!button||submitting||unconfirmedUpload)return;colour=button.dataset.colour;requestId=uuid();window.modelPreview?.colour(colour==='any'?'#c62b2f':colour);renderColours();renderSend()});
$('qualities').addEventListener('click',event=>{const button=event.target.closest('[data-quality]');if(!button||submitting||unconfirmedUpload)return;quality=button.dataset.quality;requestId=uuid();document.querySelectorAll('[data-quality]').forEach(b=>{b.classList.toggle('selected',b.dataset.quality===quality);b.setAttribute('aria-pressed',b.dataset.quality===quality)});renderSend()});
$('send-button').addEventListener('click',async()=>{
  if(!file||submitting||$('send-button').disabled)return;
  let maintenanceRefusal=false;
  const restoreFocus = document.activeElement === $('send-button');
  const missingReceipt = 'Svaret på din indsendelse mangler. Hent svaret igen med samme fil og indstillinger.';
  unconfirmedUpload=requestId;
  submitting=true;renderSend();showError('upload-error','');
  try{
    const filename=file.name;
    const response=await fetch('/api/jobs',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Filename':encodeURIComponent(filename),'X-Colour':colour,'X-Quality':quality,'X-Request-ID':requestId},body:fileData});
    const result=await response.json().catch(()=>null);
    if(!result || typeof result!=='object')throw new Error(missingReceipt);
    if(!response.ok){
      maintenanceRefusal=result.code==='maintenance_dispatch_paused';
      if(maintenanceRefusal && state)state.paused=true;
      if(result.code==='maintenance_dispatch_paused' || response.status<500)unconfirmedUpload=null;
      throw new Error(typeof result.error==='string' && result.error || missingReceipt);
    }
    if(typeof result.id!=='string' || !result.id || typeof result.status!=='string')throw new Error(missingReceipt);
    unconfirmedUpload=null;
    recentJob=result.id;recentReceipt={id:result.id,status:result.status,filename};mine.add(result.id);
    // An accepted upload stays accepted even if local storage or the next poll fails.
    try{sessionStorage.setItem('pv_jobs',JSON.stringify([...mine].slice(-100)));sessionStorage.setItem('pv_receipt',JSON.stringify(recentReceipt))}catch{}
    clearFile();renderReceipt();renderQueue();$('print-confirmation').showModal();
    try{state=await readState();renderReceipt();renderQueue()}catch{}
  }
  catch(error){
    showError('upload-error',error instanceof TypeError ? missingReceipt : error.message);
    rejectedForMaintenance=maintenanceRefusal;
    if(restoreFocus && document.activeElement===document.body)$('upload-error').focus();
  }
  finally{submitting=false;renderSend()}
});
$('receipt').addEventListener('click',event=>{if(event.target.closest('#new-print'))$('file-input').click()});
$('print-confirmation-close').addEventListener('click',()=>$('print-confirmation').close());
$('print-confirmation').addEventListener('close',()=>$('mini-queue-heading').focus({preventScroll:true}));

renderColours();
poll();

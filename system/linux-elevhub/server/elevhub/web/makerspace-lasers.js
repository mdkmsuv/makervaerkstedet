window.MakerspaceLasers = {mount(container, onAuthFailure) {
  'use strict';
  const $ = id => container.querySelector('#' + id);
  let generation = 0, busy = false, active = true, current = null, pending = null;
  let editId = null, editVersion = null, opener = null;
  const controllers = new Set();
  const requestId = () => crypto.randomUUID().replaceAll('-', '');
  const text = (id, value) => { const node = $(id); if (node) node.textContent = value || ''; };
  const unknown = error => error && (error.retryable || error.status === 0 || error.status >= 500);
  const message = value => { if (active) text('laser-error', value); };
  function controls() {
    const retry = $('laser-retry'), refresh = $('laser-refresh');
    if (retry) { retry.hidden = !pending; retry.disabled = !active || busy; }
    if (refresh) refresh.disabled = !active || busy || !!pending;
    const config = current?.laser_administration;
    const unavailable = !config || config.status !== 'ok' || !Array.isArray(config.stations);
    $('laser-add').hidden = !$('laser-form').hidden;
    $('laser-add').disabled = unavailable || !active || busy || !!pending;
    ['laser-form', 'laser-stations'].forEach(id => {
      const root = $(id); if (!root) return;
      (root.querySelectorAll ? root.querySelectorAll('button,select,input') : []).forEach(node => {
        if (node.type === 'hidden') return;
        node.disabled = !active || busy || !!pending || unavailable || node.serverDisabled === true;
      });
    });
  }
  function suspend() {
    active = false; generation++; pending = null;
    controllers.forEach(controller => controller.abort()); controllers.clear(); controls();
    opener = null;
  }
  async function request(path, options = {}) {
    const started = generation, controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(path, {...options, cache: 'no-store', redirect: 'error', signal: controller.signal});
      let body;
      try { body = await response.json(); } catch (_) { const e = new Error('Laseroverblikkets svar kunne ikke læses.'); e.status = response.status; e.retryable = response.ok || response.status >= 500; throw e; }
      if (!active || started !== generation) { const e = new Error('Svar efter sideskift.'); e.stale = true; throw e; }
      if (!response.ok) { const e = new Error(typeof body?.error === 'string' ? body.error : 'Laserændringen blev afvist.'); e.status = response.status; e.retryable = response.status >= 500; throw e; }
      return body;
    } catch (error) {
      if (!active || started !== generation) { error.stale = true; throw error; }
      if (error.name === 'AbortError') { const e = new Error('Laseroverblikkets svar kom ikke i tide.'); e.retryable = true; throw e; }
      if (error instanceof TypeError) throw Object.assign(new Error('Forbindelsen blev afbrudt. Vi har ikke fået svar.'), {retryable:true});
      throw error;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  function auth(error) { if (error.status !== 401) return false; suspend(); onAuthFailure(); return true; }
  function option(select, value, label) { const item = document.createElement('option'); item.value = String(value); item.textContent = String(label); select.append(item); }
  function laserWorkflows(data) {
    const result = [];
    (Array.isArray(data?.workflows) ? data.workflows : []).forEach(workflow => {
      if (workflow?.kind !== 'laser' || typeof workflow.id !== 'string' || !Array.isArray(workflow.revisions)) return;
      workflow.revisions.forEach(revision => { if (Number.isInteger(revision) && revision > 0) result.push({workflow, revision}); });
    });
    return result;
  }
  function fillForm(station, control) {
    if (busy || !active || pending) return;
    text('laser-feedback','');
    opener = control;
    editId = station?.id || null;
    editVersion = station?.version || null;
    $('laser-editor').textContent = editId ? 'Redigér ' + station.name : 'Ny laserstation';
    $('laser-hint').hidden = Boolean(editId);
    $('laser-activation').hidden = !editId;
    $('laser-id').value = editId || '';
    $('laser-id').readOnly = Boolean(editId);
    $('laser-name').value = station?.name || '';
    $('laser-location').value = station?.location || '';
    $('laser-model').value = station?.model || 'fbb2';
    $('laser-enabled').checked = station?.enabled === true;
    $('laser-form').hidden = false;
    message('');
    controls();
    $(editId ? 'laser-name' : 'laser-id').focus();
  }
  function clearForm() {
    editId = editVersion = null;
    $('laser-form').reset();
    $('laser-form').hidden = true;
    $('laser-id').readOnly = false;
    controls();
    if (!busy) (opener?.isConnected ? opener : $('laser-add')).focus();
    opener = null;
  }
  function stationCard(station, choices) {
    const card = document.createElement('article'); card.className = 'item';
    const heading = document.createElement('h3'); heading.textContent = station.name; card.append(heading);
    const detail = document.createElement('p'); detail.textContent = [station.location, station.model === 'fhexa1' ? 'FLUX HEXA' : 'FLUX Beambox II', station.enabled ? 'Aktiv' : 'Inaktiv'].filter(Boolean).join(' · '); card.append(detail);
    const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'btn sekundaer'; edit.textContent = 'Redigér station'; edit.addEventListener('click', () => fillForm(station, edit)); card.append(edit);
    if (!choices.length && !station.workflow) return card;
    const select = document.createElement('select'); select.setAttribute('aria-label', 'Arbejdsgang for ' + station.name);
    option(select, '', 'Vælg arbejdsgang');
    choices.forEach(choice => option(select, choice.workflow.id + ':' + choice.revision, choice.workflow.name + ' · revision ' + choice.revision));
    if (station.workflow) select.value = station.workflow.id + ':' + station.workflow.revision;
    const assign = document.createElement('button'); assign.type = 'button'; assign.className = 'btn primary primaer'; assign.textContent = 'Brug arbejdsgang'; assign.serverDisabled = !choices.length;
    assign.addEventListener('click', () => { const chosen = choices.find(item => item.workflow.id + ':' + item.revision === select.value); if (!chosen) { message('Vælg en aktiv arbejdsgang.'); return; } sendCommand('laser.workflow.assign', {id: station.id, workflow_id: chosen.workflow.id, revision: chosen.revision}, station.version); });
    card.append(select, assign);
    if(station.workflow){
      const remove=document.createElement('button');remove.type='button';remove.className='btn sekundaer';remove.textContent='Fjern arbejdsgang';remove.serverDisabled=false;
      remove.addEventListener('click',()=>{
        if(remove.disabled||busy||pending||!active)return;
        if(!confirm(`Fjern arbejdsgangen fra ${station.name}? Igangværende opgaver beholder deres trin. Nye opgaver kræver en arbejdsgang.`))return;
        sendCommand('laser.workflow.assign',{id:station.id,workflow_id:null,revision:null},station.version);
      });
      card.append(remove);
    }
    return card;
  }
  function render(data) {
    current = data;
    const config = data?.laser_administration;
    const stations = $('laser-stations');
    stations.replaceChildren();
    $('laser-no-flow').hidden = true;
    if (!config || config.status !== 'ok' || !Array.isArray(config.stations)) {
      text('laser-status', config?.status === 'not_configured' ? 'Laserkøen er ikke sat op.' : 'Kan ikke hente stationerne. Prøv igen.');
      controls();
      return;
    }
    const choices = laserWorkflows(data);
    text('laser-status',config.stations.length ? '' : 'Der er ingen laserstationer endnu.');
    for (const station of config.stations) stations.append(stationCard(station,choices));
    $('laser-no-flow').hidden = choices.length > 0 || !config.stations.length;
    controls();
  }
  async function load() {
    try {
      const data = await request('/api/makerspace/state');
      message('');
      render(data);
      return true;
    } catch (error) {
      if (!error.stale && !auth(error)) {
        render(null);
        message(error.message);
      }
      return false;
    }
  }
  function validResult(result, command) {
    return result?.ok === true && result.action === command.action && result.result?.id === command.params.id && Number.isInteger(result.result?.version) && result.result.version === command.expected_version + 1;
  }
  async function sendEntry(entry) {
    if (!active || busy && pending !== entry || pending && pending !== entry) return false;
    pending = entry; busy = true; controls(); message(''); text('laser-feedback','');
    try {
      const command = JSON.parse(entry.body);
      const result = await request('/api/makerspace/commands', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: entry.body});
      if (!validResult(result, command)) { const e = new Error('Laserændringen kunne ikke bekræftes.'); e.retryable = true; throw e; }
      pending = null;
      if (['laser.station.create', 'laser.station.update'].includes(command.action)) clearForm();
      const refreshed = await load();
      if (!active) return true;
      if (!refreshed) message('Ændringen er gemt. Hent laserstatus for at se stationerne igen.');
      else text('laser-feedback', command.action === 'laser.workflow.assign'
        ? (command.params.workflow_id ? 'Arbejdsgangen er valgt til nye opgaver.' : 'Arbejdsgangen er fjernet fra stationen.')
        : command.params.name + ' er gemt.');
      return true;
    } catch (error) {
      if (error.stale || auth(error)) return false;
      if (unknown(error)) message(error.message + ' Vælg Afklar sidste laserændring for at hente svaret igen.');
      else if (error.status === 409) { pending = null; await load(); message(error.message + ' Vælg Redigér station igen for at hente de nyeste oplysninger.'); }
      else { pending = null; message(error.message); }
      return false;
    } finally {
      busy = false;
      controls();
      if (active && document.activeElement===document.body) {
        const target = pending ? $('laser-retry') : $('laser-error').textContent ? $('laser-error') : $('laser-feedback');
        if (!pending) target.tabIndex = -1;
        if(target.getClientRects().length)target.focus();
      }
    }
  }
  function sendCommand(action, params, expectedVersion) {
    if (!active || busy || pending || !Number.isInteger(expectedVersion)) return false;
    return sendEntry({action, body: JSON.stringify({action, params, expected_version: expectedVersion, request_id: requestId()})});
  }

  $('laser-add').addEventListener('click', event => fillForm(null, event.currentTarget));
  $('laser-form').addEventListener('submit', event => {
    event.preventDefault();
    if (busy || pending || !active || current?.laser_administration?.status !== 'ok') return;
    const id = $('laser-id').value.trim(), name = $('laser-name').value.trim();
    const location = $('laser-location').value.trim(), model = $('laser-model').value;
    if (!name || !id || !['fbb2','fhexa1'].includes(model)) {
      message('Udfyld stationens ID og navn, og vælg lasermodel.');
      return;
    }
    const params = {id, name, location, model, enabled:editId ? $('laser-enabled').checked : false};
    sendCommand(editId ? 'laser.station.update' : 'laser.station.create', params, editId ? editVersion : 0);
  });
  $('laser-form').addEventListener('keydown', event=>{
    if(event.key!=='Escape' || event.defaultPrevented || busy || pending)return;
    event.preventDefault();
    clearForm();
  });
  $('laser-cancel').addEventListener('click', () => { if (!busy && !pending) clearForm(); });
  $('laser-refresh').addEventListener('click', async event => {
    if (!active || busy || pending) return;
    const button=event.currentTarget, focused=document.activeElement===button;
    busy = true; controls(); text('laser-feedback','');
    try { await load(); }
    finally {
      busy = false; controls();
      if(focused && active && document.activeElement===document.body)button.focus();
    }
  });
  $('laser-retry').addEventListener('click', () => { if (active && !busy && pending) sendEntry(pending); });
  async function refresh() {
    if (!active || busy || pending || !$('laser-form').hidden) return;
    busy = true;
    controls();
    try { await load(); }
    finally { busy = false; controls(); }
  }
  void refresh();
  return {stop:suspend,refresh};
}};

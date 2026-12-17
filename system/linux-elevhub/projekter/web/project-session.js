/* Local, explicit project saves and safe handoff between pupils. */
(() => {
  'use strict';
  const base = '/_elevhub/projekter/api/', sessions = '/_elevhub/session/';
  const key = location.pathname;
  // A reload keeps only an anonymous handoff token, never a project or pupil.
  // This lets the server recognise the editor again after an interrupted poll.
  const client = (() => {
    const storageKey = 'elevhub-session-client-' + key;
    try {
      let id = sessionStorage.getItem(storageKey);
      if (!/^[a-f0-9]{32}$/.test(id || '')) id = crypto.randomUUID().replaceAll('-', '');
      sessionStorage.setItem(storageKey, id); return id;
    } catch (_) { return crypto.randomUUID().replaceAll('-', ''); }
  })();
  let adapter, bound = null, naming = null, saved = null, initial = null;
  let busy = false, importing = false, approved = false, finishing = null;
  let dialog, status, cancelDialog, currentRequest = null, polling = false, backupBusy = false;
  let started = false, historical = false, opening = null;
  function cancelOpen() {
    opening?.abort();
    opening = null;
  }
  const node = (tag, text, attrs = {}) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const button = (text, id) => node('button', text, {type:'button', id});
  const say = (text, error = false) => { status.textContent = error && text ? 'Fejl: ' + text : text; status.classList.toggle('error', error); };
  async function request(url, options = {}) {
    let r;
    try { r = await fetch(url, {cache:'no-store', ...options}); }
    catch (error) {
      if (options.signal?.aborted) throw error;
      throw Error('Ingen forbindelse til projektarkivet på denne computer. Prøv igen.');
    }
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      throw Error(d.error || 'Projektarkivet kunne ikke svare. Prøv igen.');
    }
    return r;
  }
  const post = (action, data) => request(sessions + action, {method:'POST',
    headers:{'Content-Type':'application/json', 'X-Elevhub-Session':'1'}, body:JSON.stringify(data)}).then(r => r.json());
  async function signature(context) {
    if (adapter.signature) return JSON.stringify({name:adapter.name(), data:await adapter.signature()});
    const data = await (await adapter.export(context)).arrayBuffer();
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].join(',');
  }
  async function dirty() {
    const changed = await signature() !== saved;
    if (changed && !busy && !importing && !approved && !status.classList.contains('error')
        && status.textContent.startsWith('Gemt på denne computer')) {
      say('Du har ændringer, som ikke er gemt.');
    }
    return changed;
  }
  // A clean switch must not discard an interrupted project from before this page load.
  const recoveryOwner = crypto.randomUUID();
  function recovery(mode, value) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('elevhub-workshop-recovery', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('copies');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('copies', mode === 'get' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('copies');
        const op = mode === 'put' ? store.put({...value, owner:recoveryOwner}, key) :
          mode === 'delete' ? store.delete(key) : store.get(key);
        let cleared = false;
        if (mode === 'retire') op.onsuccess = () => {
          cleared = !op.result || op.result.owner === recoveryOwner;
          if (cleared && op.result) store.delete(key);
        };
        tx.oncomplete = () => { db.close(); resolve(mode === 'retire' ? cleared : op.result); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }
  async function backup() {
    if (busy || importing || finishing || opening || approved || backupBusy) return;
    backupBusy = true;
    try {
      if (await dirty()) await recovery('put', {blob:await adapter.export(), bound, naming, saved, historical, time:Date.now(), kind:adapter.type});
    } catch (_) { say('Sikkerhedskopien kunne ikke gemmes. Brug Gem projekt.', true); }
    finally { backupBusy = false; }
  }
  const clean = (s, max) => String(s || '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max);
  const fileName = n => [n.classroom, n.student, n.title].join(' - ').replace(/[\\/:*?"<>|]/g, '-').slice(0, 160) + adapter.extension;
  function show(content) {
    if (dialog.open) dialog.close();
    const heading = content.querySelector('h2');
    if (heading) { heading.id = 'project-dialog-title'; dialog.setAttribute('aria-labelledby', heading.id); }
    else dialog.removeAttribute('aria-labelledby');
    dialog.replaceChildren(content);
    dialog.classList.toggle('project-picker', Boolean(content.querySelector('iframe')));
    dialog.showModal();
  }
  const saveContextReady = () => !!(started && naming && !historical && !importing && !finishing && !opening && !approved && !dialog.open);
  const saveState = () => ({ready:!busy && saveContextReady(), stored:!!bound && Number(bound.expected) > 0, historical});
  async function save(options = {}) {
    if (!bound || busy) return false;
    busy = true;
    const target = bound;
    const context = {background:options.background === true};
    const backgroundCurrent = () => saveContextReady() && naming === options.expectedNaming;
    try {
      if (adapter.prepareSave) await adapter.prepareSave(context);
      if (options.background === true && !backgroundCurrent()) return null;
      const title = naming && adapter.setName && adapter.name() ? clean(adapter.name(), 100) : '';
      const update = title ? {name:title, filename:fileName({...naming, title})} : {};
      const sig = await signature(context), blob = await adapter.export(context);
      if (options.background === true && !backgroundCurrent()) return null;
      if (target !== bound) throw Error('Projektet blev skiftet. Gem det nye projekt igen.');
      const query = new URLSearchParams({...target, ...update, kind:adapter.type,
        ...(options.background === true ? {autosave:'1'} : {})});
      const meta = await (await request(base + 'save?' + query, {method:'POST',
        headers:{'Content-Type':'application/octet-stream', 'X-Elevhub-Project':'1'}, body:blob})).json().catch(() => null);
      if (target !== bound) return false;
      if (!Number.isSafeInteger(meta?.revision) || meta.revision < 1 || (meta.id && meta.id !== target.id)) {
        throw Error('Arkivet har ikke bekræftet gemningen. Hold projektet åbent, og prøv igen.');
      }
      if (title) { naming.title = title; Object.assign(target, update); }
      target.expected = meta.revision; saved = sig;
      if (!context.background) historical = false;
      say('Gemt på denne computer · ' + target.folder + ' · ' + target.name);
      window.dispatchEvent(new CustomEvent('elevhub-project-saved', {detail:naming}));
      return true;
    } catch (error) { say(error.message, true); return false; }
    finally { busy = false; }
  }
  function saveDialog(copy = false, starting = false, draft = null, warning = '') {
    return new Promise(resolve => {
      const form = node('form', undefined, {novalidate:'', autocomplete:'off'});
      form.append(node('h2', starting ? 'Nyt projekt' : copy ? 'Gem en kopi' : 'Gem dit projekt'));
      const fields = node('div', undefined, {class:'project-fields'});
      const maxTitle = adapter.titleLimit || 100;
      const classroom = node('input', undefined, {id:'project-classroom', required:'', maxlength:'40', list:'project-class-options'});
      const student = node('input', undefined, {id:'project-student', required:'', maxlength:'60'});
      const title = node('input', undefined, {id:'project-title', required:'', maxlength:maxTitle});
      classroom.value = draft?.classroom ?? naming?.classroom ?? '';
      student.value = draft?.student ?? naming?.student ?? '';
      title.value = draft?.title ?? (adapter.name() || naming?.title || '');
      classroom.placeholder = 'Fx 4.B';
      student.placeholder = 'Fx Alma';
      title.placeholder = 'Giv dit projekt et navn';
      for (const [text, input] of [['Klasse', classroom], ['Dit fornavn', student], ['Projektets navn', title]]) {
        const label = node('label', text, {for:input.id});
        input.autocomplete = 'off';
        label.append(input); fields.append(label);
      }
      const options = node('datalist', undefined, {id:'project-class-options'});
      form.append(fields, options);
      request(base + 'list?view=classrooms').then(r => r.json()).then(data => {
        if (!form.isConnected) return;
        // An older shelf may return the full list. Never suggest loose folder names as a class.
        const classes = data.classrooms || (data.projects || []).map(p => p.folder.split(' · '))
          .filter(parts => parts.length === 2).map(parts => parts[0]);
        for (const value of [...new Set(classes)].sort((a, b) => a.localeCompare(b, 'da', {numeric:true}))) {
          options.append(node('option', undefined, {value}));
        }
      }).catch(() => { /* The class can always be entered by hand. */ });
      const submit = node('button', starting ? 'Start projekt' : copy ? 'Gem kopi' : 'Gem projekt',
        {id:starting ? 'project-start-confirm' : 'project-save-confirm', type:'submit'});
      const cancel = button(starting ? 'Åbn projekt' : 'Arbejd videre', starting ? 'project-start-open' : 'project-save-cancel');
      const error = node('p', warning, {id:'project-form-error', role:'alert', tabindex:'-1'});
      const actions = node('div', undefined, {class:'project-dialog-actions'});
      actions.append(submit, cancel);
      form.append(node('p', 'Projektet gemmes på denne computer.', {class:'project-form-hint'}), error, actions);
      let settled = false, submitting = false;
      const done = value => { if (settled) return; settled = true; cancelDialog = null; dialog.close(); resolve(value); };
      function clearError() {
        error.textContent = '';
        for (const field of [classroom, student, title]) {
          field.removeAttribute('aria-invalid'); field.removeAttribute('aria-describedby');
        }
      }
      function invalid(field, message) {
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-describedby', error.id);
        error.textContent = message;
        field.focus();
      }
      form.addEventListener('input', clearError);
      cancel.onclick = () => {
        if (busy || submitting) return;
        done(false);
        if (starting) shelf({classroom:classroom.value, student:student.value, title:title.value});
      };
      cancelDialog = () => { if (!busy && !submitting && !starting) done(false); };
      const newId = crypto.randomUUID().replaceAll('-', '');
      form.onsubmit = async event => {
        event.preventDefault();
        if (busy || submitting || settled) return;
        clearError();
        const value = {classroom:clean(classroom.value, 40), student:clean(student.value, 60), title:clean(title.value, maxTitle)};
        if (!value.classroom) return invalid(classroom, 'Skriv din klasse.');
        if (!value.student) return invalid(student, 'Skriv dit fornavn.');
        if (!value.title) return invalid(title, 'Skriv et navn til dit projekt.');
        if (title.value.trim().length > maxTitle) return invalid(title, 'Brug højst ' + maxTitle + ' tegn til projektets navn.');
        if (value.classroom.includes(' · ') || value.student.includes(' · ')) {
          return invalid(value.classroom.includes(' · ') ? classroom : student, 'Fjern midterprikken fra feltet.');
        }
        const folder = value.classroom + ' · ' + value.student;
        if ([...folder].length > 100) return invalid(student, 'Brug en kortere klasse eller et kortere fornavn.');
        const old = bound, oldNaming = naming, oldName = adapter.name();
        submitting = submit.disabled = cancel.disabled = true;
        for (const field of [classroom, student, title]) field.readOnly = true;
        try {
          if (adapter.setName) await adapter.setName(value.title);
          naming = value;
          if (starting) {
            initial = saved = await signature(); started = true; approved = false; historical = false;
            say(folder + ' · ' + value.title);
            window.dispatchEvent(new CustomEvent('elevhub-project-named', {detail:value}));
            done(true); return;
          }
          bound = {id:copy || !old ? newId : old.id, name:value.title, folder,
            filename:fileName(value), expected:copy || !old ? 0 : old.expected};
          if (!await save()) throw Error(status.textContent.replace(/^Fejl: /, ''));
          done(true);
        } catch (e) {
          naming = oldNaming; bound = old;
          error.textContent = e.message;
          if (adapter.setName && adapter.name() !== oldName) {
            try { await adapter.setName(oldName); }
            catch (_) { error.textContent += ' Kontrollér projektets navn, før du gemmer igen.'; }
          }
          error.focus();
        } finally {
          if (!settled) {
            submitting = submit.disabled = cancel.disabled = false;
            for (const field of [classroom, student, title]) field.readOnly = false;
          }
        }
      };
      show(form);
      if (draft) cancel.focus();
      else if (copy && classroom.value && student.value) { title.focus(); title.select(); }
      else classroom.focus();
    });
  }
  const saveProject = (options = {}) => {
    // Check and acquire save()'s busy lock in one synchronous turn. Apps may
    // have awaited dirty() while a different pupil or import took over.
    if (options.background === true && (!saveState().ready || naming !== options.expectedNaming)) return null;
    if (bound) return save(options);
    if (!naming) return saveDialog();
    bound = {id:crypto.randomUUID().replaceAll('-', ''), name:naming.title,
      folder:naming.classroom + ' · ' + naming.student, filename:fileName(naming), expected:0};
    return save(options);
  };
  async function clearWork() {
    if (typeof adapter.reset !== 'function') throw Error('Værkstedet er ikke klar til elevskift. Dit arbejde er stadig åbent.');
    importing = true;
    try {
      // Remove the recoverable copy before allowing a new pupil to enter.
      while (backupBusy) await new Promise(r => setTimeout(r, 25));
      await recovery('delete'); await adapter.reset();
      bound = naming = null;
      started = false; historical = false;
      sessionStorage.removeItem('elevhub-project-binding-' + key);
      localStorage.removeItem('elevhub-project-folder');
      initial = saved = await signature(); approved = true;
      document.getElementById('elevhub-project-recover').hidden = true;
      say('Klar til en ny elev.');
    } finally { importing = false; }
  }
  async function finishImpl(replacing = null) {
    if (busy || importing) { say('Vent, til projektet er færdigt med at gemme eller åbne.', true); return false; }
    if (adapter.prepareFinish) await adapter.prepareFinish();
    const changed = await dirty();
    if (replacing && opening !== replacing) return false;
    if (!changed) {
      if (!replacing) await clearWork();
      return true;
    }
    return new Promise(resolve => {
      const content = node('div');
      const project = adapter.name() || naming?.title;
      content.append(node('h2', 'Vil du gemme, inden du går videre?'),
        node('p', project ? 'Du har ændret “' + project + '”.' : 'Du har ændringer, som ikke er gemt.'));
      const yes = button('Gem og afslut', 'project-finish-save'), no = button('Afslut uden at gemme', 'project-finish-discard');
      const back = button('Arbejd videre', 'project-finish-continue'), error = node('p', '', {role:'alert', tabindex:'-1'});
      const actions = node('div', undefined, {class:'project-dialog-actions'});
      actions.append(yes, back, no);
      content.append(error, actions);
      let settled = false;
      const done = result => { if (settled) return; settled = true; cancelDialog = null; dialog.close(); resolve(result); };
      back.onclick = cancelDialog = () => { if (!back.disabled) done(false); };
      async function complete(saving) {
        if (settled || yes.disabled) return;
        error.textContent = '';
        yes.disabled = no.disabled = back.disabled = true;
        try {
          if (saving && !await saveProject()) {
            if (!dialog.contains(error)) { done(false); return; }
            throw Error(status.textContent.replace(/^Fejl: /, '') || 'Projektet kunne ikke gemmes. Prøv igen.');
          }
          if (currentRequest) {
            const check = await (await request(sessions + 'status?id=' + currentRequest)).json();
            if (check.state !== 'pending') { done(false); return; }
          }
          if (saving && await dirty()) throw Error('Projektet blev ændret under gemning. Gem igen, før du afslutter.');
          // During a switch the current scene stays intact until import has succeeded.
          if (!replacing) await clearWork();
          done(true);
        } catch (e) {
          error.textContent = e.message; say(e.message, true);
          yes.disabled = no.disabled = back.disabled = false;
          if (!dialog.open || !dialog.contains(error)) show(content);
          cancelDialog = back.onclick;
          error.focus();
        }
      }
      yes.onclick = () => complete(true); no.onclick = () => complete(false);
      show(content); back.focus();
    });
  }
  function finish() {
    if (opening) {
      if (busy || !dialog.querySelector('iframe')) return Promise.resolve(false);
      cancelOpen();
    }
    if (!finishing) finishing = finishImpl().catch(e => { say(e.message, true); return false; }).finally(() => { finishing = null; });
    return finishing;
  }
  async function replaceProject(build) {
    const previousName = naming ? {...naming} : null;
    if (!await finish()) return false;
    importing = true;
    try {
      await build();
      naming = previousName; bound = null; saved = null; approved = false; historical = false;
      started = !!naming;
      if (naming) {
        if (adapter.setName) await adapter.setName(naming.title);
        say(naming.classroom + ' · ' + naming.student + ' · ' + naming.title);
        window.dispatchEvent(new CustomEvent('elevhub-project-named', {detail:naming}));
      } else saveDialog(false, true);
      return true;
    } catch (e) { say(e.message, true); saveDialog(false, true); return false; }
    finally { importing = false; }
  }
  async function switchProject(attempt, blob, name) {
    if (adapter.validateImport) await adapter.validateImport(blob);
    // MakeCode delivers its latest edits on prepareFinish, before the dirty check.
    if (opening !== attempt || !await finishImpl(attempt) || opening !== attempt) return null;
    busy = importing = true;
    while (backupBusy) await new Promise(resolve => setTimeout(resolve, 25));
    const previous = started ? {name:adapter.name(), blob:await adapter.export()} : null;
    let nextSignature;
    try {
      await adapter.import(blob, name);
      nextSignature = await signature();
    } catch (error) {
      if (previous) {
        try { await adapter.import(previous.blob, previous.name); }
        catch (_) {
          await recovery('put', {...previous, bound, naming, saved, historical, time:Date.now(), kind:adapter.type});
          document.getElementById('elevhub-project-recover').hidden = false;
          throw Error('Åbningen blev afbrudt. Vælg Gendan efter afbrydelse for at hente dit arbejde.');
        }
      }
      throw error;
    }
    return {previous, nextSignature};
  }
  async function load(id, revision = '') {
    if (busy || importing || finishing || (opening && !dialog.querySelector('iframe'))) return;
    cancelOpen();
    const attempt = new AbortController();
    opening = attempt;
    const current = () => opening === attempt;
    const read = action => request(base + action + '?' + new URLSearchParams({id, revision}), {signal:attempt.signal});
    const pickerError = dialog.querySelector('#project-library-error');
    if (pickerError) pickerError.hidden = true;
    try {
      if (!/^[a-f0-9]{32}$/.test(id)) throw Error('Vælg et projekt fra arkivet.');
      const info = await (await read('open-info')).json();
      if (!current()) return;
      if (info.program !== adapter.type) throw Error('Projektet hører til et andet værksted.');
      const m = info.project;
      if (m?.id !== id || ![m.name, m.filename, m.folder].every(v => typeof v === 'string') ||
          !Number.isSafeInteger(m.revision) || m.revision < 1) throw Error('Projektoplysningerne kunne ikke læses.');
      const blob = info.editable ? new Blob([JSON.stringify(info.editable)], {type:'application/json'}) :
        await (await read('file')).blob();
      if (!current()) return;
      const switched = await switchProject(attempt, blob, m.name);
      if (!switched) return;
      const {previous, nextSignature} = switched;
      const parts = m.folder.split(' · ');
      naming = parts.length === 2 ? {classroom:parts[0], student:parts[1], title:m.name} : null;
      bound = m.filename.toLowerCase().endsWith(adapter.extension.toLowerCase()) ?
        {id:m.id, name:m.name, folder:m.folder, filename:m.filename, expected:m.revision} : null;
      historical = !!(revision && Number(revision) !== m.revision);
      saved = historical ? null : nextSignature; approved = false;
      started = true;
      if (naming) window.dispatchEvent(new CustomEvent('elevhub-project-named', {detail:naming}));
      cancelDialog = null;
      if (dialog.open) dialog.close();
      history.replaceState(null, '', location.pathname);
      say('Åbnet ' + m.name + ' · ' + m.folder);
      if (previous) {
        try {
          if (await recovery('retire')) document.getElementById('elevhub-project-recover').hidden = true;
        } catch (_) {
          say('Projektet er åbnet. Den gamle sikkerhedskopi kunne ikke fjernes.', true);
        }
      }
    } catch (e) {
      if (!current()) return;
      const message = e instanceof SyntaxError ? 'Projektet kunne ikke læses. Vælg en anden fil.' : e.message;
      say(message, true);
      const error = dialog.open && dialog.querySelector('#project-library-error');
      if (error) { error.hidden = false; error.textContent = message; error.focus(); }
      else if (!started) saveDialog(false, true, null, message);
    } finally {
      if (current()) { opening = null; busy = importing = false; }
    }
  }
  function shelf(draft = null) {
    if (busy || importing || finishing) return;
    cancelOpen();
    const content = node('div'); content.append(node('h2', 'Åbn et projekt'));
    const error = node('p', '', {id:'project-library-error', role:'alert', tabindex:'-1'}); error.hidden = true;
    const frame = node('iframe', undefined, {title:'Projektarkiv', src:'/_elevhub/projekter/?pick=' + adapter.type});
    const close = button(started ? 'Arbejd videre' : 'Tilbage', 'project-library-close');
    close.onclick = () => {
      if (busy) return;
      cancelOpen();
      cancelDialog = null;
      dialog.close();
      if (!started) saveDialog(false, true, draft);
    };
    cancelDialog = close.onclick;
    content.append(error, frame, close); show(content);
  }
  async function poll() {
    if (polling || importing) return;
    polling = true;
    try {
      const changed = await dirty(); if (changed) approved = false;
      const data = await post('poll', {client, kind:adapter.type, dirty:changed, active:!approved});
      if (data.request?.state === 'pending' && !currentRequest) {
        currentRequest = data.request.id;
        finish().then(async ok => {
          try { await post('ack', {client, id:currentRequest, state:ok ? 'completed' : 'cancelled'}); }
          catch (_) { say('Afslutningen kunne ikke bekræftes. Prøv Til start igen.', true); }
          finally { currentRequest = null; }
        });
      } else if (currentRequest && data.request?.id === currentRequest && data.request.state !== 'pending') cancelDialog?.();
    } catch (_) { /* Kiosk navigation requires a confirmed response. */ }
    finally { polling = false; }
  }
  async function start() {
    if (!dialog) {
      dialog = node('dialog', undefined, {id:'elevhub-project-dialog', 'aria-label':'Dit projekt'});
      document.body.append(dialog);
      dialog.addEventListener('cancel', e => { e.preventDefault(); if (!busy && cancelDialog) cancelDialog(); });
      const loading = node('div'); loading.append(node('h2', 'Gør værkstedet klar …'));
      show(loading);
    }
    adapter = window.ElevhubProjectAdapter;
    if (!adapter) {
      if (window.ElevhubProjectStartupError) throw Error(window.ElevhubProjectStartupError);
      setTimeout(() => start().catch(startFailed), 250); return;
    }
    if (document.getElementById('elevhub-project-bar')) return;
    const bar = node('section', undefined, {id:'elevhub-project-bar', 'aria-label':'Gem og åbn projekter'});
    const saveButton = button('Gem projekt', 'elevhub-project-save'), open = button('Åbn projekt', 'elevhub-project-open');
    const copy = button('Gem kopi', 'elevhub-project-copy'), recover = button('Gendan efter afbrydelse', 'elevhub-project-recover');
    recover.hidden = true; status = node('span', 'Gem med klasse, navn og projektnavn.', {role:'status'});
    bar.append(saveButton, open, copy, recover, status); document.body.prepend(bar); document.body.classList.add('elevhub-project-ready');
    const existingSave = document.getElementById('save-project');
    const inline = adapter.inline?.save && adapter.inline.open && adapter.inline.status && adapter.inline.actions ? adapter.inline
      : existingSave && ['laser', 'folie'].includes(adapter.type)
        ? {save:existingSave, open:document.getElementById('import-button'), status:document.getElementById('save-status'), actions:document.querySelector('.project-actions')}
        : null;
    if (inline) {
      // Reuse the editor's visible controls rather than displaying two save bars.
      bar.hidden = true; document.body.classList.add('elevhub-project-inline');
      status = inline.status;
      if (inline === adapter.inline) recover.className = 'button';
      inline.actions.append(recover);
      inline.save.onclick = () => saveProject();
      inline.open.onclick = () => shelf();
      inline.active = true;
    }
    initial = await signature(); saved = adapter.hasContent && await adapter.hasContent() ? null : initial;
    saveButton.onclick = () => saveProject(); open.onclick = () => shelf(); copy.onclick = () => saveDialog(true);
    recover.onclick = async () => {
      if (opening || importing || finishing || busy) return;
      const attempt = new AbortController();
      opening = attempt;
      try {
        const old = await recovery('get');
        if (opening !== attempt || !old || old.kind !== adapter.type) return;
        const name = old.name || old.naming?.title || old.bound?.name || 'Gendannet projekt';
        if (!await switchProject(attempt, old.blob, name)) return;
        bound = old.bound; naming = old.naming; saved = old.saved; approved = false;
        // Old recovery records did not distinguish dirty work from an opened
        // historical revision. Keep an ambiguous bound copy read-only to autosave.
        historical = typeof old.historical === 'boolean' ? old.historical : !!(bound && saved === null);
        started = true; if (dialog.open) dialog.close();
        recover.hidden = true; say('Arbejdet er gendannet. Gem projektet, når du er klar.');
      } catch (e) { if (opening === attempt) say(e.message, true); }
      finally {
        if (opening === attempt) { opening = null; busy = importing = false; }
      }
    };
    recovery('get').then(v => { recover.hidden = !v; }).catch(() => {});
    window.ElevhubProjectSession = {finish, save:saveProject, saveState, open:shelf, dirty, reset:clearWork,
      replace:replaceProject, begin:() => { approved = false; return saveDialog(false, true); }, naming:() => naming};
    window.addEventListener('elevhub-project-changed', () => {
      if (importing) return;
      bound = null; saved = null; approved = false; historical = false;
      sessionStorage.removeItem('elevhub-project-binding-' + key);
      say('Nyt projekt · gem med klasse, navn og projektnavn.');
    });
    window.addEventListener('message', e => {
      if (e.origin !== location.origin || e.source !== dialog.querySelector('iframe')?.contentWindow) return;
      if (e.data?.type === 'elevhub-open-project') load(e.data.id, e.data.revision || '');
      else if (e.data?.type === 'elevhub-close-project-picker' && dialog.open && !busy) cancelDialog?.();
    });
    window.addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey) || !['s', 'o'].includes(e.key.toLowerCase())) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (dialog.open) return;
      if (e.key.toLowerCase() === 's') saveProject(); else shelf();
    }, true);
    document.addEventListener('click', async e => {
      const link = e.target.closest('a[href]');
      if (!link || link.hasAttribute('download') || link.target === '_blank' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const url = new URL(link.href, location.href);
      if (!['http:', 'https:', 'file:'].includes(url.protocol) || url.href.split('#')[0] === location.href.split('#')[0]) return;
      e.preventDefault(); e.stopImmediatePropagation(); if (await finish()) location.assign(url.href);
    }, true);
    let changed = saved !== initial;
    setInterval(async () => { try { changed = await dirty(); } catch (_) { changed = true; } }, 500);
    window.addEventListener('beforeunload', e => { if (!approved && changed) { e.preventDefault(); e.returnValue = ''; } });
    window.addEventListener('pagehide', () => {
      fetch(sessions + 'poll', {method:'POST', keepalive:true, headers:{'Content-Type':'application/json', 'X-Elevhub-Session':'1'},
        body:JSON.stringify({client, kind:adapter.type, dirty:changed, active:false})}).catch(() => {});
    });
    const q = new URL(location.href).searchParams;
    if (q.get('elevhub_project')) await load(q.get('elevhub_project'), q.get('elevhub_revision') || '');
    else {
      if (adapter.hasContent && await adapter.hasContent()) await backup();
      importing = true;
      try { if (adapter.reset) await adapter.reset(); initial = saved = await signature(); }
      finally { importing = false; }
      saveDialog(false, true);
    }
    window.addEventListener('pageshow', event => { if (event.persisted && approved) { approved = false; saveDialog(false, true); } });
    setInterval(poll, 750); setInterval(backup, 15000); poll();
  }
  function startFailed(error) {
    if (status) say(error.message, true);
    const content = node('div'), retry = button('Prøv igen', 'project-start-retry');
    content.append(node('h2', 'Værkstedet kunne ikke gøres klar'), node('p', error.message), retry);
    retry.onclick = () => location.reload();
    show(content);
  }
  start().catch(startFailed);
})();

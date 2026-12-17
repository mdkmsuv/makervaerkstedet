/* Teacher file library. Keep an unconfirmed reprint id across navigation so
   a lost receipt never requires creating a second submission. */
(() => {
  'use strict';
  const receipts = new Map();
  const validDigest = value => /^[a-f0-9]{64}$/.test(value);
  const validGeneration = value => /^[a-f0-9]{32}$/.test(value);
  const qualities = {fast:'Hurtig', standard:'Standard', beautiful:'Smuk'};
  const size = value => {
    const bytes = Number(value || 0);
    if (bytes < 1024) return bytes + ' byte';
    const divisor = bytes < 1048576 ? 1024 : 1048576;
    return (bytes / divisor).toLocaleString('da-DK', {maximumFractionDigits:1}) + (divisor === 1024 ? ' KiB' : ' MiB');
  };
  const date = value => new Date(value * 1000).toLocaleDateString('da-DK');
  function receipt(generation, value) {
    // Random identifiers only. No filenames or pupil details in web storage.
    const key = 'mkv-print-' + generation;
    if (value === undefined) {
      let saved = receipts.get(key);
      try { saved ||= sessionStorage.getItem(key); } catch {}
      return /^[a-f0-9-]{36}$/.test(saved) ? saved : null;
    }
    if (value) receipts.set(key, value);
    else receipts.delete(key);
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch {}
  }

  PanelTools.register('printbibliotek', ({root, signal, request, confirm, download, button, element, find, navigation}) => {
    root.innerHTML = `
      <div class="tool-filters">
        <label>Søg efter model<input id="library-search" type="search" maxlength="120" autocomplete="off" placeholder="Filnavn"></label>
        <button type="button" class="btn" id="library-refresh">Hent igen</button>
      </div>
      <p class="tool-warning" role="status" id="library-warning" hidden></p>
      <p class="error" role="alert" id="library-error"></p>
      <p id="library-feedback" role="status" tabindex="-1"></p>
      <div class="tool-list" id="library-pending"></div>
      <div class="tool-list" id="library-list"></div>
      <div class="tool-pager">
        <output id="library-page" aria-live="polite"></output>
        <button type="button" class="btn" id="library-prev" disabled>Forrige</button>
        <button type="button" class="btn" id="library-next" disabled>Næste</button>
      </div>
      <details class="tool-details">
        <summary>Plads og opbevaring</summary>
        <p id="library-storage" class="small muted"></p>
        <form class="tool-filters" id="library-policy-form">
          <label>Dage uden brug<input id="library-days" type="number" min="1" max="3650" required></label>
          <label>Lagerloft i MiB<input id="library-quota" type="number" min="25" max="1048576" required></label>
          <button type="submit" class="btn" disabled>Gem opbevaring</button>
          <button type="button" class="btn" id="policy-reset" hidden>Fortryd ændringer</button>
        </form>
        <p class="small muted">Gamle modeller markeres til oprydning. Du vælger selv, hvad der skal slettes.</p>
        <p role="status" id="policy-status" tabindex="-1"></p>
      </details>`;
    const list = find('#library-list'), pending = find('#library-pending');
    const prev = find('#library-prev'), next = find('#library-next'), output = find('output');
    const feedback = find('#library-feedback'), warning = find('#library-warning'), error = find('#library-error');
    const search = find('#library-search'), refresh = find('#library-refresh');
    const days = find('#library-days'), quota = find('#library-quota'), save = find('[type=submit]');
    const policyNote = find('#policy-status'), form = find('#library-policy-form');
    let page = 1, revision = 0, timer, changing = false, pageData, dirty = false, policyVersion, policyRequest;
    const reset = find('#policy-reset');
    const deletes = navigation.deletes || new Map();
    search.value = navigation.query || '';
    page = navigation.page || 1;

    function controls() {
      const reading = list.hasAttribute('aria-busy');
      prev.disabled = changing || reading || !pageData || page <= 1;
      next.disabled = changing || reading || !pageData?.has_more;
      refresh.disabled = changing || reading;
      search.disabled = changing;
      save.disabled = changing || reading || !pageData?.policy || !dirty;
      reset.hidden = !dirty;
      reset.disabled = changing || reading;
      for (const control of root.querySelectorAll('.tool-list button')) {
        control.disabled = changing || reading || control.hasAttribute('data-unavailable');
      }
    }

    async function perform(task) {
      if (changing || signal.aborted) return;
      clearTimeout(timer);
      changing = true;
      error.textContent = '';
      controls();
      try {
        await task();
      } catch (e) {
        if (!signal.aborted) error.textContent = e.message;
      } finally {
        changing = false;
        controls();
      }
    }

    async function reprint(file) {
      const previous = receipt(file.generation);
      const label = previous ? 'Hent svar' : 'Send til køen';
      const text = previous ? 'Kontrollér den samme indsendelse af ' + file.filename + '.'
        : file.filename + ' · ' + (qualities[file.quality] || 'Standard') + ' · ' + (file.colour || 'Automatisk farve');
      if (!await confirm(previous ? 'Mangler svaret?' : 'Print modellen igen?', text, label)) return;
      await perform(async () => {
        const requestId = previous || crypto.randomUUID();
        receipt(file.generation, requestId);
        feedback.textContent = 'Afventer svar fra printkøen …';
        feedback.focus();
        try {
          const result = await request('library/' + file.digest + '/reprint',
            {request_id:requestId, quality:file.quality || 'standard', colour:file.colour || null});
          if (result.request_id !== requestId || !/^[a-f0-9]{32}$/.test(result.id)) throw new Error('Kvitteringen mangler.');
          receipt(file.generation, null);
          feedback.textContent = 'Printkøen har modtaget ' + file.filename + '.';
          await load();
        } catch (e) {
          if (signal.aborted) return;
          if ([400,409].includes(e.status)) receipt(file.generation, null);
          feedback.textContent = receipt(file.generation) ? 'Brug Hent svar på samme model for at undgå et ekstra print.' : '';
          render(pageData);
          throw e;
        }
      });
    }

    async function remove(file, pendingBody) {
      const title = pendingBody ? 'Genoptag sletningen?' : 'Slet modellen?';
      if (!await confirm(title, file.filename + ' fjernes fra biblioteket. Navnet fjernes også fra afsluttede print.', 'Slet model')) return;
      await perform(async () => {
        const body = pendingBody || {request_id:crypto.randomUUID(), generation:file.generation, confirmed:true};
        if (!pendingBody && deletes.has(file.digest)) return;
        deletes.set(file.digest, {file, body});
        feedback.textContent = 'Afventer bekræftelse …';
        feedback.focus();
        try {
          const result = await request('library/' + file.digest + '/delete', body);
          if (result.status !== 'completed' || result.request_id !== body.request_id || result.digest !== file.digest)
            throw new Error('Sletningen kunne ikke bekræftes.');
          deletes.delete(file.digest);
          feedback.textContent = 'Sletningen af ' + file.filename + ' er bekræftet.';
          await load();
        } catch (e) {
          if (signal.aborted) return;
          if ([400,409].includes(e.status)) deletes.delete(file.digest);
          feedback.textContent = 'Sletningen er ikke bekræftet.';
          renderPending();
          if (pageData) list.replaceChildren(...pageData.files.map(fileRow));
          throw e;
        }
      });
    }

    function renderPending() {
      pending.replaceChildren();
      for (const {file, body} of deletes.values()) {
        const row = element('div', null, 'tool-item');
        row.append(element('strong', 'Afventer sletning · ' + file.filename),
          button('Tjek sletningen', () => remove(file, body)));
        pending.append(row);
      }
    }

    function fileRow(file) {
      const row = element('article', null, 'tool-item'), detail = element('div');
      const usable = !file.integrity || file.integrity === 'present';
      detail.append(element('h3', file.filename), element('p', [
        file.last_used && 'Senest brugt ' + date(file.last_used), size(file.size),
        !usable ? 'Fil mangler eller er beskadiget' : file.in_use ? 'I brug' : file.expired ? 'Klar til oprydning' : ''
      ].filter(Boolean).join(' · '), 'small muted'));
      const actions = element('div', null, 'tool-actions');
      const get = button('Hent STL', async event => {
        const control = event.currentTarget;
        await perform(async () => {
          feedback.textContent = 'Henter ' + file.filename + ' …';
          const name = file.filename.replace(/\.stl$/i, '') + '.stl';
          await download('library/' + file.digest + '/download', name, 'application/octet-stream');
          feedback.textContent = 'Modellen er hentet.';
        });
        if (!signal.aborted && document.activeElement === document.body) control.focus({preventScroll:true});
      });
      const send = button(receipt(file.generation) ? 'Hent svar' : 'Send til køen', () => reprint(file));
      const del = button('Slet', () => remove(file));
      if (!usable || deletes.has(file.digest)) { get.dataset.unavailable = ''; send.dataset.unavailable = ''; }
      if (file.in_use || deletes.has(file.digest) || receipt(file.generation)) del.dataset.unavailable = '';
      for (const control of [get, send, del]) control.setAttribute('aria-label', control.textContent + ' · ' + file.filename);
      actions.append(get, send, del);
      row.append(detail, actions);
      return row;
    }

    function render(data) {
      if (!data) return;
      const {files, storage, policy, recovery} = data;
      if (!Array.isArray(files) || files.some(f => !validDigest(f.digest) || !validGeneration(f.generation)
          || typeof f.filename !== 'string')) throw new Error('Bibliotekets svar kunne ikke læses.');
      const notes = [];
      if (storage?.warning) notes.push('Biblioteket nærmer sig lagerloftet.');
      if (recovery?.preserved_count) notes.push(recovery.preserved_count === 1 ?
        '1 midlertidig indsendelse er bevaret og kræver kontrol.' :
        recovery.preserved_count + ' midlertidige indsendelser er bevaret og kræver kontrol.');
      if (recovery?.deferred || storage?.pending_deletions_deferred) notes.push('Oprydningen fortsætter i mindre portioner.');
      warning.hidden = !notes.length;
      warning.textContent = notes.join(' ');
      find('#library-storage').textContent = storage ? size(storage.used_bytes) + ' af ' + size(storage.quota_bytes) +
        ' brugt · ' + size(storage.free_bytes) + ' ledigt på drevet.' : '';
      for (const item of storage?.pending_deletions || []) {
        if (!validDigest(item.digest) || !validGeneration(item.generation) || deletes.has(item.digest)) continue;
        if (typeof item.request_id !== 'string' || !item.request_id) continue;
        const file = files.find(f => f.digest === item.digest && f.generation === item.generation) ||
          {...item, filename:'Model ' + item.digest.slice(0,8)};
        deletes.set(item.digest, {file, body:{request_id:item.request_id, generation:item.generation, confirmed:true}});
      }
      renderPending();
      if (policy && !dirty) {
        days.value = policy.retention_days ?? 90;
        quota.value = Math.ceil((policy.quota_bytes ?? 1073741824) / 1048576);
        policyVersion = policy.version;
      }
      list.replaceChildren(...files.map(fileRow));
      prev.hidden = next.hidden = page === 1 && !data.has_more;
      output.textContent = files.length ? 'Side ' + page + ' · ' + data.total + (data.total === 1 ? ' model' : ' modeller')
        : search.value.trim() ? 'Ingen modeller passer til søgningen.' : 'Biblioteket er tomt.';
    }

    async function load() {
      const read = ++revision;
      clearTimeout(timer);
      list.setAttribute('aria-busy','true');
      controls();
      error.textContent = '';
      output.textContent = 'Henter modeller …';
      try {
        const query = new URLSearchParams({page:String(page), page_size:'6', query:search.value.trim()});
        const data = await request('library?' + query);
        if (read !== revision || signal.aborted) return;
        if (!data.files?.length && page > 1 && data.total >= 0) {
          page = Math.max(1, Math.ceil(data.total / 6));
          return await load();
        }
        render(data);
        pageData = data;
      } catch (e) {
        if (read !== revision || signal.aborted) return;
        list.replaceChildren();
        pageData = null;
        pending.replaceChildren();
        warning.hidden = true;
        find('#library-storage').textContent = '';
        output.textContent = '';
        error.textContent = e.message;
      } finally {
        if (read === revision && !signal.aborted) { list.removeAttribute('aria-busy'); controls(); }
      }
    }

    search.oninput = () => {
      revision++;
      page = 1;
      clearTimeout(timer);
      feedback.textContent = '';
      list.setAttribute('aria-busy','true');
      controls();
      timer = setTimeout(load, 220);
    };
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      Object.assign(navigation,{query:search.value, page, deletes});
    }, {once:true});
    refresh.onclick = async () => {
      const focused = document.activeElement === refresh;
      await load();
      if (focused && !signal.aborted && document.activeElement === document.body) refresh.focus();
    };
    reset.onclick = async () => {
      dirty = false;
      policyRequest = null;
      policyNote.textContent = '';
      days.focus();
      await load();
    };
    prev.onclick = () => { page--; void load().then(() => !signal.aborted && search.focus()); };
    next.onclick = () => { page++; void load().then(() => !signal.aborted && search.focus()); };
    form.oninput = () => {
      dirty = true;
      policyRequest = null;
      policyNote.textContent = '';
      controls();
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (save.disabled) return;
      void perform(async () => {
        const body = policyRequest ||= {request_id:crypto.randomUUID(), expected_version:policyVersion,
          retention_days:days.valueAsNumber, quota_bytes:quota.valueAsNumber * 1048576};
        policyNote.textContent = 'Gemmer opbevaring …';
        policyNote.focus();
        days.disabled = quota.disabled = true;
        try {
          const result = await request('library/policy', body);
          if (!Number.isInteger(result.policy?.version)) throw new Error('Opbevaringen kunne ikke bekræftes.');
          policyRequest = null;
          dirty = false;
          policyNote.textContent = 'Reglen er gemt. Alle modeller er bevaret.';
          await load();
        } catch (e) {
          if (signal.aborted) return;
          policyNote.textContent = e.status === 409
            ? 'En anden har ændret reglen. Vælg Fortryd ændringer for at hente den nye regel.' : e.message;
        } finally { days.disabled = quota.disabled = false; }
      });
    };
    void load();
  });
})();

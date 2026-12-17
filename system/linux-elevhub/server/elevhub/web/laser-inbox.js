/* A short list and the selected drawing. Fetch drawings on demand from the
   local queue, never from a URL supplied by an uploaded file. */
(() => {
  'use strict';
  const labels = {received:'Modtaget', ready:'Gennemset', done:'Færdig'};
  PanelTools.register('laser', ({root, signal, request, command, confirm, download, button, element, base, find, navigation}) => {
    root.innerHTML = `
      <div class="tool-filters">
        <label>Søg<input type="search" id="laser-search" maxlength="120" placeholder="Elev, projekt eller nummer" autocomplete="off"></label>
        <label>Klasse<select id="laser-class"><option value="">Alle klasser</option></select></label>
        <label>Status<select id="laser-filter">
          <option value="open">Åbne afleveringer</option>
          <option value="received">Modtaget</option><option value="ready">Gennemset</option>
          <option value="done">Færdig</option><option value="all">Alle</option>
        </select></label>
        <button type="button" class="btn" id="inbox-refresh">Hent igen</button>
      </div>
      <p class="error" id="inbox-error" role="alert"></p>
      <button type="button" class="btn" id="inbox-retry" hidden>Hent svar igen</button>
      <p id="inbox-result" role="status" tabindex="-1"></p>
      <div class="inbox-layout">
        <section aria-label="Afleveringer i køen">
          <p id="inbox-notice" class="muted" role="status"></p>
          <div id="inbox-list"></div>
          <div class="tool-pager" id="inbox-pages">
            <output id="inbox-page"></output>
            <button type="button" class="btn" id="inbox-prev">Forrige</button>
            <button type="button" class="btn" id="inbox-next">Næste</button>
          </div>
        </section>
        <section id="inbox-detail" class="tool-block" aria-label="Valgt aflevering" hidden></section>
      </div>`;
    const list = find('#inbox-list'), detail = find('#inbox-detail'), notice = find('#inbox-notice');
    const result = find('#inbox-result'), error = find('#inbox-error');
    const next = find('#inbox-next'), prev = find('#inbox-prev'), pager = find('#inbox-pages');
    const refresh = find('#inbox-refresh'), search = find('#laser-search'), classroom = find('#laser-class'), status = find('#laser-filter');
    let jobs = [], cursor = null, nextCursor = null, history = [], selected, timer, revision = 0, busy = false, reading = false;
    let stations = [], pending = null;
    if (navigation.filter) {
      search.value = navigation.search;
      status.value = navigation.filter;
      if (navigation.classroom) classroom.append(new Option(navigation.classroom, navigation.classroom, true, true));
      cursor = navigation.cursor;
      history = navigation.history;
      if (navigation.jobId) selected = {id:navigation.jobId};
    }
    const retry = find('#inbox-retry');
    retry.onclick = () => { if (pending) void sendWorkflow(pending); };
    const target = job => job.project + ' · ' + job.student + ' · ' + job.classroom + ' · Nr. ' + job.id.slice(0,8).toUpperCase();
    const valid = job => job && /^[a-f0-9]{32}$/.test(job.id) && Object.hasOwn(labels,job.status);
    function controls() {
      const locked = Boolean(pending) || busy;
      retry.hidden = !pending || busy;
      for (const ctrl of [search, classroom, status]) ctrl.disabled = locked;
      refresh.disabled = locked || reading;
      prev.disabled = locked || reading || !history.length;
      next.disabled = locked || reading || !nextCursor;
      for (const item of root.querySelectorAll('#inbox-list button, #inbox-detail button, #inbox-detail select')) {
        item.disabled = locked || reading || item.hasAttribute('data-unavailable');
      }
    }

    async function change(job, action, body, message, focus) {
      if (busy || reading || job !== selected) return;
      busy = true;
      error.textContent = '';
      result.textContent = 'Afventer svar …';
      controls();
      try {
        const response = await request('jobs/' + job.id + '/' + action, body);
        if (action === 'status' && response.ok !== true) throw new Error('Afleveringens status kunne ikke bekræftes.');
        if (action === 'image-mode' && response.imageModes?.[body.imageId] !== body.mode)
          throw new Error('Billedmetoden kunne ikke bekræftes.');
        result.textContent = message;
        await load({retain: true, focus});
      } catch (e) {
        if (signal.aborted) return;
        result.textContent = '';
        await load({retain: true});
        error.textContent = e.message;
        error.tabIndex = -1;
        error.focus();
      } finally {
        busy = false;
        controls();
        if (!signal.aborted && document.activeElement === document.body) {
          const restored = focus && Array.from(detail.querySelectorAll('[data-method]')).find(row => row.dataset.method === focus);
          (restored || result).focus({preventScroll:true});
        }
      }
    }

    async function update(job, next) {
      if (next === 'done' && !await confirm('Markér aflevering som færdig?',
          target(job) + '. Tegningen fjernes fra køen. Historikken bevares. Bekræft kun, når arbejdet er udført.', 'Markér færdig')) return;
      await change(job, 'status', {status:next, expected:job.status, confirmed:true}, job.project + ' · ' + labels[next]);
    }

    async function save(job, original, control) {
      if (busy || reading || job !== selected) return;
      busy = true;
      controls();
      error.textContent = '';
      result.textContent = 'Henter filen …';
      const name = [original ? 'Elevtegning' : '', job.classroom, job.student, job.project].filter(Boolean).join(' - ')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0,160);
      try {
        await download('jobs/' + job.id + (original ? '/source' : '/download'), name + '.svg', 'image/svg+xml');
        result.textContent = 'Tegningen er hentet.';
      } catch (e) {
        if (!signal.aborted) { error.textContent = e.message; result.textContent = ''; }
      } finally {
        busy = false;
        controls();
        if (!signal.aborted && document.activeElement === document.body) control.focus({preventScroll:true});
      }
    }

    function methods(job) {
      const section = element('section', null, 'inbox-methods');
      section.append(element('h4', 'Gravering af billeder'));
      for (const image of job.images) {
        const field = element('fieldset');
        field.append(element('legend', image.name));
        for (const [mode, title] of [['raster','Gråtoner'], ['vector','Konturer']]) {
          const choose = button(title, () => {
            if (mode === image.mode) return;
            void change(job, 'image-mode', {imageId:image.id, mode}, 'Metoden er gemt.', image.id + '/' + mode);
          });
          choose.dataset.method = image.id + '/' + mode;
          choose.setAttribute('aria-pressed', String(mode === image.mode));
          if (mode === 'vector' && !image.hasTrace) choose.dataset.unavailable = '';
          field.append(choose);
        }
        if (!image.hasTrace) field.append(element('p','Tegningen har ingen konturer til dette billede.', 'small muted'));
        section.append(field);
      }
      return section;
    }

    // Each action stays next to the pupil, class and drawing it belongs to.
    // Retry an unconfirmed command with its original request id.
    async function sendWorkflow(entry) {
      if (busy || reading || signal.aborted || pending && pending !== entry) return;
      pending = entry;
      busy = true;
      error.textContent = '';
      result.textContent = 'Afventer svar …';
      controls();
      try {
        const response = await command(entry);
        if (response.ok !== true || response.action !== entry.action ||
            response.result?.id !== entry.params.id || response.result.version !== entry.expected_version + 1)
          throw new Error('Vi har ikke fået bekræftet ændringen.');
        pending = null;
        result.textContent = 'Opgaven er opdateret.';
        await load({retain:true});
      } catch (e) {
        if (signal.aborted) return;
        result.textContent = '';
        if (e.status && e.status >= 400 && e.status < 500) {
          pending = null;
          await load({retain:true});
          error.textContent = e.message;
        } else error.textContent = 'Svaret mangler. Hent svaret igen for at afklare ændringen.';
      } finally {
        busy = false;
        controls();
        if (!signal.aborted) {
          const focus = pending ? retry : error.textContent ? error : result;
          focus.tabIndex = pending ? 0 : -1;
          focus.focus({preventScroll:true});
        }
      }
    }

    async function workflowChange(job, action, params, label, explanation) {
      if (busy || reading || pending || job !== selected) return;
      if (!await confirm(label + '?', target(job) + '. ' + explanation, label)) return;
      if (job !== selected || signal.aborted) return;
      await sendWorkflow({action:'laser.job.' + action, params:{id:job.id, ...params},
        expected_version:job.workflow?.version || 0, request_id:crypto.randomUUID().replaceAll('-','')});
    }

    function binding(job) {
      const row = element('details',null,'tool-details');
      row.append(element('summary','Knyt til en laserstation'));
      const label = element('label','Station');
      const select = element('select');
      for (const station of stations) select.append(new Option(station.name,station.id));
      label.append(select);
      const assign = button('Knyt til station', () => {
        const station = stations.find(item=>item.id===select.value);
        if (station) void workflowChange(job,'bind',{station_id:station.id},
          'Knyt til ' + station.name, 'Tegningen følger herefter stationens arbejdsgang.');
      });
      const actions = element('div',null,'tool-actions');
      actions.append(label,assign);
      row.append(actions);
      return row;
    }

    function workflow(job) {
      const flow = job.workflow;
      const scope = element('section',null,'inbox-flow');
      if (!flow?.step || flow.id !== job.id || flow.version !== job.workflow_version) {
        scope.append(element('p','Arbejdsgangen kunne ikke læses. Hent køen igen.', 'tool-warning'));
        return scope;
      }
      const station = stations.find(item=>item.id===job.station_id);
      const step = flow.step;
      scope.append(element('h4',flow.workflow_name + ' · ' + (station?.name || job.station_id)),
        element('p',step.label));
      const actions = element('div',null,'tool-actions');
      const advance = title => button(title, () => workflowChange(job, 'advance',
        {confirmed:true, step_id:step.id},title,'Aktuelt trin er “' + step.label + '”. Kontrollér tegningen og laserområdet først.'),'btn primary');
      if (flow.physical_done) {
        if (!flow.production_authorized) scope.append(element('p','Køopgaven er annulleret. Bekræft, når området er ryddet.'));
        if (['collect','prepare','clear'].includes(step.action)) {
          actions.append(advance(step.action === 'clear' ? 'Jeg har ryddet laserområdet' :
            step.action === 'collect' ? 'Bekræft afhentning' : 'Bekræft trin'));
        }
      } else {
        if (!flow.production_authorized && ['prepare','approve','produce'].includes(step.action)) {
          const action = advance(step.action === 'produce' ? 'Tillad klargøring til laser' : 'Bekræft trin');
          if (step.action === 'approve' && job.needsChoice) action.dataset.unavailable = '';
          actions.append(action);
        } else if (flow.production_authorized && flow.handoff_claimed) {
          actions.append(button('Bekræft udført arbejde', () => workflowChange(job,'finish',
            {confirmed:true}, 'Bekræft udført arbejde', 'Kontrollér ved laseren, at arbejdet er fysisk færdigt.'),'btn primary'));
        } else scope.append(element('p','Afventer laserstationen. Start sker ved maskinen.','small muted'));
        actions.append(button('Annullér køopgave', () => workflowChange(job, 'cancel', {confirmed:true},
          'Annullér køopgave', 'Dette stopper ikke en fysisk laser. Kontrollér maskinen og området først.')));
      }
      scope.append(actions);
      return scope;
    }

    function show(job) {
      selected = job;
      for (const item of list.children) {
        if (item.dataset.job === job?.id) item.setAttribute('aria-current','true');
        else item.removeAttribute('aria-current');
      }
      detail.replaceChildren();
      detail.hidden = !job;
      if (!job) return;
      const title = element('h3', job.project);
      const meta = [job.student, job.classroom, labels[job.status], 'Nr. ' + job.id.slice(0,8).toUpperCase()];
      if (Number.isFinite(job.width) && Number.isFinite(job.height)) meta.push(job.width + ' × ' + job.height + ' mm');
      detail.append(title, element('p', meta.join(' · '), 'small muted'));
      if (!job.payload_available || job.status === 'done') {
        detail.append(element('p','Afleveringen er afsluttet. Kun historikken er gemt.'));
        return;
      }
      const preview = element('img', null, 'inbox-drawing');
      preview.alt = 'Tegning af ' + job.project;
      preview.onerror = () => {
        if (!signal.aborted && selected === job)
          preview.replaceWith(element('p','Tegningen kunne ikke vises. Hent køen igen.', 'tool-warning'));
      };
      preview.src = base + 'jobs/' + job.id + '/preview';
      detail.append(preview);
      if (job.images?.length) detail.append(methods(job));
      if (job.needsChoice) detail.append(element('p','Vælg en metode for hvert billede, før du henter filen.', 'tool-warning'));
      const actions = element('div',null,'tool-actions');
      const get = button('Hent SVG', event => save(job, false, event.currentTarget), 'btn primary');
      if (job.needsChoice) get.dataset.unavailable = '';
      actions.append(get);
      if (!job.linked) {
        const ready = job.status === 'ready';
        actions.append(button(ready ? 'Tilbage til modtaget' : 'Markér gennemset',
          () => update(job, ready ? 'received' : 'ready')));
        actions.append(button('Markér færdig', () => update(job, 'done')));
      }
      detail.append(actions);
      if (job.linked) detail.append(workflow(job));
      else if (stations.length) detail.append(binding(job));
      const more = element('details', null, 'tool-details');
      more.append(element('summary','Tegningens indhold og original'));
      const ops = job.operations || {};
      more.append(element('p', (ops.cut || 0) + ' skæredele · ' + (ops['engrave-fill'] || 0) +
        ' fladegraveringer · ' + (ops['engrave-line'] || 0) + ' streggraveringer', 'small muted'),
        button('Hent elevens redigerbare SVG', event => save(job, true, event.currentTarget)));
      detail.append(more);
      controls();
    }

    function render(data, retain) {
      if (!Array.isArray(data.jobs) || !data.jobs.every(valid) || !Array.isArray(data.classrooms))
        throw new Error('Afleveringerne kunne ikke læses.');
      const currentClass = classroom.value;
      const names = new Set(data.classrooms);
      if (currentClass) names.add(currentClass);
      classroom.replaceChildren(new Option('Alle klasser', ''));
      for (const name of Array.from(names).sort((a,b) => a.localeCompare(b, 'da', {numeric:true}))) {
        classroom.append(new Option(name,name));
      }
      classroom.value = currentClass;
      jobs = data.jobs;
      stations = Array.isArray(data.stations) ? data.stations : [];
      nextCursor = data.nextCursor;
      list.replaceChildren();
      for (const job of jobs) {
        const item = button('', () => { notice.textContent = error.textContent = result.textContent = ''; show(job); }, 'inbox-choice');
        item.dataset.job = job.id;
        item.append(element('strong',job.project), element('span',job.student + ' · ' + job.classroom + ' · ' + job.id.slice(0,8).toUpperCase(), 'small'),
          element('span',job.linked && job.status !== 'done' ? 'Arbejdsgang' : labels[job.status], 'small muted'));
        list.append(item);
      }
      pager.hidden = !nextCursor && !history.length;
      find('#inbox-page').textContent = 'Side ' + (history.length + 1);
      const match = retain && jobs.find(job => job.id === selected?.id);
      const code=search.value.replace(/[\s-]/g,'').toLowerCase();
      const byNumber=/^[a-f0-9]{8}$/.test(code);
      const ambiguous=byNumber && (jobs.length>1 || nextCursor || history.length);
      const mismatch=byNumber && jobs.some(job=>!job.id.startsWith(code));
      if (mismatch) throw Error('Nummeret passer ikke til svaret. Hent afleveringerne igen.');
      show(match || (ambiguous || retain && selected ? null : jobs[0]));
      notice.textContent = ambiguous && !selected ? 'Flere afleveringer har samme nummer. Vælg elev og projekt.'
        : jobs.length ? (selected ? '' : 'Vælg en aflevering.')
        : search.value || classroom.value || status.value !== 'open' ? 'Ingen afleveringer matcher.' : 'Ingen åbne afleveringer.';
    }

    async function load({retain = false} = {}) {
      const seq = ++revision;
      clearTimeout(timer);
      reading = true;
      controls();
      notice.textContent = 'Henter afleveringer …';
      error.textContent = '';
      const q = new URLSearchParams({limit:'6', status:status.value, classroom:classroom.value, query:search.value.trim()});
      if (cursor) q.set('cursor', cursor);
      try {
        const data = await request('jobs?' + q);
        if (signal.aborted || seq !== revision) return;
        if (data.jobs?.length === 0 && history.length) {
          cursor = history.pop();
          return await load({retain});
        }
        render(data, retain);
      } catch (e) {
        if (signal.aborted || seq !== revision) return;
        error.textContent = e.message;
        list.replaceChildren(); show(null);
        pager.hidden = true;
        notice.textContent = '';
      } finally {
        if (seq === revision && !signal.aborted) { reading = false; controls(); }
      }
    }

    function restart(delay = 0) {
      revision++;
      history = [];
      cursor = null;
      selected = null;
      reading = true;
      controls();
      result.textContent = '';
      clearTimeout(timer);
      timer = setTimeout(load, delay);
    }
    search.oninput = () => restart(220);
    classroom.onchange = status.onchange = () => restart();
    refresh.onclick = async () => {
      const focused = document.activeElement === refresh;
      await load({retain:true});
      if (focused && !signal.aborted && document.activeElement === document.body) refresh.focus();
    };
    function turnPage(back) {
      if (back) cursor = history.pop();
      else { history.push(cursor); cursor = nextCursor; }
      selected = null;
      void load().then(() => !signal.aborted && (list.firstElementChild || search).focus());
    }
    next.onclick = () => turnPage(false);
    prev.onclick = () => turnPage(true);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      Object.assign(navigation, {search:search.value, classroom:classroom.value, filter:status.value,
        cursor, history, jobId:selected?.id});
    }, {once:true});
    void load({retain:Boolean(selected)});
  });
})();

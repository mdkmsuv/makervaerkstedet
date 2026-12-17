/* A single printer at a time, inside the existing teacher session. */
(() => {
  'use strict';
  const labels = {
    waiting: 'Pladen skal ryddes', clear: 'Pladen er frigivet', offline: 'Ingen forbindelse til printeren',
    printing: 'Printeren arbejder', preparing: 'Klargør et print', starting: 'Afventer printstart',
    blocked: 'Printeren skal kontrolleres'
  };
  const outcomes = {
    cancelled: 'Printet er stoppet', done: 'Printet er færdigt', failed: 'Markér som mislykket',
    isolated: 'Isolér printet i køen'
  };

  PanelTools.register('kontrol', ({root, signal, request, confirm, detail: id, base, element, button, link, find}) => {
    const heading = document.getElementById('printer-review-heading');
    heading.textContent = 'Kontrollér printer';
    let timer, revision = 0, pending = false, snapshot, failedChange, cameraBusy = false;
    let photoRevision = 0, released = false;
    root.innerHTML = `
      <div class="tool-columns">
        <section class="tool-block" aria-labelledby="review-state-title">
          <h3 id="review-state-title" class="tool-state" aria-live="polite" aria-atomic="true">Henter printerstatus …</h3>
          <div id="review-information"></div>
          <p id="review-feedback" role="status" tabindex="-1"></p>
          <p id="review-error" class="error" role="alert"></p>
          <div id="review-actions" class="tool-actions"></div>
          <button type="button" class="btn" id="review-refresh" hidden>Hent printerstatus igen</button>
        </section>
        <section id="review-camera" class="tool-block" aria-labelledby="review-camera-title" hidden>
          <h3 id="review-camera-title">Kamera</h3>
          <p class="small muted" id="review-photo-note">Hent et billede for at se pladen.</p>
          <img id="review-photo" alt="" hidden>
          <p id="review-camera-info" role="status"></p>
          <div class="tool-actions">
            <button type="button" id="review-capture" class="btn">Vis kamera</button>
            <button type="button" id="review-close" class="btn" hidden>Luk kamera</button>
          </div>
        </section>
      </div>`;
    const state = find('#review-state-title'), info = find('#review-information');
    const actions = find('#review-actions'), feedback = find('#review-feedback');
    const error = find('#review-error'), reload = find('#review-refresh');
    const camera = find('#review-camera'), photo = find('#review-photo');
    const capture = find('#review-capture'), close = find('#review-close');
    const cameraInfo = find('#review-camera-info'), cameraNote = find('#review-photo-note');
    const focusBack = () => {
      if (document.activeElement === document.body && !signal.aborted) heading.focus({preventScroll:true});
    };
    const resetPhoto = () => {
      ++photoRevision;
      photo.hidden = close.hidden = true;
      photo.removeAttribute('src');
      capture.textContent = 'Vis kamera';
      cameraInfo.textContent = '';
      cameraNote.hidden = false;
    };
    close.onclick = () => { resetPhoto(); capture.focus(); };
    capture.onclick = async () => {
      if (cameraBusy || pending || !snapshot) return;
      cameraBusy = true;
      capture.setAttribute('aria-disabled', 'true');
      resetPhoto();
      const requestedPhoto = photoRevision;
      cameraNote.hidden = true;
      cameraInfo.textContent = 'Henter nyt billede …';
      try {
        const data = await request('camera/capture', {id}, 23000);
        if (signal.aborted || requestedPhoto !== photoRevision || !snapshot) return;
        const stamp = new Date(Number(data.latest?.captured) * 1000);
        if (!Number.isFinite(stamp.getTime()) || !/^[a-f0-9]{32}$/.test(data.latest?.token))
          throw new Error('Kameraet kunne ikke bekræfte billedet.');
        photo.alt = 'Printpladen på ' + heading.textContent;
        photo.src = base + 'camera/image/' + encodeURIComponent(id) + '/' + data.latest.token;
        await photo.decode();
        if (signal.aborted || requestedPhoto !== photoRevision || !snapshot) return;
        photo.hidden = close.hidden = false;
        capture.textContent = 'Hent nyt billede';
        cameraInfo.textContent = 'Billede taget ' + stamp.toLocaleString('da-DK');
      } catch (e) {
        if (!signal.aborted && requestedPhoto === photoRevision) {
          resetPhoto();
          cameraInfo.textContent = e.name === 'EncodingError' ? 'Billedet kunne ikke vises. Prøv igen.' : e.message;
        }
      } finally {
        cameraBusy = false;
        capture.removeAttribute('aria-disabled');
        if (requestedPhoto !== photoRevision && cameraNote.hidden) resetPhoto();
        capture.disabled = !snapshot || pending;
        if (!signal.aborted && !camera.hidden && document.activeElement === document.body) capture.focus({preventScroll:true});
      }
    };

    function show(data) {
      const {printer, plate, job} = data;
      if (printer?.id !== id || plate?.id !== id || !Object.hasOwn(labels, plate.status)
          || typeof printer.name !== 'string') throw new Error('Printerstatus mangler. Hent status igen.');
      const unchanged = snapshot && JSON.stringify(snapshot) === JSON.stringify(data);
      reload.hidden = true;
      if (unchanged) return;
      const feedbackFocused = document.activeElement === feedback;
      // The service may have applied a change even if its receipt was lost.
      // Compare with the attempted state, but always rebuild its removed controls.
      const previous = snapshot || failedChange;
      failedChange = null;
      // Even if both polls show a waiting plate, a new token means a new check.
      if (previous && (previous.plate.status !== plate.status || previous.plate.token !== plate.token
          || previous.job?.id !== job?.id || previous.printer.model !== printer.model)) {
        const closing = document.activeElement === close;
        resetPhoto();
        if (cameraBusy) {
          cameraNote.hidden = true;
          cameraInfo.textContent = 'Printerens status er ændret. Venter på kameraet …';
        }
        feedback.textContent = '';
        if (closing) (printer.model === 'H2D' || data.demo ? heading : capture).focus({preventScroll:true});
      }
      if (released && plate.status !== 'clear') {
        feedback.textContent = '';
        released = false;
      }
      snapshot = data;
      const focused = actions.contains(document.activeElement) && document.activeElement.dataset.action;
      if (heading.textContent !== printer.name) heading.textContent = printer.name;
      const printerPaused = plate.status === 'printing' && printer.machine_state === 'PAUSE';
      const label = printer.enabled === false ? 'Slået fra i elevernes printkø'
        : printerPaused ? 'Printeren er på pause' : labels[plate.status];
      if (state.textContent !== label) state.textContent = label;
      state.dataset.state = plate.status;
      info.replaceChildren();
      actions.replaceChildren();
      const add = (text, cls) => { if (text) info.append(element('p', text, cls)); };
      if (job?.filename) add(job.filename, 'tool-filename');
      if (data.paused) add('Printkøen er sat på pause.', 'tool-warning');
      const options = Array.isArray(job?.resolution_options) ? job.resolution_options : [];
      if (plate.status === 'waiting') {
        add('Fjern printet og alle rester. Bekræft først, når pladen er tom. Så kan næste print starte.');
        if (/^[a-f0-9]{32}$/.test(plate.token)) {
          const release = button('Pladen er ryddet', () => change('release', data), 'btn primary');
          release.dataset.action = 'release';
          actions.append(release);
        }
      } else if (plate.status === 'printing') {
        if (Number.isFinite(printer.progress)) {
          const progress = element('progress');
          progress.max = 100;
          progress.value = printer.progress;
          progress.setAttribute('aria-label', 'Printet er ' + progress.value + ' % færdigt');
          info.append(progress);
          add(progress.value + ' % færdigt', 'small muted');
        }
      } else if (plate.status !== 'clear') {
        add(job?.message || printer.message || (plate.status === 'offline'
          ? 'Kontrollér forbindelsen til printeren.' : 'Kontrollér beskeden på printerens skærm.'));
      }
      if (job && /^[a-f0-9]{32}$/.test(job.id) && options.length) {
        add(options.includes('isolated')
          ? 'Printeren kan stadig køre. Isolation stopper ikke printeren og frigiver ikke pladen.'
          : 'Se efter på printeren, og vælg, hvad der skete. Pladen frigives separat.', 'small muted');
        for (const result of ['cancelled', 'done', 'failed', 'isolated']) {
          if (!options.includes(result)) continue;
          const control = button(outcomes[result], () => change(result, data));
          control.dataset.action = result;
          actions.append(control);
        }
      }
      if (plate.status === 'blocked' && !options.length) actions.append(link('Se printopgaver', '#printopgaver'));
      if (data.demo && plate.status === 'printing') {
        const finish = button('Afslut demoprint', () => change('demo', data));
        finish.dataset.action = 'demo';
        actions.append(finish);
      }
      camera.hidden = data.demo || printer.model === 'H2D';
      if (printer.model === 'H2D') add('Brug Bambu Studio eller Handy til kameraet på H2D.', 'small muted');
      capture.disabled = pending;
      if (feedbackFocused && !feedback.textContent) heading.focus({preventScroll:true});
      if (focused) (actions.querySelector('[data-action="' + focused + '"]') || heading).focus({preventScroll:true});
    }

    async function read() {
      if (pending || signal.aborted) return;
      clearTimeout(timer);
      const seq = ++revision;
      try {
        const data = await request('review/' + encodeURIComponent(id));
        if (seq !== revision || signal.aborted) return;
        const retryFocus = document.activeElement === reload;
        show(data);
        error.textContent = '';
        if (retryFocus) heading.focus();
      } catch (e) {
        if (seq !== revision || signal.aborted) return;
        const hadFocus = document.activeElement === feedback || actions.contains(document.activeElement)
          || camera.contains(document.activeElement);
        snapshot = null;
        failedChange = null;
        feedback.textContent = '';
        released = false;
        actions.replaceChildren();
        info.replaceChildren();
        resetPhoto();
        camera.hidden = true;
        state.dataset.state = 'offline';
        state.textContent = 'Status ukendt';
        error.textContent = e.message;
        reload.hidden = false;
        if (hadFocus) reload.focus();
      } finally {
        if (seq === revision && !pending && !signal.aborted) timer = setTimeout(read, 5000);
      }
    }

    async function change(action, data) {
      if (pending || data !== snapshot) return;
      pending = true;
      ++revision;
      clearTimeout(timer);
      const release = action === 'release', demo = action === 'demo';
      const title = release ? 'Er pladen tom?' : demo ? 'Afslut demoprint?' : outcomes[action] + '?';
      const detail = data.printer.name + (release ? ' · Næste print kan starte, når du bekræfter.'
        : ' · ' + (data.job?.filename || 'Det valgte print') + (demo ? ''
        : action === 'isolated' ? '. Printeren kan stadig køre. Pladen forbliver låst.' : '. Pladen frigives separat.'));
      const accepted = await confirm(title, detail, release ? 'Frigiv pladen' : demo ? 'Afslut' : outcomes[action]);
      if (signal.aborted) return;
      if (!accepted) { pending = false; void read(); return; }
      released = false;
      resetPhoto();
      feedback.textContent = 'Afventer svar …';
      feedback.focus();
      actions.replaceChildren();
      capture.disabled = true;
      snapshot = null;
      try {
        const receipt = await request(release ? 'release' : demo ? 'demo/finish' : 'resolve', release
          ? {id, token: data.plate.token, confirmed: true}
          : demo ? {id} : {id, job: data.job.id, result: action, confirmed: true});
        if (receipt.ok !== true) throw new Error('Svaret mangler. Kontrollér status.');
        released = release;
        feedback.textContent = release ? 'Pladen er meldt ryddet.' : demo ? 'Demoprint afsluttet.' : 'Printets status er opdateret.';
      } catch (e) {
        if (!signal.aborted) {
          failedChange = data;
          feedback.textContent = e.message;
        }
      } finally {
        pending = false;
        await read();
        focusBack();
      }
    }
    reload.onclick = read;
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resetPhoto();
      heading.textContent = 'Kontrollér printer';
    }, {once: true});
    void read();
  });

  PanelTools.register('printfejl', ({root, signal, request, element, link, button, findModel}) => {
    const summary = element('p', 'Henter fejl …', 'muted');
    summary.setAttribute('role', 'status');
    const list = element('div', null, 'tool-list');
    const retry = button('Hent igen', load);
    retry.hidden = true;
    root.append(summary, list, retry);
    async function load() {
      retry.disabled = true;
      try {
        const {jobs} = await request('issues');
        if (!Array.isArray(jobs)) throw new Error('Fejlene kunne ikke hentes.');
        summary.textContent = jobs.length ? 'Seneste print med fejl og print, der kræver kontrol.' : 'Ingen print med fejl.';
        retry.hidden = true;
        list.replaceChildren();
        for (const job of jobs) {
          if (!/^[a-f0-9]{32}$/.test(job.id)) continue;
          const item = element('article', null, 'tool-item');
          const detail = element('div');
          const removed = /^slettet-model-[a-f0-9]{12}\.stl$/.test(job.filename);
          detail.append(element('h3', removed ? 'Model slettet' : job.filename || 'Printopgave'), element('p', job.message || 'Kontrollér printeren.', 'small muted'));
          const actions = element('div', null, 'tool-actions');
          if (job.status !== 'failed' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(job.printer_id || ''))
            actions.append(link('Vis printer', '#printer-' + job.printer_id));
          else if (!removed && job.model) {
            const locate = link('Find model', '#printbibliotek');
            locate.addEventListener('click', event => {
              if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) findModel(job.model);
            });
            actions.append(locate);
          }
          const info = element('pre', null, 'tool-diagnostic');
          info.hidden = true;
          const inspect = button('Se detaljer', async () => {
            if (!info.hidden) {
              info.hidden = true;
              inspect.setAttribute('aria-expanded', 'false');
              inspect.textContent = 'Se detaljer';
              return;
            }
            info.hidden = false;
            inspect.setAttribute('aria-expanded', 'true');
            inspect.textContent = 'Skjul detaljer';
            info.textContent = 'Henter …';
            try {
              const d = await request('jobs/diagnostics/' + job.id);
              info.textContent = [d.stage, d.error_type, d.message, d.log_tail].filter(Boolean).join('\n') || 'Ingen yderligere detaljer.';
            } catch (e) { if (!signal.aborted) info.textContent = e.message; }
          });
          inspect.setAttribute('aria-expanded', 'false');
          actions.append(inspect);
          detail.append(info);
          item.append(detail, actions);
          list.append(item);
        }
      } catch (e) {
        if (!signal.aborted) { summary.textContent = e.message; retry.hidden = false; }
      } finally { retry.disabled = false; }
    }
    void load();
  });
})();

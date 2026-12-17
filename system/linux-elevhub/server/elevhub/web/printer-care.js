/* Only active while the teacher has opened the corresponding tool. */
(() => {
  'use strict';
  PanelTools.register('printere', ({root, signal, request, find}) => {
    const details = root.closest('details');
    details.open = false;
    root.innerHTML = `
      <p class="small">Blokér midlertidigt en elevcomputer, når den når grænsen på én time.</p>
      <form class="tool-filters">
        <label>Antal indsendelser<input id="guard-count" type="number" required min="2" max="100" disabled></label>
        <button class="btn" type="submit" disabled>Gem grænse</button>
      </form>
      <p role="status" class="small"></p>
      <button class="btn" type="button" hidden>Hent grænsen igen</button>`;
    const form = find('form'), count = find('input'), save = find('[type=submit]');
    const status = find('[role=status]'), retry = find('[type=button]');
    let loaded = false, busy = false;
    async function read(body) {
      if (busy) return;
      busy = true;
      save.disabled = count.disabled = true;
      retry.hidden = true;
      status.textContent = body ? 'Gemmer …' : 'Henter grænse …';
      try {
        const {settings} = await request(body ? 'print-access/settings' : 'print-access', body);
        if (!Number.isInteger(settings?.trigger_count)) throw new Error('Grænsen mangler.');
        loaded = true;
        count.value = settings.trigger_count;
        count.disabled = save.disabled = false;
        const minutes = Math.round(settings.block_seconds / 60);
        status.textContent = (body ? 'Grænsen er gemt. ' : '') +
          (minutes > 0 ? 'Computeren får automatisk adgang igen efter ' + minutes + ' minutter.' : '');
        if (body && details.open) save.focus();
      } catch (e) {
        if (signal.aborted) return;
        loaded = false;
        status.textContent = e.message;
        retry.hidden = false;
      } finally { busy = false; }
    }
    details.addEventListener('toggle', () => { if (!loaded && details.open) void read(); }, {signal});
    retry.onclick = () => read();
    form.onsubmit = event => {
      event.preventDefault();
      if (loaded) void read({trigger_count: count.valueAsNumber});
    };
  });

  PanelTools.register('printertjek', ({root, signal, request, confirm, element, button, find}) => {
    root.innerHTML = `
      <p class="muted">Registrér det månedlige tjek, når det er udført på printeren.</p>
      <div class="tool-columns">
        <section class="tool-block" aria-labelledby="check-dates">
          <h3 id="check-dates">Næste tjek</h3>
          <div class="tool-list" id="check-list"></div>
          <p role="status" id="check-note" tabindex="-1"></p>
          <button type="button" id="check-retry" class="btn" hidden>Hent datoer igen</button>
          <details class="tool-details"><summary>Hvad skal jeg tjekke?</summary>
            <p>Når printeren er ledig og pladen er ryddet, tjekker du firmware og kalibrering på printeren.</p>
            <p>Knappen gemmer datoen og sætter en ny påmindelse om en måned.</p>
          </details>
        </section>
        <section class="tool-block" aria-labelledby="firmware-heading">
          <h3 id="firmware-heading">Firmware til A1 mini</h3>
          <p id="firmware-status" role="status" tabindex="-1"></p>
          <p class="muted small" id="firmware-dates"></p>
          <p class="error" id="firmware-error" role="alert"></p>
          <div class="tool-actions">
            <button type="button" class="btn" id="firmware-check" disabled>Tjek nu</button>
            <button type="button" class="btn" id="firmware-acknowledge" hidden>Besked set</button>
          </div>
          <details class="tool-details"><summary>Versioner og opdatering</summary>
            <p>Sammenlign versionen med den, du ser under Indstillinger på printeren. Start installationen på printeren.</p>
            <p><a href="https://bambulab.com/en/support/firmware-download/a1-mini" target="_blank" rel="noopener noreferrer">Hent firmware hos Bambu Lab ↗</a></p>
            <p><a href="https://wiki.bambulab.com/en/a1-mini/manual/a1-mini-firmware-release-history" target="_blank" rel="noopener noreferrer">Læs om versionerne ↗</a></p>
            <p><a href="https://wiki.bambulab.com/en/a1-mini/manual/a1-mini-firmware-update-from-SD-card" target="_blank" rel="noopener noreferrer">Opdatér med microSD ↗</a></p>
          </details>
        </section>
      </div>`;
    const date = value => new Date(value + 'T12:00:00').toLocaleDateString('da-DK', {day:'numeric', month:'short', year:'numeric'});
    const list = find('#check-list'), note = find('#check-note'), retry = find('#check-retry');
    const check = find('#firmware-check'), acknowledge = find('#firmware-acknowledge');
    const version = find('#firmware-status'), dates = find('#firmware-dates'), problem = find('#firmware-error');
    let saving = false, timer, firmwareBusy = false;
    async function maintenance(printer) {
      if (saving) return;
      saving = true;
      if (printer && !await confirm('Er tjekket udført?', 'Gem dagens dato for ' + printer.name + '.', 'Registrér tjek')) {
        saving = false;
        return;
      }
      retry.hidden = true;
      list.replaceChildren();
      note.textContent = printer ? 'Gemmer dato …' : 'Henter datoer …';
      if (printer) note.focus();
      try {
        const data = await request(printer ? 'maintenance/complete' : 'maintenance', printer ? {id: printer.id} : undefined);
        if (!Array.isArray(data.printers)) throw new Error('Datoerne kunne ikke hentes.');
        note.textContent = printer ? 'Tjek registreret for ' + printer.name + '.' : data.printers.length ? '' : 'Ingen printere er sat op.';
        for (const p of data.printers) {
          const article = element('article', null, 'tool-item'), detail = element('div');
          detail.append(element('h4', p.name), element('p', (p.due ? 'Tid til tjek siden ' : 'Næste tjek ') + date(p.next_due),
            p.due ? 'tool-warning small' : 'muted small'));
          if (p.completed_on) detail.append(element('p', 'Senest udført ' + date(p.completed_on), 'muted small'));
          const done = button('Tjek udført', () => maintenance(p));
          done.setAttribute('aria-label', 'Tjek udført på ' + p.name);
          article.append(detail, done);
          list.append(article);
        }
      } catch (e) {
        if (!signal.aborted) { note.textContent = e.message; retry.hidden = false; }
      } finally { saving = false; }
    }
    async function firmware(action) {
      if (firmwareBusy) return;
      firmwareBusy = check.disabled = acknowledge.disabled = true;
      clearTimeout(timer);
      problem.textContent = '';
      version.textContent = action === 'check' ? 'Tjekker versioner …' : 'Henter oplysninger …';
      if (action) version.focus();
      try {
        const data = await request(action ? 'firmware/' + action : 'firmware', action ? {} : undefined, 23000);
        version.textContent = !data.enabled ? 'Tjek af versioner er slået fra.'
          : data.checking ? 'Tjekker versioner …' : data.latest?.version ? 'Senest fundet hos Bambu Lab · ' + data.latest.version
          : 'Der er endnu ikke fundet en version.';
        dates.textContent = data.enabled && data.last_success ? 'Senest tjekket ' + new Date(data.last_success * 1000).toLocaleString('da-DK') : '';
        problem.textContent = data.error || '';
        check.textContent = 'Tjek nu';
        check.disabled = !data.enabled || data.checking;
        check.onclick = () => firmware('check');
        acknowledge.hidden = !data.enabled || !data.unread;
        acknowledge.disabled = false;
        if (data.checking) timer = setTimeout(firmware, 5000);
      } catch (e) {
        if (signal.aborted) return;
        version.textContent = 'Versionslisten kunne ikke hentes.';
        dates.textContent = '';
        problem.textContent = e.message;
        acknowledge.hidden = true;
        check.textContent = 'Hent status igen';
        check.onclick = () => firmware();
        check.disabled = false;
      } finally { firmwareBusy = false; }
    }
    retry.onclick = () => maintenance();
    acknowledge.onclick = () => firmware('acknowledge');
    signal.addEventListener('abort', () => clearTimeout(timer), {once:true});
    void maintenance();
    void firmware();
  });
})();

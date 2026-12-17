window.MakerspacePrinters = (() => {
  'use strict';

  function mount(root, onAuthFailure = () => { window.location.href = '/kontrolpanel'; }) {
    const $ = id => root.querySelector('#' + id);
    const form = $('printer-form'), technical = $('printer-technical');
    let generation = 0, busy = false, active = true, available = false;
    let pending = null, editVersion = null, editorOpener = null;
    let cards = [];
    const printerOrder = new Intl.Collator('da-DK', {numeric:true});
    const controllers = new Set();
    const requestId = () => crypto.randomUUID().replaceAll('-', '');
    const message = text => { if (active) $('printer-error').textContent = text || ''; };
    const clearCredential = () => { $('printer-access-code').value = ''; };

    function controls() {
      $('printer-add').disabled = !active || !available || busy || !!pending;
      $('printer-save').disabled = !active || !available || busy || !!pending;
      $('printer-retry').hidden = !pending;
      $('printer-retry').disabled = !active || busy;
      $('printer-refresh').disabled = !active || busy;
      $('printer-cancel').disabled = !active || busy || !!pending;
    }
    function suspend() {
      active = false; generation++; clearCredential(); pending = null;
      controllers.forEach(controller => controller.abort()); controllers.clear(); controls();
    }
    async function request(path, options = {}) {
      const started = generation, controller = new AbortController(); controllers.add(controller);
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(path, {...options, cache: 'no-store', redirect: 'error', signal: controller.signal});
        let body;
        try { body = await response.json(); }
        catch {
          const error = new Error('Printerserverens svar kunne ikke læses.');
          error.status = response.status; error.retryable = response.ok || response.status >= 500; throw error;
        }
        if (!active || started !== generation) throw new Error('Svar efter sideskift.');
        if (!response.ok) {
          const error = new Error(typeof body?.error === 'string' ? body.error : 'Printerændringen blev afvist.');
          error.status = response.status; error.retryable = response.status >= 500; throw error;
        }
        return body;
      } catch (error) {
        if (!active || started !== generation) { error.stale = true; throw error; }
        if (error.name === 'AbortError') {
          error = new Error('Printerserveren svarede ikke i tide.'); error.retryable = true;
        }
        if (error instanceof TypeError) throw Object.assign(new Error('Forbindelsen blev afbrudt. Vi har ikke fået svar.'), {retryable:true});
        throw error;
      } finally { clearTimeout(timer); controllers.delete(controller); }
    }
    function auth(error) {
      if (error.status !== 401) return false;
      suspend(); onAuthFailure(); return true;
    }
    function options(select, values, placeholder) {
      const selected = select.value;
      select.replaceChildren(new Option(placeholder, ''));
      values.forEach(value => select.append(new Option(String(value), String(value))));
      select.value = selected;
    }
    function filterPrinters() {
      const query = $('printer-search').value.trim().toLocaleLowerCase('da-DK');
      const enabled = $('printer-queue-filter').value;
      let shown = 0;
      for (const {card, printer} of cards) {
        const searchable = [printer.name, printer.location, printer.model].join(' ').toLocaleLowerCase('da-DK');
        card.hidden = !searchable.includes(query) || (enabled === 'active' && !printer.enabled) || (enabled === 'inactive' && printer.enabled);
        if (!card.hidden) shown++;
      }
      const text = !available || cards.length===1 ? '' : !cards.length ? 'Ingen printere er registreret.' : !shown ? 'Ingen printere matcher.'
        : (shown===cards.length ? shown : `${shown} af ${cards.length}`) + ' printere';
      const result = $('printer-filter-result');
      if (result.textContent !== text) result.textContent = text;
    }
    function render(data) {
      const config = data?.printer_administration;
      available = config?.status === 'ok' && Array.isArray(config.printers) &&
        Array.isArray(config.models) && Array.isArray(config.bed_types);
      if (!available) {
        $('printer-status').textContent = config?.status === 'not_configured'
          ? 'Printeradministration er ikke konfigureret endnu.' : 'Printeradministration er midlertidigt utilgængelig.';
        cards = []; $('printers').replaceChildren(); $('printer-list-filters').hidden = true;
        filterPrinters(); controls(); return;
      }
      options($('printer-model'), config.models, 'Vælg model');
      options($('printer-bed-type'), config.bed_types, 'Vælg pladetype');
      const opened = new Set(cards.filter(entry=>entry.details.open).map(entry=>entry.printer.id));
      const focused = cards.find(entry=>entry.card.contains?.(document.activeElement));
      const action = focused && document.activeElement.getAttribute('data-printer-action');
      const root = $('printers'); root.replaceChildren();
      const single = config.printers.length < 2;
      if (single) {
        $('printer-search').value = '';
        $('printer-queue-filter').value = 'all';
      }
      $('printer-list-filters').hidden = single;
      const operations = Array.isArray(config.certificate_operations) ? config.certificate_operations : [];
      cards = [...config.printers].sort((a,b)=>printerOrder.compare(a.name,b.name)).map(printer => {
        const card = document.createElement('article'); card.className = 'item ' + (printer.enabled ? 'active' : '');
        const heading = document.createElement('h3'); heading.textContent = printer.name; card.append(heading);
        const metadata = document.createElement('p');
        metadata.textContent = [printer.location, printer.model].filter(Boolean).join(' · '); card.append(metadata);
        const queue = document.createElement('p'); queue.className = 'printer-queue-state';
        queue.textContent = printer.enabled ? 'Aktiveret i printkøen' : 'Deaktiveret i printkøen'; card.append(queue);
        const channels = Object.values(printer.certificate_trust?.channels || {});
        const newCertificate = channels.some(channel=>channel.status==='confirmation_required');
        const warnings = [
          printer.requires_restart && 'Printertjenesten afventer genstart.',
          newCertificate && 'Nyt printercertifikat skal kontrolleres.',
          channels.some(channel=>channel.status==='error') && 'Certifikatstatus kunne ikke læses.',
        ];
        for (const warning of warnings.filter(Boolean)) {
          const item = document.createElement('p'); item.className = 'printer-attention'; item.textContent = warning; card.append(item);
        }
        const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'sekundaer btn';
        edit.setAttribute('aria-label', 'Redigér ' + printer.name);
        edit.setAttribute('data-printer-action','edit');
        edit.textContent = 'Redigér'; edit.addEventListener('click', () => editPrinter(printer, edit)); card.append(edit);
        const details = document.createElement('details'); details.open = opened.has(printer.id);
        const summary = document.createElement('summary'); summary.textContent = newCertificate ? 'Se nyt printercertifikat' : 'Tekniske oplysninger';
        summary.setAttribute('data-printer-action','details'); details.append(summary);
        const technical = document.createElement('p');
        technical.textContent = [printer.bed_type, 'Version ' + printer.version].filter(Boolean).join(' · ');
        details.append(technical); renderCertificateTrust(details, printer);
        card.append(details);
        renderCertificateOperations(card, config.printers, operations.filter(item=>item.id===printer.id));
        root.append(card);
        return {card, printer, details, summary};
      });
      renderCertificateOperations(root, config.printers, operations.filter(item=>!config.printers.some(p=>p.id===item.id)));
      filterPrinters(); controls();
      if (focused && action) {
        const current = cards.find(entry=>entry.printer.id===focused.printer.id);
        if (current&&!current.card.hidden) {
          (current.card.querySelector(`[data-printer-action="${action}"]`) || current.summary).focus({preventScroll:true});
        } else {
          (single ? cards[0]?.summary || $('printer-filter-result') : $('printer-queue-filter')).focus();
        }
      }
    }

    function renderCertificateOperations(root, printers, operations) {
      if (!Array.isArray(operations) || !operations.length) return;
      const block = document.createElement('section'); block.className = 'printer-certificate-operations';
      const heading = document.createElement('strong'); heading.textContent = 'Afventende certifikatforsøg'; block.append(heading);
      operations.forEach(operation => {
        const row = document.createElement('p'); row.className = 'small-note';
        const printer = printers.find(item => item.id === operation.id);
        const label = printer ? '' : 'Printeren findes ikke længere · ';
        row.append(document.createTextNode(`${label}${String(operation.channel || '').toUpperCase()} · ` +
          (operation.status === 'error' ? `Fejl: ${operation.error || 'kan ikke genoptages automatisk.'}` :
            'Et tidligere lærerbekræftet forsøg mangler afslutning.')));
        if (printer && typeof operation.id === 'string' && typeof operation.request_id === 'string' &&
            Number.isInteger(printer.version) && printer.version > 0) {
          const button = document.createElement('button'); button.type = 'button'; button.className = 'sekundaer btn';
          button.textContent = 'Afslut gammelt forsøg';
          button.addEventListener('click', () => cancelCertificateOperation(operation, printer));
          row.append(document.createTextNode(' ')); row.append(button);
        }
        block.append(row);
      });
      root.append(block);
    }

    function cancelCertificateOperation(operation, printer) {
      if (!active || busy || pendingCommand() || !printer) return;
      const question = `Afslut det gamle certifikatforsøg for ${printer.name}?\n\n` +
        'Det afslutter kun den afbrudte journal. En allerede anvendt certifikattillid tilbageføres ikke, ' +
        'og printerjob, printkø og pladestatus ændres ikke.';
      if (!window.confirm(question)) return;
      const params = {id: operation.id, operation_request_id: operation.request_id};
      if (typeof operation.actor === 'string') params.operation_actor = operation.actor;
      send({action: 'printer.certificate.cancel', draft: JSON.stringify(params),
        body: JSON.stringify({action: 'printer.certificate.cancel', params,
          expected_version: printer.version, request_id: requestId()})});
    }

    function renderCertificateTrust(card, printer) {
      const trust = printer.certificate_trust;
      if (!trust?.channels) return;
      const block = document.createElement('div'); block.className = 'printer-certificate-trust';
      const heading = document.createElement('strong'); heading.textContent = 'Printercertifikater'; block.append(heading);
      const probe = document.createElement('button'); probe.type = 'button'; probe.className = 'sekundaer btn';
      probe.setAttribute('data-printer-action','probe');
      probe.textContent = 'Kontrollér certifikater';
      probe.addEventListener('click', () => probeCertificates(printer));
      block.append(probe);
      for (const channel of ['mqtt', 'ftp']) {
        const state = trust.channels[channel];
        if (!state) continue;
        const row = document.createElement('div'); row.className = 'small-note certificate-channel';
        const label = channel.toUpperCase();
        const fingerprint = (caption,value) => {
          const line = document.createElement('div');
          const code = document.createElement('code');
          code.textContent = value || 'Intet';
          line.append(document.createTextNode(caption+' '),code);
          row.append(line);
        };
        if (state.status === 'confirmation_required' && state.pending) {
          const pending = state.pending;
          row.textContent = label+' · Nyt certifikat';
          fingerprint('Tidligere', pending.old_fingerprint);
          fingerprint('Nyt', pending.new_fingerprint);
          const button = document.createElement('button'); button.type = 'button'; button.className = 'sekundaer btn';
          button.setAttribute('data-printer-action','confirm-'+channel);
          button.textContent = `Bekræft ${label}-certifikat`;
          button.addEventListener('click', () => confirmCertificate(printer, channel, pending));
          row.append(button);
        } else if (state.status === 'trusted') {
          const approved = document.createElement('details');
          const caption = document.createElement('summary');
          caption.textContent = label+' · Godkendt';
          const code = document.createElement('code');
          code.textContent = state.pinned_fingerprint || 'Intet fingeraftryk';
          approved.append(caption,code);
          row.append(approved);
        } else if (state.status === 'error') {
          row.textContent = `${label}: Certifikatstatus kunne ikke læses. ${state.error || 'Kontrollér printertjenesten.'}`;
        } else {
          row.textContent = `${label}: Intet certifikat er godkendt endnu.`;
        }
        block.append(row);
      }
      card.append(block);
    }

    function probeCertificates(printer) {
      if (!active || busy || pendingCommand()) return;
      const params = {id: printer.id};
      send({action: 'printer.certificate.probe', draft: JSON.stringify(params),
        body: JSON.stringify({action: 'printer.certificate.probe', params,
          expected_version: printer.version, request_id: requestId()})});
    }

    function confirmCertificate(printer, channel, pending) {
      if (!active || busy || pendingCommand()) return;
      const repair = printer.certificate_repair_available === true;
      const oldFingerprint = pending.old_fingerprint || 'intet';
      const question = `Printer: ${printer.name} (${printer.host}, serienummer ${printer.serial})\n` +
        `Forbindelse: ${channel.toUpperCase()}\n` +
        `Gammelt certifikat: ${oldFingerprint}\nNyt certifikat: ${pending.new_fingerprint}\n\n` +
        'Bekræft kun, hvis du har kontrolleret printerens adresse og identitet.' +
        (repair ? ' Bekræftelsen tillader reparation af denne printers forbindelse. Uafklarede job skal stadig kontrolleres.' : '') +
        ' Godkend pladen på ny før næste print.';
      if (!window.confirm(question)) return;
      const params = {id: printer.id, channel, fingerprint: pending.new_fingerprint};
      if (repair) params.repair = true;
      send({action: 'printer.certificate.confirm', draft: JSON.stringify(params),
        body: JSON.stringify({action: 'printer.certificate.confirm', params,
          expected_version: printer.version, request_id: requestId()})});
    }

    function pendingCommand() { return pending !== null; }
    async function load(manual = false) {
      try {
        render(await request('/api/makerspace/state'));
        if (available) $('printer-status').textContent = manual ? 'Printerlisten er opdateret.' : '';
        return true;
      }
      catch (error) {
        if (!error.stale && !auth(error)) {
          available = false; $('printer-status').textContent = 'Printerlisten kunne ikke hentes.'; message(error.message); controls();
        }
        return false;
      }
    }
    function reset() {
      editVersion = null;
      ['printer-id', 'printer-name', 'printer-location', 'printer-host', 'printer-serial', 'printer-model', 'printer-bed-type']
        .forEach(id => { $(id).value = ''; });
      clearCredential(); $('printer-enabled').checked = false; $('printer-enabled').disabled = true;
    }
    function showEditor(title, opener = null) {
      editorOpener = opener;
      const adding = !opener;
      $('printer-editor-title').textContent = title;
      $('printer-add-hint').hidden = !adding;
      $('printer-access-code').required = adding;
      $('printer-access-hint').textContent = adding ? 'Find LAN-adgangskoden på printeren.' : 'Lad feltet stå tomt for at beholde koden.';
      technical.open = adding;
      form.hidden = false;
      $('printer-add').hidden = true;
      $('printer-name').focus();
    }
    function closeEditor(returnToOpener = true) {
      if (form.hidden) return;
      const restoreFocus = returnToOpener && (document.activeElement === document.body || form.contains?.(document.activeElement));
      form.hidden = true;
      $('printer-add').hidden = false;
      if (restoreFocus) (editorOpener?.isConnected && !editorOpener.disabled ? editorOpener : $('printer-add')).focus();
      editorOpener = null;
    }
    function editPrinter(printer, opener) {
      if (!active || busy) return;
      if (pending) { message('Afklar først den sidste printerændring.'); return; }
      editVersion = printer.version;
      for (const name of ['id', 'name', 'location', 'model', 'host', 'serial']) $('printer-' + name).value = printer[name];
      $('printer-bed-type').value = printer.bed_type;
      $('printer-enabled').checked = printer.enabled === true; $('printer-enabled').disabled = false;
      clearCredential(); message(''); showEditor('Redigér ' + printer.name, opener);
    }
    function params() {
      const result = {name: $('printer-name').value, location: $('printer-location').value,
        model: $('printer-model').value, host: $('printer-host').value, serial: $('printer-serial').value,
        access_code: $('printer-access-code').value, enabled: !!$('printer-id').value && $('printer-enabled').checked,
        bed_type: $('printer-bed-type').value};
      if ($('printer-id').value) result.id = $('printer-id').value;
      return result;
    }
    function draft() { const value = params(); delete value.access_code; return JSON.stringify(value); }
    async function send(command) {
      if (!active || busy) return;
      busy = true; pending = command; clearCredential(); controls(); message('');
      const feedback = $('printer-feedback'); feedback.textContent = '';
      try {
        const result = await request('/api/makerspace/commands', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: command.body});
        const sent = JSON.parse(command.body);
        const certificate = command.action === 'printer.certificate.confirm';
        const probe = command.action === 'printer.certificate.probe';
        const certificateCancel = command.action === 'printer.certificate.cancel';
        if (result?.ok !== true || result.action !== command.action || typeof result.result?.id !== 'string' ||
            !Number.isInteger(result.result.version) || result.result.version < 1 ||
            (sent.params.id && sent.params.id !== result.result.id) ||
            ((certificate || probe || certificateCancel) && result.result.version !== sent.expected_version) ||
            (certificate && (result.result.channel !== sent.params.channel ||
              result.result.fingerprint !== sent.params.fingerprint ||
              typeof result.result.reconnected !== 'boolean')) ||
            (probe && (!result.result.identity || !result.result.channels ||
              !result.result.channels.mqtt || !result.result.channels.ftp)) ||
            (certificateCancel && (result.result.operation_request_id !== sent.params.operation_request_id ||
              result.result.cancelled !== true || typeof result.result.trust_preserved !== 'boolean'))) {
          const error = new Error('Printerændringen kunne ikke bekræftes.'); error.retryable = true; throw error;
        }
        // A confirmed write is never retried because its subsequent status read failed.
        pending = null;
        if (certificate || probe || certificateCancel) {
          if (certificate) {
            feedback.textContent = result.result.reconnected
              ? 'Certifikatet er godkendt. Kontrollér pladen før næste print.'
              : 'Certifikatet er godkendt. Kontrollér forbindelsen og pladen før næste print.';
          } else if (probe) {
            feedback.textContent = 'Certifikaterne er kontrolleret. Se resultatet under printerens tekniske oplysninger.';
          } else {
            feedback.textContent = result.result.trust_preserved
              ? 'Det gamle forsøg er afsluttet. Printerens godkendte certifikat er bevaret.'
              : 'Det gamle forsøg er afsluttet. Kontrollér printerens certifikater igen.';
          }
          if (feedback.getClientRects().length && (document.activeElement === document.body ||
              document.activeElement === $('printer-retry') || $('printers').contains(document.activeElement))) feedback.focus();
        } else {
          feedback.textContent = sent.params.name + ' er gemt.';
          if (draft() === command.draft && !$('printer-access-code').value) {
            const focusTarget = document.activeElement;
            const restoreFocus = focusTarget === document.body || focusTarget === $('printer-retry') || $('printer-form').contains?.(focusTarget);
            reset(); closeEditor(false);
            if (restoreFocus && feedback.getClientRects().length) feedback.focus();
          }
        }
        if (!await load()) message('Ændringen blev gemt, men printerlisten kunne ikke opdateres.');
      } catch (error) {
        if (error.stale || auth(error)) return;
        if (error.retryable) message(error.message + ' Brug “Afklar sidste printerændring” til at gentage den samme ændring sikkert.');
        else {
          pending = null;
          if (error.status === 409) {
            await load(); message(error.message + ' Dine felter er bevaret. Vælg Redigér på den aktuelle printer for at hente dens nye version.');
          } else message(error.message);
        }
      } finally {
        busy = false; controls();
        const retry = $('printer-retry');
        if (active && pending && retry.getClientRects().length &&
            (document.activeElement===document.body || $('printers').contains(document.activeElement))) retry.focus();
      }
    }
    form.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || busy || pending || form.hidden) return;
      event.preventDefault();
      reset(); message(''); closeEditor();
    });
    form.addEventListener('invalid', event => { if (technical.contains(event.target)) technical.open = true; }, true);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!active || busy) return;
      if (pending) { message('Afklar først den sidste printerændring.'); return; }
      if (!available) { message('Hent printerlisten, før du gemmer en ændring.'); return; }
      const values = params(), action = values.id ? 'printer.update' : 'printer.create';
      if (!values.id && !values.access_code) { message('Indtast printerens LAN-adgangskode.'); return; }
      send({action, draft: draft(), body: JSON.stringify({action, params: values,
        expected_version: values.id ? editVersion : 0, request_id: requestId()})});
    });
    $('printer-retry').addEventListener('click', () => { if (pending) send(pending); });
    $('printer-search').addEventListener('input', filterPrinters);
    $('printer-queue-filter').addEventListener('change', filterPrinters);
    $('printer-refresh').addEventListener('click', async () => {
      if (!active || busy) return;
      const refresh = $('printer-refresh');
      const hadFocus = document.activeElement===refresh;
      busy = true; controls();
      try { await load(true); } finally {
        busy = false; controls();
        if (active && hadFocus && document.activeElement===document.body && refresh.getClientRects().length) refresh.focus({preventScroll:true});
      }
    });
    $('printer-add').addEventListener('click', () => {
      if (active && !busy && !pending) { reset(); message(''); showEditor('Ny printer'); }
    });
    $('printer-cancel').addEventListener('click', () => {
      if (active && !busy && !pending) { reset(); message(''); closeEditor(); }
    });
    $('printer-status').textContent = 'Henter printerlisten …';
    reset(); busy = true; controls(); load().finally(() => { busy = false; controls(); });
    return {stop:suspend};
  }

  return {mount};
})();

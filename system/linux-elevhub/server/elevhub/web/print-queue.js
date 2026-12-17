/* Ordinary print submissions use the teacher session on the administration server. */
window.WaitingPrintQueue = (() => {
  'use strict';
  const endpoint = '/api/makerspace/print-queue';
  const $ = id => document.getElementById(id);
  const panel = $('waiting-print-panel'), list = $('waiting-print-list');
  const failedPanel = $('failed-print-panel'), failedList = $('failed-print-list');
  const status = $('waiting-print-status'), feedback = $('waiting-print-feedback');
  const retry = $('waiting-print-retry');
  const fallback = $('waiting-print-fallback');
  let flight = null, pending = null, ready = false;
  let onAuthFailure = null, onUnavailable = null;

  const search = $('receipt-search'), input = $('receipt-number'), result = $('receipt-result');
  const label = id => id.slice(0, 8).toUpperCase();
  const states = {
    queued:'Venter i kø', workflow_wait:'Afventer et trin i arbejdsgangen',
    preparing:'Klargøres', dispatching:'Sendes til printeren', starting:'Afventer printstart',
    printing:'Printer', recovering:'Afventer svar fra printeren', attention:'Skal ses til',
    unconfirmed:'Fysisk status ukendt. Kontrollér printeren.',
    done:'Færdigt', failed:'Mislykkedes', cancelled:'Annulleret'
  };
  let lookup = null, number = '', highlighted = '';

  function highlight(value = '') {
    highlighted = value;
    result.classList.remove('receipt-in-list');
    const matches = Array.from(list.children).filter(row => row.dataset.printNumber === value);
    if (matches.length === 1 && matches[0] === list.firstElementChild && value.toLowerCase() === number) {
      // The first row is already the full answer. Announce it once and mark it in place.
      result.classList.add('receipt-in-list');
    }
    for (const row of panel.querySelectorAll('[data-print-number]')) {
      if (row.dataset.printNumber === value) row.setAttribute('aria-current','true');
      else row.removeAttribute('aria-current');
    }
  }
  function clearSearch() {
    lookup?.abort();
    lookup = null;
    number = '';
    input.removeAttribute('aria-invalid');
    result.classList.remove('error');
    result.replaceChildren();
    highlight();
  }
  async function findPrint() {
    clearSearch();
    const code = input.value.toLowerCase().replace(/[\s-]/g, '');
    if (!/^[a-f0-9]{8}$/.test(code)) {
      result.textContent = 'Skriv de otte tegn fra elevens printnummer.';
      result.classList.add('error');
      input.setAttribute('aria-invalid','true');
      input.focus();
      return;
    }
    number = code;
    input.value = label(code);
    const request = new AbortController();
    lookup = request;
    const timeout = setTimeout(() => request.abort(), 8000);
    result.textContent = 'Finder printet …';
    try {
      const response = await fetch('/api/makerspace/print-control/receipt/' + code, {
        credentials:'same-origin', cache:'no-store', redirect:'error', signal:request.signal
      });
      if (lookup !== request) return;
      if (response.status === 401) { onAuthFailure?.(); return; }
      if (!response.ok) throw Error();
      const data = await response.json();
      if (lookup !== request) return;
      if (data?.number !== code) throw Error();
      if (data.match === 'none') {
        result.textContent = 'Intet print med nummeret ' + label(code) + '. Tjek nummeret på elevens skærm.';
        return;
      }
      if (data.match === 'multiple') {
        result.textContent = 'Flere print har nummeret ' + label(code) + '. Tjek også filnavnet med eleven.';
        return;
      }
      if (data.match !== 'one' || !Object.hasOwn(states, data.status) || typeof data.filename !== 'string'
          || (data.printer != null && typeof data.printer !== 'string')
          || (data.retry != null && !/^[a-f0-9]{8}$/.test(data.retry))) throw Error();
      const name = document.createElement('strong');
      name.textContent = label(code) + ' · ' + data.filename;
      const details = [states[data.status], data.printer, data.retry && 'Nyt nummer ' + label(data.retry)];
      result.replaceChildren(name, ' · ' + details.filter(Boolean).join(' · '));
      highlight(data.status === 'queued' ? label(data.retry || code) : '');
    } catch {
      if (lookup !== request) return;
      result.textContent = 'Kunne ikke slå printnummeret op. Vælg Find print igen.';
      result.classList.add('error');
    } finally {
      clearTimeout(timeout);
      if (lookup === request) lookup = null;
    }
  }
  input.addEventListener('input',clearSearch);
  search.addEventListener('submit', event => { event.preventDefault(); void findPrint(); });

  function controls() {
    retry.hidden = !pending || Boolean(flight);
    retry.textContent = pending?.action === 'retry' ? 'Tjek genforsøget' : 'Tjek fjernelsen';
    for (const button of panel.querySelectorAll('.printer-row button')) button.disabled = !ready || Boolean(flight || pending);
  }

  function render(listNode, jobs, action) {
    const tryingAgain = action === 'retry';
    const fragment = document.createDocumentFragment();
    for (const job of jobs) {
      const row = document.createElement('article'); row.className = 'printer-row';
      const code = label(job.id);
      row.dataset.printNumber = code;
      if (code === highlighted) row.setAttribute('aria-current','true');
      const text = document.createElement('div');
      const name = document.createElement('h4'); name.textContent = job.filename;
      const detail = document.createElement('p'); detail.className = 'small muted';
      detail.textContent = job.message || (tryingAgain ? 'Stoppet under klargøringen.' : 'Venter på en passende printer.');
      const receipt = document.createElement('span'); receipt.className = 'print-number';
      receipt.textContent = code;
      detail.prepend(receipt, ' · ');
      text.append(name,detail);
      const button = document.createElement('button'); button.className = 'btn'; button.type = 'button';
      button.textContent = tryingAgain ? 'Prøv igen' : 'Fjern fra køen';
      button.setAttribute('aria-label', button.textContent + ' · ' + job.filename + ' · ' + code);
      button.addEventListener('click',()=>{
        const prompt = tryingAgain ? `Læg “${job.filename}” (${code}) i printkøen igen?` : `Fjern “${job.filename}” (${code}) fra printkøen?`;
        if (ready && !flight && !pending && window.confirm(prompt)) void update({...job,action});
      });
      row.append(text,button); fragment.append(row);
    }
    listNode.replaceChildren(fragment);
  }

  async function update(job = null) {
    if (flight || (pending && pending !== job)) return;
    const reading = new AbortController();
    const timeout = setTimeout(()=>reading.abort(),8000);
    const focused = document.activeElement;
    const tryingAgain = job?.action === 'retry';
    let readAgain = false;
    flight = reading;
    if (job) {
      pending = job;
      feedback.textContent = tryingAgain ? `Lægger ${job.filename} i kø igen …` : `Fjerner ${job.filename} fra køen …`;
      if (panel.contains(focused) && feedback.getClientRects().length) feedback.focus();
    } else {
      status.textContent = 'Henter print i kø …';
      if (number) void findPrint();
    }
    controls();
    try {
      const body = job && {id:job.id,confirmed:true,...(tryingAgain ? {action:'retry'} : {})};
      const response = await fetch(endpoint,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:reading.signal,
        ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
      if (flight !== reading) return;
      if (response.status === 401) { onAuthFailure?.(); return; }
      if (job && response.status >= 400 && response.status < 500) {
        pending = null;
        feedback.textContent = tryingAgain ? 'Printet kunne ikke lægges i kø igen. Køen hentes igen.'
          : response.status===409 ? 'Printet venter ikke længere i køen.' : 'Printet kunne ikke fjernes. Køen hentes igen.';
        readAgain = true;
      } else {
        if (!response.ok) throw new Error('Dårligt svar fra printkøen.');
        const data = await response.json();
        if (flight !== reading) return;
        if (job) {
          if (data.id !== job.id || (tryingAgain ? data.status !== 'queued' || !/^[a-f0-9]{32}$/.test(data.retry_id)
            : data.status !== 'cancelled')) throw new Error('Ugyldig kvittering.');
          pending = null;
          feedback.textContent = tryingAgain ? `${job.filename} er lagt i kø igen med nummer ${label(data.retry_id)}.`
            : `${job.filename} (${label(job.id)}) er fjernet fra køen.`;
          readAgain = true;
        } else {
          const failed = data.failed ?? [];
          const valid = rows => Array.isArray(rows) && rows.every(item=>item && /^[a-f0-9]{32}$/.test(item.id) && typeof item.filename==='string');
          if (!valid(data.jobs) || !valid(failed)) throw new Error('Ugyldig køstatus.');
          render(list,data.jobs,'remove'); render(failedList,failed,'retry');
          highlight(highlighted);
          failedPanel.hidden = !failed.length;
          status.textContent = data.jobs.length ? `${data.jobs.length} print venter i køen.` : 'Ingen print venter i køen.';
          ready = true; fallback.hidden = true;
        }
      }
    } catch {
      if (flight !== reading) return;
      if (job) feedback.textContent = tryingAgain ? 'Svaret mangler. Tjek genforsøget for at få svar på samme handling.'
        : 'Svaret mangler. Tjek fjernelsen for at få svar på samme handling.';
      else {
        ready = false; list.replaceChildren(); failedList.replaceChildren(); failedPanel.hidden = true;
        highlight();
        status.textContent = 'Printkøen kunne ikke hentes.'; fallback.hidden = false;
        onUnavailable?.();
      }
    } finally {
      clearTimeout(timeout);
      if (flight === reading) {
        flight = null; controls();
        const focus = document.activeElement;
        if (pending && (focus===feedback || focus===document.body) && retry.getClientRects().length) retry.focus();
      }
    }
    if (readAgain) void update();
  }

  function reset() {
    clearSearch(); input.value = '';
    flight?.abort(); flight = null; pending = null; ready = false;
    list.replaceChildren(); failedList.replaceChildren(); failedPanel.hidden = true;
    status.textContent = ''; feedback.textContent = ''; fallback.hidden = true;
    controls();
  }

  retry.addEventListener('click',()=>{ if (pending) void update(pending); });
  return {refresh:()=>update(), reset, onAuthFailure:callback=>{onAuthFailure=callback;}, onUnavailable:callback=>{onUnavailable=callback;}};
})();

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
      const text = document.createElement('div');
      const name = document.createElement('h4'); name.textContent = job.filename;
      const detail = document.createElement('p'); detail.className = 'small muted';
      detail.textContent = job.message || (tryingAgain ? 'Stoppet under klargøringen.' : 'Venter på en passende printer.');
      text.append(name,detail);
      const button = document.createElement('button'); button.className = 'btn'; button.type = 'button';
      button.textContent = tryingAgain ? 'Prøv igen' : 'Fjern fra køen';
      button.setAttribute('aria-label', tryingAgain ? `Prøv igen – ${job.filename}` : `Fjern fra køen: ${job.filename}`);
      button.addEventListener('click',()=>{
        const prompt = tryingAgain ? `Læg “${job.filename}” i printkøen igen?` : `Fjern “${job.filename}” fra printkøen?`;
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
    } else status.textContent = 'Henter print i kø …';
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
          feedback.textContent = tryingAgain ? `${job.filename} er lagt i kø igen.` : `${job.filename} er fjernet fra køen.`;
          readAgain = true;
        } else {
          const failed = data.failed ?? [];
          const valid = rows => Array.isArray(rows) && rows.every(item=>item && /^[a-f0-9]{32}$/.test(item.id) && typeof item.filename==='string');
          if (!valid(data.jobs) || !valid(failed)) throw new Error('Ugyldig køstatus.');
          render(list,data.jobs,'remove'); render(failedList,failed,'retry');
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
    flight?.abort(); flight = null; pending = null; ready = false;
    list.replaceChildren(); failedList.replaceChildren(); failedPanel.hidden = true;
    status.textContent = ''; feedback.textContent = ''; fallback.hidden = true;
    controls();
  }

  retry.addEventListener('click',()=>{ if (pending) void update(pending); });
  return {refresh:()=>update(), reset, onAuthFailure:callback=>{onAuthFailure=callback;}, onUnavailable:callback=>{onUnavailable=callback;}};
})();

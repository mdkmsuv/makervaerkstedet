/* Ordinary waiting submissions use the teacher session on the administration server. */
window.WaitingPrintQueue = (() => {
  'use strict';
  const endpoint = '/api/makerspace/print-queue';
  const $ = id => document.getElementById(id);
  const panel = $('waiting-print-panel'), list = $('waiting-print-list');
  const status = $('waiting-print-status'), feedback = $('waiting-print-feedback');
  const refresh = $('waiting-print-refresh'), retry = $('waiting-print-retry');
  const fallback = $('waiting-print-fallback');
  let flight = null, pending = null, ready = false;
  let onAuthFailure = null, onUnavailable = null;

  function controls() {
    refresh.disabled = Boolean(flight || pending);
    retry.hidden = !pending || Boolean(flight);
    for (const button of list.querySelectorAll('button')) button.disabled = !ready || Boolean(flight || pending);
  }

  function render(jobs) {
    const fragment = document.createDocumentFragment();
    for (const job of jobs) {
      const row = document.createElement('article'); row.className = 'printer-row';
      const text = document.createElement('div');
      const name = document.createElement('h4'); name.textContent = job.filename;
      const detail = document.createElement('p'); detail.className = 'small muted';
      detail.textContent = job.message || 'Venter på en passende printer.';
      text.append(name,detail);
      const button = document.createElement('button'); button.className = 'btn'; button.type = 'button';
      button.textContent = 'Fjern fra køen'; button.setAttribute('aria-label',`Fjern fra køen: ${job.filename}`);
      button.addEventListener('click',()=>{
        if (ready && !flight && !pending && window.confirm(`Fjern “${job.filename}” fra printkøen?`)) void update(job);
      });
      row.append(text,button); fragment.append(row);
    }
    list.replaceChildren(fragment);
    status.textContent = jobs.length ? `${jobs.length} print venter i køen.` : 'Ingen print venter i køen.';
  }

  async function update(job = null) {
    if (flight || (pending && pending !== job)) return;
    const reading = new AbortController();
    const timeout = setTimeout(()=>reading.abort(),8000);
    const focused = document.activeElement;
    let readAgain = false;
    flight = reading;
    if (job) {
      pending = job;
      feedback.textContent = `Fjerner ${job.filename} fra køen …`;
      if (panel.contains(focused) && feedback.getClientRects().length) feedback.focus();
    } else status.textContent = 'Henter print i kø …';
    controls();
    try {
      const response = await fetch(endpoint,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:reading.signal,
        ...(job ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:job.id,confirmed:true})} : {})});
      if (flight !== reading) return;
      if (response.status === 401) { onAuthFailure?.(); return; }
      if (job && response.status >= 400 && response.status < 500) {
        pending = null;
        feedback.textContent = response.status===409 ? 'Printet venter ikke længere i køen.' : 'Printet kunne ikke fjernes. Køen hentes igen.';
        readAgain = true;
      } else {
        if (!response.ok) throw new Error('Dårligt svar fra printkøen.');
        const data = await response.json();
        if (flight !== reading) return;
        if (job) {
          if (data.id !== job.id || data.status !== 'cancelled') throw new Error('Ugyldig kvittering.');
          pending = null;
          feedback.textContent = `${job.filename} er fjernet fra køen.`;
          readAgain = true;
        } else {
          if (!Array.isArray(data.jobs) || !data.jobs.every(item=>item && /^[a-f0-9]{32}$/.test(item.id) && typeof item.filename==='string')) throw new Error('Ugyldig køstatus.');
          render(data.jobs); ready = true; fallback.hidden = true;
        }
      }
    } catch {
      if (flight !== reading) return;
      if (job) feedback.textContent = 'Svaret mangler. Tjek fjernelsen for at få svar på samme handling.';
      else {
        ready = false; list.replaceChildren();
        status.textContent = 'Printkøen kunne ikke hentes.'; fallback.hidden = false;
        onUnavailable?.();
      }
    } finally {
      clearTimeout(timeout);
      if (flight === reading) {
        flight = null; controls();
        const focus = document.activeElement;
        if (pending && (focus===feedback || focus===document.body) && retry.getClientRects().length) retry.focus();
        if (!job && focused===refresh && focus===document.body && refresh.getClientRects().length) refresh.focus();
      }
    }
    if (readAgain) void update();
  }

  function reset() {
    flight?.abort(); flight = null; pending = null; ready = false;
    list.replaceChildren(); status.textContent = ''; feedback.textContent = ''; fallback.hidden = true;
    controls();
  }

  refresh.addEventListener('click',()=>void update());
  retry.addEventListener('click',()=>{ if (pending) void update(pending); });
  return {show:()=>void update(), reset, onAuthFailure:callback=>{onAuthFailure=callback;}, onUnavailable:callback=>{onUnavailable=callback;}};
})();

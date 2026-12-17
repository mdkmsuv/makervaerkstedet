import { woodDrawing } from './geometry.js';
import { icon } from './icons.js';

// The teacher inbox validates both the group and each child. Keep entire
// contours together when packing several paths into its 150,000 character limit.
function operation(kind, name, paths) {
  if (!paths.length) return '';
  const chunks = [];
  let chunk = '';
  for (const path of paths) {
    if (path.length > 150000) throw Error('Konturen er for lang.');
    if (chunk.length + path.length > 150000) {
      chunks.push(chunk);
      chunk = '';
    }
    chunk += path;
  }
  chunks.push(chunk);
  const body = chunks
    .map((d) => `<path data-operation="${kind}" data-name="${name}" fill-rule="evenodd" d="${d}"/>`)
    .join('');
  return `<g data-operation="${kind}">${body}</g>`;
}

function drawing(items) {
  const { w, h, edges, lines } = woodDrawing(items);
  if (!edges.length) throw Error('Der mangler en kant.');
  const box = `0 0 ${w} ${h}`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${w}mm" height="${h}mm" viewBox="${box}" data-laservaerksted="1"><title>Min figur</title>` +
    operation('engrave-line', 'Pynt', lines) +
    operation('cut', 'Kant og huller', edges) +
    '</svg>';
  // Only numeric geometry enters the preview. Pupil metadata is plain text.
  const preview = `<svg viewBox="${box}" aria-hidden="true" fill="none" stroke="#743e1c" stroke-width="0.6"><path fill="#efd1a0" fill-rule="evenodd" d="${edges.join('')}"/>${lines.length ? `<path d="${lines.join('')}"/>` : ''}</svg>`;
  const mm = (n) => (n - 2).toLocaleString('da-DK', { maximumFractionDigits: 1 });
  return { svg, preview, size: `${mm(w)} × ${mm(h)} mm`, decorated: lines.length > 0 };
}

function pupil() {
  const naming = window.ElevhubProjectSession?.naming();
  const elevnavn = naming?.student?.trim();
  const klasse = naming?.classroom?.trim();
  const projekt = Array.from(naming?.title?.trim() || '')
    .slice(0, 60)
    .join('');
  return elevnavn && klasse && projekt ? { elevnavn, klasse, projekt } : null;
}

export function laserFlow(dialog, modal) {
  const caps = window.ElevhubApp?.capabilities;
  if (![...(caps?.required || []), ...(caps?.optional || [])].includes('laser-submit-v1')) return null;
  let last = null,
    sending = false;
  const prepare = () => {
    if (sending) throw Error('Vent, mens vi sender din tegning.');
  };
  dialog.addEventListener('cancel', (event) => {
    if (sending) event.preventDefault();
  });
  function open(items, parts) {
    if (sending) return;
    const identity = pupil();
    if (!identity) {
      modal('Hvem er du?', '<p>Gem en kopi med dit navn og din klasse først.</p>');
      return;
    }
    let plan;
    try {
      plan = drawing(items);
    } catch {
      modal('Tjek tegningen', '<p>Tegningen kunne ikke laves til træ. Få hjælp af en voksen.</p>');
      return;
    }
    const payload = { ...identity, svg: plan.svg };
    const signature = JSON.stringify(payload);
    const job = last?.signature === signature ? last : { signature, state: 'ready' };
    modal(
      'Send til laserkø',
      `<div id="laser-summary"><div class="sample">${plan.preview}</div>
      <p id="laser-owner"></p></div><p id="laser-status" role="status"></p>
      <div id="laser-actions"><button class="light" id="laser-back">Tegn videre</button>
      <button class="primary" id="laser-yes">${icon('log')}<span></span></button></div>`,
    );
    const el = (id) => dialog.querySelector('#' + id);
    const title = el('modalTitle'),
      yes = el('laser-yes'),
      back = el('laser-back');
    title.tabIndex = -1;
    el('laser-owner').textContent =
      `${identity.projekt} · ${plan.size}\n${identity.elevnavn} · ${identity.klasse}`;
    back.onclick = () => dialog.close();
    function show(heading, text, action = '') {
      title.textContent = heading;
      el('laser-status').textContent = text;
      yes.hidden = !action;
      yes.querySelector('span').textContent = action;
      back.textContent = job.state === 'ready' ? 'Tegn videre' : 'Tilbage';
      yes.disabled = back.disabled = el('close').disabled = sending;
      title.focus();
      dialog.scrollTop = 0;
    }
    function status() {
      switch (job.state) {
        case 'ready':
          return show(
            'Send til laserkø',
            (parts > 1 ? `Du har ${parts} løse dele. ` : '') +
              (plan.decorated ? 'Kanten skæres ud. Pynten graveres.' : 'Kanten skæres ud.'),
            'Ja, send til laserkø',
          );
        case 'waiting':
          return show('Gemt i udbakken', 'Vi venter på forbindelse til læreren.', 'Tjek igen');
        case 'received':
          return show('Modtaget i laserkøen', `Din lærer har tegningen. Nummer ${job.receipt}.`);
        case 'closed':
          return show('Laserkøen er lukket', 'Din tegning er her stadig. Spørg din lærer.', 'Prøv igen');
        case 'rejected':
          return show(
            'Tegningen blev afvist',
            'Din tegning er her stadig. Få hjælp af en voksen.',
            'Prøv igen',
          );
        default:
          return show('Vi mangler svar', 'Spørg din lærer, før du prøver igen.', 'Prøv igen');
      }
    }
    yes.onclick = async () => {
      if (sending || !dialog.open || yes.hidden || job.state === 'received') return;
      if (JSON.stringify(identity) !== JSON.stringify(pupil())) {
        dialog.close();
        return;
      }
      // Rechecking an offline or uncertain delivery must reuse the exact same id.
      job.id ??= crypto.randomUUID();
      last = job;
      sending = true;
      job.state = 'unknown';
      show('Sender til laserkøen', 'Vent lidt …');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        const response = await fetch('/api/laser/submit', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ ...payload, requestId: job.id }),
          signal: controller.signal,
        });
        const data = await response.json().catch(() => null);
        if (response.status === 202 && data?.queued === true) {
          job.state = 'waiting';
        } else if ([200, 201].includes(response.status) && typeof data?.id === 'string' && data.id.trim()) {
          job.state = 'received';
          job.receipt = data.id.slice(0, 8).toUpperCase();
        } else if (
          response.status === 423 ||
          // Older pupil gateways report the teacher's 423 as a 400 with this message.
          (response.status === 400 && data?.error?.startsWith?.('Læreren har lukket '))
        ) {
          job.state = 'closed';
        } else if (response.status >= 400 && response.status < 500) job.state = 'rejected';
      } catch {
        // A missing response cannot tell us whether the server accepted the SVG.
      } finally {
        clearTimeout(timer);
        sending = false;
        status();
      }
    };
    status();
  }
  return {
    open,
    prepare,
    busy: () => sending,
    reset() {
      prepare();
      last = null;
    },
  };
}

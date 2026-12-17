import { bounds, stl } from './geometry.js';
import { camera } from './view.js';
import { hosted } from './project.js';

const samples = [
  { hex: '#E84142', name: 'Rød' },
  { hex: '#3678DC', name: 'Blå' },
  { hex: '#FFC431', name: 'Gul' },
  { hex: '#26B99E', name: 'Grøn' },
  { hex: '#8657C8', name: 'Lilla' },
  { hex: '#F08BB3', name: 'Pink' },
];
const any = { hex: 'any', name: 'Vælg for mig' };
const byId = (id) => document.getElementById('print-' + id);

export function printFlow(download) {
  const dialog = byId('dialog'),
    title = byId('title'),
    message = byId('message'),
    warning = byId('warning');
  const choices = byId('colours'),
    options = byId('colour-options');
  const yes = byId('yes'),
    no = byId('no'),
    close = byId('close');
  const view = camera(byId('figure'), true);
  const capabilities = window.ElevhubApp?.capabilities;
  const connected =
    hosted && [...(capabilities?.required || []), ...(capabilities?.optional || [])].includes('print-job-v1');
  let model,
    request,
    loader,
    printing = false;
  const selected = () => options.querySelector('input:checked');
  const prepare = () => {
    if (printing) throw Error('Vent, mens vi sender din figur.');
  };
  function stopLoading() {
    loader?.abort();
    loader = null;
  }
  function reset() {
    prepare();
    stopLoading();
    if (dialog.open) dialog.close();
    request = model = null;
    options.replaceChildren();
    view.set([], 12, false);
    byId('size').textContent = message.textContent = warning.textContent = '';
  }
  close.onclick = no.onclick = () => {
    if (!printing) dialog.close();
  };
  dialog.oncancel = (e) => {
    if (printing) e.preventDefault();
  };
  dialog.onclose = () => {
    if (!dialog.open) {
      stopLoading();
      model = null;
    }
  };
  function screen(heading, text, action = '', choose = false, alert = '') {
    title.textContent = heading;
    message.textContent = text;
    warning.hidden = !alert;
    warning.textContent = alert;
    choices.hidden = !choose;
    yes.hidden = !action;
    yes.querySelector('span').textContent = action;
    no.textContent = choose ? 'Tegn videre' : 'Tilbage';
    no.disabled = close.disabled = yes.disabled = printing;
    title.focus();
    dialog.scrollTop = 0;
  }
  function sync() {
    const choice = selected();
    yes.disabled = !choice || printing;
    showFilament(choice?.value);
  }
  function showFilament(hex) {
    const unknown = !hex || hex === 'any';
    view.colour(unknown ? '#A1A7B9' : hex);
    byId('figure').classList.toggle('unknown', unknown);
  }
  options.onchange = sync;
  function showColours(colours, preferred) {
    const focused = options.contains(document.activeElement);
    options.replaceChildren();
    const seen = new Set();
    for (const { hex, name } of colours) {
      if (seen.has(hex)) continue;
      seen.add(hex);
      const label = document.createElement('label'),
        radio = document.createElement('input'),
        dot = document.createElement('span');
      radio.type = 'radio';
      radio.name = 'print-colour';
      radio.value = hex;
      radio.dataset.name = name;
      radio.setAttribute('aria-label', name);
      radio.checked = hex === preferred;
      dot.setAttribute('aria-hidden', 'true');
      if (hex === 'any') {
        dot.textContent = '?';
        label.className = 'surprise';
      } else dot.style.backgroundColor = hex;
      label.append(radio, dot, document.createTextNode(name));
      options.append(label);
    }
    sync();
    if (focused) (selected() || options.querySelector('input'))?.focus();
  }
  async function pick(alert = '') {
    stopLoading();
    if (!connected) {
      screen(
        'Send til print',
        hosted
          ? 'Print er lukket her. Du kan hente en fil.'
          : 'Prøvefarver. Åbn i Makerværkstedet for at sende.',
        'Hent figur',
        true,
        alert,
      );
      showColours(samples, null);
      return;
    }
    screen('Send til print', 'Henter farver …', 'Ja, send til print', true, alert);
    showColours([any], null);
    const controller = new AbortController();
    loader = controller;
    const timer = setTimeout(() => controller.abort(), 6000);
    let colours = [];
    try {
      const res = await fetch('/api/print/colours', { cache: 'no-store', signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.colours))
          colours = data.colours.filter(
            (c) =>
              typeof c?.hex === 'string' &&
              /^#[0-9A-F]{6}$/.test(c.hex) &&
              typeof c.name === 'string' &&
              c.name.trim(),
          );
      }
    } catch {
      /* The gateway can still take an unrestricted job while offline. */
    } finally {
      clearTimeout(timer);
    }
    if (controller !== loader || !dialog.open) return;
    loader = null;
    showColours([any, ...colours], selected()?.value);
    message.textContent = colours.length
      ? 'Hele figuren får én farve.'
      : 'Ingen farver lige nu. Du kan vælge “Vælg for mig”.';
  }
  function status() {
    const note = request.hex === 'any' ? 'Farven vælges i køen.' : `Farve: ${request.name}.`;
    switch (request.state) {
      case 'waiting':
        screen(
          'Gemt i udbakken',
          (request.colourWait ? 'Vi venter på farven. ' : 'Vi venter på forbindelse. ') + note,
          'Tjek igen',
        );
        break;
      case 'received':
        screen(
          'Din figur er modtaget',
          `${note} Nummer ${request.receipt}.${request.attention ? ' Få en voksen til at tjekke køen.' : ''}`,
        );
        break;
      case 'closed':
        screen('Print er lukket', 'Læreren har lukket for print. Din tegning er her stadig.', 'Prøv igen');
        break;
      case 'rejected':
        screen('Din figur blev ikke sendt', 'Din tegning er her stadig. Spørg en voksen.', 'Prøv igen');
        break;
      default:
        screen('Vi mangler svar', `${note} Spørg en voksen, før du prøver igen.`, 'Prøv igen');
    }
  }
  function open(doc, name, parts) {
    if (printing || !doc.items.length) return;
    const filename =
      (name
        .normalize('NFC')
        .replace(/[^\p{L}\p{N} _-]/gu, '')
        .trim()
        .replace(/\s+/g, '-')
        .slice(0, 40) || 'min-figur') + '.stl';
    const signature = JSON.stringify([filename, doc]);
    const box = bounds(doc.items);
    const size = [box.w, box.h, doc.height]
      .map((n) => n.toLocaleString('da-DK', { maximumFractionDigits: 1 }))
      .join(' × ');
    byId('size').textContent = `${filename} · ${size} mm`;
    dialog.showModal();
    view.set(doc.items, doc.height, false);
    view.resetView();
    showFilament();
    try {
      model = { signature, filename, body: stl(doc.items, doc.height) };
    } catch {
      screen('Figuren kunne ikke laves', 'Gå tilbage og tjek tegningen sammen med en voksen.');
      return;
    }
    if (request?.signature === signature) {
      showFilament(request.hex);
      status();
      return;
    }
    void pick(parts > 1 ? `Du sender ${parts} løse dele.` : '');
  }
  async function send() {
    if (printing || !model || !dialog.open || yes.hidden || yes.disabled) return;
    if (!choices.hidden) {
      const choice = selected();
      if (!choice) return;
      const hex = choice.value,
        name = choice.dataset.name;
      if (!connected) {
        download(model.body, ' - ' + name + '.stl');
        dialog.close();
        return;
      }
      request = { signature: model.signature, hex, name, id: crypto.randomUUID() };
    }
    if (!connected || request?.signature !== model.signature || request.state === 'received') return;
    // An interrupted response may hide a successful submission. Reuse the
    // same id, filename, STL and filament when checking that job again.
    stopLoading();
    printing = true;
    request.state = 'unknown';
    screen('Sender din figur', 'Vent lidt …');
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 60000);
    try {
      const response = await fetch('/api/jobs', {
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        body: model.body,
        headers: {
          'Content-Type': 'application/octet-stream',
          Accept: 'application/json',
          'X-Filename': encodeURIComponent(model.filename),
          'X-Colour': request.hex,
          'X-Quality': 'standard',
          'X-Request-ID': request.id,
        },
      });
      const data = await response.json().catch(() => null);
      if (response.status === 202 && data?.queued === true) {
        request.state = 'waiting';
        request.colourWait = data.code === 'colour_unavailable';
      } else if ([200, 201].includes(response.status) && typeof data?.id === 'string' && data.id.trim()) {
        request.state = 'received';
        request.receipt = data.id.slice(0, 8).toUpperCase();
        request.attention = ['failed', 'attention', 'cancelled', 'recovering'].includes(data.status);
      } else if (response.status === 409 && data?.code === 'colour_unavailable') {
        request = null;
      } else if (response.status === 423) request.state = 'closed';
      else if (response.status >= 400 && response.status < 500) request.state = 'rejected';
    } catch {
      /* Keep the original request when there is no usable receipt. */
    } finally {
      clearTimeout(timer);
      printing = false;
    }
    if (request) status();
    else void pick('Farven er væk. Vælg en ny farve.');
  }
  yes.onclick = send;
  return { open, reset, prepare, busy: () => printing };
}

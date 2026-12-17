/* Teacher tools share the panel's session. A hidden tool must not keep polling
   or receive late data from a previous login. */
(() => {
  'use strict';
  const views = new Map();
  // Only for this login. Keep filters out of URLs and browser storage.
  const navigation = new Map();
  let current;
  const element = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function button(label, work, cls = 'btn') {
    const node = element('button', label, cls);
    node.type = 'button';
    node.addEventListener('click', work);
    return node;
  }
  function link(label, href, cls = 'btn') {
    const node = element('a', label, cls);
    node.href = href;
    return node;
  }
  function stop() {
    if (!current) return;
    const {controller, root} = current;
    current = null;
    controller.abort();
    for (const dialog of root.querySelectorAll('dialog[open]')) dialog.close();
    root.replaceChildren();
    root.removeAttribute('aria-busy');
  }

  function open(route, detail, onAuthFailure) {
    if (current && current.route === route && current.detail === detail) return;
    stop();
    const root = document.querySelector('[data-panel-tool="' + CSS.escape(route) + '"]');
    if (!root) return;
    const mount = views.get(route);
    if (!mount) {
      root.append(element('p', 'Værktøjet kunne ikke åbnes. Genindlæs siden.', 'error'));
      return;
    }
    const controller = new AbortController();
    const {signal} = controller;
    current = {controller, route, detail, root};
    const base = '/api/makerspace/' + (route === 'laser' ? 'laser-inbox/' : 'print-control/');

    const request = (resource, body, timeout=10000) => send(base + resource, body, timeout);
    const command = body => send('/api/makerspace/commands', body, 16000);
    async function send(url, body, timeout) {
      const reading = body === undefined;
      try {
        const response = await fetch(url, {credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
          ...(!reading && {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})});
        if (response.status === 401 && !signal.aborted) onAuthFailure();
        const data = await response.json();
        signal.throwIfAborted();
        if (!response.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
          const message = typeof data?.error === 'string' ? data.error : 'Svaret kunne ikke læses. Hent status igen.';
          throw Object.assign(new Error(message), {status: response.status});
        }
        return data;
      } catch (error) {
        if (signal.aborted || error.status) throw error;
        throw new Error(reading ? 'Forbindelsen blev afbrudt. Hent status igen.'
          : 'Svaret mangler. Hent status, før du prøver igen.');
      }
    }

    async function download(resource, name, mime) {
      try {
        const response = await fetch(base + resource, {credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(24000)])});
        if (response.status === 401 && !signal.aborted) onAuthFailure();
        if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== mime)
          throw new Error('Filen kunne ikke hentes.');
        const blob = await response.blob();
        signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        const anchor = link('', url);
        anchor.download = name;
        anchor.hidden = true;
        root.append(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch {
        throw new Error('Filen kunne ikke hentes. Kontrollér status og prøv igen.');
      }
    }

    function confirm(title, detail, label) {
      return new Promise(resolve => {
        if (signal.aborted) return resolve(false);
        const dialog = element('dialog', null, 'tool-confirm');
        const heading = element('h2', title);
        const description = element('p', detail);
        heading.id = 'tool-confirm-title';
        description.id = 'tool-confirm-desc';
        dialog.setAttribute('aria-labelledby', heading.id);
        dialog.setAttribute('aria-describedby', description.id);
        const cancel = button('Annullér', () => dialog.close());
        const accept = button(label, () => dialog.close('yes'), 'btn primary');
        const actions = element('div', null, 'tool-actions');
        actions.append(cancel, accept);
        dialog.append(heading, description, actions);
        dialog.addEventListener('close', () => {
          dialog.remove();
          resolve(!signal.aborted && dialog.returnValue === 'yes');
        }, {once: true});
        root.append(dialog);
        dialog.showModal();
        cancel.focus();
      });
    }
    if (!navigation.has(route)) navigation.set(route, {});
    mount({root, signal, request, command, confirm, download, detail, base, element, button, link,
      navigation: navigation.get(route),
      findModel: filename => navigation.set('printbibliotek',{...navigation.get('printbibliotek'), query:filename.slice(0,120), page:1}),
      find: selector => root.querySelector(selector)});
  }

  window.PanelTools = Object.freeze({register: (name, mount) => views.set(name, mount), open,
    stop() { stop(); navigation.clear(); }
  });
})();

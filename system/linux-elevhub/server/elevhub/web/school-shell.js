(() => {
  'use strict';
  const $ = id => document.getElementById('school-shell-' + id);
  const tools = $('tools');
  if (!tools) return;
  const computer = $('computer'), open = $('open'), status = $('status'), surface = $('terminal');
  const path = '/api/admin/enrollment/';
  const encoder = new TextEncoder();
  const messages = {
    shell_device_unavailable: 'Computeren skal have meldt sig på elevnetværket inden for 15 minutter med den registrerede SSH-nøgle.',
    shell_already_open: 'Der er allerede en terminal åben for dit login. Luk den, før du åbner en ny.',
    shell_limit_reached: 'Der er ingen ledig terminal lige nu. Prøv igen, når en anden terminal er lukket.',
    shell_unavailable: 'SSH kunne ikke startes på serveren. Kontrollér, at OpenSSH er installeret.'
  };
  let term, resize, script, session, offset, timer, epoch = 0, pending = false;
  let queued = [], queuedBytes = 0, writing = false;

  async function request(action, body, timeout = 10000) {
    const response = await fetch(path + action, {
      cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(timeout),
      ...(body ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {})
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(Error(result.error), {status: response.status});
    return result;
  }

  function loadTerminal() {
    if (!script) script = new Promise((resolve, reject) => {
      const element = document.createElement('script');
      element.src = '/terminal/xterm.js';
      element.onload = () => resolve();
      element.onerror = () => { script = null; element.remove(); reject(Error('terminal_load_failed')); };
      document.head.append(element);
    });
    return script;
  }

  async function readDevices() {
    const run = epoch;
    status.textContent = 'Henter tilmeldte computere …';
    try {
      const result = await request('devices');
      if (run !== epoch || !tools.open) return;
      const previous = computer.value;
      computer.replaceChildren(new Option(result.devices.length ? 'Vælg en computer' : 'Ingen tilmeldte computere', ''),
        ...result.devices.map(device => new Option(device.computer, device.computer)));
      if (result.devices.some(device => device.computer === previous)) computer.value = previous;
      computer.disabled = !result.devices.length;
      open.disabled = !computer.value;
      status.textContent = '';
    } catch (error) {
      if (run === epoch) status.textContent = error.status === 401 ? 'Log ind igen for at åbne SSH.' : 'Computere kunne ikke hentes. Luk afsnittet, og åbn det igen.';
    }
  }

  async function closeSession(focus = false) {
    epoch++;
    clearTimeout(timer);
    const id = session;
    session = null;
    pending = false;
    queued = [];
    queuedBytes = 0;
    resize?.disconnect();
    term?.dispose();
    term = null;
    $('session').hidden = true;
    open.disabled = !computer.value;
    if (focus) open.focus();
    if (id) {
      try { await request('ssh/close', {session: id}, 3000); }
      catch { /* The broker closes idle sessions if the browser loses contact. */ }
    }
  }

  async function poll(run, id) {
    try {
      const result = await request('ssh/poll', {session: id, offset});
      if (run !== epoch) return;
      offset = result.offset;
      if (result.truncated) term.write('\r\n[Tidligere terminaludskrift er beskåret]\r\n');
      if (result.output) term.write(Uint8Array.from(atob(result.output), char => char.charCodeAt(0)));
      if (!result.closed) {
        timer = setTimeout(() => void poll(run, id), result.output ? 130 : 400);
        return;
      }
      term.options.disableStdin = true;
      status.textContent = result.exit_code === 0 ? 'SSH-sessionen er afsluttet.' : 'SSH-forbindelsen blev afsluttet. Se terminalens besked.';
    } catch (error) {
      if (run !== epoch) return;
      term.options.disableStdin = true;
      status.textContent = error.status === 401 ? 'Log ind igen for at fortsætte.' : 'Terminalforbindelsen blev afbrudt. Luk terminalen, og prøv igen.';
    }
  }

  async function sendInput(bytes) {
    if (!session) return;
    if (queuedBytes + bytes.length > 65536) { status.textContent = 'Terminalen kan ikke tage imod mere inddata lige nu.'; return; }
    for (let start = 0; start < bytes.length; start += 4096) queued.push(bytes.slice(start, start + 4096));
    queuedBytes += bytes.length;
    if (writing) return;
    writing = true;
    try {
      while (session && queued.length) {
        const chunk = queued.shift(), id = session;
        queuedBytes -= chunk.length;
        try { await request('ssh/write', {session: id, data: btoa(String.fromCharCode(...chunk))}); }
        catch {
          if (id === session) {
            queued = []; queuedBytes = 0;
            status.textContent = 'Serveren bekræftede ikke inddata. Tjek terminalens svar, før du gentager.';
          }
        }
      }
    } finally { writing = false; }
  }

  tools.addEventListener('toggle', () => {
    if (tools.open) void readDevices();
    else { status.textContent = ''; void closeSession(); }
  });
  computer.addEventListener('change', () => { open.disabled = pending || Boolean(session) || !computer.value; });
  $('close').addEventListener('click', () => { status.textContent = 'Terminalen er lukket.'; void closeSession(true); });
  $('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (pending || session || !computer.value) return;
    const run = epoch, name = computer.value;
    const hadFocus = $('form').contains(document.activeElement);
    pending = true;
    open.disabled = true;
    status.textContent = 'Åbner SSH til ' + name + ' …';
    try {
      await loadTerminal();
      if (run !== epoch) return;
      const {session: id} = await request('ssh/open', {computer: name});
      if (run !== epoch) { void request('ssh/close', {session: id}).catch(() => {}); return; }
      session = id;
      offset = 0;
      $('title').textContent = 'SSH til ' + name;
      $('session').hidden = false;
      term = new window.Terminal({rows: 20, fontSize: 13, scrollback: 1000, screenReaderMode: true,
        theme: {background: '#101417', foreground: '#edf2f2'}});
      term.parser.registerOscHandler(8, () => true);
      term.parser.registerOscHandler(52, () => true);
      term.open(surface);
      resize = new ResizeObserver(() => term?.resize(Math.max(20, Math.floor(surface.clientWidth / 8) - 3), 20));
      resize.observe(surface);
      term.onData(data => void sendInput(encoder.encode(data)));
      term.onBinary(data => void sendInput(Uint8Array.from(data, char => char.charCodeAt(0))));
      if (hadFocus && (document.activeElement === document.body || $('form').contains(document.activeElement))) term.focus();
      status.textContent = 'Terminalen er åben.';
      void poll(run, id);
    } catch (error) {
      if (run === epoch) {
        status.textContent = messages[error.message] || (error.status === 401 ? 'Log ind igen for at åbne SSH.' : 'Terminalen kunne ikke åbnes. Prøv igen.');
        await closeSession();
      }
    } finally {
      if (run === epoch) { pending = false; open.disabled = Boolean(session) || !computer.value; }
    }
  });
  window.addEventListener('hashchange', () => {
    if (location.hash !== '#tilknyt-computere' && tools.open) tools.open = false;
  });
  window.addEventListener('pagehide', () => {
    if (!session) return;
    void fetch(path + 'ssh/close', {method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({session})}).catch(() => {});
  });
  window.SchoolShell = {reset() { tools.open = false; status.textContent = ''; return closeSession(); }};
})();

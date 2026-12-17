'use strict';
const byId = id => document.getElementById(id);
const cards = new Map();
const labels = {
  waiting: 'Afventer en tom plade',
  clear: 'Pladen er frigivet',
  preparing: 'Klargør næste print',
  starting: 'Afventer printstart',
  printing: 'Printeren arbejder',
  offline: 'Ingen forbindelse til printeren',
  blocked: 'En lærer skal kontrollere printeren',
  unknown: 'Status er ukendt'
};
const fromStation = /^#forside=(\d{2,5})$/.exec(location.hash);
if (fromStation && Number(fromStation[1]) > 0 && Number(fromStation[1]) <= 65535) {
  try { sessionStorage.setItem('makervaerkstedet-forside', fromStation[1]); } catch {}
  byId('back').href = 'http://127.0.0.1:' + fromStation[1] + '/makervaerkstedet.html#printplade';
  byId('back').hidden = false;
}
let busy = false;
let refreshTimer;
let revision = 0;
let lastPress;
const errorText = byId('error');
const retry = byId('retry');

async function request(options) {
  const response = await fetch('/api/printplader', {credentials: 'omit', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(10000), ...options});
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error || 'Kunne ikke hente pladerne.');
  return result;
}

function readPlates(plates) {
  if (!Array.isArray(plates)) throw new TypeError();
  const rows = new Map();
  for (const plate of plates) {
    if (typeof plate?.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(plate.id)
        || typeof plate.name !== 'string' || !plate.name.trim()) throw new TypeError();
    const {id, name, status, token} = plate;
    const valid = !rows.has(id) && typeof status === 'string' && Object.hasOwn(labels, status) &&
      (status === 'waiting' ? typeof token === 'string' && /^[a-f0-9]{32}$/.test(token) : !token);
    rows.set(id, valid ? plate : {id, name, status:'unknown', token:''});
  }
  return rows;
}

function makeCard(id) {
  const article = document.createElement('article');
  const title = document.createElement('h2');
  title.tabIndex = -1;
  const detail = document.createElement('p');
  detail.id = 'plate-status-' + id;
  const notice = document.createElement('p');
  notice.className = 'plate-notice';
  notice.id = 'plate-notice-' + id;
  notice.setAttribute('role', 'status');
  title.setAttribute('aria-describedby', detail.id + ' ' + notice.id);
  article.append(title, detail, notice);
  byId('plates').append(article);
  const card = {article, title, detail, notice};
  cards.set(id, card);
  return card;
}

function updateCard(card, plate) {
  const {name, status, token} = plate;
  if (card.plate?.status === status && card.plate.token === token && card.plate.name === name) {
    if (card.action?.tagName === 'BUTTON') card.action.disabled = false;
    return;
  }
  // An input gesture that started on one plate must never end on its successor.
  const moveFocus = card.action === document.activeElement;
  card.action?.remove();
  card.action = null;
  card.plate = plate;
  card.article.dataset.status = status;
  card.title.textContent = name;
  card.detail.textContent = labels[status];
  card.notice.textContent = '';
  if (status === 'waiting') {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Jeg har ryddet pladen';
    button.setAttribute('aria-label', 'Jeg har ryddet pladen på ' + name);
    button.setAttribute('aria-describedby', card.notice.id);
    button.addEventListener('click', event => {
      if (card.plate !== plate || !button.isConnected || button.disabled || busy) return;
      // A quick reply can move a different printer or plate under the pointer.
      // Keyboard activation (detail 0) remains available for an intentional retry.
      if (event.detail > 0) {
        const {clientX:x, clientY:y, timeStamp:time} = event;
        const repeated = lastPress && time - lastPress.time < 650 &&
          Math.hypot(x - lastPress.x, y - lastPress.y) < 24;
        lastPress = {x, y, time};
        if (event.detail > 1 || repeated) return;
      }
      confirmPlate(plate);
    });
    card.action = button;
  } else if (status === 'blocked') {
    const review = document.createElement('a');
    review.className = 'review-link';
    review.textContent = 'Kontrollér printeren';
    review.href = '/?fra=plader#printer-' + encodeURIComponent(plate.id);
    review.setAttribute('aria-label', 'Kontrollér printeren ' + name);
    card.action = review;
  }
  if (card.action) card.article.append(card.action);
  if (moveFocus) card.title.focus();
}

function render(rows, attempt) {
  const focus = document.activeElement;
  const title = byId('page-title');
  for (const [id, plate] of rows) updateCard(cards.get(id) || makeCard(id), plate);
  for (const [id, card] of cards) {
    if (rows.has(id)) continue;
    if (card.article.contains(focus)) title.focus();
    card.article.remove();
    cards.delete(id);
  }
  errorText.textContent = '';
  retry.hidden = true;
  byId('empty').textContent = rows.size ? '' : 'Der er ingen printere at vise.';

  // A receipt describes one operation only. The fresh status decides what to show.
  const target = cards.get(attempt?.plate.id);
  if (target) {
    const {plate:current, notice} = target;
    if (current.status === 'clear' && attempt.accepted) {
      notice.textContent = 'Pladen på ' + current.name + ' er meldt ryddet.';
    } else if (current.status === 'waiting' && current.token === attempt.plate.token) {
      notice.textContent = 'Rydningen er ikke bekræftet. Kontrollér pladen, før du prøver igen.';
    }
  }
  if (focus === retry || focus === errorText) (target?.title || title).focus();
}

function retireActions(message) {
  const focus = document.activeElement;
  const moveFocus = byId('plates').contains(focus);
  for (const card of cards.values()) {
    card.plate = null;
    card.action?.remove();
    card.action = null;
    card.article.dataset.status = 'unknown';
    card.detail.textContent = 'Afventer aktuel status';
    card.notice.textContent = '';
  }
  byId('empty').textContent = '';
  errorText.textContent = message;
  retry.hidden = !message;
  if (moveFocus) (message ? errorText : byId('page-title')).focus();
}

async function refresh(attempt) {
  if (busy) return;
  clearTimeout(refreshTimer);
  const current = ++revision;
  try {
    const {plates} = await request();
    if (current !== revision) return;
    render(readPlates(plates), attempt);
  } catch (error) {
    if (current !== revision) return;
    retireActions(['TypeError', 'SyntaxError', 'TimeoutError'].includes(error.name)
      ? 'Kunne ikke hente aktuel status. Siden prøver igen.' : error.message);
  } finally {
    if (current === revision) refreshTimer = setTimeout(refresh, 5000);
  }
}

async function confirmPlate(plate) {
  if (busy || cards.get(plate.id)?.plate !== plate || plate.status !== 'waiting') return;
  ++revision;
  clearTimeout(refreshTimer);
  busy = true;
  const target = cards.get(plate.id);
  target.title.focus();
  for (const card of cards.values()) {
    if (card.action?.tagName === 'BUTTON') card.action.disabled = true;
  }
  target.notice.textContent = 'Registrerer rydning …';
  let accepted = false;
  try {
    const result = await request({method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({id: plate.id, token: plate.token})});
    accepted = result?.ok === true;
  } catch {
    // The change may already have reached the queue. Read status, never replay the write.
  } finally {
    busy = false;
    await refresh({plate, accepted});
  }
}

retry.addEventListener('click', () => refresh());
window.addEventListener('offline', () => {
  ++revision;
  clearTimeout(refreshTimer);
  retireActions('Forbindelsen er afbrudt. Siden prøver igen.');
  refreshTimer = setTimeout(refresh, 5000);
});
window.addEventListener('online', () => refresh());
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    retireActions('');
    refresh();
  }
});
refresh();

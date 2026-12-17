import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const origin = 'https://plates.example.test';
const web = new URL('../system/linux-elevhub/server/elevhub/web/', import.meta.url);
const files = new Map([
  ['/ryd-plade', 'print-plates.html'],
  ['/print-plates.js', 'print-plates.js'],
  ['/print-plates.css', 'print-plates.css'],
  ['/assets/metrophobic-latin.ttf', 'assets/metrophobic-latin.ttf']
]);
const newToken = () => randomBytes(16).toString('hex');
const first = {id:'white', name:'Hvid printer', status:'waiting', token:newToken()};
const next = {...first, token:newToken()};
const clear = {...first, status:'clear', token:''};
const orange = {id:'orange', name:'Orange printer', status:'blocked', token:''};

let browser;
test.before(async () => { browser = await chromium.launch({channel:'chrome'}); });
test.after(async () => { await browser?.close(); });

async function openPlates(t, state) {
  const context = await browser.newContext({serviceWorkers:'block', viewport:state.viewport});
  const page = await context.newPage();
  const writes = [], errors = [];
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname === '/api/printplader') {
      if (request.method() === 'GET') {
        if (state.onGet) return state.onGet(route);
        return state.offline ? route.abort() : route.fulfill({json:{plates:state.plates}});
      }
      if (request.method() === 'POST') {
        writes.push(request.postDataJSON());
        return state.onPost ? state.onPost(route) : route.fulfill({json:{ok:true}});
      }
    }
    if (url.origin === origin && request.method() === 'GET' && files.has(url.pathname)) {
      return route.fulfill({path:fileURLToPath(new URL(files.get(url.pathname), web))});
    }
    errors.push(request.method() + ' ' + request.url());
    return route.abort();
  });
  await page.clock.install({time:new Date('2026-01-15T12:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-15T12:01:00Z'));
  await page.goto(origin + '/ryd-plade' + (state.station ? '#forside=8790' : ''));
  const confirm = page.getByRole('button', {name:'Jeg har ryddet pladen på Hvid printer'});
  await confirm.waitFor();
  const poll = () => page.clock.fastForward(5000);
  const focusText = () => page.evaluate(() =>
    document.activeElement === document.body ? '' : document.activeElement.innerText);
  return {page, confirm, poll, writes, focusText, notice:page.locator('#plate-notice-white')};
}

test('a new plate on the same printer does not inherit the previous receipt', async t => {
  const state = {plates:[first], onPost(route) {
    state.plates = [clear];
    return route.fulfill({json:{ok:true}});
  }};
  const {page, confirm, poll, writes, notice} = await openPlates(t, state);
  await confirm.press('Enter');
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  const receipt = await notice.innerText();
  assert.match(receipt, /Hvid printer/);
  state.plates = [next];
  await poll();
  await confirm.waitFor();
  assert.notEqual(await notice.innerText(), receipt);
  assert.deepEqual(writes, [{id:first.id, token:first.token}]);
});

test('a lost confirmation response is reconciled with current status without resending', async t => {
  const state = {plates:[first], onPost(route) {
    state.plates = [clear];
    return route.abort('connectionreset');
  }};
  const {page, confirm, writes, notice} = await openPlates(t, state);
  await confirm.click();
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  assert.doesNotMatch(await notice.innerText(), /kunne ikke bekræftes|kontrollér den aktuelle status/i);
  assert.deepEqual(writes, [{id:first.id, token:first.token}]);
});

test('keyboard focus stays meaningful when a status update removes the action', async t => {
  const state = {plates:[first, orange]};
  const {page, confirm, poll, focusText, writes} = await openPlates(t, state);
  await confirm.focus();
  state.plates = [clear, orange];
  await poll();
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  assert.match(await focusText(), /Hvid printer|frigivet/);
  const review = page.getByRole('link', {name:'Kontrollér printeren Orange printer'});
  await review.focus();
  state.plates = [clear];
  await poll();
  await review.waitFor({state:'hidden'});
  assert.ok(await focusText(), 'removing a printer must leave a visible keyboard target');
  assert.deepEqual(writes, []);
});

for (const input of ['Space', 'mouse']) {
  test(`releasing ${input} after a plate change cannot confirm the replacement plate`, async t => {
    const state = {plates:[first, orange]};
    const {page, confirm, poll, writes, focusText} = await openPlates(t, state);
    if (input === 'Space') {
      await confirm.focus();
      await page.keyboard.down('Space');
    } else {
      await confirm.hover();
      await page.mouse.down();
    }
    state.plates = [next, {...orange, status:'printing'}];
    await poll();
    await page.getByText('Printeren arbejder', {exact:true}).waitFor();
    if (input === 'Space') await page.keyboard.up('Space');
    else await page.mouse.up();
    await confirm.waitFor();
    assert.match(await focusText(), /Hvid printer/);
    assert.deepEqual(writes, []);
  });
}

test('losing status hides all actions until reconnection and discards stale tokens', async t => {
  const state = {plates:[first, orange], onPost(route) {
    state.plates = [clear];
    return route.fulfill({json:{ok:true}});
  }};
  const {page, confirm, poll, writes, focusText} = await openPlates(t, state);
  const review = page.getByRole('link', {name:'Kontrollér printeren Orange printer'});
  await review.focus();
  state.offline = true;
  await poll();
  await page.getByRole('alert').waitFor();
  assert.equal(await confirm.isVisible(), false);
  assert.equal(await review.isVisible(), false);
  assert.ok(await focusText(), 'a connection error must leave a visible keyboard target');
  assert.deepEqual(writes, []);
  state.plates = [next];
  state.offline = false;
  await page.getByRole('button', {name:'Hent status igen'}).press('Enter');
  await confirm.waitFor();
  assert.equal(await page.locator('#error').textContent(), '');
  assert.ok(await focusText(), 'hiding the retry button must leave a visible keyboard target');
  assert.deepEqual(writes, []);
  await confirm.click();
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  assert.deepEqual(writes, [{id:next.id, token:next.token}]);
});

test('an outage during confirmation recovers automatically without sending another confirmation', async t => {
  const state = {plates:[first], onPost(route) {
    state.offline = true;
    return route.abort('connectionreset');
  }};
  const {page, confirm, poll, writes, notice} = await openPlates(t, state);
  await confirm.click();
  await page.getByRole('alert').waitFor();
  assert.equal(await confirm.isVisible(), false);
  state.plates = [{...clear, status:'printing'}];
  state.offline = false;
  await poll();
  await page.getByText('Printeren arbejder', {exact:true}).waitFor();
  assert.equal(await page.locator('#error').textContent(), '');
  assert.doesNotMatch(await notice.innerText(), /kunne ikke bekræftes|kontrollér den aktuelle status/i);
  assert.deepEqual(writes, [{id:first.id, token:first.token}]);
});

test('a lost response with the same waiting plate allows a deliberate retry only', async t => {
  const state = {plates:[first], onPost(route) {
    if (writes.length === 1) {
      state.plates = [first, orange];
      return route.abort('connectionreset');
    }
    state.plates = [clear];
    return route.fulfill({json:{ok:true}});
  }};
  const {page, confirm, poll, writes, notice} = await openPlates(t, state);
  await confirm.click();
  const other = page.getByText('Orange printer', {exact:true});
  await other.waitFor();
  assert.match(await notice.innerText(), /ikke|mangler|prøv igen/i);
  state.plates = [first];
  await poll();
  await other.waitFor({state:'hidden'});
  const expected = {id:first.id, token:first.token};
  assert.deepEqual(writes, [expected]);
  await confirm.press('Enter');
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  assert.deepEqual(writes, [expected, expected]);
});

test('a double click only confirms the selected printer once', async t => {
  const other = {...orange, status:'waiting', token:newToken()};
  const {promise, resolve} = Promise.withResolvers();
  const state = {plates:[first, other], async onPost(route) {
    await promise;
    state.plates = [clear, other];
    return route.fulfill({json:{ok:true}});
  }};
  const {page, confirm, writes} = await openPlates(t, state);
  try {
    await confirm.dblclick();
  } finally {
    resolve();
  }
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  const otherButton = page.getByRole('button', {name:'Jeg har ryddet pladen på Orange printer'});
  assert.equal(await otherButton.isEnabled(), true);
  assert.deepEqual(writes, [{id:first.id, token:first.token}]);
});

function waitingPrinters(count) {
  return Array.from({length:count}, (_, index) => ({
    ...first, id:'p' + index, name:'Printer ' + (index + 1), token:newToken()
  }));
}

test('a fast reply to a double click must not release a different printer on a small screen', async t => {
  const state = {plates:[...waitingPrinters(5),first], station:true, viewport:{width:360,height:720},
    onPost(route) {
      state.plates = state.plates.map(p => p === first ? clear : p);
      return route.fulfill({json:{ok:true}});
    }};
  const {page, confirm, writes} = await openPlates(t, state);
  await confirm.scrollIntoViewIfNeeded();
  const {x, y, width, height} = await confirm.boundingBox();
  await page.mouse.dblclick(x + width/2, y + height/2, {delay:90});
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  assert.deepEqual(writes, [{id:first.id,token:first.token}]);
});

test('a fast conflict must not transfer a double click to a different plate', async t => {
  const state = {plates:[first], onPost(route) {
    state.plates = [next,orange];
    return route.fulfill({status:409, json:{error:'Pladens status er ændret.'}});
  }};
  const {page, confirm, writes} = await openPlates(t, state);
  await confirm.dblclick({delay:90});
  await page.getByText('Orange printer', {exact:true}).waitFor();
  assert.deepEqual(writes, [{id:first.id,token:first.token}]);
});

test('a lost reply keeps the explanation and keyboard retry with the chosen printer', async t => {
  const waiting = [...waitingPrinters(5),first];
  const state = {plates:waiting, station:true, viewport:{width:360,height:720}, onPost(route) {
    state.plates = [...waiting,orange];
    return route.abort('connectionreset');
  }};
  const {page, confirm, writes, poll} = await openPlates(t, state);
  await confirm.press('Enter');
  const other = page.getByText('Orange printer', {exact:true});
  await other.waitFor();
  const chosen = page.getByRole('article').filter({has:confirm});
  assert.match(await chosen.innerText(), /ikke bekræftet/);
  state.plates = waiting;
  await poll();
  await other.waitFor({state:'hidden'});
  assert.match(await chosen.innerText(), /ikke bekræftet/);
  await page.keyboard.press('Tab');
  assert.equal(await confirm.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(writes, [{id:first.id,token:first.token}]);
});

test('a late read cannot reopen a plate after its confirmation', async t => {
  const state = {plates:[first], onPost(route) {
    state.plates = [clear];
    return route.fulfill({json:{ok:true}});
  }};
  const {page, confirm, poll, writes} = await openPlates(t, state);
  assert.equal(await page.locator('#back').isVisible(), false, 'no dead station link on a direct visit');
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  state.onGet = async route => {
    delete state.onGet;
    started.resolve();
    await release.promise;
    await route.fulfill({headers:{'X-Fixture':'late'}, json:{plates:[first]}});
  };
  await poll();
  await started.promise;
  const old = page.waitForResponse(r => r.headers()['x-fixture']==='late');
  try {
    await confirm.click();
    await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  } finally { release.resolve(); }
  await (await old).finished();
  await page.clock.runFor(50);
  assert.equal(await confirm.isVisible(), false);
  assert.deepEqual(writes, [{id:first.id, token:first.token}]);
});

test('returning from a cached page requires fresh status before the old action can be used', async t => {
  const state = {plates:[first]};
  const {page, confirm, writes} = await openPlates(t, state);
  const release = Promise.withResolvers();
  state.onGet = async route => {
    await release.promise;
    return route.fulfill({json:{plates:[{...clear, status:'printing'}]}});
  };
  try {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
    assert.equal(await confirm.isVisible(), false);
  } finally { release.resolve(); }
  await page.getByText('Printeren arbejder', {exact:true}).waitFor();
  assert.deepEqual(writes, []);
});

test('another station clearing a plate cannot leave a conflict on the next one', async t => {
  const state = {plates:[first], onPost(route) {
    state.plates = [next, orange];
    return route.fulfill({status:409, json:{error:'Pladens status er ændret.'}});
  }};
  const {page, confirm, writes, notice} = await openPlates(t, state);
  await confirm.click();
  await page.getByText('Orange printer', {exact:true}).waitFor();
  assert.doesNotMatch(await notice.innerText(), /kunne ikke bekræftes|meldt ryddet/i);
  assert(await confirm.isEnabled());
  assert.deepEqual(writes, [{id:first.id, token:first.token}]);
});

test('a 200 response without a positive receipt is not a confirmation', async t => {
  const state = {plates:[first], onPost(route) {
    state.plates = [first, orange];
    return route.fulfill({json:{ok:false}});
  }};
  const {page, confirm, writes, notice} = await openPlates(t, state);
  await confirm.click();
  await page.getByText('Orange printer', {exact:true}).waitFor();
  assert.doesNotMatch(await notice.innerText(), /meldt ryddet/i);
  assert.match(await notice.innerText(), /ikke|mangler|prøv igen/i);
  assert.deepEqual(writes, [{id:first.id, token:first.token}]);
});

test('malformed or ambiguous waiting rows never authorize a click', async t => {
  const state = {plates:[first]};
  const {page, confirm, poll, writes} = await openPlates(t, state);
  state.plates = [first, next, {...first,id:'other',name:'Ny printer',token:[first.token]}, orange];
  await poll();
  await page.getByText('Orange printer', {exact:true}).waitFor();
  assert.equal(await confirm.isVisible(), false);
  assert.equal(await page.getByRole('button',{name:/Jeg har ryddet/}).count(), 0);
  assert.deepEqual(writes, []);
});

test('disconnecting while a read is in flight retires its actions until a new connection', async t => {
  const state = {plates:[first, orange]};
  const {page, confirm, poll, writes} = await openPlates(t, state);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  state.onGet = async route => {
    started.resolve();
    await release.promise;
    return route.fulfill({json:{plates:[first]}});
  };
  await poll();
  await started.promise;
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    assert.equal(await confirm.isVisible(), false);
    assert.equal(await page.getByRole('link',{name:/Kontrollér printeren/}).isVisible(), false);
  } finally { release.resolve(); }
  delete state.onGet;
  state.plates = [clear];
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText('Pladen er frigivet', {exact:true}).waitFor();
  assert.equal(await confirm.isVisible(), false);
  assert.deepEqual(writes, []);
});

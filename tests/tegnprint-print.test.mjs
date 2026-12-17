import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const source = await readFile(new URL('../apps/tegnprint/web/print.js', import.meta.url));
const {canSubmitPrint, submitPrint} = await import(`data:text/javascript;base64,${source.toString('base64')}`);

const capability = {capabilities: {required: [], optional: ['print-job-v1']}};
const job = {
  stl: new Uint8Array(684).buffer,
  filename: 'Øvebrik.stl',
  requestId: '0b45e6d9-6acd-45da-b963-90147fb681d2',
  activity: 'akvarium',
};

test('standalone print cannot submit to the queue', async t => {
  const fetch = t.mock.method(globalThis, 'fetch');
  assert.equal(canSubmitPrint(), false);
  await assert.rejects(submitPrint(job), {code: 'unavailable'});
  assert.equal(fetch.mock.callCount(), 0);
});

test('the print capability sends the same STL and request ID on a manual retry', async t => {
  globalThis.ElevhubApp = capability;
  t.after(() => { delete globalThis.ElevhubApp; });
  assert.equal(canSubmitPrint(), true);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url, '/api/jobs');
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers['X-Filename'], '%C3%98vebrik.stl');
    assert.equal(request.headers['X-Request-ID'], job.requestId);
    assert.equal(request.headers['X-Tegnprint-Mode'], job.activity);
    assert.equal(request.headers['Content-Type'], 'application/octet-stream');
    assert.equal(request.body, job.stl);
    return new Response(JSON.stringify({queued: true}), {status: 202});
  });
  assert.equal((await submitPrint(job)).state, 'waiting');
  assert.equal((await submitPrint(job)).state, 'waiting');
  assert.equal(fetch.mock.callCount(), 2);
});

test('an empty STL or missing request ID is rejected before upload', async t => {
  globalThis.ElevhubApp = capability;
  t.after(() => { delete globalThis.ElevhubApp; });
  const fetch = t.mock.method(globalThis, 'fetch');
  await assert.rejects(submitPrint({...job, stl: new Blob()}), {code: 'invalid'});
  await assert.rejects(submitPrint({...job, requestId: ''}), {code: 'invalid'});
  await assert.rejects(submitPrint({...job, activity: 'lukket'}), {code: 'invalid'});
  assert.equal(fetch.mock.callCount(), 0);
});

test('received, closed and unconfirmed print submissions remain distinct', async t => {
  globalThis.ElevhubApp = capability;
  t.after(() => { delete globalThis.ElevhubApp; });
  const queueId = '8741bb2d84a341e9a050d1d02da89a65';
  const responses = [
    new Response(JSON.stringify({id: queueId, status: 'queued'}), {status: 201}),
    new Response(JSON.stringify({error: 'Lukket'}), {status: 423}),
    new Response(JSON.stringify({error: 'Optaget'}), {status: 429}),
    new Response('{"id":"ukendt"}', {status: 201}),
    new Response('{"queued":true}', {status: 503}),
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    if (responses.length) return responses.shift();
    throw new TypeError('Offline');
  });
  const receipt = await submitPrint(job);
  assert.equal(receipt.state, 'received');
  assert.equal(receipt.id, queueId);
  for (const code of ['closed', 'rejected', 'unknown', 'unknown', 'unknown']) {
    await assert.rejects(submitPrint(job), {code});
  }
});

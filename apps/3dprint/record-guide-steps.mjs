// Capture the real editor through a local preview with synthetic models and a simulated print queue.
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as hold} from 'node:timers/promises';
import {chromium} from 'playwright';
import {validateSTL} from '../../sdk/web/stl-validation.mjs';
import {export3mf} from './web/model3d/three-mf.js';
import {ARCH_SKETCH, BOWL_PROFILE, FREEHAND_H, GUIDES} from './web/model3d/guides.js';

const [preview, output, ...wanted] = process.argv.slice(2);
const url = new URL(preview);
if (url.hostname !== '127.0.0.1' || url.pathname !== '/model3d.html' || !output) {
  throw Error('Use a loopback /model3d.html preview and a folder for the source frames.');
}
await mkdir(output, {recursive: true});
const browser = await chromium.launch({channel: 'chrome'});
const index = {};
const video = wanted.includes('--video');
const finalOnly = wanted.includes('--final-only');
if (video) wanted.splice(wanted.indexOf('--video'), 1);
if (finalOnly) wanted.splice(wanted.indexOf('--final-only'), 1);

async function record(guide, exercise) {
  if (wanted.length && !wanted.includes(guide)) return;
  const page = await browser.newPage({viewport: {width: 1024, height: 708}, reducedMotion: 'reduce', acceptDownloads: true});
  const capture = video ? await page.context().newCDPSession(page) : null;
  const ready = () => page.waitForFunction(() => !/Klargør|Beregner/.test(document.querySelector('#status').textContent));
  let step = 0, frames;
  let liveFrames = null;
  let capturing = false, submitted;
  capture?.on('Page.screencastFrame', ({data, metadata, sessionId}) => {
    if (liveFrames && metadata.timestamp) liveFrames.push({data, time: metadata.timestamp});
    capture.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
  });
  const showCursor = (x, y) => page.evaluate(({x, y}) => {
    let cursor = document.getElementById('recorded-guide-cursor');
    if (!cursor) {
      cursor = document.createElement('span');
      cursor.id = 'recorded-guide-cursor';
      cursor.setAttribute('aria-hidden', 'true');
      Object.assign(cursor.style, {position: 'fixed', pointerEvents: 'none', zIndex: '2147483000',
        width: '32px', height: '32px', borderRadius: '50%', border: '3px solid #99500e',
        background: '#ffcb592e', boxShadow: '0 0 0 2px white', transform: 'translate(-50%, -50%)'});
    }
    // A native dialog paints in the top layer. Keep the indication on the same surface.
    (document.querySelector('dialog[open]') || document.body).append(cursor);
    Object.assign(cursor.style, {left: x + 'px', top: y + 'px'});
  }, {x, y});
  const clearCursor = () => page.evaluate(() => document.getElementById('recorded-guide-cursor')?.remove());
  async function frame(duration) {
    if (!capturing) return;
    if (video) { await hold(duration); return; }
    const name = `${guide}-${step}-${frames.length}.png`;
    await page.screenshot({path: path.join(output, name), animations: 'disabled', caret: 'initial'});
    frames.push({name, duration});
  }
  async function mark(locator) {
    if (!capturing) return;
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    await showCursor(box.x + box.width / 2, box.y + box.height / 2);
    await frame(video ? 1250 : 950);
  }
  async function click(selector, settle = true) {
    const locator = page.locator(selector);
    await mark(locator);
    await locator.click();
    await clearCursor();
    if (settle) await ready();
  }
  function sketchTarget(x, height) {
    return page.locator('#revolve-board').evaluate((board, [x, y]) => {
      const {x: screenX, y: screenY} = new DOMPoint(x, 70 - y).matrixTransform(board.getScreenCTM());
      return {x: screenX, y: screenY};
    }, [x, height]);
  }
  async function sketchPoint(x, height) {
    const point = await sketchTarget(x, height);
    await page.mouse.move(point.x, point.y);
    if (capturing) {
      await showCursor(point.x, point.y);
      await frame(1000);
    }
    await page.mouse.click(point.x, point.y);
    await clearCursor();
    await frame(340);
  }
  async function sketchStroke(from, to) {
    const start = await sketchTarget(...from);
    const end = await sketchTarget(...to);
    await page.mouse.move(start.x, start.y);
    if (capturing) {
      await showCursor(start.x, start.y);
      await frame(540);
    }
    await page.mouse.down();
    for (let step = 1; step <= 16; step++) {
      const x = start.x + (end.x - start.x) * step / 16;
      const y = start.y + (end.y - start.y) * step / 16;
      await page.mouse.move(x, y);
      if (video && capturing) {
        await showCursor(x, y);
        await hold(28);
      }
    }
    await page.mouse.up();
    await clearCursor();
    await frame(450);
  }
  async function type(selector, value, submit = true) {
    const locator = page.locator(selector);
    await mark(locator);
    if (video && capturing) {
      await locator.fill('');
      await locator.pressSequentially(String(value), {delay: 145});
    } else await locator.fill(String(value));
    await frame(780);
    await clearCursor();
    if (submit) {
      await locator.press('Enter');
      await ready();
    }
  }
  async function clip(action) {
    step++;
    if (finalOnly && guide !== 'print' && step !== GUIDES.find(item => item.id === guide).steps.length) return action();
    capturing = true;
    frames = [];
    if (capture) {
      const start = await page.screenshot({animations: 'disabled', caret: 'initial'});
      liveFrames = [{data: start.toString('base64'), time: Date.now() / 1000}];
      await capture.send('Page.startScreencast', {format: 'png'});
      await hold(450);
    }
    await action();
    await frame(video ? 1750 : 1250);
    if (capture) {
      await capture.send('Page.stopScreencast');
      const end = Date.now() / 1000;
      const captured = liveFrames;
      liveFrames = null;
      if (captured.length < 3) throw new Error(`Missing video frames for ${guide} step ${step}`);
      for (let i = 0; i < captured.length; i++) {
        const {data, time} = captured[i];
        const duration = Math.max(1, Math.round(1000 * ((captured[i + 1]?.time ?? end) - time)));
        const name = `${guide}-${step}-${i}.png`;
        await writeFile(path.join(output, name), Buffer.from(data, 'base64'));
        frames.push({name, duration});
      }
    }
    index[`${guide}-${step}`] = frames;
    capturing = false;
  }
  const add = kind => click(`[data-add="${kind}"]:not([data-mode]):not([data-sides])`);
  const hole = () => click('[data-add="cylinder"][data-mode="hole"]');
  const size = (axis, value) => type(`[data-size="${axis}"]`, value);
  const angle = async name => {
    await click('#camera-more > summary');
    await click(`[data-camera="${name}"]`);
  };
  const cut = () => click('#cut-holes');
  const stack = async () => {
    await click('#select-all');
    await click('#center');
  };
  async function attachCone(direction, expected) {
    await angle(direction);
    await click('[data-camera=fit]');
    await page.locator('#show-parts').click();
    await page.locator('#object-list button').nth(2).click();
    await page.locator('#show-forms').click();
    await page.locator('.handle.corner .knob').first().waitFor({state: 'visible'});
    const aim = await page.evaluate(() => {
      function middle(node) {
        const {x, y, width, height} = node.getBoundingClientRect();
        return {x: x + width / 2, y: y + height / 2};
      }
      const plane = [...document.querySelectorAll('.handle.corner .knob')].map(middle);
      const bottom = plane.reduce(({x, y}, corner) => ({x: x + corner.x / plane.length, y: y + corner.y / plane.length}), {x: 0, y: 0});
      const top = [...document.querySelectorAll('.handle.resize:not(.corner) .knob')].at(-1);
      if (!top.getBoundingClientRect().width) return bottom;
      const tip = middle(top);
      return {x: (bottom.x + tip.x) / 2, y: (bottom.y + tip.y) / 2};
    });
    const cone = page.locator('[data-add=cone]'), workspace = page.locator('#workspace');
    await mark(cone);
    if (video && capturing) {
      const box = await cone.boundingBox();
      const from = {x: box.x + box.width / 2, y: box.y + box.height / 2};
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let segment = 1; segment <= 24; segment++) {
        const x = from.x + (aim.x - from.x) * segment / 24;
        const y = from.y + (aim.y - from.y) * segment / 24;
        await page.mouse.move(x, y);
        await showCursor(x, y);
        await hold(25);
      }
      await page.mouse.up();
    } else {
      const box = await workspace.boundingBox();
      await cone.dragTo(workspace, {targetPosition: {x: aim.x - box.x, y: aim.y - box.y}});
    }
    await showCursor(aim.x, aim.y);
    await page.locator('#status').getByText(expected).waitFor();
    await frame(700);
    await clearCursor();
  }
  async function stl(name) {
    const download = page.waitForEvent('download');
    await click('#download', false);
    if (name) await type('#model-name', name);
    const file = await download;
    const {size, triangles} = validateSTL(await readFile(await file.path()));
    console.log(JSON.stringify({guide, file: file.suggestedFilename(), size, triangles}));
    return size;
  }
  async function sendToQueue(name) {
    await click('#send-print', false);
    if (await page.locator('#name-dialog').isVisible()) {
      assert(name, 'A synthetic model name is required');
      await type('#model-name', name, false);
      await click('#name-submit', false);
    }
    const colour = page.locator('#print-colour-options label').filter({hasText: 'Blå'});
    await colour.waitFor();
    await mark(colour.locator('input'));
    await colour.click();
    await clearCursor();
    await click('#print-yes', false);
    await page.locator('#print-title').getByText('Din model er modtaget', {exact: true}).waitFor();
    assert.equal(submitted?.colour, '#3678DC');
    console.log(JSON.stringify({guide, submitted}));
    return submitted;
  }
  try {
    // Both endpoints are fulfilled in this browser. No recording reaches a printer or a real queue.
    await page.route('**/api/print/colours', route => route.fulfill({json: {colours: [{hex: '#3678DC', name: 'Blå'}]}}));
    await page.route('**/api/jobs', route => {
      if (route.request().method() !== 'POST') return route.abort();
      const request = route.request();
      const {size} = validateSTL(request.postDataBuffer());
      submitted = {name: decodeURIComponent(request.headers()['x-filename']), colour: request.headers()['x-colour'], size};
      return route.fulfill({status: 201, json: {id: 'demo1234567890123456789012345678', status: 'queued'}});
    });
    await page.route('**/api/school-appearance', route => route.fulfill({json: {theme: 'red', school_name: 'Makerværkstedet'}}));
    await page.goto(url.href);
    if (await page.evaluate(() => Boolean(window.ElevhubApp || document.getElementById('elevhub')))) {
      const project = page.locator('#elevhub-project-dialog');
      await project.waitFor({state: 'visible'});
      await project.locator('#project-classroom').fill('Demo');
      await project.locator('#project-student').fill('Elev');
      await project.locator('#project-title').fill('Øvelse');
      await project.locator('#project-start-confirm').click();
      await project.waitFor({state: 'hidden'});
    }
    await ready();
    await page.mouse.move(2, 2);
    await exercise({page, clip, click, type, sketchPoint, sketchStroke, add, hole, size, angle, cut, stl, stack, attachCone, sendToQueue});
  } finally { await page.close(); }
}

async function recordSketch(guide, dimensions, draw) {
  await record(guide, async ({page, clip, click, sketchPoint, sketchStroke, sendToQueue}) => {
    const exercise = GUIDES.find(item => item.id === guide);
    await click('#empty-ideas');
    await click(`[data-guide="${guide}"]`);
    await page.mouse.move(2, 2);
    await clip(async () => {
      await draw({click, sketchPoint, sketchStroke});
      await page.locator('#revolve-preview').getByText(`${dimensions.join(' × ')} mm`, {exact: true}).waitFor();
      await click('#revolve-place');
      await page.mouse.move(2, 2);
    });
    if (exercise.steps[0].done) await page.locator('#guide.done').waitFor();
    await click('#guide-next');
    await page.mouse.move(2, 2);
    await clip(async () => {
      const submitted = await sendToQueue(exercise.title);
      assert.deepEqual(submitted.size, dimensions);
    });
  });
}

try {
  await recordSketch('drej-skaal', [60, 60, 20], async ({click, sketchPoint}) => {
    await click('#revolve-open');
    for (const point of BOWL_PROFILE) await sketchPoint(...point);
  });
  await recordSketch('bue-skilt', [40, 40, ARCH_SKETCH.height], async ({click, sketchPoint}) => {
    await click('#draw-shape-open');
    for (const {point, bend} of ARCH_SKETCH.vertices) {
      if (bend) {
        await click('#revolve-tool-arc');
        await sketchPoint(...bend);
      }
      await sketchPoint(...point);
    }
  });
  await recordSketch('frihaand-h', [27, 33, FREEHAND_H.height], async ({click, sketchPoint, sketchStroke}) => {
    await click('#draw-shape-open');
    await click('#revolve-tool-freehand');
    await click('#revolve-style-stroke');
    for (const trace of FREEHAND_H.traces) await sketchStroke(...trace);
    await sketchStroke([10, 55], [54, 55]);
    await click('#revolve-freehand-select');
    await sketchPoint(32, 55);
    await click('#revolve-freehand-remove');
  });
  await record('terning', async ({clip, add, hole, type, angle, cut, sendToQueue}) => {
    await clip(() => add('box'));
    await clip(hole);
    await clip(() => type('#diameter', 8));
    await clip(() => angle('top'));
    await clip(cut);
    await clip(() => sendToQueue('Terning'));
  });
  await record('navneskilt', async ({page, clip, click, type, add, size, hole, cut, sendToQueue}) => {
    await clip(() => add('box'));
    await clip(() => size(0, 70));
    await clip(() => size(1, 26));
    await clip(() => size(2, 4));
    await clip(() => add('text'));
    await clip(async () => {
      await type('#text-value', 'Alexandrine');
      if (await page.locator('#fit-text').isVisible()) await click('#fit-text');
    });
    await clip(hole);
    await clip(() => type('#diameter', 6));
    await clip(() => click('#badge-hole-panel button:first-child'));
    await clip(cut);
    await clip(() => sendToQueue());
  });
  await record('snemand', async ({page, clip, click, add, size, stack, attachCone, sendToQueue}) => {
    async function showShapeFromSide() {
      await page.locator('[data-camera=home]').click();
      await page.locator('[data-camera=fit]').click();
    }
    await clip(async () => { await add('sphere'); await size(0, 30); });
    await clip(() => add('sphere'));
    await clip(async () => { await add('sphere'); await size(0, 14); });
    await clip(stack);
    await clip(() => click('#color-row [aria-label="Hvid"]'));
    await clip(async () => {
      await attachCone('front', 'Kegle er sat på siden af Kugle 3.');
      await showShapeFromSide();
    });
    await clip(async () => {
      await attachCone('top', 'Kegle er sat oven på Kugle 3.');
      await click('#color-row [aria-label="Sort"]');
      await showShapeFromSide();
    });
    await clip(() => sendToQueue('Snemand'));
  });
  await record('spillebrik', async ({clip, click, add, size, stack, sendToQueue}) => {
    await clip(() => add('cylinder'));
    await clip(() => size(2, 5));
    await clip(async () => { await add('cone'); await size(0, 16); });
    await clip(async () => { await add('sphere'); await size(0, 12); });
    await clip(stack);
    await clip(() => click('#color-row [aria-label="Grøn"]'));
    await clip(() => sendToQueue('Spillebrik'));
  });
  if (video) await record('print', async ({page, clip, click, type, add, size, angle, stl}) => {
    const warning = page.locator('#print-issues');
    await add('box');
    await stl('printproeve');
    await size(0, 40);
    await click('#position-details > summary');
    await type('[data-position="0"]', 80);
    await click('#position-details > summary');
    await angle('top');
    await page.locator('[data-camera=out]').click({clickCount: 2});
    await clip(async () => {
      await click('#send-print', false);
      await warning.getByText('Modellen går ud over kanten af pladen.', {exact: true}).waitFor();
      await click('#print-issues button:has-text("Flyt modellen ind på pladen")');
      await page.locator('#status').getByText('Modellen er flyttet ind på pladen.').waitFor();
      await page.locator('[data-camera=home]').click();
    });
    assert.deepEqual(await stl(), [40, 20, 20]);
    await click('#delete');
    const positions = Float32Array.of(0, 0, 0, 200, 0, 0, 0, 35, 0, 0, 0, 20);
    const indices = Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3);
    const model = Buffer.from(export3mf([{positions, indices, name: 'Figur'}]));
    await page.locator('[id="3mf-file"]').setInputFiles({name: 'figur.3mf', mimeType: 'model/3mf', buffer: model});
    await page.waitForFunction(() => document.querySelector('[data-size="0"]').value === '200');
    await page.locator('#download').click();
    await page.locator('#model-name').fill('figur');
    await page.locator('#name-submit').click();
    await page.locator('#print-actions .primary').click();
    await angle('top');
    await clip(async () => {
      await click('#send-print', false);
      await warning.getByText(/Modellen er 200 × 35 mm/).waitFor();
      await click('#print-issues button:has-text("Gå til målene")');
      await size(0, 160);
    });
    assert.deepEqual(await stl(), [160, 35, 20]);
  });
  await writeFile(path.join(output, 'index.json'), JSON.stringify(index));
} finally { await browser.close(); }

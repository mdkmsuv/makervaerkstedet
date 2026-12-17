import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import AxeBuilder from '@axe-core/playwright';
import {chromium} from 'playwright';

const web = fileURLToPath(new URL('../apps/tegnprint/web/', import.meta.url));
const shared = fileURLToPath(new URL('../system/web/', import.meta.url));
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm'};
const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; style-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'";
let server, browser, url, standaloneUrl;

test.before(async () => {
  server = http.createServer(async (request, response) => {
    const route = new URL(request.url, 'http://localhost').pathname;
    const file = path.resolve(web, '.' + (route === '/' ? '/index.html' : route));
    if (request.method !== 'GET' || !file.startsWith(path.resolve(web) + path.sep)) return response.writeHead(403).end();
    try {
      const body = await readFile(file);
      response.writeHead(200, {'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': csp}).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}/`;
  standaloneUrl = `${url}?standalone=1`;
  browser = await chromium.launch({headless: true, channel: 'chrome', ignoreDefaultArgs: ['--disable-back-forward-cache']});
});

test.after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function sheetPoint(page, x, y) {
  await page.locator('.studio').waitFor();
  return page.locator('#drawing').evaluate((node, [x, y]) => {
    const point = new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
    return {x: point.x, y: point.y};
  }, [x, y]);
}

async function mark(page, x, y) {
  const point = await sheetPoint(page, x, y);
  await page.mouse.click(point.x, point.y);
}

async function trace(page, points) {
  const [start, ...tail] = await Promise.all(points.map(([x, y]) => sheetPoint(page, x, y)));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (const point of tail) await page.mouse.move(point.x, point.y, {steps: 6});
  await page.mouse.up();
}

async function waitForPrint(page) {
  await page.waitForFunction(() => !document.querySelector('#print').disabled);
}

async function managedApp(page, policy, {school = false, queue = false, hosted = true} = {}) {
  if (hosted) await page.addInitScript(queueAvailable => { window.ElevhubApp = {id: 'tegnprint', capabilities: {required: queueAvailable ? ['print-job-v1'] : []}}; }, queue);
  await page.route('**/api/tegnprint/tilstand', async route => route.fulfill({status: policy.status ?? 200, json: {mode: policy.mode}}));
  if (!school) return;
  await page.route(url, async route => {
    const html = await readFile(path.join(web, 'index.html'), 'utf8');
    await route.fulfill({contentType: mime['.html'], headers: {'Content-Security-Policy': csp}, body:
      html.replace('</head>', '<link rel="stylesheet" href="/school-theme.css"><script src="/school-theme.js" defer></script></head>')});
  });
  for (const file of ['school-theme.js', 'school-theme.css']) {
    await page.route(`**/${file}`, route => route.fulfill({path: path.join(shared, file), contentType: mime[path.extname(file)]}));
  }
  await page.route('**/api/school-appearance', route => route.fulfill({json: {theme: 'yellow', school_name: 'Øveskolen',
    brand: '#55408a', brand_dark: '#382659', style: {website_css: '/school-appearance/website.css', logo: '/school-appearance/logo'}}}));
  await page.route('**/school-appearance/website.css', route => route.fulfill({contentType: 'text/css',
    body: '@font-face{font-family:SchoolProfile;src:url("/school-appearance/font.ttf") format("truetype");font-display:swap}' +
      'body,body:not(.picker),button,input,select,textarea{font-family:SchoolProfile,sans-serif}'}));
  await page.route('**/school-appearance/font.ttf', route => route.fulfill({contentType: 'font/ttf',
    path: path.join(shared, 'assets', 'metrophobic-latin.ttf')}));
  await page.route('**/school-appearance/logo', route => route.fulfill({contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="32"><rect width="50" height="32" rx="5" fill="#55408a"/></svg>'}));
}

async function downloadSTL(page) {
  await waitForPrint(page);
  await page.getByRole('button', {name: 'Print', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Hent din tegning'});
  await dialog.waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', {name: 'Hent printfil'}).click()]);
  const file = await readFile(await download.path());
  const count = file.readUInt32LE(80);
  assert.ok(count > 4);
  assert.equal(file.length, 84 + count * 50);
  assert.equal(download.suggestedFilename(), 'min-tegning.stl');
  await dialog.waitFor({state: 'hidden'});
  return file;
}

async function readSTL(page, {diameter = false} = {}) {
  const file = await downloadSTL(page);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const planarVertices = new Map();
  for (let offset = 84; offset < file.length; offset += 50) {
    for (let vertex = 0; vertex < 3; vertex++) {
      const point = [0, 1, 2].map(axis => file.readFloatLE(offset + 12 + vertex * 12 + axis * 4));
      for (const [axis, value] of point.entries()) {
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
      if (diameter) planarVertices.set(`${point[0]}:${point[1]}`, point);
    }
  }
  const measurements = max.map((value, axis) => value - min[axis]);
  if (diameter) {
    const vertices = [...planarVertices.values()];
    let farthest = 0;
    for (const [i, [x, y]] of vertices.entries()) {
      for (let j = i + 1; j < vertices.length; j++) farthest = Math.max(farthest, Math.hypot(x - vertices[j][0], y - vertices[j][1]));
    }
    measurements.push(farthest);
  }
  return measurements;
}

function closeTo(actual, expected, margin = 0.3) {
  assert.ok(Math.abs(actual - expected) < margin, `Expected ${actual} to be within ${margin} mm of ${expected}`);
}

test('a drawing opens blank, saves in the same tab and only returns by explicit choice', async () => {
  const context = await browser.newContext({viewport: {width: 1280, height: 720}});
  const page = await context.newPage();
  try {
    await page.goto(standaloneUrl);
    await page.getByRole('heading', {name: 'Tegn og print'}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Fortryd'}).isDisabled(), true);
    await trace(page, [[80, 75], [140, 40], [205, 75], [160, 145], [80, 75]]);
    await waitForPrint(page);
    assert.equal(await page.locator('.working-fill').count(), 1);
    await page.reload();
    assert.equal(await page.getByRole('button', {name: 'Print'}).isDisabled(), true);
    await page.getByRole('button', {name: 'Fortsæt tegning'}).click();
    await waitForPrint(page);
    const [nextTab] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => { window.open(location.href); })]);
    await nextTab.getByRole('heading', {name: 'Tegn og print'}).waitFor();
    assert.equal(await nextTab.getByRole('button', {name: 'Fortsæt tegning'}).isVisible(), false);
    await nextTab.reload();
    assert.equal(await nextTab.getByRole('button', {name: 'Fortsæt tegning'}).isVisible(), false);
    await nextTab.close();
    await page.getByRole('button', {name: 'Ny tegning'}).click();
    await page.getByRole('dialog', {name: 'Ny tegning?'}).getByRole('button', {name: 'Tegn videre'}).click();
    assert.equal(await page.getByRole('button', {name: 'Print'}).isEnabled(), true);
    await page.getByRole('button', {name: 'Ny tegning'}).click();
    await page.getByRole('button', {name: 'Ja, nyt papir'}).click();
    await page.waitForFunction(() => document.querySelector('#print').disabled);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    await waitForPrint(page);
  } finally {
    await context.close();
  }
});

test('a freehand silhouette fills when the mouse returns within 16 screen pixels of its start', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  try {
    await page.goto(standaloneUrl);
    const [start, end] = await Promise.all([sheetPoint(page, 60, 60), sheetPoint(page, 62, 66)]);
    const gap = Math.hypot(end.x - start.x, end.y - start.y);
    assert.ok(gap > 12 && gap < 16);
    await trace(page, [[60, 60], [185, 60], [185, 147], [60, 147], [62, 66]]);
    assert.equal(await page.locator('#working .working-fill').count(), 1);
    assert.equal(await page.locator('#working .working-line').count(), 0);
    await waitForPrint(page);
    assert.equal(await page.locator('#preview').getAttribute('aria-hidden'), 'false');
    const {euler, topArea} = stlSurface(await downloadSTL(page));
    assert.equal(euler, 2);
    assert.ok(topArea > 2100);
    await page.reload();
    await page.getByRole('button', {name: 'Fortsæt tegning'}).click();
    assert.equal(await page.locator('#working .working-fill').count(), 1);
  } finally { await page.close(); }
});

test('a pen stroke can close 18 screen pixels from its start', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.goto(standaloneUrl);
    const [start, ...tail] = await Promise.all([[60, 60], [185, 60], [185, 147], [60, 147], [60, 68.5]].map(([x, y]) => sheetPoint(page, x, y)));
    const end = tail.at(-1);
    assert.ok(Math.abs(Math.hypot(end.x - start.x, end.y - start.y) - 18) < 1);
    await page.evaluate(() => document.addEventListener('pointerup', event => { document.documentElement.dataset.testPointer = event.pointerType; }, {once: true}));
    const pen = (type, point, buttons) => cdp.send('Input.dispatchMouseEvent', {type, ...point, pointerType: 'pen', button: 'left', buttons, clickCount: 1});
    await pen('mousePressed', start, 1);
    for (const point of tail) await pen('mouseMoved', point, 1);
    await pen('mouseReleased', end, 0);
    assert.equal(await page.locator('html').getAttribute('data-test-pointer'), 'pen');
    assert.equal(await page.locator('#working .working-fill').count(), 1);
  } finally { await page.close(); }
});

test('a touch stroke can close near its start at a narrower viewport', async () => {
  const page = await browser.newPage({viewport: {width: 530, height: 800}, hasTouch: true});
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.goto(standaloneUrl);
    const [start, ...tail] = await Promise.all([[50, 60], [170, 60], [170, 150], [50, 150], [60, 63]].map(([x,y]) => sheetPoint(page, x, y)));
    assert.ok(Math.hypot(tail.at(-1).x - start.x, tail.at(-1).y - start.y) > 12);
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [start]});
    for (const point of tail) await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [point]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    assert.equal(await page.locator('#working .working-fill').count(), 1);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await page.locator('#working path').count(), 0);
  } finally { await page.close(); }
});

test('freehand dots, retraced curves, nearly straight loops and open strokes remain strokes', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  try {
    await page.goto(standaloneUrl);
    await mark(page, 41, 40);
    await trace(page, [[80, 70], [100, 55], [130, 60], [100, 55], [80, 70]]);
    await trace(page, [[144, 80], [230, 80], [231, 81], [144, 80]]);
    await trace(page, [[85, 183], [130, 140], [182, 180]]);
    await trace(page, [[190, 145], [263, 129], [280, 184], [195, 186], [191, 154.2]]);
    assert.equal(await page.locator('#working .working-fill').count(), 0);
    assert.equal(await page.locator('#working .working-line').count(), 5);
  } finally { await page.close(); }
});

function stlSurface(file) {
  const faces = file.readUInt32LE(80);
  const vertices = new Set(), edges = new Map();
  let topArea = 0;
  for (let offset = 84; offset < file.length; offset += 50) {
    const points = [0, 1, 2].map(vertex => [0, 1, 2].map(axis => file.readFloatLE(offset + 12 + vertex * 12 + axis * 4)));
    const keys = points.map(point => point.join(','));
    for (const [index, point] of keys.entries()) {
      vertices.add(point);
      const edge = [point, keys[(index + 1) % 3]].sort().join('/');
      edges.set(edge, (edges.get(edge) ?? 0) + 1);
    }
    const [[ax, ay, za], [bx, by, zb], [cx, cy, zc]] = points;
    if (za > 0 && za === zb && za === zc) topArea += Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
  }
  assert.ok([...edges.values()].every(visits => visits === 2));
  return {euler: vertices.size - edges.size + faces, topArea};
}

const fishOutline = [[62, 101], [37, 68], [37, 147], [65, 122], [122, 158], [181, 148],
  [237, 109], [181, 68], [149, 65], [129, 41], [113, 67], [65, 99]];

test('a mouse click or touch tap in Hole makes a round printable eye at that point', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true, hasTouch: true});
  const hole = page.getByRole('button', {name: 'Hul', exact: true});
  const cutouts = page.locator('#cutout-shapes path');
  const undo = page.getByRole('button', {name: 'Fortryd'});
  const cdp = await page.context().newCDPSession(page);
  try {
    await managedApp(page, {mode: 'akvarium'}, {school: true});
    await page.goto(url);
    await trace(page, fishOutline);
    await hole.click();
    assert.match(await page.locator('#hole-instruction').textContent(), /tryk.*rundt hul/i);
    await mark(page, 190, 108);
    const click = await cutouts.evaluate(node => {
      const {x, y, width, height} = node.getBBox();
      return {x: x + width / 2, y: y + height / 2, width, height};
    });
    closeTo(click.x, 190, .5);
    closeTo(click.y, 108, .5);
    closeTo(click.width, click.height);
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await waitForPrint(page);
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-akvarium-rundt-oeje-1280.png')});
    }
    assert.equal(stlSurface(await downloadSTL(page)).euler, -2);
    await undo.click();
    assert.equal(await cutouts.count(), 0);
    const tap = await sheetPoint(page, 174, 97);
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [tap]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: tap.x + 8, y: tap.y}]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    assert.equal(await cutouts.count(), 1);
    closeTo(await cutouts.evaluate(node => {
      const {x, width} = node.getBBox();
      return x + width / 2;
    }), 174, .5);
    assert.equal(stlSurface(await downloadSTL(page)).euler, -2);
    await mark(page, 264, 79);
    assert.match(await page.locator('#notice').textContent(), /Tryk et sted med plads til hele hullet/);
    assert.equal(await cutouts.count(), 1);
  } finally { await page.close(); }
});

function eyeArc(degrees, [rx, ry] = [14, 12]) {
  return Array.from({length: 13}, (_, index) => {
    const angle = degrees * index * Math.PI / 2160;
    return [186 + rx * Math.cos(angle), 108 + ry * Math.sin(angle)];
  });
}

test('a hand-drawn aquarium eye closes across a small gap and prints with the hanging hole', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true, hasTouch: true});
  const cutouts = page.locator('#cutout-shapes path');
  const undo = page.getByRole('button', {name: 'Fortryd'});
  const cdp = await page.context().newCDPSession(page);
  try {
    await managedApp(page, {mode: 'akvarium'}, {school: true});
    await page.goto(url);
    await trace(page, fishOutline);
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    for (const degrees of [280, -255]) {
      const [start, ...tail] = await Promise.all(eyeArc(degrees).map(([x, y]) => sheetPoint(page, x, y)));
      const end = tail.at(-1);
      const touch = degrees < 0;
      assert.ok(Math.hypot(start.x - end.x, start.y - end.y) > (touch ? 28 : 22));
      if (touch) {
        await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [start]});
        for (const point of tail) await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [point]});
        // Give Chromium a last position within the same pixel of the arc to
        // flush its coalesced touch samples before checking the live preview.
        await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: end.x + 1, y: end.y}]});
      } else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        for (const point of tail) await page.mouse.move(point.x, point.y, {steps: 4});
      }
      assert.equal(await cutouts.count(), 0, 'the preview leaves the paper untouched');
      await page.locator('#cutout-trace .cutout-closure:not(.cutout-halo)').waitFor({state: 'visible'});
      if (process.env.TEGNPRINT_HOLE_REVIEW && degrees === 280) {
        await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-akvarium-frihaandshul-foer-slip-1280.png')});
      }
      if (touch) await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
      else await page.mouse.up();
      assert.equal(await cutouts.count(), 1, `the ${360 - Math.abs(degrees)}° gap closes`);
      assert.equal(await page.locator('#cutout-trace .cutout-closure').count(), 0);
      assert.equal(stlSurface(await downloadSTL(page)).euler, -2, 'both openings go through');
      if (process.env.TEGNPRINT_HOLE_REVIEW && degrees === 280) {
        await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-akvarium-frihaandshul-efter-slip-1280.png')});
      }
      await undo.click();
      assert.equal(await cutouts.count(), 0);
      await waitForPrint(page);
    }
    await trace(page, eyeArc(180));
    assert.equal(await cutouts.count(), 0, 'a half loop is still an open stroke');
    const narrowV = [[155, 98], [162, 130], [169, 98]];
    const [first, last] = await Promise.all([narrowV[0], narrowV.at(-1)].map(([x, y]) => sheetPoint(page, x, y)));
    assert.ok(last.x - first.x > 22, 'the V does not enter the existing near-start snap');
    await trace(page, narrowV);
    assert.equal(await cutouts.count(), 0, 'a narrow V stays open even though its endpoints are close');
  } finally { await page.close(); }
});

test('a small freehand eye grows around its center to print at the shortest fish length', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const cutouts = page.locator('#cutout-shapes path');
  try {
    await managedApp(page, {mode: 'akvarium'}, {school: true});
    await page.goto(url);
    await trace(page, fishOutline);
    await page.getByRole('button', {name: 'Gør fisken 1 cm længere'}).click();
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await trace(page, eyeArc(353, [7, 5]));
    assert.equal(await cutouts.count(), 1, 'a small but otherwise valid oval becomes an opening');
    const eye = await cutouts.evaluate(node => {
      const {x, y, width, height} = node.getBBox();
      return {x: x + width / 2, y: y + height / 2, width, height};
    });
    closeTo(eye.x, 186, 1.25);
    closeTo(eye.y, 108, 1.25);
    assert.ok(eye.width > 14 && eye.height > 10);
    closeTo(eye.width / eye.height, 1.4, .18);
    await page.getByRole('button', {name: 'Gør fisken 1 cm kortere'}).click();
    assert.equal(stlSurface(await downloadSTL(page)).euler, -2);
  } finally { await page.close(); }
});

test('a real freehand return closes after a short overlap and keeps the live pen edge', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const paths = page.locator('#working path');
  const body = [[72, 65], [214, 65], [214, 156], [72, 156], [72, 65], [84, 65]];
  try {
    await page.goto(standaloneUrl);
    const [start, ...tail] = await Promise.all(body.map(([x, y]) => sheetPoint(page, x, y)));
    assert.ok(tail.at(-1).x - start.x > 16);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const point of tail) await page.mouse.move(point.x, point.y, {steps: 6});
    const liveEdge = await paths.evaluate(node => {
      const style = getComputedStyle(node);
      return {color: style.stroke, width: style.strokeWidth, join: style.strokeLinejoin};
    });
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-fri-pen-foer-slip-1280.png')});
    }
    await page.mouse.up();
    const finished = await paths.evaluate(node => {
      const style = getComputedStyle(node);
      return {color: style.stroke, width: style.strokeWidth, join: style.strokeLinejoin, fill: style.fill};
    });
    assert.equal(await paths.getAttribute('class'), 'working-fill ink-edge');
    assert.deepEqual(finished, {...liveEdge, fill: liveEdge.color});
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await waitForPrint(page);
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-fri-pen-efter-slip-1280.png')});
    }
    const [width] = await readSTL(page);
    closeTo(width, (142 + 3) * .45, .25);
  } finally { await page.close(); }
});

test('the Hole tool snaps a near return but rejects an open or nearly flat stroke', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const cutouts = page.locator('#cutout-shapes path');
  try {
    await page.goto(standaloneUrl);
    await trace(page, [[72, 66], [248, 66], [248, 157], [72, 157], [72, 66]]);
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    const loop = [[115, 91], [146, 91], [146, 126], [115, 126], [115, 100]];
    const [start, ...tail] = await Promise.all(loop.map(([x, y]) => sheetPoint(page, x, y)));
    const gap = tail.at(-1).y - start.y;
    assert.ok(gap > 16 && gap < 22);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.locator('#cutout-trace .cutout-start').waitFor();
    for (const point of tail) await page.mouse.move(point.x, point.y, {steps: 6});
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-fri-hul-paa-vej-1280.png')});
    }
    await page.mouse.up();
    assert.equal(await cutouts.count(), 1);
    assert.equal(await page.locator('#cutout-trace .cutout-start').count(), 0);
    await trace(page, [[170, 91], [210, 91], [211, 92], [170, 91]]);
    assert.equal(await cutouts.count(), 1);
    await trace(page, [[173, 97], [208, 97], [208, 129], [173, 129]]);
    assert.equal(await cutouts.count(), 1);
    assert.match(await page.locator('#notice').textContent(), /Tegn lidt længere rundt om hullet/);
  } finally { await page.close(); }
});

test('ink painted over a hole updates the visible cutout and its STL through Undo and Erase', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const cutouts = page.locator('#cutout-shapes path');
  const undo = page.getByRole('button', {name: 'Fortryd'});
  const covered = () => cutouts.evaluate(node => [143, 173].map(x => node.isPointInFill(new DOMPoint(x, 108))));
  try {
    await page.goto(standaloneUrl);
    await trace(page, [[62, 50], [252, 50], [252, 167], [62, 167], [62, 50]]);
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await trace(page, [[130, 76], [191, 76], [191, 136], [130, 136], [130, 76]]);
    assert.deepEqual(await covered(), [true, true]);
    const initial = stlSurface(await downloadSTL(page));
    assert.equal(initial.euler, 0);
    await page.getByRole('button', {name: 'Tegn', exact: true}).click();
    await trace(page, [[109, 68], [156, 68], [156, 145], [109, 145], [109, 68]]);
    assert.deepEqual(await covered(), [false, true]);
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await waitForPrint(page);
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-fri-hul-delvist-udfyldt-1280.png')});
    }
    const partial = stlSurface(await downloadSTL(page));
    assert.equal(partial.euler, 0);
    assert.ok(partial.topArea > initial.topArea);
    await trace(page, [[121, 67], [200, 67], [200, 145], [121, 145], [121, 67]]);
    assert.equal(await cutouts.count(), 0);
    assert.equal(stlSurface(await downloadSTL(page)).euler, 2);
    await undo.click();
    assert.deepEqual(await covered(), [false, true]);
    await page.getByRole('button', {name: 'Slet', exact: true}).click();
    await mark(page, 143, 108);
    assert.deepEqual(await covered(), [true, true], 'the visible ink, rather than the hole, was erased');
    closeTo(stlSurface(await downloadSTL(page)).topArea, initial.topArea);
    await undo.click();
    await mark(page, 173, 108);
    assert.equal(await cutouts.count(), 0, 'the remaining visible hole can be erased');
  } finally { await page.close(); }
});

test('an open stroke joins the fish edge and fills the enclosed fin while preserving its eye', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const joined = page.locator('#working .joined-fill');
  const cutouts = page.locator('#cutout-shapes path');
  try {
    await managedApp(page, {mode: 'akvarium'}, {school: true});
    await page.goto(url);
    await trace(page, fishOutline);
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await mark(page, 190, 108);
    const before = stlSurface(await downloadSTL(page));
    assert.equal(before.euler, -2);
    await page.getByRole('button', {name: 'Tegn', exact: true}).click();
    const fin = [[145, 152], [157, 185], [183, 172], [202, 132]];
    await trace(page, [[145, 152], [157, 185], [183, 172]]);
    assert.equal(await joined.count(), 0, 'one attached end keeps the line open');
    await page.getByRole('button', {name: 'Fortryd'}).click();
    await trace(page, fin);
    assert.equal(await joined.count(), 1);
    assert.equal(await joined.evaluate(node => node.isPointInFill(new DOMPoint(166, 162))), true);
    assert.equal(await cutouts.count(), 1);
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await waitForPrint(page);
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-akvarium-finne-1280.png')});
    }
    const after = stlSurface(await downloadSTL(page));
    assert.equal(after.euler, -2);
    assert.ok(after.topArea > before.topArea, 'the model includes the filled fin');
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await joined.count(), 0);
    closeTo(stlSurface(await downloadSTL(page)).topArea, before.topArea);
  } finally { await page.close(); }
});

test('a closed freehand fish is solid in the aquarium preview and only has its hanging hole in the STL', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  try {
    await managedApp(page, {mode: 'akvarium'});
    await page.goto(url);
    await trace(page, fishOutline);
    assert.equal(await page.locator('#working .working-fill').count(), 1);
    await waitForPrint(page);
    assert.equal(await page.locator('#preview').getAttribute('aria-hidden'), 'false');
    await page.getByRole('button', {name: 'Gør fisken 1 cm længere'}).click();
    await waitForPrint(page);
    if (process.env.TEGNPRINT_REVIEW_IMAGES) {
      await page.screenshot({path: path.join(process.env.TEGNPRINT_REVIEW_IMAGES, 'tegnprint-frihaand-fisk.png')});
    }
    const {euler, topArea} = stlSurface(await downloadSTL(page));
    assert.equal(euler, 0);
    assert.ok(topArea > 250);
  } finally { await page.close(); }
});

test('the Hole tool cuts an eye in the aquarium fish and recovers it in the right activity', async () => {
  const context = await browser.newContext({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const page = await context.newPage();
  const policy = {mode: 'akvarium'};
  const hole = page.getByRole('button', {name: 'Hul', exact: true});
  const cutouts = page.locator('#cutout-shapes path');
  try {
    await managedApp(page, policy, {school: true});
    await page.goto(url);
    await page.locator('#studio').waitFor();
    await page.waitForFunction(() => document.querySelector('.school-logo').naturalWidth === 50);
    assert.equal(await page.locator('[data-school-name]').textContent(), 'Øveskolen');
    assert.equal(await hole.isDisabled({timeout: 1800}), true);
    assert.deepEqual((await page.locator('.tools button:visible').allTextContents()).map(text => text.trim()), ['Tegn', 'Hul', 'Slet', 'Punkter']);
    await trace(page, fishOutline);
    const body = await page.locator('#working .working-fill').getAttribute('d');
    await hole.click();
    assert.equal(await hole.getAttribute('aria-pressed'), 'true');
    await trace(page, [[185, 95], [198, 105], [185, 116]]);
    assert.match(await page.locator('#notice').textContent(), /Tegn lidt længere rundt om hullet/);
    assert.equal(await page.locator('#cutout-trace.is-rejected').isVisible(), true);
    await trace(page, [[145, 110], [172, 110], [145, 110]]);
    assert.equal(await cutouts.count(), 0);
    await trace(page, [[265, 75], [279, 89], [265, 103], [251, 89], [265, 75]]);
    assert.match(await page.locator('#notice').textContent(), /hele hullet inde i figuren/);
    assert.equal(await page.locator('#cutout-trace.is-rejected').isVisible(), true);
    await trace(page, [[185, 95], [196, 99], [200, 108], [190, 116], [180, 113], [177, 103], [184, 96]]);
    assert.equal(await cutouts.count(), 1);
    assert.equal(await page.locator('#cutout-trace path').count(), 0);
    assert.equal(await page.locator('#working .working-fill').getAttribute('d'), body);
    assert.equal(await page.locator('#working').getAttribute('mask'), 'url(#paper-cutouts)');
    assert.equal(await hole.getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', {name: 'Gør fisken 1 cm længere'}).click();
    await waitForPrint(page);
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-akvarium-hul-1280.png')});
    }
    const {euler} = stlSurface(await downloadSTL(page));
    assert.equal(euler, -2, 'the eye and the automatically generated hanging hole both go through');
    const audit = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    assert.deepEqual(audit.violations.map(({id, nodes}) => ({id, targets: nodes.map(node => node.target)})), []);
    await trace(page, [[185, 75], [198, 85], [185, 96]]);
    assert.equal(await page.locator('#cutout-trace.is-rejected').isVisible(), true);
    policy.mode = 'fri';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('heading', {name: 'Tegn og print', exact: true}).waitFor();
    assert.equal(await cutouts.count(), 0);
    policy.mode = 'akvarium';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('heading', {name: 'Tegn en fisk', exact: true}).waitFor();
    assert.equal(await cutouts.count(), 1);
    assert.equal(await page.locator('#cutout-trace path').count(), 0);
    await page.reload();
    await page.getByRole('button', {name: 'Fortsæt tegning'}).click();
    assert.equal(await cutouts.count(), 1);
  } finally { await context.close(); }
});

test('Erase removes only the pupil’s aquarium eye first and undo restores both through holes', async () => {
  const context = await browser.newContext({viewport: {width: 1280, height: 720}, acceptDownloads: true, hasTouch: true});
  const page = await context.newPage();
  const erase = page.getByRole('button', {name: 'Slet', exact: true});
  const cutouts = page.locator('#cutout-shapes path');
  const body = page.locator('#working .working-fill');
  const undo = page.getByRole('button', {name: 'Fortryd'});
  try {
    await managedApp(page, {mode: 'akvarium'}, {school: true});
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('.school-logo').naturalWidth === 50);
    await trace(page, fishOutline);
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await trace(page, [[185, 95], [196, 99], [200, 108], [190, 116], [180, 113], [177, 103], [184, 96]]);
    assert.equal(await cutouts.count(), 1);
    const fish = await body.getAttribute('d');
    await erase.click({timeout: 1800});
    await mark(page, 188, 105);
    assert.equal(await erase.getAttribute('aria-pressed'), 'true');
    assert.equal(await cutouts.count(), 0);
    assert.equal(await body.getAttribute('d'), fish);
    if (process.env.TEGNPRINT_ERASE_REVIEW) {
      await waitForPrint(page);
      await page.screenshot({path: path.join(process.env.TEGNPRINT_ERASE_REVIEW, 'elev-akvarium-slet-1280.png')});
    }
    assert.equal(stlSurface(await downloadSTL(page)).euler, 0, 'the automatic suspension hole remains');
    await undo.click();
    assert.equal(await cutouts.count(), 1);
    assert.equal(stlSurface(await downloadSTL(page)).euler, -2, 'the drawn eye and suspension hole are both open');
    const audit = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    assert.deepEqual(audit.violations.map(({id, nodes}) => ({id, targets: nodes.map(node => node.target)})), []);
    await trace(page, [[147, 125], [175, 130], [147, 125]]);
    assert.equal(await cutouts.count(), 1, 'a drag is not an erase click');
    const tap = await sheetPoint(page, 147, 125);
    await page.touchscreen.tap(tap.x, tap.y);
    assert.equal(await body.count(), 0);
    assert.equal(await cutouts.count(), 0);
    assert.equal(await page.getByRole('button', {name: 'Print', exact: true}).isDisabled(), true);
    await undo.click();
    assert.equal(await cutouts.count(), 1);
    await mark(page, 147, 125);
    await page.getByRole('button', {name: 'Tegn', exact: true}).click();
    await trace(page, fishOutline);
    assert.equal(await body.count(), 1);
    assert.equal(await cutouts.count(), 0, 'a new body does not revive an old eye');
  } finally { await context.close(); }
});

test('Erase targets the visible top stroke by keyboard and keeps an unfinished point path for undo', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const draw = page.locator('#drawing');
  const erase = page.getByRole('button', {name: 'Slet', exact: true});
  const points = page.getByRole('button', {name: 'Punkter', exact: true});
  const undo = page.getByRole('button', {name: 'Fortryd'});
  try {
    await page.goto(standaloneUrl);
    await trace(page, [[80, 65], [225, 65], [225, 155], [80, 155], [80, 65]]);
    await trace(page, [[110, 110], [160, 110], [194, 110]]);
    await erase.focus({timeout: 1800});
    await erase.press('Space');
    await draw.press('Delete');
    assert.equal(await page.locator('#working .working-line').count(), 0);
    assert.equal(await page.locator('#working .working-fill').count(), 1);
    assert.equal(await draw.getAttribute('aria-describedby'), 'erase-instruction');
    await undo.click();
    assert.equal(await page.locator('#working .working-line').count(), 1);
    await draw.press('Enter');
    assert.equal(await page.locator('#working .working-line').count(), 0);
    await points.click();
    await mark(page, 115, 177);
    await mark(page, 205, 177);
    await erase.click();
    await mark(page, 160, 177);
    assert.equal(await page.locator('#working .working-line').count(), 0);
    assert.equal(await page.locator('#working .working-fill').count(), 1);
    await undo.click();
    assert.equal(await points.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#working .working-line').count(), 1);
    assert.equal(await page.getByRole('button', {name: 'Behold streg'}).isVisible(), true);
    await erase.click();
    await draw.press('ArrowRight');
    if (process.env.TEGNPRINT_ERASE_REVIEW) {
      await page.screenshot({path: path.join(process.env.TEGNPRINT_ERASE_REVIEW, 'elev-fri-slet-tastatur-1280.png')});
    }
    for (const [width, height] of [[1280, 720], [1164, 654]]) {
      await page.setViewportSize({width, height});
      const toolBoxes = await page.locator('.tools button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().bottom));
      assert.equal(toolBoxes.length, 5);
      assert.ok(toolBoxes.every(bottom => bottom < height));
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height);
    }
  } finally { await page.close(); }
});

test('Erase helps a fingertip reach a thin diagonal stroke while a mouse keeps its tighter target', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, hasTouch: true});
  try {
    await page.goto(standaloneUrl);
    await trace(page, [[110, 70], [160, 120], [200, 160]]);
    await page.getByRole('button', {name: 'Slet', exact: true}).click();
    const center = await sheetPoint(page, 160, 120);
    const besideStroke = {x: center.x - 8, y: center.y + 8};
    await page.mouse.click(besideStroke.x, besideStroke.y);
    assert.equal(await page.locator('#working .working-line').count(), 1);
    await page.touchscreen.tap(besideStroke.x, besideStroke.y);
    assert.equal(await page.locator('#working .working-line').count(), 0);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await page.locator('#working .working-line').count(), 1);
  } finally { await page.close(); }
});

test('aquarium rejects a small opening or narrow wall at the minimum fish size', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  try {
    await managedApp(page, {mode: 'akvarium'});
    await page.goto(url);
    await trace(page, [[57, 60], [257, 60], [257, 160], [57, 160], [57, 60]]);
    await page.getByRole('button', {name: 'Gør fisken 1 cm længere'}).click();
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await trace(page, [[149, 96], [154, 96], [154, 101], [149, 101], [149, 96]]);
    assert.match(await page.locator('#notice').textContent(), /Tegn hullet lidt større/);
    assert.equal(await page.locator('#cutout-shapes path').count(), 0);
    await trace(page, [[61, 95], [85, 95], [85, 119], [61, 119], [61, 95]]);
    assert.match(await page.locator('#notice').textContent(), /Placér hullet længere fra kanten/);
    assert.equal(await page.locator('#cutout-shapes path').count(), 0);
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-akvarium-afvist-hul-1280.png')});
    }
    await page.getByRole('button', {name: 'Tegn', exact: true}).click();
    assert.equal(await page.locator('#cutout-trace path').count(), 0);
  } finally { await page.close(); }
});

test('print checks a retained aquarium hole after the body is stretched', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const points = page.getByRole('button', {name: 'Punkter', exact: true});
  const cutouts = page.locator('#cutout-shapes path');
  try {
    await managedApp(page, {mode: 'akvarium'});
    await page.goto(url);
    await points.click();
    for (const [x, y] of [[70, 72], [200, 72], [200, 151], [70, 151]]) await mark(page, x, y);
    await page.getByRole('button', {name: 'Luk figur', exact: true}).click();
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await trace(page, [[117, 103], [132, 103], [132, 118], [117, 118], [117, 103]]);
    assert.equal(await cutouts.count(), 1);
    await points.click();
    await trace(page, [[200, 72], [250, 72], [295, 72]]);
    assert.equal(await cutouts.count(), 1);
    await waitForPrint(page);
    await page.getByRole('button', {name: 'Print', exact: true}).click();
    assert.match(await page.locator('#notice').textContent(), /Hullet er blevet for lille til print/);
    assert.equal(await page.locator('#print-dialog').isVisible(), false);
    assert.equal(await page.locator('#cutout-trace.is-rejected').isVisible(), true);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await page.locator('#cutout-trace path').count(), 0);
    assert.equal(stlSurface(await downloadSTL(page)).euler, -2);
  } finally { await page.close(); }
});

test('print checks the opening that remains after ink covers part of an aquarium eye', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const cutouts = page.locator('#cutout-shapes path');
  try {
    await managedApp(page, {mode: 'akvarium'});
    await page.goto(url);
    await trace(page, [[74, 70], [224, 70], [224, 160], [74, 160], [74, 70]]);
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await trace(page, [[129, 96], [155, 96], [155, 122], [129, 122], [129, 96]]);
    assert.equal(stlSurface(await downloadSTL(page)).euler, -2);
    await page.getByRole('button', {name: 'Tegn', exact: true}).click();
    await trace(page, [[113, 87], [146, 87], [146, 132], [113, 132], [113, 87]]);
    assert.equal(await cutouts.count(), 1);
    await waitForPrint(page);
    await page.getByRole('button', {name: 'Print', exact: true}).click();
    assert.match(await page.locator('#notice').textContent(), /Hullet er blevet for lille til print.*Fortryd/);
    assert.equal(await page.locator('#print-dialog').isVisible(), false);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(stlSurface(await downloadSTL(page)).euler, -2);
  } finally { await page.close(); }
});

test('moving a point of the body hides a cutout that no longer fits on paper or in the model', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const points = page.getByRole('button', {name: 'Punkter', exact: true});
  const cutouts = page.locator('#cutout-shapes path');
  try {
    await page.goto(standaloneUrl);
    await points.click();
    for (const [x, y] of [[80, 50], [220, 50], [220, 170], [80, 170]]) await mark(page, x, y);
    await page.getByRole('button', {name: 'Luk figur', exact: true}).click();
    await page.getByRole('button', {name: 'Hul', exact: true}).click();
    await page.locator('#drawing').press('Enter');
    assert.equal(await cutouts.count(), 1);
    await points.click();
    await trace(page, [[220, 50], [170, 50], [107, 50]]);
    assert.equal(await cutouts.count(), 0);
    assert.equal(stlSurface(await downloadSTL(page)).euler, 2);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await cutouts.count(), 1);
    await page.getByRole('button', {name: 'Tegn', exact: true}).click();
    await trace(page, [[248, 78], [285, 78], [285, 126], [248, 126], [248, 78]]);
    await points.click();
    await trace(page, [[220, 50], [170, 50], [107, 50]]);
    assert.equal(await cutouts.count(), 0);
    await page.getByRole('button', {name: 'Slet', exact: true}).click();
    await mark(page, 264, 96);
    await points.click();
    await trace(page, [[107, 50], [170, 50], [220, 50]]);
    assert.equal(await page.locator('#working .working-fill').count(), 1);
    assert.equal(await cutouts.count(), 1, 'erasing a different body preserves the temporarily hidden hole');
  } finally { await page.close(); }
});

test('the Hole tool supports keyboard placement, undo and a new drawing', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const hole = page.getByRole('button', {name: 'Hul', exact: true});
  const cutouts = page.locator('#cutout-shapes path');
  const drawing = page.locator('#drawing');
  try {
    await page.goto(standaloneUrl);
    await trace(page, [[85, 70], [225, 70], [225, 160], [85, 160], [85, 71]]);
    await waitForPrint(page);
    await hole.focus();
    await hole.press('Space');
    assert.equal(await hole.getAttribute('aria-pressed'), 'true');
    await drawing.focus();
    await drawing.press('ArrowRight');
    await drawing.press('Enter');
    assert.equal(await cutouts.count(), 1);
    assert.equal(await page.locator('#working path').count(), 1);
    assert.equal(await drawing.getAttribute('aria-describedby'), 'hole-instruction');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'drawing');
    if (process.env.TEGNPRINT_HOLE_REVIEW) {
      await waitForPrint(page);
      await page.screenshot({path: path.join(process.env.TEGNPRINT_HOLE_REVIEW, 'elev-fri-hul-tastatur-1280.png')});
    }
    assert.equal(stlSurface(await downloadSTL(page)).euler, 0);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await cutouts.count(), 0);
    assert.equal(await page.locator('#working path').count(), 1);
    await drawing.focus();
    await drawing.press('Enter');
    await page.getByRole('button', {name: 'Ny tegning'}).click();
    await page.getByRole('button', {name: 'Ja, nyt papir'}).click();
    await page.waitForFunction(() => document.querySelector('#hole').disabled);
    assert.equal(await cutouts.count(), 0);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await cutouts.count(), 1);
    await page.getByRole('button', {name: 'Tegn', exact: true}).click();
    assert.equal(await drawing.getAttribute('aria-describedby'), null);
  } finally { await page.close(); }
});

test('navigating away never exposes the previous pupil’s drawing when going back or refreshing', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const print = page.getByRole('button', {name: 'Print', exact: true});
  const restore = page.getByRole('button', {name: 'Fortsæt tegning'});
  try {
    await page.addInitScript(() => window.addEventListener('pageshow', event => {
      document.documentElement.dataset.restoredFromBackCache = String(event.persisted);
    }));
    await page.goto(standaloneUrl);
    await trace(page, [[80, 75], [140, 40], [205, 75]]);
    await waitForPrint(page);
    await page.goto('about:blank');
    await page.goBack({waitUntil: 'commit'});
    await page.waitForFunction(() => document.documentElement.dataset.restoredFromBackCache === 'true');
    assert.equal(await print.isDisabled(), true);
    assert.equal(await restore.isVisible(), false);
    await page.reload();
    assert.equal(await restore.isVisible(), false);
  } finally {
    await page.close();
  }
});

test('point drawings support closure and local STL export with edited dimensions', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  try {
    await page.goto(standaloneUrl);
    await page.getByRole('button', {name: 'Punkter'}).click();
    await mark(page, 60, 60);
    await mark(page, 160, 50);
    await mark(page, 130, 150);
    await trace(page, [[160, 50], [175, 57], [190, 65]]);
    await page.getByRole('button', {name: 'Luk figur', exact: true}).click();
    const [originalWidth] = await readSTL(page);
    closeTo(originalWidth, 130 * .45);
    await page.getByText('Mål', {exact: true}).click();
    await page.getByRole('spinbutton', {name: 'Størrelse i millimeter'}).fill('90');
    await page.getByRole('spinbutton', {name: 'Højde i millimeter'}).fill('6');
    const [width, , height] = await readSTL(page);
    closeTo(width, 90);
    closeTo(height, 6);
  } finally {
    await page.close();
  }
});

test('touch drawings use the same scale as the paper, including when pupils draw more after resizing', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}, hasTouch: true});
  const range = page.getByRole('slider', {name: 'Træk for at ændre modellens højde'});
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.goto(standaloneUrl);
    const [start, middle, end] = await Promise.all([[80, 100], [130, 100], [180, 100]].map(([x, y]) => sheetPoint(page, x, y)));
    await page.touchscreen.tap(start.x, start.y);
    closeTo((await readSTL(page))[0], 3 * .45);
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [start]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [middle]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    const [naturalWidth, naturalThickness] = await readSTL(page);
    closeTo(naturalWidth, 53 * .45);
    closeTo(naturalThickness, 3 * .45);
    await page.getByText('Mål', {exact: true}).click();
    await page.getByRole('spinbutton', {name: 'Størrelse i millimeter'}).fill('53');
    await page.getByText('Mål', {exact: true}).click();
    await page.getByRole('button', {name: 'Gør tegningen større'}).click();
    closeTo((await readSTL(page))[0], 63.6);
    await page.getByRole('button', {name: 'Gør tegningen mindre'}).click();
    await waitForPrint(page);
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [middle]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [end]});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    const box = await range.boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + 2);
    const [resizedWidth, resizedThickness, raisedHeight] = await readSTL(page);
    closeTo(resizedWidth, 103, 0.6);
    closeTo(resizedThickness, 3);
    closeTo(raisedHeight, 24);
  } finally {
    await page.close();
  }
});

test('a tiny loose piece blocks sending to the queue and can still be downloaded', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const openPrint = async () => {
    await waitForPrint(page);
    await page.getByRole('button', {name: 'Print', exact: true}).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    return dialog;
  };
  const tinyWarning = 'En del er meget lille. Gør tegningen større, eller få hjælp til at printe den.';
  try {
    await managedApp(page, {mode: 'fri'}, {queue: true});
    await page.goto(url);
    await mark(page, 62, 102);
    let dialog = await openPrint();
    assert.equal(await dialog.getByText(tinyWarning).isVisible(), true);
    assert.equal(await dialog.getByRole('button', {name: 'Ja, send'}).isDisabled(), true);
    assert.equal(await dialog.getByRole('button', {name: 'Hent printfil'}).isEnabled(), true);
    await dialog.getByRole('button', {name: 'Tegn videre'}).click();
    await trace(page, [[110, 70], [152, 65], [190, 78]]);
    dialog = await openPrint();
    assert.equal(await dialog.getByText(tinyWarning).isVisible(), true);
    assert.equal(await dialog.getByRole('button', {name: 'Ja, send'}).isDisabled(), true);
    await dialog.getByRole('button', {name: 'Tegn videre'}).click();
    await page.getByText('Mål', {exact: true}).click();
    await page.getByRole('spinbutton', {name: 'Størrelse i millimeter'}).fill('100');
    dialog = await openPrint();
    assert.equal(await dialog.getByText(tinyWarning).isVisible(), false);
    assert.equal(await dialog.getByRole('button', {name: 'Ja, send'}).isEnabled(), true);
    await dialog.getByRole('button', {name: 'Tegn videre'}).click();
    await page.getByRole('button', {name: 'Ny tegning'}).click();
    await page.getByRole('button', {name: 'Ja, nyt papir'}).click();
    await page.waitForFunction(() => document.querySelector('#print').disabled);
    await trace(page, [[80, 80], [180, 80]]);
    dialog = await openPrint();
    assert.equal(await dialog.getByRole('button', {name: 'Ja, send'}).isEnabled(), true);
  } finally {
    await page.close();
  }
});

test('a direct size control responds to touch on a small screen', async () => {
  const page = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true});
  try {
    await page.goto(standaloneUrl);
    const point = await sheetPoint(page, 130, 90);
    await page.touchscreen.tap(point.x, point.y);
    await waitForPrint(page);
    await page.getByRole('button', {name: 'Gør tegningen større'}).tap();
    await page.waitForFunction(() => document.getElementById('measure-readout').textContent.startsWith('2 × 2'), null, {timeout: 3500});
  } finally {
    await page.close();
  }
});

test('opening dimensions and receiving SVG feedback keeps Print in a 1280 × 720 work area', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  try {
    await page.goto(standaloneUrl);
    await page.locator('.studio').waitFor();
    const bounds = async () => Promise.all(['.tools', '.sheet', '.preview'].map(selector => page.locator(selector).boundingBox()));
    const before = await bounds();
    const open = page.getByRole('button', {name: 'Åbn SVG'});
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.click()]);
    await chooser.setFiles({name: 'test.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="50" height="30"/></svg>')});
    await waitForPrint(page);
    assert.equal(await page.getByText('SVG åbnet.', {exact: true}).isVisible(), true);
    assert.deepEqual(await bounds(), before);
    await page.getByText('Mål', {exact: true}).click();
    await page.getByRole('spinbutton', {name: 'Højde i millimeter'}).fill('12');
    assert.deepEqual(await bounds(), before);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 720);
    await page.getByText('Mål', {exact: true}).click();
    assert.equal(await page.evaluate(() => scrollY), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 720);
  } finally {
    await page.close();
  }
});

test('aquarium controls fit exactly four centimetre choices and permit one piece', async () => {
  const context = await browser.newContext({viewport: {width: 1280, height: 720}, acceptDownloads: true});
  const page = await context.newPage();
  try {
    await managedApp(page, {mode: 'akvarium'}, {school: true});
    await page.goto(url);
    await page.getByRole('heading', {name: 'Tegn en fisk'}).waitFor();
    await page.getByRole('img', {name: 'Mål prøvefisken, tegn din egen fisk, læg fisken i fællesakvariet'}).waitFor();
    await page.locator('.school-logo').waitFor();
    assert.equal(await page.locator('[data-school-name]').textContent(), 'Øveskolen');
    await page.waitForFunction(() => document.querySelector('.school-logo').naturalWidth === 50 &&
      getComputedStyle(document.querySelector('.print.primary')).fontFamily.includes('SchoolProfile') &&
      Array.from(document.fonts).some(font => font.family === 'SchoolProfile' && font.status === 'loaded'));
    assert.equal(await page.getByRole('button', {name: 'Åbn SVG'}).isVisible(), false);
    await trace(page, [[65, 45], [215, 195]]);
    await waitForPrint(page);
    assert.equal(await page.locator('.print.primary').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(56, 38, 89)');
    assert.equal(await page.locator('#height-tools').isVisible(), false);
    assert.equal(await page.getByText('Mål', {exact: true}).isVisible(), false);
    const smaller = page.getByRole('button', {name: 'Gør fisken 1 cm kortere'});
    const larger = page.getByRole('button', {name: 'Gør fisken 1 cm længere'});
    assert.equal(await smaller.isDisabled(), true);
    for (const cm of [2, 3, 4, 5]) {
      if (cm !== 2) await larger.click();
      assert.equal(await page.getByText(`${cm} cm`, {exact: true}).isVisible(), true);
      const [x, y, z, longest] = await readSTL(page, {diameter: true});
      // Both box dimensions are smaller than the actual oblique diameter.
      assert.ok(Math.max(x, y) < cm * 10 * 0.95);
      closeTo(longest, cm * 10, 0.001);
      closeTo(z, 1.4, 0.00001);
    }
    assert.equal(await larger.isDisabled(), true);
    await mark(page, 255, 35);
    await page.getByText('Forbind delene, så fisken hænger sammen.').waitFor();
    assert.equal(await page.getByRole('button', {name: 'Print', exact: true}).isDisabled(), true);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    await waitForPrint(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 720);
    const audit = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    assert.deepEqual(audit.violations.map(({id, nodes}) => ({id, targets: nodes.map(node => node.target)})), []);
  } finally { await context.close(); }
});

test('managed tabs fail closed, recheck pending prints and recover mode-specific drawings', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const policy = {mode: 'fri', status: 503};
  const studio = page.locator('.studio');
  const print = page.getByRole('button', {name: 'Print', exact: true});
  const restore = page.getByRole('button', {name: 'Fortsæt tegning'});
  try {
    await managedApp(page, policy, {queue: true});
    let uploads = 0;
    await page.route('**/api/jobs', route => {
      uploads++;
      assert.equal(route.request().headers()['x-tegnprint-mode'], 'akvarium');
      return route.fulfill({status: 201, json: {id: '8741bb2d84a341e9a050d1d02da89a65'}});
    });
    await page.goto(`${url}?mode=fri`);
    await page.getByText('Venter på skolens server').waitFor();
    assert.equal(await studio.isVisible(), false);
    policy.status = 200;
    await studio.waitFor({timeout: 8000});
    await trace(page, [[60, 40], [160, 40]]);
    await waitForPrint(page);
    const freeInk = await page.locator('#working path').getAttribute('d');
    await print.click();
    policy.mode = 'akvarium';
    await page.getByRole('button', {name: 'Ja, send'}).click();
    await page.getByRole('heading', {name: 'Tegn en fisk'}).waitFor();
    assert.equal(uploads, 0);
    assert.equal(await page.getByRole('dialog').isVisible(), false);
    assert.equal(await page.getByText('Din tidligere tegning ligger stadig i fanen.').isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'drawing');
    assert.equal(await page.locator('#working path').count(), 0);
    assert.equal(await restore.isVisible(), false);
    await trace(page, [[80, 70], [140, 95], [110, 140]]);
    await waitForPrint(page);
    const fishInk = await page.locator('#working path').getAttribute('d');
    await print.click();
    assert.equal(await page.getByRole('button', {name: 'Hent printfil'}).isVisible(), false);
    await page.getByRole('button', {name: 'Ja, send'}).click();
    await page.getByRole('heading', {name: 'Tegningen er modtaget'}).waitFor();
    assert.equal(uploads, 1);
    policy.status = 503;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('Venter på skolens server').waitFor();
    assert.equal(await studio.isVisible(), false);
    assert.equal(await page.getByRole('dialog').isVisible(), false);
    policy.status = 200;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await studio.waitFor();
    assert.equal(await page.locator('#working path').getAttribute('d'), fishInk);
    await page.locator('#drawing').focus();
    policy.mode = 'lukket';
    await page.getByText('Læreren har lukket værkstedet.').waitFor({timeout: 8000});
    assert.equal(await studio.isVisible(), false);
    assert.equal(await page.getByRole('dialog').isVisible(), false);
    assert.equal(await page.getByText('Din tegning ligger stadig i fanen.').isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'availability');
    policy.mode = 'fri';
    await studio.waitFor({timeout: 8000});
    assert.equal(await page.locator('#working path').getAttribute('d'), freeInk);
    await page.getByRole('button', {name: 'Fortryd'}).click();
    assert.equal(await page.locator('#working path').count(), 0);
    policy.mode = 'akvarium';
    await page.getByRole('heading', {name: 'Tegn en fisk'}).waitFor({timeout: 8000});
    assert.equal(await page.locator('#working path').getAttribute('d'), fishInk);
    await page.reload();
    await restore.click();
    assert.equal(await page.locator('#working path').getAttribute('d'), fishInk);
  } finally { await page.close(); }
});

test('the standalone URL only opens a static server without the policy endpoint', async () => {
  const page = await browser.newPage();
  const studio = page.locator('.studio');
  const unavailable = page.getByText('Venter på skolens server');
  try {
    await page.goto(url);
    await unavailable.waitFor();
    assert.equal(await studio.isVisible(), false);
    await page.goto(standaloneUrl);
    await studio.waitFor();
    const policy = {status: 503, mode: 'fri'};
    await managedApp(page, policy, {hosted: false});
    await page.goto(standaloneUrl);
    await unavailable.waitFor();
    assert.equal(await studio.isVisible(), false);
    policy.status = 200;
    policy.mode = 'lukket';
    await page.reload();
    await page.getByText('Læreren har lukket værkstedet.').waitFor();
    assert.equal(await studio.isVisible(), false);
    policy.status = 404;
    await page.addInitScript(() => { window.ElevhubApp = {id: 'tegnprint'}; });
    await page.reload();
    await unavailable.waitFor();
    assert.equal(await studio.isVisible(), false);
  } finally { await page.close(); }
});

test('the aquarium preview and controls fit a narrow screen', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const review = process.env.TEGNPRINT_REVIEW_IMAGES;
  try {
    await managedApp(page, {mode: 'akvarium'}, {school: true, queue: true});
    await page.goto(url);
    await page.getByRole('button', {name: 'Punkter', exact: true}).click();
    for (const [x, y] of [[243, 108], [197, 73], [164, 68], [139, 43], [117, 69], [75, 96], [34, 67],
      [35, 153], [77, 128], [122, 154], [194, 146], [228, 129]]) await mark(page, x, y);
    await page.getByRole('button', {name: 'Luk figur', exact: true}).click();
    const larger = page.getByRole('button', {name: 'Gør fisken 1 cm længere'});
    await larger.click();
    await waitForPrint(page);
    if (review) {
      await page.screenshot({path: path.join(review, 'tegnprint-akvarium-1280.png')});
      await page.getByRole('button', {name: 'Print', exact: true}).click();
      await page.getByRole('img', {name: 'Din tegning i 3D'}).last().waitFor();
      await page.screenshot({path: path.join(review, 'tegnprint-akvarium-print.png')});
      await page.getByRole('button', {name: 'Tegn videre'}).click();
    }
    await page.setViewportSize({width: 390, height: 844});
    await larger.focus();
    await larger.press('Enter');
    await page.getByText('4 cm', {exact: true}).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    if (review) await page.screenshot({fullPage: true, path: path.join(review, 'tegnprint-akvarium-390.png')});
  } finally { await page.close(); }
});

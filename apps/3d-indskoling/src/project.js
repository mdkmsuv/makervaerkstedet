import { clean, supported } from './geometry.js';
const app = '3d-indskoling',
  extension = '.3dindskoling.mkv',
  max = 5 * 1024 * 1024;
export const hosted = !!window.ElevhubApp;
export function checkSize(items) {
  let n = 0;
  if (items.length > 240) return false;
  for (const o of items) for (const l of o.loops) if ((n += l.length) > 35000) return false;
  return true;
}
export function attach({ get, load, idle, prepare }) {
  let name = '',
    inFlight = false,
    after = 0;
  const el = (id) => document.getElementById(id);
  const encode = () => JSON.stringify({ schema: 1, app, ...get() });
  async function decode(blob) {
    if (!(blob instanceof Blob) || blob.size > max) throw Error('Filen er for stor til dette værksted.');
    const fail = () => {
      throw Error('Vælg en tegning fra 3D-værksted Indskoling. Din tegning er bevaret.');
    };
    let v;
    try {
      v = JSON.parse(await blob.text());
    } catch {
      fail();
    }
    if (
      !v ||
      v.app !== app ||
      v.schema !== 1 ||
      !Number.isInteger(v.height) ||
      v.height < 2 ||
      v.height > 25 ||
      !Array.isArray(v.items) ||
      v.items.length > 240
    )
      fail();
    let count = 0;
    const items = v.items.map((o) => {
      if (
        !o ||
        !Array.isArray(o.loops) ||
        !o.loops.length ||
        'color' in o ||
        !Number.isInteger(o.level) ||
        o.level < 0 ||
        o.level > 1
      )
        fail();
      for (const l of o.loops) {
        if (!Array.isArray(l) || l.length < 3 || (count += l.length) > 35000) fail();
        for (const p of l)
          if (
            !Array.isArray(p) ||
            p.length !== 2 ||
            !p.every((x) => Number.isFinite(x) && Math.abs(x) <= 200)
          )
            fail();
      }
      if (!clean(o.loops).length) fail();
      return { loops: o.loops, level: o.level, ...(o.solid === true ? { solid: true } : {}) };
    });
    return { items: supported(items), height: v.height };
  }
  const adapter = {
    type: app,
    extension,
    name: () => name,
    setName: (v) => {
      name = String(v).slice(0, 100);
    },
    prepareFinish: prepare,
    prepareSave: prepare,
    signature: encode,
    hasContent: () => !!get().items.length,
    export: () => new Blob([encode()], { type: 'application/json' }),
    validateImport: async (blob) => {
      await decode(blob);
    },
    import: async (blob, title = '') => {
      let v = await decode(blob);
      load(v);
      name = String(title).slice(0, 100);
    },
    reset: () => {
      prepare();
      name = '';
      load({ items: [], height: 12 }, true);
    },
    inline: {
      active: false,
      save: el('save'),
      open: el('open'),
      status: el('status'),
      actions: el('project'),
    },
  };
  if (!hosted) return adapter;
  if (window.ElevhubApp.id !== app || window.ElevhubApp.project?.extension !== extension)
    throw Error('Denne app kræver den rigtige projektbro.');
  el('project').hidden = false;
  window.ElevhubProjectAdapter = adapter;
  el('copy').onclick = () => el('elevhub-project-copy')?.click();
  function status(msg, err = false) {
    el('status').textContent = msg;
    el('status').classList.toggle('error', err);
  }
  const tick = async () => {
    const s = window.ElevhubProjectSession;
    if (inFlight || !s?.saveState || Date.now() < after) return;
    const state = s.saveState();
    if (state.historical) {
      if (!el('status').classList.contains('error'))
        status('Tidligere version · autogem er på pause. Vælg Gem kopi.');
      return;
    }
    const expectedNaming = s.naming();
    if (!expectedNaming || !state.ready || !idle()) return;
    inFlight = true;
    try {
      const dirty = await s.dirty();
      if (s.naming() !== expectedNaming || !s.saveState().ready || !idle()) return;
      if (state.stored && !dirty) {
        if (el('status').textContent === 'Ændringer venter på at blive gemt.')
          status('Gemt på denne computer');
        return;
      }
      status('Gemmer …');
      const ok = await s.save({ background: true, expectedNaming });
      if (s.naming() !== expectedNaming) return;
      if (ok === false) throw Error();
      if (ok === null || (await s.dirty())) {
        if (s.naming() === expectedNaming) status('Ændringer venter på at blive gemt.');
      }
    } catch {
      if (s.naming() === expectedNaming) {
        status('Ikke gemt. Tryk Gem projekt, og behold tegningen åben.', true);
        after = Date.now() + 10000;
      }
    } finally {
      inFlight = false;
    }
  };
  setInterval(tick, 1600);
  return adapter;
}

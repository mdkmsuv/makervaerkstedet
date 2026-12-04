(() => {
  'use strict';
  const node = id => document.getElementById(id);
  const settings = JSON.parse(node('maker-settings').textContent);
  let laserLoaded = false, previousView;

  async function loadPalette() {
    try {
      const response = await fetch('/api/station/school-appearance', {signal: AbortSignal.timeout(3000)});
      if (!response.ok) return;
      const profile = await response.json();
      const palettes = {red: ['#c62b2f', '#8c1d24'], yellow: ['#a36a00', '#704600'], green: ['#28734e', '#1a5037']};
      if (!profile || !Object.hasOwn(palettes, profile.theme)) return;
      const colour = /^#[0-9a-f]{6}$/;
      const [brand, dark] = colour.test(profile.brand) && colour.test(profile.brand_dark)
        ? [profile.brand, profile.brand_dark] : palettes[profile.theme];
      document.documentElement.style.setProperty('--brand', brand);
      document.documentElement.style.setProperty('--brand-dark', dark);
    } catch { /* The station still opens if the school profile is unavailable. */ }
  }

  // Serverens sider åbnes i samme fane med en returvej til den lokale station.
  function link(name, url, missing) {
    const card = node(`maker-${name}-card`);
    const status = node(`maker-${name}-status`);
    if (url) {
      card.href = /^\d{2,5}$/.test(location.port) ? `${url}#forside=${location.port}` : url;
      if (status) status.textContent = '';
    } else {
      card.removeAttribute('href');
      if (status) status.textContent = settings.error || missing;
    }
  }

  async function links() {
    let admin = settings.adminUrl;
    if (!admin) {
      // Uden egen adresse: kontrolpanelet på den server, laserkøen ligger på.
      node('maker-admin-status').textContent = 'Finder lærerpanelets adresse …';
      try {
        const reply = await fetch('/api/station/state', {signal: AbortSignal.timeout(3000)});
        if (reply.ok) {
          const state = await reply.json();
          if (/^https?:\/\//.test(state.server || '')) admin = new URL('/kontrolpanel', state.server).href;
        }
      } catch { /* kortet viser, at adressen mangler */ }
    }
    link('admin', admin, 'Lærerpanelets adresse er ikke sat op på denne computer.');
    link('plates', admin ? new URL('/ryd-plade', admin).href : '', 'Adressen til pladesiden mangler.');
    if (!admin && settings.printUrl) {
      link('print', settings.printUrl);
      node('maker-print-card').hidden = false;
    }
  }

  function show() {
    const view = location.hash.slice(1) === 'laser' ? 'laser' : 'home';
    node('maker-home').hidden = view !== 'home';
    node('maker-laser').hidden = view !== 'laser';
    node('maker-back').hidden = view === 'home';
    document.title = `${view === 'laser' ? 'Laserstation · ' : ''}Makerværkstedet`;
    if (view === 'laser' && !laserLoaded) {
      laserLoaded = true;
      const script = document.createElement('script');
      script.src = '/laserstation.js';
      script.onerror = () => {
        laserLoaded = false;
        node('loading').textContent = 'Laserfladen kunne ikke indlæses. Gå til forsiden og prøv igen.';
      };
      document.body.append(script);
    }
    if (view === 'laser') node('maker-back').focus({preventScroll:true});
    else if (previousView === 'laser') node('maker-laser-card').focus({preventScroll:true});
    previousView = view;
    window.scrollTo(0,0);
  }
  node('maker-back').addEventListener('click', () => { location.hash = 'home'; });
  addEventListener('hashchange',show);
  addEventListener('pageshow', event => { if (event.persisted) void loadPalette(); });
  void loadPalette();
  links().then(() => {
    const cardId = {'#administration': 'maker-admin-card', '#printplade': 'maker-plates-card'}[location.hash];
    const card = cardId && node(cardId);
    if (card && document.activeElement === document.body) {
      (card.hasAttribute('href') ? card : node('maker-home-title')).focus({preventScroll:true});
    }
  });
  show();
})();

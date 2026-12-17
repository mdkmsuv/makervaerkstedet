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

  // Printadministration og elevcomputere deler lærerens godkendte indgang.
  const retry = node('maker-retry');
  const message = node('maker-connection');
  function link(name, url) {
    const card = node(`maker-${name}-card`);
    if (url) {
      card.href = /^\d{2,5}$/.test(location.port) ? `${url}#forside=${location.port}` : url;
    } else {
      card.removeAttribute('href');
    }
  }

  async function links() {
    if (retry.getAttribute('aria-disabled') === 'true') return;
    let admin = settings.adminUrl;
    retry.setAttribute('aria-disabled','true');
    if (!admin && !settings.error) {
      message.textContent = 'Finder lærerpanelets adresse …';
      try {
        const reply = await fetch('/api/station/state', {cache:'no-store', signal:AbortSignal.timeout(3000)});
        if (reply.ok) {
          const state = await reply.json();
          const source = new URL(state.server);
          if (/^https?:$/.test(source.protocol) && !source.username && !source.password) admin = source.origin + '/';
        }
      } catch { /* The local station remains available. */ }
    }
    link('admin', admin);
    link('plates', admin ? new URL('/ryd-plade', admin).href : '');
    if (admin && document.activeElement === retry) node('maker-admin-card').focus();
    message.textContent = admin ? '' : settings.error || 'Adressen til lærerpanelet og printpladerne kunne ikke hentes.';
    retry.removeAttribute('aria-disabled');
    retry.hidden = Boolean(admin || settings.error);
  }
  retry.addEventListener('click', links);

  const stationHeader = node('maker-laser').querySelector('.header');
  if (stationHeader) stationHeader.append(node('maker-back'));
  function loadStation() {
    if (laserLoaded) return;
    laserLoaded = true;
    const script = document.createElement('script');
    const stationRetry = node('station-retry');
    const status = node('station-loading-message');
    stationRetry.onclick = null;
    stationRetry.hidden = true;
    status.textContent = 'Åbner laserstationen …';
    script.src = '/laserstation.js';
    script.onerror = () => {
      script.remove();
      laserLoaded = false;
      status.textContent = 'Laserstationen kunne ikke åbnes.';
      stationRetry.hidden = false;
      stationRetry.onclick = loadStation;
    };
    document.body.append(script);
  }

  function show() {
    const view = location.hash.slice(1) === 'laser' ? 'laser' : 'home';
    node('maker-home').hidden = view !== 'home';
    node('maker-laser').hidden = view !== 'laser';
    node('maker-back').hidden = view === 'home';
    document.title = `${view === 'laser' ? 'Laserstation · ' : ''}Makerværkstedet`;
    if (stationHeader) document.querySelector('.maker-header').hidden = view === 'laser';
    if (view === 'laser') {
      node('maker-back').focus({preventScroll:true});
      if (!laserLoaded) loadStation();
      else node('maker-laser').dispatchEvent(new Event('maker:laser-open'));
    }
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

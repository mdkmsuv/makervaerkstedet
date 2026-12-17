(() => {
  const name = document.currentScript.dataset.workshop;
  const info = window.CreativeWorkshops?.[name];
  if (name !== 'scratch' || !info) return;
  document.body.dataset.creativeApp = name;
  const autosave = document.createElement('script');
  autosave.src = new URL('autosave.js', document.currentScript.src).href;
  document.head.append(autosave);

  const header = document.createElement('header');
  header.id = 'creative-app-header';
  header.innerHTML = `
    <div class="creative-app-brand">
      <span class="brand-mark" aria-hidden="true"></span><img class="school-logo" alt="" hidden>
      <div><small data-school-name>Makerværkstedet</small><h1></h1></div>
    </div>
    <button type="button" aria-haspopup="dialog">Idéer og hjælp</button>`;
  header.querySelector('h1').textContent = info.name;
  const help = header.querySelector('button');
  document.body.prepend(header);
  document.dispatchEvent(new Event('elevhub:identity-ready'));

  function combineProjectBar() {
    const bar = document.getElementById('elevhub-project-bar');
    if (!bar) return false;
    header.insertBefore(bar, help);
    document.body.classList.add('creative-project-header');
    return true;
  }
  if (!combineProjectBar()) {
    const observer = new MutationObserver(() => { if (combineProjectBar()) observer.disconnect(); });
    observer.observe(document.body, {childList:true});
  }

  const dialog = document.createElement('dialog');
  dialog.id = 'creative-app-help';
  dialog.setAttribute('aria-labelledby', 'creative-app-title');
  dialog.innerHTML = `
    <div class="creative-app-help-copy">
      <div class="creative-app-heading">
        <h2 id="creative-app-title"></h2>
        <button type="button" class="creative-app-close" autofocus>Luk</button>
      </div>
      <p class="creative-app-intro"></p>
      <details class="creative-first-steps" name="scratch-idea"><summary>Kom i gang</summary><ol></ol></details>
      <div class="creative-app-ideas"></div>
      <p class="creative-app-tip"></p>
    </div>`;
  dialog.querySelector('h2').textContent = info.title;
  dialog.querySelector('.creative-app-intro').textContent = info.intro;
  dialog.querySelector('.creative-app-tip').textContent = info.tip;
  for (const [title, text] of info.steps) {
    const item = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = title;
    item.append(strong, ' ', text);
    dialog.querySelector('ol').append(item);
  }
  for (const [title, text] of info.ideas) {
    const idea = document.createElement('details');
    idea.name = 'scratch-idea';
    const summary = document.createElement('summary');
    const description = document.createElement('p');
    summary.textContent = title;
    description.textContent = text;
    idea.append(summary, description);
    dialog.querySelector('.creative-app-ideas').append(idea);
  }

  document.body.append(dialog);
  help.addEventListener('click', () => dialog.showModal());
  dialog.querySelector('.creative-app-close').addEventListener('click', () => dialog.close());
  // Keep the embedded editor from consuming shortcuts used in the dialog.
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); dialog.close(); }
  });
})();

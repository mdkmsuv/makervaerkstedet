import {installDesignInspiration} from './design-inspiration.js';
import {addActionIcon} from './laser-action-icons.js';

const $ = id => document.getElementById(id);
const node = (tag, attrs = {}, text) => {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  if (text != null) element.textContent = text;
  return element;
};
const button = (id, text) => node('button', {id, type:'button', class:'quiet'}, text);

const LEVEL_NAMES = ['Former og dit navn', 'Placér og gentag', 'Tegn og saml', 'Alle værktøjer'];

export function installVinylWorkshop(vinyl, callbacks = {}) {
  const inspiration = installDesignInspiration(true, callbacks);
  document.body.classList.add('vinyl-workshop');

  const tools = document.querySelector('.tools-panel');
  const grid = tools?.querySelector('.tool-grid');
  const toolbar = document.querySelector('.drawing-actions');
  const header = document.querySelector('header.header');
  if (header && !document.getElementById('elevhub')) {
    header.querySelector('.header-actions').before(document.querySelector('.project-bar'));
  }
  const footer = document.querySelector('.canvas-footer');
  footer.append(document.querySelector('.zoom-actions'));
  footer.querySelector('.legend').hidden = true;
  const select = tools.querySelector('[data-tool="select"]');
  const library = $('library-button');
  const quickTools = node('div', {class:'vinyl-quick-tools'});
  const ideas = document.querySelector('.studio-ideas');
  ideas.id = 'vinyl-ideas';
  $('add-text').querySelector('svg').remove();
  $('add-text').className = 'secondary';
  library.setAttribute('aria-haspopup', 'dialog');
  quickTools.append(select, $('add-text'), library, ideas);
  tools.querySelector('h2').after(quickTools);
  const projectBanner = document.querySelector('.studio-topline');
  const projectActions = document.querySelector('.project-actions');
  projectActions.insertBefore($('help-button'), $('preview-button'));

  const align = button('align-button', 'Juster');
  align.className = 'small-button';
  align.setAttribute('aria-haspopup', 'dialog');
  $('duplicate').before($('copy-objects'), $('paste-objects'));
  toolbar.append(align);

  const properties = document.querySelector('.properties-panel');
  const groupControls = node('div', {class:'compact-grid part-group-actions', role:'group', 'aria-label':'Grupper dele'});
  groupControls.append($('group-objects'), $('ungroup-objects'));
  properties.querySelector('.objects-section').prepend(groupControls);
  tools.querySelector('.combine-tools h3').nextElementSibling.remove();
  tools.querySelector('.combine-tools h3').remove();

  const rotation = node('fieldset', {id:'selection-rotation'});
  rotation.append(node('legend', {}, 'Drej'), document.querySelector('.rotate-row'), document.querySelector('.angle-row'));
  $('object-properties').after(rotation);
  const setup = $('vinyl-setup');
  setup.append($('snap').closest('label'));
  tools.querySelector('.starter').before(setup);

  const gear = $('add-gear');
  const box = tools.querySelector('.box-generator');
  if (gear) gear.hidden = true;
  if (box) box.hidden = true;

  const tabs = node('div', {'class':'vinyl-tool-tabs', 'aria-label':'Find et værktøj'});
  let category = 'build';
  let currentLevel = 0;
  const toolButtons = [...grid.querySelectorAll('.tool')].filter(control => control !== select && control !== gear);
  const combine = tools.querySelector('.combine-tools');
  const groupOf = control => control.dataset.add ? 'build' : 'draw';
  const showCategory = (next, elevate = true) => {
    category = next;
    const requiredLevel = next === 'more' ? 3 : next === 'draw' ? 2 : 0;
    if (elevate && currentLevel < requiredLevel) callbacks.selectLevel?.(requiredLevel);
    for (const control of toolButtons) control.classList.toggle('vinyl-tool-group-hidden', groupOf(control) !== next);
    grid.classList.toggle('vinyl-tool-group-hidden', next === 'more');
    if (combine) combine.classList.toggle('vinyl-tool-group-hidden', next !== 'more');
    for (const tab of tabs.children) {
      const active = tab.dataset.category === next;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', String(active));
    }
  };

  for (const [key, label] of [['build', 'Former'], ['draw', 'Tegn'], ['more', 'Saml']]) {
    const tab = button(`vinyl-tool-tab-${key}`, label);
    tab.dataset.category = key;
    tab.setAttribute('aria-pressed', String(key === 'build'));
    tab.addEventListener('click', () => showCategory(key));
    tabs.append(tab);
  }
  quickTools.after(tabs);
  if (callbacks.publicOutline) {
    const outline = $('offset-button');
    outline.removeAttribute('data-min-level');
    outline.hidden = false;
    outline.textContent = 'Outline';
    outline.setAttribute('aria-haspopup', 'dialog');
    const hint = node('p', {id:'outline-hint', class:'muted', role:'status'});
    grid.after(outline, hint);
    $('offset-title').textContent = 'Outline';
  }
  const levelDetails = node('details', {'class':'vinyl-tool-levels'});
  const levelSummary = node('summary');
  const levels = document.querySelector('.level-bar');
  if (levels) {
    levels.setAttribute('aria-label', 'Vælg hvor mange værktøjer du vil se');
    levels.querySelectorAll('[data-level]').forEach((control, i) => {
      if (LEVEL_NAMES[i]) control.querySelector('strong').textContent = LEVEL_NAMES[i];
    });
    levelDetails.append(levelSummary, levels);
    tools.append(levelDetails);
  }
  projectBanner.remove();

  for (const [id, icon] of Object.entries({
    'new-button':'plus-file', 'import-button':'folder', 'save-project':'save',
    'preview-button':'eye', 'export-button':'download', 'help-button':'help',
    'library-button':'library', 'undo':'undo', 'redo':'redo',
    'copy-objects':'copy', 'paste-objects':'paste', 'delete':'delete',
    'duplicate':'copy', 'align-button':'align', 'add-text':'text', 'vinyl-ideas':'book'
  })) {
    const action = $(id);
    if (id === 'export-button' && action) action.textContent = action.textContent.replace(/\s*↓\s*$/, '');
    addActionIcon(action, icon);
  }

  showCategory('build', false);
  const narrow = window.matchMedia('(max-width: 650px)');
  const toolDisclosure = node('details', {class:'vinyl-tool-disclosure'});
  const toolSummary = node('summary', {}, 'Værktøjer');
  toolDisclosure.append(toolSummary, ...tools.children);
  tools.append(toolDisclosure);
  const adaptTools = () => {
    toolDisclosure.open = !narrow.matches || toolDisclosure.contains(document.activeElement);
  };
  adaptTools();
  narrow.addEventListener('change', adaptTools);

  const update = (state, level) => {
    currentLevel = level;
    if ((category === 'draw' && level < 1) || (category === 'more' && level < 2)) category = 'build';
    if (levelSummary) levelSummary.textContent = `Værktøjer: ${LEVEL_NAMES[level] || LEVEL_NAMES[0]}`;
    showCategory(category, false);
    inspiration.update(state, level);
  };
  return {...inspiration, update};
}

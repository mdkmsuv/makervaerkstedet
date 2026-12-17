'use strict';
// Presentation only: permissions, installed-app checks and save/finish stay in the kiosk.
let allWorkshops=[],activeFilter='alle',connected=false,offline=false;
const workshopInfo=window.CreativeWorkshops;
const retiredWorkshops=new Set(['skolegpt','kredsloeb','datatraener']);
const displayOrder=['folie','laser','3dprint','tegnprint','scratch','microbit','internet'];
const node=(tag,className,text)=>{const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=text;return el;};
const isOpen=app=>(connected||offline)&&app.aaben&&app.klar!==false&&!app.offline_unavailable;
function statusLabel(app) {
  if (app.offline_unavailable) return 'Kræver serverforbindelse';
  if (!connected && !offline) return 'Ingen forbindelse';
  if (app.klar === false) return 'Ikke klar endnu';
  if (!app.aaben) return 'Lukket lige nu';
  const need = app.requires_internet ? 'Kræver internet' : '';
  if (need || !offline) return need;
  return app.type === 'browser' || app.type === 'web' ? '' : 'Tilgængelig offline';
}
function kort(app){
 const info=app.id==='tegnprint'&&app.tegnprint_mode==='akvarium'
   ? {name:'Fyld akvariet',cardDescription:'Tegn en fisk til akvariet',icon:'hub-fish'}
   : workshopInfo[app.id]||{name:app.navn,short:app.description||app.beskrivelse||'Åbn appen og kom i gang.',image:'workshop-internet-v2.png'};
 const article=node('article','app');article.dataset.app=app.id;
 const button=node('button','card-link app-open');button.type='button';button.disabled=!isOpen(app);
 button.addEventListener('click',event=>aabn(event,app,app.id==='3dprint'));
 const copy=node('span','card-copy');
 const description=node('span','app-description',info.cardDescription||info.short||info.intro);
 const enabled=isOpen(app), label=statusLabel(app);
 const launch=node('span','launch',enabled?'Åbn':label);
 if(enabled){
   const arrow=node('span','launch-arrow','→');
   arrow.setAttribute('aria-hidden','true');
   launch.append(arrow);
   copy.append(node('span','sr-only','Åbn '));
   launch.setAttribute('aria-hidden','true');
 }else{
   launch.className+=' app-status';
 }
 description.id=app.id+'-card-description';
 description.setAttribute('aria-hidden','true');
 button.setAttribute('aria-describedby',description.id);
 copy.append(node('span','app-title',info.name),description,launch);
 button.append(copy);
 if(info.icon){
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
   svg.setAttribute('class','card-pictogram');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
   const use=document.createElementNS(svg.namespaceURI,'use');use.setAttribute('href','#'+info.icon);
   svg.append(use);button.append(svg);
 }else{
   const image=node('img','card-photo app-image');image.src='assets/'+info.image;image.alt='';image.width=1774;image.height=887;if(['microbit','internet'].includes(app.id))image.loading='lazy';button.append(image);
 }
 article.append(button);
 if (enabled && label) {
   const status=node('span','availability app-status',label);
   status.dataset.state=offline?'offline':'internet';
   status.id=app.id+'-availability';
   button.setAttribute('aria-describedby',description.id+' '+status.id);
   article.append(status);
 }
 return article;
}

function scrollHint() {
  const last=document.getElementById('apps').lastElementChild;
  document.getElementById('workshop-scroll-hint').hidden=!last || last.getBoundingClientRect().bottom+scrollY<=innerHeight;
}

const filters=Array.from(document.querySelectorAll('[data-filter]'));
function workshopGroup(app) {
  return workshopInfo[app.id]?.group || app.category || 'ide';
}

function renderCards() {
  const focus=document.activeElement, appId=focus?.closest('[data-app]')?.dataset.app;
  const groups=new Set(allWorkshops.map(workshopGroup));
  const showFilters=allWorkshops.length>4 && groups.size>1;
  if (!showFilters || !groups.has(activeFilter)) activeFilter='alle';
  document.getElementById('workshop-toolbar').hidden=!showFilters;
  for (const button of filters) {
    button.hidden=button.dataset.filter!=='alle' && !groups.has(button.dataset.filter);
    button.setAttribute('aria-pressed',String(button.dataset.filter===activeFilter));
  }
  const filtered=allWorkshops.filter(app=>activeFilter==='alle' || workshopGroup(app)===activeFilter);
  const grid=document.getElementById('apps');
  grid.dataset.layout=filtered.length>4 || filtered.length===3 ? 'three' : filtered.length===1 ? 'single' : 'two';
  grid.replaceChildren(...filtered.map(kort));
  document.getElementById('workshop-count').textContent=filtered.length+(filtered.length===1?' værksted':' værksteder');

  // A teacher can remove the focused card or its entire group during a poll.
  const heading=document.getElementById('workshops-title');
  heading.textContent=allWorkshops.length===1 ? 'Dit værksted' : 'Hvad vil du lave i dag?';
  if (appId) {
    const next=Array.from(grid.children).find(c=>c.dataset.app===appId)?.querySelector('.app-open');
    if(next && !next.disabled)next.focus({preventScroll:true});
    else heading.focus();
  } else if (filters.includes(focus) && (!showFilters || focus.hidden)) {
    (showFilters ? filters.find(b=>b.dataset.filter==='alle') : heading).focus();
  }
  requestAnimationFrame(scrollHint);
}

function tegn(apps){
 connected=true;
 const available=apps.filter(app=>!retiredWorkshops.has(app.id)&&!retiredWorkshops.has(app.native_app));
 // Preserve the teacher's current visibility choice; offline uses the local catalogue.
 allWorkshops=(offline?available:available.filter(app=>app.aaben)).sort((a,b)=>{const rank=id=>displayOrder.includes(id)?displayOrder.indexOf(id):displayOrder.length;return rank(a.id)-rank(b.id);});
 vis(allWorkshops.length?'apps':'ingen',!offline,offline);
 const key=JSON.stringify([offline,allWorkshops]);if(key!==seneste){seneste=key;renderCards();}
}
window.CreativeHub={connection(ok,offlineMode=false){connected=ok;offline=offlineMode;if(!ok)seneste='';},isOffline(){return offline;}};
filters.forEach(button=>button.addEventListener('click',()=>{
  activeFilter=button.dataset.filter;
  renderCards();
}));
document.querySelectorAll('[data-project-link]').forEach(link=>{const address=LOKALE_APP_URLER.projekter;if(typeof address==='string'){try{const url=new URL(address);if(url.hostname==='127.0.0.1'&&url.protocol==='http:')link.href=url.href;}catch{}}});
window.addEventListener('resize',()=>requestAnimationFrame(scrollHint));
document.fonts?.ready.then(()=>requestAnimationFrame(scrollHint));
opdater();

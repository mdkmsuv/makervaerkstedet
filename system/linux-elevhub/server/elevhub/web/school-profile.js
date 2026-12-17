/* A bounded local identity form; drafts never replace the saved profile. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id),path='/api/admin/school-profile';
  let active=false,epoch=0,state=null,busy=false,dirty=false,pending=null,logo=null,logoMode='keep';
  let readingLogo=false,logoRevision=0;
  let readingColours=false,colourRevision=0;
  const primaryColour=$('profile-colour-text'), darkColour=$('profile-dark-colour-text');
  const colourFile=$('profile-colours-import'), resetColours=$('profile-colours-reset');
  const colourPattern=/^#[0-9a-f]{6}$/i, maxColourFileBytes=2048;
  const colourErrors={
    invalid_profile_colour:'Skriv hovedfarven som # efterfulgt af seks tegn, fx #1f5a8c.',
    invalid_profile_dark_colour:'Skriv den mørke farve som # efterfulgt af seks tegn, fx #143c5e.',
    profile_colour_too_light:'Hovedfarven er for lys til hvid tekst. Vælg en mørkere hovedfarve, eller brug automatisk mørk temafarve.',
    profile_dark_colour_too_light:'Den mørke farve er for lys til hvid tekst. Vælg en mørkere farve.',
    profile_dark_colour_lighter:'Den mørke temafarve skal være mindst lige så mørk som hovedfarven.',
  };
  const logoHelp='PNG · højst 2 MB og 2048 × 2048 pixels.';
  const errors={...colourErrors,invalid_school_name:'Skriv skolens navn med højst 120 tegn.',invalid_profile_font:'Vælg en af skrifttyperne på listen.',profile_font_unavailable:'Skrifttypen er ikke tilgængelig på serveren. Vælg Standard.',invalid_logo_png:'Vælg en almindelig PNG-fil uden animation.',logo_upload_too_large:'Logoet må højst fylde 2 MB.',logo_dimensions_exceeded:'Logoet må højst være 2048 × 2048 pixels.',stale_profile_revision:'Profilen er ændret et andet sted. Indlæs den gemte profil før næste forsøg.',profile_changed_externally:'Profilen er ændret et andet sted. Indlæs den gemte profil.',logo_processing_unavailable:'Serveren mangler billedbehandling til PNG. IT skal klargøre den først.'};
  function status(text,error=false){$('profile-status').textContent=text;$('profile-status').classList.toggle('fejl',error);}
  function sync(){
    const locked=!active||busy||!!pending||!state;
    $('school-profile-form').querySelectorAll('input,select').forEach(el=>el.disabled=locked);
    const remove=$('profile-remove-logo');
    remove.hidden=$('profile-preview-logo').hidden;
    remove.disabled=locked||readingLogo||remove.hidden;
    resetColours.disabled=locked;
    $('profile-save').disabled=locked||readingLogo||readingColours||(!dirty && state.state!=='legacy');
    $('profile-draft-note').hidden=!dirty||busy||!!pending;
    $('profile-refresh').disabled=!active||busy||!!pending;
    $('profile-retry').hidden=!pending;
    $('profile-retry').disabled=busy||!active;
  }
  async function request(body){const response=await fetch(path,{credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const value=await response.json();if(!response.ok){const error=Error(value.error||'request_failed');error.status=response.status;throw error;}return value;}
  function rgb(value){return [1,3,5].map(index=>parseInt(value.slice(index,index+2),16));}
  function luminance(channels){
    return channels.map(value=>value/255<=.04045?value/255/12.92:((value/255+.055)/1.055)**2.4)
      .reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
  }
  function automaticDark(value){
    let channels=rgb(value);
    while(luminance(channels)>.175)channels=channels.map(channel=>Math.floor(channel*.9));
    return '#'+channels.map(channel=>Math.floor(channel*.75).toString(16).padStart(2,'0')).join('');
  }
  function colourError(primary, dark){
    if(!colourPattern.test(primary))return 'invalid_profile_colour';
    if(!dark)return null;
    if(!colourPattern.test(dark))return 'invalid_profile_dark_colour';
    const primaryLight=luminance(rgb(primary)), darkLight=luminance(rgb(dark));
    if(1.05/(primaryLight+.05)<5.3)return 'profile_colour_too_light';
    if(1.05/(darkLight+.05)<5.3)return 'profile_dark_colour_too_light';
    if(darkLight>primaryLight)return 'profile_dark_colour_lighter';
    return null;
  }
  function clearColourErrors(){
    primaryColour.removeAttribute('aria-invalid');
    darkColour.removeAttribute('aria-invalid');
  }
  function cancelColourRead(){
    colourRevision++;
    readingColours=false;
    colourFile.value='';
  }
  function draftColours(primary, dark, message){
    primaryColour.value=primary;
    darkColour.value=dark;
    clearColourErrors();
    dirty=true;
    preview();
    status(message);
  }
  function preview(){
    const primary=primaryColour.value.trim(), dark=darkColour.value.trim();
    if(colourPattern.test(primary)){
      const auto=automaticDark(primary);
      $('profile-preview').style.setProperty('--profile-colour',primary);
      $('profile-preview-button').style.backgroundColor=dark&&!colourError(primary,dark)?dark:auto;
      $('profile-colour').value=primary;
      $('profile-dark-colour').value=colourPattern.test(dark)?dark:auto;
    }
    $('profile-preview-name').textContent=$('profile-name').value||'Skolens navn';
    $('profile-preview').style.fontFamily=({standard:'system-ui, sans-serif',manrope:'Manrope, sans-serif',metrophobic:'Metrophobic, sans-serif'})[$('profile-font').value];
    const source=logoMode==='remove'?null:logoMode==='replace'?'data:image/png;base64,'+logo:state?.logoPreviewPath?state.logoPreviewPath+'?revision='+state.revision:null;
    $('profile-preview-logo').hidden=!source;if(source)$('profile-preview-logo').src=source;else $('profile-preview-logo').removeAttribute('src');
    sync();
  }
  function populate(){
    $('profile-name').value=state.profile.school_name;primaryColour.value=state.profile.colour;
    darkColour.value=state.profile.dark_colour||'';
    cancelColourRead();clearColourErrors();
    $('profile-font').replaceChildren(...state.fonts.map(font=>{const option=new Option(font.label+(font.available?'':' (ikke tilgængelig)'),font.id);option.disabled=!font.available;return option;}));$('profile-font').value=state.profile.font;
    $('profile-legacy').hidden=state.state!=='legacy';logo=null;logoMode='keep';$('profile-logo').value='';$('profile-logo-info').textContent=logoHelp;dirty=false;readingLogo=false;logoRevision++;preview();
  }
  async function load(fromControl=false){
    if(!active||busy)return;
    busy=true;const run=epoch;
    if(fromControl){status('Henter den gemte skoleprofil …');$('profile-status').focus({preventScroll:true});}
    sync();try{const value=await request();if(!active||run!==epoch)return;if(!Number.isSafeInteger(value.revision)||!value.profile||!Array.isArray(value.fonts))throw Error('invalid_response');state=value;populate();status('Den gemte profil er indlæst.');}catch(error){if(active&&run===epoch)status(error.status===401?'Log ind igen for at ændre skoleprofilen.':'Skoleprofilen kunne ikke hentes. Prøv igen.',true);}finally{busy=false;sync();}}
  async function save(command){if(!active||busy||readingLogo)return;busy=true;pending=command;let confirmed=false;const run=epoch;status('Gemmer skoleprofil …');$('profile-status').focus({preventScroll:true});sync();try{const receipt=await request(command);if(receipt.command_id!==command.command_id||receipt.status!=='saved'||!Number.isSafeInteger(receipt.revision))throw Error('invalid_response');confirmed=true;pending=null;dirty=false;if(active&&run===epoch){const updated=await request();if(!active||run!==epoch)return;state=updated;populate();status('Skoleprofilen er gemt.');}}
    catch(error){if(confirmed){state=null;if(active&&run===epoch)status('Skoleprofilen er gemt, men kunne ikke indlæses. Tryk Indlæs gemt profil.',true);}else if(error.status>=400&&error.status<500&&error.status!==401||error.message==='logo_processing_unavailable'){pending=null;if(active&&run===epoch)status(errors[error.message]||(error.status===409?'Profilen er ændret. Indlæs den gemte profil og kontroller dine valg.':error.status===401?'Log ind igen.':'Profilen blev ikke gemt. Kontroller felterne og prøv igen.'),true);}else if(active&&run===epoch)status(error.status===401?'Log ind igen, og afklar derefter samme gemning.':'Svaret mangler. Afklar samme gemning, før du ændrer flere felter.',true);}
    finally{busy=false;sync();}}
  $('school-profile-form').addEventListener('input',event=>{
    const id=event.target.id;
    if(['profile-colour','profile-colour-text','profile-dark-colour','profile-dark-colour-text'].includes(id)){
      cancelColourRead();
      clearColourErrors();
      if(id==='profile-colour')primaryColour.value=event.target.value;
      if(id==='profile-dark-colour')darkColour.value=event.target.value;
    }else if(!['profile-name','profile-font'].includes(id))return;
    dirty=true;status('');
    preview();
  });
  colourFile.addEventListener('change',async()=>{
    const file=colourFile.files[0],run=epoch,choice=++colourRevision;
    if(!file){readingColours=false;sync();return;}
    readingColours=true;sync();status('Læser farvefil …');
    try{
      if(file.size>maxColourFileBytes)throw Error('colour_file_too_large');
      const text=await file.text();
      if(!active||run!==epoch||choice!==colourRevision)return;
      const value=JSON.parse(text);
      if(!value||typeof value.brand!=='string'||typeof value.brand_dark!=='string'||
         Object.keys(value).length!==2||!value.brand_dark)throw Error('invalid_colour_file');
      const error=colourError(value.brand,value.brand_dark);
      if(error)throw Error(error);
      draftColours(value.brand.toLowerCase(),value.brand_dark.toLowerCase(),'Farverne er indlæst i kladden. Gem skoleprofilen for at bruge dem.');
    }catch(error){
      if(active&&run===epoch&&choice===colourRevision){
        status(colourErrors[error.message]||(error.message==='colour_file_too_large'
          ?'Farvefilen må højst fylde 2 KB.'
          :'Vælg en JSON-fil med kun hovedfarven (brand) og den mørke farve (brand_dark).'),true);
      }
    }finally{
      if(active&&run===epoch&&choice===colourRevision){
        readingColours=false;colourFile.value='';sync();
      }
    }
  });
  resetColours.onclick=()=>{
    cancelColourRead();
    draftColours(state.defaultColour,'','Grundtemaets farver bruges, når du gemmer.');
  };
  $('profile-logo').addEventListener('change',async()=>{
    const file=$('profile-logo').files[0],run=epoch,choice=++logoRevision;
    readingLogo=Boolean(file);sync();
    if(!file)return;
    try{
      if(file.size>2*1024**2)throw Error('logo_upload_too_large');
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(!active||run!==epoch||choice!==logoRevision)return;
      if(bytes.length<24 || [137,80,78,71,13,10,26,10].some((v,i)=>bytes[i]!==v) ||
        [73,72,68,82].some((v,i)=>bytes[i+12]!==v))throw Error('invalid_logo_png');
      const header=new DataView(bytes.buffer);
      const width=header.getUint32(16),height=header.getUint32(20);
      if(!width||!height)throw Error('invalid_logo_png');
      if(width>2048||height>2048)throw Error('logo_dimensions_exceeded');
      let binary='';
      for(let start=0;start<bytes.length;start+=8192)binary+=String.fromCharCode(...bytes.subarray(start,start+8192));
      const encoded=btoa(binary), image=new Image();
      image.src='data:image/png;base64,'+encoded;
      try{await image.decode();}catch{throw Error('invalid_logo_png');}
      if(!active||run!==epoch||choice!==logoRevision)return;
      logo=encoded;logoMode='replace';dirty=true;
      $('profile-logo-info').textContent=file.name+' · klar til at gemme';
      preview();status('');
    }catch(error){
      if(active&&run===epoch&&choice===logoRevision){
        status(errors[error.message]||'Logoet kunne ikke læses.',true);
        $('profile-logo').value='';
      }
    }finally{
      if(active&&run===epoch&&choice===logoRevision){readingLogo=false;sync();}
    }
  });
  $('profile-remove-logo').onclick=()=>{
    logo=null;logoMode='remove';dirty=true;logoRevision++;
    $('profile-logo').value='';$('profile-logo-info').textContent=logoHelp;
    $('profile-logo').focus();preview();status('Logoet fjernes, når du gemmer.');
  };
  $('school-profile-form').addEventListener('submit',event=>{
    event.preventDefault();
    if(busy||pending||readingLogo||readingColours||!state||$('profile-save').disabled||!event.currentTarget.reportValidity())return;
    const colour=primaryColour.value.trim(), dark=darkColour.value.trim();
    const error=colourError(colour,dark);
    if(error){
      const field=error==='invalid_profile_colour'||error==='profile_colour_too_light'?primaryColour:darkColour;
      field.setAttribute('aria-invalid','true');
      status(colourErrors[error],true);
      field.focus();
      return;
    }
    void save({command_id:crypto.randomUUID(),expected_revision:state.revision,profile:{
      school_name:$('profile-name').value.trim(),colour,dark_colour:dark||null,font:$('profile-font').value,
      logo_mode:logoMode,logo_png:logoMode==='replace'?logo:null,
    }});
  });
  $('profile-refresh').onclick=()=>{if(dirty){$('profile-discard').showModal();$('profile-discard-cancel').focus();}else void load(true);};
  $('profile-discard-confirm').onclick=()=>{$('profile-discard').close();void load(true);};$('profile-discard-cancel').onclick=()=>$('profile-discard').close();
  $('profile-retry').onclick=()=>pending&&void save(pending);
  window.SchoolProfile={start(){if(active)return;active=true;epoch++;if(!state)void load();else sync();},stop(){active=false;epoch++;readingLogo=false;logoRevision++;cancelColourRead();if($('profile-discard').open)$('profile-discard').close();sync();}};
})();

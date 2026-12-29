'use strict';

const maintenanceView=(()=>{
  let data, unitFilter, completed, resident, code, controller, timer, lang;
  const entry=()=>btn('maintPortal','Resident portal','people','residentEntry');
  const actions=()=>`<div class="flex">${owns()?btn('maintAccess','Resident access','lock'):''}${btn('maintCreate','New repair','add','primary')}</div>`;
  const ticket=id=>data.repairs.find(item=>item.id===Number(id));
  const household=id=>data.households.find(h=>h.id===Number(id));
  const timeLabel=unix=>new Date(unix*1000).toLocaleString();
  const byDate=(a,b)=>(a.due||'z').localeCompare(b.due||'z');

  function clear(){
    clearTimeout(timer);
    controller?.abort();
    data=resident=code=controller=timer=undefined;
    unitFilter=null;
    completed=false;
    lang='en';
  }

  async function load(){
    const listing=await api(p.id+'/maintenance');
    if(listing.version!==p.version) throw Error('The property changed. Reopen Maintenance.');
    data=listing;
  }

  async function open(unit=null){
    if(!edits())return;
    dialog.close();
    tab='Maintenance';
    query=''; results=undefined;
    await refresh();
    if(!session||tab!=='Maintenance')return;
    unitFilter=unit;
    render();
    window.scrollTo(0,0);
  }

  function view(){
    if(!data)return `<section class="panel">${empty('Opening repairs…')}</section>`;
    const repairs=unitFilter===null?data.repairs:data.repairs.filter(c=>unitFilter===c.unit);
    const pending=repairs.filter(c=>c.status!=='Completed');
    const overdue=pending.filter(c=>c.due&&c.due<state.today).length;
    const approve=pending.filter(c=>c.quotes.length&&!c.accepted);
    const rows=repairs.filter(c=>completed===(c.status==='Completed'));
    rows.sort(completed?(a,b)=>b.history.at(-1).at.localeCompare(a.history.at(-1).at):byDate);
    return `<div class="repairs"><div class="repairsHead"><h1>Maintenance</h1>
      <p>${unitFilter===null?'Whole building':esc(fmtUnit(unitFilter))} · ${pending.length} open · ${overdue} overdue · ${approve.length} awaiting owner approval</p>
      </div><div class="split"><div>
      <div class="sectionhead">
        <div class="switch">${btn('maintList:open','Open','',completed?'':'chosen')}
          ${btn('maintList:closed','Completed','',completed?'chosen':'')}</div>
        ${unitFilter!==null?btn('maintAll','All units','building','plain'):btn('maintRefresh','Refresh','clock','plain')}
      </div>
      <section class="panel">${rows.map(item=>`<button class="line repairRow" data-action="maintCase:${item.id}">
        <span class="tile blue">${esc(item.unit||'Building')}</span>
        <span><b>${esc(item.title)}</b><small>${esc(item.assignee||'Unassigned')}
          ${item.due?` · <span class="${!completed&&item.due<state.today?'red':''}">Due ${date(item.due)}</span>`:''}</small></span>
        ${tag(item.status,completed?'green':item.status==='Quoted'?'amber':'blue')}${icon('chevron')}</button>`).join('')||
        empty(completed?'No completed repairs in this view.':'No open repairs in this view.')}</section>
      </div>
      <aside><div class="sectionhead"><h2>Quotes to review</h2></div>
        <section class="panel">${approve.map(c=>`<button data-action="maintCase:${c.id}" class="line">${icon('file')}
          <span><b>${esc(c.title)}</b><small>${esc(fmtUnit(c.unit))} · ${plural(c.quotes.length,'quote')}</small></span>${icon('chevron')}</button>`).join('')||
          empty('No quotes need approval.')}</section>
        <div class="sectionhead"><h2>Recent activity</h2></div>
        <section class="panel">${repairs.slice().sort((a,b)=>b.history.at(-1).at.localeCompare(a.history.at(-1).at)).slice(0,5).map(c=>{
          const event=c.history.at(-1);
          return `<button data-action="maintCase:${c.id}" class="line">${icon('clock')}<span><b>${esc(c.title)}</b>
            <small>${esc(event.kind)} · ${esc(event.at.slice(0,16))} UTC</small></span>${icon('chevron')}</button>`;
        }).join('')||empty('No activity in this view.')}</section>
      </aside></div></div>`;
  }

  const photoField=label=>`<label>${label}<input name="photo" type="file" accept="image/png,image/jpeg"><small>JPEG / PNG · 5 MB</small></label>`;
  const message=(label,name='text')=>`<label>${label}<textarea name="${name}" required maxlength="1600" rows="3"></textarea></label>`;
  const detailFields=(titleLabel,bodyLabel,imageLabel)=>field('title',titleLabel,'','required maxlength="120"')+
    message(bodyLabel,'details')+photoField(imageLabel);

  async function raster(file){
    if(!file?.size)return null;
    if(!['image/jpeg','image/png'].includes(file.type)||file.size>5000000)throw Error('Use a JPEG or PNG of up to 5 MB.');
    const bmp=await createImageBitmap(file);
    try{
      const scale=Math.min(1,320/Math.max(bmp.width,bmp.height),Math.sqrt((320*240)/(bmp.width*bmp.height)));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.floor(bmp.width*scale));
      canvas.height=Math.max(1,Math.floor(bmp.height*scale));
      const ctx=canvas.getContext('2d',{alpha:false});
      ctx.fillStyle='white';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bmp,0,0,canvas.width,canvas.height);
      const bytes=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      const hex=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,'0'));
      let pixels='';
      for(let i=0;i<bytes.length;i+=4)pixels+=hex[bytes[i]]+hex[bytes[i+1]]+hex[bytes[i+2]];
      return {width:canvas.width,height:canvas.height,pixels};
    }finally{bmp.close();}
  }

  function timelineHtml(item,portal=false){
    return `<div class="repairHistory">${item.history.map((event,i)=>`<div class="repairEvent">
      <small>${esc(portal?tr(event.kind):event.kind)} · ${esc(event.at)} UTC</small>
      <p>${esc(event.text)}</p>
      ${event.photo?`<canvas role="img" aria-label="${portal?tr('photo'):'Repair photo'}" width="${event.photo.width}" height="${event.photo.height}" data-raster="${i}"></canvas>`:''}
    </div>`).join('')}</div>`;
  }

  function drawPhotos(root,item){
    root.querySelectorAll('[data-raster]').forEach(canvas=>{
      const photo=item.history[Number(canvas.dataset.raster)].photo;
      const ctx=canvas.getContext('2d');
      const image=ctx.createImageData(photo.width,photo.height);
      for(let i=0,j=0;i<photo.pixels.length;i+=6,j+=4){
        const rgb=parseInt(photo.pixels.slice(i,i+6),16);
        image.data[j]=rgb>>16; image.data[j+1]=rgb>>8&255; image.data[j+2]=rgb&255; image.data[j+3]=255;
      }
      ctx.putImageData(image,0,0);
    });
  }

  function create(){
    const targets=data.units.map((unit,i)=>`<option value="unit:${i}" ${unit===unitFilter?'selected':''}>${esc(unit)}</option>`).join('');
    const linked=data.households.filter(h=>data.units.includes(h.unit)).map(h=>`<option value="linked:${h.id}">${esc(h.unit+' · '+h.name)}</option>`).join('');
    modal('New repair',form('maintCreate',`<label>Unit and visibility<select name="target" required>
      <optgroup label="Internal only"><option value="building">Whole property</option>${targets}</optgroup>
      ${linked?`<optgroup label="Share with this household">${linked}</optgroup>`:''}</select></label>
      <small>Linked households can see the title, details, photo and public updates when they have a portal code.</small>`+
      detailFields('Repair title','What needs attention?','Photo (optional)'),'Create repair'));
  }

  function details(item){
    const id=item.id;
    const linked=household(item.tenancy);
    const completed=item.status==='Completed';
    const accepted=item.quotes.find(q=>q.id===item.accepted);
    modal(item.title,`<div class="repairDetail"><div class="flex">${tag(fmtUnit(item.unit),'blue')}${tag(item.status,completed?'green':'blue')}</div>
      <p>${linked?'Shared with '+esc(linked.name):item.tenancy?'Linked to a former tenancy':'Internal only'}</p>
      <div class="split"><section><h2>Repair history</h2>${timelineHtml(item)}
        ${completed?'':`<div class="flex">${btn('maintNote:'+id,'Internal note','add')}
          ${linked?btn('maintReply:'+id,'Reply to resident','people','primary'):''}</div>`}
      </section>
      <aside><h2>Assignment</h2><p>${esc(item.assignee||'Unassigned')}${item.due?' · Due '+date(item.due):''}</p>
        ${completed?'':btn('maintAssign:'+id,item.assignee?'Change assignment':'Assign repair','calendar','plain')}
        <h2 class="spaced">Quotes</h2>
        ${item.quotes.map(q=>`<div class="repairQuote"><b>${esc(q.contractor)}</b> · CHF ${money(q.amount)}
          ${q.id===item.accepted?tag('Approved','green'):''}
          ${owns()&&!completed&&!accepted?btn('maintApprove:'+id+':'+q.id,'Approve quote','check','plain'):''}</div>`).join('')||'<p>No quotes recorded.</p>'}
        ${!accepted&&!completed?btn('maintQuote:'+id,'Add quote','add','plain'):''}
        ${!completed&&item.quotes.length&&!accepted?'<small>Only the owner can approve a quote. Approval is required before completion.</small>':''}
        <footer>${completed?btn('maintReopen:'+id,'Reopen repair','review'):
          (!item.quotes.length||accepted?btn('maintClose:'+id,'Complete repair','check','primary'):'')}</footer>
      </aside></div></div>`,true);
    drawPhotos(dialog,item);
  }

  function access(id){
    if(!owns())return;
    if(!id){
      return modal('Resident access',`<p>Choose a current tenancy to issue a private portal code or manage shared files.</p>
        <section class="panel">${data.households.map(h=>`<button class="line" data-action="maintAccess:${h.id}">
          <span><b>${esc(h.name)}</b><small>${esc(fmtUnit(h.unit))}</small></span>
          ${tag(h.grant?'Active':'No code',h.grant?'green':'')}${icon('chevron')}</button>`).join('')||empty('Add a current tenancy to enable resident access.')}</section>`);
    }
    const h=household(id);
    if(!h)return notify('This tenancy is no longer current.');
    const files=p.docs.filter(d=>d.reviewed&&d.unit===h.unit);
    modal('Resident access',`<h2>${esc(h.name)}</h2><p>${esc(fmtUnit(h.unit))}</p>
      ${h.grant?`<small>Access expires ${esc(timeLabel(h.grant.expires))}</small>
        <div class="sectionhead"><h2>Checked files</h2></div>
        <small>Confirm the names and tenancy dates in the original before sharing.</small>
        ${files.map(d=>{
          const shared=h.grant.files.includes(d.id);
          return `<div class="repairFile"><span>${btn('doc:'+d.id,d.name,'file','plain')}</span>${btn((shared?'maintUnshare:':'maintShare:')+id+':'+d.id,shared?'Withdraw':'Share')}</div>`;
        }).join('')||empty('No checked files for this unit.')}
        <footer>${btn('maintRevoke:'+id,'Revoke access','','plain red')}${btn('maintInvite:'+id,'Replace code','lock')}</footer>`:
        `<p>Give the resident access to linked repairs and files you individually share. The code lasts up to seven days.</p>
        <footer>${btn('maintInvite:'+id,'Issue code','lock','primary')}</footer>`}`);
  }

  async function act(key,x,y){
    if(key==='maintPortal')return portalLogin();
    if(key.startsWith('maintResident'))return residentAction(key,x);
    if(!edits())return;
    if(key==='maintUnit')return open(p.rows[x].unit);
    if(key==='maintPlan')return open(decodeURIComponent(x));
    if(key==='maintRefresh')return open(unitFilter);
    if(key==='maintAccess'&&tab!=='Maintenance')await open();
    if(!session||!data||tab!=='Maintenance')return;
    if(key==='maintAccess')return access(x);
    if(key==='maintList'||key==='maintAll'){
      if(key==='maintAll')unitFilter=null; else completed=x==='closed';
      render();
      $('.repairs .switch .chosen')?.focus({preventScroll:true});
      return;
    }
    if(key==='maintCreate')return create();
    if(key==='maintInvite'||key==='maintRevoke'){
      const h=household(x);
      const revoke=key==='maintRevoke';
      return modal(revoke?'Revoke resident access?':'Issue a private code?',form(key+':'+x,
        `<p>${esc(h.name)} · ${esc(fmtUnit(h.unit))}</p><p>${h.grant?'The previous code will stop working. Replacing it also clears file sharing. ':''}
           ${revoke?'Saved copies of files cannot be recalled.':'Anyone with this code can use the portal for this tenancy. No message will be sent.'}</p>`,revoke?'Revoke access':'Issue code'));
    }
    if(key==='maintShare'||key==='maintUnshare'){
      const share=key==='maintShare';
      const h=household(x);
      return modal(share?'Share the original?':'Withdraw the original?',form(key+':'+x,
        `<p>${esc(doc(y).name)} · ${esc(h.unit)} · ${esc(h.name)}</p><input type="hidden" name="file" value="${y}">
           <p>${share?'Anyone with this household code will be able to download the complete original.':'Downloaded copies will remain with the resident.'}</p>`,
        share?'Share original':'Withdraw original'));
    }
    const item=ticket(x);
    if(!item)return;
    const type=key+':'+x;
    if(key==='maintCase')return details(item);
    if(key==='maintAssign')return modal('Assign repair',form(type,
      field('assignee','Responsible person or contractor',item.assignee,'required maxlength="120"')+
      field('due','Due date',item.due,'type="date" required')+'<small>No external message will be sent.</small>','Save assignment'));
    if(key==='maintQuote')return modal('Add quote',form(type,
      field('contractor','Contractor','','required maxlength="120"')+field('amount','Quoted total · CHF','','required inputmode="decimal"'),'Save quote'));
    if(key==='maintApprove'){
      const q=item.quotes.find(v=>v.id===Number(y));
      return modal('Approve quote?',form(type,`<p>${esc(q.contractor)} · CHF ${money(q.amount)}</p>
        <input type="hidden" name="quote" value="${q.id}"><p>You can approve one quote for this repair. No order or payment will be sent.</p>`,'Approve quote'));
    }
    if(key==='maintReply'||key==='maintNote'){
      const shared=key==='maintReply';
      return modal(shared?'Reply to resident':'Internal note',form(type,
        message(shared?'Visible to this household':'Visible to the management team')+photoField('Photo (optional)'),shared?'Post reply':'Save note'));
    }
    if(key==='maintClose'||key==='maintReopen'){
      const close=key==='maintClose';
      return modal(close?'Complete repair':'Reopen repair',form(type,
        message(close?'Resolution':'Reason')+(item.tenancy?'<small>This update will be visible to the linked household.</small>':''),
        close?'Mark completed':'Reopen'));
    }
  }

  async function submitForm(key,id,fields,f){
    if(key.startsWith('maintResident'))return residentSubmit(key,id,fields,f);
    if(!data||!edits()||tab!=='Maintenance')return;
    const photo=await raster(f.elements.photo?.files[0]);
    if(!session)return;
    let body;
    const tid=Number(id);
    switch(key){
      case 'maintCreate':{
        const [type,index]=fields.target.split(':');
        const h=type==='linked'?household(index):null;
        const unit=h?h.unit:type==='unit'?data.units[index]:'';
        body={op:'create',unit,tenancy:h?.id,title:fields.title,details:fields.details,photo};
        break;
      }
      case 'maintAssign':body={op:'assign',id:tid,assignee:fields.assignee,due:fields.due};break;
      case 'maintQuote':body={op:'quote',id:tid,contractor:fields.contractor,amount:fields.amount};break;
      case 'maintApprove':body={op:'approve',id:tid,quote:Number(fields.quote)};break;
      case 'maintReply':case 'maintNote':body={op:'note',id:tid,text:fields.text,public:key==='maintReply',photo};break;
      case 'maintClose':body={op:'close',id:tid,resolution:fields.text};break;
      case 'maintReopen':body={op:'reopen',id:tid,reason:fields.text};break;
      case 'maintInvite':body={op:'invite',tenancy:tid};break;
      case 'maintRevoke':body={op:'revoke',tenancy:tid};break;
      case 'maintShare':case 'maintUnshare':body={op:'share',tenancy:tid,file:Number(fields.file),enabled:key==='maintShare'};break;
      default:return;
    }
    const result=await api(p.id+'/maintenance',body);
    const previous=unitFilter;
    dialog.close();
    await refresh();
    if(!session||tab!=='Maintenance'||!data)return;
    if(result.code){
      return modal('Private resident code',`<p>Use the Resident portal button on the sign-in page. Keep this code private. You can view it only once.</p>
        <label>Access code<textarea rows="5" readonly autocomplete="off" spellcheck="false">${esc(result.code)}</textarea></label>
        <small>Expires ${esc(timeLabel(result.expires))}</small>
        <footer>${btn('maintAccess:'+tid,'Manage shared files','file','primary')}</footer>`);
    }
    if(['share','revoke'].includes(body.op))return access(tid);
    const item=ticket(result.id);
    unitFilter=previous===item.unit?previous:null;
    completed=item.status==='Completed';
    render();
    details(item);
  }


  const languages=['en','de','fr','it'];
  const copy={
    portal:['Resident portal','Mieterportal','Portail locataire','Portale inquilini'],
    requests:['My repairs','Meine Reparaturen','Mes réparations','Le mie riparazioni'],
    login:['Open portal','Portal öffnen','Ouvrir le portail','Apri il portale'],
    secret:['Resident code','Zugangscode','Code d’accès','Codice di accesso'],
    hint:['Enter the private code from your property manager.','Geben Sie den persönlichen Code Ihrer Verwaltung ein.','Saisissez le code privé fourni par votre régie.','Inserisca il codice privato fornito dalla gestione.'],
    warning:['Local test only. Use fictional records.','Lokaler Test. Nur fiktive Daten verwenden.','Test local. Utilisez uniquement des données fictives.','Test locale. Utilizzi solo dati fittizi.'],
    staff:['Staff sign-in','Anmeldung für Verwaltung','Connexion de la régie','Accesso amministrazione'],
    logout:['Sign out','Abmelden','Se déconnecter','Esci'],
    expires:['Access until','Zugang bis','Accès jusqu’au','Accesso fino al'],
    report:['Report a repair','Schaden melden','Signaler un problème','Segnala un guasto'],
    unit:['Unit','Einheit','Logement','Alloggio'],
    files:['Shared files','Geteilte Dateien','Fichiers partagés','File condivisi'],
    none:['No files shared.','Noch keine Dateien.','Aucun fichier partagé.','Nessun file condiviso.'],
    empty:['No repairs reported.','Noch keine Meldungen.','Aucune demande.','Nessuna segnalazione.'],
    title:['Title','Titel','Titre','Titolo'],
    problem:['What needs attention?','Was ist passiert?','Que faut-il réparer ?','Che cosa va riparato?'],
    photo:['Photo (optional)','Foto (optional)','Photo (facultative)','Foto (facoltativa)'],
    reply:['Reply','Antworten','Répondre','Rispondi'],
    text:['Message','Nachricht','Message','Messaggio'],
    back:['All repairs','Alle Reparaturen','Toutes les réparations','Tutte le riparazioni'],
    refresh:['Refresh','Aktualisieren','Actualiser','Aggiorna'],
    create:['Submit request','Meldung speichern','Envoyer la demande','Invia la richiesta'],
    retained:['Your team can read the original text and photo in Annixe. No external notification is sent.','Ihre Verwaltung kann den Originaltext und das Foto in Annixe lesen. Es wird keine externe Nachricht versandt.','Votre régie pourra lire le texte original et voir la photo dans Annixe. Aucune notification externe ne sera envoyée.','La gestione potrà leggere il testo originale e vedere la foto in Annixe. Non verranno inviate notifiche esterne.'],
    access:['This code is unavailable. Check it or ask your property manager for a new one.','Der Code ist ungültig. Prüfen Sie ihn oder fordern Sie einen neuen an.','Code indisponible. Vérifiez-le ou demandez un nouveau code à la régie.','Codice non disponibile. Lo verifichi o ne richieda uno nuovo.'],
    stale:['The record changed. Refresh before retrying.','Eintrag geändert. Bitte zuerst aktualisieren.','Le dossier a changé. Actualisez la page.','Dati cambiati. Aggiorni la pagina.'],
    invalid:['Check the details and photo, then try again.','Angaben und Foto prüfen und erneut versuchen.','Vérifiez les données et la photo, puis réessayez.','Controlli i dati e la foto e riprovi.'],
    failure:['Service unavailable. Refresh before trying again.','Dienst derzeit nicht verfügbar. Bitte zuerst aktualisieren.','Service indisponible. Actualisez la page avant de réessayer.','Servizio non disponibile. Aggiorni prima di riprovare.'],
    Resident:['Resident','Mietpartei','Locataire','Inquilino'],
    Management:['Management','Verwaltung','Régie','Gestione'],
    Reported:['Reported','Gemeldet','Signalé','Segnalato'],
    Assigned:['Assigned','Zugewiesen','Attribué','Assegnato'],
    Quoted:['Quote received','Offerte erhalten','Devis reçu','Preventivo ricevuto'],
    Approved:['Approved','Genehmigt','Approuvé','Approvato'],
    Completed:['Completed','Erledigt','Terminé','Completato'],
    Reopened:['Reopened','Wieder geöffnet','Rouvert','Riaperto']
  };
  const tr=key=>copy[key]?.[languages.indexOf(lang)]||key;
  const languagePicker=()=>`<div class="switch repairLanguages">${languages.map(l=>btn('maintResidentLanguage:'+l,l.toUpperCase(),'',l===lang?'chosen':'')).join('')}</div>`;

  function portalLogin(error=''){
    if(session)return;
    const selected=lang;
    clear();
    if(languages.includes(selected))lang=selected;
    controller=new AbortController();
    shell.innerHTML=`<main class="signIn resident" lang="${lang}">
      <div class="brand"><img alt="" src="/static/mark.svg">Annixe</div>
      <section class="panel">
        ${languagePicker()}
        <h1>${tr('portal')}</h1><p>${tr('hint')}</p>
        <form data-type="maintResidentLogin" method="post" autocomplete="off">
          <label>${tr('secret')}<input id="residentCode" type="password" autocomplete="off" required maxlength="4096" spellcheck="false"></label>
          <div id="residentError" class="red" role="alert">${esc(error)}</div>
          <button class="primary">${tr('login')}</button>
        </form>
      </section>
      ${btn('signout',tr('staff'),'lock')}
      <small>${tr('warning')}</small>
    </main>`;
    $('#residentCode').focus();
  }

  function residentScreen(content,language=false){
    if(!resident||session)return;
    shell.innerHTML=`<main class="resident residentPage" lang="${lang}">
      <div class="strip"><div class="brand"><img alt="" src="/static/mark.svg">Annixe</div>
        <div class="flex">${language?languagePicker():''}${btn('signout',tr('logout'),'lock','quiet')}</div>
      </div>
      <div class="eyebrow">${tr('portal')} · ${tr('unit')} ${esc(resident.unit)}</div>
      <div id="residentError" class="red" role="alert"></div>
      ${content}
      <div class="bottom"><small>${tr('warning')}</small><small>${tr('expires')} ${esc(new Date(resident.expires*1000).toLocaleString(lang))}</small></div>
    </main>`;
    window.scrollTo(0,0);
  }

  function residentHome(){
    residentScreen(`<div class="sectionhead"><h1>${tr('requests')}</h1>
        <div class="flex">${btn('maintResidentRefresh',tr('refresh'),'clock','plain')}${btn('maintResidentCreate',tr('report'),'add','primary')}</div></div>
      <section class="panel">
        ${[...resident.repairs].reverse().map(c=>`<button data-action="maintResidentCase:${c.id}" class="line">
          <span><b>${esc(c.title)}</b><small>${esc(c.history.at(-1).at)} UTC</small></span>
          ${tag(tr(c.status),c.status==='Completed'?'green':'blue')}${icon('chevron')}</button>`).join('')||empty(tr('empty'))}
      </section>
      <div class="sectionhead"><h2>${tr('files')}</h2></div>
      <section class="panel">
        ${resident.files.map(f=>`<button data-action="maintResidentFile:${f.id}" class="line">${icon('file')}<span>${esc(f.name)}</span>${icon('export')}</button>`).join('')||empty(tr('none'))}
      </section>`,true);
  }

  function residentDetail(id){
    const item=resident.repairs.find(r=>r.id===Number(id));
    if(!item)return residentHome();
    residentScreen(`${btn('maintResidentRefresh',tr('back'),'chevron','plain')}
      <div class="sectionhead"><h2>${esc(item.title)}</h2>${tag(tr(item.status),'blue')}</div>
      <section class="panel repairResidentPanel">${timelineHtml(item)}
      ${item.status!=='Completed'?`<form data-type="maintResidentReply:${item.id}" autocomplete="off">
        ${message(tr('text'))}${photoField(tr('photo'))}<small>${tr('retained')}</small>
        <footer><button class="primary">${tr('reply')}</button></footer></form>`:''}</section>`);
    drawPhotos(shell,item);
  }

  async function portalApi(body){
    const signal=controller.signal;
    const output=await fetch('/api/resident',{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',signal,
      headers:{'Content-Type':'application/json','X-Housefile':'1',Authorization:'Resident '+code},body:JSON.stringify(body)});
    signal.throwIfAborted();
    if(!output.ok)throw Object.assign(new Error(),{status:output.status});
    const response=await (body.op==='file'?output.blob():output.json());
    signal.throwIfAborted();
    return response;
  }

  function portalError(e){
    if(session||e?.name==='AbortError'||!controller)return;
    if(!resident||[401,403].includes(e.status))return portalLogin(tr('access'));
    const message=tr([404,409].includes(e.status)?'stale':e.status===400||!e.status?'invalid':'failure');
    const alert=$('#residentError');
    if(alert){alert.textContent=message;alert.scrollIntoView({block:'nearest'});}
  }

  async function reloadPortal(id){
    resident=await portalApi({op:'view'});
    clearTimeout(timer);
    const remaining=resident.expires*1000-Date.now();
    if(remaining<=0)return portalLogin(tr('access'));
    timer=setTimeout(()=>portalLogin(tr('access')),remaining);
    if(id)residentDetail(id);else residentHome();
  }

  async function residentAction(key,x){
    if(session||!controller)return;
    try{
      if(key==='maintResidentLanguage'&&languages.includes(x)){
        lang=x;
        return resident?residentHome():portalLogin();
      }
      if(!resident)return;
      if(key==='maintResidentRefresh')return await reloadPortal();
      if(key==='maintResidentCase')return await reloadPortal(x);
      if(key==='maintResidentCreate')return residentScreen(`${btn('maintResidentRefresh',tr('back'),'chevron','plain')}
        <h2 class="spaced">${tr('report')}</h2>
        <section class="panel repairResidentPanel"><form data-type="maintResidentCreate" autocomplete="off">
        ${detailFields(tr('title'),tr('problem'),tr('photo'))}<small>${tr('retained')}</small>
        <footer><button class="primary">${tr('create')}</button></footer></form></section>`);
      if(key==='maintResidentFile'){
        const file=resident.files.find(f=>f.id===Number(x));
        if(!file)return;
        const blob=await portalApi({op:'file',file:file.id});
        const a=document.createElement('a');
        a.href=URL.createObjectURL(blob);
        a.download=file.name;
        downloads.add(a.href);
        a.click();
        setTimeout(()=>{URL.revokeObjectURL(a.href);downloads.delete(a.href);},5000);
      }
    }catch(e){portalError(e);}
  }

  async function residentSubmit(key,id,fields,f){
    if(session||!controller)return;
    try{
      if(key==='maintResidentLogin'){
        const input=$('#residentCode');
        code=input.value.trim();
        input.value='';
        if(!/^[\da-f]+$/i.test(code))return portalLogin(tr('access'));
        return await reloadPortal();
      }
      if(!resident)return;
      const signal=controller.signal;
      const photo=await raster(f.elements.photo?.files[0]);
      signal.throwIfAborted();
      const sequence=resident.sequence;
      const result=await portalApi(key==='maintResidentCreate'?
        {op:'create',sequence,title:fields.title,details:fields.details,photo}:
        {op:'reply',sequence,id:Number(id),text:fields.text,photo});
      await reloadPortal(result.id);
    }catch(e){portalError(e);}
  }

  return {clear,load,open,view,actions,entry,act,submitForm};
})();

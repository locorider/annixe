'use strict';

const servicesView = (() => {
  const categories={cleaning:'Cleaning',gardening:'Gardening',plumbing:'Plumbing',
    electrical:'Electrical',heating:'Heating',lift:'Lift',security:'Security',
    insurance:'Insurance',management:'Management',other:'Other'};
  const intervals={once:'One visit',weekly:'Weekly',fortnightly:'Every two weeks',
    monthly:'Monthly',quarterly:'Quarterly',yearly:'Yearly'};
  let data, pid, mode, search;
  const active=()=>owns() && data && pid===p.id && data.version===p.version;
  const supplier=id=>data.suppliers.find(s=>s.id===Number(id));
  const contract=id=>data.contracts.find(c=>c.id===Number(id));
  const linked=id=>data.contracts.filter(c=>c.supplier_id===Number(id));
  const missing=c=>data.missing_documents.includes(c.id);
  const chf=cost=>'CHF '+money(cost);
  const available=()=>data.suppliers.length>0;
  const shortDate=d=>d?date(d):'Unscheduled';
  const text=(name,label,value,required=false)=>field(name,label,value,
    'maxlength="120"'+(required?' required':''));
  const pick=(name,label,items,value,required=true)=>`<label>${label}
    <select name="${name}" ${required?'required':''}>${items.map(([id,title])=>
      `<option value="${esc(id)}" ${id===value?'selected':''}>${esc(title)}</option>`).join('')}</select></label>`;
  const mailButton=(s,c)=>s.email?btn('svcMail:'+s.id+(c?':'+c.id:''),'Prepare email','file'):'';
  const match=s=>s.toLocaleLowerCase().includes(search);
  const supplierMatch=s=>match([s.name,s.contact,s.phone,s.email,categories[s.category]].join(' '));
  const contractMatch=c=>match(c.title)||supplierMatch(supplier(c.supplier_id));

  function clear() {
    data=pid=undefined;
    mode='all';
    search='';
  }

  async function load() {
    clear();
    if (!owns()) return;
    const id=p.id, listing=await api(id+'/services');
    if (!owns()||id!==p.id) return;
    if (listing.version!==p.version) throw Error('The register changed. Reopen Services.');
    data=listing;
    pid=id;
    data.suppliers.sort((a,b)=>a.name.localeCompare(b.name));
    data.contracts.sort((a,b)=>(a.next||'z').localeCompare(b.next||'z')||a.title.localeCompare(b.title));
  }

  function actions() {
    if (!active()) return '';
    return `<div class="flex svcActions">
      ${btn('svcAddSupplier','Add supplier','add',available()?'':'primary')}
      ${available()?btn('svcAddContract','Add contract','add','primary'):''}</div>`;
  }

  function dayTile(d) {
    if (!d) return `<span class="svcCalendar">${icon('calendar')}</span>`;
    const [day,month]=date(d).split(' ');
    return `<span aria-hidden="true" class="svcCalendar ${d<data.today?'svcPast':''}">
      <small>${month}</small><strong>${day}</strong></span>`;
  }

  function contractRow(c,event) {
    const s=supplier(c.supplier_id);
    const when=event?event.date:c.next;
    const due=event?.kind==='renewal'?'Renewal':'Service';
    const badge=when && when<data.today?tag('Overdue','rose'):when===data.today?tag('Today','amber'):'';
    return `<button class="line svcRow" data-action="svcContract:${c.id}">
      ${dayTile(when)}
      <span><b>${esc(c.title)}</b><small>${esc(s.name)} · ${intervals[c.interval]}</small>
        <small>${due} · ${shortDate(when)}</small></span>
      <span class="svcAmount">${chf(c.cost)}<small>Per visit</small></span>
      <span class="svcAlerts">${badge}${missing(c)?tag('File missing','amber'):''}</span>
      ${icon('chevron')}</button>`;
  }

  function supplierRow(s) {
    const initials=s.name.split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]).join('').toUpperCase();
    return `<button class="line svcSupplier" data-action="svcSupplier:${s.id}">
      <span class="svcMonogram">${esc(initials)}</span>
      <span><b>${esc(s.name)}</b><small>${categories[s.category]} · ${plural(linked(s.id).length,'contract')}</small>
      ${s.contact||s.phone?`<small>${esc(s.contact||s.phone)}</small>`:''}</span>${icon('chevron')}</button>`;
  }

  function lists() {
    const all=data.contracts.filter(contractMatch);
    const dates=data.due.filter(d=>contractMatch(contract(d.contract_id)));
    const events=mode==='renewal'?dates.filter(d=>d.kind==='renewal'):dates;
    const rows=mode==='all'?all.map(c=>contractRow(c)):events.map(d=>contractRow(contract(d.contract_id),d));
    const suppliers=data.suppliers.filter(s=>supplierMatch(s)||all.some(c=>c.supplier_id===s.id));
    const tabs=[['all','Contracts',all.length],['due','Due soon',dates.length],
      ['renewal','Renewals',dates.filter(d=>d.kind==='renewal').length]];
    const none=search?'No matching entries.':mode!=='all'?'Nothing due through '+date(data.through)+'.':
      available()?'Add a contract to track visits, costs and renewal dates.':'Add a supplier first, then link a service contract.';
    return `<div><div class="sectionhead">
      <div class="switch" aria-label="Contract views" role="group">${tabs.map(([id,label,n])=>
        `<button data-action="svcMode:${id}" class="${mode===id?'chosen':''}" aria-pressed="${mode===id}">${label} <span>${n}</span></button>`).join('')}</div>
      </div>
      <section class="panel" aria-label="Service contracts">
        ${mode==='all'?'':`<small class="svcThrough">Overdue and upcoming dates through ${date(data.through)}</small>`}
        ${rows.join('')||empty(none)}
      </section>
      </div>
      <aside><div class="sectionhead"><h2>Suppliers</h2><small>${suppliers.length} listed</small></div>
        <section class="panel">${suppliers.map(supplierRow).join('')||
          empty(available()?'No matching suppliers.':'No suppliers for this building yet.')}</section>
      </aside>`;
  }

  function view() {
    if (!active()) return empty('Opening services…');
    const late=data.due.filter(d=>d.date<data.today).length;
    return `<section class="svc">
      <div class="svcHeading"><div><h1>Services</h1>
        <p>${plural(data.contracts.length,'contract')} · ${late?plural(late,'overdue date')+' · ':''}${plural(data.due.length-late,'date')} due within 30 days</p>
        </div>
        <label class="svcSearch">${icon('search')}<input type="search" id="svcSearch" aria-label="Find a supplier or contract" placeholder="Supplier or contract" maxlength="120" value="${esc(search)}"></label>
      </div>
      <div id="svcLists" class="split">${lists()}</div>
    </section>`;
  }

  document.addEventListener('input',e=>{
    if (e.target.id!=='svcSearch'||!active()) return;
    search=e.target.value.trim().toLocaleLowerCase();
    $('#svcLists').innerHTML=lists();
  });

  function supplierForm(s) {
    modal(s?'Edit supplier':'Add supplier',form('svcSupplierForm:'+(s?.id||''),
      text('name','Supplier name',s?.name,true)+
      pick('category','Category',Object.entries(categories),s?.category||'cleaning')+
      text('contact','Contact person',s?.contact)+
      field('email','Email',s?.email,'type="email" maxlength="254"')+
      field('phone','Phone',s?.phone,'type="tel" maxlength="40"')+
      '<small>Contact details are optional. Only property owners can see this directory.</small>',
      'Save supplier'));
  }

  function supplierDetail(s) {
    const contracts=linked(s.id);
    modal(s.name,`<div class="svcDetail">
      ${tag(categories[s.category],'blue')}
      <p>${[s.contact,s.email,s.phone].filter(Boolean).map(esc).join('<br>')||'No contact details recorded.'}</p>
      <div class="svcButtons">${mailButton(s)}${btn('svcEditSupplier:'+s.id,'Edit supplier','review')}</div>
      <div class="sectionhead"><h2>Contracts</h2>${btn('svcAddContract:'+s.id,'Add contract','add','plain')}</div>
      ${contracts.map(c=>`<button class="line" data-action="svcContract:${c.id}">
        <span><b>${esc(c.title)}</b><small>${shortDate(c.next)}</small></span>${icon('chevron')}</button>`).join('')||
          empty('No contracts linked.')}
      ${contracts.length?'<small>Reassign or remove linked contracts before removing this supplier.</small>':
        btn('svcRemoveSupplier:'+s.id,'Remove supplier','','plain red')}
    </div>`);
  }

  function contractForm(c,supplierId) {
    const files=[['','No document'],...p.docs.map(d=>[d.id,d.name+(d.reviewed?'':' · Needs review')])];
    const suppliers=data.suppliers.map(s=>[s.id,s.name]);
    if(suppliers.length>1) suppliers.unshift(['','Select a supplier']);
    const supplierIdChoice=c?.supplier_id||Number(supplierId)||suppliers[0][0];
    modal(c?'Edit contract':'Add contract',form('svcContractForm:'+(c?.id||''),
      text('title','Contract title',c?.title,true)+
      pick('supplier_id','Supplier',suppliers,supplierIdChoice)+
      `<div class="svcFields">
        ${pick('interval','Frequency',Object.entries(intervals),c?.interval||'weekly')}
        ${field('cost','Cost per visit · CHF',c?.cost,'required inputmode="decimal" maxlength="11"')}
        ${field('next','Next service',c?.next,'type="date"')}
        ${field('renewal','Renewal date',c?.renewal,'type="date"')}
      </div>`+
      pick('document_id','Supporting document',files,c?.document_id||'',false)+
      (c&&missing(c)?'<small class="red">The linked file is missing. Choose another file or save to clear the link.</small>':'')+
      '<small>Use a renewal date to track the deadline separately from visits. A completed visit leaves the ledger unchanged.</small>',
      'Save contract'));
    const fields=dialog.querySelector('form').elements;
    const sync=()=>{fields.next.required=fields.interval.value!=='once';};
    fields.interval.addEventListener('change',sync);
    sync();
  }

  function contractDetail(c) {
    const s=supplier(c.supplier_id), file=c.document_id&&doc(c.document_id);
    const pair=(label,value)=>`<div><small>${label}</small><b>${value}</b></div>`;
    modal(c.title,`<div class="svcDetail">
      ${btn('svcSupplier:'+s.id,s.name,'people','plain')}
      <div class="svcStats">
        ${pair('Next service',shortDate(c.next))}${pair('Renewal',c.renewal?date(c.renewal):'No date')}
        ${pair('Frequency',intervals[c.interval])}${pair('Cost per visit',chf(c.cost))}
      </div>
      ${file?btn('doc:'+file.id,file.name,'file','plain')+(file.reviewed?'':tag('Needs review','amber')):
        missing(c)?'<p class="red">Linked file missing. Edit the contract to replace it.</p>':'<p>No supporting file linked.</p>'}
      <div class="svcButtons">
        ${c.next?btn('svcLog:'+c.id,'Log service','check','primary'):''}
        ${btn('svcEditContract:'+c.id,'Edit contract','review') }${mailButton(s,c)}
      </div>
      <div class="sectionhead"><h2>Visits</h2><small>${c.visits.length} recorded</small></div>
      ${c.visits.slice().reverse().map(v=>`<div class="svcVisit">
        <b>${date(v.date)}</b> · ${esc(v.supplier)} · ${chf(v.cost)}
        <small>Scheduled for ${date(v.scheduled)}</small>${v.note?`<p>${esc(v.note)}</p>`:''}</div>`).join('')||
        empty('No visits recorded yet.')}
      ${btn('svcRemoveContract:'+c.id,'Remove contract','','plain red')}
    </div>`);
  }

  function mail(s,c) {
    if (!s?.email) return;
    const topic=c?.title||categories[s.category];
    const line=c?.next?'Could you confirm the visit scheduled for '+date(c.next)+'?':'Could we arrange a time to discuss this service?';
    const body=`Hello${s.contact?' '+s.contact:''},\n\n${line}\n\nThank you.`;
    modal('Prepare email',`<div class="svcDetail">
      <p>To · ${esc(s.email)}</p>
      ${field('subject','Subject',topic+' · '+p.name,'maxlength="250" id="svcSubject"')}
      <label>Message<textarea rows="6" id="svcMessage" maxlength="1200">${esc(body)}</textarea></label>
      <small>Review the text here, then send it from your mail app. Annixe sends no email.</small>
      <footer>${btn('close','Cancel')}<a id="svcCompose" class="svcLink">Open mail app</a></footer>
    </div>`);
    const update=()=>{
      const address=s.email.split('@').map(encodeURIComponent).join('@');
      const subject=encodeURIComponent($('#svcSubject').value);
      const body=encodeURIComponent($('#svcMessage').value.replace(/\r?\n/g,'\r\n'));
      $('#svcCompose').href=`mailto:${address}?subject=${subject}&body=${body}`;
    };
    dialog.querySelector('.svcDetail').addEventListener('input',update);
    update();
  }

  function act(key,x,y) {
    if (!active()) return;
    switch(key) {
      case 'svcMode':
        mode=x;
        $('#svcLists').innerHTML=lists();
        $('#svcLists [aria-pressed=true]').focus({preventScroll:true});
        break;
      case 'svcAddSupplier': return supplierForm();
      case 'svcEditSupplier': return supplierForm(supplier(x));
      case 'svcSupplier': return supplierDetail(supplier(x));
      case 'svcAddContract': return contractForm(null,x);
      case 'svcEditContract': return contractForm(contract(x));
      case 'svcContract': return contractDetail(contract(x));
      case 'svcMail': return mail(supplier(x),contract(y));
      case 'svcLog': {
        const c=contract(x);
        return modal('Log service',form('svcComplete:'+x,
          `<p>${esc(c.title)} · Scheduled for ${date(c.next)}</p>`+
          field('date','Visit date',data.today,`required type="date" max="${data.today}"`)+
          '<label>Visit notes<textarea name="note" rows="3" maxlength="300"></textarea></label>'+
          `<small>${c.interval==='once'?'This clears the next service date.':'The schedule advances one interval from the planned date.'} This records a visit only.</small>`,
          'Save visit'));
      }
      case 'svcRemoveSupplier': return modal('Remove supplier?',form('svcRemoveSupplier:'+x,
        `<p>This removes ${esc(supplier(x).name)} and its contact details from this property.</p>`,'Remove supplier'));
      case 'svcRemoveContract': return modal('Remove contract?',form('svcRemoveContract:'+x,
        `<p>This removes ${esc(contract(x).title)} and ${plural(contract(x).visits.length,'recorded visit')}. The supplier and linked document stay in Annixe.</p>`,'Remove contract'));
    }
  }

  async function submitForm(key,id,values) {
    if (!active()) throw Error('Reopen Services before saving.');
    const ops={svcSupplierForm:'supplier',svcContractForm:'contract',svcComplete:'complete',
      svcRemoveSupplier:'remove_supplier',svcRemoveContract:'remove_contract'};
    if (!ops[key]) throw Error('Unknown service operation.');
    const input={...values,op:ops[key]};
    if (id) input.id=Number(id);
    if (key==='svcContractForm') {
      input.supplier_id=Number(values.supplier_id);
      input.document_id=Number(values.document_id)||null;
    }
    await api(pid+'/services',input);
    dialog.close();
    await refresh();
    if (active()) notify(key==='svcComplete'?'Visit recorded':'Saved');
  }

  return {clear,load,view,actions,act,submitForm};
})();

'use strict';

const workspace = (() => {
  let inventory=[], comparisons, directory, facet, term, page, layout, group, question;
  const windowCount = 6;
  const pageSize = 48;
  const firstWindow = () => group * windowCount;
  function clear() {
    if (rust) {buildingView.clear();maintenanceView.clear();financeView.clear();forecastView.clear();accountingView.clear();auditView.clear();workflowView.clear();servicesView.clear();mailView.clear();}
    inventory=[];
    comparisons = directory = question = undefined;
    facet = 'All';
    term = '';
    page = group = 0;
    layout = 'List';
  }

  const perPage=6;
  function matchingProperties() {
    return listings().filter(x=>[x.name,x.city,x.owner,x.manager].some(v=>v.toLowerCase().includes(term.toLowerCase())));
  }
  async function openPortfolio() {
    dialog.close();
    query=''; results=undefined;
    tab='Portfolio';
    await refresh();
    if (session) await comparePage(0,'');
  }
  async function comparePage(index,needle) {
    term=needle;
    page=index;
    const ids=matchingProperties().slice(page*perPage,(page+1)*perPage)
      .filter(x=>!sharedFiles(x)).map(x=>x.id);
    comparisons=undefined;
    render();
    try {
      comparisons=ids.length?(await api('portfolio',{ids})).summaries:[];
    } catch (err) {
      comparisons=null;
      throw err;
    } finally {
      render();
      window.scrollTo(0,0);
    }
  }

  function propertyRow(x) {
    const summary=comparisons?.find(s=>s.id===x.id);
    const n=summary?.units, flags=summary?.flagged;
    const meter=n?`<svg class="meter" viewBox="0 0 100 5" preserveAspectRatio="none" aria-hidden="true">
      <rect width="100" height="5" fill="#a7c4ef"/><rect width="${100*flags/n}" height="5" fill="#ce8034"/></svg>`:'';
    const checks=!summary?(sharedFiles(x)?'Shared documents':comparisons===null?'Unavailable':'Reading…'):
      n?`${flags} of ${n} flagged`:'No rent roll';
    return `<button class="estateRow" data-action="pick:${x.id}">
      <span class="estateName">${icon('building')}<span><b>${esc(x.name)} · ${esc(x.city)}</b>
        <small>${sharedFiles(x)?accessLabel(x):esc(x.owner)+' · '+esc(x.manager)}</small></span></span>
      <span class="meterLabel">${checks}${meter}</span>
      <span class="price" data-label="${n?' / mo':''}">${n?'CHF '+money(summary.monthly_chf):'—'}</span>
      <span>${plural(x.document_count,'file')}</span>
      <span class="taskCount" data-label="${summary?(summary.open_tasks===1?' follow-up':' follow-ups'):''}">${summary?summary.open_tasks+' open':'—'}</span>${icon('chevron')}
    </button>`;
  }

  function portfolio() {
    const matches=matchingProperties();
    const offset=page*perPage, slice=matches.slice(offset,offset+perPage);
    return `<div class="strip"><h1>Portfolio</h1>${btn('new','Add property','add','primary')}</div>
      ${listings().length?`<div class="sectionhead estateHead"><h2>${plural(matches.length,'property','properties')}</h2>
        <form class="flex" data-type="portfolioSearch" autocomplete="off">
          <input type="search" aria-label="Filter properties" name="filter" placeholder="Address, city, owner or manager" maxlength="120" value="${esc(term)}">
          <button>${icon('search')} Find</button>${term?btn('resetPortfolio','Clear','','plain'):''}
        </form></div>`:''}
      <section class="panel">
        ${slice.length?`<div class="estateRow headings"><span>Property</span><span>Unit checks</span>
          <span>Monthly net rent</span><span>Documents</span><span>Follow-ups</span></div>
          ${slice.map(propertyRow).join('')}`:
          empty(term?'No properties found.':allowed('new')?'Add your first property to start a review.':'No properties have been shared with you.')}
        ${matches.length>perPage?`<div class="step">
          <button data-action="properties:-1" ${page===0?'disabled':''}>Previous</button>
          <small>${offset+1}–${offset+slice.length} of ${matches.length}</small>
          <button data-action="properties:1" ${offset+perPage>=matches.length?'disabled':''}>Next</button></div>`:''}
      </section>
      ${comparisons===null?btn('retryCompare','Retry comparison','','plain'):''}
      ${slice.some(x=>!sharedFiles(x))?'<small class="explain">Amber shows the share of reported units with open checks. Monthly net rent comes from the supplied roll.</small>':''}`;
  }


  function nav(names) {
    const secondary = ['Portfolio','Documents','Follow-ups','Report','History','Maintenance','Finance'];
    const compact = names.length > 4;
    const buttons = names.filter(t=>!['Report','History','Finance','Workflows','Services','Follow-ups'].includes(t)).map(t => {
      const hide = compact && secondary.includes(t);
      const title = t==='Handover' ? 'Overview' : t;
      return `<button class="${t===tab?'active ':''}${hide?'secondary':''}" ${t===tab?'aria-current="page"':''} data-action="tab:${t}">${title}</button>`;
    });
    if (compact) {
      const selected=['Finance','Forecast','Accounting','Workflows','Services','Follow-ups','Report','History'].includes(tab);
      buttons.push(btn('more',['Forecast','Accounting'].includes(tab)?'Finance':selected?tab:'More','down',selected?'moreMenu active':'moreMenu'));
    }
    return buttons.join('');
  }

  const tone = r => r.status==='Mismatch'?'variance':r.issues.length?'flag':'pass';
  const description = r => r.issues.map(issueName).join(' · ') || 'Checks passed';
  const symbol = r => ({variance:'alert',flag:'file',pass:'check'})[tone(r)];
  const lookup = (id, placeholder, value) => `<label class="lookup">${icon('search')}<input id="${id}" type="search" autocomplete="off" spellcheck="false" placeholder="${placeholder}" aria-label="${placeholder}" value="${esc(value)}"></label>`;
  const switcher = (action, values, current) => `<div class="switch">${values.map(v =>
    `<button data-action="${action}:${v}" aria-pressed="${current===v}" class="${current===v?'chosen':''}">${v}</button>`).join('')}</div>`;

  function windowUnit(r,i,x,y,w,h) {
    const label = r.unit.length>8?r.unit.slice(0,7)+'…':r.unit;
    const path = tone(r)==='pass'?'M0 0l3 3 6-7':tone(r)==='flag'?'M4-5v6m0 3v.5':'M0-2h8M0 2h8M2 5l4-10';
    const name = esc(`Unit ${r.unit} · ${description(r)}`);
    return `<g class="floor ${tone(r)}" transform="translate(${x},${y})" tabindex="0" role="button" aria-label="${name}" data-action="unit:${i}">
      <title>${name}</title><rect x="4" y="3" width="${w-8}" height="${h-6}" rx="1"/>
      <path d="M10 7V${h-7} M${w-10} 7V${h-7}"/>
      <g transform="translate(${w/2},${h/2})"><path class="mark" transform="translate(${-label.length*3.7-11},0)" d="${path}"/>
      <text x="8" y="4.5">${esc(label)}</text></g></g>`;
  }

  function drawing() {
    const n=p.rows.length, from=firstWindow();
    return `<small>Document checks · Rent roll order</small>${facade()}
      <small class="key"><span class="pass">✓</span>Matched<span class="flag">!</span>Check files<span class="variance">≠</span>Rent differs</small>
      ${n>windowCount?`<div class="step">
      <button data-action="group:-1" aria-label="Previous units" ${from===0?'disabled':''}>‹</button>
      <small>Units ${from+1}–${Math.min(n,from+windowCount)} of ${n}</small>
      <button data-action="group:1" aria-label="Next units" ${from+windowCount>=n?'disabled':''}>›</button></div>`:''}`;
  }

  function overview() {
    const n=p.rows.length, flagged=pending(p).length;
    const rent=p.rows.reduce((sum,r)=>sum+Math.round(Number(r.expected)*100),0)/100;
    const tasks=openTasks(p), files=unreviewed(p).length;
    const deadlines=p.docs.filter(d=>d.reviewed && d.date);
    const next=timeline(deadlines,tasks);
    const status=!n?(owns()?'Add a rent roll to start checking documents.':'No rent roll available yet.'):!flagged?
      `All ${plural(n,'reported unit')} passed the checks.`:
      `${flagged} of ${n} reported units need${flagged===1?'s':''} review`;
    return `<div class="hero overview">
      <div><div class="eyebrow">${esc(p.owner)} <span>/</span> ${esc(p.manager)}</div>
        <h1>Property overview</h1>
        ${flagged?btn('flagged',status,'chevron','plain flagLink'):`<p>${status}</p>`}
        <div class="facts">
          <div><b>${n?money(rent):'—'} <small>CHF</small></b><small>Monthly net rent on roll</small></div>
          <div><b>${p.docs.length}</b><small>Documents</small></div>
          <div><b>${tasks.length}</b><small>Open follow-up${tasks.length===1?'':'s'}</small></div>
        </div>
      </div>
      <div class="drawing" title="Schematic in rent roll order. No floor data supplied." role="group" aria-label="Unit checks in roll order, schematic only">${drawing()}</div>
    </div>
    <div class="split"><div id="register">
      <div class="sectionhead"><h2>Unit checks</h2><div class="flex">
        ${n>6?switcher('layout',['List','Grid','Checklist'],layout):''}
        ${n>6?lookup('findUnit','Find a unit',term):''}
        <div id="unitFilter">${switcher('scope',['All','Flagged'],facet)}</div>
      </div></div>
      <section class="panel"><div id="unitList">${unitList()}</div>
        <div class="tablefoot">${btn('roll',n?'Update rent roll':'Import rent roll','grid','plain')}
          ${n>0&&n<=6?switcher('layout',['List','Grid','Checklist'],layout):''}</div>
      </section>
      ${p.unmatched.length?btn('unmatched',plural(p.unmatched.length,'file')+' outside the roll','alert','plain'):''}
    </div>
    <aside>
      <div class="sectionhead"><h2>Next up</h2>${btn('task','Add follow-up','add','plain')}</div>
      <section class="panel">
        ${files?`<button class="line actionRow" data-action="review">${icon('file')}<span><b>Review ${plural(files,'document')}</b><small>Awaiting confirmation</small></span>${icon('chevron')}</button>`:''}
        ${next.slice(0,3).map(x=>x.html).join('')||(!files?empty('No reviews or deadlines pending.'):'')}
        ${next.length>3?btn('tab:Follow-ups','All deadlines and follow-ups','chevron','barlink'):''}
      </section>
      <div class="sectionhead"><h2 class="assistantTitle">${icon('spark')}Ask Annixe</h2></div>
      <section class="panel prompts">${prompts(['rent','missing','change'])}</section>
    </aside></div>`;
  }

  function sliceRows(items, name) {
    const count=items.length;
    page=Math.min(page,Math.max(0,Math.ceil(count/pageSize)-1));
    const start=page*pageSize, end=Math.min(count,start+pageSize);
    const pager=count<=pageSize?'':`<div class="step">
      <button data-action="page:-1" ${!start?'disabled':''}>Previous</button>
      <small>${start+1}–${end} of ${count} ${name}</small>
      <button data-action="page:1" ${end===count?'disabled':''}>Next</button></div>`;
    return {shown:items.slice(start,end),pager};
  }

  function unitList() {
    const {shown,pager}=sliceRows(p.rows.map((r,i)=>({r,i})).filter(({r}) =>
      (facet!=='Flagged' || r.issues.length) && r.unit.toLowerCase().includes(term.trim().toLowerCase())), 'units');
    if (!shown.length) return empty(p.rows.length?'No units match this view.':'No units on the rent roll yet.');
    if (layout==='Grid') return `<div class="tiles">${shown.map(({r,i})=>
      `<button class="${tone(r)}" title="${esc(description(r))}" aria-label="${esc(r.unit+' · '+description(r))}" data-action="unit:${i}">${icon(symbol(r))}${esc(r.unit)}</button>`).join('')}</div>${pager}`;
    if (layout==='Checklist') return `<div class="scroll"><table><thead><tr>
      <th>Unit</th><th>Lease</th><th>Adjustment</th><th>Deposit</th><th>Roll · CHF</th><th></th></tr></thead>
      <tbody>${shown.map(({r,i})=>`<tr data-action="unit:${i}"><td>${btn('unit:'+i,r.unit,'','plain unit')}</td>
        ${r.checks.map(c=>`<td data-kind="${esc(c.category.replace('Rent adjustment','Adjustment'))}">${checkCell(c,r)}</td>`).join('')}
        <td><span class="amount">${money(r.expected)}</span>${delta(r)}</td><td>${icon('chevron')}</td></tr>`).join('')}</tbody></table></div>
        <small class="explain">A dash means the record is optional for this unit.</small>${pager}`;
    return `<div class="unitRow headings"><span>Unit</span><span>Review</span><span>Roll · CHF</span><span>Checked · CHF</span></div>
      ${shown.map(({r,i})=>`<button class="unitRow" data-action="unit:${i}">
        <b>${esc(r.unit)}</b>
        <span class="finding"><span class="indicator ${tone(r)}">${icon(symbol(r))}</span>${esc(description(r))}</span>
        <span class="rollAmt">${money(r.expected)}${r.status==='Mismatch'?`<small class="red">File ${money(r.rent)}</small>`:''}</span>
        <span class="checkedAmt">${r.rent?money(r.rent):'<small>Unverified</small>'}${delta(r)}</span>
        ${icon('chevron')}</button>`).join('')}${pager}`;
  }

  const delta = r => r.status==='Mismatch' ?
    `<small class="red">${Number(r.delta)>0?'+':''}${money(r.delta)} vs roll</small>` : '';


  async function loadTenants() {
    const roster=await api(p.id+'/tenancies');
    const layout=await api(p.id+'/plan');
    if (layout.version!==p.version) throw Error('The plan changed. Reopen Tenants.');
    inventory=layout.units.filter(u=>u.plan||rowIndex(u.unit)>=0);
    if (roster.version!==p.version) throw Error('The register changed. Reopen Tenants for the latest records.');
    directory=roster.tenancies;
  }

  async function openTenants(unit='', view='Current') {
    dialog.close();
    tab='Tenants';
    query=''; results=undefined;
    await refresh();
    if (!session || tab!=='Tenants') return;
    facet=view;
    term=unit;
    render();
    window.scrollTo(0,0);
  }

  function phase(t) {
    if (t.start>state.today) return 'Upcoming';
    if (t.end && t.end<state.today) return 'Past';
    return 'Current';
  }
  const record = id => directory.find(t => t.id===Number(id));
  const daysTo = day => (Date.parse(day)-Date.parse(state.today))/86400000;
  const expiring = t => phase(t)==='Current' && t.end && daysTo(t.end)<=90;
  const tenantActions = () => inventory.length?
    `<div class="flex">${btn('addTenancy','Add tenancy','add','primary')}</div>`:'';

  function tenancyDates() {
    return directory.flatMap(t=>[
      ...(phase(t)==='Upcoming'?[{t,day:t.start,text:'Starts'}]:[]),
      ...(t.end?[{t,day:t.end,text:'Ends'}]:[])
    ]).filter(x=>daysTo(x.day)>=0 && daysTo(x.day)<=90).sort((a,b)=>a.day.localeCompare(b.day));
  }

  const dateRow=({t,day,text})=>`<button data-action="tenancy:${t.id}" class="line">
    <span class="tile ${text==='Starts'?'blue':''}">${esc(t.unit)}</span>
    <span><b>${text} ${date(day)}</b><small>${esc(t.name)}</small></span>${icon('chevron')}</button>`;

  function tenants() {
    if (!directory) return `<div class="panel">${empty('Opening the tenant directory…')}${btn('tab:Tenants','Reload','','plain')}</div>`;
    const current=directory.filter(t=>phase(t)==='Current');
    const recorded=new Set(current.map(t=>t.unit));
    const missing=inventory.map((r,i)=>({unit:r.unit,i,status:r.status})).filter(r=>r.status!=='vacant'&&!recorded.has(r.unit));
    const next=tenancyDates();
    return `<section class="tenantIntro">
      <h1>Tenants</h1>
      <p>${plural(current.length,'current tenancy','current tenancies')} · ${plural(next.length,'change')} in the next 90 days · As of ${date(state.today)}</p>
    </section>
    <div class="split tenantLayout"><div>
      <div class="sectionhead">
        ${switcher('directory',['Current','Upcoming','Past','All'],facet)}
        ${lookup('findPerson','Name, unit or contact',term)}
      </div>
      <section class="panel" id="tenantList">${tenantList()}</section>
      <small class="explain">${icon('lock')} Only owners and full reviewers can open this directory.</small>
    </div>
    <aside>
      <div class="sectionhead"><h2>Next 90 days</h2>${icon('calendar')}</div>
      <section class="panel">
        ${next.slice(0,5).map(dateRow).join('')||empty('No starts or end dates in this period.')}
        ${next.length>5?btn('allDates','View all '+next.length+' dates','calendar','barlink'):''}
      </section>
      <div class="sectionhead"><h2>Missing records</h2>${tag(plural(missing.length,'unit'),missing.length?'amber':'green')}</div>
      <section class="panel">
        ${missing.length?`<p class="explain">These units have no current tenancy on file. Occupancy is unknown.</p>
        <div class="unlinked">${missing.map(({unit,i})=>btn('addTenancy:'+i,unit,'add')).join('')}</div>`:
        empty(inventory.length?'All units have a current tenancy or a recorded vacancy.':'Add units in Building or import a rent roll in Overview.')}
      </section>
    </aside></div>`;
  }

  function tenantList() {
    const needle=term.trim().toLowerCase();
    const filtered=directory.filter(t=>(facet==='All'||facet===phase(t)) &&
      [t.unit,t.name,t.phone,t.email].some(v=>v.toLowerCase().includes(needle)));
    const {shown,pager}=sliceRows(filtered,'tenancies');
    if (!shown.length) return empty(directory.length?'No tenancies match this view.':'Add a tenancy to record a household and its dates.');
    const units=new Set(p.rows.map(r=>r.unit));
    return `<div class="tenantRow headings"><span>Unit</span><span>Tenant & contact</span><span>Tenancy dates</span><span>Status</span></div>
      ${shown.map(t=>`<button class="tenantRow" data-action="tenancy:${t.id}">
        <b>${esc(t.unit)}${units.has(t.unit)?'':'<small>Off roll</small>'}</b>
        <span><b>${esc(t.name)}</b><small>${esc(t.email||t.phone||'No contact on file')}</small></span>
        <span class="period">${date(t.start)}<small>${t.end?'to '+date(t.end):'Open-ended'}</small></span>
        ${expiring(t)?tag('Ending soon','amber'):tag(phase(t),{Current:'green',Upcoming:'blue',Past:''}[phase(t)])}
        ${icon('chevron')}</button>`).join('')}${pager}`;
  }

  function details(id) {
    const t=record(id), index=rowIndex(t.unit);
    const inPlan=inventory.some(u=>u.unit===t.unit);
    const others=directory.filter(o=>o.unit===t.unit&&o.id!==t.id);
    const linked=openTasks(p).filter(task=>task.unit===t.unit);
    modal(t.name,`<div class="sectionhead"><h2>${esc(fmtUnit(t.unit))}</h2>${tag(phase(t),'blue')}</div>
      <p>${date(t.start)} – ${t.end?date(t.end):'Open-ended'}</p>
      <div class="contact">
        <small>Email</small><b>${esc(t.email||'Not recorded')}</b>
        <small>Phone</small><b>${esc(t.phone||'Not recorded')}</b>
      </div>
      <div class="sectionhead"><h2>Unit records</h2>${index<0?'':btn('unit:'+index,'Check files','file','plain')}</div>
      <small>${index<0?'This unit is no longer on the rent roll.':'Files and follow-ups cover the unit. Verify the names and dates before using them for this tenancy.'}</small>
      ${linked.map(a=>`<button class="line" data-action="resolve:${a.id}">${icon('clock')}<span>${esc(a.title)}<small>${esc(a.assignee)} · ${date(a.due)}</small></span>${icon('chevron')}</button>`).join('')}
      ${index<0?'':btn('tenantTask:'+index,'Create follow-up','add','plain')}
      ${others.length?`<div class="sectionhead"><b>Other tenancies for this unit</b></div>${others.map(o=>
        `<button class="line" data-action="tenancy:${o.id}"><span>${esc(o.name)}<small>${date(o.start)} – ${o.end?date(o.end):'Open-ended'}</small></span>${tag(phase(o))}${icon('chevron')}</button>`).join('')}`:''}
      <footer>
        ${owns()&&phase(t)==='Current'?btn('maintAccess:'+id,'Resident access','lock'):''}
        ${btn('removeTenancy:'+id,'Remove','','plain red')}
        ${phase(t)!=='Past'||index<0?btn('endTenancy:'+id,t.end?'Change end date':'End tenancy'):''}
        ${!inPlan?'':btn('editTenancy:'+id,'Edit tenancy','review','primary')}
      </footer>`);
  }

  function tenancyForm(id, index) {
    const t=id?record(id):{};
    const unit=id?select('unit','Unit',[t.unit],t.unit):
      select('unit','Unit',inventory.map(r=>r.unit),inventory[index]?.unit);
    modal(id?'Edit tenancy':'Add tenancy',form('saveTenancy:'+(id||''),
      unit + field('name','Tenant or household',t.name,'required maxlength="120" autocomplete="off"')+
      field('email','Email (optional)',t.email,'maxlength="254" inputmode="email" autocomplete="off"')+
      field('phone','Phone (optional)',t.phone,'maxlength="40" type="tel" autocomplete="off"')+
      `<div class="paired">${field('start','First day',t.start,'required type="date"')}
      ${field('end','Last day (optional)',t.end,'type="date"')}</div>
      ${id?'<small>Saving a change revokes this household’s resident access.</small>':''}
      <small>Leave the last day blank for an open-ended tenancy. A new household can start the following day.</small>`,
      id?'Save changes':'Add tenancy'));
  }

  async function saveTenancy(key,id,data) {
    let body;
    if (key==='erase') body={id:Number(id),remove:true};
    else if (key==='endTenancy') body={...record(id),end:data.end};
    else body=id?{id:Number(id),...data}:data;
    await api(p.id+'/tenancies',body);
    dialog.close();
    await openTenants('',key==='erase'?'All':phase(body));
    if (session && tab==='Tenants') notify(key==='erase'?'Tenancy removed':'Tenancy saved');
  }


  const questions = {
    change:'What changed since the last review?',
    rent:'Which rents differ from the roll?',
    missing:'Which documents are missing?',
    due:'Which follow-ups are still open?'
  };
  function prompts(ids) {
    return ids.map(key=>`<button data-action="insight:${key}" class="line"><span>${questions[key]}</span>${icon('chevron')}</button>`).join('');
  }

  function findingCard(i, message, source, offerTask) {
    const r=p.rows[i];
    const existing=offerTask && openTasks(p).find(t=>t.unit===r.unit);
    return `<div class="resultRow">
      <b>${esc(r.unit)}</b><span>${esc(message)}</span>
      <div class="links">
        ${btn('unit:'+i,'Unit checks','grid','plain')}
        ${source?btn('doc:'+source,doc(source).name,'file','plain'):''}
        ${existing?btn('resolve:'+existing.id,'View follow-up','clock','plain'):offerTask?btn('suggestTask:'+i,'Create follow-up','add','plain'):''}
      </div></div>`;
  }

  function registerAnswer() {
    if (!question || sharedFiles(p)) return '';
    let note='', items=[];
    const indexOf=new Map(p.rows.map((r,i)=>[r.unit,i]));
    if (question==='change') {
      if (!p.baseline) {
        note='There is no earlier comparison yet. Save a baseline in Report to track the next delivery.';
      } else {
        note=`${plural(p.changes.length,'unit')} changed since revision ${p.baseline.version} on ${p.baseline.at} UTC. This comparison covers the roll, unit checks and supporting file numbers.`;
        items=p.changes.map(c=>() => c.after?
          findingCard(indexOf.get(c.unit),changesText(c),null,false):
          `<div class="resultRow"><b>${esc(c.unit)}</b>Removed from roll</div>`);
      }
    } else if (question==='due') {
      const tasks=openTasks(p);
      note=`${plural(tasks.length,'open follow-up')} · ${tasks.filter(t=>t.due<state.today).length} overdue as of ${date(state.today)}.`;
      items=tasks.map(t=>()=>`<button class="line" data-action="resolve:${t.id}">${icon('clock')}<span><b>${esc(t.title)}</b><small>${esc(fmtUnit(t.unit))} · ${esc(t.assignee)} · ${date(t.due)}</small></span>${icon('chevron')}</button>`);
    } else if (!p.rows.length) {
      note='There is no rent roll to compare yet.';
    } else if (question==='rent') {
      const verified=p.rows.filter(r=>r.rent), different=verified.filter(r=>r.status==='Mismatch');
      note=`${plural(verified.length,'rent')} checked · ${plural(different.length,'difference')} · ${p.rows.length-verified.length} unverified. Confirm effective dates before changing amounts. Payment history is unavailable.`;
      items=different.map(r=>()=>findingCard(indexOf.get(r.unit),
        `Roll CHF ${money(r.expected)} · Checked CHF ${money(r.rent)} · CHF ${money(Math.abs(Number(r.delta)))} ${Number(r.delta)>0?'above':'below'} the roll per month.`,r.source,true));
    } else if (question==='missing') {
      let count=0;
      p.rows.forEach((r,i)=>{
        const absent=r.checks.filter(c=>c.status==='Missing').map(c=>c.category);
        if (absent.length) {
          count+=absent.length;
          items.push(()=>findingCard(i,absent.join(', '),null,true));
        }
      });
      note=`${plural(count,'required file')} missing across ${plural(items.length,'unit')}. This counts gaps in the supplied records. Unchecked files are listed separately in Documents.`;
    }
    const {shown,pager}=sliceRows(items,'records');
    return `<div class="sectionhead"><h2>${questions[question]}</h2>${tag('Register · Rev. '+p.version,'blue')}</div>
      <p>${esc(note)}</p>
      ${items.length?`<section class="panel">${shown.map(fn=>fn()).join('')}${pager}</section>`:''}
      ${question==='change'?btn('tab:Report','Open report','file','plain'):''}`;
  }

  function cite(answer,hits) {
    return esc(answer).replace(/\[([1-6])\]/g,(label,num)=>{
      const h=hits[Number(num)-1];
      return h?btn('doc:'+h.doc_id+':'+h.page,label,'','plain citation'):label;
    });
  }

  function passages() {
    if (!results) return '';
    const {hits,answer}=results;
    if (!hits.length) return empty('No matching source found. Try a unit, file name or shorter phrase.');
    return `<div class="sectionhead"><h2>Source passages</h2>
      ${state.settings.local_model?btn('preview','Draft with local AI','spark'):btn('privacy','Local search · AI off','lock','plain')}</div>
      ${answer?`<div class="answer"><b>${esc(state.settings.local_model)} · Verify this draft</b><p>${cite(answer,hits)}</p></div>`:''}
      ${hits.map((h,i)=>`<button class="passage" data-action="doc:${h.doc_id}:${h.page}">
        <b>[${i+1}] ${esc(h.name)} · Page ${h.page}</b>
        ${doc(h.doc_id)?.reviewed?'':tag('Unchecked','amber')}<p>${esc(h.text)}</p></button>`).join('')}`;
  }

  function ask() {
    const model=state.settings.local_model;
    return `<article class="reading assistant">
      <div class="eyebrow">${icon('spark')} ${model?'Local AI available':'Local search'}</div>
      <h1>Ask Annixe</h1>
      <p>Search ${plural(p.docs.length,'authorised document')} at ${esc(p.name)}, including unchecked files.
        ${model?'Review the passages before requesting a local AI draft.':'Search returns the original passages. AI drafting is off.'}</p>
      <form id="find" data-type="find" autocomplete="off">
        <input aria-label="Search this property" id="query" required name="query" value="${esc(query)}" maxlength="500" placeholder="Ask about a lease, clause or cost…">
        <button class="primary">${icon('search')} Search</button>
      </form>
      <div class="suggestions">${['Insurance deductible','Notice period','Lift maintenance'].map(q=>btn('suggest:'+q,q)).join('')}</div>
      <div id="answerArea" aria-live="polite">${registerAnswer()}${passages()}</div>
      ${sharedFiles(p)?'':`<div class="sectionhead"><h2>From the register</h2><small>Calculated from reviewed records and the roll</small></div>
        <section class="panel prompts">${prompts(Object.keys(questions).filter(key=>key!==question))}</section>`}
    </article>`;
  }

  function preview() {
    if (!results?.hits?.length || !state.settings.local_model) return;
    if ($('#query').value.trim()!==query) throw Error('Search again with the edited question.');
    modal('Review before drafting',form('draft',`<p>Ollama on this computer will receive your question and these passages. Check them for personal information. A draft can misread a source.</p>
      <div class="eyebrow">${esc(state.settings.local_model)}</div><b>${esc(query)}</b>
      <div class="source">${results.hits.map((h,i)=>`<p>[${i+1}] ${esc(h.name)} · Page ${h.page}</p><pre>${esc(h.text)}</pre>`).join('')}</div>
      <small id="draftStatus" role="status">Annixe will leave the register unchanged.</small>`,'Generate locally'),true);
  }

  async function insight(key) {
    if (sharedFiles(p) || !Object.hasOwn(questions,key)) return;
    clear();
    tab='Search';
    query=''; results=undefined;
    await refresh();
    if (!session || sharedFiles(p)) return;
    question=key;
    render();
    $('#answerArea')?.scrollIntoView({block:'nearest'});
  }

  async function submitForm(key,id,data) {
    if (key==='portfolioSearch') return comparePage(0,data.filter.trim());
    if (key==='find') {
      const text=data.query.trim();
      const known=Object.keys(questions).find(k=>questions[k].toLowerCase()===text.toLowerCase());
      if (known && !sharedFiles(p)) return insight(known);
      const result=await api(p.id+'/search',{query:text});
      question=undefined;
      query=text;
      results=result;
      render();
    } else if (key==='draft') {
      const sources=results.hits.map(h=>[h.doc_id,h.page,h.text]);
      const status=$('#draftStatus');
      status.textContent='Checking sources and preparing the draft…';
      try {
        const response=await api(p.id+'/draft',{query,model:state.settings.local_model,sources});
        results.answer=response.answer;
        dialog.close();
        render();
        $('.answer')?.scrollIntoView({block:'nearest'});
      } finally {status.textContent='Annixe will leave the register unchanged.';}
    } else await saveTenancy(key,id,data);
  }

  function updateList() {
    if (tab==='Search') $('#answerArea').innerHTML=registerAnswer();
    else if (tab==='Tenants') $('#tenantList').innerHTML=tenantList();
    else $('#unitList').innerHTML=unitList();
  }
  document.addEventListener('input',e=>{
    if (!rust || busy || !['findPerson','findUnit'].includes(e.target.id)) return;
    term=e.target.value;
    page=0;
    updateList();
  });

  const actions={
    properties:step=>comparePage(page+Number(step),term),
    resetPortfolio:()=>comparePage(0,''),
    retryCompare:()=>comparePage(page,term),
    more:()=>modal('Property tools',`<div class="stack">${[
      ['Workflows','workflow'],['Services','building'],['Finance','grid'],['Maintenance','review'],['Documents','file'],['Follow-ups','calendar'],['Report','export'],['History','clock'],['Portfolio','building']
      ].map(([t,i])=>btn('tab:'+t,t,i)).join('')}</div>`),
    group:step=>{
      group+=Number(step);
      $('.drawing').innerHTML=drawing();
      $('.step button[data-action="group:'+step+'"]:enabled')?.focus({preventScroll:true});
    },
    page:step=>{
      page+=Number(step);
      updateList();
      $('#unitList, #tenantList, #answerArea')?.scrollIntoView({block:'start'});
    },
    flagged:()=>{
      facet='Flagged'; term=''; page=0;
      render();
      $('#register').scrollIntoView({block:'start'});
    },
    scope:value=>{facet=value;page=0;render();},
    layout:value=>{layout=value;page=0;render();},
    household:index=>openTenants(p.rows[index].unit,'All'),
    directory:value=>{facet=value;page=0;render();},
    allDates:()=>modal('Next 90 days',tenancyDates().map(dateRow).join('')),
    tenancy:details,
    addTenancy:index=>tenancyForm(null,index),
    editTenancy:id=>tenancyForm(id),
    endTenancy:id=>{
      const t=record(id);
      modal('Record last day',form('endTenancy:'+id,`<p>${esc(t.name)} · ${esc(fmtUnit(t.unit))} · From ${date(t.start)}</p>
        ${field('end','Last day',t.end,`required type="date" min="${esc(t.start)}"`)}
        <small>The record stays in Past after this date. No notice will be sent.</small>`,'Save last day'));
    },
    removeTenancy:id=>modal('Remove tenancy?',form('erase:'+id,`<p>Remove ${esc(record(id).name)} from the directory and its tenancy history? This cannot be undone. Unit files, follow-ups and audit events will remain.</p>`,'Remove tenancy')),
    tenantTask:index=>newTask(index,'Review tenancy dates for '+p.rows[index].unit),
    suggestTask:index=>newTask(index,question==='rent'?'Confirm the CHF '+money(Math.abs(Number(p.rows[index].delta)))+' rent difference':
      'Request missing records for '+p.rows[index].unit),
    insight,preview
  };
  async function planTenant(code,id) {
    if (id) {
      await openTenants(code,'All');
      if (directory && tab==='Tenants' && record(id)) details(id);
      return;
    }
    await loadTenants();
    if (!session || tab!=='Building') return;
    const index=inventory.findIndex(u=>u.unit===code);
    if (index>=0) tenancyForm(null,index);
  }
  return {nav,clear,planTenant,firstWindow,windowUnit,overview,portfolio,openPortfolio,tenants,openTenants,loadTenants,tenantActions,ask,
    handles:key=>Object.hasOwn(actions,key),act:(key,x)=>actions[key](x),
    forms:['portfolioSearch','find','draft','saveTenancy','endTenancy','erase'],submitForm};
})();

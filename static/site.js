'use strict';
const $ = s => document.querySelector(s);
const shell = $('#shell'), dialog = $('#dialog');
let state, p, tab = 'Handover', filter = 'All', query = '', results, timer;
const rust = document.documentElement.dataset.backend === 'rust';
const downloads = new Set();
let session, expiryTimer;
const owns = () => !rust || p?.access === 'owner';
const edits = () => owns() || p?.access === 'reviewer';
const sharedFiles = prop => rust && prop?.access === 'documents';
const accessLabel = prop => ({owner:'Owner',reviewer:'Reviewer',viewer:'Read only',documents:'Documents only'})[prop.access];

function allowed(action) {
  if (!rust) return true;
  switch (action.split(':')[0]) {
    case 'tab':
      if (action==='tab:Accounting'||action==='tab:Forecast'||action==='tab:Finance'||action==='tab:Workflows'||action==='tab:Services') return owns();
      if (action==='tab:Maintenance'||action==='tab:Tenants') return edits();
      return action!=='tab:Building'||(p && !sharedFiles(p));
    case 'erase': case 'removeTenancy': return owns();
    case 'household': case 'tenancy': case 'addTenancy': case 'endTenancy':
    case 'saveTenancy': case 'editTenancy': return edits();
    case 'new': return state?.role === 'owner';
    case 'export': case 'save': case 'roll': case 'remove': case 'print': return owns();
    case 'upload': case 'task': case 'baseline': case 'verify': return edits();
    case 'generate': return false;
    default: return true;
  }
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => n === '' ? '—' : Number(n).toLocaleString('de-CH',{maximumFractionDigits:2});
const date = s => new Date(s+'T12:00').toLocaleDateString('en-GB',{month:'short',day:'numeric',year:'numeric'});
const icons = {
  workflow:'M5 3h6v6H5zM13 15h6v6h-6zM8 9v6a3 3 0 0 0 3 3h2M16 4v6m-3-3h6',
  play:'M7 4l12 8-12 8Z',up:'m6 15 6-6 6 6',
  spark:'M10 3c0 6-2 8-8 9 6 1 8 3 8 9 1-6 3-8 9-9-6-1-8-3-9-9ZM19 2v6m-3-3h6m-2 12v4m-2-2h4',
  people:'M15 21v-2a6 6 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM16 4a3 3 0 0 1 0 6m2 4a5 5 0 0 1 3 5v1',
  more:'M4 12h.2M12 12h.2M20 12h.2',
  calendar:'M3 5h18v16H3zM7 3v4m10-4v4M3 11h18',
  add:'M12 5v14M5 12h14', close:'M6 6l12 12M6 18 18 6', chevron:'m9 6 6 6-6 6', down:'m6 9 6 6 6-6',
  export:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',upload:'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0Zm-2 6 6 6',
  check:'m5 12 4.5 4.5L19 7', missing:'M5 12h14', review:'m5 16 11-11 3 3L8 19H5z',
  file:'M5 3h9l5 5v13H5ZM14 3v6h5M8 13h8M8 17h6',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 6v6l4 2',
  building:'M3 21h18M5 21V4h10v17m0-12h4v12M8 8h1m2 0h1m-4 4h1m2 0h1m-4 4h1m2 0h1',
  alert:'M12 7v6m0 3v.5M12 2l10 19H2z', grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'
};
const icon = key => `<svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[key]}"/></svg>`;
const btn = (action,label,symbol='',style='') => allowed(action) ? `<button type="button" data-action="${esc(action)}" class="${style}">${symbol?icon(symbol):''}${esc(label)}</button>` : '';
const field = (name,label,value='',attr='required') => `<label>${label}<input name="${name}" value="${esc(value)}" ${attr}></label>`;
const select = (name,label,values,current) => `<label>${label}<select name="${name}">${values.map(v=>`<option value="${esc(v)}" ${v===current?'selected':''}>${esc(v||'Whole property')}</option>`).join('')}</select></label>`;
const empty = text => `<p class="empty">${esc(text)}</p>`;
const tag = (label,style='') => `<span class="tag ${style}">${esc(label)}</span>`;
const doc = id => p.docs.find(d => d.id===Number(id));
const pending = prop => prop.rows.filter(r => r.issues.length);
const unreviewed = prop => prop.docs.filter(d => !d.reviewed);
const openTasks = prop => prop.tasks.filter(t => !t.done);
const fmtUnit = unit => unit ? 'Unit '+unit : 'Building';
const rowIndex = code => p.rows.findIndex(r => r.unit === code);
const options = (values,active) => `<div class="switch">${values.map(v => btn('filter:'+v,v,'',v===active?'chosen':'')).join('')}</div>`;

function signOut(message='') {
  session?.controller.abort();
  clearTimeout(expiryTimer);
  clearTimeout(timer);
  for (const url of downloads) URL.revokeObjectURL(url);
  downloads.clear();
  workspace.clear();
  session = state = p = results = undefined;
  query = ''; tab = 'Building'; filter = 'All';
  dialog.close();
  dialog.replaceChildren();
  $('#message').textContent = '';
  shell.innerHTML = `<main class="signIn">
    <div class="brand"><img alt="" src="/static/mark.svg">Annixe</div>
    <section class="panel">
      <h1>Sign in</h1>
      <p>Open another terminal in the Annixe folder. Run this command to get a short-lived access token.</p>
      <code>./scripts/dev.sh token</code>
      <form data-type="signin" autocomplete="off" method="post">
        <label>Access token<input id="accessToken" type="password" required maxlength="8192" autocomplete="off" spellcheck="false"></label>
        <div role="alert" class="red">${esc(message)}</div>
        <button class="primary">Sign in</button>
      </form>
      <small>This tab keeps the token in memory until you sign out, reload or the token expires.</small>
    </section>
    ${maintenanceView.entry()}
    <small>Local test environment · Use fictional records only</small>
  </main>`;
  $('#accessToken').focus();
}

function checkExpiry() {
  if (!state) return;
  clearTimeout(expiryTimer);
  const remaining = state.expires_at * 1000 - Date.now();
  if (!(remaining > 0)) return signOut('Your session expired. Sign in with a new token.');
  expiryTimer = setTimeout(checkExpiry, remaining);
}

async function signIn() {
  const input = $('#accessToken');
  session = {token:input.value.trim(), controller:new AbortController()};
  input.value = '';
  try { await refresh(); }
  catch { if (session) signOut('Could not open the register. Check the server and token.'); }
}

async function api(path, data, raw=false) {
  const headers = {'X-Housefile':'1'};
  const opts = {headers};
  if (rust) {
    checkExpiry();
    if (!session) throw Error('Sign in to continue.');
    headers.Authorization = 'Bearer '+session.token;
    Object.assign(opts, {credentials:'omit', redirect:'error', cache:'no-store', signal:session.controller.signal});
  }
  if (data) {
    opts.method = 'POST';
    if (p) headers['If-Match'] = String(p.version);
    if (data instanceof FormData) opts.body = data;
    else { headers['Content-Type']='application/json'; opts.body = JSON.stringify(data); }
  }
  const res = await fetch('/api/'+path,opts);
  if (rust && (res.status===401 || res.status===403)) {
    signOut(res.status===401?'Invalid or expired token. Use a new one.':'Access denied. Check your permissions.');
    throw Error('Access denied.');
  }
  if (!res.ok) {
    const err = await res.json().catch(()=>({}));
    throw Error(err.error || 'Could not complete this step. Reload and try again.');
  }
  const value = await (raw ? res.blob() : res.json());
  opts.signal?.throwIfAborted();
  return value;
}
async function download(path, name) {
  const data = await api(p.id+'/'+path, null, true);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data); a.download = name; a.click();
  const url = a.href;
  downloads.add(url);
  setTimeout(()=>{ URL.revokeObjectURL(url); downloads.delete(url); },5000);
}
function notify(text) {
  clearTimeout(timer);
  const node = $('#message'); node.textContent = text;
  timer = setTimeout(()=>node.textContent='',4200);
}
function error(err) {
  if (rust && !session) return;
  if (dialog.open) $('#error').textContent = err.message;
  else notify(err.message);
}
async function refresh(id = p?.id) {
  state = await api(rust && id ? 'state?property_id='+id : 'state');
  if (rust) {
    checkExpiry();
    if (!session) return;
  }
  p = state.properties.find(x=>x.id===id) || state.properties[0];
  if (rust) {
    workspace.clear();
    if (p && !allowed('tab:'+tab)) tab=sharedFiles(p)?'Documents':'Handover';
    if (p && !sharedFiles(p)) {
      const load={Building:buildingView.load,Forecast:forecastView.load,Accounting:accountingView.load,Services:servicesView.load,Workflows:workflowView.load,Finance:financeView.load,Maintenance:maintenanceView.load,Tenants:workspace.loadTenants}[tab];
      if (load) {
        shell.setAttribute('aria-busy','true');
        try { await load(); }
        catch (err) {
          if (session) {tab='Handover';render();}
          throw err;
        } finally { shell.removeAttribute('aria-busy'); }
      }
    }
  }
  if (!p) tab = 'Portfolio';
  results = undefined;
  render();
}
function modal(title,body,wide=false) {
  if (rust && !session) return;
  dialog.className=wide?'wide':'';
  dialog.innerHTML=`<div class="top"><h2 id="modal-title">${esc(title)}</h2><button aria-label="Close" data-action="close">${icon('close')}</button></div>${body}<div role="alert" id="error"></div>`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  dialog.querySelector('input:not([type=file]),textarea,select')?.focus();
}
function form(type,body,submit) {
  return `<form data-type="${type}">${body}<footer>${btn('close','Cancel')}<button class="primary">${esc(submit)}</button></footer></form>`;
}

function facade() {
  // Display the roll as a schematic. No floor positions are inferred from unit codes.
  const start=rust?workspace.firstWindow():0;
  const units=p.rows.slice(start,start+(rust?6:12)), n=Math.max(1,units.length);
  const cols=n>8?4:n>6?3:2, rows=Math.ceil(n/cols), w=236/cols, h=120/rows;
  const windows=units.map((r,i)=>{
    const x=85+(i%cols)*w, y=33+(rows-1-Math.floor(i/cols))*h;
    if (rust) return workspace.windowUnit(r,i+start,x,y,w,h);
    return `<g class="floor ${r.issues.length?'issue':''}" transform="translate(${x},${y})" tabindex="0" role="button" aria-label="Inspect unit ${esc(r.unit)}" data-action="unit:${i}">
      <rect x="4" y="3" width="${w-8}" height="${h-6}" rx="1"/>
      <path d="M11 7V${h-7} M${w-11} 7V${h-7}"/>
      <text x="${w/2}" y="${h/2+4}">${esc(r.unit.length<=7?r.unit:'· '+(i+1))}</text></g>`;
  }).join('');
  return `<svg class="facade" viewBox="0 0 412 178" aria-label="Unit register, schematic view">
    <defs><pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse"><path d="m0 4 4-4" stroke="#b4c7e6" stroke-width=".7"/></pattern></defs>
    <g stroke="#6d88ae" stroke-width=".9" fill="none">
    <path stroke-dasharray="3 4" opacity=".8" d="M50 14h310M65 3v170M341 3v170M38 160h339"/>
    <path d="M11 163h390M30 167h330M65 14h276M62 17l6-6m270 6 6-6M53 26v136m-4-133 8-6m-8 143 8-6"/>
    <path d="M68 30h270v129H68Z" fill="#f7fbff"/>
    <path d="M65 25h276v6H65zM72 32h10v121H72zM324 32h10v121h-10zM64 153h278v7H64Z" fill="url(#hatch)"/>
    <path d="M101 25v-5h200v5M278 20v-8h12v8M203 32v120"/>
    <g stroke="#8aa3c3">${Array.from({length:rows-1},(_,i)=>`<path d="M65 ${33+(i+1)*h-2}h276v4H65Z" fill="#eff5ff"/>`).join('')}</g>
    <path d="M365 161v-47m0 35 10-13m-10 1-9-8m26 0c0 32-32 29-32 3 0-35 14-46 17-46 8 0 15 23 15 43ZM36 162v-40m0 27 8-12m-8 2-8-9m20 5c0 24-24 24-24 0 0-26 6-36 12-36 5 0 12 15 12 36Z"/>
    </g>${windows}</svg>`;
}

function render() {
  if (rust && !session) return;
  const names = !p?['Portfolio']:sharedFiles(p)?['Portfolio','Documents']:['Portfolio','Handover','Documents','Follow-ups','Report','History'];
  if (rust && p && !sharedFiles(p)) {
    names.splice(1,0,'Building');
    if (edits()) names.splice(3,0,'Tenants','Maintenance');
    if (owns()) names.push('Finance','Workflows','Services');
  }
  if (sharedFiles(p) && !names.includes(tab) && tab!=='Search') tab='Documents';
  shell.innerHTML = `<header><div class="bar">
    <button class="brand" data-action="tab:Portfolio"><img alt="" src="/static/mark.svg">Annixe</button>
    <nav>${rust?workspace.nav(names):names.map(t=>btn('tab:'+t,t,'',t===tab?'active':'')).join('')}</nav>
    <div class="tools">${btn('privacy',rust?'Privacy':state.settings.mode==='offline'?'Offline':state.settings.provider,'lock','quiet')}
    ${p && !(rust && tab==='Portfolio')?btn('tab:Search',rust?'Ask Annixe':'Search',rust?'spark':'search','searchButton'):''}
    ${rust?btn('signout','Sign out','','quiet'):''}</div>
  </div></header>
  <main>${tab==='Portfolio'?portfolio():`
  <div class="strip"><div class="flex">${btn('property',p.name,'down','property')}${tag(p.city)}
  ${rust?tag(accessLabel(p),'blue'):p.sample?tag('Demo','sample'):''}</div>
  ${rust&&tab==='Building'?buildingView.actions():rust&&tab==='Maintenance'?maintenanceView.actions():rust&&tab==='Services'?servicesView.actions():rust&&tab==='Workflows'?workflowView.actions():rust&&['Finance','Forecast','Accounting'].includes(tab)?'':rust&&tab==='Tenants'?workspace.tenantActions():edits() && !(rust && tab==='Search')?`<div class="flex">${btn('export','Export','export')}${rust&&tab==='Documents'?btn('mailOpen','Import email','file'):''}${btn('upload','Add documents','upload','primary')}</div>`:''}</div>
  ${rust&&['Finance','Forecast','Accounting'].includes(tab)?moneyNav():''}
  ${({Building:()=>buildingView.view(),Forecast:()=>forecastView.view(),Accounting:()=>accountingView.view(),Services:()=>servicesView.view(),Workflows:()=>workflowView.view(),Maintenance:()=>maintenanceView.view(),Finance:()=>financeView.view(),'Handover':rust?workspace.overview:handover,Tenants:()=>workspace.tenants(),Documents:documents,'Follow-ups':tasks,History:historyView,Report:reportView,Search:rust?workspace.ask:searchView})[tab]()}`}
  <div class="bottom">${rust?'Use fictional records only':p?.sample?'Fictional records for testing':'Single-user prototype · Use test records only'}<span>Annixe · ${rust?'0.6':'0.1'}</span></div></main>`;
  if (tab==='Search' && !results && !$('#answerArea')?.children.length) $('#query')?.focus({preventScroll:true});
}

const listings = () => rust ? state.portfolio : state.properties;
function portfolio() {
  if (rust) return workspace.portfolio();
  return `<div class="strip"><h1>Portfolio</h1>${btn('new','Add property','add','primary')}</div>
    <p>${rust?'Select a property to review the records shared with you.':'Review one property at a time. Search and exports stay within the selected property.'}</p>
    <section class="panel">${listings().map(x=>`<button class="line estate" data-action="pick:${x.id}">
    ${icon('building')}<span><b>${esc(x.name)} · ${esc(x.city)}</b><small>${sharedFiles(x)?'Shared documents':esc(x.owner)+' · '+esc(x.manager)}</small></span>
    ${rust?tag(accessLabel(x),'blue'):x.sample?tag('Demo','sample'):''}
    ${rust?`<span>${plural(x.document_count,'file')}</span>`:`<span>${plural(x.rows.length,'unit')}<small>${plural(x.docs.length,'file')}</small></span>
    ${tag(x.rows.length?pending(x).length+' flagged':'No rent roll',pending(x).length?'amber':'')}`}${icon('chevron')}</button>`).join('')||
    empty(allowed('new')?'Add your first property and its rent roll to start a review.':'No properties have been shared with you.')}</section>`;
}
function handover() {
  const flags=pending(p), n=p.rows.length, net = p.rows.reduce((s,r)=>s+Math.round(Number(r.expected)*100),0)/100;
  const rows=filter==='Flagged'?flags:p.rows;
  const deadlines = p.docs.filter(d=>d.date&&d.reviewed).sort((a,b)=>a.date.localeCompare(b.date));
  return `<div class="hero"><div><div class="eyebrow">${esc(p.owner)} <span>/</span> ${esc(p.manager)}</div>
    <h1>Handover review</h1><p>${n?`${n-flags.length} of ${plural(n,'unit')} ${n-flags.length===1?'matches':'match'} the records checked so far.`:owns()?'Import a rent roll to compare each unit with its documents.':'No rent roll available yet.'}</p>
    <div class="facts"><div><b>${n?money(net):'—'} <small>CHF</small></b><small>Monthly net rent on roll</small></div>
    <div><b>${p.docs.length}</b><small>Documents</small></div><div><b>${flags.length}</b><small>Flagged units</small></div></div>
    </div><div class="drawing">${facade()}<small>${n>12?'First 12 units · ':''}Unit diagram<span class="dot"></span>Matches<span class="dot gold"></span>Flagged</small></div></div>
    <div class="split"><div>
    <div class="sectionhead"><h2>Unit checks</h2>${options(['All','Flagged'],filter)}</div>
    <section class="panel">${rows.length?`<div class="scroll"><table><thead><tr><th>Unit</th><th>Lease</th><th>Adjustment</th><th>Deposit</th><th>Net rent · CHF</th><th></th></tr></thead>
      <tbody>${rows.map(r=>`<tr data-action="unit:${rowIndex(r.unit)}"><td>${btn('unit:'+rowIndex(r.unit),r.unit,'','plain unit')}</td>
      ${r.checks.map(c=>`<td data-kind="${esc(c.category.replace('Rent adjustment','Adjustment'))}">${checkCell(c,r)}</td>`).join('')}
      <td><span class="amount">${money(r.expected)}</span>${r.status==='Mismatch'?`<small class="red">${Number(r.delta)>0?'+':''}${money(r.delta)} in file</small>`:r.status==='Unverified'?'<small>Unverified</small>':''}</td>
      <td>${icon('chevron')}</td></tr>`).join('')}</tbody></table></div>`:empty(n?'No units flagged.':owns()?'No units yet. Import the expected rents and document requirements.':'No units yet.')}
      <div class="tablefoot">${btn('roll',n?'Update rent roll':'Import rent roll','grid','plain')}<small>— &nbsp; Not required</small></div>
    </section>${p.unmatched.length?`<p>${btn('unmatched',plural(p.unmatched.length,'file')+' outside the rent roll','alert','warn')}</p>`:''}</div>
    <div><div class="sectionhead"><h2>Needs attention</h2>${btn('task','Add','add','plain')}</div>
    <section class="panel issues">${flags.slice(0,6).map(r=>`<button class="line" data-action="unit:${rowIndex(r.unit)}"><span class="tile ${r.status==='Mismatch'?'rose':''}">${esc(r.unit)}</span><span><b>${esc(issueName(r.issues[0]))}</b><small>${r.status==='Mismatch'?`Roll ${money(r.expected)} · File ${money(r.rent)} CHF`:r.issues.length>1?r.issues.length+' issues':'View unit records'}</small></span>${icon('chevron')}</button>`).join('')||empty(n?'No unit discrepancies.':'Waiting for a rent roll.')}
    ${flags.length>6?btn('filter:Flagged','Show all flagged units','chevron','plain'):''}
    ${unreviewed(p).length?btn('review',unreviewed(p).length+' awaiting review','file','barlink'):''}</section>
    <div class="sectionhead"><h2>Next dates</h2>${btn('tab:Follow-ups','View all','chevron','plain')}</div><section class="panel">
    ${timeline(deadlines,openTasks(p)).slice(0,3).map(x=>x.html).join('')||empty('No deadlines recorded.')}</section></div></div>`;
}
function checkCell(c,r) {
  if (c.status==='N/A') return '<span class="na">—</span>';
  const good=c.status==='Checked', review=c.status==='Review';
  return `<button class="cell ${good?'green':review?'blue':'orange'}" data-action="${c.ids.length===1?'doc:'+c.ids[0]:'unit:'+rowIndex(r.unit)}" aria-label="${esc(r.unit+' '+c.category+' '+c.status)}" title="${esc(c.category+' · '+c.status)}">
  ${icon(good?'check':review?'review':'missing')}${good?'':esc(c.status)}</button>`;
}
function timeline(deadlines,ts) {
  return [...deadlines.map(d=>({due:d.date,title:d.category,sub:d.name,action:'doc:'+d.id})),
    ...ts.map(t=>({due:t.due,title:t.title,sub:t.assignee,action:'resolve:'+t.id}))].sort((a,b)=>a.due.localeCompare(b.due)).map(x=>({
    html:`<button class="line" data-action="${x.action}">${icon('clock')}<span><b>${esc(x.title)}</b><small>${esc(x.sub)} · <span class="${x.due<state.today?'red':''}">${date(x.due)}</span></small></span>${icon('chevron')}</button>`}));
}

function documents() {
  const rows=p.docs.filter(d=>filter==='All'||(filter==='To review'&&!d.reviewed)||(filter==='Unmatched'&&p.unmatched.includes(d.id)));
  return `<div class="sectionhead"><h2>Documents</h2>${options(sharedFiles(p)?['All','To review']:['All','To review','Unmatched'],filter)}</div>
  <p>${edits()?'Check the suggested category and values against each original before accepting them.':'Open a document to read the text or download the original.'}</p>
  ${rust?intelligenceView.documents():''}
  <section class="panel">${rows.map(fileRow).join('')||empty('No files in this view.')}</section>`;
}
function fileRow(d) {
  return `<button class="line" data-action="doc:${d.id}">${icon('file')}<span><b>${esc(d.name)}</b><small>#${d.id} · ${esc(d.category)} · ${esc(fmtUnit(d.unit))}</small></span>
  ${p.unmatched.includes(d.id)?tag('Unmatched','amber'):''}${tag(d.reviewed?'Checked':'Review',d.reviewed?'green':'blue')}${icon('chevron')}</button>`;
}
function tasks() {
  const deadlines=p.docs.filter(d=>d.reviewed&&d.date);
  return `<div class="sectionhead"><h2>Follow-ups and deadlines</h2>${btn('task','Add follow-up','add')}</div>
    <p>Dates come from checked documents and manual follow-ups. No reminders are sent.</p>
    <section class="panel">${timeline(deadlines,openTasks(p)).map(x=>x.html).join('')||empty('No open items.')}</section>
    <h2 class="spaced">Closed</h2><section class="panel">${p.tasks.filter(t=>t.done).map(t=>`<button class="line" data-action="resolve:${t.id}">${icon('check')}<span><b>${esc(t.title)} · ${esc(t.assignee)}</b><small>${esc(t.note)}</small></span>${edits()?'Reopen':icon('chevron')}</button>`).join('')||empty('No closed follow-ups.')}</section>`;
}
function historyView() {
  return `<div class="sectionhead"><h2 class="spaced">Review history</h2>${rust&&owns()?btn('auditOpen','Audit trail','clock'):''}</div><p>${rust?'Up to 200 recent property changes in UTC.':'Local activity in UTC.'}${owns()?' Export the review record to retain a snapshot.':''}</p><section class="panel">${p.events.map(e=>`<div class="line">${icon('clock')}<span>${esc(e.detail)}<small>${esc(e.at)} UTC</small></span></div>`).join('')}</section>`;
}
function searchView() {
  const cfg=state.settings;
  return `<div class="reading"><h1>Search documents</h1><p>Search ${plural(p.docs.length,'file')} at ${esc(p.name)}, including unchecked records. Open a passage to verify the source.</p>
    <form id="find" data-type="find"><input aria-label="Search this property" id="query" required name="query" value="${esc(query)}" maxlength="500" placeholder="What is the building insurance deductible?"><button class="primary">${icon('search')} Search</button></form>
    ${results===undefined?`<div class="suggestions">${['Insurance deductible','Notice period','Lift maintenance'].map(q=>btn('suggest:'+q,q)).join('')}</div>`:results.hits.length?`
    <div class="sectionhead"><h2>Source passages</h2>${cfg.mode==='offline'?btn('privacy','Local search','lock','plain'):btn('generate','Ask '+cfg.provider,'file')}</div>
    ${results.answer?`<div class="answer"><b>${esc(cfg.model)} · Check citations before use</b><p>${esc(results.answer)}</p></div>`:''}
    ${results.hits.map((h,i)=>`<button class="passage" data-action="doc:${h.doc_id}:${h.page}"><b>[${i+1}] ${esc(h.name)} · Page ${h.page}</b> ${doc(h.doc_id)?.reviewed?'':tag('Unchecked','amber')}<p>${esc(h.text)}</p></button>`).join('')}`:empty('No matching source found. Try a filename, unit or shorter phrase.')}</div>`;
}
function showUnit(idx) {
  const r=p.rows[idx];
  const related=rust?openTasks(p).filter(t=>t.unit===r.unit):[];
  modal(fmtUnit(r.unit),`<div class="summary">Rent roll <b>CHF ${money(r.expected)}</b> <br>Checked current rent <b>${r.rent?'CHF '+money(r.rent):'Unverified'}</b>
  ${r.status==='Mismatch'?`<p class="red">The document is CHF ${money(Math.abs(Number(r.delta)))} ${Number(r.delta)>0?'above':'below'} the monthly roll. Check the effective date before changing any amount.</p>`:''}</div>
  ${r.checks.map(c=>`<div class="sectionhead"><b>${esc(c.category)}</b>${tag(c.status,c.status==='Checked'?'green':c.status==='N/A'?'':'amber')}</div>
  ${c.ids.map(id=>fileRow(doc(id))).join('')|| (c.status==='Missing'?btn('upload','Add document','upload','plain'):'')}`).join('')}
  ${related.length?`<div class="sectionhead"><b>Open follow-ups</b></div>
    ${timeline([],related).map(item=>item.html).join('')}`:''}
  <footer>${rust&&edits()?btn('maintUnit:'+idx,'Repairs'):''}${rust?btn('household:'+idx,'Tenancies','people'):''}${btn('task:'+idx,'Create follow-up','add','primary')}</footer>`);
}
async function showDoc(id,page=1) {
  const d=doc(id), info=await api(p.id+'/doc/'+id);
  if (!d) throw Error('The document list changed. Reload and sign in again.');
  modal(d.name,`<div class="reviewgrid"><div><div class="flex">${btn('original:'+id,'Download original','export','plain')}${tag('#'+id)}</div>
    <div class="source">${info.pages.map((s,i)=>`<div id="page${i+1}"><small>Page ${i+1}${info.ocr_pages?.includes(i+1)?' · OCR · check original':''}</small><pre>${esc(s)}</pre></div>`).join('')}</div>
    <small>Extracted text can omit images or formatting. Check the original for signatures, dates and corrections.</small></div>
    <div>${tag(d.reviewed?'Checked':'Suggested',d.reviewed?'green':'blue')}
    ${!edits()?`<p>${esc(d.category)} · ${esc(fmtUnit(d.unit))}</p>
      ${d.rent?`<p>Monthly net rent · CHF ${money(d.rent)}</p>`:''}
      ${d.date?`<p>Deadline · ${date(d.date)}</p>`:''}<small>${d.reviewed?'':esc(d.reason)}</small>`:
    `<p>${esc(d.reviewed?'Confirm this is the current record.':d.reason+(d.unit&&rowIndex(d.unit)<0?' Unit '+d.unit+' is outside this rent roll.':''))}</p>
    ${form('verify:'+id,select('category','Category',state.categories,d.category)+
    select('unit','Unit',['',...p.rows.map(r=>r.unit)],d.unit)+
    field('rent','Monthly net rent · CHF',d.rent,'inputmode="decimal" placeholder="Lease or adjustment only"')+
    field('date','Deadline, if stated',d.date,'type="date"'),d.reviewed?'Save review':'Confirm record')}
    ${btn('remove:'+id,'Remove document','','plain red')}`}</div></div>`,true);
  if (page>1) $('#page'+page)?.scrollIntoView({block:'start'});
}
const tmpl='unit,monthly_net_chf,deposit_required,adjustment_required';
function rollInput(value) {
  return `<p>Use one row per occupied unit. Mark deposit and rent adjustment requirements with yes or no.</p>
    <label>Read a CSV file<input type="file" id="csv" accept=".csv"></label>
    <label>Rent roll · CHF per month<textarea name="roll" rows="7" placeholder="${tmpl}&#10;A-01,1850,yes,no">${esc(value)}</textarea></label>`;
}
function newTask(idx,title='') {
  const row=p.rows[idx];
  modal('Create a follow-up',form('task',field('title','What needs attention?',title||row?.issues.join(', ')||'')+select('unit','Unit',['',...p.rows.map(r=>r.unit)],row?.unit)+field('assignee','Responsible person or team')+
    field('due','Due date','','required type="date"')+'<small>No message will be sent. Keep private contact details out of shared follow-ups.</small>','Create follow-up'));
}
function settingsView() {
  const cfg=state.settings;
  if (rust) return modal('Search and privacy',`<div class="summary">Search <b>Local terms and concepts</b><br>Local AI <b>${esc(cfg.local_model||'Off')}</b></div>
    <p>Annixe searches the files you can access at the selected property. ${cfg.local_model?'Preview the question and excerpts before sending them to Ollama on this computer. Check every draft against its sources.':'No question or document goes to a model. An operator can enable local AI drafts in the development launcher.'}</p>
    <p>Owners can review and send matching unit codes to a configured workflow connection. The preview lists the destination and fields.</p>
    <p>Tenant contact fields stay out of search and exports. Files and follow-up notes can still contain personal details.</p>
    <p>The server encrypts stored document contents. Downloaded files and exports are separate copies. Use fictional records only.</p>
    <small>Session ends at ${new Date(state.expires_at*1000).toLocaleTimeString()} on this device.</small>`);
  modal('Model and privacy',`<div class="summary">Search <b>${esc(cfg.embeddings)}</b><br>Generation <b>${esc(cfg.mode==='offline'?'Off':cfg.provider+' · '+cfg.model)}</b></div>
  <p>${cfg.mode==='offline'?'Search uses local vectors and text. No model provider receives your files.':cfg.mode==='cloud'?'Cloud generation requires confirmation after each search. It sends your question and matching excerpts to the configured provider.':'Generation uses Ollama on this computer. Verify that cloud features are disabled on its server.'}</p>
  <p>The server operator can configure local Ollama, an OpenAI API project or an Ollama Cloud plan. Credentials stay on the server. See the setup guide in the project folder.</p>
  <p>Single-user prototype. Records are stored in a local, unencrypted SQLite database. Use fictional files only.</p>`);
}

async function go(action) {
  if (!allowed(action)) return;
  const [key,x,y]=action.split(':');
  if(key==='close') return dialog.close();
  if(rust && key.startsWith('fc')) return forecastView.act(key,x,y);
  if(rust && key.startsWith('audit')) return auditView.act(key,x,y);
  if(rust && key.startsWith('acct')) return accountingView.act(key,x,y);
  if(rust && key.startsWith('svc')) return servicesView.act(key,x,y);
  if(rust && key.startsWith('mail')) return mailView.act(key,x,y);
  if(rust && key.startsWith('wf')) return workflowView.act(key,x,y);
  if(rust && key.startsWith('maint')) return maintenanceView.act(key,x,y);
  if(rust && key.startsWith('fin')) return financeView.act(key,x,y);
  if(rust && key.startsWith('intel')) return intelligenceView.act(key,x,y);
  if(rust && key.startsWith('plan')) return buildingView.act(key,x,y);
  if(key==='tab'||key==='pick') {
    if (rust && x==='Portfolio') return workspace.openPortfolio();
    if (rust && x==='Tenants') return workspace.openTenants();
    if (rust && x==='Maintenance') {dialog.close();return maintenanceView.open();}
    if (rust && ['Finance','Forecast','Accounting','Building','Workflows','Services'].includes(x)) {
      dialog.close();
      tab=x; query=''; results=undefined; filter='All';
      await refresh();
      window.scrollTo(0,0);return;
    }
    if (rust && key!=='pick') workspace.clear();
    if (key==='pick') {
      if (rust) {
        const previous=tab;
        tab='Building';
        try { await refresh(Number(x)); } catch (e) {if (session) tab=previous; throw e;}
      }
      else p=state.properties.find(z=>z.id===Number(x));
    }
    tab=key==='pick'?(rust?tab:'Handover'):x; filter='All'; query=''; results=undefined; dialog.close();
    render(); window.scrollTo(0,0); return;
  }
  if(rust && workspace.handles(key)) return workspace.act(key,x,y);
  if(key==='property') return modal('Switch property',listings().map(z=>`<button class="line" data-action="pick:${z.id}">${icon('building')}<span><b>${esc(z.name)} · ${esc(z.city)}</b><small>${esc(z.owner)}</small></span>${z.id===p.id?icon('check'):''}</button>`).join('')+btn('new','Add property','add','plain'));
  if(key==='new') return modal('Add property',form('new',field('name','Name or address')+field('city','City')+field('owner','Owner or portfolio')+field('manager','Property manager')+rollInput(''),'Add property'));
  if(key==='filter'){filter=x;render();return;}
  if(key==='review'||key==='unmatched'){tab='Documents';filter=key==='review'?'To review':'Unmatched';render();return;}
  if(key==='unit') return showUnit(Number(x));
  if(key==='doc') return showDoc(x,Number(y||1));
  if(key==='original') return download('doc/'+x+'?download=1',doc(x).name);
  if(key==='remove') return modal('Remove document?',form(action,`<p>This removes ${esc(doc(x).name)}${rust?'':', its extracted text and vectors'}. ${rust?'Saved comparisons and audit records can retain file numbers and reviewed amounts.':'History and saved comparisons can retain file names, amounts and review details.'} This action cannot be undone.</p>`,'Remove document'));
  if(key==='task') return newTask(x);
  if(key==='resolve'){
    const t=p.tasks.find(t=>t.id===Number(x));
    if (!edits()) return modal(t.title,`<p>${esc(fmtUnit(t.unit))} · ${esc(t.assignee)} · ${date(t.due)}</p>
      ${tag(t.done?'Closed':'Open')}<p>${esc(t.note)}</p>`);
    return modal(t.title,form(action,`<p>${esc(fmtUnit(t.unit))} · ${esc(t.assignee)} · ${date(t.due)}</p>
      <label>${t.done?'Reason for reopening':'Resolution'}<textarea rows="4" name="note" required maxlength="500"></textarea></label>
      <small>Closing a follow-up leaves the document checks unchanged.</small>`,t.done?'Reopen':'Close follow-up'));
  }
  if(key==='privacy') return settingsView();
  if(key==='roll'){
    const csv=await api(p.id+'/export/roll',null,true);
    return modal('Update rent roll',form('roll','<p>This replaces the current roll and recalculates all checks. Existing documents and follow-ups stay in place.</p>'+rollInput(await csv.text()),'Replace rent roll'),true);
  }
  if(key==='print') return window.print();
  if(key==='baseline') return modal('Save comparison baseline',form('baseline',`<p>Keep the current roll, checked rents, requirements, flags and file numbers for comparison. This replaces any previous baseline, even if it includes removed records. ${owns()?'Export the current report first if you need to retain it.':'Ask the owner to export the current report first if you need to keep it.'}</p>`,'Save baseline'));
  if(key==='export') return modal('Export property review',`<p>${esc(p.name)} · ${esc(p.city)}</p>
    <div class="stack">${btn('save:report','Unit checks · CSV','export')}${btn('save:record','Review record · JSON','export')}${btn('save:roll','Current rent roll · CSV','export')}</div>
    <p>The JSON includes file details, hashes, follow-ups, change comparisons and ${rust?'up to 200 recent changes':'history'}. Original files, extracted pages${rust?' and the tenant directory':''} stay here.</p>`);
  if(key==='save') return download('export/'+x,'housefile-'+p.id+'-'+x+(x==='record'?'.json':'.csv'));
  if(key==='upload') return modal('Add documents',form('upload',`<p>${esc(p.name)} · Use fictional records only. Each file should contain one document.</p><label class="drop">Select one or more files<input type="file" name="file" multiple required accept="${rust?(state.settings.pdf?.enabled?'.pdf,.txt,.md':'.txt,.md'):'.pdf,.txt,.md,.docx,.png,.jpg,.jpeg'}"></label>
    <small>${rust?esc(intelligenceView.uploadHint()):'PDF, DOCX, PNG, JPEG, TXT or Markdown · 12 MiB per file. Scans need local Tesseract.'} Check all extracted fields.</small><p id="progress"></p>`,'Import files'));
  if(key==='suggest') {$('#query').value=x;await submit($('#find'));return;}
  if(key==='generate') {
    if($('#query').value.trim()!==query) throw Error('Search again with the edited question.');
    const cfg=state.settings;
    return modal('Generate an answer',form('generate',`<p>${esc(cfg.provider)} · ${esc(cfg.model)}</p><p>${cfg.mode==='cloud'?'These excerpts and your question will leave this computer. The provider may charge your account and retain content.':'The local server will receive your question and these excerpts.'}</p>
      <b>${esc(query)}</b>${results.hits.map(h=>`<p>${esc(h.text)}</p>`).join('')}`,cfg.mode==='cloud'?'Send to '+cfg.provider:'Generate locally'));
  }
}
async function submit(f) {
  if (rust && f.dataset.type==='signin') return signIn();
  if (!allowed(f.dataset.type)) return;
  const [key,id]=f.dataset.type.split(':'), fd=new FormData(f), data=Object.fromEntries(fd);
  if (rust && key.startsWith('fc')) return forecastView.submitForm(key,id,data,f);
  if (rust && key.startsWith('acct')) return accountingView.submitForm(key,id,data,f);
  if (rust && key.startsWith('svc')) return servicesView.submitForm(key,id,data,f);
  if (rust && key.startsWith('mail')) return mailView.submitForm(key,id,data,f);
  if (rust && key==='wfEdit') return workflowView.act('wfPreview');
  if (rust && key.startsWith('maint')) return maintenanceView.submitForm(key,id,data,f);
  if (rust && key!=='find' && key.startsWith('fin')) return financeView.submitForm(key,id,data,f);
  if (rust && key.startsWith('plan')) return buildingView.submitForm(key,id,data,f);
  const post=(path,body)=>api(p.id+'/'+path,body);
  let target=p?.id, next=tab;
  if (rust && workspace.forms.includes(key)) return workspace.submitForm(key,id,data);
  if(key==='find'||key==='generate'){
    const payload=key==='find'?{query:data.query.trim()}:{query,generate:true,consent:state.settings.provider,sources:results.hits.map(h=>[h.doc_id,h.page,h.text])};
    const response=await post('search',payload);
    results=response;query=payload.query;dialog.close();render();return;
  }
  if(key==='upload') {
    const files=fd.getAll('file'), errors=[]; let first, count=0;
    for(const file of files) {
      const input=new FormData();input.set('file',file);
      $('#progress').textContent=`Importing ${++count} of ${files.length}…`;
      try {const r=await post('upload',input);first ||= r.id;p.version++;}
      catch(err){if (rust && !session) return; errors.push(file.name+' — '+err.message);}
    }
    tab='Documents';filter='To review';await refresh();
    if(errors.length) {$('#progress').textContent=`Imported ${files.length-errors.length} of ${files.length}.`;throw Error(errors.join('\n'));}
    dialog.close();return showDoc(first);
  }
  if(key==='new'){target=(await api('properties',data)).id;next='Handover';query='';}
  if(key==='roll'||key==='baseline') await post(key,data);
  if(key==='verify'||key==='remove') await post('doc/'+id,key==='remove'?{remove:true}:data);
  if(key==='task') {await post('tasks',data);next='Follow-ups';}
  if(key==='resolve') await post('tasks',{...data,id:Number(id),done:!p.tasks.find(t=>t.id===Number(id)).done});
  tab=next;filter='All';dialog.close();await refresh(target);notify('Saved');
}
let busy=false;
async function perform(fn) {
  if(busy) return;
  busy=true;document.body.setAttribute('aria-busy','true');
  if(dialog.open) $('#error').textContent='';
  try {await fn();} catch(e) {error(e);} finally {busy=false;document.body.removeAttribute('aria-busy');}
}
document.addEventListener('click',e=>{
  const a=e.target.closest('[data-action]');
  if (rust && a?.dataset.action==='signout') return signOut();
  if(a)perform(()=>go(a.dataset.action));
});
document.addEventListener('keydown',e=>{if(e.target.matches('.floor')&&['Enter',' '].includes(e.key)){e.preventDefault();perform(()=>go(e.target.dataset.action));}});
document.addEventListener('submit',e=>{e.preventDefault();perform(()=>submit(e.target));});
dialog.addEventListener('close',()=>{if(rust&&!dialog.open)dialog.replaceChildren();});
dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
dialog.addEventListener('change',e=>{if(e.target.id==='csv'&&e.target.files.length)perform(async()=>{dialog.querySelector('textarea').value=await e.target.files[0].text();});});
if (rust) {
  document.addEventListener('visibilitychange',checkExpiry);
  window.addEventListener('pagehide',()=>signOut());
  signOut();
} else {
  refresh().catch(e=>{shell.textContent='Unable to open Annixe. '+e.message;});
}

function issueName(issue) {
  const [kind,status] = issue.split(' · ');
  const names={Review:' needs review',Missing:' missing',Unexpected:' outside requirements',Multiple:' has multiple files'};
  return status?kind+(names[status]||' · '+status):kind;
}
const plural = (n,one,many=one+'s')=>n+' '+(n===1?one:many);
function changesText({before:a,after:b}) {
  if (!a) return 'Added to roll';
  if (!b) return 'Removed from roll';
  const lines=[];
  if (a.expected!==b.expected) lines.push(`Roll CHF ${money(a.expected)} → ${money(b.expected)}`);
  if (a.rent!==b.rent) lines.push(`Checked CHF ${money(a.rent)} → ${money(b.rent)}`);
  if (a.dep!==b.dep) lines.push(b.dep?'Deposit now required':'Deposit requirement removed');
  if (a.adj!==b.adj) lines.push(b.adj?'Adjustment now required':'Adjustment requirement removed');
  const added=b.issues.filter(t=>!a.issues.includes(t)), removed=a.issues.filter(t=>!b.issues.includes(t));
  if (added.length) lines.push('New flags — '+added.map(issueName).join(', '));
  if (removed.length) lines.push('No longer flagged — '+removed.map(issueName).join(', '));
  const previous=a.evidence.flat(),current=b.evidence.flat();
  const extra=current.filter(id=>!previous.includes(id)), gone=previous.filter(id=>!current.includes(id));
  if(extra.length) lines.push('Added '+extra.map(id=>'#'+id).join(', '));
  if(gone.length) lines.push('Removed '+gone.map(id=>'#'+id).join(', '));
  if(!lines.length) lines.push('Evidence changed category');
  return lines.join(' · ');
}
function reportView() {
  const issues=pending(p);
  const checked=p.rows.filter(r=>r.rent);
  const differences=checked.filter(r=>r.status==='Mismatch').length;
  const alerts=p.docs.filter(d=>!d.reviewed||p.unmatched.includes(d.id));
  const links = r=>r.checks.flatMap(c=>c.ids.map(id=>btn('doc:'+id,'#'+id+' '+c.category,'','plain')));
  const tasks=timeline(p.docs.filter(d=>d.reviewed&&d.date),openTasks(p));
  return `<article class="report">
    <div class="sectionhead"><h1>Owner report</h1>
      <div class="flex noprint">${p.rows.length?btn('baseline',p.baseline?'Replace baseline':'Save baseline','clock'):''}${btn('print','Print / PDF','file','primary')}</div></div>
    <p>${esc(p.name)} · ${esc(p.city)} · ${esc(p.owner)} · ${esc(p.manager)} · ${date(state.today)} · Revision ${p.version}${p.sample?' · Demo':''}</p>
    <div class="summary">${p.rows.length?`${issues.length} of ${p.rows.length} units flagged. Of ${plural(checked.length,'rent checked','rents checked')}, ${differences} ${differences===1?'differs':'differ'} from the roll.`:'No rent roll loaded.'} ${alerts.length?plural(alerts.length,'file needs','files need')+' review or a unit match.':''}
    <small>This review covers only the supplied records and requirements. Verify amendments and effective dates before changing rent or accepting a handover.</small></div>
    ${rust?intelligenceView.report():''}
    <h2 class="spaced">Changes since review</h2>
    ${p.baseline?`<p>Compared with revision ${p.baseline.version} saved ${esc(p.baseline.at)} UTC. ${plural(p.changes.length,'unit record')} changed.</p>
      ${p.changes.map(c=>`<div class="change"><b>${esc(c.unit)}</b> ${esc(changesText(c))}</div>`).join('')}`:
      edits()?'<p>No baseline saved. Save this unit register to compare the next delivery.</p>':'<p>No baseline saved.</p>'}
    <h2 class="spaced">Flagged units</h2>
    <section class="panel">${issues.map(r=>`<div class="line">${btn('unit:'+rowIndex(r.unit),r.unit,'','unit plain')}<span><b>${esc(r.issues.map(issueName).join(', '))}</b>
        <small>Roll CHF ${money(r.expected)} · ${r.rent?'Checked CHF '+money(r.rent):'Checked rent unavailable'}${r.status==='Mismatch'?' · Difference CHF '+(Number(r.delta)>0?'+':'')+money(r.delta):''}</small>
        <span class="links">${links(r).join('')}</span></span></div>`).join('')||empty(p.rows.length?'No flagged units in the supplied roll.':'No units available to compare.')}</section>
    ${alerts.length?`<h2 class="spaced">Files to check</h2><section class="panel">${alerts.map(fileRow).join('')}</section>`:''}
    <h2 class="spaced">Open follow-ups and recorded deadlines</h2>
    <section class="panel">${tasks.map(x=>x.html).join('')||empty('None recorded.')}</section>
    <p>File numbers refer to the review record for this property.${owns()?' Export the JSON with this report to retain file names, hashes, closed follow-ups and the activity log.':''}</p>
  </article>`;
}

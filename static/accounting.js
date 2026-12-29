'use strict';

const accountingView=(()=>{
  let data,pid,rows,reversed,page,review,format;
  const systems={banana:'Banana Accounting',sap:'SAP Business One',bexio:'bexio',cashctrl:'CashCtrl',
    psipenta:'PSIpenta',abacus:'Abacus',proalpha:'proALPHA',csv:'Other ERP'};
  const guidance={
    banana:'Tab-separated transactions for Banana Accounting.',
    sap:'Service Layer journal entries. Send one JSON object per request in your integration.',
    bexio:'Manual entries in JSON. Use your bexio account IDs and CHF currency ID.',
    cashctrl:'One journal form per line. Use CashCtrl account IDs.'
  };
  const csv=()=>!Object.hasOwn(guidance,format);
  const codes=()=>data.balances.map(b=>b.account);
  const amount=cents=>(cents/100).toLocaleString('de-CH',{minimumFractionDigits:2,maximumFractionDigits:2});
  const active=()=>session&&owns()&&tab==='Accounting'&&pid===p.id&&data?.version===p.version;
  const ask=(body,raw=false)=>api(pid+'/accounting',body,raw);
  const per=10;
  function clear(){
    data=pid=review=rows=reversed=undefined;
    page=0;format='banana';
  }
  async function load(){
    clear();
    if(!owns())return;
    const id=p.id;
    const result=await api(id+'/accounting');
    if(!session||p.id!==id||!owns())return;
    if(result.version!==p.version)throw Error('Reopen Accounting to see the latest postings.');
    pid=id;data=result;
    rows=[...data.ledger.map(posting=>({posting,source:'ledger'})),...data.rows].reverse()
      .sort((a,b)=>b.posting.date.localeCompare(a.posting.date));
    reversed=new Set(data.rows.map(r=>r.reverses));
  }
  const dates=(name,label,value=data.today)=>field(name,label,value,`type="date" required max="${data.today}"`);
  const pick=(name,label,items,current)=>`<label>${label}<select name="${name}" required>${items.map(([value,title])=>
      `<option value="${esc(value)}" ${current===value?'selected':''}>${esc(title)}</option>`).join('')}</select></label>`;
  const summary=(label,value)=>`<span><small>${label}</small><b>${amount(value)}</b></span>`;
  const accounts=(name,label,value)=>pick(name,label,data.balances.map(b=>[b.account,b.account+' · '+b.label]),value);
  const source=r=>r.invoice?'Supplier invoice':(systems[r.source]||{manual:'Manual',ledger:'Ledger',reversal:'Reversal'}[r.source]);
  const line=(row,index)=>`<button class="line" data-action="acctDetail:${index}"><span><b>${esc(row.posting.description)}</b>
    <small>${date(row.posting.date)} · ${esc(row.posting.reference)} · ${source(row)}${reversed.has(row.id)?' · Reversed':''}</small></span>
    <span class="acctValue">${amount(row.posting.amount_cents)}<small>${row.posting.debit} / ${row.posting.credit}</small></span>${icon('chevron')}</button>`;
  function journal(){
    const i=page*per;
    return rows.slice(i,i+per).map((r,j)=>line(r,i+j)).join('')+(rows.length>per?
      `<div class="tablefoot">${i?btn('acctPage:-1','Previous'):'<span></span>'}
      <small>${i+1}–${Math.min(i+per,rows.length)} of ${rows.length}</small>
      ${i+per<rows.length?btn('acctPage:1','Next'):'<span></span>'}</div>`:'')||empty('Record a rent charge or add your first entry.');
  }
  function view(){
    if(!active())return '';
    return `<div class="acct">
      <div class="sectionhead"><h2>Property accounts · CHF</h2><div class="flex">
      ${btn('acctTransfer','Import & export','export')+btn('acctInvoice','Book invoice','file')+btn('acctNew','New entry','add','primary')}</div></div>
      <section class="panel acctTotals">
      ${summary('Rental income',data.income_cents)+summary('Operating costs',data.expense_cents)+summary('Operating result',data.result_cents)}
      </section>
      <small class="finNote">All postings through ${date(data.today)}. Rent counts on its due date. Receipts reduce the balance owed.</small>
      <div class="acctGrid"><div>
      <div class="sectionhead"><h2>Trial balance</h2>${btn('acctClose','Close period','lock')}</div>
      <section class="panel acctBalance">
      <div class="acctSplit"><small>Account</small><small>Debit</small><small>Credit</small></div>
      ${data.balances.map(b=>`<div class="acctSplit"><span>${esc(b.label)}<small>${b.account}</small></span>
      <span>${amount(b.debit_cents)}</span><span>${amount(b.credit_cents)}</span></div>`).join('')}
      <div class="acctSplit"><b>Total</b>${['debit_cents','credit_cents'].map(k=>`<b>${amount(data.balances.reduce((s,b)=>s+b[k],0))}</b>`).join('')}</div></section>
      <small class="finNote">${data.closed?'Closed through '+date(data.closed):'All periods open'} · ${btn('auditOpen','Audit trail','clock','plain')}</small>
      </div><div><div class="sectionhead"><h2>Journal</h2><small>Debit / Credit</small></div><section class="panel" id="acctRows">${journal()}</section></div></div>
      </div>`;
  }
  function entry(invoice){
    const files=p.docs.filter(d=>d.reviewed&&d.category==='Invoice');
    const visits=data.contracts.flatMap(c=>c.visits.map(v=>[c.id+':'+v.scheduled,c.title+' · '+date(v.date)+' · CHF '+v.cost]));
    if(invoice&&(!files.length||!visits.length)){
      return modal('Book supplier invoice',`<p>Match one reviewed invoice to a completed service visit.</p>
        ${!files.length?btn('tab:Documents','Review an invoice','file'):''}
        ${!visits.length?btn('tab:Services','Record a visit','calendar'):''}`);
    }
    modal(invoice?'Book supplier invoice':'New journal entry',form(invoice?'acctBill':'acctPost',
      (invoice?pick('document','Reviewed invoice',files.map(d=>[d.id,d.name]))+pick('visit','Completed visit',visits)+
        '<small>Debit 6000 · Operating costs. Credit 2000 · Suppliers payable. Record settlement separately.</small>':
        '<p>Manual entries affect these accounts only. Record rent payments in the ledger.</p>')+
      `<div class="acctFields">${dates('day','Posting date')+field('amount','Amount in CHF','','required inputmode="decimal"')}</div>`+
      field('reference','Unique reference','','required maxlength="80"')+
      field('description','Description','','required maxlength="50"')+
      (invoice?field('reason','Explain any difference from the visit cost','','maxlength="200"'):
        `<div class="acctFields">${accounts('debit','Debit','6000')+accounts('credit','Credit','1020')}</div>`),
      invoice?'Book invoice':'Post entry'));
  }
  function detail(r){
    const t=r.posting,v=r.invoice,original=r.reverses&&rows.find(x=>x.id===r.reverses);
    modal('Journal entry',`<p>${esc(t.description)}</p><div class="summary">CHF ${amount(t.amount_cents)} · ${date(t.date)}
      <br>Debit ${t.debit} · Credit ${t.credit}<br>${esc(t.reference)} · ${source(r)}
      ${r.batch?'<br>Batch '+r.batch:''}${original?'<br>Reverses '+esc(original.posting.reference):''}</div>
      ${v?`<p>Scheduled ${date(v.scheduled)} · Visit cost CHF ${amount(v.expected_cents)}</p><p>${esc(v.reason)}</p>
        ${doc(v.document_id)?btn('original:'+v.document_id,'Download invoice','file'):'Invoice no longer on file'}`:''}
      ${!r.id?'<p>Manage this entry in the ledger.</p>':reversed.has(r.id)?'<p>Reversed</p>':
        r.reverses?'':btn('acctReverse:'+r.id,'Reverse entry')}`);
  }
  function transfer(){
    review=undefined;
    modal('Import & export',`<div class="acctChoices">${Object.entries(systems).map(([key,title])=>
      `<button class="line" data-action="acctSystem:${key}"><span><b>${title}</b><small>${({banana:'Transactions · TXT',sap:'Service Layer · JSON',bexio:'Manual entries · JSON',cashctrl:'Journal forms · TXT'})[key]||'Mapped CSV · Site-specific'}</small></span>${icon('chevron')}</button>`).join('')}</div>
      <small>Files stay between this device and Annixe. No external posting.</small>`);
  }
  function connection(){
    const configured=data.mappings[format]||['banana','sap'].includes(format);
    modal(systems[format],`<p>${guidance[format]||'Map a six-column CSV with your integration team. Your installation needs a matching import or conversion step.'}</p>
      <div class="flex acctBar">${btn('acctTransfer','Switch system')+btn('acctMap','Map accounts','grid')}</div>
      ${configured?`<h2>Import entries</h2>
      <form data-type="acctPreview"><label>UTF-8 file · Up to 1 MiB<input name="file" type="file" required></label>
      <button>Preview import</button></form>
      <h2 class="spaced">Export journal</h2>${form('acctExport',`<div class="acctFields">${dates('from','From',rows.at(-1)?.posting.date||data.today)+dates('through','Through')}</div>
      <small>Includes active ledger postings, adjustments and reversals. Limit 2,000 entries per file.</small>`,'Download file')}`:
      '<p>Set up account codes before exchanging entries.</p>'}`);
  }
  function configure(){
    const current=data.mappings[format],numeric=['bexio','cashctrl'].includes(format);
    const columns=['Date','Reference','Description','Debit','Credit','Amount'];
    modal('Map accounts · '+systems[format],form('acctMapping',
      `<p>Enter the external ${numeric?'IDs':'account codes'} for this property.</p><div class="acctFields">${data.balances.map(b=>field(b.account,b.account+' · '+b.label,current?.accounts[b.account]??(numeric?'':b.account),'required maxlength="64"')).join('')}
      ${format==='bexio'?field('chf','CHF currency ID',current?.chf_id||'','required inputmode="numeric"'):''}</div>`+
      (csv()?`<h2>CSV columns</h2><small>Use YYYY-MM-DD and decimal points. Import columns can appear in any order.</small>
      ${pick('separator','Separator',[[';','Semicolon'],[',','Comma'],['tab','Tab']],current?.delimiter==='\t'?'tab':current?.delimiter)}
      <div class="acctFields">${columns.map((s,i)=>field('column'+i,s,current?.columns?.[i]??s,'required maxlength="48"')).join('')}</div>`:''),
      'Save mapping'),true);
  }
  function preview(){
    const {rows,totals}=review;
    modal('Review import',`<p>${systems[format]} · ${plural(rows.length,'posting')} · CHF ${amount(rows.reduce((s,r)=>s+r.amount_cents,0))}</p>
      <div class="acctPreview" tabindex="0" aria-label="Proposed postings">${rows.map(r=>`<div class="line"><span><b>${esc(r.description)}</b><small>${date(r.date)} · ${esc(r.reference)}</small></span>
      <span class="acctValue">${amount(r.amount_cents)}<small>Dr ${r.debit} / Cr ${r.credit}</small></span></div>`).join('')}</div>
      <p>Operating result changes by CHF ${amount(totals.result_cents)}. The rent ledger stays unchanged.</p>
      <small>Approval expires in five minutes. Check for duplicate entries under different references.</small>
      <footer>${btn('close','Cancel')+btn('acctApprove','Post import','check','primary')}</footer>`,true);
  }
  async function save(command,message){
    await ask(command);
    dialog.close();
    await refresh();
    notify(message);
  }
  async function act(key,x){
    if(!active())return;
    if(key==='acctPage'){
      page+=Number(x);
      $('#acctRows').innerHTML=journal();
      $('#acctRows button')?.focus();
    }
    if(key==='acctNew'||key==='acctInvoice')return entry(key==='acctInvoice');
    if(key==='acctDetail')return detail(rows[x]);
    if(key==='acctReverse')return modal('Reverse entry',form('acctUndo:'+x,dates('day','Reversal date')+field('reason','Reason','','required maxlength="50"'),'Post reversal'));
    if(key==='acctClose')return modal('Close period',form('acctLock',
      '<p>All journal and ledger postings through this date will be locked, including voids. You cannot reopen a closed period.</p>'+
      dates('through','Close through')+'<label class="acctConfirm"><input type="checkbox" required> I checked the balances and exported the journal.</label>','Close period'));
    if(key==='acctTransfer')return transfer();
    if(key==='acctSystem'){format=x;return connection();}
    if(key==='acctMap')return configure();
    if(key==='acctApprove'&&review)return save({op:'import',format,text:review.text,ticket:review.ticket},'Import posted');
  }
  async function submitForm(key,id,d){
    if(!active())return;
    if(key==='acctLock')return save({op:'close',...d},'Period closed');
    if(key==='acctUndo')return save({op:'reverse',id:Number(id),...d},'Reversal posted');
    if(key==='acctPost')return save({op:'post',...d},'Entry posted');
    if(key==='acctBill'){
      const [contract,scheduled]=d.visit.split(':');
      const {document,reason,day,reference,description,amount:sum}=d;
      return save({op:'post',day,reference,description,amount:sum,debit:'6000',credit:'2000',
        invoice:{contract_id:Number(contract),scheduled,document_id:Number(document),reason}},'Invoice booked');
    }
    if(key==='acctPreview'){
      if(!d.file.size||d.file.size>1048576)throw Error('Choose a nonempty file up to 1 MiB.');
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await d.file.arrayBuffer());
      if(!active())return;
      review={...await ask({op:'preview',format,text}),text};
      return preview();
    }
    if(key==='acctMapping'){
      const mapping={accounts:Object.fromEntries(codes().map(a=>[a,d[a]])),chf_id:Number(d.chf||0)};
      if(csv())Object.assign(mapping,{columns:Array.from({length:6},(_,i)=>d['column'+i]),delimiter:d.separator==='tab'?'\t':d.separator});
      const system=format;
      await save({op:'map',format,mapping},'Mapping saved');
      if(active()){format=system;connection();}
    }
    if(key==='acctExport'){
      const blob=await ask({op:'export',format,...d},true);
      const ext=csv()?'csv':['sap','bexio'].includes(format)?'json':'txt';
      const a=document.createElement('a'),url=URL.createObjectURL(blob);
      a.href=url;a.download=`annixe-${format}-${d.from}-${d.through}.${ext}`;
      downloads.add(url);a.click();
      setTimeout(()=>{URL.revokeObjectURL(url);downloads.delete(url);},5000);
      dialog.close();
    }
  }
  return {clear,load,view,act,submitForm};
})();

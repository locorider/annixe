'use strict';

const intelligenceView = (() => {
  function uploadHint() {
    const pdf=state.settings.pdf;
    if (!pdf?.enabled) return 'UTF-8 TXT or Markdown · 1 MiB per file. PDF import is off on this server.';
    const scans=pdf.ocr.length?'Local OCR for scans ('+pdf.ocr.join(', ')+').':'Use searchable PDFs. OCR is unavailable.';
    return 'PDF, UTF-8 TXT or Markdown · 1 MiB and 100 pages per file. '+scans;
  }

  const cents = amount => Math.round(Number(amount)*100);
  const chf = value => 'CHF '+money(value/100);
  const aboveBelow = value => value>0?'above':'below';
  const unit = i => btn('unit:'+i,p.rows[i].unit,'','plain');
  const adjustments = () => p.rows.flatMap((r,i)=>
    r.checks.some(c=>c.category==='Rent adjustment'&&c.ids.length)?[i]:[]);
  const listLinks = (items,link) => items.slice(0,4).map(link).join('')+
    (items.length>4?'<small>+'+(items.length-4)+' more below</small>':'');

  function documents() {
    if (sharedFiles(p) || !p.docs.length) return '';
    const matches=adjustments();
    const detail=matches.length ? plural(matches.length,'unit')+' with rent adjustments' :
      'Lease checks, missing files and the next deadline';
    return `<div class="intelBar">
      <div><b>Handover brief</b><small>${detail}</small></div>
      <div class="flex">${matches.length?btn('intelList','Compare amendments','file'):''}
        ${btn('intelBrief','View brief','chevron','plain')}</div>
    </div>`;
  }

  function report() {
    if (sharedFiles(p) || !p.rows.length) return '';
    const checked=p.rows.filter(r=>r.rent);
    const amount=rows=>rows.reduce((sum,r)=>sum+cents(r.expected),0);
    const gaps=p.rows.flatMap((r,i)=>r.checks.filter(c=>c.status==='Missing')
      .map(c=>({i,category:c.category})));
    const diffs=p.rows.flatMap((r,i)=>r.status==='Mismatch'?[{r,i}]:[]);
    const missing=new Map();
    for (const {category} of gaps) missing.set(category,(missing.get(category)||0)+1);
    const changes=[];
    for (const sign of [1,-1]) {
      const side=diffs.filter(({r})=>Math.sign(cents(r.delta))===sign);
      const sum=side.reduce((total,{r})=>total+Math.abs(cents(r.delta)),0);
      if (sum) changes.push(chf(sum)+' '+aboveBelow(sign)+' the roll across '+plural(side.length,'unit'));
    }
    const dates=[
      ...openTasks(p).map(t=>({date:t.due,text:t.title,action:'resolve:'+t.id})),
      ...p.docs.filter(d=>d.reviewed && d.date).map(d=>({date:d.date,text:d.name,action:'doc:'+d.id}))
    ].sort((a,b)=>a.date.localeCompare(b.date));
    const first=dates[0];
    const covered=chf(amount(checked))+' of '+chf(amount(p.rows))+' in monthly roll rent has a checked amount to compare.';
    const gapSummary=[...missing].map(([k,n])=>k+' × '+n).join(' · ');
    return `<div class="sectionhead"><h2 id="intelBrief">Handover brief</h2>
      ${adjustments().length?btn('intelList','Compare amendments','file','noprint'):''}</div>
      <section class="panel intelSummary">
      <div><b>Rent coverage</b><span>${covered}
        <small>Amounts come from the roll. This measure excludes unverified rents.</small></span></div>
      ${changes.length?`<div><b>Monthly differences</b><span>${changes.join(' · ')}
        <span class="intelLinks">${listLinks(diffs,({r,i})=>r.source?
          btn('doc:'+r.source,r.unit+' · '+(cents(r.delta)>0?'+':'')+money(r.delta),'file','plain'):unit(i))}</span>
      </span></div>`:''}
      ${gaps.length?`<div><b>Records to request</b><span>${esc(gapSummary)}
        <span class="intelLinks">${listLinks([...new Set(gaps.map(g=>g.i))],unit)}</span></span></div>`:''}
      ${first?`<div><b>${first.date<state.today?'Earliest past date':'Next date'}</b>
        <span>${date(first.date)} · ${btn(first.action,first.text,'','plain')}</span></div>`:''}
      </section>`;
  }

  function sourceLines(content) {
    const entries=[];
    for (const [index,page] of content.pages.entries()) {
      for (const item of page.split('\n',8193)) {
        const text=item.trim();
        if (!text) continue;
        if (entries.length===8192) return {entries,partial:true};
        entries.push({text,key:text.replace(/\s+/g,' '),page:index+1,order:entries.length});
      }
      if (page.split('\n',8194).length>8192) return {entries,partial:true};
    }
    return {entries,partial:false};
  }

  const rental=/\b(?:chf|rent|effective|valid from|ab dem|gültig|mietzins|nettomiete|loyer|effet|affitto|decorrenza)\b/i;

  function side(d,content,own,other) {
    const all=!own.partial&&!other.partial;
    const lookup=new Set(other.entries.map(line=>line.key));
    const lines=own.entries.map(line=>{
      const unique=all&&!lookup.has(line.key);
      const position=line.text.search(rental);
      return {...line,unique,position,priority:Number(unique)*2+Number(position>=0)};
    }).sort((a,b)=>b.priority-a.priority||a.order-b.order).slice(0,6).sort((a,b)=>a.order-b.order);
    const excerpts=lines.map(({text,page,unique,position})=>{
      const offset=Math.max(0,position-75);
      const fragment=(offset?'…':'')+text.slice(offset,offset+235)+(offset+235<text.length?'…':'');
      const label='Page '+page+(content.ocr_pages?.includes(page)?' · OCR':'');
      return `<div class="intelLine${unique?' changed':''}">
        <span>${esc(fragment)}</span>
        <small>${btn('doc:'+d.id+':'+page,label,'','plain')}${unique?' · Only here':''}</small>
      </div>`;
    }).join('');
    return `<section><div class="sectionhead"><b>${esc(d.category)}</b>
      ${tag(d.reviewed?'Checked':'Unchecked',d.reviewed?'green':'amber')}</div>
      <div class="intelAmount">${d.reviewed&&d.rent?chf(cents(d.rent)):'Unverified'}</div>
      ${btn('doc:'+d.id,d.name,'file','plain')}
      <div class="intelText">${excerpts}</div></section>`;
  }

  function sources(r,category) {
    const ids=r.checks.find(c=>c.category===category)?.ids||[];
    return ids.map(doc).filter(Boolean);
  }

  function chooser(i,leases,changes) {
    const options=(items,label)=>`<div><b>${label}</b>${items.map(d=>`<label class="intelOption">
      <input type="radio" name="intel${label}" value="${d.id}" ${items.length===1?'checked':''}>
      <span>${esc(d.name)}<small>#${d.id} · ${d.reviewed?'Checked':'Unchecked'}</small></span></label>`).join('')}</div>`;
    modal(fmtUnit(p.rows[i].unit),`<p>Multiple files match. Choose one record from each group. No record will be marked current.</p>
      <div class="intelSides">${options(leases,'Lease')}${options(changes,'Adjustment')}</div>
      <footer>${btn('intelPair:'+i,'Compare selected files','file','primary')}</footer>`,true);
  }

  async function compare(i,pair) {
    const r=p.rows[i];
    if (!r) throw Error('Open the current register and choose the unit again.');
    const leases=sources(r,'Lease'), changes=sources(r,'Rent adjustment');
    if (!leases.length || !changes.length) {
      return modal(fmtUnit(r.unit),`<p>The comparison needs both a lease and a rent adjustment. Check the unit and category of each file.</p>
        ${leases.concat(changes).map(fileRow).join('')}
        <footer>${btn('unit:'+i,'Unit checks','grid')}${btn('upload','Add documents','upload','primary')}</footer>`);
    }
    const multiple=leases.length>1||changes.length>1;
    if (multiple&&!pair) return chooser(i,leases,changes);
    const select=(items,label)=>multiple?items.find(d=>d.id===Number(dialog.querySelector('[name="intel'+label+'"]:checked')?.value)):items[0];
    const lease=select(leases,'Lease'), change=select(changes,'Adjustment');
    if (!lease||!change) throw Error('Choose one lease and one adjustment.');
    const [a,b]=await Promise.all([lease,change].map(d=>api(p.id+'/doc/'+d.id)));
    if (!session) return;
    const base=sourceLines(a), revision=sourceLines(b);
    let comparison='Check both documents and confirm their rent amounts to compare the monthly figures.';
    if (lease.reviewed && change.reviewed && lease.rent && change.rent) {
      const delta=cents(change.rent)-cents(lease.rent), roll=cents(change.rent)-cents(r.expected);
      comparison=delta?'The adjustment is '+chf(Math.abs(delta))+' '+aboveBelow(delta)+' the lease per month.':'Both documents state the same monthly rent.';
      comparison+=roll?' It is '+chf(Math.abs(roll))+' '+aboveBelow(roll)+' the roll.':' The adjusted rent matches the roll.';
    }
    modal(fmtUnit(r.unit)+' · Rent comparison',`<div class="intelCompare">
      <div class="intelResult"><b>Roll · ${chf(cents(r.expected))} per month</b><p>${comparison}</p>
        <small>Confirm effective dates and signatures before acting. ${multiple?'Several files exist for this unit. ':''}This comparison cannot establish which terms apply.</small></div>
      <div class="intelSides">${side(lease,a,base,revision)}${side(change,b,revision,base)}</div>
      <small>${base.partial||revision.partial?'Long document. The preview covers only the first lines.':'“Only here” marks a line absent from the other extraction after spacing is normalised.'} Excerpts prioritise rent and date wording. Check both originals.</small>
      <footer>${btn('unit:'+i,'Unit checks','grid')}${btn('intelAsk:'+i,'Search this unit','search')}</footer>
    </div>`,true);
  }

  async function act(key,x) {
    if (!p || sharedFiles(p)) return;
    if (key==='intelBrief') {
      await go('tab:Report');
      $('#intelBrief')?.scrollIntoView({block:'start'});
    }
    if (key==='intelList') {
      await refresh();
      if (!session || sharedFiles(p)) return;
      const ids=adjustments();
      if (!ids.length) throw Error('No rent adjustment is linked to this roll.');
      if (ids.length===1) return compare(ids[0],false);
      return modal('Rent adjustments',ids.map(i=>
        `<button class="line" data-action="intelCompare:${i}"><span><b>${esc(fmtUnit(p.rows[i].unit))}</b>
         <small>Roll · ${chf(cents(p.rows[i].expected))}</small></span>${icon('chevron')}</button>`).join(''));
    }
    if (key==='intelCompare'||key==='intelPair') return compare(Number(x),key==='intelPair');
    if (key==='intelAsk') {
      const code=p.rows[x].unit;
      await go('tab:Search');
      $('#query').value='Which rent adjustment and effective date are recorded for '+code+'?';
      return submit($('#find'));
    }
  }

  return {documents,report,act,uploadHint};
})();

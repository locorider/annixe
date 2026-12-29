'use strict';

const forecastView=(()=>{
  let source, pid, current, selected;
  const active=()=>owns() && tab==='Forecast' && source && pid===p.id && p.version===source.version;
  const price=n=>(n/100).toLocaleString('de-CH',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2});
  const chf=n=>'CHF '+price(n);
  const count=items=>Object.keys(items).length;
  const month=(row,year=true)=>new Date(row.month+'-01T12:00:00Z').toLocaleDateString('en-GB',{
    timeZone:'UTC',month:'short',year:year?'numeric':undefined
  });
  const request=(input,raw=false)=>api(pid+'/forecast',{today:source.today,input},raw);
  const initial=()=>source.plans[0]||source.initial;
  function choose(entry){
    current=structuredClone(entry);
    selected=current.rows.findIndex(r=>r.closing_cents<0);
    if(selected<0)selected=11;
  }
  function clear(){
    source=pid=current=selected=undefined;
  }
  async function load(){
    clear();
    if(!owns())return;
    const id=p.id;
    const data=await api(id+'/forecast');
    if(!session||p.id!==id||!owns())return;
    if(data.version!==p.version)throw Error('The property changed. Reopen Forecast.');
    source=data;
    pid=id;
    choose(initial());
  }
  const totals=rows=>rows.reduce((s,r)=>s+r.net_cents,0);
  function detail(){
    const r=current.rows[selected];
    return `<span><small>Selected month</small><b>${month(r)}</b></span>
      <span><small>Rent after loss</small><b>${chf(r.rent_cents+r.letting_cents-r.loss_cents)}</b></span>
      <span><small>Outgoings</small><b>${chf(r.costs_cents+r.capex_cents)}</b></span>
      <span><small>Closing balance</small><b class="${r.closing_cents<0?'red':''}">${chf(r.closing_cents)}</b></span>`;
  }

  function chart(){
    const rows=current.rows;
    const closing=rows.map(r=>r.closing_cents);
    const top=Math.max(0,...closing), low=Math.min(0,...closing);
    const extent=top-low||1;
    const y=balance=>11+(top-balance)*169/extent;
    const zero=y(0);
    const ticks=[top,0,low].filter((v,i,a)=>a.indexOf(v)===i && (!v||Math.abs(y(v)-zero)>14));
    const axis=ticks.map(value=>`<text x="1" y="${y(value)+4}" fill="#546c89" font-size="11">
      ${(value/100).toLocaleString('en-GB',{notation:'compact',maximumSignificantDigits:3})}</text>`).join('');
    return `<div class="fcPlot" role="group" aria-label="Monthly closing cash in CHF. Select a month to inspect its balance.">
      <svg class="fcAxis" width="62" height="191" aria-hidden="true">${axis}</svg>
      <div class="fcBars">
      ${rows.map((r,i)=>{
        const amount=r.closing_cents;
        const yy=y(amount);
        return `<button type="button" data-action="fcMonth:${i}" aria-pressed="${i===selected}"
          aria-label="${month(r)} closing balance ${chf(amount)}" title="${month(r)} · ${chf(amount)}">
          <svg width="100%" height="191" aria-hidden="true">
            ${ticks.map(v=>`<line x1="0" y1="${y(v)}" x2="100%" y2="${y(v)}" stroke="${v===0?'#7490b1':'#c9d8ee'}"/>`).join('')}
            <rect x="17%" y="${Math.min(zero,yy)}" width="66%" height="${Math.abs(zero-yy)}"
              rx="3" fill="${amount<0?'#aa433b':'#2057c6'}"/>
          </svg>
          <span>${month(r,false)}</span></button>`;
      }).join('')}</div></div>
      <div id="fcDetail" role="status">${detail()}</div>`;
  }

  function result(){
    const rows=current.rows, last=rows.at(-1), net=totals(rows);
    const first=rows.find(r=>r.closing_cents<0);
    const worst=rows.reduce((a,b)=>a.closing_cents<=b.closing_cents?a:b);
    const stat=(name,value,hint)=>`<div><small>${name}</small>
      <b class="${value<0?'red':''}">${chf(value)}</b><small>${hint}</small></div>`;
    return `<div class="fcStats">
      ${stat('Closing cash',last.closing_cents,month(last))}
      ${stat('Net cash flow',net,'Over 12 months')}
      ${stat('Lowest close',worst.closing_cents,month(worst))}
      </div>
      <div class="fcChartTitle"><h2>Month-end cash · CHF</h2>
        ${first?tag('First shortfall · '+month(first),'rose'):tag('No month-end shortfall','green')}
      </div>
      ${chart()}
      <small>Balances include opening cash. A negative close marks a shortfall. Payments during the month can still leave a temporary gap.</small>`;
  }
  function table(){
    const rows=current.rows;
    const columns=[['Opening','opening'],['Occupied','rent'],['New rent','letting'],['Loss','loss'],
      ['Costs','costs'],['Works','capex'],['Net','net'],['Closing','closing']];
    return `<div class="sectionhead"><h2>Monthly breakdown</h2><small>CHF · Deductions shown as positive costs</small></div>
      <div class="panel"><div class="fcScroll" role="region" aria-label="Monthly cash forecast" tabindex="0">
       <table><caption>Projected amounts in CHF · ${month(rows[0])} to ${month(rows.at(-1))}</caption>
       <thead><tr><th scope="col">Month</th>${columns.map(([label])=>`<th scope="col">${label}</th>`).join('')}</tr></thead>
       <tbody>${rows.map((r,i)=>`<tr class="${i===selected?'fcSelected':''}"><th scope="row">${month(r)}</th>
       ${columns.map(([,key])=>{const value=r[key+'_cents'];return `<td class="${value<0?'red':''}">${price(value)}</td>`;}).join('')}</tr>`).join('')}</tbody>
       </table></div></div>`;
  }

  function inputs(){
    const {basis}=source, a=current.plan.assumptions;
    const amount=(name,label)=>field(name,label,a[name],'required maxlength="12" inputmode="decimal" autocomplete="off"');
    const months=(name,label,blank)=>`<label>${label}<select name="${name}">
      ${blank?'<option value="0">Keep vacant</option>':''}
      ${current.rows.map((r,i)=>`<option value="${i+1}" ${a[name]===i+1?'selected':''}>${month(r)}</option>`).join('')}
      </select></label>`;
    return `<form id="fcForm" class="panel" data-type="fcPreview">
      <h2>Assumptions</h2>
      <div class="fcBasis"><div><small>${plural(count(basis.rented),'occupied unit')}</small>
      <b>${chf(basis.rent_cents)} / mo</b></div>${btn('fcBasis','Rent sources','file','plain')}</div>
      <div class="fcFields">
        ${amount('opening','Opening cash · CHF')}
        ${amount('costs','Monthly costs · CHF')}
        ${amount('loss_pct','Rent loss · %')}
        ${months('fill_month','Let vacant units from',true)}
      </div>
      <small>${basis.asking_cents?chf(basis.asking_cents)+' monthly asking rent across '+plural(count(basis.vacant),'vacant unit')+'.':'No asking rent recorded for vacant units.'}</small>
      <div class="fcFields">
        ${amount('capex','One-off works · CHF')}
        ${months('capex_month','Payment month',false)}
      </div>
      <small>Enter the full payment for works. Monthly costs repeat for 12 months.</small>
      <p id="fcStatus" role="status"></p>
      <footer><button class="primary">Update forecast</button>${btn('fcSave','Save plan')}</footer>
    </form>`;
  }

  function view(){
    if(!active())return '';
    const {plan,rows}=current, {basis}=source;
    return `<article class="fc">
      <div class="fcTop">
        <div><h2>${esc(plan.name)}</h2><small>Cash forecast · ${month(rows[0])} to ${month(rows.at(-1))}</small></div>
        <div class="flex">
        ${source.plans.length?btn('fcList','Saved plans','file'):''}
        ${btn('fcNew','New plan','add')}
        ${btn('fcCsv','Download CSV','export')}
        </div>
      </div>
      <div class="fcLayout">
        <div id="fcResult" class="panel">${result()}</div>
        ${inputs()}
      </div>
      <div class="fcNote">${icon('calendar')}<small>Today’s occupied rents carry forward, even after a lease ends.
        ${basis.ending?plural(basis.ending,'lease')+' ending within the period. ':''}
        ${count(basis.excluded)?plural(count(basis.excluded),'unit')+' excluded. ':''}
        Plans use the latest property records each time you open them. No ledger entries change.</small></div>
      <div id="fcTable">${table()}</div>
      </article>`;
  }

  function sources(){
    const b=source.basis;
    const group=(name,items,amount=true)=>`<h3>${name}</h3>
       ${Object.entries(items).map(([unit,value])=>`<div class="fcSource"><b>${esc(unit)}</b>
          <span>${amount?chf(value):esc(value)}</span></div>`).join('')||'<small>None</small>'}`;
    modal('Rent sources',`<p>As of ${date(source.today)}. Current occupancy and the rent roll set the starting rent. The forecast assumes monthly collection, less the rent loss you enter.</p>
      ${group('Occupied · monthly roll rent',b.rented)}
      ${group('Vacant · optional asking rent',b.vacant)}
      ${group('Excluded',b.excluded,false)}
      <p>No automatic changes for lease ends, new contracts, unpaid charges or service costs. Enter your assumptions separately.</p>`);
  }
  function values(){
    const fields=Object.fromEntries(new FormData($('#fcForm')));
    for(const k of ['capex_month','fill_month'])fields[k]=Number(fields[k]);
    return fields;
  }
  const same=(a,b)=>Object.keys(a).every(k=>a[k]===b[k]);
  function modified(){
    const original=source.plans.find(x=>x.plan.id===current.plan.id)||source.initial;
    return !same(values(),original.plan.assumptions);
  }
  document.addEventListener('input',e=>{
    if(e.target.form?.id!=='fcForm'||!active())return;
    const stale=!same(values(),current.plan.assumptions);
    $('#fcStatus').textContent=stale?'Inputs changed. Update the forecast to see the new figures.':'';
    $('[data-action="fcCsv"]').disabled=stale;
    if(!stale)$('#fcStatus').textContent=modified()?'Preview · Changes are unsaved.':'';
  });
  async function preview(){
    const editor=$('#fcForm');
    if(!editor.reportValidity())return false;
    const assumptions=values();
    const data=await request({op:'preview',assumptions});
    if(!active()||!same(assumptions,values()))return false;
    current.plan.assumptions=assumptions;
    current.rows=data.rows;
    selected=assumptions.capex!=='0'&&Number(assumptions.capex)>0?assumptions.capex_month-1:11;
    $('#fcResult').innerHTML=result();
    $('#fcTable').innerHTML=table();
    $('#fcStatus').textContent=modified()?'Forecast updated. Changes are unsaved.':'Forecast updated.';
    $('[data-action="fcCsv"]').disabled=false;
    return true;
  }

  async function act(key,x){
    if(!active())return;
    const {plan}=current;
    if(key==='fcMonth'){
      selected=Number(x);
      document.querySelectorAll('.fcBars button').forEach((node,i)=>node.setAttribute('aria-pressed',String(i===selected)));
      document.querySelectorAll('#fcTable tbody tr').forEach((node,i)=>node.classList.toggle('fcSelected',i===selected));
      $('#fcDetail').innerHTML=detail();
      return;
    }
    if(key==='fcBasis')return sources();
    if(key==='fcCsv'){
      if(!same(values(),plan.assumptions))throw Error('Update the forecast before downloading it.');
      const blob=await request({op:'export',assumptions:plan.assumptions},true);
      if(!active())return;
      const link=document.createElement('a');
      link.download='annixe-forecast-'+source.today+'.csv';
      const url=URL.createObjectURL(blob);
      downloads.add(url);
      link.href=url;
      link.click();
      setTimeout(()=>{URL.revokeObjectURL(url);downloads.delete(url);},5000);
      return;
    }
    if(key==='fcSave'){
      if(!same(values(),plan.assumptions)&&!await preview())return;
      return modal('Save plan',form('fcStore',field('name','Plan name',plan.name,'required maxlength="80"')+
        '<small>Save assumptions only. The next 12 months and the rent basis update when you reopen the plan.</small>',
        plan.id?'Save changes':'Save plan')+(plan.id?btn('fcCopy','Save as a new plan','','plain'):''));
    }
    if(key==='fcCopy')return modal('Save a copy',form('fcStore:copy',field('name','New plan name','','required maxlength="80"'),'Save copy'));
    if(key==='fcList')return modal('Saved plans',source.plans.map(({plan,rows})=>
      `<div class="fcSaved"><button class="line" data-action="fcChoose:${plan.id}"><span><b>${esc(plan.name)}</b>
        <small>Projected close · ${chf(rows.at(-1).closing_cents)}</small></span>${icon('chevron')}</button>
        ${btn('fcRemove:'+plan.id,'Remove','','plain red')}</div>`).join(''));
    if(key==='fcRemove'){
      const item=source.plans.find(v=>v.plan.id===Number(x));
      return modal('Remove plan?',form('fcDelete:'+x,`<p>Remove ${esc(item.plan.name)}? This cannot be undone. Any unsaved changes on this page will be discarded.</p>`,'Remove plan'));
    }
    if(key==='fcNew'||key==='fcChoose'||key==='fcDiscard'){
      const id=x?Number(x):null;
      if(key!=='fcDiscard'&&modified())return modal('Discard changes?',form('fcDiscard:'+(id||''),'<p>The current assumptions have unsaved changes.</p>','Discard changes'));
      dialog.close();
      choose(source.plans.find(v=>v.plan.id===id)||source.initial);
      if(!id)current.plan.name='New plan';
      render();
      $('#fcForm input').focus();
    }
  }

  async function submitForm(key,id,fields){
    if(!active())return;
    if(key==='fcPreview')return preview();
    if(key==='fcDiscard')return act(key,id);
    if(!['fcDelete','fcStore'].includes(key))return;
    const result=await request(key==='fcDelete'?{op:'remove',id:Number(id)}:
      {op:'save',id:id==='copy'?null:current.plan.id,name:fields.name,assumptions:current.plan.assumptions});
    dialog.close();
    await refresh();
    if(!active())return;
    choose(source.plans.find(v=>v.plan.id===result.id)||initial());
    render();
    notify(key==='fcDelete'?'Plan removed':'Plan saved');
  }
  return {load,clear,view,act,submitForm};
})();

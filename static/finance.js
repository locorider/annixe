'use strict';

function moneyNav() {
  return `<div class="moneyNav"><h1>Finance</h1><div role="group" aria-label="Finance views">
    ${['Finance','Forecast','Accounting'].map(t=>`<button data-action="tab:${t}" ${tab===t?'aria-current="page"':''}>${t==='Finance'?'Ledger':t}</button>`).join('')}
  </div></div>`;
}

const financeView = (() => {
  let statement, property, unit, scope, page;
  const perPage = 12;
  const labels = {charge:'Rent charge',payment:'Payment',expense:'Operating expense'};
  const filters = ['All','Unpaid','Cash','Voided'];
  const value = cents => money(cents / 100);
  const chf = cents => 'CHF ' + value(cents);
  const signed = cents => (cents > 0 ? '+' : '') + value(cents);
  const inputValue = cents => (cents / 100).toFixed(2);
  const exists = () => owns() && statement && property===p.id && statement.version===p.version;
  const active = e => !e.void_reason;
  const open = e => active(e) && e.kind==='charge' && e.remaining_cents>0;
  const entry = id => statement.ledger.find(e=>e.id===Number(id));

  function clear() {
    statement=property=undefined;
    scope='All';
    unit='';
    page=0;
  }

  async function load() {
    clear();
    if (!owns()) return;
    const pid=p.id;
    const data=await api(pid+'/finance');
    if (!owns() || p.id!==pid) return;
    if (data.version!==p.version) throw Error('The ledger changed. Reopen Finance for the latest entries.');
    data.ledger.reverse().sort((a,b)=>b.date.localeCompare(a.date));
    statement=data;
    property=pid;
  }

  function openUnit(code) {
    if (!exists()) return;
    scope='All';
    page=0;
    unit=code;
  }

  function summary() {
    const s=statement, max=Math.max(1,s.received_cents,s.expenses_cents);
    const bar=(label,cents,colour)=>`<div class="finBar">
      <div><span>${label}</span><b>${chf(cents)}</b></div>
      <svg width="100%" height="8" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
        <rect width="100" height="8" fill="#d2e0f5"></rect>
        <rect width="${100*cents/max}" height="8" fill="${colour}"></rect>
      </svg></div>`;
    return `<section class="hero finHero">
      <div><div class="eyebrow">Whole building · Net cash flow · 365 days</div>
        <h1 class="${s.net_cents<0?'red':''}">${chf(s.net_cents)}</h1>
        <p>${date(s.start)} – ${date(s.today)}</p>
      </div>
      <div>
        ${bar('Rent received',s.received_cents,'#1e53c6')}
        ${bar('Operating expenses paid',s.expenses_cents,'#a66322')}
      </div>
    </section>
    <small class="finNote">Only recorded payments and expenses count. Filters apply to the ledger below. Building totals stay the same.</small>`;
  }

  function status(e) {
    if (!active(e)) return tag('Voided');
    if (e.kind!=='charge') return '';
    if (!open(e)) return tag('Paid','green');
    if (e.date<statement.today) return tag('Overdue','rose');
    return e.date===statement.today ? tag('Due today','amber') : tag('Upcoming','blue');
  }

  function ledgerRow(e) {
    const sign=e.kind==='expense'?'−':e.kind==='payment'?'+':'';
    const sub=e.kind==='charge'?'Due ':'';
    return `<button class="line finRow" data-action="finEntry:${e.id}">
      <span><b>${esc(e.reference)}</b><small>${esc(fmtUnit(e.unit))} · ${labels[e.kind]} · ${sub}${date(e.date)}</small></span>
      ${status(e)}<span class="finAmount ${active(e)?'':'finVoided'}">${sign}${value(e.amount_cents)}
      ${open(e)&&e.remaining_cents<e.amount_cents?`<small>${value(e.remaining_cents)} unpaid</small>`:''}</span>
      ${icon('chevron')}</button>`;
  }

  function selected() {
    const matches={
      All:()=>true,
      Unpaid:open,
      Cash:e=>active(e) && e.kind!=='charge',
      Voided:e=>!active(e)
    };
    return statement.ledger.filter(e=>(!unit||e.unit===unit) && matches[scope](e));
  }

  function ledger() {
    const items=selected();
    const known=new Set([...statement.units,...statement.ledger.map(e=>e.unit).filter(Boolean)]);
    const start=perPage*page;
    const none=!statement.ledger.length?'Start with a rent charge or a paid operating expense.':'No entries match these filters.';
    return `<div class="sectionhead"><h2>Ledger · CHF</h2>
      <select id="finUnit" aria-label="Filter ledger by unit"><option value="">All units & building</option>
        ${[...known].sort().map(code=>`<option value="${esc(code)}" ${code===unit?'selected':''}>${esc(fmtUnit(code))}</option>`).join('')}
      </select></div>
      <section class="panel">
        <div class="finFilter">
          ${filters.map(f=>`<button data-action="finScope:${f}" aria-pressed="${scope===f}">${f}</button>`).join('')}
        </div>
        ${items.slice(start,start+perPage).map(ledgerRow).join('')||empty(none)}
        ${items.length>perPage?`<div class="tablefoot">
          <button data-action="finPage:-1" ${!page?'disabled':''}>Previous</button>
          <small>${start+1}–${Math.min(start+perPage,items.length)} of ${items.length}</small>
          <button data-action="finPage:1" ${start+perPage>=items.length?'disabled':''}>Next</button></div>`:''}
      </section>`;
  }

  function sidebar() {
    const s=statement, valuation=s.valuation;
    const outstanding=s.ledger.filter(open).sort((a,b)=>a.date.localeCompare(b.date));
    return `<aside>
      <div class="sectionhead"><h2>Unpaid rent</h2><small>Whole building · ${date(s.today)}</small></div>
      <section class="panel">
        <div class="finBalance">
          <div><small>Due through today</small><b>${chf(s.outstanding_cents)}</b></div>
          <div><small>Of which overdue</small><b class="${s.overdue_cents?'red':''}">${chf(s.overdue_cents)}</b></div>
        </div>
        ${outstanding.length?outstanding.slice(0,3).map(e=>`<button class="line" data-action="finEntry:${e.id}">
          <span><b>${esc(e.unit)}</b><small>Due ${date(e.date)}</small></span>
          ${status(e)}<b>${chf(e.remaining_cents)}</b>${icon('chevron')}</button>`).join(''):
          (s.ledger.some(e=>e.kind==='charge'&&active(e))?empty('All recorded charges are paid.'):empty('No rent charges recorded.'))}
        ${outstanding.length>3?btn('finAllOpen','View all unpaid charges','chevron','barlink'):''}
      </section>
      <div class="sectionhead"><h2>Cash yield</h2>${btn('finValue',valuation?'Update value':'Set value','review','plain')}</div>
      <section class="panel finYield">
        ${valuation?`<strong>${s.yield_pct===null?'—':esc(s.yield_pct)+'%'}</strong>
          <b>${chf(valuation.amount_cents)} · ${date(valuation.date)}</b>
          <small>${esc(valuation.reference)}</small>
          <p>${s.yield_pct===null?'Record a cash movement to calculate yield.':'Net cash flow for the last 365 days divided by the value you entered.'}</p>`:
          '<p>Enter a dated property value to see how the recorded cash flow compares.</p>'}
        <small>Missing transactions can change this figure.</small>
      </section>
    </aside>`;
  }

  function projection(s) {
    const months=s.payback_months;
    return `<div class="finProjection">
      <div><small>Change per month</small><b>${signed(s.monthly_net_cents)} CHF</b></div>
      <div><small>Simple payback</small><b>${months?plural(months,'month'):'No payback'}</b></div>
      <div><small>Five-year net</small><b>${signed(s.five_year_cents)} CHF</b></div>
    </div>`;
  }

  function scenarios() {
    return `<div class="sectionhead"><h2>Renovation scenarios</h2>${btn('finScenario','Add scenario','add')}</div>
      <section class="panel finScenarios">
        ${statement.scenarios.map(s=>`<button data-action="finScenario:${s.id}" class="line">
          <span><b>${esc(s.title)}</b><small>${chf(s.budget_cents)} · ${plural(s.months,'month')} of work</small></span>
          ${projection(s)}${icon('chevron')}</button>`).join('')||empty('Test a renovation budget, lost rent and monthly savings separately from actual cash flow.')}
      </section>`;
  }

  function view() {
    if (!owns()) return '';
    if (!exists()) return `<section class="panel">${empty('Finance data is unavailable.') }${btn('tab:Finance','Reload finances','clock','barlink')}</section>`;
    return `<article class="finances">
      <div class="sectionhead finHead"><h2>Cash activity</h2>
        <div class="flex">
          ${btn('finCharge','Add charge','add')}
          ${btn('finExpense','Add expense','add')}
          ${btn('finPayment','Record payment','add','primary')}
        </div>
      </div>
      ${summary()}
      <div class="split"><div id="finLedger">${ledger()}</div>${sidebar()}</div>
      ${scenarios()}
      <small class="finNote">${icon('lock')} Only owners can view this ledger.</small>
    </article>`;
  }

  const textField=(name,label,initial='')=>field(name,label,initial,'required maxlength="120" autocomplete="off"');
  const amountField=(name,label,initial='')=>field(name,label,initial,'required inputmode="decimal" maxlength="11" placeholder="0.00" autocomplete="off"');
  const dateField=(label,initial=statement.today,due=false)=>
    field('date',label,initial,`type="date" required ${due?'':'max="'+statement.today+'"'}`);
  const reference=()=>textField('reference','Unique invoice or transaction reference');
  const buttonRow=body=>`<footer>${body}</footer>`;

  function newEntry(kind) {
    const charge=kind==='charge';
    if (charge && !statement.units.length) return modal('Add charge','<p>Add a unit to the building plan or rent roll first.</p>');
    if (unit && !statement.units.includes(unit)) return modal('Unit no longer listed',
      `<p>${esc(fmtUnit(unit))} is missing from the plan and rent roll. Check the unit before adding an entry.</p>`);
    modal(charge?'Add rent charge':'Add operating expense',form('finRecord:'+kind,
      select('unit','Unit',charge?statement.units:['',...statement.units],unit)+
      dateField(charge?'Due date':'Date paid',statement.today,charge)+
      amountField('amount',charge?'Rent due · CHF':'Expense paid · CHF')+reference()+
      `<small>${charge?'Use an amount and date you have confirmed. This records a charge without sending an invoice.':'Record a paid operating expense. Model future renovation costs in a scenario.'}</small>`,
      charge?'Add charge':'Add expense'));
  }

  function payment(id) {
    const charges=statement.ledger.filter(e=>open(e)&&(id?e.id===Number(id):!unit||e.unit===unit))
      .sort((a,b)=>a.date.localeCompare(b.date));
    if (!charges.length) return modal('Record payment',
      `<p>There are no unpaid charges${unit?' for '+esc(fmtUnit(unit)):''}. Check the ledger before adding a charge.</p>
       ${unit&&!statement.units.includes(unit)?'':buttonRow(btn('finCharge','Add charge','add','primary'))}`);
    const selected=charges[0];
    modal('Record rent payment',form('finRecord:payment',
      `<label>Rent charge<select name="charge_id" id="finChargeSelect">
        ${charges.map(e=>`<option value="${e.id}" ${selected===e?'selected':''}>${esc(e.unit)} · ${date(e.date)} · ${esc(e.reference)} · ${chf(e.remaining_cents)}</option>`).join('')}
      </select></label>`+
      dateField('Date received')+
      amountField('amount','Amount received · CHF',inputValue(selected.remaining_cents))+
      reference()+'<small>For a partial payment, enter only the amount received.</small>',
      'Record payment'));
    $('#finChargeSelect').addEventListener('change',e=>{
      dialog.querySelector('input[name=amount]').value=inputValue(entry(e.target.value).remaining_cents);
    });
  }

  function detail(id) {
    const e=entry(id);
    const payments=statement.ledger.filter(item=>item.charge_id===e.id);
    const linked=payments.some(active);
    const type=e.kind==='charge'?'Due':e.kind==='payment'?'Received':'Paid';
    modal(labels[e.kind],`<div class="finDetail"><h2>${esc(e.reference)}</h2>
      <p>${esc(fmtUnit(e.unit))} · ${type} ${date(e.date)}</p>
      <div class="finBalance"><div><small>Amount</small><b>${chf(e.amount_cents)}</b></div>
        ${e.remaining_cents!=null?`<div><small>Unpaid</small><b>${chf(e.remaining_cents)}</b></div>`:''}
      </div>
      ${e.void_reason?`<p>Voided · ${esc(e.void_reason)}</p>`:''}
      ${e.charge_id?`<h2>Rent charge</h2>${ledgerRow(entry(e.charge_id))}`:''}
      ${payments.length?`<h2>Payments</h2>${payments.map(ledgerRow).join('')}`:''}
      ${linked?'<small>To correct this charge, void its payments first.</small>':''}
      ${buttonRow((active(e)&&!linked?btn('finVoid:'+id,'Void entry','','plain red'):'')+
        (open(e)?btn('finPayment:'+id,'Record payment','add','primary'):''))}
    </div>`);
  }

  function valuation() {
    const old=statement.valuation;
    modal(old?'Update property value':'Set property value',form('finRecord:valuation',
      amountField('amount','Property value · CHF',old?inputValue(old.amount_cents):'')+
      dateField('Valuation date',old?.date)+textField('reference','Source of valuation',old?.reference)+
      `<small>${old?'Saving replaces the previous value. ':''}The yield uses the recorded value and cash flow for the last 365 days.</small>`,
      'Save value'));
  }


  function preview(form) {
    const inputs=new FormData(form);
    const cents=name=>{
      const match=inputs.get(name).trim().match(/^([0-9]{1,8})(?:\.([0-9]{1,2}))?$/);
      return match ? Number(match[1])*100+Number((match[2]||'').padEnd(2,'0')) : NaN;
    };
    const months=inputs.get('months')==='' ? NaN : Number(inputs.get('months'));
    const budget=cents('budget'), investment=budget+months*cents('lost_rent');
    const gain=cents('added_rent')+cents('savings')-cents('extra_cost');
    const output=form.querySelector('.finPreview');
    if (!Number.isInteger(months)||months<0||months>60||!budget||![gain,investment].every(Number.isSafeInteger)) {
      output.textContent='Enter the budget and monthly assumptions to preview this scenario.';
      return;
    }
    output.innerHTML=projection({
      monthly_net_cents:gain, payback_months:gain>0?months+Math.ceil(investment/gain):null,
      five_year_cents:(60-months)*gain-investment
    });
  }

  function scenario(id) {
    const old=statement.scenarios.find(s=>s.id===Number(id));
    const initial=(name,fallback='0.00')=>old?inputValue(old[name+'_cents']):fallback;
    const title=old?'Edit renovation scenario':'Add renovation scenario';
    modal(title,form('finScenario:'+(id||''),
      textField('title','Project',old?.title)+
      `<div class="finInputs">
        ${amountField('budget','Upfront cost · CHF',initial('budget',''))}
        ${field('months','Months of work',old?.months??0,'required type="number" min="0" max="60" step="1"')}
        ${amountField('lost_rent','Monthly rent lost during work · CHF',initial('lost_rent'))}
      </div>
      <div class="finInputs">
        ${amountField('added_rent','Added monthly rent · CHF',initial('added_rent'))}
        ${amountField('savings','Monthly savings · CHF',initial('savings'))}
        ${amountField('extra_cost','New monthly costs · CHF',initial('extra_cost'))}
      </div>
      <div class="finPreview" role="status"></div>
      <small>Changes start after the work. Payback includes lost rent and the work period. Five-year net includes the upfront cost. Both exclude taxes, financing and discounting.</small>`,
      'Save scenario')+(old?btn('finRemove:'+id,'Remove scenario','','plain red'):''),true);
    const editor=dialog.querySelector('form');
    editor.addEventListener('input',()=>preview(editor));
    preview(editor);
  }

  function redraw() {
    $('#finLedger').innerHTML=ledger();
  }

  document.addEventListener('change',e=>{
    if (e.target.id!=='finUnit'||!exists()) return;
    unit=e.target.value;
    page=0;
    redraw();
    $('#finUnit').focus({preventScroll:true});
  });

  function act(key,id) {
    if (!exists()) return;
    switch (key) {
      case 'finScope':
        scope=id; page=0; redraw();
        $('#finLedger [aria-pressed=true]').focus({preventScroll:true});
        break;
      case 'finPage':
        page+=Number(id); redraw();
        $('#finLedger').scrollIntoView({block:'start'});
        break;
      case 'finAllOpen':
        unit=''; scope='Unpaid'; page=0; redraw();
        $('#finLedger').scrollIntoView({block:'start'});
        break;
      case 'finCharge': return newEntry('charge');
      case 'finExpense': return newEntry('expense');
      case 'finPayment': return payment(id);
      case 'finValue': return valuation();
      case 'finEntry': return detail(id);
      case 'finScenario': return scenario(id);
      case 'finVoid': return modal('Void this entry?',form('finVoid:'+id,
        `<p>${esc(entry(id).reference)} · ${chf(entry(id).amount_cents)}</p>
        <p>This keeps the entry and reason in the ledger and removes the amount from totals.</p>`+
        textField('reason','Reason for correction'),'Void entry'));
      case 'finRemove': return modal('Remove scenario?',form('finRemove:'+id,
        '<p>This deletes the saved assumptions and leaves the ledger unchanged.</p>','Remove scenario'));
    }
  }

  async function submitForm(key,id,data) {
    if (!exists()) throw Error('Reopen Finance before saving a change.');
    let payload;
    switch (key) {
      case 'finRecord':
        payload={...data,kind:id};
        if (id==='payment') payload.charge_id=Number(data.charge_id);
        break;
      case 'finVoid': payload={kind:'void',id:Number(id),reason:data.reason};break;
      case 'finScenario':
        payload={...data,kind:'scenario',months:Number(data.months)};
        if (id) payload.id=Number(id);
        break;
      case 'finRemove': payload={kind:'remove_scenario',id:Number(id)};break;
      default: throw Error('Unknown finance operation.');
    }
    await api(p.id+'/finance',payload);
    dialog.close();
    await refresh();
    if (exists()) notify('Saved');
  }

  return {clear,load,view,act,submitForm,openUnit};
})();

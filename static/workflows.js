'use strict';

const workflowView = (() => {
  let data, recipe, id, review, selected, template;
  const testCases=new Map();
  const rules = {
    lease_end:'Lease ending', vacancy:'Confirmed vacancy', unknown:'Unconfirmed occupancy',
    overdue:'Overdue rent', repair:'Open repair', mismatch:'Rent discrepancy', missing:'Missing documents'
  };
  const hints = {
    lease_end:'Includes today and the days ahead. Open-ended leases are excluded.',
    vacancy:'Only units with a confirmed vacancy and no current tenancy qualify.',
    unknown:'No current tenancy or confirmed vacancy is on record for these units.',
    overdue:'An unpaid charge must be past its due date. Partial payments reduce the balance.',
    repair:'Includes units with at least one unfinished repair.',
    mismatch:'The checked rent differs from the rent roll. Payment balances are separate.',
    missing:'At least one required document is missing from the rent roll checks.'
  };
  const scopes = {all:'All units',rented:'Rented',vacant:'Vacant',unknown:'Unknown occupancy'};
  const steps = {task:['Create follow-ups','calendar'],brief:['Draft a brief','file'],
    ai:['Ask an AI model','spark'],webhook:['Send to system','export']};
  const examples = {
    lease_end:['Lease renewals','Review the upcoming lease end','Property manager'],
    vacancy:['Vacancy checks','Plan the next viewing','Letting team'],
    unknown:['Occupancy review','Confirm who occupies this unit','Property manager'],
    overdue:['Unpaid rent','Reconcile the outstanding balance','Accounting'],
    repair:['Repair review','Check the repair timeline','Maintenance team'],
    mismatch:['Rent reconciliation','Check the latest rent adjustment','Accounting'],
    missing:['File checks','Request missing records','Property manager']
  };
  const labels = {completed:'Completed',empty:'No matches',uncertain:'Check delivery',pending:'Awaiting result',reviewed:'Reviewed'};
  const tasks = k=>({type:'task',title:examples[k][1],assignee:examples[k][2],due:7});
  const preset = k=>({name:examples[k][0],rule:k,scope:'all',days:k==='lease_end'?60:0,daily:false,steps:[tasks(k),{type:'brief'}]});
  const post = body=>api(p.id+'/workflows',body);
  const clear = ()=>{data=recipe=id=review=selected=template=undefined;testCases.clear();};
  const destinations = type=>data.connectors.filter(c=>c.kind===type);
  const destination = s=>destinations(s.type).find(c=>c.id===s.connector);
  const remoteStep = ()=>recipe.steps.some(s=>s.connector);
  function choose(value) {
    template=value; id=null;
    if (value.startsWith('s')) {
      const item=data.saved.find(x=>'s'+x.id===value);
      id=item.id; recipe=structuredClone(item.recipe);
    } else recipe=preset(value);
    selected='condition';
    review=undefined;
  }
  async function load() {
    data=await api(p.id+'/workflows');
    if(data.version!==p.version)throw Error('The property changed. Open Workflows again.');
    choose(data.saved.length?'s'+data.saved[0].id:'lease_end');
  }
  const actions = ()=>`<div class="flex wfLinks">${btn('wfSystems','Connections','workflow')}${btn('wfHistory','Run history','clock')}</div>`;
  const opts = (entries,value)=>Object.entries(entries).map(([k,v])=>
    `<option value="${esc(k)}" ${k===value?'selected':''}>${esc(v)}</option>`).join('');
  const pick = (name,title,choices,value)=>`<label>${title}<select name="${name}">${opts(choices,value)}</select></label>`;
  const number = (name,label,value)=>field(name,label,value,'type="number" min="0" max="365" step="1" required');
  function summary(s) {
    if(s.type==='task')return s.assignee+' · Due in '+plural(s.due,'day');
    if(s.type==='brief')return 'Save a summary in run history';
    return destination(s)?.label||'Connection unavailable';
  }
  const node = (key,kind,title,detail,symbol)=>`<button type="button" class="wfNode" data-action="wfSelect:${key}" aria-pressed="${selected===key}">
    <span class="wfIcon">${icon(symbol)}</span><span><small>${esc(kind)}</small><strong>${esc(title)}</strong><small>${esc(detail)}</small></span>${icon('chevron')}</button>`;
  function canvas() {
    return node('trigger','Start',recipe.daily?'Daily check':'On demand',recipe.daily?'Requires the daily runner':'Review before each run','clock')+
      node('condition','If',rules[recipe.rule]+(recipe.rule==='lease_end'?' within '+recipe.days+' days':''),scopes[recipe.scope],'building')+
      recipe.steps.map((s,i)=>node(String(i),'Then · '+(i+1),steps[s.type][0],summary(s),steps[s.type][1])).join('')+
      (recipe.steps.length<3&&(!recipe.daily||recipe.steps.length<2)?btn('wfAdd','Add step','add','wfAdd'):'');
  }
  function inspector() {
    if(selected==='trigger')return `<h2>Start</h2>${pick('daily','Run mode',{no:'On demand',yes:'Daily via runner'},recipe.daily?'yes':'no')}
      <p>${recipe.daily?'Save this workflow and schedule the runner below once a day. Each saved workflow runs at most once per UTC date through the runner.':'Preview the units and confirm each run. You can run this draft without saving.'}</p>
      ${recipe.daily?`<code>./scripts/daily.py ${p.id}</code><small>Run on the development host. Daily checks support local actions only. Manual runs remain available.</small>`:''}`;
    if(selected==='condition')return `<h2>Match units</h2>${pick('rule','Condition',rules,recipe.rule)}
      ${recipe.rule==='lease_end'?number('days','Days ahead',recipe.days):''}
      ${pick('scope','Occupancy filter',scopes,recipe.scope)}<small>${hints[recipe.rule]}</small>`;
    const i=Number(selected), s=recipe.steps[i];
    return `<h2>${steps[s.type][0]}</h2>
      ${s.type==='task'?field('title','Follow-up title',s.title,'required maxlength="140"')+
        field('assignee','Responsible person or team',s.assignee,'required maxlength="100"')+
        number('due','Days until due',s.due)+'<small>Skip units with an open follow-up of the same title.</small>':
        s.type==='brief'?'<p>Save the date, condition and matching unit codes. Include follow-up counts if that step runs first.</p>':
        pick('connector','Destination',Object.fromEntries(destinations(s.type).map(c=>[c.id,c.label])),s.connector)+
        (s.type==='ai'?pick('purpose','Request',{summary:'Summarise the matches',checklist:'Prepare a checklist'},s.purpose):'')+
        '<small>You’ll see the exact fields before sending. This step runs last. AI responses stay in run history for review.</small>'}
      <div class="wfOrder">${!s.connector && i>0?btn('wfMove:-1','Move up','up'):''}
        ${!s.connector&&recipe.steps[i+1]&&!recipe.steps[i+1].connector?btn('wfMove:1','Move down','down'):''}
        ${btn('wfRemove','Remove step','','quiet')}</div>`;
  }
  function view() {
    const saved=Object.fromEntries(data.saved.map(s=>['s'+s.id,s.recipe.name]));
    return `<div class="wfHead"><h1>Workflows</h1>
      <div class="flex">${id?btn('wfDelete','Delete','','quiet'):''}${btn('wfSave',id?'Save changes':'Save workflow')}
      ${btn('wfTest','Test workflow')}${btn('wfPreview','Preview','play','primary')}</div></div>
      <div class="wfWorkspace">
        <section class="panel wfBoard" aria-label="Workflow steps">
          <div class="wfSource"><label>Workflow<select name="source">
            ${data.saved.length?`<optgroup label="Saved">${opts(saved,template)}</optgroup>`:''}
            <optgroup label="Templates">${opts(Object.fromEntries(Object.entries(examples).map(([k,v])=>[k,v[0]])),template)}</optgroup>
          </select></label>${btn('wfNew','New workflow','add')}</div>
          <div class="wfCanvas">${canvas()}</div>
        </section>
        <div class="wfSide"><form class="panel wfConfig" data-type="wfEdit">
          ${field('name','Workflow name',recipe.name,'required maxlength="80"')}
          <div class="wfInspector">${inspector()}</div>
        </form>
        <section class="panel wfSafety">${icon(remoteStep()?'export':'lock')}<div><b>${remoteStep()?'Connection requires approval':'Stays in Annixe'}</b>
          <small>Preview checks the current property without creating follow-ups or contacting a system.</small></div></section>
        ${data.runs.length?`<button class="wfLast" data-action="wfRecord:${data.runs[0].id}"><span>Last run · ${esc(data.runs[0].recipe.name)}<small>${labels[data.runs[0].status]} · ${data.runs[0].at} UTC</small></span>${icon('chevron')}</button>`:''}
        </div>
      </div>`;
  }
  function update(focus,scroll=false) {
    render();
    const target=$(focus||'.wfInspector input, .wfInspector select, .wfInspector button');
    target?.focus({preventScroll:!scroll});
  }
  function systems() {
    modal('Connections',`<p>Only the server administrator can add systems. Each connection belongs to one organisation.</p>
      ${data.connectors.length?data.connectors.map(c=>`<p><b>${esc(c.label)}</b><small>${esc(c.provider)} · ${c.remote?'Remote HTTPS':'Local'} · ${c.kind==='ai'?'AI draft':'JSON webhook'}</small></p>`).join(''):
        '<p>No systems configured. Local follow-ups and briefs are ready to use.</p>'}
      <p>Configure a webhook, an OpenAI-compatible chat endpoint or Ollama in <code>HOUSEFILE_CONNECTORS</code>. See <code>docs/connectors.md</code> in the project.</p>
      <small>Keep keys on the server. Preview never sends a test request.</small>`);
  }
  function add() {
    const choices=Object.keys(steps).filter(k=>!recipe.steps.some(s=>s.type===k)&&
      (!['ai','webhook'].includes(k)||(!remoteStep()&&!recipe.daily&&destinations(k).length)));
    modal('Add step',`<div class="stack">${choices.map(k=>btn('wfInsert:'+k,...steps[k])).join('')}</div>
      <p>${recipe.daily?'Daily workflows support follow-ups and briefs.':remoteStep()?'A workflow can use one connection, always as its final step.':'Add a connection to request AI drafts or send matching units to another system.'}</p>${btn('wfSystems','Connections','workflow')}`);
  }
  function history() {
    modal('Run history',data.runs.length?`<small>Most recent runs · Times in UTC</small>${data.runs.map(r=>`<button class="line" data-action="wfRecord:${r.id}"><span><b>${esc(r.recipe.name)}</b><small>${r.at} · ${r.trigger} · ${plural(r.units.length,'unit')}</small></span>${tag(labels[r.status])}${icon('chevron')}</button>`).join('')}`:empty('Run a workflow to see its results here.'));
  }
  const matched = r=>`<div class="wfUnits">${r.units.map(u=>tag(u,'blue')).join('')}</div>`;
  const output = value=>`<pre class="wfResult">${esc(value)}</pre>`;
  const unchanged=()=>id && JSON.stringify(data.saved.find(item=>item.id===id)?.recipe)===JSON.stringify(recipe);
  function testCase(){
    review=undefined;
    const saved=testCases.get(template)||{};
    const count=(name,label)=>field(name,label,saved[name]??'','type="number" min="0" max="200" step="1" placeholder="Any count"');
    modal('Test workflow',`<div class="wfTest">
      <section id="wfInputs" aria-label="Expected results">
        <h2>${esc(recipe.name)}</h2>
        <small>${unchanged()?'Saved workflow':'Draft'} · ${rules[recipe.rule]} · ${scopes[recipe.scope]}</small>
        <label>Expected units<textarea name="units" rows="2" placeholder="A-01, A-02"
          maxlength="14000" aria-describedby="wfUnitHint">${esc(saved.units||'')}</textarea></label>
        <small id="wfUnitHint">Enter the exact unit codes, separated by commas or line breaks. Leave blank to expect no matches.</small>
        <div class="wfCounts">${count('created','New follow-ups')}${count('skipped','Already open')}</div>
        ${field('as_of','Test date · UTC',saved.as_of||'','type="date" min="0002-01-01" max="9998-12-31"')}
        <small>Blank uses today. Dates affect tenancy, rent and deadlines. Other checks use current records.</small>
        <footer>${btn('close','Back to editor')}${btn('wfCheck','Run test','play','primary')}</footer>
      </section>
      <section id="wfOutcome" aria-label="Test results">
        <h2>What to check</h2>
        <p>Compare your expectations with the units and steps this workflow would select.</p>
        <ol>${recipe.steps.map(s=>`<li>${steps[s.type][0]}</li>`).join('')}</ol>
        <small>Tests record a pass or fail in the audit log. They create no follow-ups and send nothing. The editor remembers the last test inputs until you leave the page.</small>
      </section></div>`,true);
  }
  function testResult(res){
    const r=res.run;
    const comparison=(label,actual,expected)=>`<div class="wfComparison">
      <span>${label}</span><b>${actual}</b><small>${expected==null?'Any count':'Expected '+expected}</small></div>`;
    const difference=(label,units)=>units.length?`<p class="red">${label} · ${esc(units.join(', '))}</p>`:'';
    return `<h2 tabindex="-1" class="${res.passed?'wfPass':'red'}">${res.passed?'Test passed':'Test failed'}</h2>
      <small>${date(res.as_of)} · No changes or deliveries</small>
      <div class="wfCompare">
        ${comparison('Matched units',r.units.length,res.expected_units.length)}
        ${comparison('New follow-ups',r.created,res.expected_created)}
        ${comparison('Already open',r.skipped,res.expected_skipped)}
      </div>
      ${difference('Missing',res.missing)}${difference('Unexpected',res.unexpected)}
      ${matched(r)}
      ${!r.units.length?'<p>No steps would run.</p>':r.recipe.steps.map((s,i)=>`<div class="wfTestStep">
        <b>${i+1}. ${steps[s.type][0]}</b>
        ${s.type==='task'?`<small>${esc(s.title)} · ${esc(s.assignee)}</small>
          ${res.tasks.length?`<small>Due ${date(res.tasks[0].due)} · ${esc(res.tasks.map(t=>t.unit).join(', '))}</small>`:'<small>All matching follow-ups are already open.</small>'}`:
          s.type==='brief'?output(r.brief):`<small>${esc(r.destination.label)} · Payload preview</small>${output(JSON.stringify(res.payload,null,2))}`}
        </div>`).join('')}`;
  }
  async function check(){
    const inputs=Array.from(document.querySelectorAll('#wfInputs input, #wfInputs textarea'));
    if(!inputs.length || !inputs.every(input=>input.reportValidity()))return;
    const values=Object.fromEntries(inputs.map(input=>[input.name,input.value]));
    testCases.set(template,values);
    const command={op:'test',...(unchanged()?{id}:{recipe}),
      expected_units:values.units.split(/[,\n]/).map(s=>s.trim()).filter(Boolean)};
    if(values.as_of)command.as_of=values.as_of;
    for(const key of ['created','skipped']){
      if(values[key]!=='')command['expected_'+key]=Number(values[key]);
    }
    const panel=$('#wfOutcome');
    panel.textContent='Testing the workflow…';
    try {
      const result=await post(command);
      if(!panel.isConnected || inputs.some(input=>input.value!==values[input.name]))return;
      panel.innerHTML=testResult(result);
      panel.querySelector('h2').focus();
    }catch(err){
      panel.textContent='Check the test inputs and try again.';
      throw err;
    }
  }
  document.addEventListener('input',event=>{
    if(event.target.closest('#wfInputs')){
      $('#wfOutcome').textContent='Inputs changed. Run the test to compare the results.';
    }
  });
  function record(r) {
    const check=['pending','uncertain'].includes(r.status);
    modal(labels[r.status],`<p><b>${esc(r.recipe.name)}</b> · ${r.at} UTC</p>
      <small>${rules[r.recipe.rule]} · ${scopes[r.recipe.scope]} · ${r.trigger}</small>${matched(r)}
      ${r.recipe.steps.some(s=>s.type==='task')?`<p>${plural(r.created,'follow-up')} created · ${r.skipped} already open</p>`:''}
      ${r.brief?output(r.brief):''}
      ${r.destination&&r.units.length?`<p>${esc(r.destination.label)} · ${esc(r.destination.provider)}</p><small>Delivery key · annixe-${r.id}</small>`:''}
      ${r.output?output(r.output):''}
      ${check?`<p>Delivery is unconfirmed. Check the destination using the delivery key. Local changes remain saved. Only mark this reviewed after checking.</p>${btn('wfAck:'+r.id,'Mark reviewed')}`:''}
      <footer>${btn('wfHistory','Run history')}${r.created||r.skipped?btn('tab:Follow-ups','Open follow-ups','','primary'):''}</footer>`);
  }

  async function preview() {
    const res=await post({op:'preview',recipe});
    review=res;
    const r=res.run;
    modal('Preview run',`<b>${esc(recipe.name)}</b><p>${rules[recipe.rule]} · ${scopes[recipe.scope]}</p>
       <h2>${plural(r.units.length,'matching unit')}</h2>${matched(r)}
       ${!r.units.length?'<p>No steps will run. Try another filter.</p>':`
       ${recipe.steps.map((s,i)=>`<p><b>${i+1}. ${steps[s.type][0]}</b>${s.type==='task'?
          `<small>${esc(s.title)} · ${esc(s.assignee)}<br>${r.created} new${res.tasks.length?' · Due '+date(res.tasks[0].due):''} · ${r.skipped} already open</small>
          ${r.skipped&&r.created?matched({units:res.tasks.map(t=>t.unit)}):''}`:s.type==='brief'?output(r.brief):
          `<small>${esc(r.destination.label)} · ${r.destination.remote?'Remote HTTPS':'Local'} · ${esc(r.destination.provider)}</small>`}</p>`).join('')}
       ${res.payload?`<b>Fields to send</b>${output(JSON.stringify(res.payload,null,2))}<p>Only the fields above go to this connection. Local steps commit before delivery. Check run history before retrying.</p>`:''}`}
       <small>No changes made. Approval expires in five minutes.</small>
       <footer>${btn('close','Back to editor')}${r.units.length?btn('wfRun',res.payload?'Approve and send':'Run workflow','play','primary'):''}</footer>`);
  }
  function restore(draft,key) {
    if(!session||tab!=='Workflows')return;
    recipe=draft; template=key;
    id=key.startsWith('s')?Number(key.slice(1)):null;
    selected='condition';
    render();
  }
  async function act(key,x) {
    if(!owns()||tab!=='Workflows')return;
    if(key==='wfSelect') {
      selected=x;
      return update(undefined,window.innerWidth<850);
    }
    if(key==='wfAdd')return add();
    if(key==='wfSystems')return systems();
    if(key==='wfHistory')return history();
    if(key==='wfRecord')return record(data.runs.find(r=>r.id===Number(x)));
    if(key==='wfNew') {
      choose('lease_end');
      testCases.delete(template);
      recipe.name=''; recipe.steps=[{type:'brief'}];
      return update('.wfConfig [name=name]',true);
    }
    if(key==='wfInsert') {
      const step=x==='task'?tasks(recipe.rule):{type:x};
      if(x==='ai'||x==='webhook'){
        step.connector=destinations(x)[0].id;
        if(x==='ai')step.purpose='summary';
      }
      const i=recipe.steps.length-(remoteStep()?1:0);
      recipe.steps.splice(i,0,step); selected=String(i);
      dialog.close(); return update(undefined,true);
    }
    if(key==='wfMove') {
      const pos=Number(selected), next=pos+Number(x);
      recipe.steps.splice(next,0,...recipe.steps.splice(pos,1));
      selected=String(next); return update();
    }
    if(key==='wfRemove') {
      recipe.steps.splice(Number(selected),1); selected='condition'; return update('[data-action="wfAdd"]');
    }
    if(key==='wfDelete')return modal('Delete this workflow?',`<p>${esc(recipe.name)} will leave your saved list. Existing follow-ups and run history will stay.</p><footer>${btn('close','Cancel')}${btn('wfConfirmDelete','Delete workflow')}</footer>`);
    if(key==='wfConfirmDelete'){
      await post({op:'remove',id}); dialog.close(); await refresh();return notify('Workflow deleted');
    }
    if(key==='wfAck') {
      const draft=recipe, key=template;
      await post({op:'acknowledge',id:Number(x)});
      dialog.close(); await refresh();restore(draft,key); return history();
    }
    if(key==='wfRun'&&review) {
      const draft=recipe, key=template;
      const {run}=await post({op:'run',recipe,ticket:review.ticket});
      dialog.close(); await refresh();restore(draft,key);
      return record(run);
    }
    if(!$('.wfConfig').reportValidity())return;
    if(key==='wfTest')return testCase();
    if(key==='wfCheck')return check();
    if(key==='wfPreview')return preview();
    if(key==='wfSave') {
      const latest=testCases.get(template);
      const result=await post({op:'save',id,recipe});
      await refresh();
      choose('s'+result.id);
      if(latest)testCases.set(template,latest);
      update('[data-action="wfPreview"]');
      notify('Workflow saved');
    }
  }
  document.addEventListener('input',e=>{
    const input=e.target;
    if(!input.closest('.wfConfig')||input.tagName!=='INPUT')return;
    const k=input.name;
    const value=input.type==='number'?(input.value===''?null:Number(input.value)):input.value;
    if(k==='name'||k==='days')recipe[k]=value;
    else recipe.steps[Number(selected)][k]=value;
    $('.wfCanvas').innerHTML=canvas();
  });
  document.addEventListener('change',e=>{
    const input=e.target;
    if(!input.closest('.wfWorkspace')||input.tagName!=='SELECT')return;
    const k=input.name,v=input.value;
    if(k==='source'){choose(v);return update('.wfSource select');}
    if(k==='daily') {
      if(v==='yes'&&remoteStep()){input.value='no';return notify('Remove the connection before enabling daily checks.');}
      recipe.daily=v==='yes';
    } else if(k==='rule') {
      if(!id && recipe.name===examples[recipe.rule][0])recipe.name=examples[v][0];
      const task=recipe.steps.find(s=>s.type==='task');
      if(task){
        if(task.title===examples[recipe.rule][1])task.title=examples[v][1];
        if(task.assignee===examples[recipe.rule][2])task.assignee=examples[v][2];
      }
      recipe.rule=v; recipe.days=v==='lease_end'?60:0;
    } else if(k==='scope')recipe.scope=v;
    else recipe.steps[Number(selected)][k]=v;
    update('.wfConfig [name="'+k+'"]');
  });
  return {view,load,clear,actions,act};
})();

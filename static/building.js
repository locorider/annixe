'use strict';

const buildingView=(()=>{
  let units=[], today, selected, mode, status, needle;
  const small=window.matchMedia('(max-width:600px)');
  const labels={rented:'Rented',vacant:'Vacant',unknown:'Unknown'};
  const price=u=>u.status==='vacant'?u.plan.asking:u.row?.expected;
  const rate=u=>price(u)?'CHF '+money(price(u)):(u.status==='vacant'?'No asking rent':'No roll rent');
  const occupant=u=>u.current?.name||({unknown:'Unconfirmed',vacant:'Vacant',rented:'Rented'})[u.status];
  const levelName=n=>n===0?'Ground floor':n<0?'Basement '+(-n):'Floor '+n;
  const caption=u=>u.plan?levelName(u.plan.level):'Floor unassigned';
  const days=day=>(Date.parse(day)-Date.parse(today))/86400000;
  const shortDate=s=>new Date(s+'T12:00').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'2-digit'});
  const lease=u=>u.current?(u.current.end?shortDate(u.current.end):'Open-ended'):
    u.next?'From '+shortDate(u.next.start):labels[u.status];

  function clear(){
    units=[];selected=undefined;today=undefined;mode='Occupancy';status='all';needle='';
  }
  async function load(){
    const data=await api(p.id+'/plan');
    if (data.version!==p.version) throw Error('The property changed. Open Building again to load its latest plan.');
    const rows=new Map(p.rows.map((row,index)=>[row.unit,{row,index}]));
    today=data.today;
    units=data.units.map((u,i)=>({...u,...rows.get(u.unit),i}));
    selected=units.find(u=>u.current?.end && days(u.current.end)<=90)||units.find(u=>u.status==='rented')||units[0];
  }

  function actions(){
    if(!owns()) return '';
    return `<div class="flex">${btn('planLayout','Edit layout','grid') }${btn('planNew','Add unit','add','primary')}</div>`;
  }

  const match=u=>(status==='all'||u.status===status) && [u.unit,occupant(u),u.next?.name||'',caption(u)]
    .some(value=>value.toLowerCase().includes(needle.trim().toLowerCase()));
  const matching=()=>units.filter(match);
  const unitCounts=()=>Object.fromEntries(['all',...Object.keys(labels)].map(k=>[k,k==='all'?units.length:units.filter(u=>u.status===k).length]));
  function filters(){
    const counts=unitCounts();
    return Object.entries(counts).map(([k,n])=>
      `<button data-action="planFilter:${k}" aria-pressed="${status===k}" class="planChip ${k}">
      ${k==='all'?'':'<i></i>'}${labels[k]||'All units'} <b>${n}</b></button>`).join('');
  }

  function modeNote(){
    return mode==='Net rent'?'Bars compare CHF per month. Vacant units show asking rent.':
      mode==='Lease ends'?'Violet marks current leases ending in the next 90 days.':'';
  }
  function controls(){
    return `<div class="switch planMode">${['Occupancy','Net rent',...(edits()?['Lease ends']:[])].map(m=>
      `<button data-action="planMode:${m}" class="${m===mode?'chosen':''}" aria-pressed="${m===mode}">${m}</button>`).join('')}</div>`;
  }

  function view(){
    const net=p.rows.reduce((sum,r)=>sum+Math.round(Number(r.expected)*100),0)/100;
    const floors=new Set(units.filter(u=>u.plan).map(u=>u.plan.level)).size;
    return `<article class="buildingPlan">
      <div class="planHead">
        <div><h1>Building plan</h1><p>${plural(floors,'floor')} · ${plural(units.length,'unit')} · ${date(today)}</p></div>
        <div class="planTotal"><small>Monthly net rent on roll</small><b>${p.rows.length?'CHF '+money(net):'—'}</b></div>
      </div>
      ${units.length?`<div class="planBody">
        <div class="planPanel">
          <div class="planTools"><div id="planModes">${controls()}</div>
            <label class="lookup">${icon('search')}<input id="planQuery" type="search" placeholder="${edits()?'Unit or tenant':'Find a unit'}" aria-label="Search building" autocomplete="off" spellcheck="false" value="${esc(needle)}"></label>
          </div>
          <div class="elevation" id="elevation">${elevation()}</div>
          <div class="planLegend" id="planFilters">${filters()}</div>
          <small id="modeNote" role="status">${modeNote()}</small>
        </div>
        <aside id="unitInfo" tabindex="-1" aria-label="Unit details">${detail()}</aside>
      </div>
      <div id="planTable">${directory()}</div>`:
      `<div class="planBlank">${icon('building')}<h2>Start a building plan</h2><p>${owns()?'Add units and their floors, or import the manager’s rent roll first.':'The owner has not entered any units.'}</p>
        ${btn('roll','Import rent roll','grid')}</div>`}
    </article>`;
  }

  function tree(x,y,s,variant=0){
    const crown=variant?'M0-14C-29-14-20-72-7-93Q0-106 7-93C20-72 29-14 0-14Z':
    'M-3-14Q-34-12-29-38Q-36-49-24-58Q-23-84-6-83Q13-92 19-69Q35-64 29-43Q38-24 15-21Z';
    return `<g transform="translate(${x} ${y}) scale(${s})" stroke="#7d9dbc" stroke-width="1.45" fill="none" stroke-linejoin="round">
      <path d="${crown}" fill="#dae8f3"/><path d="M0 0V-69m0 42-12-12M0-42l11-13M0-54l-7-9"/>
      <path d="M-13 0h29m-25 4h18" stroke="#9db2ca"/></g>`;
  }
  function skyline(w,y){
    let skyline='';
    for(let i=0,x=0;x<w;x+=43,i++){
      const a=28+((i*33)%87);
      skyline+=`<path d="M${x} ${y}v-${a}l20 -12 23 12v${a}" fill="#e7effa"/>
        <path d="M${x+9} ${y-a+9}h5m7 0h5m7 0h4m-28 11h5m7 0h5m7 0h4"/>`;
    }
    return `<g fill="none" stroke="#c2d4eb" opacity=".9">
      <path d="M0 ${y-177}l55-39 27 9 41-26 61 47 26-10 85 36 19-12 57 21 54-30 47 12 62-60 46 20 57-16 42 31 50-58 29 23 25-8 47 37"/>
      <path d="M0 ${y-153}l58-31 23 10 26-8 38 27 336 75 81-31 29-25 41-5 45-35 23 11 46-27 58 24 32-6"/>
      ${skyline}
      <path d="M0 ${y}H${w}" stroke="#7898b9" stroke-width="2"/></g>`;
  }
  function rooftop(x,y,w,depth){
    const d=depth, z=d*.56, solar=w*.41, lift=w*.26;
    return `<g transform="translate(${x} ${y})" stroke="#7794b6" stroke-width="1.1" stroke-linejoin="round">
      <path d="M-7 0l${d}-${z}h${w+14}l-${d} ${z}Z" fill="#d6e4f3"/>
      <path d="M${w*.55} -4v-22l12-7h${lift}v22l-12 7Z" fill="#dce9f6"/>
      <path d="M${w*.55} -4v-22h${lift}v22Z" fill="#f7fbff"/>
      <path d="M${w*.55+lift} -26l12-7M${w*.55-2} -28h${lift+2}l12-7h-${lift+2}Z" fill="#dae8f7"/>
      <path d="M${w*.55+8} -9v-10h${lift*.36}v10Z" fill="url(#bpSlats)"/>
      <path d="M${w*.55+lift*.76} -35v-10m-5 0h10m-8 2h6"/>
      <g transform="translate(${w*.08} -3)">
        <path d="M3 0v-14m${solar-10} 14v-14"/>
        <path d="M0-3l7-16h${solar}l-7 16Z" fill="#a9c6e4"/>
        <path d="M4-11h${solar}${Array.from({length:5},(_,i)=>`M${solar/6*(i+1)}-3l7-16`).join('')}" stroke="#e6f2ff"/>
      </g>
      <path d="M-7 0h${w+14}v7h-${w+14}ZM${w+7} 0l${d}-${z}v7l-${d} ${z}Z" fill="#f9fcff"/>
    </g>`;
  }
  function glass(x,y,w,h,door){
    return `<g transform="translate(${x} ${y})" stroke="#8ca8c7" fill="none" stroke-width="1">
      <rect width="${w}" height="${h}" fill="url(#bpGlass)"/>
      <path d="M3 3h${w-6}v${h-5}h-${w-6}Z M${w*.5} 3V${h}"/>
      <path d="M5 ${h*.6}l${w*.37}-${h*.36}m-${w*.25} ${h*.48}l${w*.29}-${h*.29}" stroke="#f6fbff" stroke-width="2"/>
      ${door?`<path d="M${w*.5-4} ${h*.49}v9m8-9v9" stroke="#476994" stroke-width="2"/>`:
      `<rect width="${w}" height="15" fill="url(#bpSlats)"/>`}
    </g>`;
  }
  function room(u,x,y,w,h,compact,maxRent){
    const active=u===selected, faded=!match(u);
    const inset=compact?3:6, side=compact?0:Math.min(58,w*.22);
    const start=inset+side+(compact?8:16);
    const title=mode==='Occupancy'?occupant(u):mode==='Net rent'?rate(u):lease(u);
    const sub=mode==='Occupancy'?rate(u)+(u.status==='vacant'&&price(u)?' asking':''):
      mode==='Net rent'&&u.status==='vacant'&&price(u)?'Vacant · asking':occupant(u);
    const available=w-start-inset-9;
    const font=compact?13:17, secondary=compact?11.5:14;
    const fit=(text,size)=>{
      const count=Math.max(5,Math.floor(available/(size*.57)));
      return esc(text.length>count?text.slice(0,count-1)+'…':text);
    };
    const top=compact?20:26, nameLine=compact?40:52, bottom=compact?57:73;
    const color=u.status==='vacant'?'#ad641e':u.status==='rented'?'#1e5fbd':'#75859a';
    const endingSoon=mode==='Lease ends'&&u.current?.end&&days(u.current.end)<=90;
    const tint=endingSoon?'#f1e7ff':u.status==='vacant'?'#fff1d6':u.status==='rented'?'#e0eeff':'url(#bpHatch)';
    const barLength=compact?116:168;
    const priceBar=mode==='Net rent'&&price(u)?`<path d="M${start} ${bottom+5}h${Number(price(u))/maxRent*barLength}" stroke="${color}" stroke-width="3"/>`:'';
    const code=esc(u.unit.length>(compact?12:18)?u.unit.slice(0,compact?11:17)+'…':u.unit);
    const amount=price(u)?`${u.status==='vacant'?'Asking rent':'Rent on roll'} ${rate(u)} per month`:rate(u);
    const expiry=mode==='Lease ends'&&u.current?(u.current.end?'Lease ends '+date(u.current.end):'Open-ended lease'):'';
    const upcoming=u.next?'Next tenancy '+u.next.name+' from '+date(u.next.start):'';
    const label=esc([u.unit,caption(u),labels[u.status],u.current?.name,expiry,amount,upcoming].filter(Boolean).join(', '));
    return `<g class="planHome${active?' selected':''}" data-action="planSelect:${u.i}" role="button" tabindex="${faded?-1:0}" aria-pressed="${active}" aria-label="${label}" transform="translate(${x} ${y})" opacity="${faded?.23:1}">
        <title>${label}</title><rect class="apartment" x="${inset}" y="5" width="${w-inset*2}" height="${h-13}" fill="${tint}" stroke="#a4b9d1" stroke-width="1.1" rx="2"/>
        ${compact?'':glass(inset+6,11,side,h-25,false)}
        <g fill="${endingSoon?'#614292':'#203c5a'}">
          <circle cx="${start+4}" cy="${top-4}" r="4.2" fill="${color}"/>
          <text x="${start+15}" y="${top}" font-size="${compact?11:13}" font-weight="650" fill="${color}">${code}</text>
          <text x="${start}" y="${nameLine}" font-size="${font}" font-weight="640">${fit(title,font)}</text>
          <text x="${start}" y="${bottom}" font-size="${secondary}" font-weight="520">${fit(sub,secondary)}</text>
        </g>${priceBar}
        <path class="planCorner" d="M${w-inset-19} 5h19v19Z" fill="#2058ce"/>
    </g>`;
  }

  function elevation(){
    const floors=new Map();
    for (const u of units) {
      if(!u.plan)continue;
      if(!floors.has(u.plan.level)) floors.set(u.plan.level,[]);
      floors.get(u.plan.level).push(u);
    }
    if(!floors.size) return `<div class="planBlank">${icon('grid')}<h2>Floors unassigned</h2>
      <p>The unit list is below. Assign floors and positions to see the whole building here.</p>
      ${owns()?btn('planLayout','Assign floors','grid','primary'):''}</div>`;
    const c=small.matches, columns=Math.max(2,...Array.from(floors.values(),a=>a.length));
    const w=columns*(c?151:271)+(c?28:52), x=c?37:111, d=c?12:30;
    const width=w+x+(c?24:113), h=c?73:99, Y=c?65:80;
    const base=Y+floors.size*h, height=base+(c?23:44);
    const maxRent=units.reduce((v,u)=>Math.max(v,Number(price(u)||0)),1);
    let body='',i=0;
    for(const [level,list] of floors){
      const y=Y+i*h, ground=level===0, terrace=i===0&&list.length===1&&floors.size>1;
      const setback=terrace?Math.min(w*.194,130):0;
      const left=x+setback, size=w-2*setback, core=list.length%2?0:(c?22:46);
      const slot=(size-core-10)/list.length;
      const tier=level===0?'G':level<0?'B'+(-level):String(level).padStart(2,'0');
      const shade=c?6:11;
      body+=`<g stroke="#7c9abc" stroke-width="1" fill="none">
        <path d="M${left} ${y}h${size}v${h}h-${size}Z" fill="#fafcff"/>
        <path d="M${left+size} ${y}l${d}-${d*.56}v${h}l-${d} ${d*.56}Z" fill="#c1d4e9"/>
        <path d="M${left} ${y}h${size}v${shade}h-${size}Z" fill="#b1c8df" opacity=".4" stroke="none"/>
        <path d="M${left+size+4} ${y+17}l${d-8}-${(d-8)*.56}v${h*.54}l-${d-8} ${(d-8)*.56}Z" fill="#9cbad9"/>
        <path d="M${left+size+d*.57} ${y+14}v${h*.54}" stroke="#dce9f8"/>
        <path d="M${c?4:37} ${y+h-1}H${x-3}" stroke-dasharray="3 4" opacity=".65"/>
        <path d="M${c?27:83} ${y+5}v${h-9}m-4 -2 8 5" stroke="#98b1ce"/>
        <text x="${c?13:56}" y="${y+h*.55}" text-anchor="middle" font-size="${c?11:14}" font-weight="600" fill="#587597" stroke="none">${tier}</text>
        ${core?glass(x+w/2-core/2+4,y+7,core-8,h-11,ground):''}
        ${core&&!ground?`<path d="M${x+w/2-core/2+4} ${y+h*.57}h${core-8}v8h-${core-8}Z" fill="#d9e7f4"/>`:''}
      </g>
      ${list.map((u,j)=>room(u,left+5+j*slot+(j>=list.length/2?core:0),y,slot,h,c,maxRent)).join('')}
      <g stroke="#7999bc" stroke-width="1" fill="#f7fbff">
        <path d="M${x-6} ${y+h-4}h${w+12}l${d} -${d*.56}v7l-${d} ${d*.56}H${x-6}Z"/>
        <path d="M${x+w+6} ${y+h-4}v7l${d}-${d*.56}v-7Z" fill="#b1c9e0"/>
        ${terrace?`<path d="M${x-5} ${y+h-5}h${setback+4}v-27h-${setback+4}ZM${left+size+1} ${y+h-5}h${setback+5}v-27h-${setback+5}Z" fill="url(#bpRail)"/>
          ${tree(x+setback*.45,y+h-8,c?.48:.81,1)}${tree(left+size+setback*.51,y+h-9,c?.4:.65)}
          <path d="M${x+setback*.26} ${y+h-17}h${setback*.39}v12h-${setback*.39}ZM${left+size+setback*.28} ${y+h-17}h${setback*.46}v12h-${setback*.46}Z" fill="#b2cce0"/>`:''}
      </g>
      ${i===0?rooftop(left,y-4,size,d):''}`;
      i++;
    }
    return `<svg class="planSvg ${columns>2?'expanded':''}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="group" aria-label="Schematic building elevation. Floors descend from the top. Choose a unit for details.">
      <defs>
        <linearGradient id="bpGlass" x2="1" y2=".36"><stop stop-color="#a6c7e7"/><stop offset="1" stop-color="#daeafa"/></linearGradient>
        <pattern id="bpHatch" patternUnits="userSpaceOnUse" width="9" height="9"><rect width="9" height="9" fill="#f3f6fa"/><path d="M0 9L9 0" stroke="#dfe6ef" stroke-width="1"/></pattern>
        <pattern id="bpSlats" patternUnits="userSpaceOnUse" width="3" height="3"><rect width="3" height="3" fill="#dde9f7"/><path d="M0 0h3" stroke="#7d9cbe"/></pattern>
        <pattern id="bpRail" patternUnits="userSpaceOnUse" width="9" height="9"><rect width="9" height="9" fill="#e4eef8"/><path d="M0 0v9" stroke="#7d9cbe" stroke-width="2"/></pattern>
      </defs>
      ${c?'':skyline(width,base+6)}
      <path d="M${x-26} ${base+3}l43 14h${w-10}l59-21-51-15Z" fill="#bcd1e8" opacity=".65"/>
      <path d="M${x} ${Y-20}V${base+25}M${x+w} ${Y-24}V${base+25}M${x-20} ${Y-29}h${w+45}" stroke="#9fb9d7" stroke-dasharray="3 4" fill="none"/>
      ${c?'':tree(28,base+3,.86,1)+tree(71,base+4,.46)}
      ${body}
      <path d="M${x-34} ${base+4}h${w+88}m-${w+59} 5h${w+19}" stroke="#6c90b7" fill="none"/>
      ${c?'':tree(x+w+68,base+4,1.26)+tree(x+w+92,base+4,.65,1)}
    </svg>`;
  }

  function detail(){
    const u=selected;
    if(!u) return `<div class="panel">${empty('No units match. Clear your filters to see the building.') }${btn('planReset','Show all units','','barlink')}</div>`;
    const rentLabel=u.status==='vacant'?'Asking rent':u.row?'Net rent on roll':'Net rent';
    const t=u.current, next=u.next, plan=u.plan;
    const facts=[
      [rentLabel,price(u)?rate(u)+' / mo':'Not recorded'],
      ...(u.status==='vacant'&&u.row?[['Still on roll','CHF '+money(u.row.expected)]]:[]),
      ...(u.row?[['Checked rent',u.row.rent?'CHF '+money(u.row.rent):'Unverified']]:[]),
      ['Floor area',plan?.area?money(plan.area)+' m²':'—'],
      ['Rooms',plan?.rooms?money(plan.rooms):'—'],
      ...(t?[['Tenancy',t.end?date(t.start)+' – '+date(t.end):'From '+date(t.start)],...(!t.end?[['End date','Open-ended']]:[])]:[]),
      ...(u.status==='vacant'?[['Vacant since',date(plan.vacant_since)]]:[])
    ];
    return `<div class="panel planDetail">
      <div class="planDetailTop"><div><small>${caption(u)}</small><h2>Unit ${esc(u.unit)}</h2></div>
      <span class="planState ${u.status}"><i></i>${labels[u.status]}</span></div>
      ${t?`<button class="personCard" data-action="planPerson:${u.i}">
        <span class="monogram">${esc(t.name.split(/\s+/).slice(0,2).map(part=>part[0]).join(''))}</span>
        <span><small>Current tenant</small><b>${esc(t.name)}</b></span>${icon('chevron')}</button>`:
        `<p class="planNote">${u.status==='vacant'?'The owner recorded this vacancy. Asking rent is separate from the rent roll.':u.status==='unknown'?'No current tenancy or confirmed vacancy on file.':'Tenant details require reviewer access.'}</p>`}
      <dl>${facts.map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      ${next?`<div class="planNotice">${icon('calendar')}<span>Next tenancy<b>${esc(next.name)} · ${date(next.start)}</b></span></div>`:''}
      ${u.row?.status==='Mismatch'?`<button class="planNotice mismatch" data-action="unit:${u.index}">${icon('alert')}<span>Rent differs by CHF ${money(Math.abs(Number(u.row.delta)))}<b>Check the adjustment</b></span>${icon('chevron')}</button>`:''}
      ${u.status==='vacant'&&u.row?'<p class="planNote">This unit still contributes to the rent roll total. Check the roll with the manager.</p>':''}
      <div class="planLinks">
        ${edits()&&!t&&(plan||u.row)?btn('planCreateLease:'+u.i,'Add tenancy','people','primary'):''}
        ${u.row?btn('unit:'+u.index,'Unit records','file'):''}
        ${edits()&&(u.row||plan)?btn('maintPlan:'+encodeURIComponent(u.unit),'Repairs','review'):''}
        ${owns()&&(u.row||plan)?btn('planFinance:'+u.i,'Ledger','file','plain'):''}
        ${owns()?btn('planEdit:'+u.i,plan?'Edit unit':'Assign floor','grid','plain'):''}
      </div>
    </div>`;
  }

  function directory(){
    if(!units.length)return '';
    const rows=matching(), missing=units.filter(u=>!u.plan).length;
    return `<div class="sectionhead"><h2>Unit directory</h2><small>${missing?plural(missing,'unit')+' without a floor':'Schematic view · Not to scale'}</small></div>
      <section class="panel planList">
      <div class="planRow headings"><span>Unit</span><span>Floor</span><span>Tenant</span><span>Status</span>
      <span>Area</span><span>Rent / month</span><span>Lease ends</span></div>
      ${rows.map(u=>`<button class="planRow" data-action="planLocate:${u.i}">
        <b>${esc(u.unit)}</b><span>${u.plan?u.plan.level===0?'Ground':u.plan.level:'Unassigned'}</span>
        <span>${esc(u.current?.name||'—')}</span>
        <span class="planState ${u.status}"><i></i>${labels[u.status]}</span>
        <span>${u.plan?.area?money(u.plan.area)+' m²':'—'}</span><span>${price(u)?rate(u):'—'}${u.status==='vacant'&&price(u)?'<small>Asking</small>':''}</span>
        <span>${u.current?.end?date(u.current.end):u.current?'Open-ended':'—'}</span>${icon('chevron')}
      </button>`).join('')||empty('No matching units.')}</section>`;
  }


  function editUnit(u){
    const a=u?.plan||{};
    const available=u?.status!=='rented';
    const unitField=field('unit','Unit code',u?.unit,`required maxlength="32" ${u?'readonly':'placeholder="D-01"'}`);
    modal(!u?'Add unit':a.unit?'Edit unit '+u.unit:'Place unit '+u.unit,form('planSave:'+(u?.i??''),
      unitField+
      `<div class="paired">
        ${field('level','Floor',a.level,'required type="number" min="-20" max="250" placeholder="0"')}
        ${field('position','Position from left',a.position,'required type="number" min="1" max="2000" placeholder="1"')}</div>
      <small>Use 0 for ground level and negative numbers for basements.</small>
      <div class="paired">
        ${field('area','Area · m²',a.area,'type="number" min="0.01" step="0.01"')}
        ${field('rooms','Rooms',a.rooms,'type="number" min="0.01" max="100" step="0.01"')}</div>
      ${field('asking','Asking rent · CHF per month',a.asking,'inputmode="decimal" placeholder="Optional"')}
      ${available?field('vacant_since','Confirmed vacant since',a.vacant_since,`type="date" max="${today}"`)+
        '<small>Leave this blank if occupancy is unknown. A new tenancy ends a vacancy.</small>':
        '<small>The current tenancy sets the rented status. Record its last day in Tenants before marking this unit vacant.</small>'}
      <small class="planFormNote">Asking rent does not change the rent roll or create a charge.</small>`,
      u?'Save unit':'Add to building')+(a.unit?btn('planDelete:'+u.i,'Remove from plan','','plain red'):''));
  }

  function layout(){
    modal('Edit building layout',form('planArrange',`<p>Enter a floor and a position for each unit you can place. Use 0 for ground. Number positions from left to right on each floor, starting at 1.</p>
      <div class="arrangeUnits"><div><b>Unit</b><b>Floor</b><b>Position</b></div>
      ${units.map(u=>`<div><b>${esc(u.unit)}</b>
      <input name="level${u.i}" aria-label="Floor for ${esc(u.unit)}" type="number" min="-20" max="250" value="${u.plan?.level??''}" ${u.plan?'required':''}>
      <input name="pos${u.i}" aria-label="Position for ${esc(u.unit)}" type="number" min="1" max="2000" value="${u.plan?.position??''}" ${u.plan?'required':''}></div>`).join('')}</div>
      <small>Use Edit unit to change the area, rooms, asking rent or vacancy.</small>`,'Save layout'));
  }

  function draw(reset=false){
    const stage=$('#elevation');
    const offset=[stage.scrollLeft,stage.scrollTop];
    stage.innerHTML=elevation();
    if(!reset)stage.scrollTo(...offset);
    $('#unitInfo').innerHTML=detail();
    for(const button of document.querySelectorAll('#planFilters button,#planModes button')){
      const active=button.dataset.action==='planFilter:'+status||button.dataset.action==='planMode:'+mode;
      button.setAttribute('aria-pressed',String(active));
      if(button.closest('#planModes'))button.classList.toggle('chosen',active);
    }
    $('#modeNote').textContent=modeNote();
    $('#planTable').innerHTML=directory();
  }
  function pick(i,focus=false){
    const u=units[i];
    if(!u)return;
    if(!match(u)){
      status='all';needle='';$('#planQuery').value='';
      selected=u;draw();
    }else {
      selected=u;
      const old=$('.planHome.selected'), next=$('.planHome[data-action="planSelect:'+i+'"]');
      old?.classList.remove('selected');
      old?.setAttribute('aria-pressed','false');
      next?.classList.add('selected');
      next?.setAttribute('aria-pressed','true');
      $('#unitInfo').innerHTML=detail();
    }
    if(focus||window.innerWidth<950){
      const target=window.innerWidth<950||!u.plan?$('#unitInfo'):$('.planHome.selected');
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'center',inline:'center'});
    }
  }
  async function act(key,x){
    if(tab!=='Building')return;
    const u=units[Number(x)];
    if(key==='planSelect'||key==='planLocate')return pick(Number(x),key==='planLocate');
    if(key==='planPerson'||key==='planCreateLease')return workspace.planTenant(u.unit,key==='planPerson'?u.current?.id:null);
    if(key==='planMode'){mode=x;draw();return;}
    if(key==='planReset'||key==='planFilter'){
      status=x||'all';needle='';$('#planQuery').value='';
      if(!selected||!match(selected)) selected=matching()[0];
      draw();
      if(key==='planReset')$('#planQuery').focus();
      else $('.planHome.selected')?.scrollIntoView({block:'nearest',inline:'nearest'});
      return;
    }
    if(!owns())return;
    if(key==='planFinance'){
      await go('tab:Finance');
      if(session && tab==='Finance'){financeView.openUnit(u.unit);render();}
      return;
    }
    if(key==='planLayout')return layout();
    if(key==='planNew')return editUnit();
    if(key==='planEdit')return editUnit(u);
    if(key==='planDelete')return modal('Remove from plan?',form('planRemove:'+x,
      `<p>This removes ${esc(u.unit)}’s floor, position, measurements, vacancy and asking rent. Rent roll entries, tenancies and other records stay in place.</p>`,'Remove placement'));
  }

  async function submitForm(key,id,data){
    if(!owns()||tab!=='Building')return;
    let update={},target=selected?.unit;
    if(key==='planSave'){
      data.unit=data.unit.trim().toUpperCase();
      if(id==='' && units.some(u=>u.unit===data.unit))throw Error('This unit already exists. Select it and use Edit unit or Assign floor.');
      target=data.unit;
      update.units=[{...data,level:Number(data.level),position:Number(data.position)}];
    }else if(key==='planRemove')update.remove=[units[id].unit];
    else if(key==='planArrange'){
      update.units=[];
      units.forEach(u=>{
        const level=data['level'+u.i],pos=data['pos'+u.i];
        if(level===''&&pos==='')return;
        if(!level||!pos)throw Error('Enter both a floor and a position for '+u.unit+'.');
        if(Number(level)!==u.plan?.level||Number(pos)!==u.plan?.position)update.units.push({
          ...u.plan,unit:u.unit,level:Number(level),position:Number(pos)
        });
      });
      if(!update.units.length)return dialog.close();
    }
    await api(p.id+'/plan',update);
    dialog.close();
    await refresh();
    const saved=units.find(u=>u.unit===target);
    if(saved) pick(saved.i);
    if(session)notify('Building plan updated');
  }

  document.addEventListener('input',e=>{
    if(e.target.id!=='planQuery'||tab!=='Building'||busy)return;
    needle=e.target.value;
    if(!selected||!match(selected))selected=matching()[0];
    draw();
    const home=$('.planHome.selected'),stage=$('#elevation');
    if(home){
      const b=home.getBoundingClientRect(),a=stage.getBoundingClientRect();
      if(b.top<a.top||b.bottom>a.bottom||b.left<a.left||b.right>a.right)stage.scrollBy(b.left-a.left-30,b.top-a.top-30);
    }
  });
  document.addEventListener('keydown',e=>{
    if(e.target.matches('.planHome')&&['Enter',' '].includes(e.key)){
      e.preventDefault();perform(()=>go(e.target.dataset.action));
    }
  });
  small.addEventListener('change',()=>{if($('#elevation'))draw()});
  return {clear,load,view,actions,act,submitForm};
})();

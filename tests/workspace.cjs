'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const {HF_FIXTURES, PGHOST, HOUSEFILE_ORIGIN, HOUSEFILE_PORT} = process.env;

assert.match(HF_FIXTURES, /^\/tmp\/hf-test\.[\w-]{8}$/);
assert.equal(PGHOST, HF_FIXTURES + '/socket');
assert.match(HOUSEFILE_PORT, /^\d+$/);
assert.equal(HOUSEFILE_ORIGIN, 'http://127.0.0.1:' + HOUSEFILE_PORT);

async function exercise(browser) {
  const page = await browser.newPage({viewport:{width:1360,height:960}});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  const button = (name,root=page)=>root.getByRole('button',{name,exact:true});
  const dialog = page.getByRole('dialog');
  const wait = ()=>page.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
  const click = async (name,root)=>{ await button(name,root).click(); await wait(); };
  const fill = (name,value)=>dialog.locator('[name="'+name+'"]').fill(value);
  const checkWidths = async ()=>{
    for (const width of [1360,1181,1061,866,681,680,390,320]) {
      await page.setViewportSize({width,height:850});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    }
    await page.setViewportSize({width:1360,height:960});
  };
  const login = async ()=>{
    await page.goto(HOUSEFILE_ORIGIN);
    const token=execFileSync('python3',['scripts/dev-token.py',HF_FIXTURES+'/signing.pem',
      '10000000-0000-4000-8000-000000000001','ui-check'],{encoding:'utf8'}).trim();
    try {
      await page.getByLabel('Access token').fill(token);
    } catch {
      throw Error('Unable to fill local sign-in form');
    }
    await click('Sign in');
    await page.getByText('Building plan',{exact:true}).waitFor();
  };
  const person = name=>page.locator('#tenantList').getByText(name,{exact:true});

  await login();
  await checkWidths();
  const homes=page.locator('.planHome');
  assert.equal(await homes.count(),7);
  assert.equal(await page.locator('#unitInfo h2').textContent(),'Unit A-02');
  const activate=async name=>{
    const target=button(name);
    await target.press('Enter');
    await wait();
    assert.equal(await target.evaluate(el=>el.matches(':focus')),true);
    assert.equal(await target.getAttribute('aria-pressed'),'true');
  };
  await activate('Lease ends');
  assert.match(await page.locator('.planHome.selected').getAttribute('aria-label'),/A-02.*Lease ends/);
  await click('Net rent');
  await click('Occupancy');
  await activate('Vacant 1');
  await page.locator('#unitInfo').getByText('Unit D-01').waitFor();
  assert.match(await page.locator('.planHome.selected').getAttribute('aria-label'),/D-01.*Asking rent/);
  await click('Unknown 1');
  await page.locator('#unitInfo').getByText('Unit C-01').waitFor();
  await click('All units 7');
  await page.getByLabel('Search building').fill('Dario Eichen');
  await page.locator('#unitInfo').getByText(/Dario Eichen/).waitFor();
  await page.getByLabel('Search building').fill('Lina Feld');
  await page.locator('#unitInfo').getByText('Unit A-02').waitFor();
  await page.getByLabel('Search building').fill('');
  await click('Ledger');
  assert.equal(await page.locator('#finUnit').inputValue(),'A-02');
  await click('Record payment');
  assert.match(await dialog.locator('option:checked').innerText(),/^A-02/);
  assert.equal(await dialog.locator('[name=amount]').inputValue(),'260.00');
  await click('Cancel',dialog);
  await click('Building');
  await click('Repairs');
  await page.locator('.repairRow').getByText('Kitchen tap dripping').waitFor();
  await click('Building');
  await homes.first().focus();
  await page.keyboard.press('Enter');
  await page.locator('#unitInfo').getByText('Unit D-01').waitFor();
  await click('Add tenancy');
  assert.equal(await dialog.locator('[name=unit]').inputValue(),'D-01');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await button('Add tenancy').evaluate(el=>el.matches(':focus')),true);
  await page.locator('#unitInfo').getByText('Unit D-01').waitFor();
  await click('Ledger');
  assert.equal(await page.locator('#finUnit').inputValue(),'D-01');
  await page.locator('.finHero').getByText(/Whole building/).waitFor();
  await click('Record payment');
  await dialog.getByText(/no unpaid charges for Unit D-01/).waitFor();
  assert.equal(await dialog.locator('form').count(),0);
  await click('Close',dialog);
  await click('Building');
  await click('Vacant 1');
  await click('Repairs');
  await page.locator('.repairsHead').getByText(/Unit D-01 · 0 open/).waitFor();
  assert.equal(await page.locator('.repairs [data-action^="maintCase:"]').count(),0);
  await click('All units');
  assert.equal(await page.locator('.repairRow').count(),2);
  await click('Building');
  await click('Add unit');
  const code='W'.repeat(32);
  await fill('unit',code);
  await fill('level','1');
  await fill('position','2');
  await click('Add to building',dialog);
  await dialog.getByText(/Another unit has that position/).waitFor();
  await fill('level','-1');
  await fill('area','47.50');
  await click('Add to building',dialog);
  await checkWidths();
  await click('Edit layout');
  await dialog.getByLabel('Floor for '+code).fill('4');
  await click('Save layout',dialog);
  await page.locator('#unitInfo').getByText('Floor 4').waitFor();
  await click('Edit unit');
  await click('Remove from plan',dialog);
  await click('Remove placement',dialog);
  assert.equal(await homes.count(),7);
  await click('Documents');
  await click('Compare amendments');
  await dialog.getByText(/CHF 160 above the lease/).waitFor();
  await click('Close',dialog);
  await click('View brief');
  await page.getByText('Rent coverage',{exact:true}).first().waitFor();
  await click('Overview');
  await click('4 of 6 reported units need review');
  assert.equal(await page.locator('button.unitRow').count(),4);
  await click('Grid');
  await page.locator('.tiles button').first().click();
  await click('Tenancies',dialog);
  await wait();
  await person('Lina Feld').waitFor();
  await person('Dario Eichen').waitFor();
  await click('Tenants');
  await checkWidths();
  await click('Past');
  await person('Mara Lenz').waitFor();
  await click('Current');
  await page.getByRole('searchbox').fill('noemie@');
  assert.equal(await page.locator('button.tenantRow').count(),1);
  await page.getByRole('searchbox').fill('');
  await click('C-01');
  await fill('name','Test Household');
  await fill('start','2025-01-01');
  await click('Add tenancy',dialog);
  await person('Test Household').click();
  await click('Edit tenancy',dialog);
  await fill('email','temporary@example.test');
  await click('Save changes',dialog);
  await click('Add tenancy');
  await dialog.locator('[name=unit]').selectOption('C-01');
  await fill('start','2025-02-01');
  await fill('name','Overlap');
  await click('Add tenancy',dialog);
  await dialog.getByText(/dates overlap/).waitFor();
  await click('Cancel',dialog);
  await person('Test Household').click();
  await click('End tenancy',dialog);
  await fill('end','2025-03-31');
  await click('Save last day',dialog);
  await click('Past');
  await person('Test Household').click();
  await click('Remove',dialog);
  await click('Remove tenancy',dialog);
  assert.equal(await person('Test Household').count(),0);

  await click('Ask Annixe');
  await click('Which rents differ from the roll?');
  await page.getByText(/CHF 60 above the roll/).waitFor();
  await checkWidths();
  await click('Rent adjustment A-02.txt');
  await click('Close',dialog);
  await click('Which documents are missing?');
  await page.getByText(/2 required files missing/).waitFor();
  await click('What changed since the last review?');
  await click('Open report');
  await click('Save baseline');
  await click('Save baseline',dialog);
  await click('Add documents');
  await dialog.locator('input[type=file]').setInputFiles('samples/B-01-deposit.txt');
  await click('Import files',dialog);
  await click('Confirm record',dialog);
  await click('Overview');
  await page.getByText('3 of 6 reported units need review').waitFor();
  await click('What changed since the last review?');
  await page.getByText(/No longer flagged/).waitFor();
  await click('Insurance deductible');
  await page.locator('.passage').first().waitFor();
  assert.equal(await button('Draft with local AI').count(),0);

  for (const size of [24,250]) {
    await click('Portfolio');
    await click('Add property');
    await fill('name','House '+size);
    await fill('city','Zug');
    await fill('owner','Test Office');
    await fill('manager','Test Manager');
    const rows=Array.from({length:size},(_,i)=>'U-'+(i+1)+',1200.55,yes,no');
    await fill('roll',['unit,monthly_net_chf,deposit_required,adjustment_required',...rows].join('\n'));
    await click('Add property',dialog);
    await click('Building');
    assert.equal(await homes.count(),0);
    assert.equal(await page.locator('button.planRow').count(),size);
    await click('Edit layout');
    await dialog.getByLabel('Floor for U-'+size,{exact:true}).fill('8');
    await dialog.getByLabel('Position for U-'+size,{exact:true}).fill('1');
    await click('Save layout',dialog);
    assert.equal(await homes.count(),1);
    await click('Overview');
    await click('Next units');
    await page.getByLabel(/Unit U-12 ·/).waitFor();
    await click('Grid');
    if (size>48) await click('Next');
    await page.getByLabel('Find a unit').fill('U-'+size);
    assert.equal(await page.locator('.tiles button').count(),1);
    await page.locator('.tiles button').click();
    await dialog.getByText('Unit U-'+size,{exact:true}).waitFor();
    await click('Close',dialog);
    await checkWidths();
  }
  await click('Portfolio');
  await page.getByText('250 of 250 flagged').waitFor();
  await checkWidths();
  await page.getByLabel('Filter properties').fill('House 24');
  await click('Find');
  assert.equal(await page.locator('button.estateRow').count(),1);
  await click('Sign out');
  assert.equal(await page.getByText(/Lindengasse|Test Office|Lina Feld/).count(),0);
  // Simulate the optional provider in the browser without sending text to a model.
  let drafts=0;
  await page.route('**/api/state*',async route=>{
    const response=await route.fetch();
    const state=await response.json();
    state.settings.local_model='test:local';
    await route.fulfill({response,json:state});
  });
  await page.route('**/api/*/draft',async route=>{
    const {model,sources,query}=route.request().postDataJSON();
    assert.equal(model,'test:local');
    assert.equal(query,'Insurance deductible');
    assert.match(sources[0][2],/Deductible/);
    drafts++;
    await route.fulfill({json:{answer:'Check the <b>deductible</b> [1].'}});
  });
  await login();
  await click('Ask Annixe');
  await click('Insurance deductible');
  await click('Draft with local AI');
  await dialog.getByText(/Deductible: CHF/).waitFor();
  await click('Cancel',dialog);
  assert.equal(drafts,0);
  await click('Draft with local AI');
  await click('Generate locally',dialog);
  assert.equal(drafts,1);
  await page.getByText(/<b>deductible<\/b>/).waitFor();
  await click('[1]');
  await dialog.locator('pre').first().waitFor();
  await click('Close',dialog);
  await click('Documents');
  await click('Import email');
  const sample=[
    'From: sender@example.test','Subject: Hand-off <img src=x>','MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="sample"', '',
    '--sample','Content-Type: text/plain; charset=utf-8','','Unselected body',
    '--sample','Content-Type: text/plain; charset=utf-8',
    'Content-Disposition: attachment; filename="chosen.txt"','','Only this file',
    '--sample--',''
  ].join('\r\n');
  await dialog.locator('input[type=file]').setInputFiles({
    name:'sample.eml',mimeType:'message/rfc822',buffer:Buffer.from(sample)
  });
  await click('Preview email',dialog);
  await dialog.getByText('Hand-off <img src=x>',{exact:true}).waitFor();
  assert.equal(await dialog.locator('img').count(),0);
  assert.equal(await button('Import selected',dialog).isDisabled(),true);
  await dialog.getByRole('checkbox',{name:/chosen\.txt/}).check();
  await checkWidths();
  await click('Import selected',dialog);
  await dialog.getByText('Only this file',{exact:true}).waitFor();
  await click('Confirm record',dialog);
  await click('All');
  assert.equal(await page.locator('button.line').filter({hasText:/Email [a-f0-9]{12}\.txt/}).count(),0);
  await page.getByText('chosen.txt',{exact:true}).click();
  await wait();
  await click('Remove document',dialog);
  await click('Remove document',dialog);
  await click('Sign out');
  assert.deepEqual(errors,[]);
}

(async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.HOUSEFILE_CHROME_CHANNEL||undefined});
  try { await exercise(browser); console.log('Workspace browser checks passed'); }
  finally { await browser.close(); }
})().catch(error=>{console.error(error.stack);process.exitCode=1;});

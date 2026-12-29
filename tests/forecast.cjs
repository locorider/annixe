'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {readFileSync}=require('node:fs');
const {chromium} = require('playwright');
const {HF_FIXTURES, PGHOST, HOUSEFILE_ORIGIN, HOUSEFILE_PORT, ANNIXE_TEST_SHOTS} = process.env;

assert.match(HF_FIXTURES, /^\/tmp\/hf-test\.[\w-]{8}$/);
assert.equal(PGHOST, HF_FIXTURES + '/socket');
assert.match(HOUSEFILE_PORT, /^\d+$/);
assert.equal(HOUSEFILE_ORIGIN, 'http://127.0.0.1:' + HOUSEFILE_PORT);

async function exercise(browser) {
  const page=await browser.newPage({viewport:{width:1360,height:960}});
  const dialog=page.getByRole('dialog');
  const errors=[], requests=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',r=>requests.push(r.url()));
  page.setDefaultTimeout(5000);
  const wait=()=>page.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
  const shot=async name=>{
    if (!ANNIXE_TEST_SHOTS) return;
    await page.waitForFunction(()=>!document.querySelector('#message').textContent);
    await page.screenshot({path:ANNIXE_TEST_SHOTS+'/'+name+'.png'});
  };
  const click=async locator=>{await locator.click();await wait();};
  const press=(name,root=page)=>click(root.getByRole('button',{name,exact:true}));
  const input=name=>dialog.locator('[name="'+name+'"]');
  const size=async width=>{
    await page.setViewportSize({width,height:870});
    const overflow=await page.evaluate(()=>[...document.querySelectorAll(
      'html,.fcTop,.fcLayout,.fcPlot,.fcBars,dialog[open],.fcFields,.fcStats,.fcSaved,#fcDetail'
    )].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
    assert.deepEqual(overflow,[], 'Horizontal overflow at '+width+'px in '+overflow.join(', '));
  };
  const widths=async()=>{for(const n of [1360,1061,975,866,681,680,390,320])await size(n);};
  await page.goto(HOUSEFILE_ORIGIN);
  const token=execFileSync('python3',['scripts/dev-token.py',HF_FIXTURES+'/signing.pem',
    '10000000-0000-4000-8000-000000000001','fc-check'],{encoding:'utf8'}).trim();
  try {await page.getByLabel('Access token').fill(token);}
  catch {throw Error('Unable to fill the test sign-in form');}
  await press('Sign in');
  await page.getByText('Building plan',{exact:true}).waitFor();
  await click(page.locator('[data-action="more"]'));
  await press('Finance',dialog);
  const ready=page.waitForResponse(r=>r.url().endsWith('/forecast')&&r.request().method()==='GET');
  await press('Forecast');
  const {basis}=await (await ready).json();
  assert.equal(basis.rent_cents,1167000);
  assert.equal(basis.asking_cents,345000);
  const form=page.locator('#fcForm');
  const field=name=>form.locator('[name="'+name+'"]');
  const csv=page.getByRole('button',{name:'Download CSV'});
  const bars=page.locator('.fcBars button');
  const rows=page.locator('#fcTable tbody tr');
  const cents=async el=>Math.round(Number((await el.innerText()).replace(/[^0-9.\-]/g,''))*100);
  assert.equal(await bars.count(),12);
  assert.equal(await rows.count(),12);
  assert.equal(await cents(rows.last().locator('td').last()),14004000);
  await press('Rent sources');
  await dialog.getByText('C-01',{exact:true}).waitFor();
  await dialog.getByText('D-01',{exact:true}).waitFor();
  await press('Close',dialog);
  await field('opening').fill('1000');
  assert.ok(await csv.isDisabled());
  await field('loss_pct').fill('101');
  await press('Update forecast');
  await page.getByText(/between 0 and 100%/).waitFor();
  await field('loss_pct').fill('5');
  await field('fill_month').selectOption('4');
  await field('costs').fill('3000');
  await field('capex').fill('40000');
  await field('capex_month').selectOption('2');
  await press('Update forecast');
  await page.getByText(/First shortfall/).waitFor();
  assert.equal(await cents(rows.nth(1).locator('td').last()),-2282700);
  assert.equal(await cents(rows.last().locator('td').last()),8753550);
  await bars.nth(3).press('Enter');
  await page.locator('.fcBars button[aria-pressed=true]:nth-child(4)').waitFor();
  assert.equal(await cents(page.locator('#fcDetail b').last()),-337650);
  await click(bars.nth(1));
  assert.equal(await cents(page.locator('#fcDetail b').last()),-2282700);
  const downloading=page.waitForEvent('download');
  await click(csv);
  const file=await downloading;
  const content=readFileSync(await file.path(),'utf8').trim().split('\n');
  assert.equal(content.length,13);
  assert.ok(content[12].endsWith(',87535.50'));
  await press('Save plan',form);
  await input('name').fill('Courtyard repairs');
  await press('Save plan',dialog);
  await page.getByRole('heading',{name:'Courtyard repairs'}).waitFor();
  await shot('annixe-forecast');
  await widths();
  await size(1360);
  await field('opening').fill('2500');
  await press('New plan');
  await press('Cancel',dialog);
  assert.equal(await field('opening').inputValue(),'2500');
  await press('Save plan',form);
  await press('Save changes',dialog);
  await press('New plan');
  await press('Saved plans');
  await click(dialog.locator('.fcSaved .line'));
  assert.equal(await field('opening').inputValue(),'2500');
  await press('Save plan',form);
  await press('Save as a new plan',dialog);
  await input('name').fill('Workshop');
  await press('Save copy',dialog);
  await press('Saved plans');
  assert.equal(await dialog.locator('.fcSaved').count(),2);
  await size(320);
  await click(dialog.locator('.fcSaved').last().getByRole('button',{name:'Remove'}));
  await press('Remove plan',dialog);
  await press('Saved plans');
  await press('Remove',dialog);
  await press('Remove plan',dialog);
  assert.equal(await page.locator('[data-action=fcList]').count(),0);
  await size(1360);
  await press('Sign out');
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(url=>new URL(url).origin===HOUSEFILE_ORIGIN));
}

(async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.HOUSEFILE_CHROME_CHANNEL||undefined});
  try {await exercise(browser);console.log('Forecast browser checks passed');}
  finally {await browser.close();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});

'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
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
      'html,.svcHeading,.svcRow,.svcActions,.svc .switch,.svcSupplier,dialog[open],.svcFields,.svcStats'
    )].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
    assert.deepEqual(overflow,[], 'Horizontal overflow at '+width+'px in '+overflow.join(', '));
  };
  const widths=async()=>{for(const n of [1360,1061,975,866,681,680,390,320])await size(n);};
  const row=page.locator('#svcLists .svcRow').filter({hasText:'Staircase wash'});
  const company=page.locator('#svcLists .svcSupplier').filter({hasText:'Alder Cleaning'});
  await page.goto(HOUSEFILE_ORIGIN);
  const token=execFileSync('python3',['scripts/dev-token.py',HF_FIXTURES+'/signing.pem',
    '10000000-0000-4000-8000-000000000001','svc-check'],{encoding:'utf8'}).trim();
  try {await page.getByLabel('Access token').fill(token);}
  catch {throw Error('Unable to fill the test sign-in form');}
  await press('Sign in');
  await page.getByText('Building plan',{exact:true}).waitFor();
  await click(page.locator('[data-action="more"]'));
  const ready=page.waitForResponse(r=>r.url().endsWith('/services')&&r.request().method()==='GET');
  await press('Services',dialog);
  const {today}=await (await ready).json();
  await press('Add supplier');
  await input('name').fill('Alder Cleaning');
  await input('contact').fill('Alder team');
  await input('email').fill('office+jobs@example.test');
  await input('phone').fill('+41 00 000 00 00');
  await press('Save supplier',dialog);
  await company.waitFor();
  await press('Add contract');
  await input('title').fill('Staircase wash');
  await input('supplier_id').selectOption({label:'Alder Cleaning'});
  await input('interval').selectOption('weekly');
  await input('cost').fill('140.25');
  await input('next').fill(today);
  await input('renewal').fill(today);
  await input('document_id').selectOption({label:'Maintenance.txt'});
  await size(390);
  await press('Save contract',dialog);
  await row.waitFor();
  await size(1360);
  await shot('annixe-services');
  await widths();
  await click(page.locator('[data-action="svcMode:renewal"]'));
  assert.match(await row.innerText(),/Renewal/);
  await click(row);
  await press('Maintenance.txt',dialog);
  await dialog.locator('pre').first().waitFor();
  await press('Close',dialog);
  await click(row);
  const count=requests.length;
  await press('Prepare email',dialog);
  await size(1360);
  await shot('annixe-supplier-mail');
  await dialog.locator('#svcMessage').fill('Please confirm the date.\nThank you.');
  const draft=new URL(await dialog.locator('#svcCompose').getAttribute('href'));
  assert.equal(draft.protocol,'mailto:');
  assert.equal(decodeURIComponent(draft.pathname),'office+jobs@example.test');
  assert.match(draft.searchParams.get('subject'),/^Staircase wash/);
  assert.equal(draft.searchParams.get('body'),'Please confirm the date.\r\nThank you.');
  await size(320);
  await press('Cancel',dialog);
  assert.equal(requests.length,count);
  await click(row);
  await press('Log service',dialog);
  await input('note').fill('Landings washed.');
  await press('Save visit',dialog);
  await click(row);
  await dialog.getByText('Landings washed.',{exact:true}).waitFor();
  await press('Close',dialog);
  await page.locator('#svcSearch').fill('absent service');
  assert.equal(await row.count(),0);
  await page.locator('#svcSearch').fill('Alder');
  await click(company);
  await press('Edit supplier',dialog);
  await input('contact').fill('Alder dispatch');
  await press('Save supplier',dialog);
  await company.getByText('Alder dispatch',{exact:true}).waitFor();
  await click(row);
  await press('Remove contract',dialog);
  await press('Remove contract',dialog);
  assert.equal(await row.count(),0);
  await click(company);
  await press('Remove supplier',dialog);
  await press('Remove supplier',dialog);
  assert.equal(await company.count(),0);
  await size(1360);
  await press('Sign out');
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(url=>new URL(url).origin===HOUSEFILE_ORIGIN));
}

(async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.HOUSEFILE_CHROME_CHANNEL||undefined});
  try {await exercise(browser);console.log('Services browser checks passed');}
  finally {await browser.close();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});

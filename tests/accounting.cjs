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
      'html,.acct,.acctTotals,.acctGrid,.acctSplit,.acctFields,.acctPreview,dialog[open],#acctRows,.acctBar'
    )].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
    assert.deepEqual(overflow,[], 'Horizontal overflow at '+width+'px in '+overflow.join(', '));
  };
  const widths=async()=>{for(const n of [1360,1061,975,866,681,680,390,320])await size(n);};
  await page.goto(HOUSEFILE_ORIGIN);
  const token=execFileSync('python3',['scripts/dev-token.py',HF_FIXTURES+'/signing.pem',
    '10000000-0000-4000-8000-000000000001','acct-check'],{encoding:'utf8'}).trim();
  try {await page.getByLabel('Access token').fill(token);}
  catch {throw Error('Unable to fill the test sign-in form');}
  await press('Sign in');
  await page.getByText('Building plan',{exact:true}).waitFor();
  await click(page.locator('[data-action="more"]'));
  await press('Finance',dialog);
  const ready=page.waitForResponse(r=>r.url().endsWith('/accounting')&&r.request().method()==='GET');
  await press('Accounting');
  const initial=await ready;
  const {today,result_cents:baseline}=await initial.json();
  const path=initial.url();
  const error=dialog.locator('#error');
  const result=async()=>Math.round(Number((await page.locator('.acctTotals b').last().innerText())
    .replace(/[^0-9.\-]/g,''))*100);
  const journal=label=>page.locator('#acctRows .line').filter({hasText:label});
  async function system(key){
    await press('Import & export');
    await click(dialog.locator('[data-action="acctSystem:'+key+'"]'));
  }
  async function download(suffix){
    const started=page.waitForEvent('download');
    await press('Download file',dialog);
    const file=await started;
    assert.ok(file.suggestedFilename().endsWith(suffix));
    return readFileSync(await file.path(),'utf8');
  }
  async function entry(reference){
    await press('New entry');
    assert.equal(await input('debit').inputValue(),'6000');
    assert.equal(await input('credit').inputValue(),'1020');
    await input('reference').fill(reference);
    await input('description').fill('Stairwell paint');
    await input('amount').fill('95.20');
  }
  async function banana(text){
    await input('file').setInputFiles({name:'journal.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
    await press('Preview import',dialog);
  }
  await page.locator('.acctTotals').waitFor();
  assert.equal(await page.locator('.moneyNav').count(),1);
  assert.equal(await result(),baseline);
  await shot('annixe-accounting');
  await widths();
  await size(1360);
  await click(journal('Expense paid'));
  assert.doesNotMatch(await dialog.innerText(),/Reverses/);
  assert.equal(await dialog.getByText('Reverse entry').count(),0);
  await press('Close',dialog);
  await press('Next');
  await press('Previous');
  await entry('PAINT-01');
  await size(320);
  await size(1360);
  await press('Post entry',dialog);
  assert.equal(await result(),baseline-9520);
  await entry('paint-01');
  await press('Post entry',dialog);
  assert.match(await error.innerText(),/Duplicate/);
  await press('Cancel',dialog);
  await click(journal('Stairwell paint'));
  await press('Reverse entry',dialog);
  await input('reason').fill('Supplier cancellation');
  await press('Post reversal',dialog);
  assert.equal(await result(),baseline);
  await click(journal('Stairwell paint'));
  await dialog.getByText('Reversed',{exact:true}).waitFor();
  assert.equal(await dialog.getByText('Reverse entry').count(),0);
  await press('Close',dialog);
  await click(journal('Supplier cancellation'));
  assert.match(await dialog.innerText(),/Reverses PAINT-01/);
  await press('Close',dialog);
  await system('psipenta');
  assert.equal(await dialog.getByText('Download file').count(),0);
  await press('Map accounts',dialog);
  await input('6000').fill('1020');
  await press('Save mapping',dialog);
  assert.match(await error.innerText(),/different external code/);
  await input('6000').fill('6100');
  await input('column1').fill('Voucher');
  await input('separator').selectOption(',');
  await size(320);
  await size(1360);
  await press('Save mapping',dialog);
  const csv=await download('.csv');
  assert.match(csv,/^Date,Voucher,Description,Debit,Credit,Amount/);
  assert.ok(csv.includes(today+',PAINT-01,Stairwell paint,6100,1020,95.20'));
  assert.ok(csv.includes('Supplier cancellation,1020,6100,95.20'));
  await system('banana');
  await banana('');
  assert.match(await error.innerText(),/nonempty/);
  const text='Date\tDoc\tDescription\tAccountDebit\tAccountCredit\tAmount\n'+
    today+'\tLOCK-04\tDoor cylinder\t6000\t1020\t80.25\n';
  await banana(text);
  await dialog.getByText('Door cylinder',{exact:true}).waitFor();
  assert.equal(await result(),baseline);
  await size(320);
  await size(1360);
  await shot('annixe-journal-import');
  await page.route(path,route=>{
    const body=route.request().postDataJSON();
    assert.equal(body.op,'import');
    body.text=body.text.replace('80.25','81.25');
    return route.continue({postData:JSON.stringify(body)});
  },{times:1});
  const rejected=page.waitForResponse(r=>r.url()===path&&r.request().method()==='POST');
  await press('Post import',dialog);
  assert.equal((await rejected).status(),409);
  assert.match(await error.innerText(),/Reload/);
  assert.equal(await result(),baseline);
  await press('Cancel',dialog);
  await system('banana');
  await banana(text);
  await press('Post import',dialog);
  assert.equal(await result(),baseline-8025);
  assert.equal(await journal('Door cylinder').count(),1);
  await system('banana');
  await banana(text);
  assert.match(await error.innerText(),/Duplicate/);
  assert.equal(await dialog.getByText('Post import').count(),0);
  await press('Close',dialog);
  await system('sap');
  const sap=JSON.parse(await download('.json'));
  const imported=sap.filter(item=>item.Reference==='LOCK-04');
  assert.equal(imported.length,1);
  assert.equal(imported[0].Memo,'Door cylinder');
  assert.deepEqual(imported[0].JournalEntryLines,[
    {AccountCode:'6000',Debit:80.25,Credit:0},
    {AccountCode:'1020',Debit:0,Credit:80.25}
  ]);
  await press('Close period');
  await press('Close period',dialog);
  assert.ok(await dialog.locator('input[type=checkbox]').evaluate(el=>el.validity.valueMissing));
  await press('Cancel',dialog);
  await size(1360);
  await press('Sign out');
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(url=>new URL(url).origin===HOUSEFILE_ORIGIN));
}

(async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.HOUSEFILE_CHROME_CHANNEL||undefined});
  try {await exercise(browser);console.log('Accounting browser checks passed');}
  finally {await browser.close();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});

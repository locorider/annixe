'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const {HF_FIXTURES, PGHOST, HOUSEFILE_ORIGIN, HOUSEFILE_PORT, HOUSEFILE_FIXTURE_URL, ANNIXE_TEST_SHOTS} = process.env;
assert.match(HF_FIXTURES,/^\/tmp\/hf-test\.[\w-]{8}$/);
assert.equal(PGHOST,HF_FIXTURES+'/socket');
assert.match(HOUSEFILE_PORT,/^\d+$/);
assert.equal(HOUSEFILE_ORIGIN,'http://127.0.0.1:'+HOUSEFILE_PORT);
if(HOUSEFILE_FIXTURE_URL)assert.match(HOUSEFILE_FIXTURE_URL,/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+$/);
const calls=async()=>(await fetch(HOUSEFILE_FIXTURE_URL+'/calls')).json();

async function exercise(browser) {
  const page=await browser.newPage({viewport:{width:1360,height:1010}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(4500);
  const dialog=page.getByRole('dialog');
  const wait=()=>page.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
  const click=async(name,root=page)=>{
    await root.getByRole('button',{name,exact:true}).click();
    await wait();
  };
  const choose=async(k,v)=>page.locator('select[name="'+k+'"]').selectOption(v);
  const node=async k=>{
    await page.locator('[data-action="wfSelect:'+k+'"]').press('Enter');
    await wait();
  };
  const shot=async name=>{
    if(ANNIXE_TEST_SHOTS)await page.screenshot({path:ANNIXE_TEST_SHOTS+'/'+name+'.png'});
  };
  await page.goto(HOUSEFILE_ORIGIN);
  const token=execFileSync('python3',['scripts/dev-token.py',HF_FIXTURES+'/signing.pem',
    '10000000-0000-4000-8000-000000000001','flow-check'],{encoding:'utf8'}).trim();
  try { await page.getByLabel('Access token').fill(token); }
  catch { throw Error('Local sign-in form unavailable.'); }
  await click('Sign in');
  await shot('annixe-building');
  await click('More');
  await click('Workflows',dialog);
  await page.locator('.wfCanvas').waitFor();
  await shot('annixe-workflow');
  for(const width of [320,360,390,520,681,760,850,851,949,1024,1061,1181,1360,1600]){
    await page.setViewportSize({width,height:1010});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    if(width===390)await shot('annixe-small');
  }
  await page.setViewportSize({width:1360,height:1010});
  await choose('scope','vacant');
  const expectUnits=dialog.locator('[name=units]');
  const outcome=dialog.locator('#wfOutcome');
  const test=async (passed=true)=>{
    const response=page.waitForResponse(r=>r.url().endsWith('/workflows')&&r.request().method()==='POST');
    await click('Run test',dialog);
    await outcome.getByText(passed?'Test passed':'Test failed',{exact:true}).waitFor();
    const body=await (await response).json();
    assert.equal(body.passed,passed);
    assert.ok(!('ticket' in body));
    assert.equal(await dialog.locator('[data-action=wfRun]').count(),0);
    return body;
  };
  await click('Test workflow');
  assert.deepEqual((await test()).run.units,[]);
  await click('Back to editor');
  await click('Preview');
  await dialog.getByText('0 matching units').waitFor();
  assert.equal(await dialog.getByText('Run workflow').count(),0);
  await click('Back to editor');
  for(const [k,match] of Object.entries({vacancy:'D-01',unknown:'C-01',overdue:'A-02',mismatch:'A-02',repair:'A-02',lease_end:'A-02'})) {
    await choose('source',k);
    await click('Preview');
    await dialog.getByText(match,{exact:true}).waitFor();
    await click('Back to editor');
  }
  await node(0);
  await page.locator('input[name=title]').fill('Check the lease with management');
  await click('Move down');
  await click('Move up');
  await click('Test workflow');
  await expectUnits.fill('C-01');
  await dialog.locator('[name=created]').fill('1');
  await dialog.locator('[name=skipped]').fill('0');
  const wrong=await test(false);
  assert.deepEqual(wrong.missing,['C-01']);
  assert.deepEqual(wrong.unexpected,['A-02']);
  await outcome.getByText('Missing · C-01').waitFor();
  await outcome.getByText('Unexpected · A-02').waitFor();
  await shot('annixe-workflow-test');
  for(const width of [320,390,760,761,1360]){
    await page.setViewportSize({width,height:1010});
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  await expectUnits.fill('A-02');
  await dialog.locator('[name=as_of]').fill(wrong.as_of);
  assert.equal((await test()).run.created,1);
  await click('Back to editor');
  await click('Save workflow');
  await click('Test workflow');
  assert.equal(await expectUnits.inputValue(),'A-02');
  assert.equal(await dialog.locator('[name=as_of]').inputValue(),wrong.as_of);
  const checking=page.waitForRequest(r=>r.url().endsWith('/workflows')&&r.method()==='POST');
  await test();
  const checked=(await checking).postDataJSON();
  assert.ok(checked.id && !checked.recipe);
  await click('Back to editor');
  await click('Run history');
  assert.equal(await dialog.locator('.line').count(),0);
  await click('Close',dialog);
  await click('Preview');
  await click('Run workflow');
  await dialog.getByText(/1 follow-up created/).waitFor();
  await click('Close',dialog);
  await click('Preview');
  await dialog.getByText(/0 new · 1 already open/).waitFor();
  await click('Back to editor');
  if(HOUSEFILE_FIXTURE_URL) {
    for (const [kind,label,key] of [['AI','Ask an AI model','writer'],['AI','Ask an AI model','local'],
           ['System','Send to system','service'],['System','Send to system','offline']]) {
      await choose('source','overdue');
      await click('Add step');
      await click(label,dialog);
      await choose('connector',key);
      const prior=(await calls()).length;
      await click('Test workflow');
      await expectUnits.fill('A-02');
      const dry=await test();
      assert.deepEqual(dry.payload.units,['A-02']);
      assert.match(await outcome.innerText(),/Payload preview/);
      assert.equal((await calls()).length,prior);
      await click('Back to editor');
      await click('Preview');
      await dialog.getByText('Fields to send').waitFor();
      const text=await dialog.innerText();
      assert.doesNotMatch(text,/Lina Feld|1960|Birch Family Office|@example/);
      assert.equal((await calls()).length,prior);
      await click('Approve and send');
      const received=await calls();
      assert.equal(received.length,prior+1);
      assert.deepEqual(received.at(-1).payload,dry.payload);
      assert.deepEqual(received.at(-1).payload.units,['A-02']);
      if (key==='offline') {
        await dialog.getByText('Check delivery',{exact:true}).waitFor();
        await click('Mark reviewed');
        await dialog.getByText('Reviewed',{exact:true}).waitFor();
      } else {
        await dialog.getByText(kind==='AI'?'Draft ready for owner review.':'Accepted by destination.').waitFor();
      }
      await click('Close',dialog);
    }
  }
  await click('Run history');
  await dialog.locator('.line').first().click();
  await wait();
  await click('Close',dialog);
  await click('Sign out');
  assert.equal(await page.locator('.wfWorkspace').count(),0);
  assert.deepEqual(errors,[]);
}

(async()=>{
  const browser=await chromium.launch({channel:process.env.HOUSEFILE_CHROME_CHANNEL||undefined});
  try {await exercise(browser);console.log('Workflow browser checks passed');}
  finally {await browser.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});

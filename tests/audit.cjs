'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright');
const {HF_FIXTURES, PGHOST, HOUSEFILE_ORIGIN, HOUSEFILE_PORT, ANNIXE_TEST_SHOTS} = process.env;

assert.match(HF_FIXTURES, /^\/tmp\/hf-test\.[\w-]{8}$/);
assert.equal(PGHOST, HF_FIXTURES + '/socket');
assert.match(HOUSEFILE_PORT, /^\d+$/);
assert.equal(HOUSEFILE_ORIGIN, 'http://127.0.0.1:' + HOUSEFILE_PORT);

async function exercise(browser) {
  const page=await browser.newPage({viewport:{width:1360,height:960}});
  const dialog=page.getByRole('dialog');
  const errors=[];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  const wait=()=>page.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
  const click=async locator=>{await locator.click();await wait();};
  const press=(name,root=dialog)=>click(root.getByRole('button',{name,exact:true}));
  const read=async name=>{
    const event=page.waitForEvent('download');
    await press(name);
    const file=await event;
    assert.match(file.suggestedFilename(),/^annixe-\d+-audit-\d+(-page-\d+)?\.json$/);
    return JSON.parse(readFileSync(await file.path(),'utf8'));
  };
  const rows=dialog.locator('details.auditEvent');
  await page.goto(HOUSEFILE_ORIGIN);
  const token=execFileSync('python3',['scripts/dev-token.py',HF_FIXTURES+'/signing.pem',
    '10000000-0000-4000-8000-000000000001','audit-check'],{encoding:'utf8'}).trim();
  try {await page.getByLabel('Access token').fill(token);}
  catch {throw Error('Unable to fill the test sign-in form');}
  await press('Sign in',page);
  await page.getByText('Building plan',{exact:true}).waitFor();
  await click(page.locator('[data-action="more"]'));
  await press('History');
  await press('Audit trail',page);
  assert.equal(await rows.count(),20);
  const first=await rows.first().innerText();
  const initial=await read('Download page');
  assert.equal(initial.events.length,20);
  const full=await read('Download JSON');
  assert(full.events.length > 20);
  assert.equal(full.next_before,null);
  assert.deepEqual(initial.events,full.events.slice(0,20));
  assert(!JSON.stringify(full).includes('audit-check'));
  await press('Older');
  assert.notEqual(await rows.first().innerText(),first);
  await press('Newer');
  assert.equal(await rows.first().innerText(),first);
  await press('Changes');
  assert.equal(await dialog.getByText('Access',{exact:true}).count(),1);
  assert((await read('Download JSON')).events.every(row=>row.changed));
  await press('Access');
  assert((await read('Download JSON')).events.every(row=>!row.changed));
  await press('All events');
  await rows.first().locator('summary').press('Enter');
  await rows.first().getByText('Request ID',{exact:true}).waitFor();
  assert((await rows.first().innerText()).includes(initial.events[0].request_id));
  for(const width of [1360,1061,768,680,650,390,320]) {
    await page.setViewportSize({width,height:900});
    const overflow=await page.evaluate(()=>[...document.querySelectorAll('html,dialog,.audit,.auditList,.auditEvent,.auditTools,.auditExport')]
      .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
    assert.deepEqual(overflow,[],String(width)+'px overflow '+overflow.join(', '));
    if (ANNIXE_TEST_SHOTS && (width===1360 || width===390)) {
      await page.screenshot({path:ANNIXE_TEST_SHOTS+'/audit-'+width+'.png'});
    }
  }
  await press('Show this actor’s events');
  const filtered=await read('Download JSON');
  assert(filtered.events.length>0 && filtered.events.every(e=>e.actor_id===initial.events[0].actor_id));
  await press('All actors');
  await press('Refresh');
  assert.match(await rows.first().innerText(),/Viewed audit events|Exported audit events/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await page.setViewportSize({width:1360,height:900});
  await press('Sign out',page);
  assert.deepEqual(errors,[]);
}

(async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.HOUSEFILE_CHROME_CHANNEL||undefined});
  try {await exercise(browser);console.log('Audit trail browser checks passed');}
  finally {await browser.close();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});

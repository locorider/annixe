import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const { HF_FIXTURES, PGHOST, HOUSEFILE_ORIGIN, HOUSEFILE_PORT } = process.env;
assert.match(HF_FIXTURES, /^\/tmp\/hf-test\.[\w-]{8}$/);
assert.equal(PGHOST, HF_FIXTURES + '/socket');
assert.match(HOUSEFILE_PORT, /^\d+$/);
assert.equal(HOUSEFILE_ORIGIN, 'http://127.0.0.1:' + HOUSEFILE_PORT);
const token = execFileSync('python3', ['scripts/dev-token.py', HF_FIXTURES + '/signing.pem',
  '10000000-0000-4000-8000-000000000001', 'mcp-check'], { encoding: 'utf8' }).trim();
const path = HF_FIXTURES + '/mcp.token';
writeFileSync(path, token + '\n', { mode: 0o600, flag: 'wx' });

function api(resource) {
  return new Promise((resolve, reject) => {
    get(HOUSEFILE_ORIGIN + '/api/' + resource, {
      agent: false, headers: { Authorization: 'Bearer ' + token, 'X-Housefile': '1' }
    }, response => {
      if (response.statusCode !== 200) return reject(Error('GET failed for ' + resource));
      const data = [];
      response.on('data', chunk => data.push(chunk));
      response.on('end', () => resolve(JSON.parse(Buffer.concat(data))));
    }).on('error', reject);
  });
}

const property = (await api('state')).properties.find(p => p.name === 'Lindengasse 14');
assert.ok(property);
const env = { ANNIXE_PROPERTY_ID: String(property.id), ANNIXE_PORT: HOUSEFILE_PORT, ANNIXE_TOKEN_FILE: path };
async function run(options, fn) {
  const client = new Client({ name: 'annixe-test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['mcp/server.mjs'], env: options, stderr: 'pipe'
  });
  let log = '';
  transport.stderr.on('data', data => { log += data; });
  try {
    await client.connect(transport);
    await fn(client);
  } finally {
    await client.close();
    assert.ok(!log.includes(token));
  }
}
function denied(patch) {
  const result = spawnSync(process.execPath, ['mcp/server.mjs'], {
    env: { ...env, ...patch }, encoding: 'utf8', timeout: 4000
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.ok(!result.stderr.includes(token));
}

denied({ ANNIXE_PROPERTY_ID: '1/../2' });
denied({ ANNIXE_PORT: '8080@example.invalid' });
denied({ ANNIXE_DEV: '1' });
symlinkSync(path, path + '.link');
denied({ ANNIXE_TOKEN_FILE: path + '.link' });
chmodSync(path, 0o644);
denied({});
chmodSync(path, 0o600);

await run(env, async client => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ['annixe_accounting', 'annixe_building', 'annixe_finance', 'annixe_forecast']);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.openWorldHint, false);
    assert.equal(tool.inputSchema.additionalProperties, false);
    const result = await client.callTool({ name: tool.name, arguments: {} });
    assert.ok(!result.isError, tool.name);
    const value = result.structuredContent;
    assert.equal(value.version, property.version);
    assert.equal(result.content[0].text, JSON.stringify(value));
    assert.ok(!/example\.test|Lindengasse|A-02|D-01|Lift service|"(?:name|label|reference|unit|id|ledger)"/.test(JSON.stringify(value)));
    assert.ok(!JSON.stringify(result).includes(token));
    if (tool.name === 'annixe_building') {
      assert.equal(value.rented + value.vacant + value.unknown, value.units);
      assert.equal(value.units, 7);
    }
    if (tool.name === 'annixe_finance') {
      assert.equal(value.net_cents, value.received_cents - value.expenses_cents);
    }
    if (tool.name === 'annixe_forecast') {
      assert.equal(value.base.closing_cents, 12 * value.monthly_occupied_cents);
    }
    if (tool.name === 'annixe_accounting') {
      assert.equal(value.result_cents, value.income_cents - value.expense_cents);
    }
  }
  const invalid = await client.callTool({ name: 'annixe_building', arguments: { property_id: '2' } });
  assert.equal(invalid.isError, true);
  chmodSync(path, 0o644);
  const revoked = await client.callTool({ name: 'annixe_building', arguments: {} });
  assert.equal(revoked.isError, true);
  chmodSync(path, 0o600);
});

await run({ ANNIXE_PROPERTY_ID: env.ANNIXE_PROPERTY_ID, ANNIXE_PORT: HOUSEFILE_PORT, ANNIXE_DEV: '1', HF_FIXTURES },
  async client => {
    const result = await client.callTool({ name: 'annixe_building', arguments: {} });
    assert.equal(result.structuredContent.version, property.version);
  });

const observed = [];
const mock = createServer((request, response) => {
  observed.push(request.method + ' ' + request.url);
  response.writeHead(302, { Location: '/elsewhere' });
  response.end();
});
mock.listen(0, '127.0.0.1');
await once(mock, 'listening');
try {
  writeFileSync(path, 'fake.local.token');
  await run({ ...env, ANNIXE_PORT: String(mock.address().port) }, async client => {
    const result = await client.callTool({ name: 'annixe_building', arguments: {} });
    assert.ok(result.isError);
  });
  assert.deepEqual(observed, ['GET /api/' + property.id + '/plan']);
} finally {
  mock.close();
}
console.log('Local MCP checks passed');

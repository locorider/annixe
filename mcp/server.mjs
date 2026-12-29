import { execFileSync } from 'node:child_process';
import { constants, closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { get } from 'node:http';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

function tokenFromFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o7777) !== 0o600 ||
        file.nlink !== 1 || file.size > 8194) throw Error();
    const data = Buffer.alloc(8195);
    const length = readSync(fd, data);
    if (length !== file.size) throw Error();
    return data.toString('utf8', 0, length).trim();
  } finally {
    closeSync(fd);
  }
}

function configuration() {
  const { ANNIXE_PORT: port = '8742', ANNIXE_PROPERTY_ID: id, ANNIXE_DEV: dev, ANNIXE_TOKEN_FILE: path } = process.env;
  if (process.argv.length !== 2 || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 ||
      !/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) throw Error();
  let credential;
  if (dev === '1' && path === undefined) {
    const script = fileURLToPath(new URL('../scripts/dev.sh', import.meta.url));
    const token = execFileSync(script, ['token'], {
      timeout: 5000, maxBuffer: 8194, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    credential = () => token;
  } else if (dev === undefined && path && isAbsolute(path)) {
    credential = () => tokenFromFile(path);
  } else throw Error();
  function bearer() {
    const token = credential();
    if (token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error();
    return 'Bearer ' + token;
  }
  bearer();
  return { port: Number(port), id, bearer };
}

function read(config, resource) {
  return new Promise((resolve, reject) => {
    const request = get({
      hostname: '127.0.0.1', port: config.port, path: '/api/' + config.id + '/' + resource,
      agent: false, signal: AbortSignal.timeout(10000),
      headers: { 'X-Housefile': '1', Authorization: config.bearer(), Accept: 'application/json' }
    }, async response => {
      try {
        if (response.statusCode !== 200 || !/^application\/json\b/i.test(response.headers['content-type'])) throw Error();
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response) {
          bytes += chunk.length;
          if (bytes > 16 * 1024 * 1024) throw Error();
          chunks.push(chunk);
        }
        resolve(JSON.parse(Buffer.concat(chunks)));
      } catch {
        response.destroy();
        reject(Error());
      }
    });
    request.on('error', reject);
  });
}

const integer = z.int();
const count = integer.nonnegative();
const day = z.string().regex(/^\d{4}-\d\d-\d\d$/);
const period = z.string().regex(/^\d{4}-\d\d$/);
const projection = z.object({
  opening_cents: integer, net_cents: integer, closing_cents: integer,
  lowest_close_cents: integer, first_shortfall: period.nullable()
});
function summarise({ rows }) {
  if (rows.length !== 12) throw Error();
  return {
    opening_cents: rows[0].opening_cents,
    net_cents: rows.reduce((total, row) => total + row.net_cents, 0),
    closing_cents: rows.at(-1).closing_cents,
    lowest_close_cents: Math.min(...rows.map(row => row.closing_cents)),
    first_shortfall: rows.find(row => row.closing_cents < 0)?.month ?? null
  };
}

const server = new McpServer({ name: 'annixe', version: '1.0.0' });
function summary(name, resource, description, fields, extract = data => data) {
  const schema = z.object({ version: count, ...fields });
  server.registerTool('annixe_' + name, {
    description, inputSchema: z.strictObject({}), outputSchema: schema,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  }, async () => {
    try {
      const data = await read(config, resource);
      const result = schema.parse(extract(data));
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch {
      return { isError: true, content: [{ type: 'text', text: 'Summary unavailable. Check the local server, property access and token.' }] };
    }
  });
}

let config;
try {
  config = configuration();
  summary('building', 'plan', 'Count units by confirmed occupancy for the configured property.', {
    today: day, units: count, rented: count, vacant: count, unknown: count
  }, ({ version, today, units }) => {
    const occupancy = { rented: 0, vacant: 0, unknown: 0 };
    for (const { status } of units) {
      if (!Object.hasOwn(occupancy, status)) throw Error();
      occupancy[status]++;
    }
    return { version, today, units: units.length, ...occupancy };
  });
  summary('finance', 'finance', 'Cash flows over the last 365 days and outstanding charges as of today, in CHF cents.', {
    start: day, today: day, received_cents: count, expenses_cents: count, net_cents: integer,
    overdue_cents: count, outstanding_cents: count
  });
  summary('forecast', 'forecast', 'Next 12 months in CHF cents. Base uses current occupied rents only. Saved plans appear in list order without names.', {
    today: day, start: period, end: period, monthly_occupied_cents: count,
    optional_monthly_asking_cents: count, base: projection, plans: z.array(projection).max(30)
  }, ({ version, today, basis, initial, plans }) => ({
    version, today, start: initial.rows[0].month, end: initial.rows.at(-1).month,
    monthly_occupied_cents: basis.rent_cents, optional_monthly_asking_cents: basis.asking_cents,
    base: summarise(initial), plans: plans.map(summarise)
  }));
  summary('accounting', 'accounting', 'Journal balances and results in CHF cents.', {
    income_cents: integer, expense_cents: integer, result_cents: integer,
    balances: z.array(z.object({
      account: z.enum(['1020', '1100', '2000', '3200', '6000']),
      debit_cents: count, credit_cents: count, balance_cents: integer
    }))
  });
  await server.connect(new StdioServerTransport());
} catch {
  console.error('Cannot start Annixe MCP. Check the property ID, loopback port and local credentials.');
  process.exitCode = 1;
}

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { AppError } from '../src/server/errors.js';

const contract = { id: 42, number: '', contract_no: 'Д-42', client_name: 'Клиент', amount: '100.00', paid: null, rest: '100.00' };
let receivedToken = '';
let receivedSearch = '';

const server = http.createServer((req, res) => {
  receivedToken = String(req.headers['x-bp-api-token'] ?? '');
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const action = url.searchParams.get('action');
  const id = url.searchParams.get('id');
  let payload: Record<string, unknown>;
  if (action === 'list') {
    receivedSearch = url.searchParams.get('q') ?? '';
    payload = { result: true, message: '', data: { entity: 'money.contracts', count: 1, items: [contract] } };
  } else if (action === 'get' && id === '42') {
    payload = { result: true, message: '', data: { entity: 'money.contracts', item: contract } };
  } else if (id === 'denied') {
    payload = { result: false, message: 'Нет прав: crm.money', data: null };
  } else {
    payload = { result: false, message: 'notFound', data: null };
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address() as AddressInfo;
process.env.BPLUS_MOCK = 'false';
process.env.BPLUS_API_TOKEN = 'test-token';
process.env.BPLUS_BASE_URL = `http://127.0.0.1:${address.port}/api`;
process.env.BPLUS_CONNECT_TIMEOUT_MS = '1000';
process.env.BPLUS_TIMEOUT_MS = '2000';

const { getContract, searchContracts } = await import('../src/server/bplus.js');

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
});

test('список B+ читается из data.items с токеном в заголовке', async () => {
  const result = await searchContracts('Олеся', 5);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    id: '42',
    number: 'Д-42',
    clientName: 'Клиент',
    amount: '100.00',
    paid: null,
    rest: '100.00',
    statusId: undefined,
    planReady: undefined,
    shipDate: undefined,
  });
  assert.equal(receivedToken, 'test-token');
  assert.equal(receivedSearch, 'Олеся');
});

test('одиночный договор B+ читается из data.item', async () => {
  const result = await getContract('42');
  assert.equal(result.id, '42');
  assert.equal(result.number, 'Д-42');
  assert.equal(result.clientName, 'Клиент');
});

test('notFound из message преобразуется в 404', async () => {
  await assert.rejects(getContract('missing'), (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'CONTRACT_NOT_FOUND');
    return true;
  });
});

test('ошибка прав из message преобразуется в 403', async () => {
  await assert.rejects(getContract('denied'), (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.status, 403);
    assert.equal(error.code, 'BPLUS_ACCESS_DENIED');
    return true;
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';

process.env.BPLUS_MOCK = 'true';
process.env.BPLUS_OPEN_URL_TEMPLATE = 'https://lotos.b-plus.pro/view_line2.php?table=181&line={id}&back_url=41gvwqAf';

const { buildContractOpenUrl, getContract, normalizeContract, searchContracts } = await import('../src/server/bplus.js');

test('normalizeContract поддерживает поля API и их псевдонимы', () => {
  assert.deepEqual(normalizeContract({ contract_id: 42, contract_no: 'Д-42', customer_name: 'Клиент', amount: 100 }), {
    id: '42',
    number: 'Д-42',
    clientName: 'Клиент',
    amount: 100,
    paid: undefined,
    rest: undefined,
    statusId: undefined,
    planReady: undefined,
    shipDate: undefined,
  });
  assert.throws(() => normalizeContract({ number: 'Д-42' }), /некорректные данные/);
});

test('mock-поиск различает внутренние ID при одинаковом номере', async () => {
  const result = await searchContracts('ЛТ-2026/001');
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((contract) => contract.id), ['1001', '1002']);
  assert.equal((await searchContracts('1003'))[0].clientName, 'ООО «Север»');
  assert.equal((await getContract('1001')).id, '1001');
  await assert.rejects(getContract('missing'), /Договор не найден/);
});

test('ссылка на договор формируется только на разрешённом HTTPS-хосте', () => {
  assert.equal(buildContractOpenUrl('1001/а'), 'https://lotos.b-plus.pro/view_line2.php?table=181&line=1001%2F%D0%B0&back_url=41gvwqAf');
});

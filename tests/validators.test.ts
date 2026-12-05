import assert from 'node:assert/strict';
import test from 'node:test';
import { externalId, optionalString, pageLimit, requiredString, uuid } from '../src/server/validators.js';

test('requiredString очищает пробелы и проверяет границы', () => {
  assert.equal(requiredString('  текст  ', 'body', 10), 'текст');
  assert.throws(() => requiredString('   ', 'body', 10), /Некорректное поле body/);
  assert.throws(() => requiredString('12345', 'body', 4), /Некорректное поле body/);
  assert.throws(() => requiredString(null, 'body', 4), /Поле body обязательно/);
});

test('optionalString допускает отсутствующее значение', () => {
  assert.equal(optionalString(undefined, 10), '');
  assert.equal(optionalString('  текст ', 10), 'текст');
  assert.throws(() => optionalString(42, 10));
});

test('uuid принимает только поддерживаемый формат', () => {
  const value = '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f';
  assert.equal(uuid(value), value);
  assert.throws(() => uuid('not-a-uuid'), /Некорректный id/);
  assert.throws(() => uuid('------------------------------------'), /Некорректный id/);
});

test('externalId и pageLimit ограничивают входные данные', () => {
  assert.equal(externalId(' 1001 '), '1001');
  assert.equal(pageLimit(undefined), 50);
  assert.equal(pageLimit('100'), 100);
  for (const value of ['0', '101', '1.5', 'abc']) assert.throws(() => pageLimit(value));
});

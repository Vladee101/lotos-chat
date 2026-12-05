import assert from 'node:assert/strict';
import test from 'node:test';
import { hashSessionToken, parseCookies } from '../src/server/auth.js';

test('parseCookies читает закодированные значения и игнорирует повреждённые фрагменты', () => {
  assert.deepEqual(parseCookies('first=one; lotos_session=abc%2D123; broken=%E0%A4%A; empty='), {
    first: 'one',
    lotos_session: 'abc-123',
    empty: '',
  });
  assert.deepEqual(parseCookies(), {});
});

test('токен сессии хранится в виде детерминированного HMAC', () => {
  const hash = hashSessionToken('secret-token');
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, hashSessionToken('secret-token'));
  assert.notEqual(hash, hashSessionToken('another-token'));
});

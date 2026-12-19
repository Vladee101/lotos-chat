import assert from 'node:assert/strict';
import test from 'node:test';
import { isHolidaySeason } from '../src/client/holidaySeason.js';

test('Новогоднее оформление действует только с 19 декабря 2026 по 14 января 2027 включительно', () => {
  assert.equal(isHolidaySeason(new Date(2026, 11, 18, 23, 59)), false);
  assert.equal(isHolidaySeason(new Date(2026, 11, 19)), true);
  assert.equal(isHolidaySeason(new Date(2027, 0, 1)), true);
  assert.equal(isHolidaySeason(new Date(2027, 0, 14, 23, 59)), true);
  assert.equal(isHolidaySeason(new Date(2027, 0, 15)), false);
  assert.equal(isHolidaySeason(new Date(2027, 11, 31)), false);
});

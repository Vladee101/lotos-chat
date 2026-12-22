import test from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, chatStamp } from '../src/client/chatDates.js';

test('даты чатов учитывают местную полночь и смену года', () => {
  const today = new Date(2026, 11, 22, 0, 1);
  const previous = new Date(2026, 11, 21, 23, 59).toISOString();
  assert.equal(dayLabel(today.toISOString(), today), 'Сегодня');
  assert.equal(dayLabel(previous, today), '21 декабря');
  assert.match(dayLabel(previous, new Date(2027, 0, 1)), /21 декабря 2026/);
  assert.equal(chatStamp(previous, today), '21.12.26');
  assert.equal(chatStamp(today.toISOString(), today), '00:01');
});

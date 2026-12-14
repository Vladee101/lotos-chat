import assert from 'node:assert/strict';
import test from 'node:test';
import { messageCursor, messageSearchTerms, serializeConversation, serializeMessage } from '../src/server/conversations.js';

test('serializeConversation сохраняет снимок договора и последнее сообщение', () => {
  const createdAt = new Date('2026-12-05T10:00:00.000Z');
  const result = serializeConversation({
    id: '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f',
    type: 'contract',
    access_type: 'all_employees',
    title: 'Договор Д-1',
    created_at: createdAt,
    archived_at: null,
    last_activity_at: createdAt,
    unread_count: '3',
    last_message_id: '5b18b566-27c4-4c58-97ca-6c652f16a631',
    last_message_body: 'Текст',
    last_message_author: 'Сотрудник',
    last_message_created_at: createdAt,
    external_contract_id: '1001',
    source: 'bplus',
    contract_number: 'Д-1',
    client_name_snapshot: 'Клиент',
  });
  assert.equal(result.created_at, createdAt.toISOString());
  assert.equal(result.unread_count, 3);
  assert.deepEqual(result.contract, { source: 'bplus', external_id: '1001', number: 'Д-1', client_name: 'Клиент' });
  assert.equal((result.last_message as Record<string, unknown>).body, 'Текст');
});

test('serializeMessage возвращает автора и вложение договора', () => {
  const result = serializeMessage({
    id: '5b18b566-27c4-4c58-97ca-6c652f16a631',
    conversation_id: '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f',
    body: '',
    client_message_id: 'client-1',
    created_at: '2026-12-05T10:00:00.000Z',
    author_id: 'a1d5a7f5-19b0-403d-a0a9-28d98eb109a7',
    author_name: 'Сотрудник',
    source: 'bplus',
    entity_type: 'contract',
    external_entity_id: '1001',
    display_number: 'Д-1',
    display_title: 'Клиент',
  });
  assert.equal(result.body, '');
  assert.deepEqual(result.author, { id: 'a1d5a7f5-19b0-403d-a0a9-28d98eb109a7', display_name: 'Сотрудник' });
  assert.equal((result.entity as Record<string, unknown>).external_id, '1001');
  assert.equal(messageCursor(result), '2026-12-05T10:00:00.000Z|5b18b566-27c4-4c58-97ca-6c652f16a631');
});

test('serializeMessage возвращает отметку редактирования', () => {
  const editedAt = new Date('2026-12-05T10:05:00.000Z');
  const result = serializeMessage({
    id: '5b18b566-27c4-4c58-97ca-6c652f16a631',
    conversation_id: '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f',
    body: 'Изменённый текст',
    client_message_id: 'client-edited',
    created_at: '2026-12-05T10:00:00.000Z',
    edited_at: editedAt,
    deleted_at: null,
    author_id: 'a1d5a7f5-19b0-403d-a0a9-28d98eb109a7',
    author_name: 'Сотрудник',
  });
  assert.equal(result.body, 'Изменённый текст');
  assert.equal(result.edited_at, editedAt.toISOString());
  assert.equal(result.deleted_at, null);
});

test('serializeMessage скрывает содержимое удалённого сообщения и сохраняет техническую запись', () => {
  const deletedAt = new Date('2026-12-05T10:10:00.000Z');
  const result = serializeMessage({
    id: '5b18b566-27c4-4c58-97ca-6c652f16a631',
    conversation_id: '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f',
    body: 'Исходный текст',
    client_message_id: 'client-deleted',
    created_at: '2026-12-05T10:00:00.000Z',
    edited_at: null,
    deleted_at: deletedAt,
    author_id: 'a1d5a7f5-19b0-403d-a0a9-28d98eb109a7',
    author_name: 'Сотрудник',
    source: 'bplus',
    entity_type: 'contract',
    external_entity_id: '1001',
    display_number: 'Д-1',
    display_title: 'Клиент',
  });
  assert.equal(result.id, '5b18b566-27c4-4c58-97ca-6c652f16a631');
  assert.equal(result.body, '');
  assert.equal(result.deleted_at, deletedAt.toISOString());
  assert.equal(result.entity, null);
});

test('поиск сообщений разбивает запрос на слова и валидирует длину', () => {
  assert.deepEqual(messageSearchTerms('  Первый   второй\nтретий  '), ['Первый', 'второй', 'третий']);
  assert.throws(() => messageSearchTerms('   '), /Некорректное поле q/);
  assert.throws(() => messageSearchTerms('x'.repeat(201)), /Некорректное поле q/);
  assert.throws(() => messageSearchTerms(undefined), /Поле q обязательно/);
});

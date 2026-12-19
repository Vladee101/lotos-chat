import assert from 'node:assert/strict';
import test from 'node:test';
import type { Conversation, Message } from '../src/client/api.js';
import {
  MAX_SEEN_MESSAGE_IDS,
  applyReadMarker,
  clearUnchangedDraft,
  mergeMessages,
  searchChats,
  rememberMessageId,
  type ComposerDraft,
} from '../src/client/components/chatState.js';

function message(id: string, createdAt: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    conversation_id: 'conversation-a',
    body: `Сообщение ${id}`,
    client_message_id: `client-${id}`,
    created_at: createdAt,
    edited_at: null,
    deleted_at: null,
    author: { id: 'author-a', display_name: 'Сотрудник' },
    reply_to: null,
    mentions: [],
    entity: null,
    ...overrides,
  };
}

test('история не перезаписывает сообщение, уже полученное через WebSocket', () => {
  const history = [message('old', '2026-12-16T10:00:00.000Z')];
  const realtime = message('new', '2026-12-16T10:01:00.000Z');
  const result = mergeMessages([realtime], history);
  assert.deepEqual(result.map((item) => item.id), ['old', 'new']);
});

test('запоздалый снимок истории не отменяет свежее редактирование', () => {
  const stale = message('same', '2026-12-16T10:00:00.000Z', { body: 'Исходный текст' });
  const edited = { ...stale, body: 'Изменённый текст', edited_at: '2026-12-16T10:02:00.000Z' };
  assert.equal(mergeMessages([edited], [stale])[0].body, 'Изменённый текст');
  assert.equal(mergeMessages([stale], [edited])[0].body, 'Изменённый текст');
});

test('realtime-событие без сводки не стирает уже загруженные отметки прочтения', () => {
  const initial = message('same', '2026-12-16T10:00:00.000Z', {
    read_receipts: { reader_ids: ['reader-a'], expected_count: 1 },
  });
  const updated = message('same', '2026-12-16T10:00:00.000Z', { body: 'Изменённый текст', edited_at: '2026-12-16T10:03:00.000Z' });
  assert.deepEqual(mergeMessages([initial], [updated])[0].read_receipts, initial.read_receipts);
});

test('маркер прочтения обновляет только сообщения своего чата не новее отметки', () => {
  const first = message('first', '2026-12-16T10:00:00.000Z', {
    read_receipts: { reader_ids: [], expected_count: 1 },
  });
  const second = message('second', '2026-12-16T10:02:00.000Z', {
    read_receipts: { reader_ids: [], expected_count: 1 },
  });
  const other = message('other', '2026-12-16T10:00:00.000Z', {
    conversation_id: 'conversation-b',
    read_receipts: { reader_ids: [], expected_count: 1 },
  });
  const result = applyReadMarker([first, second, other], 'conversation-a', 'reader-a', 'middle', '2026-12-16T10:01:00.000Z');
  assert.deepEqual(result[0].read_receipts?.reader_ids, ['reader-a']);
  assert.deepEqual(result[1].read_receipts?.reader_ids, []);
  assert.deepEqual(result[2].read_receipts?.reader_ids, []);
  const repeated = applyReadMarker(result, 'conversation-a', 'reader-a', 'latest', '2026-12-16T10:03:00.000Z');
  assert.deepEqual(repeated[0].read_receipts?.reader_ids, ['reader-a']);
  assert.deepEqual(repeated[1].read_receipts?.reader_ids, ['reader-a']);
});

test('кеш увиденных ID ограничен и сохраняет недавно использованные записи', () => {
  const seen = new Set<string>();
  for (let index = 0; index < MAX_SEEN_MESSAGE_IDS; index += 1) rememberMessageId(seen, `id-${index}`);
  rememberMessageId(seen, 'id-0');
  rememberMessageId(seen, 'latest');
  assert.equal(seen.size, MAX_SEEN_MESSAGE_IDS);
  assert.equal(seen.has('id-0'), true);
  assert.equal(seen.has('id-1'), false);
  assert.equal(seen.has('latest'), true);
});

test('завершение отправки очищает только неизменённый черновик своего чата', () => {
  const drafts = new Map<string, ComposerDraft>([
    ['conversation-a', { body: 'Отправленный текст', mentions: [], revision: 10 }],
    ['conversation-b', { body: 'Черновик другого чата', mentions: [], revision: 20 }],
  ]);
  assert.equal(clearUnchangedDraft(drafts, 'conversation-a', 11), false);
  assert.equal(drafts.get('conversation-a')?.body, 'Отправленный текст');
  assert.equal(clearUnchangedDraft(drafts, 'conversation-a', 10), true);
  assert.equal(drafts.has('conversation-a'), false);
  assert.equal(drafts.get('conversation-b')?.body, 'Черновик другого чата');
});

test('запоздавшая история не отменяет реакцию, редактирование сохраняется', () => {
  const current = message('1', '2026-01-01', {
    reactions: [{ user_id: 'u', display_name: 'Иван', emoji: '👍' }], reaction_version: 2,
  });
  const edited = message('1', '2026-01-01', {
    body: 'Обновлено', edited_at: '2026-01-02', reactions: [], reaction_version: 1,
  });
  for (const [first, second] of [[current, edited], [edited, current]]) {
    const [merged] = mergeMessages([first], [second]);
    assert.equal(merged.body, edited.body);
    assert.deepEqual(merged.reactions, current.reactions);
  }
});

test('поиск чатов по названию, участнику, клиенту и номеру договора', () => {
  const chats = [
    { title: 'Общий чат' },
    { title: 'Закупки', participant_names: ['Пётр Иванов'] },
    { title: 'Договор', contract: { number: 'РЦ-106', client_name: 'ООО Лотос' }, participant_names: ['Иванов'] },
  ] as Conversation[];
  assert.deepEqual(searchChats(chats, '  ').map(r => r.conversation), chats);
  assert.equal(searchChats(chats, ' ЗАКУП ')[0].conversation, chats[1]);
  assert.equal(searchChats(chats, 'петр')[0].hint, 'Пётр Иванов');
  assert.equal(searchChats(chats, 'иван').length, 2);
  assert.equal(searchChats(chats, 'лотос  рц‑106 иван')[0].conversation, chats[2]);
  assert.equal(searchChats(chats, 'общий лотос').length, 0);
});

import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';

const baseUrl = new URL(process.env.LOAD_TEST_BASE_URL ?? 'http://127.0.0.1:3000');
const connections = Number(process.env.LOAD_TEST_CONNECTIONS ?? 116);
const senders = Number(process.env.LOAD_TEST_SENDERS ?? 116);
const externalId = process.env.LOAD_TEST_CONTRACT_ID ?? '1003';
const timeoutMs = Number(process.env.LOAD_TEST_TIMEOUT_MS ?? 60_000);
const login = process.env.LOAD_TEST_LOGIN;
const password = process.env.LOAD_TEST_PASSWORD;

if (!['127.0.0.1', 'localhost', '::1'].includes(baseUrl.hostname) && process.env.LOAD_TEST_ALLOW_REMOTE !== 'true') {
  throw new Error('Нагрузочный тест разрешён только против локального окружения');
}
if (!login || !password) throw new Error('Задайте LOAD_TEST_LOGIN и LOAD_TEST_PASSWORD');
if (!Number.isInteger(connections) || connections < 1 || connections > 500) throw new Error('Некорректное число подключений');
if (!Number.isInteger(senders) || senders < 1 || senders > 500) throw new Error('Некорректное число отправителей');
if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) throw new Error('Некорректный тайм-аут');

let cookie = '';
let csrfToken = '';

async function api(path, options = {}) {
  const response = await fetch(`${baseUrl.origin}/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${path}: HTTP ${response.status} ${JSON.stringify(payload)}`);
  if (path === '/auth/login') {
    const setCookie = response.headers.get('set-cookie');
    if (!setCookie || !payload?.csrf_token) throw new Error('Сервер не вернул сессию и CSRF-токен');
    cookie = setCookie.split(';')[0];
    csrfToken = payload.csrf_token;
  }
  return payload;
}

async function waitUntil(predicate, description) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Тайм-аут: ${description}`);
    await sleep(25);
  }
}

const sockets = [];
const receptions = [];
const socketErrors = [];
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

try {
  await api('/auth/login', { method: 'POST', body: { login, password } });
  const general = await api('/conversations/general');
  const conversationId = general.conversation.id;
  const wsUrl = `${baseUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${baseUrl.host}/api/v1/realtime`;

  const connectStarted = Date.now();
  await Promise.all(Array.from({ length: connections }, async (_, index) => {
    const socket = new WebSocket(wsUrl, {
      headers: { Cookie: cookie, Origin: baseUrl.origin },
      handshakeTimeout: timeoutMs,
    });
    sockets[index] = socket;
    receptions[index] = new Map();
    socket.on('error', (error) => socketErrors.push(`socket ${index}: ${error.message}`));
    socket.on('message', (data) => {
      try {
        const frame = JSON.parse(data.toString());
        if (frame.event !== 'message.created' || frame.conversation_id !== conversationId) return;
        const id = frame.message.id;
        receptions[index].set(id, (receptions[index].get(id) ?? 0) + 1);
      } catch (error) {
        socketErrors.push(`socket ${index}: ${error.message}`);
      }
    });
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
  }));
  const connectMs = Date.now() - connectStarted;
  console.log(`Открыто WebSocket-подключений: ${connections}`);

  const contractStarted = Date.now();
  const contractResponses = await Promise.all(Array.from({ length: connections }, () => api(
    `/integrations/bplus/contracts/${encodeURIComponent(externalId)}/chat`,
    { method: 'POST' },
  )));
  const contractChatIds = new Set(contractResponses.map((response) => response.conversation_id));
  if (contractChatIds.size !== 1) throw new Error('Параллельные запросы создали разные чаты договора');
  const contractMs = Date.now() - contractStarted;
  console.log(`Одновременных открытий одного договора: ${connections}; conversation_id совпадает`);

  const sendStarted = Date.now();
  const sent = await Promise.all(Array.from({ length: senders }, (_, index) => api(`/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: {
      body: `Нагрузочная проверка ${runId}, сообщение ${index + 1}`,
      client_message_id: `load-${runId}-${index}`,
    },
  })));
  const sentIds = sent.map((response) => response.message.id);
  const expectedIds = new Set(sentIds);
  if (expectedIds.size !== senders) throw new Error('Сервер вернул дубликаты идентификаторов сообщений');

  await waitUntil(
    () => receptions.every((received) => received.size === senders && sentIds.every((id) => received.get(id) === 1)),
    'доставка всех сообщений каждому подключению',
  );
  const deliveryMs = Date.now() - sendStarted;
  const receivedCounts = receptions.map((received) => Array.from(received.values()).reduce((sum, count) => sum + count, 0));
  const unexpectedIds = receptions.flatMap((received) => Array.from(received.keys()).filter((id) => !expectedIds.has(id)));
  const duplicateEvents = receptions.reduce((sum, received) => sum + Array.from(received.values()).filter((count) => count > 1).length, 0);
  if (unexpectedIds.length || duplicateEvents || socketErrors.length) {
    throw new Error(`Ошибки доставки: unexpected=${unexpectedIds.length}, duplicates=${duplicateEvents}, socketErrors=${socketErrors.join('; ')}`);
  }

  console.log(JSON.stringify({
    status: 'ok',
    connections,
    parallel_messages: senders,
    parallel_contract_requests: connections,
    expected_events: connections * senders,
    received_events: receivedCounts.reduce((sum, count) => sum + count, 0),
    min_unique_messages_per_connection: Math.min(...receptions.map((received) => received.size)),
    max_unique_messages_per_connection: Math.max(...receptions.map((received) => received.size)),
    duplicate_events: duplicateEvents,
    socket_errors: socketErrors.length,
    connect_ms: connectMs,
    contract_ms: contractMs,
    send_and_delivery_ms: deliveryMs,
  }, null, 2));
} finally {
  await Promise.all(sockets.map((socket) => new Promise((resolve) => {
    if (!socket || socket.readyState === WebSocket.CLOSED) return resolve();
    socket.once('close', resolve);
    socket.close();
  })));
}

import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { canAccessConversationId } from './access.js';
import { parseCookies, resolveSession, sessionCookie } from './auth.js';
import { config } from './config.js';
import { pool } from './db/index.js';

interface ClientSocket extends WebSocket {
  userId?: string;
  sessionId?: string;
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

export async function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', config.appOrigin);
    if (url.pathname !== '/api/v1/realtime') {
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    if (origin && new URL(origin).origin !== new URL(config.appOrigin).origin) throw new Error('Invalid origin');
    const resolved = await resolveSession(parseCookies(req.headers.cookie)[sessionCookie]);
    if (!resolved) throw new Error('Unauthorized');
    wss.handleUpgrade(req, socket, head, (ws: ClientSocket) => {
      ws.userId = resolved.user.id;
      ws.sessionId = resolved.session.id;
      wss.emit('connection', ws, req);
    });
  } catch {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
  }
}

wss.on('connection', (ws: ClientSocket) => {
  ws.on('error', () => ws.terminate());
});

type ConversationPayload = Record<string, unknown>
  | ((userId: string) => Record<string, unknown> | Promise<Record<string, unknown>>);

export async function broadcastConversation(
  event: string,
  conversationId: string,
  payload: ConversationPayload,
): Promise<void> {
  await Promise.all(Array.from(wss.clients).map(async (client: ClientSocket) => {
    if (client.readyState !== WebSocket.OPEN || !client.userId) return;
    if (!await canAccessConversationId(pool, client.userId, conversationId)) return;
    const data = typeof payload === 'function' ? await payload(client.userId) : payload;
    client.send(JSON.stringify({ event, conversation_id: conversationId, ...data }));
  }));
}

export function broadcastUser(event: string, userId: string, payload: Record<string, unknown> = {}): void {
  const message = JSON.stringify({ event, user_id: userId, ...payload });
  for (const client of wss.clients as Set<ClientSocket>) {
    if (client.userId !== userId) continue;
    if (event === 'user.deactivated') client.close(1008, 'User deactivated');
    else if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

export function closeRealtimeSession(sessionId: string): void {
  for (const client of wss.clients as Set<ClientSocket>) {
    if (client.sessionId === sessionId) client.close(1008, 'Session closed');
  }
}

export function closeOtherRealtimeSessions(userId: string, currentSessionId: string): void {
  for (const client of wss.clients as Set<ClientSocket>) {
    if (client.userId === userId && client.sessionId !== currentSessionId) client.close(1008, 'Session revoked');
  }
}

export async function closeRealtime(): Promise<void> {
  for (const client of wss.clients) client.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
}

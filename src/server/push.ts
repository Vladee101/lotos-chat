import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as webpush from 'web-push';
import { requireAuth, requireCsrf } from './auth.js';
import { asyncRoute } from './http.js';
import { pool, type DbClient } from './db/index.js';
import { AppError, errors } from './errors.js';
import { config } from './config.js';

const publicKey = process.env.VAPID_PUBLIC_KEY;
const privateKey = process.env.VAPID_PRIVATE_KEY;
const enabled = Boolean(publicKey && privateKey);
if (publicKey && privateKey) webpush.setVapidDetails(process.env.VAPID_SUBJECT || config.appOrigin, publicKey, privateKey);

export function validEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && url.pathname.length > 1
      && ['fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com'].includes(url.hostname);
  } catch { return false; }
}

type Device = { id: string; endpoint: string; auth: string; p256dh: string };
async function deliver(device: Device, body: string, conversationId?: string, messageId?: string, unreadCount?: number) {
  try {
    await webpush.sendNotification({ endpoint: device.endpoint, keys: { auth: device.auth, p256dh: device.p256dh } },
      JSON.stringify({ body, conversationId, messageId, unreadCount }), { TTL: 600, timeout: 8000 });
    return true;
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) {
      await pool.query('DELETE FROM push_devices WHERE id=$1', [device.id]);
      throw errors.conflict('Подписка устарела. Включите уведомления заново.');
    }
    return false;
  }
}

export const pushRouter = Router();
pushRouter.use(requireAuth);
pushRouter.get('/', asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT endpoint FROM push_devices WHERE session_id=$1', [req.session!.id]);
  res.set('Cache-Control', 'no-store').json({ publicKey: enabled ? publicKey : null, endpoint: rows[0]?.endpoint });
}));
pushRouter.use(requireCsrf);
pushRouter.put('/', asyncRoute(async (req, res) => {
  const { endpoint, keys } = req.body ?? {};
  if (!enabled) throw errors.conflict('Уведомления не настроены на сервере');
  if (!validEndpoint(endpoint) || !/^B[\w-]{86}$/.test(keys?.p256dh ?? '') || !/^[\w-]{22}$/.test(keys?.auth ?? '')) {
    throw errors.validation('Не удалось проверить подписку. Используйте Chrome, Safari или Firefox.');
  }
  await pool.query(`INSERT INTO push_devices(session_id,endpoint,p256dh,auth) VALUES ($1,$2,$3,$4)
    ON CONFLICT(session_id) DO UPDATE SET endpoint=excluded.endpoint,p256dh=excluded.p256dh,auth=excluded.auth`,
    [req.session!.id, endpoint, keys.p256dh, keys.auth]);
  res.json({ ok: true });
}));
pushRouter.delete('/', asyncRoute(async (req, res) => {
  await pool.query('DELETE FROM push_devices WHERE session_id=$1', [req.session!.id]);
  res.json({ ok: true });
}));
pushRouter.post('/test', rateLimit({ windowMs: 60000, limit: 5 }), asyncRoute(async (req, res) => {
  const { rows } = await pool.query<Device>('SELECT * FROM push_devices WHERE session_id=$1', [req.session!.id]);
  if (!enabled || !rows.length) throw errors.conflict('Сначала включите уведомления');
  if (!await deliver(rows[0], 'Проверка уведомлений на этом устройстве')) {
    throw new AppError(502, 'PUSH_FAILED', 'Служба уведомлений не подтвердила отправку');
  }
  res.json({ ok: true });
}));

export async function queuePush(db: DbClient, chat: string, sender: string, message: string | null, invitees: string[] = []) {
  if (!enabled) return;
  await db.query(`INSERT INTO push_jobs(device_id,conversation_id,message_id)
    SELECT d.id,c.id,$3 FROM push_devices d JOIN sessions s ON s.id=d.session_id
    JOIN conversations c ON c.id=$1 LEFT JOIN messages m ON m.id=$3
    WHERE s.user_id<>$2 AND s.expires_at>now() AND
      (($3 IS NULL AND s.user_id=ANY($4::uuid[])) OR ($3 IS NOT NULL AND (
        EXISTS(SELECT FROM conversation_participants p WHERE p.conversation_id=c.id AND p.user_id=s.user_id)
        OR (c.type='general' AND (EXISTS(SELECT FROM message_mentions x WHERE x.message_id=m.id AND x.user_id=s.user_id)
          OR EXISTS(SELECT FROM messages r WHERE r.id=m.reply_to_message_id AND r.author_id=s.user_id))))))`,
    [chat, sender, message, invitees]);
}

export async function runPushBatch() {
  const { rows } = await pool.query(`WITH batch AS (
    SELECT id FROM push_jobs WHERE due_at<=now() ORDER BY due_at LIMIT 10 FOR UPDATE SKIP LOCKED
  ) UPDATE push_jobs j SET due_at=now()+interval '1 minute', attempts=attempts+1
    FROM batch WHERE j.id=batch.id RETURNING j.id,j.attempts`);
  await Promise.all(rows.map(async job => {
    const { rows: [device] } = await pool.query(`SELECT d.*,j.conversation_id,j.message_id,
      EXISTS(SELECT FROM message_mentions x WHERE x.message_id=m.id AND x.user_id=u.id) AS mentioned,
      r.author_id=u.id AS reply,
      (SELECT count(*)::integer FROM conversations chat
       JOIN messages msg ON msg.conversation_id=chat.id
       LEFT JOIN conversation_reads marker ON marker.conversation_id=chat.id AND marker.user_id=u.id
       LEFT JOIN messages last_seen ON last_seen.id=marker.last_read_message_id
       WHERE msg.deleted_at IS NULL AND msg.author_id<>u.id
         AND (chat.access_type='all_employees' OR u.role='admin' OR EXISTS(
           SELECT FROM conversation_participants member WHERE member.conversation_id=chat.id AND member.user_id=u.id))
         AND (last_seen.id IS NULL OR (msg.created_at,msg.id)>(last_seen.created_at,last_seen.id))) AS unread_count
      FROM push_jobs j JOIN push_devices d ON d.id=j.device_id JOIN sessions s ON s.id=d.session_id
      JOIN users u ON u.id=s.user_id JOIN conversations c ON c.id=j.conversation_id
      LEFT JOIN messages m ON m.id=j.message_id LEFT JOIN messages r ON r.id=m.reply_to_message_id
      LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=u.id
      LEFT JOIN messages seen ON seen.id=cr.last_read_message_id
      WHERE j.id=$1 AND j.expires_at>now() AND s.expires_at>now() AND u.is_active AND c.archived_at IS NULL
      AND (c.type='general' OR EXISTS(SELECT FROM conversation_participants p WHERE p.conversation_id=c.id AND p.user_id=u.id))
      AND (j.message_id IS NULL OR (m.deleted_at IS NULL AND
        (seen.id IS NULL OR (seen.created_at,seen.id)<(m.created_at,m.id))))
      AND (c.type<>'general' OR r.author_id=u.id OR EXISTS(SELECT FROM message_mentions x WHERE x.message_id=m.id AND x.user_id=u.id))`, [job.id]);
    if (device) {
      const body = !device.message_id ? 'Вас пригласили в чат' : device.mentioned ? 'Вас упомянули в чате'
        : device.reply ? 'Вам ответили в чате' : 'Новое сообщение';
      const sent = await deliver(device, body, device.conversation_id, device.message_id, device.unread_count).catch(() => false);
      if (!sent && job.attempts < 3) return;
    }
    await pool.query('DELETE FROM push_jobs WHERE id=$1', [job.id]);
  }));
}

export function startPushWorker() {
  if (!enabled) return;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await runPushBatch(); } catch { console.error('Ошибка обработки очереди Web Push'); }
    finally { busy = false; }
  }, 1000).unref();
}

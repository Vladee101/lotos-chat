import type { Request } from 'express';
import { pool } from './db/index.js';

export async function audit(
  req: Request,
  action: string,
  targetType: string,
  targetId: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await pool.query(
    `INSERT INTO admin_audit_log
       (actor_id, action, target_type, target_id, metadata, correlation_id, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [req.user?.id ?? null, action, targetType, targetId, metadata, req.correlationId, req.ip],
  );
}

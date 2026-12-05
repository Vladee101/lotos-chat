import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireAuth, requireCsrf } from '../auth.js';
import { buildContractOpenUrl, searchContracts } from '../bplus.js';
import { findOrCreateContractChat } from '../conversations.js';
import { AppError } from '../errors.js';
import { asyncRoute } from '../http.js';
import { externalId } from '../validators.js';

export const integrationsRouter = Router();
integrationsRouter.use(requireAuth);

const searchLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, _res, _next, options) => {
    throw new AppError(options.statusCode, 'RATE_LIMITED', 'Слишком много запросов поиска. Повторите позже');
  },
});

integrationsRouter.get('/contracts', searchLimiter, asyncRoute(async (req, res) => {
  if (typeof req.query.q !== 'string' || !req.query.q.trim() || req.query.q.trim().length > 200) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Введите запрос длиной до 200 символов');
  }
  const limit = req.query.limit === undefined ? 10 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Некорректный limit');
  }
  const contracts = await searchContracts(req.query.q.trim(), limit);
  res.json({ contracts, cached: false, received_at: new Date().toISOString() });
}));

integrationsRouter.post('/contracts/:externalId/chat', requireCsrf, asyncRoute(async (req, res) => {
  const id = externalId(req.params.externalId);
  const conversation = await findOrCreateContractChat(req.user!, id);
  res.json({ conversation_id: conversation.id, conversation });
}));

integrationsRouter.get('/contracts/:externalId/open-url', asyncRoute(async (req, res) => {
  const id = externalId(req.params.externalId);
  res.json({ url: buildContractOpenUrl(id) });
}));

import { Router } from 'express';
import { requireAuth, requireCsrf } from '../auth.js';
import {
  addParticipant,
  removeParticipant,
  createClosedChat,
  renameClosedChat,
  createMessage,
  deleteMessage,
  editMessage,
  getConversation,
  getGeneralConversation,
  getHistory,
  listConversations,
  listMessageReaders,
  listParticipants,
  markConversationRead,
  searchMessages,
  serializeConversation,
  setReaction,
} from '../conversations.js';
import { asyncRoute } from '../http.js';
import { pageLimit, uuid } from '../validators.js';

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth);
conversationsRouter.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  return requireCsrf(req, res, next);
});

conversationsRouter.get('/', asyncRoute(async (req, res) => {
  res.json({ conversations: await listConversations(req.user!) });
}));

conversationsRouter.post('/', asyncRoute(async (req, res) => {
  const { conversation, created } = await createClosedChat(req.user!, {
    participantIds: req.body?.participant_ids === undefined ? [req.body?.participant_id] : req.body.participant_ids,
    title: req.body?.title,
  });
  res.status(created ? 201 : 200).json({ conversation });
}));

conversationsRouter.patch('/:id/title', asyncRoute(async (req, res) => {
  const conversation = await renameClosedChat(req.user!, uuid(req.params.id, 'conversation_id'), req.body?.title);
  res.json({ conversation });
}));

conversationsRouter.get('/general', asyncRoute(async (req, res) => {
  res.json({ conversation: serializeConversation(await getGeneralConversation(req.user!)) });
}));

conversationsRouter.get('/:id', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  res.json({ conversation: serializeConversation(await getConversation(req.user!, id)) });
}));

conversationsRouter.get('/:id/participants', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  res.json({ participants: await listParticipants(req.user!, id) });
}));

conversationsRouter.delete('/:id/participants/:userId', asyncRoute(async (req, res) => {
  res.json(await removeParticipant(req.user!, uuid(req.params.id, 'conversation_id'),
    uuid(req.params.userId, 'user_id').toLowerCase(), req.body?.successor_id));
}));

conversationsRouter.post('/:id/participants', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  const result = await addParticipant(req.user!, id, req.body?.user_ids === undefined ? [req.body?.user_id] : req.body.user_ids);
  res.status(201).json(result);
}));

conversationsRouter.get('/:id/messages/search', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  res.json(await searchMessages(req.user!, id, req.query.q, req.query.before, pageLimit(req.query.limit)));
}));

conversationsRouter.put('/:id/messages/:messageId/reaction', asyncRoute(async (req, res) => {
  res.json(await setReaction(req.user!, uuid(req.params.id, 'conversation_id'),
    uuid(req.params.messageId, 'message_id'), req.body?.emoji));
}));

conversationsRouter.get('/:id/messages/:messageId/readers', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  const messageId = uuid(req.params.messageId, 'message_id');
  res.json(await listMessageReaders(req.user!, id, messageId));
}));

conversationsRouter.get('/:id/messages', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  res.json(await getHistory(req.user!, id, req.query.before, req.query.after, pageLimit(req.query.limit), req.query.around));
}));

conversationsRouter.post('/:id/read', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  const messageId = uuid(req.body?.message_id, 'message_id');
  const conversation = await markConversationRead(req.user!, id, messageId);
  res.json({ conversation: serializeConversation(conversation) });
}));

conversationsRouter.post('/:id/messages', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  const entity = req.body?.entity && typeof req.body.entity === 'object'
    ? { externalId: req.body.entity.external_id ?? req.body.entity.externalId }
    : undefined;
  const message = await createMessage(req.user!, id, {
    body: req.body?.body,
    clientMessageId: req.body?.client_message_id,
    entity,
    replyToMessageId: req.body?.reply_to_message_id,
    mentionUserIds: req.body?.mention_user_ids,
  });
  res.status(201).json({ message });
}));

conversationsRouter.patch('/:id/messages/:messageId', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  const messageId = uuid(req.params.messageId, 'message_id');
  const result = await editMessage(req.user!, id, messageId, req.body?.body, req.body?.mention_user_ids);
  res.json(result);
}));

conversationsRouter.delete('/:id/messages/:messageId', asyncRoute(async (req, res) => {
  const id = uuid(req.params.id, 'conversation_id');
  const messageId = uuid(req.params.messageId, 'message_id');
  const result = await deleteMessage(req.user!, id, messageId);
  res.json(result);
}));

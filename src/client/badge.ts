import type { Conversation } from './api';

let version = 0;
export function syncBadge(chats: Conversation[]) {
  const current = ++version;
  const total = chats.reduce((sum, chat) => sum + chat.unread_count, 0);
  if (navigator.setAppBadge) {
    void (total ? navigator.setAppBadge(total) : navigator.clearAppBadge()).catch(() => undefined);
  }
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.getRegistration().then(async registration => {
    if (!registration?.getNotifications) return;
    const notifications = await registration.getNotifications();
    if (current !== version) return;
    const counts = new Map(chats.map(chat => [chat.id, chat.unread_count]));
    for (const notification of notifications) {
      const id = notification.data?.id;
      if (!chats.length || (id && !counts.has(id)) || (notification.data?.messageId && !counts.get(id))) {
        notification.close();
      }
    }
  }).catch(() => undefined);
}

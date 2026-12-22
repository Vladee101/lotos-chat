const dayMonth = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const fullDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function dayLabel(timestamp: string, today: Date) {
  const date = new Date(timestamp);
  if (date.toDateString() === today.toDateString()) return 'Сегодня';
  return (date.getFullYear() === today.getFullYear() ? dayMonth : fullDate).format(date);
}

export function chatStamp(timestamp: string, today: Date) {
  const date = new Date(timestamp);
  return (date.toDateString() === today.toDateString() ? clock : shortDate).format(date);
}

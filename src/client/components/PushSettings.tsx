import { useEffect, useState } from 'react';
import { api } from '../api';
import Modal from './Modal';

export default function PushSettings({ onClose }: { onClose: () => void }) {
  const [key, setKey] = useState('');
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(true);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const install = ios && !matchMedia('(display-mode: standalone)').matches;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  useEffect(() => {
    if (install || !supported) return;
    async function load() {
      const info = await api<{ publicKey: string | null; endpoint?: string }>('/push');
      if (!info.publicKey) throw new Error('Уведомления ещё не настроены на сервере.');
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration?.active) throw new Error('Обновите страницу и откройте настройки повторно.');
      const sub = await registration.pushManager.getSubscription();
      setActive(Boolean(sub && sub.endpoint === info.endpoint && Notification.permission === 'granted'));
      setKey(info.publicKey);
    }
    void load().catch(e => setProblem(e.message)).finally(() => setBusy(false));
  }, [install, supported]);

  async function change(action: 'enable' | 'disable' | 'test') {
    setBusy(true);
    setProblem('');
    setNote('');
    try {
      if (action === 'test') {
        await api('/push/test', { method: 'POST' });
        setNote('Служба приняла тестовое уведомление. Проверьте его на устройстве.');
      } else if (action === 'disable') {
        await api('/push', { method: 'DELETE' });
        setActive(false);
        const registration = await navigator.serviceWorker.ready;
        await (await registration.pushManager.getSubscription())?.unsubscribe();
      } else {
        if (await Notification.requestPermission() !== 'granted') {
          throw new Error('Разрешите уведомления для КамЧАТки в настройках устройства или браузера.');
        }
        const registration = await navigator.serviceWorker.ready;
        const manager = registration.pushManager;
        await (await manager.getSubscription())?.unsubscribe();
        const sub = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        try {
          await api('/push', { method: 'PUT', body: JSON.stringify(sub) });
        } catch (e) {
          await sub.unsubscribe();
          throw e;
        }
        setActive(true);
      }
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Не удалось изменить настройки.');
    } finally { setBusy(false); }
  }

  return <Modal title="Уведомления" onClose={onClose}>
    <div className="modal-body">
      {install ? <p>В Safari нажмите «Поделиться» → «На экран Домой». Откройте КамЧАТку с главного экрана и включите уведомления в профиле.</p>
        : !supported ? <p>На этом устройстве браузер не поддерживает Web Push.</p>
        : <>
          <strong>На этом устройстве · {busy ? 'Подождите…' : active ? 'Включены' : 'Выключены'}</strong>
          <p>Сообщения в закрытых чатах и чатах договоров, приглашения, ответы и упоминания. В общем чате — только ответы и упоминания.</p>
          <p className="field-hint">Текст переписки скрыт. После нового входа включите уведомления повторно.</p>
          {key && <div className="push-actions">
            {active && <button className="button button-secondary" disabled={busy} onClick={() => void change('test')}>Отправить тестовое уведомление</button>}
            <button className="button button-primary" disabled={busy} onClick={() => void change(active ? 'disable' : 'enable')}>{active ? 'Выключить' : 'Включить уведомления'}</button>
          </div>}
          {note && <p role="status">{note}</p>}
          {problem && <p className="alert alert-error" role="alert">{problem}</p>}
        </>}
    </div>
  </Modal>;
}

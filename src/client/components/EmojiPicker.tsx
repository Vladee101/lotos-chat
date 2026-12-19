import { useRef, useState } from 'react';

const groups = {
  'Часто используемые': '👍 👌 🙏 🤝 ✅ ❤️ 🔥 😊 😂 👏 🎉 💪 💯 👀',
  'Эмоции': '😀 😃 😄 😁 😆 😅 🤣 🙂 🙃 😉 😇 🥰 😍 🤩 😘 😋 😜 🤗 🤭 🤫 🤔 🫡 🤨 😐 😑 🙄 😏 😬 😌 😔 😴 😷 🤒 😎 🤓 🥳 😮 😳 🥺 😢 😭 😱 😓 😩 😤 😡 🤯',
  'Жесты': '👋 🤚 ✋ 🖖 👎 ✌️ 🤞 🫶 🤙 👈 👉 👆 👇 ☝️ 🖐️ ✍️ 🤦 🤷 🙌 👐',
  'Работа': '💡 📌 📍 📎 📋 📄 📁 📝 📅 📊 📈 📉 📦 🚚 🏗️ 🛠️ 💻 📱 📞 ✉️ 🔔 ⏰ ⏳ 💰 💳 💼 🏆 🚀',
  'Символы': '✔️ ❌ ❗ ❓ ⚠️ ⛔ 🆗 🆘 🟢 🟡 🔴 🔵 ⭐ ⚡ 💥 💚 💙 💜 🧡 💛 🤍 💔',
  'Отдых': '☀️ 🌙 🌈 ❄️ 🌷 🌹 🌿 🐶 🐱 🐼 ☕ 🍵 🍎 🍕 🍰 🎂 🎁 🎈 🎯 ⚽ 🎵 🏖️ ✈️',
};

export default function EmojiPicker({ disabled, insert, onInserted }: {
  disabled?: boolean;
  insert: (emoji: string) => boolean;
  onInserted: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const [limit, setLimit] = useState(false);

  function show(button: HTMLButtonElement) {
    const dialog = panel.current!;
    setLimit(false);
    dialog.showModal();
    dialog.scrollTop = 0;
    const rect = button.getBoundingClientRect();
    const left = Math.max(0, Math.min(rect.right - dialog.offsetWidth, innerWidth - dialog.offsetWidth));
    const above = rect.top - dialog.offsetHeight - 6;
    const top = above >= 0 ? above : Math.min(rect.bottom + 6, innerHeight - dialog.offsetHeight);
    dialog.style.setProperty('--emoji-left', left + 'px');
    dialog.style.setProperty('--emoji-top', Math.max(0, top) + 'px');
  }

  function choose(emoji: string) {
    if (!insert(emoji)) return setLimit(true);
    panel.current?.close();
    onInserted();
  }

  return <>
    <button type="button" className="emoji-trigger" aria-label="Вставить эмодзи" aria-haspopup="dialog"
      disabled={disabled} onClick={event => show(event.currentTarget)}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" /><path d="M8 14q4 5 8 0M9 9h.1M15 9h.1" />
      </svg>
    </button>
    <dialog ref={panel} className="emoji-panel" aria-label="Эмодзи" onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) event.currentTarget.close();
    }}>
      <header><strong role="status">{limit ? 'Превышен лимит в 4000 символов' : 'Эмодзи'}</strong>
        <button type="button" aria-label="Закрыть" onClick={() => panel.current?.close()}>×</button>
      </header>
      {Object.entries(groups).map(([name, icons]) => <section key={name}>
        <h3>{name}</h3>
        <div className="emoji-grid">{icons.split(' ').map(icon =>
          <button key={icon} type="button" onClick={() => choose(icon)}>{icon}</button>
        )}</div>
      </section>)}
    </dialog>
  </>;
}

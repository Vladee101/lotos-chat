import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { api, type MessageMention, type User } from '../api';
import { flushSync } from 'react-dom';
import EmojiPicker from './EmojiPicker';

interface MentionTextareaProps {
  value: string;
  onChange: (value: string) => void;
  mentions: MessageMention[];
  onMentionsChange: (mentions: MessageMention[]) => void;
  enabled?: boolean;
  availableEmployees?: User[];
  excludeId?: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  autoFocus?: boolean;
  rows?: number;
  placeholder?: string;
  ariaLabel?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}

export default function MentionTextarea({
  value,
  onChange,
  mentions,
  onMentionsChange,
  enabled = true,
  availableEmployees,
  excludeId,
  inputRef,
  disabled,
  autoFocus,
  rows = 1,
  placeholder,
  ariaLabel,
  onKeyDown,
}: MentionTextareaProps) {
  const localRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = inputRef ?? localRef;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tokenStart, setTokenStart] = useState(0);
  const [caret, setCaret] = useState(0);
  const [employees, setEmployees] = useState<User[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    if (availableEmployees) {
      const normalized = query.trim().toLowerCase();
      setEmployees(availableEmployees.filter((employee) => employee.id !== excludeId && employee.is_active !== false
        && (!normalized || employee.display_name.toLowerCase().includes(normalized) || employee.login.toLowerCase().includes(normalized))));
      setActiveIndex(0);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api<{ users: User[] }>(`/users?q=${encodeURIComponent(query)}`)
      .then((result) => {
        if (!cancelled) {
          setEmployees(result.users.filter(employee => employee.id !== excludeId));
          setActiveIndex(0);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить сотрудников');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, query, availableEmployees, excludeId]);

  function update(nextValue: string, nextCaret: number) {
    onChange(nextValue);
    onMentionsChange(mentions.filter((mention) => nextValue.includes(`@${mention.display_name}`)));
    const match = nextValue.slice(0, nextCaret).match(/(?:^|\s)@([^@\n]{0,150})$/u);
    if (!enabled || !match || mentions.some(m => match[1].startsWith(m.display_name + ' '))) {
      setOpen(false);
      return;
    }
    setQuery(match[1]);
    setTokenStart(nextCaret - match[1].length - 1);
    setCaret(nextCaret);
    setOpen(true);
  }

  function selectEmployee(employee: User) {
    const token = `@${employee.display_name}`;
    const nextValue = `${value.slice(0, tokenStart)}${token} ${value.slice(caret)}`;
    if (nextValue.length > 4000) return;
    onChange(nextValue);
    onMentionsChange([
      ...mentions.filter((mention) => mention.user_id !== employee.id && value.includes(`@${mention.display_name}`)),
      { user_id: employee.id, display_name: employee.display_name },
    ]);
    setOpen(false);
    const nextCaret = tokenStart + token.length + 1;
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (open && loading && event.key === 'Enter') { event.preventDefault(); return; }
    if (open && !loading && !error && employees.length) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % employees.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((index) => (index - 1 + employees.length) % employees.length);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        selectEmployee(employees[activeIndex]);
      }
    }
    if (open && event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
    }
    if (!event.defaultPrevented) onKeyDown?.(event);
  }

  function insertEmoji(emoji: string) {
    const field = textareaRef.current;
    if (!field) return false;
    const { selectionStart: start, selectionEnd: end } = field;
    const next = value.slice(0, start) + emoji + value.slice(end);
    if (next.length > field.maxLength) return false;
    const position = start + emoji.length;
    flushSync(() => {
      update(next, position);
      setOpen(false);
    });
    field.setSelectionRange(position, position);
    return true;
  }

  return <div className="mention-input">
    <textarea
      ref={textareaRef}
      value={value}
      disabled={disabled}
      autoFocus={autoFocus}
      rows={rows}
      maxLength={4000}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-autocomplete="list"
      aria-expanded={open}
      aria-controls={open ? 'mention-suggestions' : undefined}
      onChange={(event) => update(event.target.value, event.target.selectionStart)}
      onKeyDown={handleKeyDown}
      onBlur={() => setOpen(false)}
    />
    <EmojiPicker disabled={disabled} insert={insertEmoji} onInserted={() => textareaRef.current?.focus({ preventScroll: true })} />
    {open && <div className="mention-suggestions" id="mention-suggestions" role="listbox" aria-label="Сотрудники">
      {loading && <div className="mention-status">Загружаем сотрудников…</div>}
      {!loading && error && <div className="mention-status">{error}</div>}
      {!loading && !error && employees.length === 0 && <div className="mention-status">Сотрудники не найдены</div>}
      {!loading && !error && employees.map((employee, index) => <button
        type="button"
        role="option"
        aria-selected={index === activeIndex}
        className={index === activeIndex ? 'active' : ''}
        key={employee.id}
        onMouseDown={event => event.preventDefault()}
        onClick={() => selectEmployee(employee)}
      >
        <strong>{employee.display_name}</strong><small>{employee.login}</small>
      </button>)}
    </div>}
  </div>;
}

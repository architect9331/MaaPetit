import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { isHexLike, normalizeHex } from '@/utils/color';

/**
 * A hex colour field that does not fight the user while they type.
 *
 * Two rules keep typing intact:
 *
 * 1. While typing, only a complete six-digit value is committed. `normalizeHex` also
 *    accepts the three-digit shorthand, so committing on every keystroke meant typing
 *    `#4F4` immediately expanded to `#44FF44` and rewrote the field under the cursor.
 * 2. The external value is only pulled back in when it differs from what this field last
 *    sent. Otherwise the parent's echo of our own commit would reset the caret.
 */
export function HexColorTextInput({
  value,
  onCommit,
  className,
  placeholder = '#4F46E5',
}: {
  value: string;
  onCommit: (normalized: string) => void;
  className?: string;
  placeholder?: string;
}) {
  const committed = useMemo(() => normalizeHex(value) ?? '#000000', [value]);
  const [raw, setRaw] = useState(committed.toUpperCase());
  /** The value this field last handed to the parent, so its echo is ignored. */
  const lastSent = useRef<string | null>(null);

  useEffect(() => {
    const next = committed.toUpperCase();
    if (lastSent.current === next) {
      // Our own commit coming back; the field already shows a more current draft.
      lastSent.current = null;
      return;
    }
    setRaw(next);
  }, [committed]);

  /** Six digits only: the shorthand is ambiguous mid-typing. */
  const commitIfComplete = (input: string) => {
    const digits = input.replace('#', '');
    if (digits.length !== 6) return false;
    const normalized = normalizeHex(input);
    if (!normalized) return false;
    lastSent.current = normalized.toUpperCase();
    onCommit(normalized);
    return true;
  };

  return (
    <input
      type="text"
      value={raw}
      onChange={(event) => {
        const nextRaw = event.target.value;
        // Allow transient states while typing: '', '#', partial hex.
        if (!isHexLike(nextRaw)) return;
        setRaw(nextRaw.toUpperCase());
        commitIfComplete(nextRaw);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        // Enter accepts the shorthand too, since the user is done typing.
        const normalized = normalizeHex(raw);
        if (normalized) {
          lastSent.current = normalized.toUpperCase();
          onCommit(normalized);
          setRaw(normalized.toUpperCase());
        } else {
          setRaw(committed.toUpperCase());
        }
      }}
      onBlur={() => {
        const normalized = normalizeHex(raw);
        if (normalized) {
          lastSent.current = normalized.toUpperCase();
          onCommit(normalized);
          setRaw(normalized.toUpperCase());
        } else {
          // Revert to the last committed value if the field is left invalid or empty.
          setRaw(committed.toUpperCase());
        }
      }}
      className={clsx(className)}
      placeholder={placeholder}
      inputMode="text"
      autoComplete="off"
      spellCheck={false}
      maxLength={7}
    />
  );
}

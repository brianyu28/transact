import { TextInput, type TextInputProps } from '@mantine/core';
import { clsx } from 'clsx';
import { useState } from 'react';
import { useFormat } from '@/hooks/useFormat';
import { centsToInput, parseMoney, toggleSignInput, type Cents } from '@/lib/money';
import { SignToggle } from '../SignToggle/SignToggle';
import styles from './MoneyInput.module.scss';

interface MoneyInputProps extends Omit<TextInputProps, 'value' | 'onChange' | 'defaultValue'> {
  value: Cents;
  /** Called with the parsed amount when the field is committed (blur or Enter). */
  onCommit: (cents: Cents) => void;
  /** Shows a ± button (phone number pads have no minus key). */
  signToggle?: boolean;
}

/**
 * Money field that edits as text and commits integer cents on blur/Enter. Text that isn't an
 * amount stays, with an error, until it's corrected (or Escape restores the amount).
 */
export function MoneyInput({ value, onCommit, signToggle, className, ...props }: MoneyInputProps) {
  const format = useFormat();
  // Dropped when the amount changes elsewhere (e.g. undo).
  const [draft, setDraft] = useState<{ of: Cents; text: string; invalid?: boolean } | null>(null);
  const [focused, setFocused] = useState(false);
  const current = draft?.of === value ? draft : null;
  // Formatted ("$3,200.00") until focused; plain ("3200.00") while editing.
  const shown =
    current?.text ?? (focused ? centsToInput(value, format.locale) : format.money(value));
  const setText = (text: string) => {
    setDraft({ of: value, text });
  };
  const commit = () => {
    if (!current) return;
    const cents = parseMoney(current.text, format.locale);
    if (cents === null && current.text.trim()) {
      setDraft({ ...current, invalid: true });
      return;
    }
    setDraft(null);
    if (cents !== null && cents !== value) onCommit(cents);
  };
  return (
    <TextInput
      {...props}
      className={clsx(className)}
      classNames={{ input: styles.input }}
      inputMode="decimal"
      leftSection={
        signToggle ? (
          <SignToggle
            onToggle={() => {
              if (focused) setText(toggleSignInput(shown));
              else if (value !== 0) onCommit(-value);
            }}
          />
        ) : (
          props.leftSection
        )
      }
      value={shown}
      error={current?.invalid ? 'Not an amount' : props.error}
      onChange={(e) => {
        setText(e.currentTarget.value);
      }}
      onFocus={(e) => {
        setFocused(true);
        const input = e.currentTarget;
        requestAnimationFrame(() => {
          input.select();
        });
      }}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}

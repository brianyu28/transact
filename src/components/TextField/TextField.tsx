import { TextInput, type TextInputProps } from '@mantine/core';
import { useState } from 'react';
import { LIMITS } from '@/domain/schema/limits';

interface TextFieldProps extends Omit<TextInputProps, 'value' | 'onChange' | 'defaultValue'> {
  value: string;
  /** Called with the trimmed text when the field loses focus, if it changed. */
  onCommit: (value: string) => void;
  /** Whether clearing the field is a change; otherwise it goes back to `value`. */
  allowEmpty?: boolean;
}

/** Text field that saves on blur. It follows `value` when that changes elsewhere (e.g. undo). */
export function TextField({ value, onCommit, allowEmpty = false, ...props }: TextFieldProps) {
  const [draft, setDraft] = useState<{ of: string; text: string } | null>(null);
  const text = draft?.of === value ? draft.text : value;
  return (
    <TextInput
      maxLength={LIMITS.name}
      {...props}
      value={text}
      onChange={(e) => {
        setDraft({ of: value, text: e.currentTarget.value });
      }}
      onBlur={() => {
        setDraft(null);
        const next = text.trim();
        if (next !== value && (next || allowEmpty)) onCommit(next);
      }}
    />
  );
}

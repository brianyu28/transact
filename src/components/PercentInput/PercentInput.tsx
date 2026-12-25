import { NumberInput, type NumberInputProps } from '@mantine/core';
import { useState } from 'react';

interface PercentInputProps extends Omit<
  NumberInputProps,
  'value' | 'onChange' | 'defaultValue' | 'min' | 'max' | 'error'
> {
  /** The rate as a fraction (5% is 0.05). */
  value: number;
  /** Called with a new rate; input outside the range shows an error instead. */
  onChange: (rate: number) => void;
  /** Highest percentage allowed (default 100). */
  max?: number;
  /** Whether 0% is allowed (default true). */
  allowZero?: boolean;
}

/** Percentage field for a rate stored as a fraction. */
export function PercentInput({
  value,
  onChange,
  max = 100,
  allowZero = true,
  ...props
}: PercentInputProps) {
  const [draft, setDraft] = useState<{ of: number; shown: number | string } | null>(null);
  const isValid = (v: number | string): v is number =>
    typeof v === 'number' && v <= max && (allowZero ? v >= 0 : v > 0);
  const shown = draft?.of === value ? draft.shown : Math.round(value * 100_000) / 1000;
  return (
    <NumberInput
      suffix="%"
      decimalScale={3}
      {...props}
      min={0}
      max={max}
      // Out-of-range input is pointed out rather than changed to something else.
      clampBehavior="none"
      value={shown}
      error={
        isValid(shown) ? undefined : `Enter ${allowZero ? '0' : 'more than 0'} to ${String(max)}%`
      }
      onChange={(v) => {
        const rate = isValid(v) ? v / 100 : value;
        setDraft({ of: rate, shown: v });
        if (rate !== value) onChange(rate);
      }}
    />
  );
}

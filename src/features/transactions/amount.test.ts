import { describe, expect, it } from 'vitest';
import { resolveAmount } from './amount';

describe('resolveAmount', () => {
  it('keeps the sign exactly as typed', () => {
    expect(resolveAmount('10', 'en-US')).toBe(1000);
    expect(resolveAmount('+12.50', 'en-US')).toBe(1250);
    expect(resolveAmount('-42.10', 'en-US')).toBe(-4210);
    expect(resolveAmount(' 3200 ', 'en-US')).toBe(320000);
  });

  it('rejects invalid input', () => {
    expect(resolveAmount('abc', 'en-US')).toBeNull();
    expect(resolveAmount('', 'en-US')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { formatMoney } from '@/lib/money';
import { niceTicks, tickLabels } from './scale';

describe('niceTicks', () => {
  it('covers the range with round steps and includes zero', () => {
    expect(niceTicks(0, 9300)).toEqual([0, 2500, 5000, 7500, 10000]);
    expect(niceTicks(-1200, 3400)).toEqual([-2000, 0, 2000, 4000]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
  });
});

describe('tickLabels', () => {
  const fmt = (cents: number, fractionDigits: number) =>
    formatMoney(cents, { notation: 'compact', fractionDigits });

  it('keeps the default precision when ticks are already distinct', () => {
    expect(tickLabels([0, 50_000_000, 100_000_000, 150_000_000], fmt)).toEqual([
      '$0',
      '$500K',
      '$1M',
      '$1.5M',
    ]);
  });

  it('adds decimals until neighbouring ticks differ', () => {
    expect(tickLabels([170_000_000, 172_000_000, 174_000_000], fmt)).toEqual([
      '$1.70M',
      '$1.72M',
      '$1.74M',
    ]);
    expect(tickLabels([170_000_000, 170_500_000, 171_000_000], fmt)).toEqual([
      '$1.700M',
      '$1.705M',
      '$1.710M',
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { centsToInput, formatMoney, parseMoney, toggleSignInput } from './money';

describe('parseMoney', () => {
  it.each([
    ['0', 0],
    ['12', 1200],
    ['12.3', 1230],
    ['12.34', 1234],
    ['.5', 50],
    ['$1,234.56', 123456],
    ['-12.30', -1230],
    ['-$12.30', -1230],
    ['+5', 500],
    ['(12.30)', -1230],
    [' 1 000.01 ', 100001],
    ['0.005', 1],
    ['0.004', 0],
    ['-0', 0],
    ['19.999', 2000],
  ])('parses %j as %d', (input, expected) => {
    expect(parseMoney(input, 'en-US')).toBe(expected);
  });

  it.each([
    ['12,50', 1250, 1250],
    ['1.234,56', 123456, 123456],
    ['1,234.56', 123456, 123456],
    ['-1234,56', -123456, -123456],
    ['12,50 €', 1250, 1250],
    ['1\u202f234,56', 123456, 123456],
    ['1.234.567', 123456700, 123456700],
    ['USD 12.30', 1230, 1230],
    ['1.234', 123, 123400],
    ['1,234', 123400, 123],
    ['12.34.56', null, null],
    ['1,2345', null, 123],
  ])('reads %j as %d in US and %d in German format', (input, us, german) => {
    expect(parseMoney(input, 'en-US')).toBe(us);
    expect(parseMoney(input, 'de-DE')).toBe(german);
  });

  it.each(['', 'abc', '1.2.3', '$', '-', '.', '1e5', '12-'])('rejects %j', (input) => {
    expect(parseMoney(input, 'en-US')).toBeNull();
  });
});

describe('centsToInput', () => {
  it.each([
    [0, '0.00'],
    [5, '0.05'],
    [123456, '1234.56'],
    [-1230, '-12.30'],
  ])('formats %d as %s', (cents, expected) => {
    expect(centsToInput(cents, 'en-US')).toBe(expected);
  });

  it('round-trips through parseMoney in every offered number format', () => {
    expect(centsToInput(-123456, 'de-DE')).toBe('-1234,56');
    for (const locale of ['en-US', 'en-GB', 'de-DE', 'fr-FR'])
      for (const c of [0, 1, -1, 99, 100, 100000, -123456, 987654321])
        expect(parseMoney(centsToInput(c, locale), locale)).toBe(c);
  });
});

describe('formatMoney', () => {
  it('formats with currency symbol', () => {
    expect(formatMoney(-123456)).toBe('-$1,234.56');
    expect(formatMoney(5)).toBe('$0.05');
  });

  it('supports sign and symbol options', () => {
    expect(formatMoney(1200, { sign: 'always' })).toBe('+$12.00');
    expect(formatMoney(-1200, { symbol: false })).toBe('-12.00');
    expect(formatMoney(1234500, { notation: 'compact' })).toBe('$12.3K');
  });
});

describe('toggleSignInput', () => {
  it('flips the sign of typed text', () => {
    expect(toggleSignInput('12.50')).toBe('-12.50');
    expect(toggleSignInput('-12.50')).toBe('12.50');
    expect(toggleSignInput('+3')).toBe('-3');
    expect(toggleSignInput('(4)')).toBe('4');
    expect(toggleSignInput('')).toBe('-');
  });
});

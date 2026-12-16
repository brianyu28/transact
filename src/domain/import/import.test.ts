import { describe, expect, it } from 'vitest';
import { testDocument } from '@/test/documents';
import { detectDelimiter, parseCsv } from './csv';
import { similarPayees } from './duplicates';
import { buildRows, inferMapping, mappingProblems, unmatchedCategory, withRole } from './mapping';
import { inferDateOrder, parseImportAmount, parseImportDate } from './values';

describe('parseCsv', () => {
  it('reads quoted fields, escaped quotes, embedded line breaks and CRLF', () => {
    const text = '﻿Date,Description,Amount\r\n2026-03-05,"Shop, ""The""\nAnnex",-12.50\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ['Date', 'Description', 'Amount'],
      ['2026-03-05', 'Shop, "The"\nAnnex', '-12.50'],
    ]);
  });

  it('detects semicolon and tab delimiters', () => {
    expect(detectDelimiter('a;b;c\n1;2,5;3\n')).toBe(';');
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t');
    expect(parseCsv('a;b\n"x;y";2')).toEqual([
      ['a', 'b'],
      ['x;y', '2'],
    ]);
  });
});

describe('import values', () => {
  it('parses common date formats', () => {
    expect(parseImportDate('2026-03-05', 'mdy')).toBe('2026-03-05');
    expect(parseImportDate('03/05/2026', 'mdy')).toBe('2026-03-05');
    expect(parseImportDate('05/03/2026', 'dmy')).toBe('2026-03-05');
    expect(parseImportDate('5.3.26', 'dmy')).toBe('2026-03-05');
    expect(parseImportDate('Mar 5, 2026', 'mdy')).toBe('2026-03-05');
    expect(parseImportDate('5 March 2026', 'mdy')).toBe('2026-03-05');
    expect(parseImportDate('2026-03-05T10:15:00', 'mdy')).toBe('2026-03-05');
    expect(parseImportDate('02/30/2026', 'mdy')).toBeNull();
    expect(parseImportDate('Amount', 'mdy')).toBeNull();
  });

  it('infers day-first dates when a first part is over 12', () => {
    expect(inferDateOrder(['01/02/2026', '25/02/2026'])).toBe('dmy');
    expect(inferDateOrder(['01/02/2026', '02/25/2026'])).toBe('mdy');
  });

  it('parses bank amount styles', () => {
    expect(parseImportAmount('$1,234.56')).toBe(123456);
    expect(parseImportAmount('-12.30')).toBe(-1230);
    expect(parseImportAmount('(12.30)')).toBe(-1230);
    expect(parseImportAmount('12.30-')).toBe(-1230);
    expect(parseImportAmount('12.30 DR')).toBe(-1230);
    expect(parseImportAmount('12.30 CR')).toBe(1230);
    expect(parseImportAmount('1.234,56')).toBe(123456);
    expect(parseImportAmount('')).toBeNull();
    expect(parseImportAmount('n/a')).toBeNull();
  });
});

describe('inferMapping', () => {
  it('maps columns from common bank headers', () => {
    const m = inferMapping([
      ['Transaction Date', 'Post Date', 'Description', 'Category', 'Type', 'Amount', 'Memo'],
      ['03/05/2026', '03/06/2026', 'COFFEE SHOP', 'Food', 'Sale', '-4.50', ''],
    ]);
    expect(m.hasHeader).toBe(true);
    expect(m.roles).toEqual(['date', 'ignore', 'payee', 'category', 'ignore', 'amount', 'note']);
  });

  it('maps debit and credit columns', () => {
    const m = inferMapping([
      ['Date', 'Details', 'Debit', 'Credit', 'Balance'],
      ['2026-03-05', 'Payroll', '', '1000.00', '1500.00'],
    ]);
    expect(m.roles).toEqual(['date', 'payee', 'debit', 'credit', 'ignore']);
  });

  it('guesses columns from the values when there is no header', () => {
    const m = inferMapping([
      ['2026-03-05', 'Grocery Store', '-52.10'],
      ['2026-03-06', 'Gas Station', '-30.00'],
    ]);
    expect(m.hasHeader).toBe(false);
    expect(m.roles).toEqual(['date', 'payee', 'amount']);
  });

  it('keeps single roles on one column', () => {
    const m = withRole(
      inferMapping([
        ['Date', 'Amount'],
        ['2026-03-05', '1.00'],
      ]),
      1,
      'date',
    );
    expect(m.roles).toEqual(['ignore', 'date']);
    expect(mappingProblems(m, true)).toEqual([
      'Choose the amount column (or debit and credit columns).',
    ]);
  });
});

describe('buildRows', () => {
  const doc = testDocument();
  const savings = { id: 'acc-savings', name: 'Savings', type: 'savings' } as const;
  const checking = { id: 'acc-checking', name: 'Checking', type: 'checking' } as const;
  const accounts = {
    [savings.id]: { ...savings, order: 0, updatedAt: '' },
    [checking.id]: { ...checking, order: 1, updatedAt: '' },
  } as unknown as Parameters<typeof buildRows>[3]['accounts'];
  const lookups = { accounts, categories: doc.categories };
  const cat = (name: string) => Object.values(doc.categories).find((c) => c.name === name)?.id;

  it('signs debits and credits, matches categories, transfers and accounts', () => {
    const csv = [
      ['Date', 'Payee', 'Debit', 'Credit', 'Category', 'Account'],
      ['2026-03-05', 'Market', '20.00', '', 'Food › Groceries', ''],
      ['2026-03-06', 'Cafe', '4.00', '', 'coffee', 'Savings'],
      ['2026-03-07', 'Move', '100.00', '', 'Transfer to Savings', ''],
      ['2026-03-08', 'Mystery', '1.00', '', 'Gadgets', ''],
      ['2026-03-09', 'Move', '5.00', '', 'Transfer > Savings', ''],
      ['bad', 'Nope', '', '', '', 'Brokerage'],
    ];
    const mapping = inferMapping(csv);
    const rows = buildRows(csv, mapping, checking.id, lookups);
    expect(rows[0]).toMatchObject({
      amount: -2000,
      accountId: checking.id,
      categoryId: cat('Groceries'),
    });
    expect(rows[1]).toMatchObject({ accountId: savings.id, categoryId: cat('Coffee') });
    expect(rows[2]).toMatchObject({ amount: -10000, transferAccountId: savings.id });
    expect(rows[2]?.categoryId).toBeUndefined();
    expect(unmatchedCategory(rows[3]!)).toBe(true);
    expect(rows[4]).toMatchObject({ amount: -500, transferAccountId: savings.id });
    expect(rows[5]?.problems).toEqual([
      'Unreadable date “bad”',
      'No amount',
      'No account named “Brokerage”',
    ]);
    expect(rows[5]?.line).toBe(7);

    const flipped = buildRows(csv, { ...mapping, flipSign: true }, checking.id, lookups);
    expect(flipped[0]?.amount).toBe(2000);
  });
});

describe('similarPayees', () => {
  it('matches the same merchant written differently', () => {
    expect(similarPayees('SQ *BLUE BOTTLE 0123', 'Blue Bottle')).toBe(true);
    expect(similarPayees("TRADER JOE'S #552", 'Trader Joes')).toBe(true);
    expect(similarPayees('AMAZON MKTPL*2X3', 'Amazon')).toBe(true);
    expect(similarPayees('POS PURCHASE WHOLEFDS MKT', 'Whole Foods')).toBe(true);
  });

  it('does not match different merchants', () => {
    expect(similarPayees('Shell', 'Safeway')).toBe(false);
    expect(similarPayees('Netflix', 'Spotify')).toBe(false);
    expect(similarPayees('POS PURCHASE TARGET', 'POS PURCHASE WALGREENS')).toBe(false);
  });
});

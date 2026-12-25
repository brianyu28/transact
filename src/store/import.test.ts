import { beforeEach, describe, expect, it } from 'vitest';
import { findCounterparts, findDuplicates } from '@/domain/import/duplicates';
import { buildRows, inferMapping } from '@/domain/import/mapping';
import { pairTransfers, planImport } from '@/domain/import/transfers';
import { getTransaction, iterateTransactions } from '@/domain/model';
import { testDocument } from '@/test/documents';
import { createDocStore } from './docStore';

let store: ReturnType<typeof createDocStore>;
const s = () => store.getState();
const d = () => s().dispatch;
const doc = () => s().doc!;
let card: string;
let checking: string;

beforeEach(() => {
  store = createDocStore();
  store.getState().load(testDocument());
  card = d()('createAccount', { name: 'Card', type: 'credit' });
  checking = d()('createAccount', { name: 'Checking', type: 'checking' });
});

const csv = [
  ['Date', 'Description', 'Amount', 'Category'],
  ['2026-03-05', 'SQ *BLUE BOTTLE 0123', '-4.50', 'Coffee'],
  ['2026-03-05', 'Hardware store', '-4.50', ''],
  ['2026-03-09', 'Payment thank you', '200.00', 'Transfer ↔ Checking'],
];

describe('CSV import', () => {
  it('flags likely duplicates by account, amount, nearby date and similar payee', () => {
    const existing = d()('createTransaction', {
      accountId: card,
      date: '2026-03-03',
      payee: 'Blue Bottle',
      amount: -450,
    });
    d()('createTransaction', {
      accountId: checking,
      date: '2026-03-05',
      payee: 'Blue Bottle',
      amount: -450,
    });
    const rows = buildRows(csv, inferMapping(csv), card, doc());
    const dups = findDuplicates(doc(), s().index!, rows);
    expect([...dups]).toEqual([[0, existing]]);
  });

  it('imports rows, with transfers, as one undoable step', () => {
    const rows = buildRows(csv, inferMapping(csv), card, doc());
    const ids = d()('importTransactions', {
      rows: rows.map((r) => ({
        accountId: r.accountId!,
        date: r.date!,
        payee: r.payee,
        amount: r.amount!,
        ...(r.categoryId ? { categoryId: r.categoryId } : {}),
        ...(r.transferAccountId ? { transferAccountId: r.transferAccountId } : {}),
      })),
    });
    expect(ids).toHaveLength(3);
    const payment = getTransaction(doc(), ids[2]!);
    expect(payment?.transfer).toBeDefined();
    expect(getTransaction(doc(), payment!.transfer!.peerId)).toMatchObject({
      accountId: checking,
      amount: -20000,
    });
    expect([...iterateTransactions(doc())]).toHaveLength(4);
    s().undo();
    expect([...iterateTransactions(doc())]).toHaveLength(0);
  });

  const bothSides = [
    ['Date', 'Account', 'Description', 'Amount', 'Category'],
    ['2026-03-09', 'Card', 'AUTOPAY THANK YOU', '200.00', 'Transfer ↔ Checking'],
    ['2026-03-10', 'Card', 'Coffee', '-4.00', ''],
    ['2026-03-08', 'Checking', 'CARD EPAY', '-200.00', ''],
    ['2026-03-20', 'Checking', 'CARD EPAY', '-200.00', ''],
  ];

  it('pairs both sides of a transfer in one file and imports them as one linked transfer', () => {
    const rows = buildRows(bothSides, inferMapping(bothSides), null, doc());
    const pairs = pairTransfers(rows);
    expect(pairs).toEqual([[0, 2]]);
    const ids = d()('importTransactions', {
      rows: rows.map((r, i) => ({
        accountId: r.accountId!,
        date: r.date!,
        payee: r.payee,
        amount: r.amount!,
        ...(r.transferAccountId && i !== 0 ? { transferAccountId: r.transferAccountId } : {}),
      })),
      transfers: pairs,
    });
    expect([...iterateTransactions(doc())]).toHaveLength(4);
    const card = getTransaction(doc(), ids[0]!);
    const checkingSide = getTransaction(doc(), ids[2]!);
    expect(card?.transfer?.peerId).toBe(ids[2]);
    expect(checkingSide).toMatchObject({
      date: '2026-03-08',
      payee: 'CARD EPAY',
      transfer: { peerId: ids[0] },
    });
    // The 03-20 payment is too far from the transfer to be its other side.
    expect(getTransaction(doc(), ids[3]!)?.transfer).toBeUndefined();
  });

  it('takes one existing transaction for one row, the closest', () => {
    const t = { accountId: card, date: '2026-03-06', payee: 'Cafe', amount: -400 };
    const existing = d()('createTransaction', t);
    const file = [
      ['Date', 'Description', 'Amount'],
      ['2026-03-05', 'Cafe', '-4.00'],
      ['2026-03-06', 'Cafe', '-4.00'],
    ];
    const rows = buildRows(file, inferMapping(file), card, doc());
    expect([...findDuplicates(doc(), s().index!, rows)]).toEqual([[1, existing]]);
  });

  it('doesn’t add a transfer’s other side again when it is already there', () => {
    const balance = (id: string) =>
      [...iterateTransactions(doc())]
        .filter((t) => t.accountId === id)
        .reduce((sum, t) => sum + t.amount, 0);
    const payment = { accountId: checking, date: '2026-03-08', payee: 'CARD EPAY' };
    const existing = d()('createTransaction', { ...payment, amount: -20000 });
    const index = s().index!;
    // The other account's side alone, then with the file holding the existing side as well.
    for (const file of [bothSides.slice(0, 2), bothSides.slice(0, 4)]) {
      const rows = buildRows(file, inferMapping(file), null, doc());
      const pairs = pairTransfers(rows);
      const skipped = new Set(findDuplicates(doc(), index, rows).keys());
      const plan = planImport(rows, {
        skipped,
        pairs,
        linked: pairs.filter(([a, b]) => !skipped.has(a) && !skipped.has(b)),
        unpaired: new Set(),
        counterparts: findCounterparts(doc(), index, rows),
      });
      const [side] = d()('importTransactions', plan);
      expect(getTransaction(doc(), existing)?.transfer?.peerId).toBe(side);
      expect([balance(checking), balance(card)]).toEqual([-20000, file.length > 2 ? 19600 : 20000]);
      s().undo();
    }
  });

  it('refuses transfer pairs that do not balance', () => {
    expect(() =>
      d()('importTransactions', {
        rows: [
          { accountId: card, date: '2026-03-09', payee: 'A', amount: 100 },
          { accountId: checking, date: '2026-03-09', payee: 'B', amount: -90 },
        ],
        transfers: [[0, 1]],
      }),
    ).toThrow('opposite amounts');
  });

  it('flags a transfer side already in the file whatever its payee', () => {
    d()('saveTransaction', {
      accountId: card,
      date: '2026-03-09',
      payee: 'AUTOPAY THANK YOU',
      amount: 20000,
      categoryId: null,
      transferAccountId: checking,
      tagNames: [],
      note: '',
    });
    const later = [
      ['Date', 'Description', 'Amount'],
      ['2026-03-08', 'CARD EPAY', '-200.00'],
    ];
    const rows = buildRows(later, inferMapping(later), checking, doc());
    expect(findDuplicates(doc(), s().index!, rows).size).toBe(1);
  });
});

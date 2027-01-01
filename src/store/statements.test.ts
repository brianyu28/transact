import { beforeEach, describe, expect, it } from 'vitest';
import { balanceAtEnd, getLedger } from '@/domain/aggregates/balances';
import type { StatementInput } from '@/domain/commands/statements';
import { getTransaction } from '@/domain/model';
import { createEmptyDocument } from '@/domain/schema/defaults';
import {
  nextStatementDefaults,
  reconcileCandidates,
  statementMembers,
  statementSummary,
} from '@/domain/statements/reconcile';
import { createDocStore } from './docStore';

let store: ReturnType<typeof createDocStore>;
const s = () => store.getState();
const d = () => s().dispatch;
const doc = () => s().doc!;
let card: string;

const txn = (date: string, dollars: number, extra: { reconciled?: true } = {}) => {
  const id = d()('createTransaction', {
    accountId: card,
    date,
    payee: 'P',
    amount: Math.round(dollars * 100),
  });
  if (extra.reconciled) d()('updateTransaction', { id, changes: { reconciled: true } });
  return id;
};

const statement = () =>
  d()('createStatement', {
    accountId: card,
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    openingBalance: -10000,
    closingBalance: -25000,
  });

const candidates = (id: string) =>
  reconcileCandidates(doc(), s().index!, doc().statements[id]!, 7).map((c) => ({
    date: c.transaction.date,
    position: c.position,
    checked: c.checked,
  }));

beforeEach(() => {
  store = createDocStore();
  store.getState().load(createEmptyDocument({ appVersion: 'test' }));
  card = d()('createAccount', { name: 'Card', type: 'credit' });
});

describe('reconciliation', () => {
  it('offers in-period items, grace-window items and old uncleared items', () => {
    txn('2026-08-15', -5); // old and uncleared: offered
    txn('2026-08-16', -6, { reconciled: true }); // old and reconciled: not offered
    txn('2026-09-27', -7); // within the grace window before
    txn('2026-10-10', -100);
    txn('2026-11-05', -8); // within the grace window after
    txn('2026-11-20', -9); // too late
    const id = statement();
    expect(candidates(id)).toEqual([
      { date: '2026-08-15', position: 'earlier', checked: false },
      { date: '2026-09-27', position: 'before', checked: false },
      { date: '2026-10-10', position: 'in', checked: false },
      { date: '2026-11-05', position: 'after', checked: false },
    ]);
  });

  it('tracks the difference as items are checked, and finishing reconciles them', () => {
    const a = txn('2026-10-03', -100);
    const b = txn('2026-10-20', -60);
    const pay = txn('2026-10-25', 10);
    const id = statement();
    const summary = () =>
      statementSummary(
        doc().statements[id]!,
        statementMembers(doc(), s().index!, { id, accountId: card }),
      );
    expect(summary().difference).toBe(-15000);

    d()('setStatementMembership', { statementId: id, ids: [a, b, pay], member: true });
    expect(summary()).toMatchObject({
      charges: 16000,
      credits: 1000,
      clearedBalance: -25000,
      difference: 0,
    });
    expect(getTransaction(doc(), a)?.reconciled).toBeUndefined(); // checked, not yet reconciled

    d()('finishStatement', { id, recordBalance: true });
    expect(getTransaction(doc(), a)?.reconciled).toBe(true);
    expect(doc().statements[id]?.status).toBe('reconciled');
    // The closing balance is recorded at the start of the next day.
    const ledger = getLedger(doc(), s().index!, card);
    expect(balanceAtEnd(ledger, '2026-10-31')).toBe(-25000);
    expect(Object.values(doc().balanceSnapshots)).toEqual([
      expect.objectContaining({ date: '2026-11-01', balance: -25000, source: 'statement' }),
    ]);

    // Items on a statement aren't offered to other statements.
    const next = d()('createStatement', {
      accountId: card,
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      openingBalance: -25000,
      closingBalance: -25000,
    });
    expect(candidates(next)).toEqual([]);
  });

  it('records a balance that leaves the account’s balance alone', () => {
    const balance = () => balanceAtEnd(getLedger(doc(), s().index!, card), '2026-12-31');
    const finish = (id: string, ids: string[]) => {
      d()('setStatementMembership', { statementId: id, ids, member: true });
      d()('finishStatement', { id, recordBalance: true });
    };
    d()('createSnapshot', { accountId: card, date: '2026-10-01', balance: -10000 });
    const uncashed = txn('2026-10-20', -30); // not cleared until December
    const late = txn('2026-11-02', -50); // cleared in October
    const id = statement();
    finish(id, [txn('2026-10-03', -100), late]);
    expect(balance()).toBe(-28000);

    const next = (month: string, end: string, closingBalance: number) =>
      d()('createStatement', {
        accountId: card,
        startDate: `${month}-01`,
        endDate: end,
        openingBalance: -25000,
        closingBalance,
      });
    finish(next('2026-11', '2026-11-30', -25000), []);
    expect(balance()).toBe(-28000);
    finish(next('2026-12', '2026-12-31', -28000), [uncashed]);
    expect(balance()).toBe(-28000);
  });

  describe('with a charge dated in October that posts in November', () => {
    const ledger = () => getLedger(doc(), s().index!, card);
    const balance = (date = '2026-11-15') => balanceAtEnd(ledger(), date);
    const adjustments = () => ledger().anchors.map((a) => a.adjustment);
    const recorded = () =>
      Object.values(doc().balanceSnapshots).find((b) => b.source === 'statement')!;
    const finish = (input: Partial<StatementInput>, ids: string[]) => {
      const id = d()('createStatement', {
        accountId: card,
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        openingBalance: 0,
        closingBalance: -10000,
        ...input,
      });
      d()('setStatementMembership', { statementId: id, ids, member: true });
      d()('finishStatement', { id, recordBalance: true });
      return id;
    };
    const november = { startDate: '2026-11-01', endDate: '2026-11-30', openingBalance: -10000 };
    let october: string;
    let posted: string;
    let late: string;

    beforeEach(() => {
      d()('createSnapshot', { accountId: card, date: '2026-10-01', balance: 0 });
      posted = txn('2026-10-10', -100);
      late = txn('2026-10-30', -40);
      october = finish({}, [posted]);
    });

    it('keeps the charge in the balance until and after it posts', () => {
      expect(balance()).toBe(-14000);
      finish({ ...november, closingBalance: -14000 }, [late]);
      expect(balance()).toBe(-14000);
      expect(balance('2026-12-15')).toBe(-14000);
      expect(adjustments()).toEqual([0, 0, 0]);
    });

    it('follows changes made after the statement is finished', () => {
      const steps: [() => unknown, number][] = [
        [
          () => {
            d()('updateTransaction', { id: late, changes: { amount: -5000 } });
          },
          -15000,
        ],
        [
          () => {
            d()('updateTransaction', { id: late, changes: { date: '2026-11-02' } });
          },
          -15000,
        ],
        [() => txn('2026-10-29', -7), -15700],
        [
          () => {
            d()('deleteTransactions', { ids: [late] });
          },
          -10700,
        ],
        // Redating an item on the statement, even past its end, doesn't reopen it.
        [
          () => {
            d()('updateTransaction', { id: posted, changes: { date: '2026-11-03' } });
          },
          -10700,
        ],
      ];
      for (const [change, expected] of steps) {
        change();
        expect(balance()).toBe(expected);
        expect(adjustments()).toEqual([0, 0]);
      }
      expect(doc().statements[october]?.status).toBe('reconciled');
      s().undo();
      s().undo();
      expect(balance()).toBe(-15700);
    });

    it('corrects balances recorded without the charge by earlier versions', () => {
      const file = structuredClone(doc());
      file.balanceSnapshots[recorded().id]!.balance = -10000;
      store.getState().load(file);
      expect(balance()).toBe(-14000);
      expect(ledger().anchors[1]?.snapshot.balance).toBe(-14000);
    });

    it('keeps a balance entered over the statement’s', () => {
      const input = { accountId: card, date: '2026-11-01', balance: -12000 };
      const file = structuredClone(doc());
      // Earlier versions left the source as the statement.
      Object.assign(file.balanceSnapshots[recorded().id]!, {
        balance: -12000,
        updatedAt: '2999-01-01T00:00:00.000Z',
      });
      d()('createSnapshot', input);
      expect(recorded()).toBeUndefined();
      expect(balance()).toBe(-12000);
      store.getState().load(file);
      expect(balance()).toBe(-12000);
    });

    it('counts an item once when statements share a day', () => {
      const shared = txn('2026-11-30', -5);
      finish({ ...november, closingBalance: -14500 }, [late, shared]);
      finish(
        {
          startDate: '2026-11-30',
          endDate: '2026-12-31',
          openingBalance: -14500,
          closingBalance: -14500,
        },
        [],
      );
      expect(balance('2027-01-15')).toBe(-14500);
      expect(adjustments()).toEqual([0, 0, 0, 0]);
    });

    it('takes an opening balance that doesn’t follow on to include earlier items', () => {
      txn('2026-11-20', -3);
      finish({ ...november, openingBalance: -14000, closingBalance: -14000 }, []);
      expect(balance()).toBe(-14000);
      expect(balance('2026-12-15')).toBe(-14300);
    });
  });

  it('reopens a finished statement when a change breaks its balance', () => {
    const cash = d()('createAccount', { name: 'Cash', type: 'cash' });
    const finished = () => {
      const [a, b] = [txn('2026-10-03', -100), txn('2026-10-04', -50)];
      const id = statement();
      d()('setStatementMembership', { statementId: id, ids: [a, b], member: true });
      d()('finishStatement', { id, recordBalance: true });
      return { a, b, id };
    };
    const breaks: ((x: ReturnType<typeof finished>) => void)[] = [
      ({ a }) => {
        d()('updateTransaction', { id: a, changes: { amount: -1 } });
      },
      ({ a }) => {
        d()('updateTransaction', { id: a, changes: { accountId: cash } });
      },
      ({ a }) => d()('updateTransactions', { ids: [a], changes: { reconciled: false } }),
      ({ a }) => {
        d()('deleteTransactions', { ids: [a] });
      },
      ({ a, id }) => {
        d()('setStatementMembership', { statementId: id, ids: [a], member: false });
      },
    ];
    for (const change of breaks) {
      const x = finished();
      d()('updateTransaction', { id: x.a, changes: { payee: 'Renamed' } });
      expect(doc().statements[x.id]?.status).toBe('reconciled');
      change(x);
      expect(doc().statements[x.id]?.status).toBe('open');
      expect(getTransaction(doc(), x.b)?.reconciled).toBeUndefined();
      expect(doc().balanceSnapshots).toEqual({});
      d()('deleteStatement', { id: x.id });
    }
  });

  it('keeps a statement’s items on it when they move, except to another account', () => {
    const cash = d()('createAccount', { name: 'Cash', type: 'cash' });
    const other = d()('createAccount', { name: 'Other', type: 'cash' });
    const t = { accountId: cash, date: '2026-10-03', payee: 'P', amount: 100 };
    const transfer = d()('createTransaction', { ...t, transferAccountId: card });
    const side = getTransaction(doc(), transfer)!.transfer!.peerId;
    const id = statement();
    d()('setStatementMembership', { statementId: id, ids: [side], member: true });
    d()('updateTransaction', { id: side, changes: { date: '2026-12-20' } });
    expect(candidates(id)).toEqual([{ date: '2026-12-20', position: 'after', checked: true }]);
    d()('setTransferAccount', { id: transfer, accountId: other });
    expect(getTransaction(doc(), side)?.statementId).toBeUndefined();
  });

  it('reopens and deletes statements, restoring transactions', () => {
    const a = txn('2026-10-03', -150);
    const id = statement();
    d()('setStatementMembership', { statementId: id, ids: [a], member: true });
    d()('finishStatement', { id, recordBalance: true });
    d()('reopenStatement', { id });
    expect(doc().balanceSnapshots).toEqual({});
    expect(getTransaction(doc(), a)).toMatchObject({ statementId: id });
    expect(getTransaction(doc(), a)?.reconciled).toBeUndefined();
    d()('finishStatement', { id, recordBalance: true });
    d()('deleteStatement', { id });
    expect(getTransaction(doc(), a)?.statementId).toBeUndefined();
    expect(doc().balanceSnapshots).toEqual({});
  });

  it('can close an unexplained gap with an excluded adjustment', () => {
    const id = statement();
    const adj = d()('addReconcileAdjustment', { statementId: id, amount: -15000 });
    expect(getTransaction(doc(), adj)).toMatchObject({
      excluded: true,
      statementId: id,
      amount: -15000,
    });
    const summary = statementSummary(
      doc().statements[id]!,
      statementMembers(doc(), s().index!, { id, accountId: card }),
    );
    expect(summary.difference).toBe(0);
  });

  it('suggests where the next statement starts and its opening balance', () => {
    expect(nextStatementDefaults(doc(), s().index!, card, '2026-10-01')).toEqual({
      startDate: '2026-10-01',
      openingBalance: 0,
    });
    statement();
    expect(nextStatementDefaults(doc(), s().index!, card, '2026-10-01')).toEqual({
      startDate: '2026-11-01',
      openingBalance: -25000,
    });
  });
});

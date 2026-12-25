import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { newId } from '@/lib/id';
import { commands, CommandError, type CommandName, type CommandPayload } from '../commands';
import { generateDemoDocument } from '../demo/generate';
import {
  getTransaction,
  iterateTransactions,
  putTransaction,
  modelToFile,
  removeTransaction,
  type DocModel,
} from '../model';
import { parseDocument } from '../schema/document';
import { mergeDocuments } from './merge';

const clone = (d: DocModel): DocModel => structuredClone(d);
const base = generateDemoDocument({ endDate: '2026-03-31', years: 0.25, appVersion: 't', seed: 4 });
const txns = [...iterateTransactions(base)];
const [t1, t2, t3] = txns;

function edit(doc: DocModel, id: string, patch: object, at: string) {
  putTransaction(doc, { ...getTransaction(doc, id)!, ...patch, updatedAt: at });
}

/** Applies a command at a given time, as another device would. */
function run<K extends CommandName>(
  doc: DocModel,
  name: K,
  payload: CommandPayload<K>,
  at: string,
) {
  const command = commands[name].run as (d: DocModel, p: unknown, ctx: object) => unknown;
  return produce(doc, (draft) => {
    command(draft, payload, { now: at, newId });
  });
}

const EARLIER = '2026-04-01T10:00:00.000Z';
const LATER = '2026-04-01T12:00:00.000Z';

describe('mergeDocuments (with a base)', () => {
  it('combines independent edits from both devices', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(local, t1!.id, { payee: 'Local payee' }, '2026-04-01T10:00:00.000Z');
    edit(remote, t2!.id, { payee: 'Remote payee' }, '2026-04-01T11:00:00.000Z');
    remote.tags.tag_new000000001 = {
      id: 'tag_new000000001',
      name: 'from-phone',
      updatedAt: '2026-04-01T11:00:00.000Z',
    };

    const { merged, conflicts } = mergeDocuments(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(getTransaction(merged, t1!.id)?.payee).toBe('Local payee');
    expect(getTransaction(merged, t2!.id)?.payee).toBe('Remote payee');
    expect(merged.tags.tag_new000000001?.name).toBe('from-phone');
  });

  it('applies deletions from either side', () => {
    const local = clone(base);
    const remote = clone(base);
    removeTransaction(remote, t3!.id);
    const { merged } = mergeDocuments(base, local, remote);
    expect(getTransaction(merged, t3!.id)).toBeUndefined();
  });

  it('resolves conflicting edits by the newer edit and reports them', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(local, t1!.id, { amount: -111 }, '2026-04-01T10:00:00.000Z');
    edit(remote, t1!.id, { amount: -222 }, '2026-04-01T12:00:00.000Z');
    const { merged, conflicts } = mergeDocuments(base, local, remote);
    expect(getTransaction(merged, t1!.id)?.amount).toBe(-222);
    expect(conflicts).toEqual([
      expect.objectContaining({
        collection: 'transactions',
        id: t1!.id,
        resolution: 'kept-remote',
      }),
    ]);
  });

  it('keeps an edit over a deletion', () => {
    const local = clone(base);
    const remote = clone(base);
    edit(local, t2!.id, { note: 'important' }, '2026-04-01T10:00:00.000Z');
    removeTransaction(remote, t2!.id);
    const { merged, conflicts } = mergeDocuments(base, local, remote);
    expect(getTransaction(merged, t2!.id)?.note).toBe('important');
    expect(conflicts[0]?.resolution).toBe('kept-edit-over-delete');
  });

  it('merges different properties of one record, keeping amount and splits together', () => {
    const t = txns.find((x) => !x.transfer && !x.splits && x.amount < -200)!;
    const splits = [{ amount: -100 }, { amount: t.amount + 100 }];
    const split = run(base, 'setSplits', { id: t.id, splits }, EARLIER);
    const renamed = run(base, 'updateTransaction', { id: t.id, changes: { payee: 'New' } }, LATER);
    const both = mergeDocuments(base, split, renamed);
    expect(getTransaction(both.merged, t.id)).toMatchObject({ payee: 'New', splits });
    expect(both.conflicts).toEqual([]);

    const changes = { amount: -5000 };
    const repriced = run(base, 'updateTransaction', { id: t.id, changes }, LATER);
    const { merged, conflicts } = mergeDocuments(base, split, repriced);
    expect(getTransaction(merged, t.id)?.amount).toBe(-5000);
    expect(getTransaction(merged, t.id)?.splits).toBeUndefined();
    expect(conflicts).toMatchObject([{ id: t.id, resolution: 'kept-remote' }]);
  });

  it('brings back what an edit on the other device still needs', () => {
    const transfer = txns.find((t) => t.transfer)!;
    const { peerId } = transfer.transfer!;
    const remote = run(base, 'deleteTransactions', { ids: [transfer.id] }, EARLIER);
    const local = clone(base);
    edit(local, transfer.id, { note: 'kept' }, LATER);
    const { merged } = mergeDocuments(base, local, remote);
    expect(getTransaction(merged, transfer.id)?.transfer).toEqual({ peerId });
    expect(getTransaction(merged, peerId)?.amount).toBe(-transfer.amount);

    // A new transaction in an account the other device deleted.
    const start = run(base, 'createAccount', { name: 'Cash', type: 'cash' }, EARLIER);
    const account = Object.values(start.accounts).find((a) => a.name === 'Cash')!;
    const entry = { accountId: account.id, date: '2026-03-30', payee: 'New', amount: -100 };
    const added = run(start, 'createTransaction', entry, EARLIER);
    const deleted = run(start, 'deleteAccount', { id: account.id }, LATER);
    const restored = mergeDocuments(start, added, deleted);
    expect(restored.merged.accounts[account.id]).toEqual(account);
    expect(restored.conflicts).toContainEqual(
      expect.objectContaining({ collection: 'accounts', id: account.id }),
    );
  });

  it('always gives a sound file, whatever the two devices did', () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const change = (doc: DocModel, at: string): DocModel => {
      const txn = () => pick([...iterateTransactions(doc)]);
      const [account, other] = [pick(Object.keys(doc.accounts)), pick(Object.keys(doc.accounts))];
      const [category, parentId] = [
        pick(Object.keys(doc.categories)),
        pick(Object.keys(doc.categories)),
      ];
      const t = txn();
      const amount = -Math.ceil(random() * 9999);
      const target = { kind: 'categories' as const, categoryIds: [category] };
      const month = pick(['2027-01', '2027-02']);
      const line = { target, amount, name: 'x' };
      const steps: (() => DocModel)[] = [
        () => run(doc, 'updateTransaction', { id: t.id, changes: { amount } }, at),
        () => run(doc, 'updateTransaction', { id: t.id, changes: { accountId: account } }, at),
        () =>
          run(
            doc,
            'setSplits',
            { id: t.id, splits: [{ amount: 1, categoryId: category }, { amount: t.amount - 1 }] },
            at,
          ),
        () => run(doc, 'setTransferAccount', { id: t.id, accountId: pick([other, null]) }, at),
        () => run(doc, 'deleteTransactions', { ids: [t.id, txn().id] }, at),
        () => run(doc, 'deleteAccount', { id: account }, at),
        () => run(doc, 'deleteCategory', { id: category, reassignTo: null }, at),
        () => run(doc, 'setCategoryParent', { id: category, parentId }, at),
        () => run(doc, 'createCategory', { name: 'New', parentId }, at),
        () =>
          run(
            doc,
            'updateTransactions',
            { ids: [t.id], changes: { addTagNames: [pick(['a', 'A', 'b'])] } },
            at,
          ),
        () => run(doc, 'deleteTag', { id: pick(Object.keys(doc.tags)) }, at),
        () => run(doc, 'createPeriod', { cadence: 'monthly', period: month, lines: [] }, at),
        () =>
          run(
            doc,
            'createSnapshot',
            { accountId: account, date: '2026-03-15', balance: amount },
            at,
          ),
        () => run(doc, 'deleteStatement', { id: pick(Object.keys(doc.statements)) }, at),
        () =>
          run(
            doc,
            'createCustomBudget',
            { name: 'c', tagNames: ['a'], mode: 'any', dateRange: null, lines: [line] },
            at,
          ),
      ];
      try {
        return pick(steps)();
      } catch (e) {
        if (e instanceof CommandError) return doc;
        throw e;
      }
    };
    for (let round = 0; round < 60; round++) {
      let [local, remote] = [base, base];
      for (let i = 0; i < 12; i++) {
        local = change(local, pick([EARLIER, LATER]));
        remote = change(remote, pick([EARLIER, LATER]));
      }
      const { merged } = mergeDocuments(base, local, remote);
      const reopened = parseDocument(JSON.stringify(modelToFile(merged)));
      expect(reopened).toMatchObject({ ok: true, repairs: [], integrityIssues: [] });
      for (const t of iterateTransactions(merged)) {
        if (!t.transfer) continue;
        const peer = getTransaction(merged, t.transfer.peerId);
        expect(peer).toMatchObject({ amount: -t.amount, transfer: { peerId: t.id } });
        expect(peer?.accountId).not.toBe(t.accountId);
      }
    }
  });

  it('merges settings per field and keeps the higher revision', () => {
    const local = clone(base);
    const remote = clone(base);
    remote.meta.revision = 7;
    remote.settings = { ...remote.settings, reconcileGraceDays: 3 };
    local.settings = { ...local.settings, weekStartsOn: 1 };
    const { merged } = mergeDocuments(base, local, remote);
    expect(merged.settings).toMatchObject({ reconcileGraceDays: 3, weekStartsOn: 1 });
    expect(merged.meta.revision).toBe(7);

    local.settings.reconcileGraceDays = 9;
    const clash = mergeDocuments(base, local, remote);
    expect(clash.merged.settings.reconcileGraceDays).toBe(9);
    expect(clash.conflicts).toMatchObject([{ collection: 'settings', resolution: 'kept-local' }]);
  });
});

describe('mergeDocuments (without a base)', () => {
  it('keeps records from both sides and honours newer tombstones', () => {
    const local = clone(base);
    const remote = clone(base);
    putTransaction(local, { ...t1!, id: 'txn_localonly0001' });
    removeTransaction(remote, t2!.id);
    remote.tombstones.push({ id: t2!.id, deletedAt: '2099-01-01T00:00:00.000Z' });
    const { merged } = mergeDocuments(null, local, remote);
    expect(getTransaction(merged, 'txn_localonly0001')).toBeDefined();
    expect(getTransaction(merged, t2!.id)).toBeUndefined();
  });
});

/**
 * Merge of two versions of a document that diverged (edited on two devices).
 *
 * With a common base (the version both started from), each record is compared on both sides:
 *   - changed on one side only → that side's version (including deletions)
 *   - changed on both → merged property by property; where both changed the same thing, the
 *     more recent edit (updatedAt) wins and is reported as a conflict. Properties that only
 *     make sense together (a transaction's amount, splits, category and transfer) count as one.
 *   - edited on one side, deleted on the other → the edit (nothing is silently lost)
 * Without a base (first sync between devices), records present on one side are kept,
 * unless the other side's tombstone shows a deletion newer than the record's last edit, and
 * the newer version of a record present on both wins whole.
 *
 * Merging records one by one can break what ties them together, so `mergeReferences.ts` then
 * restores or removes links and combines records that mean the same thing.
 */
import { iterateTransactions, putTransaction, type DocModel, type EntityMap } from '../model';
import type { Id, Transaction } from '../schema/types';
import { SETTINGS } from '../settings/registry';
import { repairReferences } from './mergeReferences';

export interface MergeConflict {
  collection: string;
  id: Id;
  /** Human-readable description of the record (e.g. payee and date). */
  label: string;
  resolution: 'kept-local' | 'kept-remote' | 'kept-edit-over-delete';
  /** What was done, when `resolution` doesn't say it all. */
  detail?: string;
}

export interface MergeResult {
  merged: DocModel;
  conflicts: MergeConflict[];
  /** Records taken from the other device's version. */
  fromRemote: number;
}

/** Structural equality ignoring key order (records are plain JSON). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

type Stamped = { id: Id; updatedAt?: string };

interface Context {
  conflicts: MergeConflict[];
  fromRemote: number;
  /** Deletion times from each side's tombstones (for base-less merges). */
  deletedLocal: Map<Id, string>;
  deletedRemote: Map<Id, string>;
  hasBase: boolean;
}

interface ListShape {
  /** The property that identifies an entry. */
  id: string;
  together?: readonly (readonly string[])[];
}

interface Collection<T> {
  name: string;
  label: (item: T) => string;
  /** Properties that are merged as one value. */
  together?: readonly (readonly (keyof T & string)[])[];
  /** Properties holding a list of records, merged entry by entry. */
  lists?: Partial<Record<keyof T & string, ListShape>>;
  /** Whether the other device's edit is the newer one, for records without `updatedAt`. */
  remoteNewer?: boolean;
}

type Fields = Record<string, unknown>;

/** Merges two edits of one record. `clashed` tells whether both changed the same thing. */
function mergeRecord(
  base: Fields,
  local: Fields,
  remote: Fields,
  remoteNewer: boolean,
  together: readonly (readonly string[])[] = [],
  lists: Record<string, ListShape | undefined> = {},
): { value: Fields; clashed: boolean } {
  const value: Fields = {};
  let clashed = false;
  const done = new Set(['updatedAt']);
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    if (done.has(key)) continue;
    const keys = together.find((g) => g.includes(key)) ?? [key];
    for (const k of keys) done.add(k);
    const pick = (side: Fields) => keys.map((k) => side[k]);
    const [b, l, r] = [pick(base), pick(local), pick(remote)];
    let winner = local;
    if (!deepEqual(l, r)) {
      const shape = lists[key];
      if (shape && Array.isArray(local[key]) && Array.isArray(remote[key])) {
        const list = mergeList(
          (base[key] ?? []) as Fields[],
          local[key] as Fields[],
          remote[key] as Fields[],
          shape,
          remoteNewer,
        );
        value[key] = list.value;
        clashed ||= list.clashed;
        continue;
      }
      if (deepEqual(b, l)) winner = remote;
      else if (!deepEqual(b, r)) {
        clashed = true;
        if (remoteNewer) winner = remote;
      }
    }
    for (const k of keys) if (winner[k] !== undefined) value[k] = winner[k];
  }
  const stamps = [local.updatedAt, remote.updatedAt].filter((x) => x !== undefined);
  if (stamps.length) value.updatedAt = stamps.sort().at(-1);
  return { value, clashed };
}

/** Merges a list of records entry by entry, in the newer edit's order. */
function mergeList(
  base: readonly Fields[],
  local: readonly Fields[],
  remote: readonly Fields[],
  { id: idKey, together }: ListShape,
  remoteNewer: boolean,
): { value: Fields[]; clashed: boolean } {
  const byId = (list: readonly Fields[]) => new Map(list.map((x) => [x[idKey], x]));
  const [b, l, r] = [byId(base), byId(local), byId(remote)];
  const value: Fields[] = [];
  let clashed = false;
  const order = remoteNewer ? [...r.keys(), ...l.keys()] : [...l.keys(), ...r.keys()];
  for (const id of new Set(order)) {
    const [bx, lx, rx] = [b.get(id), l.get(id), r.get(id)];
    if (lx && rx) {
      const entry = mergeRecord(bx ?? {}, lx, rx, remoteNewer, together);
      value.push(entry.value);
      clashed ||= entry.clashed;
    } else {
      // On one side only: added there, or deleted on the other (an edit beats a deletion).
      const present = (lx ?? rx) as Fields;
      if (bx && deepEqual(bx, present)) continue;
      if (bx) clashed = true;
      value.push(present);
    }
  }
  return { value, clashed };
}

function mergeMap<T extends Stamped>(
  { name: collection, label, together, lists, remoteNewer: newer }: Collection<T>,
  base: EntityMap<T> | undefined,
  local: EntityMap<T>,
  remote: EntityMap<T>,
  ctx: Context,
): EntityMap<T> {
  const out: EntityMap<T> = {};
  const ids = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base ?? {})]);
  for (const id of ids) {
    const b = base?.[id];
    const l = local[id];
    const r = remote[id];
    let pick: T | undefined;
    const report = (item: T, resolution: MergeConflict['resolution']) =>
      ctx.conflicts.push({ collection, id, label: label(item), resolution });
    if (l && r) {
      if (deepEqual(l, r)) pick = l;
      else if (b && deepEqual(b, l)) pick = r;
      else if (b && deepEqual(b, r)) pick = l;
      else {
        const remoteNewer = newer ?? (r.updatedAt ?? '') > (l.updatedAt ?? '');
        const kept = remoteNewer ? r : l;
        const { value, clashed } = b
          ? mergeRecord(b, l, r, remoteNewer, together, lists)
          : { value: kept, clashed: true };
        pick = value as T;
        if (clashed) report(l, remoteNewer ? 'kept-remote' : 'kept-local');
      }
    } else if (l || r) {
      const present = (l ?? r) as T;
      if (!ctx.hasBase) {
        // Deleted on the other side after this side's last edit → deleted.
        const deleted = (l ? ctx.deletedRemote : ctx.deletedLocal).get(id);
        if (!deleted || deleted <= (present.updatedAt ?? '')) pick = present;
      } else if (!b) pick = present;
      else if (!deepEqual(b, present)) {
        pick = present;
        report(present, 'kept-edit-over-delete');
      }
    }
    if (pick) {
      out[id] = pick;
      if (pick !== l && !deepEqual(pick, l)) ctx.fromRemote++;
    } else if (l) {
      ctx.fromRemote++; // a remote deletion applied here
    }
  }
  return out;
}

function flattenTransactions(doc: Pick<DocModel, 'transactions'>): EntityMap<Transaction> {
  const map: EntityMap<Transaction> = {};
  for (const t of iterateTransactions(doc)) map[t.id] = t;
  return map;
}

/**
 * Settings are merged one by one. They carry no edit time, so when both sides changed the
 * same one the local value wins; that is reported.
 */
function mergeSettings(
  base: DocModel['settings'] | undefined,
  local: DocModel['settings'],
  remote: DocModel['settings'],
  ctx: Context,
): DocModel['settings'] {
  const merge = (b: Fields | undefined, l: Fields, r: Fields, prefix: string): Fields => {
    const out: Fields = { ...l };
    for (const [key, value] of Object.entries(r)) {
      const path = prefix + key;
      if (path === 'budget') {
        out[key] = merge(
          b?.[key] as Fields | undefined,
          l[key] as Fields,
          value as Fields,
          'budget.',
        );
      } else if (!deepEqual(l[key], value)) {
        if (b && deepEqual(b[key], l[key])) out[key] = value;
        else if (!b || !deepEqual(b[key], value)) {
          const setting = SETTINGS.find((s) => s.key === path);
          ctx.conflicts.push({
            collection: 'settings',
            id: path,
            label: `Setting “${setting?.label ?? path}”`,
            resolution: 'kept-local',
          });
        }
      }
    }
    return out;
  };
  return merge(base, local, remote, '') as unknown as DocModel['settings'];
}

export function mergeDocuments(
  base: DocModel | null,
  local: DocModel,
  remote: DocModel,
): MergeResult {
  const tombstoneMap = (doc: DocModel) => new Map(doc.tombstones.map((t) => [t.id, t.deletedAt]));
  const ctx: Context = {
    conflicts: [],
    fromRemote: 0,
    deletedLocal: tombstoneMap(local),
    deletedRemote: tombstoneMap(remote),
    hasBase: base !== null,
  };
  const b = base ?? undefined;
  const named = (x: { name: string }) => x.name;

  const transactions = mergeMap(
    {
      name: 'transactions',
      label: (t) => `${t.date} ${t.payee || 'transaction'}`,
      together: [
        ['amount', 'splits', 'categoryId', 'transfer'],
        ['statementId', 'reconciled'],
      ],
    },
    b && flattenTransactions(b),
    flattenTransactions(local),
    flattenTransactions(remote),
    ctx,
  );
  const buckets: DocModel['transactions'] = {};
  for (const t of Object.values(transactions)) putTransaction({ transactions: buckets }, t);

  const merged: DocModel = {
    meta: { ...local.meta, revision: Math.max(local.meta.revision, remote.meta.revision) },
    settings: mergeSettings(b?.settings, local.settings, remote.settings, ctx),
    accounts: mergeMap(
      { name: 'accounts', label: named },
      b?.accounts,
      local.accounts,
      remote.accounts,
      ctx,
    ),
    categories: mergeMap(
      { name: 'categories', label: named, together: [['parentId', 'kind']] },
      b?.categories,
      local.categories,
      remote.categories,
      ctx,
    ),
    tags: mergeMap({ name: 'tags', label: named }, b?.tags, local.tags, remote.tags, ctx),
    transactions: buckets,
    balanceSnapshots: mergeMap(
      {
        name: 'balance updates',
        label: (s) => `balance on ${s.date}`,
        together: [['date', 'balance', 'source']],
      },
      b?.balanceSnapshots,
      local.balanceSnapshots,
      remote.balanceSnapshots,
      ctx,
    ),
    statements: mergeMap(
      {
        name: 'statements',
        label: (s) => `statement ending ${s.endDate}`,
        together: [
          ['startDate', 'endDate', 'openingBalance', 'closingBalance'],
          ['status', 'reconciledAt'],
        ],
      },
      b?.statements,
      local.statements,
      remote.statements,
      ctx,
    ),
    budgets: {
      template: {
        lines: mergeMap(
          {
            name: 'budget lines',
            label: (l) => l.name ?? 'budget line',
            remoteNewer: remote.budgets.template.updatedAt > local.budgets.template.updatedAt,
          },
          b?.budgets.template.lines,
          local.budgets.template.lines,
          remote.budgets.template.lines,
          ctx,
        ),
        updatedAt:
          [local.budgets.template.updatedAt, remote.budgets.template.updatedAt].sort().at(-1) ??
          local.budgets.template.updatedAt,
      },
      periods: mergeMap(
        {
          name: 'budgets',
          label: (p) => `${p.cadence} budget ${p.period}`,
          lists: { lines: { id: 'templateLineId', together: [['base', 'rollover']] } },
        },
        b?.budgets.periods,
        local.budgets.periods,
        remote.budgets.periods,
        ctx,
      ),
      custom: mergeMap(
        { name: 'custom budgets', label: named, lists: { lines: { id: 'id' } } },
        b?.budgets.custom,
        local.budgets.custom,
        remote.budgets.custom,
        ctx,
      ),
    },
    planner: {
      scenarios: mergeMap(
        { name: 'planner scenarios', label: named },
        b?.planner.scenarios,
        local.planner.scenarios,
        remote.planner.scenarios,
        ctx,
      ),
    },
    tombstones: [
      ...new Map([...remote.tombstones, ...local.tombstones].map((t) => [t.id, t])).values(),
    ],
  };
  repairReferences(merged, { base, local, remote }, ctx.conflicts);
  return { merged, conflicts: ctx.conflicts, fromRemote: ctx.fromRemote };
}

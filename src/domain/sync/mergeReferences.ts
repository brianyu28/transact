/**
 * The second half of a merge. Records were merged one by one, so the result can hold links
 * to records the other device deleted, transfers whose sides no longer match, category
 * loops, and two records for the same thing. Each is settled here and reported.
 */
import {
  getTransaction,
  iterateTransactions,
  putTransaction,
  removeTransaction,
  type DocModel,
  type EntityMap,
} from '../model';
import type { BudgetPeriod, BudgetTarget, Category, Id, Transaction } from '../schema/types';
import type { MergeConflict } from './merge';

export interface Versions {
  base: DocModel | null;
  local: DocModel;
  remote: DocModel;
}

const txnLabel = (t: Transaction) => `${t.date} ${t.payee || 'transaction'}`;
const newer = (a: { updatedAt: string }, b: { updatedAt: string }) => a.updatedAt > b.updatedAt;

/** Fixes `doc` in place. Its records may be shared with the inputs, so they are replaced, never edited. */
export function repairReferences(
  doc: DocModel,
  versions: Versions,
  conflicts: MergeConflict[],
): void {
  const repair = new Repair(doc, versions, conflicts);
  repair.restoreAccounts();
  repair.combineTags();
  repair.categories();
  repair.budgets();
  repair.balanceUpdates();
  repair.transfers();
  repair.transactions();
  // Kept records aren't deleted any more; an old tombstone could remove them in a later merge.
  doc.tombstones = doc.tombstones.filter((t) => !repair.exists(t.id));
}

class Repair {
  private readonly doc: DocModel;
  private readonly versions: Versions;
  private readonly conflicts: MergeConflict[];
  /** Tags combined into another one, with the tag that stands for them. */
  private replacedTags = new Map<Id, Id>();

  constructor(doc: DocModel, versions: Versions, conflicts: MergeConflict[]) {
    this.doc = doc;
    this.versions = versions;
    this.conflicts = conflicts;
  }

  /** Finds a record that the merge left out, in the version that still has it. */
  private find<T>(get: (doc: DocModel) => T | undefined): T | undefined {
    const { base, local, remote } = this.versions;
    return get(local) ?? get(remote) ?? (base ? get(base) : undefined);
  }

  /** Reports a choice, replacing what was reported on the same record before. */
  private report(conflict: MergeConflict): void {
    const i = this.conflicts.findIndex(
      (c) => c.collection === conflict.collection && c.id === conflict.id,
    );
    if (i === -1) this.conflicts.push(conflict);
    else this.conflicts[i] = conflict;
  }

  exists(id: Id): boolean {
    const { accounts, categories, tags, balanceSnapshots, statements, budgets, planner } = this.doc;
    return (
      [
        accounts,
        categories,
        tags,
        balanceSnapshots,
        statements,
        budgets.template.lines,
        budgets.periods,
        budgets.custom,
        planner.scenarios,
      ].some((map) => id in map) || getTransaction(this.doc, id) !== undefined
    );
  }

  /** An account that something still uses comes back. */
  restoreAccounts(): void {
    const { doc } = this;
    const used = new Set<Id>();
    for (const t of iterateTransactions(doc)) used.add(t.accountId);
    for (const s of [...Object.values(doc.balanceSnapshots), ...Object.values(doc.statements)])
      used.add(s.accountId);
    for (const id of used) {
      if (doc.accounts[id]) continue;
      const account = this.find((d) => d.accounts[id]);
      if (!account) continue;
      doc.accounts[id] = account;
      this.report({
        collection: 'accounts',
        id,
        label: account.name,
        resolution: 'kept-edit-over-delete',
        detail: 'restored, since it’s still in use',
      });
    }
  }

  /** Tags that define a custom budget come back; tags with the same name become one. */
  combineTags(): void {
    const { doc } = this;
    for (const budget of Object.values(doc.budgets.custom)) {
      for (const id of budget.match.tags) {
        const tag = doc.tags[id] ?? this.find((d) => d.tags[id]);
        if (!tag || doc.tags[id]) continue;
        doc.tags[id] = tag;
        this.report({
          collection: 'tags',
          id,
          label: tag.name,
          resolution: 'kept-edit-over-delete',
          detail: `restored, since “${budget.name}” uses it`,
        });
      }
    }
    const kept = new Map<string, Id>();
    const replaced = new Map<Id, Id>();
    // Tags from the common version first, then by id, so every device keeps the same one.
    const { base } = this.versions;
    const ids = Object.keys(doc.tags).sort(
      (a, b) =>
        Number(b in (base?.tags ?? {})) - Number(a in (base?.tags ?? {})) || (a < b ? -1 : 1),
    );
    for (const id of ids) {
      const name = doc.tags[id]?.name ?? '';
      const first = kept.get(name.toLowerCase());
      if (first === undefined) {
        kept.set(name.toLowerCase(), id);
        continue;
      }
      replaced.set(id, first);
      Reflect.deleteProperty(doc.tags, id);
      this.report({
        collection: 'tags',
        id: first,
        label: name,
        resolution: 'kept-local',
        detail: 'two tags with this name were combined',
      });
    }
    this.replacedTags = replaced;
    for (const [id, budget] of Object.entries(doc.budgets.custom)) {
      const tags = this.liveTags(budget.match.tags);
      // A budget needs a tag, so one naming only unknown tags is left for the integrity check.
      if (tags && tags.length > 0)
        doc.budgets.custom[id] = { ...budget, match: { ...budget.match, tags } };
    }
  }

  /** The tags that exist (combined ones replaced), or null when nothing changes. */
  private liveTags(tags: readonly Id[]): Id[] | null {
    if (tags.every((id) => id in this.doc.tags)) return null;
    return [...new Set(tags.map((id) => this.replacedTags.get(id) ?? id))].filter(
      (id) => id in this.doc.tags,
    );
  }

  /** The kind a category had through its top-level parent, in the version where it is found. */
  private kindOf(id: Id): Category['kind'] {
    return this.find((d) => {
      let category = d.categories[id];
      for (let i = 0; category?.parentId && i < 100; i++) {
        const parent: Category | undefined = d.categories[category.parentId];
        if (!parent) return undefined;
        category = parent;
      }
      return category;
    })?.kind;
  }

  /** Moves a category, keeping whether it counts as income when it reaches the top level. */
  private moveCategory(category: Category, parentId: Id | null, detail: string): void {
    const kind = this.kindOf(category.id);
    const moved: Category = { ...category, parentId };
    Reflect.deleteProperty(moved, 'kind');
    if (parentId === null && kind === 'income') moved.kind = kind;
    this.doc.categories[category.id] = moved;
    this.report({
      collection: 'categories',
      id: category.id,
      label: category.name,
      resolution: 'kept-edit-over-delete',
      detail,
    });
  }

  /** Lifts children of deleted categories, and undoes the older of two moves that form a loop. */
  categories(): void {
    const { categories } = this.doc;
    for (const category of Object.values(categories)) {
      if (category.parentId === null || categories[category.parentId]) continue;
      let parent: Id | null = category.parentId;
      const seen = new Set<Id>();
      while (parent !== null && !categories[parent] && !seen.has(parent)) {
        const missing: Id = parent;
        seen.add(missing);
        parent = this.find((d) => d.categories[missing])?.parentId ?? null;
      }
      this.moveCategory(
        category,
        parent !== null && categories[parent] ? parent : null,
        'moved up, since its parent was deleted',
      );
    }
    const base = this.versions.base?.categories ?? {};
    for (const id of Object.keys(categories)) {
      for (let loop = loopFrom(categories, id); loop; loop = loopFrom(categories, id)) {
        const moved = loop.filter((c) => c.parentId !== base[c.id]?.parentId);
        const oldest = [...(moved.length ? moved : loop)].sort((a, b) => (newer(a, b) ? 1 : -1))[0];
        if (!oldest) break;
        const previous = base[oldest.id]?.parentId ?? null;
        const back = previous !== null && previous !== oldest.parentId && categories[previous];
        this.moveCategory(oldest, back ? previous : null, 'moved back, to avoid a loop');
      }
    }
  }

  /** Whether a target still names a category, and the target without the deleted ones. */
  private liveTarget<T extends { target: BudgetTarget }>(line: T): T | null {
    if (line.target.kind !== 'categories') return line;
    const categoryIds = line.target.categoryIds.filter((id) => id in this.doc.categories);
    if (categoryIds.length === line.target.categoryIds.length) return line;
    return categoryIds.length ? { ...line, target: { kind: 'categories', categoryIds } } : null;
  }

  /** Drops deleted categories from budget lines, and keeps one budget per month and year. */
  budgets(): void {
    const { template, periods, custom } = this.doc.budgets;
    const live = <T extends { target: BudgetTarget }>(lines: readonly T[]) =>
      lines.flatMap((l) => this.liveTarget(l) ?? []);
    for (const [id, line] of Object.entries(template.lines)) {
      const next = this.liveTarget(line);
      if (next) template.lines[id] = next;
      else Reflect.deleteProperty(template.lines, id);
    }
    for (const [id, p] of Object.entries(periods)) periods[id] = { ...p, lines: live(p.lines) };
    for (const [id, c] of Object.entries(custom)) custom[id] = { ...c, lines: live(c.lines) };

    const byKey = new Map<string, BudgetPeriod>();
    for (const period of Object.values(periods)) {
      const key = `${period.cadence} ${period.period}`;
      const other = byKey.get(key);
      if (!other) {
        byKey.set(key, period);
        continue;
      }
      const [keep, drop] = newer(period, other) ? [period, other] : [other, period];
      // Lines added to one month only have no default behind them, so they'd be lost for good.
      const extra = drop.lines.filter(
        (l) =>
          !this.find((d) => d.budgets.template.lines[l.templateLineId]) &&
          !keep.lines.some((k) => k.templateLineId === l.templateLineId),
      );
      Reflect.deleteProperty(periods, drop.id);
      const combined = { ...keep, lines: [...keep.lines, ...extra] };
      periods[keep.id] = combined;
      byKey.set(key, combined);
      this.reportDuplicate('budgets', keep.id, `${period.cadence} budget ${period.period}`);
    }
  }

  private reportDuplicate(collection: string, id: Id, label: string): void {
    const { balanceSnapshots, budgets } = this.versions.local;
    this.report({
      collection,
      id,
      label,
      resolution: id in balanceSnapshots || id in budgets.periods ? 'kept-local' : 'kept-remote',
    });
  }

  /** One balance update per account and date: the newer. */
  balanceUpdates(): void {
    const { balanceSnapshots } = this.doc;
    const byKey = new Map<string, Id>();
    for (const snapshot of Object.values(balanceSnapshots)) {
      const key = `${snapshot.accountId} ${snapshot.date}`;
      const other = balanceSnapshots[byKey.get(key) ?? ''];
      if (!other) {
        byKey.set(key, snapshot.id);
        continue;
      }
      const [keep, drop] = newer(snapshot, other) ? [snapshot, other] : [other, snapshot];
      Reflect.deleteProperty(balanceSnapshots, drop.id);
      byKey.set(key, keep.id);
      if (keep.balance !== drop.balance)
        this.reportDuplicate('balance updates', keep.id, `balance on ${keep.date}`);
    }
  }

  /** Makes every transfer two linked transactions with opposite amounts in two accounts. */
  transfers(): void {
    const { doc } = this;
    for (const { id } of [...iterateTransactions(doc)]) {
      const t = getTransaction(doc, id);
      if (!t?.transfer) continue;
      const { peerId } = t.transfer;
      const peer = getTransaction(doc, peerId);
      if (!peer) this.restorePeer(t);
      else if (peer.transfer?.peerId !== id) this.unlink(t, peer);
      else if (id < peerId) this.matchSides(t, peer);
    }
  }

  /** The other side was deleted on one device while this one was edited on the other. */
  private restorePeer(t: Transaction): void {
    const peerId = t.transfer?.peerId ?? '';
    const peer = this.find((d) => {
      const p = getTransaction(d, peerId);
      return p?.transfer?.peerId === t.id && getTransaction(d, t.id) ? p : undefined;
    });
    if (peer) {
      putTransaction(this.doc, peer);
      if (!this.doc.accounts[peer.accountId]) this.restoreAccounts();
      this.matchSides(t, peer);
    } else this.withoutTransfer(t);
  }

  private withoutTransfer(t: Transaction): void {
    const next = { ...t };
    Reflect.deleteProperty(next, 'transfer');
    putTransaction(this.doc, next);
  }

  /**
   * `t` says it is a transfer with `peer`, but the edit that won on `peer` ended that. Where
   * that edit was made, `t` no longer exists (or never did), so it goes.
   */
  private unlink(t: Transaction, peer: Transaction): void {
    const { local, remote } = this.versions;
    const endedIn = (d: DocModel) => {
      const p = getTransaction(d, peer.id);
      return (
        p !== undefined && p.transfer?.peerId === peer.transfer?.peerId && !getTransaction(d, t.id)
      );
    };
    const side = endedIn(local) ? 'kept-local' : endedIn(remote) ? 'kept-remote' : null;
    if (!side) {
      this.withoutTransfer(t);
      return;
    }
    removeTransaction(this.doc, t.id);
    this.report({
      collection: 'transactions',
      id: t.id,
      label: txnLabel(t),
      resolution: side,
      detail: 'removed, since its other side is no longer this transfer',
    });
  }

  /** Both sides take the amount, and if need be the accounts, of the more recent edit. */
  private matchSides(t: Transaction, peer: Transaction): void {
    const { local, remote } = this.versions;
    const [lead, other] = newer(peer, t) ? [peer, t] : [t, peer];
    if (other.amount !== -lead.amount || other.splits || other.categoryId) {
      const next = { ...other, amount: -lead.amount };
      Reflect.deleteProperty(next, 'splits');
      Reflect.deleteProperty(next, 'categoryId');
      putTransaction(this.doc, next);
    }
    if (t.accountId !== peer.accountId) return;
    // Each device moved a side into the other's account: use one device's pair.
    const sides = (d: DocModel) =>
      [getTransaction(d, lead.id), getTransaction(d, other.id)] as const;
    const pairs = [sides(local), sides(remote)].filter(
      (p): p is readonly [Transaction, Transaction] =>
        p[0] !== undefined && p[1] !== undefined && p[0].accountId !== p[1].accountId,
    );
    const latest = (p: readonly [Transaction, Transaction]) =>
      newer(p[0], p[1]) ? p[0].updatedAt : p[1].updatedAt;
    const [pair] = pairs.sort((a, b) => (latest(a) > latest(b) ? -1 : 1));
    if (!pair) return;
    for (const side of pair) {
      const now = getTransaction(this.doc, side.id);
      if (now) putTransaction(this.doc, { ...now, accountId: side.accountId });
    }
    this.report({
      collection: 'transactions',
      id: lead.id,
      label: txnLabel(lead),
      resolution: getTransaction(local, lead.id) === pair[0] ? 'kept-local' : 'kept-remote',
    });
  }

  /** Removes links from transactions to deleted statements, categories and tags. */
  transactions(): void {
    const { doc } = this;
    for (const t of [...iterateTransactions(doc)]) {
      let next = t;
      const drop = (key: 'statementId' | 'reconciled' | 'categoryId') => {
        next = { ...next };
        Reflect.deleteProperty(next, key);
      };
      if (t.statementId && doc.statements[t.statementId]?.accountId !== t.accountId) {
        drop('statementId');
        drop('reconciled');
      }
      let uncategorized = false;
      if (t.categoryId && !doc.categories[t.categoryId]) {
        drop('categoryId');
        uncategorized = true;
      }
      const tags = t.tags && this.liveTags(t.tags);
      if (tags) next = withTags(next, tags);
      const splits = t.splits?.map((s) => {
        let split = s;
        const live = s.tags && this.liveTags(s.tags);
        if (live) split = withTags(split, live);
        if (s.categoryId && !doc.categories[s.categoryId]) {
          split = { ...split };
          Reflect.deleteProperty(split, 'categoryId');
          uncategorized = true;
        }
        return split;
      });
      if (splits?.some((s, i) => s !== t.splits?.[i])) next = { ...next, splits };
      if (next !== t) putTransaction(doc, next);
      if (uncategorized)
        this.report({
          collection: 'transactions',
          id: t.id,
          label: txnLabel(t),
          resolution: 'kept-edit-over-delete',
          detail: 'uncategorized, since its category was deleted',
        });
    }
  }
}

function withTags<T extends { tags?: Id[] | undefined }>(item: T, tags: Id[]): T {
  const next = { ...item, tags };
  if (tags.length === 0) Reflect.deleteProperty(next, 'tags');
  return next;
}

/** The categories in the loop that `id` belongs to, if any. */
function loopFrom(categories: EntityMap<Category>, id: Id): Category[] | null {
  const loop: Category[] = [];
  const seen = new Set<Id>();
  for (let c = categories[id]; c; c = c.parentId ? categories[c.parentId] : undefined) {
    if (seen.has(c.id)) return c.id === id ? loop : null;
    seen.add(c.id);
    loop.push(c);
  }
  return null;
}

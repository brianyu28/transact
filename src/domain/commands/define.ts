/**
 * Commands are the only way the UI changes a document. Each is a named, pure function
 * that mutates an Immer draft; the store records the resulting patches for undo/redo
 * and incremental index updates.
 */
import type { Draft } from 'immer';
import { isISODate, type ISODate } from '@/lib/date';
import type { IdKind } from '@/lib/id';
import type { DocModel } from '../model';
import { LIMITS } from '../schema/limits';
import type { Id } from '../schema/types';

export interface CommandContext {
  /** ISO timestamp for `updatedAt` / `createdAt` / tombstones. */
  now: string;
  newId: (kind: IdKind) => Id;
}

export interface CommandDef<P, R> {
  /** Human-readable label, shown e.g. as "Undo <label>". */
  label: string;
  run: (draft: Draft<DocModel>, payload: P, ctx: CommandContext) => R;
}

export function defineCommand<P, R = void>(def: CommandDef<P, R>): CommandDef<P, R> {
  return def;
}

/** Thrown for invalid commands (unknown ids, broken invariants). Leaves the document unchanged. */
export class CommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandError';
  }
}

export function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new CommandError(`${what} not found`);
  return value;
}

/** Trims text and rejects it when it's longer than the file format can store. */
export function checkText(value: string, what: string, max: number): string {
  const text = value.trim();
  if (text.length > max)
    throw new CommandError(
      `${what} is too long (at most ${max.toLocaleString('en-US')} characters).`,
    );
  return text;
}

/** Like `checkText` for a name, which can't be blank either. */
export function checkName(value: string, what: string): string {
  const name = checkText(value, what, LIMITS.name);
  if (!name) throw new CommandError(`${what} is required.`);
  return name;
}

/** Trims a note, returning undefined for a blank one (so the field is omitted). */
export function checkNote(value: string | undefined): string | undefined {
  return checkText(value ?? '', 'The note', LIMITS.note) || undefined;
}

/** Rejects dates the file format can't store, and years typed with two digits ("0026"). */
export function checkDate(value: ISODate): ISODate {
  if (!isISODate(value)) throw new CommandError('That date isn’t valid.');
  if (value < '1000') throw new CommandError('Enter the year with four digits.');
  return value;
}

/**
 * Applies a set of changes where `undefined` means "remove the field" (fields are
 * omitted rather than stored as defaults).
 */
export function applyChanges<T extends object>(
  target: T,
  changes: { [K in keyof T]?: T[K] | undefined },
): void {
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined || value === false || (Array.isArray(value) && value.length === 0)) {
      Reflect.deleteProperty(target, key);
    } else {
      (target as Record<string, unknown>)[key] = value;
    }
  }
}

export function tombstone(draft: Draft<DocModel>, id: Id, now: string): void {
  draft.tombstones.push({ id, deletedAt: now });
}

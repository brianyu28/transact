/**
 * Working copies: every open document is saved to IndexedDB on each change (debounced), so
 * nothing is lost if the tab closes before the user saves to their file. There is one per
 * file, so tabs with different files don't overwrite each other's. A copy holds the same
 * encoded bytes as the file, so an encrypted file stays encrypted at rest.
 */
import {
  clear,
  createStore,
  del,
  entries,
  get,
  keys,
  set,
  setMany,
  type UseStore,
} from 'idb-keyval';
import type { SourceDescriptor, VersionToken } from './types';

export interface WorkingCopy {
  bytes: Uint8Array;
  fileId: string;
  /** Revision of the file this copy was loaded from / last saved to. */
  baseRevision: number;
  /** `savedAt` of that version (absent in copies written by older builds). */
  baseSavedAt?: string | null;
  baseVersion: VersionToken;
  /** null for a new file that has never been saved. */
  source: SourceDescriptor | null;
  /** Has changes not yet saved to the file. */
  dirty: boolean;
  updatedAt: string;
}

let store: UseStore | undefined;
const db = () => (store ??= createStore('transact', 'kv'));

/** Before copies were kept per file there was a single one, under this key. */
const SINGLE_COPY = 'working-copy';
const COPY_PREFIX = 'working-copy:';
const copyKey = (fileId: string) => `${COPY_PREFIX}${fileId}`;
/** Id of the file most recently worked on, restored when the app starts. */
const LAST_OPEN = 'last-open';
/** Copies with unsaved edits that couldn't be read, kept so the user can download them. */
const UNREADABLE_PREFIX = 'unreadable-copy:';
const handleKey = (fileId: string) => `handle:${fileId}`;
const RECENT = 'recent';

export interface RecentFile {
  fileId: string;
  source: SourceDescriptor;
}

/** A remembered (non-extractable) decryption key for one file on this device. */
export interface StoredKey {
  key: CryptoKey;
  salt: Uint8Array;
  iterations: number;
}

const keyKey = (fileId: string) => `key:${fileId}`;
const baseKey = (fileId: string) => `base:${fileId}`;

export const workingCopyStore = {
  load: (fileId: string) => get<WorkingCopy>(copyKey(fileId), db()),
  save: (copy: WorkingCopy) =>
    setMany(
      [
        [copyKey(copy.fileId), copy],
        [LAST_OPEN, copy.fileId],
      ],
      db(),
    ),
  remove: (fileId: string) => del(copyKey(fileId), db()),

  loadLastOpen: () => get<string>(LAST_OPEN, db()),
  clearLastOpen: () => del(LAST_OPEN, db()),

  /** Every working copy, and the unreadable ones set aside. */
  async list(): Promise<{ copy: WorkingCopy; unreadable: boolean }[]> {
    const all = await entries<IDBValidKey, unknown>(db());
    return all.flatMap(([key, value]) => {
      if (typeof key !== 'string') return [];
      const unreadable = key.startsWith(UNREADABLE_PREFIX);
      return unreadable || key.startsWith(COPY_PREFIX)
        ? [{ copy: value as WorkingCopy, unreadable }]
        : [];
    });
  },

  /** Moves a copy that can't be read out of the way, so opening its file doesn't replace it. */
  async setAside(copy: WorkingCopy): Promise<void> {
    await set(`${UNREADABLE_PREFIX}${copy.fileId}`, copy, db());
    await del(copyKey(copy.fileId), db());
  },
  removeUnreadable: (fileId: string) => del(`${UNREADABLE_PREFIX}${fileId}`, db()),

  /** Moves the single copy kept by older versions of the app to its own key. */
  async adoptSingleCopy(): Promise<void> {
    const old = await get<WorkingCopy>(SINGLE_COPY, db());
    if (!old) return;
    const current = await get<WorkingCopy>(copyKey(old.fileId), db());
    if (!current || current.updatedAt < old.updatedAt) await workingCopyStore.save(old);
    await del(SINGLE_COPY, db());
  },

  loadHandle: (fileId: string) => get<unknown>(handleKey(fileId), db()),
  saveHandle: (fileId: string, handle: unknown) => set(handleKey(fileId), handle, db()),

  loadRecent: () => get<RecentFile>(RECENT, db()),

  /** Encryption keys remembered on this device ("Remember on this device"). */
  loadKey: (fileId: string) => get<StoredKey>(keyKey(fileId), db()),
  saveKey: (fileId: string, key: StoredKey) => set(keyKey(fileId), key, db()),
  deleteKey: (fileId: string) => del(keyKey(fileId), db()),

  /**
   * The file as last read from or written to storage: the common base for merging when
   * another device changed the file too. Stored as file bytes (encrypted if the file is).
   */
  loadBase: (fileId: string) => get<Uint8Array>(baseKey(fileId), db()),
  saveBase: (fileId: string, bytes: Uint8Array) => set(baseKey(fileId), bytes, db()),
  deleteBase: (fileId: string) => del(baseKey(fileId), db()),
  /**
   * Removes the merge base of every file that has no working copy, except `keepFileId`. A base
   * is a full copy of a file, so it shouldn't outlive its use here.
   */
  async pruneBases(keepFileId?: string): Promise<void> {
    const all = (await keys(db())).filter((k) => typeof k === 'string');
    const stale = all.filter((k) => {
      if (!k.startsWith('base:')) return false;
      const fileId = k.slice('base:'.length);
      return fileId !== keepFileId && !all.includes(copyKey(fileId));
    });
    await Promise.all(stale.map((k) => del(k, db())));
  },
  saveRecent: (recent: RecentFile) => set(RECENT, recent, db()),

  /** Removes everything Transact stores in this browser's IndexedDB. */
  clearAll: () => clear(db()),
};

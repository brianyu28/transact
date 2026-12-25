/**
 * File session: which file is open, where it came from, and the open/save/close flows.
 * Coordinates the document store, the I/O worker, encryption, storage adapters and the
 * IndexedDB working copy. UI components call these actions and render the resulting state.
 *
 * Bytes in storage (files, the working copy, the merge base) are either plaintext
 * Transact JSON or, when encryption is on, an encrypted envelope around it.
 */
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { DocModel } from '@/domain/model';
import { createEmptyDocument } from '@/domain/schema/defaults';
import { describeLoadError, type LoadError } from '@/domain/schema/loadError';
import type { IntegrityIssue } from '@/domain/schema/integrity';
import { mergeDocuments, type MergeConflict } from '@/domain/sync/merge';
import { today } from '@/lib/date';
import { displayFileName } from '@/lib/format';
import { newId } from '@/lib/id';
import { adapterFor, preferredAdapter } from '@/persistence/adapters';
import {
  completeDropboxSignIn,
  disconnectDropbox,
  downloadDropboxFile,
  dropboxState,
  setDropboxAppKey,
} from '@/persistence/adapters/dropbox';
import { downloadAdapter } from '@/persistence/adapters/download';
import {
  DEFAULT_ITERATIONS,
  decryptFile,
  deriveKey,
  encryptFile,
  envelopeSalt,
  randomSalt,
  readEnvelope,
  type EncryptionInfo,
  type Envelope,
} from '@/persistence/codec/crypto';
import { io } from '@/persistence/io';
import {
  FILE_EXTENSION,
  type AdapterKind,
  type OpenedFile,
  type SourceDescriptor,
  type VersionToken,
} from '@/persistence/types';
import { workingCopyStore, type RecentFile, type WorkingCopy } from '@/persistence/workingCopy';
import { docStore, selectIsDirty } from './docStore';
import { commitPendingEdits } from './pendingEdits';
import { tabLock } from './tabLock';

export type Notice =
  | { kind: 'restored'; updatedAt: string }
  | { kind: 'migrated'; fromVersion: number; fileName: string; originalBytes: Uint8Array }
  | {
      kind: 'repaired';
      repairs: IntegrityIssue[];
      fileName: string;
      originalBytes: Uint8Array;
    }
  | { kind: 'integrity'; issues: IntegrityIssue[] }
  | { kind: 'merged'; fromRemote: number; conflicts: MergeConflict[] }
  | { kind: 'reloaded'; savedAt: string | null }
  | { kind: 'encryption'; message: string }
  | { kind: 'dropbox-connected' }
  | { kind: 'backup-failed'; message: string }
  | { kind: 'error'; title: string; message: string };

/** Another copy of the file changed since we last read or wrote it. */
export interface Conflict {
  origin: 'save' | 'open';
  remoteBytes: Uint8Array;
  /** Version of the other copy (so a merged save can be checked against it). */
  remoteVersion: VersionToken;
  remoteRevision: number | null;
  remoteSavedAt: string | null;
  /** For `open` conflicts: the newly opened file, so "take theirs" can load it. */
  opened?: OpenedFile;
}

/** An encrypted file waiting for its passphrase. */
export interface Locked {
  fileName: string;
  envelope: Envelope;
  /** Continues loading once decrypted. */
  resume: (plaintext: Uint8Array, encryption: EncryptionInfo) => Promise<void>;
}

/**
 * The open file is encrypted, but a copy of it that isn't encrypted is about to be loaded
 * or merged. Nothing proceeds until the user answers: if they didn't turn encryption off
 * themselves, someone else may have replaced the file.
 */
export interface UnencryptedCopy {
  fileName: string;
  /** `load` replaces the document (and turns encryption off); `merge` merges its changes in. */
  action: 'load' | 'merge';
  resolve: (proceed: boolean) => void;
}

/** The file is open in another tab. Nothing proceeds until the user answers. */
export interface OpenElsewhere {
  fileName: string;
  resolve: (useHere: boolean) => void;
}

/** Unsaved edits kept in this browser for a file that isn't open. */
export interface Backup {
  fileId: string;
  fileName: string;
  updatedAt: string;
  /** The copy is damaged: it can only be downloaded as it is. */
  unreadable: boolean;
}

export interface SessionState {
  status: 'booting' | 'empty' | 'loading' | 'ready';
  source: SourceDescriptor | null;
  baseVersion: VersionToken;
  /** Revision of the file as last read from or written to storage. */
  baseRevision: number;
  /** `savedAt` of that same version: two devices can both write revision N. */
  baseSavedAt: string | null;
  saving: boolean;
  lastSavedAt: string | null;
  conflict: Conflict | null;
  notices: Notice[];
  /** Error from the last failed open, shown on the welcome screen. */
  loadError: { fileName: string; message: string } | null;
  recent: RecentFile | null;
  /** Set while the open file is encrypted (the key never leaves memory / IndexedDB). */
  encryption: EncryptionInfo | null;
  locked: Locked | null;
  unencryptedCopy: UnencryptedCopy | null;
  openElsewhere: OpenElsewhere | null;
  /** Offered on the welcome screen. */
  backups: Backup[];
  /** Name of the file another tab just took over from this one. */
  movedToOtherTab: string | null;
  /** Size in bytes of the open document as it is (or would be) saved, encryption included. */
  fileSize: number | null;
}

const DEVICE_ID_KEY = 'transact:device-id';
/** The file open in this tab, so a reload restores the same one (sessionStorage is per tab). */
const OPEN_FILE_KEY = 'transact:open-file';
const UNTITLED = 'Untitled file';
const WORKING_COPY_DEBOUNCE_MS = 500;
/** How long to wait at startup for this tab's previous page to let go of the file. */
const RELOAD_WAIT_MS = 1000;

function deviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = newId('device');
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

const initialState: SessionState = {
  status: 'booting',
  source: null,
  baseVersion: {},
  baseRevision: 0,
  baseSavedAt: null,
  saving: false,
  lastSavedAt: null,
  conflict: null,
  notices: [],
  loadError: null,
  recent: null,
  encryption: null,
  locked: null,
  unencryptedCopy: null,
  openElsewhere: null,
  backups: [],
  movedToOtherTab: null,
  fileSize: null,
};

export const sessionStore = createStore<SessionState>()(() => initialState);

export function useSession<T>(selector: (state: SessionState) => T): T {
  return useStore(sessionStore, selector);
}

const set = (partial: Partial<SessionState>) => {
  sessionStore.setState(partial);
};
const get = () => sessionStore.getState();
const addNotice = (notice: Notice) => {
  set({ notices: [...get().notices.filter((n) => n.kind !== notice.kind), notice] });
};

// ── Codec (encryption) ────────────────────────────────────────────────────────

/**
 * Storage bytes → plaintext, using the current key or one remembered on this device.
 * Returns null (with `envelope`) when the passphrase is needed.
 */
async function unwrap(
  bytes: Uint8Array,
  likelyKey: EncryptionInfo | null = null,
): Promise<{ plain: Uint8Array; encryption: EncryptionInfo | null } | { envelope: Envelope }> {
  const envelope = readEnvelope(bytes);
  if (!envelope) return { plain: bytes, encryption: null };
  const salt = envelopeSalt(envelope);
  const candidates: EncryptionInfo[] = [];
  if (likelyKey) candidates.push(likelyKey);
  const current = get().encryption;
  if (current) candidates.push(current);
  const stored = await workingCopyStore.loadKey(envelope.fileId).catch(() => undefined);
  if (stored) candidates.push(stored);
  for (const info of candidates) {
    try {
      const plain = await decryptFile(envelope, info.key);
      return { plain, encryption: { key: info.key, salt, iterations: envelope.kdf.iterations } };
    } catch {
      // try the next key
    }
  }
  return { envelope };
}

/** Decodes storage bytes, asking for the passphrase if needed; calls `onLoaded` with the result. */
async function decodeStorage(
  bytes: Uint8Array,
  fileName: string,
  onLoaded: (plain: Uint8Array, encryption: EncryptionInfo | null) => Promise<void>,
  likelyKey: EncryptionInfo | null = null,
): Promise<void> {
  const result = await unwrap(bytes, likelyKey);
  if ('plain' in result) {
    await onLoaded(result.plain, result.encryption);
    return;
  }
  set({ locked: { fileName, envelope: result.envelope, resume: onLoaded } });
}

// ── Unencrypted copies of an encrypted file ──────────────────────────────────

/**
 * Whether loading `fileId` unencrypted would turn encryption off for the open file. An
 * encrypted file must never become unencrypted without the user saying so: anyone who can
 * write the file (e.g. with access to the user's Dropbox) could otherwise replace it with
 * an unencrypted copy and have every later save written in the clear.
 */
function dropsEncryption(fileId: string): boolean {
  return get().encryption !== null && docStore.getState().doc?.meta.fileId === fileId;
}

function isEncryptedBytes(bytes: Uint8Array): boolean {
  try {
    return readEnvelope(bytes) !== null;
  } catch {
    return true; // a damaged envelope is still not a plaintext file
  }
}

/** Asks whether to go ahead with an unencrypted copy of the open encrypted file. */
function confirmUnencryptedCopy(fileName: string, action: UnencryptedCopy['action']) {
  get().unencryptedCopy?.resolve(false);
  return new Promise<boolean>((resolve) => {
    set({
      unencryptedCopy: {
        fileName,
        action,
        resolve: (proceed) => {
          set({ unencryptedCopy: null });
          resolve(proceed);
        },
      },
    });
  });
}

/** Whether a storage location is the one the open document is saved to. */
function isOpenFile(descriptor: SourceDescriptor): boolean {
  const { source } = get();
  return (
    source !== null &&
    source.kind === descriptor.kind &&
    source.name === descriptor.name &&
    source.path === descriptor.path
  );
}

/**
 * The user kept the encrypted document instead of an unencrypted copy. If that copy is the
 * open file's own storage, the next save overwrites it, encrypted again.
 */
function keepEncrypted(opened: OpenedFile, remoteRevision: number, remoteSavedAt: string | null) {
  set({ status: 'ready' });
  if (!isOpenFile(opened.descriptor)) return;
  set({
    baseVersion: opened.version,
    baseRevision: Math.max(get().baseRevision, remoteRevision),
    baseSavedAt: remoteSavedAt,
  });
  docStore.getState().markDirty();
  addNotice({
    kind: 'encryption',
    message: 'Kept your encrypted version. Save to replace the unencrypted file with it.',
  });
}

// ── Working copy ──────────────────────────────────────────────────────────────

/** Bumped whenever a different document is loaded or closed; async work checks it before applying. */
let generation = 0;

/** Whether a stored version is the one this document is based on (only touched, not changed). */
function isBaseVersion(header: { revision: number | null; savedAt: string | null }): boolean {
  const { baseRevision, baseSavedAt } = get();
  return header.revision === baseRevision && header.savedAt === baseSavedAt;
}

let workingCopyTimer: ReturnType<typeof setTimeout> | undefined;
let workingCopyWrite: Promise<unknown> = Promise.resolve();
let backupFailed = false;

/** Bytes just read from or written to storage, so the same content needn't be encoded again. */
interface Encoded {
  bytes: Uint8Array;
  contentId: number;
  encryption: EncryptionInfo | null;
}

/**
 * Writes the working copy now (serialized so writes never interleave). Resolves false if it
 * couldn't be written; the user is told, because closing the tab would then lose edits.
 */
function flushWorkingCopy(encoded?: Encoded): Promise<boolean> {
  clearTimeout(workingCopyTimer);
  workingCopyTimer = undefined;
  const write = workingCopyWrite.then(async () => {
    const { doc, contentId } = docStore.getState();
    if (!doc) return;
    const { source, baseRevision, baseSavedAt, baseVersion, encryption } = get();
    const dirty = selectIsDirty(docStore.getState());
    const startedIn = generation;
    const bytes =
      encoded?.contentId === contentId && encoded.encryption === encryption
        ? encoded.bytes
        : await io.encode(doc, { encryption });
    if (startedIn !== generation) return; // another document is open now: its own flush follows
    set({ fileSize: bytes.length });
    await workingCopyStore.save({
      bytes,
      fileId: doc.meta.fileId,
      baseRevision,
      baseSavedAt,
      baseVersion,
      source,
      dirty,
      updatedAt: new Date().toISOString(),
    });
  });
  // Recover here, so one failed write doesn't reject every later one.
  const stored = write.then(
    () => {
      if (backupFailed) session.dismissNotice('backup-failed');
      backupFailed = false;
      return true;
    },
    (err: unknown) => {
      console.error('Failed to save working copy', err);
      backupFailed = true;
      addNotice({ kind: 'backup-failed', message: errorMessage(err) });
      return false;
    },
  );
  workingCopyWrite = stored;
  return stored;
}

function scheduleWorkingCopy() {
  clearTimeout(workingCopyTimer);
  workingCopyTimer = setTimeout(() => void flushWorkingCopy(), WORKING_COPY_DEBOUNCE_MS);
}

let subscribed = false;
function subscribeToEdits() {
  if (subscribed) return;
  subscribed = true;
  docStore.subscribe((state, prev) => {
    if (
      state.doc &&
      (state.editSeq !== prev.editSeq || state.savedContentId !== prev.savedContentId)
    ) {
      scheduleWorkingCopy();
    }
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      // Flush promptly when the page is hidden or closed (mobile browsers may not return).
      if (document.visibilityState === 'hidden' && workingCopyTimer) void flushWorkingCopy();
      // Back in view: see whether another device changed the file meanwhile.
      if (document.visibilityState === 'visible') void session.checkForChanges();
    });
    // Mobile browsers and installed apps don't always report a resume as a visibility change:
    // also check when the page is restored from the back/forward cache, regains focus, or
    // comes back online (a check made while offline fails).
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) void session.checkForChanges();
    });
    window.addEventListener('focus', () => void session.checkForChanges());
    window.addEventListener('online', () => void session.checkForChanges());
    window.addEventListener('beforeunload', (e) => {
      if (backupFailed && selectIsDirty(docStore.getState())) e.preventDefault();
    });
  }
  tabLock.listen({ requested: (fileId) => void handOver(fileId), lost: letGo });
}

/** The check in progress, so overlapping triggers (focus + visibility) share one request. */
let changeCheck: Promise<void> | null = null;
let changeCheckRetry: ReturnType<typeof setTimeout> | undefined;
const CHANGE_CHECK_RETRY_MS = 5000;

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Back to the open document, or the welcome screen if there is none. */
function settle() {
  if (docStore.getState().doc) set({ status: 'ready' });
  else {
    set({ status: 'empty' });
    void refreshBackups();
  }
}

/** Lists unsaved edits kept for files that aren't open in any tab. */
async function refreshBackups() {
  const [copies, elsewhere] = await Promise.all([workingCopyStore.list(), tabLock.heldElsewhere()]);
  const openId = docStore.getState().doc?.meta.fileId;
  set({
    backups: copies
      .filter(({ copy }) => copy.dirty && copy.fileId !== openId && !elsewhere.has(copy.fileId))
      .map(({ copy, unreadable }) => ({
        fileId: copy.fileId,
        fileName: copy.source?.name ?? UNTITLED,
        updatedAt: copy.updatedAt,
        unreadable,
      })),
  });
}

/** Claims a file for this tab, asking first if another tab has it. False if the user declines. */
async function claimFile(fileId: string, fileName: string, waitMs = 0): Promise<boolean> {
  if (await tabLock.acquire(fileId, waitMs)) return true;
  get().openElsewhere?.resolve(false);
  const useHere = await new Promise<boolean>((resolve) => {
    set({
      openElsewhere: {
        fileName,
        resolve: (answer) => {
          set({ openElsewhere: null });
          resolve(answer);
        },
      },
    });
  });
  if (useHere) await tabLock.takeOver(fileId);
  return useHere;
}

/** Another tab wants this file: save everything to the working copy, then stop using it. */
async function handOver(fileId: string) {
  if (docStore.getState().doc?.meta.fileId === fileId) {
    commitPendingEdits();
    // Now as well as after the save, in case the other tab stops waiting for a slow one.
    void flushWorkingCopy();
    if (get().saving) await activeSave;
    if (!(await flushWorkingCopy())) return; // the edits are only here
  }
  letGo(fileId);
}

/** Stops using a file that now belongs to another tab, leaving its working copy alone. */
function letGo(fileId: string) {
  const { doc } = docStore.getState();
  if (doc?.meta.fileId === fileId && !backupFailed) {
    clearTimeout(workingCopyTimer);
    workingCopyTimer = undefined;
    generation++;
    const movedToOtherTab = get().source?.name ?? UNTITLED;
    docStore.getState().unload();
    get().unencryptedCopy?.resolve(false);
    set({ ...initialState, status: 'empty', recent: get().recent, movedToOtherTab });
  } else if (!doc && get().locked) {
    session.cancelUnlock();
  }
  tabLock.release(fileId);
}

function openDocument(
  doc: DocModel,
  sessionPatch: Partial<SessionState>,
  options: { dirty?: boolean; bytes?: Uint8Array } = {},
) {
  const previousId = docStore.getState().doc?.meta.fileId;
  const { fileId } = doc.meta;
  generation++;
  docStore.getState().load(doc, options);
  set({
    status: 'ready',
    conflict: null,
    notices: [],
    loadError: null,
    movedToOtherTab: null,
    backups: [],
    // A save still running belongs to the previous document.
    saving: false,
    lastSavedAt: doc.meta.savedAt,
    baseRevision: doc.meta.revision,
    baseSavedAt: doc.meta.savedAt,
    baseVersion: {},
    ...sessionPatch,
  });
  sessionStorage.setItem(OPEN_FILE_KEY, fileId);
  const { encryption } = get();
  const { contentId } = docStore.getState();
  void flushWorkingCopy(options.bytes && { bytes: options.bytes, contentId, encryption })
    .then(() => removeStaleCopies(previousId))
    .catch((err: unknown) => {
      console.warn('Could not remove old local copies', err);
    });
}

/**
 * Removes local copies that are no longer needed: the previous document's (its edits were
 * saved, or the user chose to discard them) and clean ones no tab has open. Copies with
 * unsaved edits stay until the user restores or discards them.
 */
async function removeStaleCopies(previousId?: string) {
  const openId = () => docStore.getState().doc?.meta.fileId;
  if (previousId !== undefined && previousId !== openId())
    await workingCopyStore.remove(previousId);
  const elsewhere = await tabLock.heldElsewhere();
  for (const { copy, unreadable } of await workingCopyStore.list()) {
    if (!copy.dirty && !unreadable && copy.fileId !== openId() && !elsewhere.has(copy.fileId))
      await workingCopyStore.remove(copy.fileId);
  }
  const current = openId();
  if (current === undefined) return;
  tabLock.releaseOthers(current);
  await workingCopyStore.pruneBases(current);
}

/** Opens a working copy, asking for its passphrase or for the tab that has it if needed. */
async function restoreCopy(kept: WorkingCopy, waitMs = 0): Promise<void> {
  const fileName = kept.source?.name ?? UNTITLED;
  if (!(await claimFile(kept.fileId, fileName, waitMs))) {
    settle();
    return;
  }
  // Another tab may have written it while handing the file over.
  const copy = (await workingCopyStore.load(kept.fileId)) ?? kept;
  await decodeStorage(copy.bytes, fileName, async (plain, encryption) => {
    const result = await io.decode(plain);
    if (!result.ok) {
      if (copy.dirty) await workingCopyStore.setAside(copy);
      set({ loadError: { fileName, message: describeLoadError(result.error) } });
      settle();
      return;
    }
    openCopy(
      copy,
      result.model,
      encryption,
      result.migrated.length > 0 || result.repairs.length > 0,
    );
    if (result.repairs.length > 0) {
      addNotice({
        kind: 'repaired',
        repairs: result.repairs,
        fileName: copy.source?.name ?? suggestedName(),
        originalBytes: copy.bytes,
      });
    }
    // The file may have changed elsewhere while the app was closed.
    void session.checkForChanges();
  });
}

function openCopy(
  copy: WorkingCopy,
  model: DocModel,
  encryption: EncryptionInfo | null,
  changedOnLoad = false,
) {
  openDocument(
    model,
    {
      encryption,
      source: copy.source,
      baseRevision: copy.baseRevision,
      // Copies written before this field existed: the document still carries its last save.
      baseSavedAt: copy.baseSavedAt ?? model.meta.savedAt,
      baseVersion: copy.baseVersion,
    },
    { dirty: copy.dirty || changedOnLoad, ...(changedOnLoad ? {} : { bytes: copy.bytes }) },
  );
  if (copy.dirty) addNotice({ kind: 'restored', updatedAt: copy.updatedAt });
}

/**
 * If this browser holds unsaved edits to a file that is being opened, opens those instead,
 * offering to merge if the file has changed since. False if there are none that can be read.
 */
async function openUnsavedEdits(
  opened: OpenedFile,
  stored: DocModel['meta'],
  storedKey: EncryptionInfo | null,
  openStored: () => Promise<void>,
): Promise<void> {
  const copy = await workingCopyStore.load(stored.fileId);
  if (!copy?.dirty) {
    await openStored();
    return;
  }
  await decodeStorage(
    copy.bytes,
    `${displayFileName(opened.descriptor.name)} (unsaved edits)`,
    async (plain, encryption) => {
      const result = await io.decode(plain);
      if (!result.ok) {
        await workingCopyStore.setAside(copy);
        await openStored();
        addNotice({
          kind: 'error',
          title: 'Couldn’t restore unsaved edits',
          message:
            'This browser had unsaved edits to this file, but they couldn’t be read. They were kept: close the file to download them.',
        });
        return;
      }
      openCopy({ ...copy, source: opened.descriptor }, result.model, encryption);
      await rememberFile(stored.fileId, opened);
      if (isBaseVersion(stored)) {
        set({ baseVersion: opened.version });
        await rememberBase(stored.fileId, opened.bytes);
        return;
      }
      set({
        conflict: {
          origin: 'open',
          remoteBytes: opened.bytes,
          remoteVersion: opened.version,
          remoteRevision: stored.revision,
          remoteSavedAt: stored.savedAt,
          opened,
        },
      });
    },
    storedKey,
  );
}

/** Remembers the file for "Reopen" and later saves. Failure here never fails a save or open. */
async function rememberFile(
  fileId: string,
  opened: { descriptor: SourceDescriptor; handle?: unknown },
) {
  const recent: RecentFile = { fileId, source: opened.descriptor };
  set({ recent });
  try {
    await workingCopyStore.saveRecent(recent);
    if (opened.handle) await workingCopyStore.saveHandle(fileId, opened.handle);
  } catch (err) {
    console.warn('Could not remember the file for reopening', err);
  }
}

async function rememberBase(fileId: string, bytes: Uint8Array) {
  await workingCopyStore.saveBase(fileId, bytes).catch((err: unknown) => {
    console.warn('Could not keep the merge base', err);
  });
}

/**
 * Rewrites the stored merge base for a new encryption setting, so no copy is left behind in
 * the old form (e.g. plaintext after encryption is turned on). Call before switching keys.
 */
async function rewrapBase(fileId: string, next: EncryptionInfo | null) {
  try {
    const bytes = await workingCopyStore.loadBase(fileId);
    if (!bytes) return;
    const result = await unwrap(bytes);
    if (!('plain' in result)) {
      await workingCopyStore.deleteBase(fileId); // unreadable: no use for merging anyway
      return;
    }
    await workingCopyStore.saveBase(
      fileId,
      next ? await encryptFile(result.plain, fileId, next) : result.plain,
    );
  } catch (err) {
    console.warn('Could not rewrite the merge base', err);
    await workingCopyStore.deleteBase(fileId).catch(() => undefined);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Loads bytes that were just opened from storage into the app (unlocking if needed).
 * Resolves `superseded` if the result was no longer wanted once decoded, and `not-loaded` if
 * the file couldn't be opened, was declined or is waiting for its passphrase.
 */
async function loadOpened(
  opened: OpenedFile,
  stillWanted = () => true,
): Promise<'loaded' | 'superseded' | 'not-loaded'> {
  let outcome: 'loaded' | 'superseded' | 'not-loaded' = 'not-loaded';
  await decodeStorage(opened.bytes, opened.descriptor.name, async (plain, encryption) => {
    const result = await io.decode(plain);
    if (!result.ok) {
      failOpen(opened.descriptor.name, result.error);
      return;
    }
    const { model, migrated, originalVersion, integrityIssues, repairs } = result;
    if (!stillWanted()) {
      outcome = 'superseded';
      return;
    }
    if (
      encryption === null &&
      dropsEncryption(model.meta.fileId) &&
      !(await confirmUnencryptedCopy(opened.descriptor.name, 'load'))
    ) {
      keepEncrypted(opened, model.meta.revision, model.meta.savedAt);
      return;
    }
    const { fileId } = model.meta;
    const openStored = async () => {
      openDocument(
        model,
        { encryption, source: opened.descriptor, baseVersion: opened.version },
        migrated.length > 0 || repairs.length > 0 ? { dirty: true } : { bytes: opened.bytes },
      );
      await rememberFile(fileId, opened);
      await rememberBase(fileId, opened.bytes);
      if (migrated.length > 0) {
        addNotice({
          kind: 'migrated',
          fromVersion: originalVersion,
          fileName: opened.descriptor.name,
          originalBytes: opened.bytes,
        });
      }
      if (repairs.length > 0) {
        addNotice({
          kind: 'repaired',
          repairs,
          fileName: opened.descriptor.name,
          originalBytes: opened.bytes,
        });
      }
      if (integrityIssues.length > 0) addNotice({ kind: 'integrity', issues: integrityIssues });
    };
    if (docStore.getState().doc?.meta.fileId === fileId) {
      await openStored();
    } else {
      if (!(await claimFile(fileId, opened.descriptor.name))) {
        settle();
        return;
      }
      await openUnsavedEdits(opened, model.meta, encryption, openStored);
    }
    outcome = 'loaded';
  });
  return outcome;
}

function failOpen(fileName: string, error: LoadError | string) {
  const message = typeof error === 'string' ? error : describeLoadError(error);
  if (docStore.getState().doc) {
    set({ status: 'ready' });
    addNotice({ kind: 'error', title: `Couldn't open ${displayFileName(fileName)}`, message });
  } else {
    set({ loadError: { fileName, message } });
    settle();
  }
}

function suggestedName(): string {
  const name = get().source?.name;
  return name ?? `Transact ${today()}${FILE_EXTENSION}`;
}

/** Identifying metadata of storage bytes (decrypting with known keys if needed). */
async function inspect(bytes: Uint8Array) {
  const result = await unwrap(bytes);
  if (!('plain' in result))
    return { fileId: result.envelope.fileId, revision: null, savedAt: null };
  return io.peekHeader(result.plain);
}

/** Decodes storage bytes to a model using known keys; null if it can't be read. */
async function decodeModel(bytes: Uint8Array): Promise<DocModel | null> {
  const result = await unwrap(bytes);
  if (!('plain' in result)) return null;
  const decoded = await io.decode(result.plain);
  return decoded.ok ? decoded.model : null;
}

/** Opens file bytes, or records a clash if they conflict with unsaved local edits. */
async function openFromStorage(opened: OpenedFile): Promise<void> {
  const { doc } = docStore.getState();
  const header = await inspect(opened.bytes);
  // Same file, unsaved local edits, and the file was saved elsewhere since: a clash.
  if (
    doc &&
    selectIsDirty(docStore.getState()) &&
    header.fileId === doc.meta.fileId &&
    header.revision !== null &&
    !isBaseVersion(header)
  ) {
    set({
      conflict: {
        origin: 'open',
        remoteBytes: opened.bytes,
        remoteVersion: opened.version,
        remoteRevision: header.revision,
        remoteSavedAt: header.savedAt,
        opened,
      },
    });
    return;
  }
  set({ status: 'loading' });
  await loadOpened(opened);
}

/**
 * If the open file changed elsewhere (another device saved it), loads the new version when
 * there are no local edits, or offers to merge when there are. A failed check (e.g. the
 * network isn't back yet after the app resumes) is retried once a few seconds later.
 */
async function checkForChanges(retry = true): Promise<void> {
  clearTimeout(changeCheckRetry);
  const { source, baseVersion, saving, conflict, status, locked, unencryptedCopy } = get();
  const startedIn = generation;
  const { doc } = docStore.getState();
  if (!doc || !source || saving || conflict || locked || unencryptedCopy) return;
  if (status !== 'ready') return;
  const adapter = adapterFor(source.kind);
  if (!adapter.peekVersion) return;
  const handle = await workingCopyStore.loadHandle(doc.meta.fileId);
  try {
    const version = await adapter.peekVersion(handle, source);
    const unchanged =
      version === null ||
      (version.rev !== undefined
        ? version.rev === baseVersion.rev
        : version.lastModified === baseVersion.lastModified);
    if (unchanged || !adapter.reopen) return;
    const opened = await adapter.reopen(handle, source);
    if (!opened) return;
    const header = await inspect(opened.bytes);
    // A save or another open finished (or started) meanwhile: this answer is out of date.
    if (startedIn !== generation || get().saving || get().baseVersion !== baseVersion) return;
    if (isBaseVersion(header)) {
      set({ baseVersion: opened.version }); // touched but not changed
      return;
    }
    if (!selectIsDirty(docStore.getState())) {
      const { editSeq } = docStore.getState();
      const untouched = () =>
        startedIn === generation && docStore.getState().editSeq === editSeq && !get().saving;
      const outcome = await loadOpened(opened, untouched);
      if (outcome === 'loaded') addNotice({ kind: 'reloaded', savedAt: header.savedAt });
      if (outcome !== 'superseded') return;
      // Edited while it was loading: fall through and offer the merge. (A save checks itself.)
      if (startedIn !== generation || get().saving) return;
    }
    set({
      conflict: {
        origin: 'open',
        remoteBytes: opened.bytes,
        remoteVersion: opened.version,
        remoteRevision: header.revision,
        remoteSavedAt: header.savedAt,
        opened,
      },
    });
  } catch (err) {
    console.warn('Could not check for changes', err);
    if (retry) {
      changeCheckRetry = setTimeout(() => {
        if (changeCheck) return;
        changeCheck = checkForChanges(false).finally(() => {
          changeCheck = null;
        });
      }, CHANGE_CHECK_RETRY_MS);
    }
  }
}

/** Carries out a conflict choice; throws if it can't be completed. */
async function applyResolution(
  conflict: Conflict,
  choice: 'merge' | 'keep-mine' | 'take-theirs' | 'save-copy',
): Promise<void> {
  set({ conflict: null });
  // The next save is checked against the version the user has seen, so one written since is
  // never overwritten. A copy opened from somewhere else says nothing about the file itself.
  const seenVersion =
    conflict.opened && !isOpenFile(conflict.opened.descriptor)
      ? get().baseVersion
      : conflict.remoteVersion;
  switch (choice) {
    case 'merge': {
      const local = docStore.getState().doc;
      if (!local) return;
      // An unencrypted copy of an encrypted file isn't protected against tampering:
      // don't merge its changes in unless the user knows about it.
      if (
        get().encryption !== null &&
        !isEncryptedBytes(conflict.remoteBytes) &&
        !(await confirmUnencryptedCopy(get().source?.name ?? suggestedName(), 'merge'))
      ) {
        set({ conflict });
        return;
      }
      const remote = await decodeModel(conflict.remoteBytes);
      if (!remote || remote.meta.fileId !== local.meta.fileId) {
        addNotice({
          kind: 'error',
          title: 'Couldn’t merge',
          message:
            'The other version couldn’t be read (or is a different file). Choose another option.',
        });
        set({ conflict });
        return;
      }
      const baseBytes = await workingCopyStore.loadBase(local.meta.fileId);
      const base = baseBytes ? await decodeModel(baseBytes) : null;
      const { merged, conflicts, fromRemote } = mergeDocuments(base, local, remote);
      docStore.getState().load(merged, { dirty: true });
      // Save on top of the other version: continue its revision numbering.
      set({
        baseRevision: Math.max(remote.meta.revision, local.meta.revision),
        baseSavedAt: conflict.remoteSavedAt,
        baseVersion: seenVersion,
      });
      await rememberBase(local.meta.fileId, conflict.remoteBytes);
      addNotice({ kind: 'merged', fromRemote, conflicts });
      await session.save();
      break;
    }
    case 'keep-mine':
      // Overwrite the other version, continuing its revision numbering.
      set({
        baseRevision: Math.max(get().baseRevision, conflict.remoteRevision ?? 0),
        baseSavedAt: conflict.remoteSavedAt,
        baseVersion: seenVersion,
      });
      if (conflict.origin === 'save') await session.save();
      break;
    case 'take-theirs': {
      const opened: OpenedFile = conflict.opened ?? {
        bytes: conflict.remoteBytes,
        descriptor: get().source ?? { kind: 'download', name: suggestedName() },
        version: conflict.remoteVersion,
      };
      set({ status: 'loading' });
      await loadOpened(opened);
      break;
    }
    case 'save-copy': {
      // Give local edits a new identity and save them as a separate file.
      const doc = docStore.getState().doc;
      if (!doc) return;
      const { source, baseRevision, baseSavedAt, baseVersion } = get();
      const copyId = newId('file');
      await tabLock.acquire(copyId);
      docStore.getState().updateMeta((m) => {
        m.fileId = copyId;
        m.revision = 0;
      });
      set({ source: null, baseRevision: 0, baseSavedAt: null, baseVersion: {} });
      if (await session.save({ saveAs: true })) {
        sessionStorage.setItem(OPEN_FILE_KEY, copyId);
        await removeStaleCopies(doc.meta.fileId);
        break;
      }
      // Cancelled or failed: go back to being an edited copy of the original file.
      docStore.getState().updateMeta((m) => Object.assign(m, doc.meta));
      set({ source, baseRevision, baseSavedAt, baseVersion, conflict });
      await flushWorkingCopy();
      await removeStaleCopies(copyId);
      break;
    }
  }
}

// ── Saving ───────────────────────────────────────────────────────────────────

interface SaveOptions {
  saveAs?: boolean;
  /** Skips the check for changes made elsewhere. */
  force?: boolean;
  name?: string;
  target?: AdapterKind;
  retried?: boolean;
}

/** The latest save, so another one can wait for it. */
let activeSave: Promise<boolean> | null = null;

async function save(options: SaveOptions): Promise<boolean> {
  const { doc, contentId } = docStore.getState();
  if (!doc) return false;
  // Everything this save needs, read before the first await: another document (or another
  // key) may be in place by the time it finishes.
  const startedIn = generation;
  const { source, baseVersion, baseRevision, encryption } = get();
  set({ saving: true });
  try {
    const now = new Date().toISOString();
    const meta = {
      ...doc.meta,
      revision: baseRevision + 1,
      savedAt: now,
      savedBy: deviceId(),
      appVersion: __APP_VERSION__,
    };
    const bytes = await io.encode({ ...doc, meta }, { encryption, validate: true });

    const handle = source ? await workingCopyStore.loadHandle(doc.meta.fileId) : undefined;
    const adapter =
      source && !options.saveAs
        ? adapterFor(source.kind)
        : options.target
          ? adapterFor(options.target)
          : preferredAdapter();
    const canWriteBack =
      source &&
      !options.saveAs &&
      (source.kind === 'download' || source.kind === 'dropbox' || handle !== undefined);
    const result = canWriteBack
      ? await adapter.save(bytes, {
          handle,
          descriptor: source,
          base: baseVersion,
          ...(options.force ? { force: true } : {}),
        })
      : await adapter.saveAs(bytes, options.name ?? suggestedName());

    if (!result.ok) {
      if (startedIn !== generation) {
        if (result.reason !== 'cancelled')
          addNotice({
            kind: 'error',
            title: `Couldn’t save ${displayFileName(source?.name ?? 'the previous file')}`,
            message: 'It was changed elsewhere or couldn’t be written before it was closed.',
          });
        return false;
      }
      if (result.reason === 'changed') {
        const header = await inspect(result.remoteBytes);
        // Only the timestamp changed (e.g. touched by a sync tool): safe to overwrite.
        if (!options.retried && header.fileId === doc.meta.fileId && isBaseVersion(header)) {
          set({ saving: false, baseVersion: result.version ?? baseVersion });
          return await save({ ...options, force: !result.version, retried: true });
        }
        set({
          conflict: {
            origin: 'save',
            remoteBytes: result.remoteBytes,
            remoteVersion: result.version ?? {},
            remoteRevision: header.revision,
            remoteSavedAt: header.savedAt,
          },
        });
      } else if (result.reason === 'failed') {
        addNotice({ kind: 'error', title: 'Save failed', message: result.message });
      }
      return false;
    }
    if (startedIn !== generation) return true; // saved, but no longer the open document

    docStore.getState().updateMeta((m) => Object.assign(m, meta));
    // Encryption switched while saving: the file is still in the old form, so stay dirty.
    if (get().encryption === encryption) docStore.getState().markSaved(contentId);
    set({
      source: result.descriptor,
      baseVersion: result.version,
      baseRevision: meta.revision,
      baseSavedAt: now,
      lastSavedAt: now,
      conflict: null,
      notices: get().notices.filter(
        (n) => !['restored', 'migrated', 'repaired', 'encryption'].includes(n.kind),
      ),
    });
    await rememberFile(doc.meta.fileId, result);
    // If encryption changed while saving, these bytes are in the old form: don't keep them.
    if (get().encryption === encryption) await rememberBase(doc.meta.fileId, bytes);
    else await workingCopyStore.deleteBase(doc.meta.fileId);
    await flushWorkingCopy({ bytes, contentId, encryption });
    return true;
  } catch (err) {
    addNotice({ kind: 'error', title: 'Save failed', message: errorMessage(err) });
    return false;
  } finally {
    if (startedIn === generation) set({ saving: false });
  }
}

// ── Actions ───────────────────────────────────────────────────────────────────

export const session = {
  /** Restores the working copy (if any) on app start. */
  boot: async (): Promise<void> => {
    subscribeToEdits();
    const signIn = await completeDropboxSignIn().then(
      (connected) => ({ connected, error: null }),
      (err: unknown) => ({ connected: false, error: errorMessage(err) }),
    );
    try {
      set({ recent: (await workingCopyStore.loadRecent()) ?? null });
      await workingCopyStore.adoptSingleCopy();
      const lastOpen = await workingCopyStore.loadLastOpen();
      const here = sessionStorage.getItem(OPEN_FILE_KEY);
      const copy =
        (here !== null && (await workingCopyStore.load(here))) ||
        (lastOpen !== undefined && (await workingCopyStore.load(lastOpen))) ||
        null;
      if (copy) await restoreCopy(copy, RELOAD_WAIT_MS);
      else settle();
      // Waiting for a passphrase: show the welcome screen behind the unlock dialog.
      if (get().locked && get().status === 'booting') set({ status: 'empty' });
    } catch (err) {
      console.error('Failed to restore working copy', err);
      set({ loadError: { fileName: UNTITLED, message: errorMessage(err) } });
      settle();
    }
    if (signIn.error) addNotice({ kind: 'error', title: 'Dropbox', message: signIn.error });
    else if (signIn.connected) addNotice({ kind: 'dropbox-connected' });
  },

  /** Opens a file from the Dropbox app folder. */
  openFromDropbox: async (path: string): Promise<void> => {
    set({ status: 'loading' });
    try {
      await session.openFromStorage(await downloadDropboxFile(path));
    } catch (err) {
      failOpen(path.replace(/^\//, ''), errorMessage(err));
    }
    if (get().status === 'loading') set({ status: docStore.getState().doc ? 'ready' : 'empty' });
  },

  /** Unlocks the pending encrypted file. Throws WrongPassphraseError on a wrong passphrase. */
  unlock: async (passphrase: string, remember: boolean): Promise<void> => {
    const locked = get().locked;
    if (!locked) return;
    const salt = envelopeSalt(locked.envelope);
    const key = await deriveKey(passphrase, salt, locked.envelope.kdf.iterations);
    const plain = await decryptFile(locked.envelope, key);
    const encryption: EncryptionInfo = { key, salt, iterations: locked.envelope.kdf.iterations };
    if (remember) await workingCopyStore.saveKey(locked.envelope.fileId, encryption);
    set({ locked: null });
    try {
      await locked.resume(plain, encryption);
    } catch (err) {
      failOpen(locked.fileName, errorMessage(err));
    }
  },

  cancelUnlock: (): void => {
    set({ locked: null });
    // Anything claimed for the file that isn't being opened after all.
    tabLock.releaseOthers(docStore.getState().doc?.meta.fileId ?? '');
    settle();
  },

  /** Opens unsaved edits listed on the welcome screen. */
  restoreBackup: async (fileId: string): Promise<void> => {
    const copy = await workingCopyStore.load(fileId);
    if (!copy) return refreshBackups();
    set({ status: 'loading', loadError: null });
    try {
      await restoreCopy(copy);
    } catch (err) {
      failOpen(copy.source?.name ?? UNTITLED, errorMessage(err));
    }
    if (get().status === 'loading') settle();
  },

  /** Deletes unsaved edits listed on the welcome screen. Callers confirm first. */
  discardBackup: async ({ fileId, unreadable }: Backup): Promise<void> => {
    if (unreadable) await workingCopyStore.removeUnreadable(fileId);
    else await workingCopyStore.remove(fileId);
    await workingCopyStore.pruneBases();
    await refreshBackups();
  },

  /** Downloads unsaved edits as they are stored, e.g. because they can't be read. */
  downloadBackup: async ({ fileId, unreadable }: Backup): Promise<void> => {
    const found = (await workingCopyStore.list()).find(
      (c) => c.copy.fileId === fileId && c.unreadable === unreadable,
    );
    if (found)
      await downloadAdapter.saveAs(
        found.copy.bytes,
        found.copy.source?.name ?? `${UNTITLED}${FILE_EXTENSION}`,
      );
  },

  /** Creates a new document (empty or with demo data). It has no file until saved. */
  newDocument: async (kind: 'empty' | 'demo'): Promise<void> => {
    const doc =
      kind === 'demo'
        ? // Loaded on demand: the generator isn't needed for normal use.
          (await import('@/domain/demo/generate')).generateDemoDocument({
            endDate: today(),
            appVersion: __APP_VERSION__,
            seed: Date.now() % 100_000,
          })
        : createEmptyDocument({ appVersion: __APP_VERSION__ });
    await tabLock.acquire(doc.meta.fileId);
    openDocument(doc, { encryption: null, source: null, lastSavedAt: null }, { dirty: true });
  },

  /** Prompts for a file and opens it. Callers should confirm discarding unsaved changes first. */
  open: async (): Promise<void> => {
    const adapter = preferredAdapter();
    let opened: OpenedFile | null;
    try {
      opened = await adapter.open();
    } catch (err) {
      failOpen('file', errorMessage(err));
      return;
    }
    if (!opened) return;
    await session.openFromStorage(opened);
  },

  /** Opens already-read file bytes, checking for clashes with unsaved local edits. */
  openFromStorage: async (opened: OpenedFile): Promise<void> => {
    try {
      await openFromStorage(opened);
    } catch (err) {
      failOpen(opened.descriptor.name, errorMessage(err));
    }
  },

  /** Reopens the most recently used file via its stored handle or path. */
  reopenRecent: async (): Promise<void> => {
    const recent = get().recent;
    if (!recent) return;
    const adapter = adapterFor(recent.source.kind);
    const handle = await workingCopyStore.loadHandle(recent.fileId);
    if (!adapter.reopen || (!handle && recent.source.kind !== 'dropbox')) {
      await session.open();
      return;
    }
    try {
      const opened = await adapter.reopen(handle, recent.source);
      if (opened) await session.openFromStorage(opened);
    } catch (err) {
      failOpen(recent.source.name, errorMessage(err));
    }
  },

  /**
   * If the open file changed elsewhere (another device saved it), load the new version
   * when there are no local edits, or offer to merge when there are.
   */
  checkForChanges: (): Promise<void> => {
    if (!changeCheck) {
      changeCheck = checkForChanges().finally(() => {
        changeCheck = null;
      });
    }
    return changeCheck;
  },

  /** Saves to the current file, or prompts for a location if there isn't one. */
  save: async (options: SaveOptions = {}): Promise<boolean> => {
    commitPendingEdits();
    if (get().saving && activeSave) {
      // Save again once the save in progress is done, if there is anything new by then.
      if (!(await activeSave)) return false;
      if (!options.saveAs && !selectIsDirty(docStore.getState())) return true;
      return session.save(options);
    }
    activeSave = save(options);
    return activeSave;
  },

  /** Resolves a conflict between local edits and a file changed elsewhere. */
  resolveConflict: async (
    choice: 'merge' | 'keep-mine' | 'take-theirs' | 'save-copy',
  ): Promise<void> => {
    const conflict = get().conflict;
    if (!conflict) return;
    try {
      await applyResolution(conflict, choice);
    } catch (err) {
      // Whatever failed, the choice is still open.
      set({ status: 'ready', conflict });
      addNotice({ kind: 'error', title: 'Couldn’t finish', message: errorMessage(err) });
    }
  },

  // ── Encryption ──

  /** Turns on encryption (or changes the passphrase). Takes effect on the next save. */
  setPassphrase: async (passphrase: string, remember: boolean): Promise<void> => {
    const doc = docStore.getState().doc;
    if (!doc) return;
    const salt = randomSalt();
    const key = await deriveKey(passphrase, salt, DEFAULT_ITERATIONS);
    const encryption: EncryptionInfo = { key, salt, iterations: DEFAULT_ITERATIONS };
    const wasEncrypted = get().encryption !== null;
    await rewrapBase(doc.meta.fileId, encryption);
    set({ encryption });
    if (remember) await workingCopyStore.saveKey(doc.meta.fileId, encryption);
    else await workingCopyStore.deleteKey(doc.meta.fileId);
    docStore.getState().markDirty();
    // Replace the working copy now, so it isn't left in the old form until the next edit.
    await flushWorkingCopy();
    addNotice({
      kind: 'encryption',
      message: wasEncrypted
        ? 'Passphrase changed. Save to write the file with the new passphrase.'
        : 'Encryption is on. Save to write the encrypted file; until then the file on disk is unchanged.',
    });
  },

  /** Turns off encryption. Takes effect on the next save. */
  disableEncryption: async (): Promise<void> => {
    const doc = docStore.getState().doc;
    if (!doc || !get().encryption) return;
    await rewrapBase(doc.meta.fileId, null);
    set({ encryption: null });
    await workingCopyStore.deleteKey(doc.meta.fileId);
    docStore.getState().markDirty();
    // Without the key, an encrypted working copy couldn't be restored: rewrite it now.
    await flushWorkingCopy();
    addNotice({
      kind: 'encryption',
      message: 'Encryption is off. Save to write the file unencrypted.',
    });
  },

  /** Forgets this file's remembered key on this device (the passphrase will be asked again). */
  forgetKey: async (): Promise<void> => {
    const doc = docStore.getState().doc;
    if (doc) await workingCopyStore.deleteKey(doc.meta.fileId);
  },

  /** Closes the document and discards the working copy. Callers confirm unsaved changes first. */
  close: async (): Promise<void> => {
    clearTimeout(workingCopyTimer);
    workingCopyTimer = undefined;
    await workingCopyWrite;
    const fileId = docStore.getState().doc?.meta.fileId;
    generation++;
    docStore.getState().unload();
    backupFailed = false;
    get().unencryptedCopy?.resolve(false);
    set({ ...initialState, status: 'empty', recent: get().recent });
    sessionStorage.removeItem(OPEN_FILE_KEY);
    if (fileId !== undefined) {
      await workingCopyStore.remove(fileId);
      tabLock.release(fileId);
    }
    // The merge base is a full copy of the file: don't leave it behind.
    await workingCopyStore.pruneBases();
    await refreshBackups();
  },

  /** Writes pending changes to the working copy immediately. False if that failed. */
  flush: (): Promise<boolean> => flushWorkingCopy(),

  dismissNotice: (kind: Notice['kind']): void => {
    set({ notices: get().notices.filter((n) => n.kind !== kind) });
  },

  /**
   * Removes all data Transact keeps in this browser (working copy, handles, keys, preferences)
   * and disconnects Dropbox. Resolves false if Dropbox access couldn't be revoked.
   */
  clearLocalData: async (): Promise<boolean> => {
    const revoked = await disconnectDropbox();
    await session.close();
    await workingCopyStore.clearAll();
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('transact:')) localStorage.removeItem(key);
    }
    setDropboxAppKey('');
    dropboxState.setState({ connected: false });
    set({ recent: null, backups: [] });
    return revoked;
  },
};

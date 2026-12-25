import 'fake-indexeddb/auto';
import { createStore, set } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocModel } from '@/domain/model';
import { decodeDocument, encodeDocument } from '@/persistence/codec';
import { io } from '@/persistence/io';
import type { OpenedFile, SaveResult, StorageAdapter } from '@/persistence/types';
import { workingCopyStore } from '@/persistence/workingCopy';
import { docStore, selectIsDirty } from './docStore';
import { session, sessionStore } from './sessionStore';

/** Fake files by name, so a test can have two documents and slow writes. */
const files = new Map<string, { bytes: Uint8Array; lastModified: number }>();
let clock = 0;
let target = 'a';
let writeGate: Promise<void> | null = null;

function put(name: string, bytes: Uint8Array): SaveResult {
  clock += 1000;
  files.set(name, { bytes, lastModified: clock });
  return {
    ok: true,
    version: { lastModified: clock },
    descriptor: { kind: 'fs-access', name },
    handle: name,
  };
}

function opened(name: string): OpenedFile {
  const { bytes, lastModified } = files.get(name)!;
  return {
    bytes,
    version: { lastModified },
    descriptor: { kind: 'fs-access', name },
    handle: name,
  };
}

const adapter: StorageAdapter = {
  kind: 'fs-access',
  capabilities: { writeBack: true },
  open: () => Promise.resolve(opened(target)),
  reopen: (handle) => Promise.resolve(opened(handle as string)),
  peekVersion: (handle) => Promise.resolve(opened(handle as string).version),
  save: async (bytes, { handle, base, force }) => {
    const name = handle as string;
    if (writeGate) await writeGate;
    const current = opened(name);
    return !force && base.lastModified !== current.version.lastModified
      ? { ok: false, reason: 'changed', remoteBytes: current.bytes, version: current.version }
      : put(name, bytes);
  },
  saveAs: (bytes) => Promise.resolve(put(target, bytes)),
};

vi.mock('@/persistence/adapters', () => ({
  adapterFor: () => adapter,
  preferredAdapter: () => adapter,
}));

const add = (name: string) =>
  docStore.getState().dispatch('createAccount', { name, type: 'checking' });
const namesIn = (doc: DocModel) => Object.values(doc.accounts).map((x) => x.name);
const names = () => namesIn(docStore.getState().doc!);

function read(name: string): DocModel {
  const result = decodeDocument(files.get(name)!.bytes);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.model;
}

/** Another device saves its own version of file `a`, renaming everything to `Theirs`. */
function saveElsewhere(revision: number) {
  const model = read('a');
  for (const x of Object.values(model.accounts)) x.name = 'Theirs';
  const meta = { ...model.meta, revision, savedAt: '2030-01-01T00:00:00.000Z' };
  put('a', encodeDocument({ ...model, meta }));
}

/** Leaves a conflict open after another device saved, then a third version is written. */
async function conflictThenThirdVersion() {
  await session.newDocument('empty');
  add('Mine');
  await session.save();
  saveElsewhere(2);
  add('More');
  await session.save();
  expect(sessionStore.getState().conflict).not.toBeNull();
  const model = read('a');
  for (const x of Object.values(model.accounts)) x.name = 'Third';
  const meta = { ...model.meta, revision: 3, savedAt: '2031-01-01T00:00:00.000Z' };
  put('a', encodeDocument({ ...model, meta }));
}

function gate() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

/** What a page reload does to this tab: everything in memory is gone. */
function reload() {
  docStore.getState().unload();
  sessionStore.setState(sessionStore.getInitialState());
}

beforeEach(async () => {
  files.clear();
  target = 'a';
  writeGate = null;
  await session.clearLocalData();
});
afterEach(() => vi.restoreAllMocks());

describe('session safety', () => {
  it('keeps writing the working copy after one write fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await session.newDocument('empty');
    await session.flush();
    vi.spyOn(workingCopyStore, 'save').mockRejectedValueOnce(new Error('Connection lost'));
    add('One');
    await session.flush();
    add('Two');
    await session.flush();
    const copy = decodeDocument(
      (await workingCopyStore.load(docStore.getState().doc!.meta.fileId))!.bytes,
    );
    expect(copy.ok && namesIn(copy.model)).toEqual(['One', 'Two']);
    await expect(session.close()).resolves.toBeUndefined();
  });

  it('a save that finishes after another file is opened leaves that file alone', async () => {
    await session.newDocument('empty');
    add('In B');
    target = 'b';
    await session.save();
    await session.newDocument('empty');
    add('In A');
    target = 'a';
    await session.save();

    const slow = gate();
    writeGate = slow.wait;
    const saving = session.save();
    await vi.waitFor(() => {
      expect(sessionStore.getState().saving).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    target = 'b';
    await session.open();
    slow.release();
    await saving;
    writeGate = null;

    expect(sessionStore.getState().source?.name).toBe('b');
    add('B edit');
    await session.save();
    expect(namesIn(read('a'))).toEqual(['In A']);
    expect(namesIn(read('b'))).toEqual(['In B', 'B edit']);
  });

  it('never writes an encrypted file in the clear when the document changes', async () => {
    await session.newDocument('empty');
    add('Secret');
    await session.setPassphrase('pw', false);
    await session.save();
    const slow = gate();
    const encode = io.encode;
    vi.spyOn(io, 'encode').mockImplementationOnce(async (...args) => {
      const bytes = await encode(...args);
      await slow.wait;
      return bytes;
    });
    const saving = session.save();
    const replacing = session.newDocument('empty');
    slow.release();
    await Promise.all([saving, replacing]);
    expect(new TextDecoder().decode(files.get('a')!.bytes)).not.toContain('Secret');
  }, 20_000);

  it('treats a different file with the same revision number as changed', async () => {
    await session.newDocument('empty');
    add('Mine');
    await session.save();
    saveElsewhere(1); // same revision, different content
    add('More');
    await session.checkForChanges();
    expect(sessionStore.getState().conflict).not.toBeNull();
    expect(namesIn(read('a'))).toEqual(['Theirs']);
  });

  it('offers a merge if the document is edited while a newer version loads', async () => {
    await session.newDocument('empty');
    add('Mine');
    await session.save();
    saveElsewhere(2);
    const decode = io.decode;
    vi.spyOn(io, 'decode').mockImplementationOnce(async (bytes) => {
      const result = await decode(bytes);
      add('Typed while loading');
      return result;
    });
    await session.checkForChanges();
    expect(names()).toContain('Typed while loading');
    expect(sessionStore.getState().conflict).not.toBeNull();
  });

  it('returns to the conflict when the other version can’t be loaded', async () => {
    await session.newDocument('empty');
    add('Mine');
    await session.save();
    saveElsewhere(2);
    add('More');
    await session.save();
    vi.spyOn(io, 'decode').mockRejectedValueOnce(new Error('The file worker failed'));
    await session.resolveConflict('take-theirs');
    expect(sessionStore.getState()).toMatchObject({ status: 'ready' });
    expect(sessionStore.getState().conflict).not.toBeNull();
  });

  it('stays attached to the file when “Save mine as a copy” is cancelled', async () => {
    await session.newDocument('empty');
    add('Mine');
    await session.save();
    const { fileId } = docStore.getState().doc!.meta;
    saveElsewhere(2);
    add('More');
    await session.save();
    vi.spyOn(adapter, 'saveAs').mockResolvedValueOnce({ ok: false, reason: 'cancelled' });
    await session.resolveConflict('save-copy');
    expect(docStore.getState().doc!.meta.fileId).toBe(fileId);
    expect(sessionStore.getState().source?.name).toBe('a');
    expect(sessionStore.getState().conflict).not.toBeNull();
  });

  it.each(['merge', 'keep-mine'] as const)(
    'doesn’t overwrite a version written after the conflict was shown (%s)',
    async (choice) => {
      await conflictThenThirdVersion();
      await session.resolveConflict(choice);
      expect(namesIn(read('a'))).toEqual(['Third']);
      expect(sessionStore.getState().conflict).toMatchObject({ remoteRevision: 3 });
      await session.resolveConflict('merge');
      expect(namesIn(read('a'))).toEqual(expect.arrayContaining(['Third', 'More']));
    },
  );

  it('doesn’t claim to have reloaded a newer version it can’t open', async () => {
    await session.newDocument('empty');
    add('Mine');
    await session.save();
    const newer = new TextDecoder()
      .decode(files.get('a')!.bytes)
      .replace(/"schemaVersion":\s*\d+/, '"schemaVersion": 99')
      .replace(/"revision":\s*\d+/, '"revision": 2');
    put('a', new TextEncoder().encode(newer));
    await session.checkForChanges();
    expect(sessionStore.getState().notices.map((n) => n.kind)).toEqual(['error']);
    expect(names()).toEqual(['Mine']);
  });
  it('keeps unsaved edits when unlocking is cancelled and the file reopened', async () => {
    await session.newDocument('empty');
    add('Saved');
    await session.setPassphrase('pw', false);
    await session.save();
    add('Unsaved');
    await session.flush();
    reload();
    await session.boot();
    session.cancelUnlock();
    await session.reopenRecent();
    await session.unlock('pw', false);
    expect(names()).toEqual(['Saved', 'Unsaved']);
  }, 20_000);

  it('offers a merge if the file changed since the unsaved edits being restored', async () => {
    await session.newDocument('empty');
    add('Mine');
    await session.save();
    add('Unsaved');
    await session.flush();
    reload();
    saveElsewhere(2);
    await session.open();
    expect(names()).toEqual(['Mine', 'Unsaved']);
    expect(sessionStore.getState().conflict).toMatchObject({ origin: 'open', remoteRevision: 2 });
    await session.resolveConflict('merge');
    expect(namesIn(read('a'))).toEqual(expect.arrayContaining(['Theirs', 'Unsaved']));
  });

  it('keeps unsaved edits when another file is opened instead, until they are discarded', async () => {
    await session.newDocument('empty');
    add('Unsaved');
    await session.flush();
    reload();
    await session.newDocument('empty');
    await session.flush();
    await session.close();
    const [backup] = sessionStore.getState().backups;
    expect(backup).toMatchObject({ unreadable: false });

    await session.restoreBackup(backup!.fileId);
    expect(names()).toEqual(['Unsaved']);
    await session.flush();
    reload();
    await session.discardBackup(backup!);
    expect(sessionStore.getState().backups).toEqual([]);
  });

  it('restores each tab’s own file', async () => {
    await session.newDocument('empty');
    add('Tab A edit');
    await session.flush();
    const tabA = Object.entries(sessionStorage) as [string, string][];
    vi.resetModules();
    const [{ session: other }, { docStore: otherDoc }] = await Promise.all([
      import('./sessionStore'),
      import('./docStore'),
    ]);
    await other.newDocument('empty');
    otherDoc.getState().dispatch('createAccount', { name: 'Tab B edit', type: 'checking' });
    await other.flush();

    reload();
    for (const [key, value] of tabA) sessionStorage.setItem(key, value);
    await session.boot();
    expect(names()).toEqual(['Tab A edit']);
  });

  it('adopts the single working copy written by older versions', async () => {
    await session.newDocument('empty');
    add('From before');
    await session.flush();
    const { fileId } = docStore.getState().doc!.meta;
    const copy = (await workingCopyStore.load(fileId))!;
    reload();
    sessionStorage.clear();
    await workingCopyStore.clearAll();
    delete copy.baseSavedAt;
    await set('working-copy', copy, createStore('transact', 'kv'));
    await session.boot();
    expect(names()).toEqual(['From before']);
  });

  it('says so when edits can’t be backed up, until they can', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await session.newDocument('empty');
    await session.flush();
    vi.spyOn(workingCopyStore, 'save').mockRejectedValueOnce(new Error('Out of space'));
    add('Unsaved');
    expect(await session.flush()).toBe(false);
    expect(sessionStore.getState().notices.map((n) => n.kind)).toEqual(['backup-failed']);
    expect(await session.flush()).toBe(true);
    expect(sessionStore.getState().notices).toEqual([]);
  });

  it('saves again if the document is edited and saved during a slow save', async () => {
    await session.newDocument('empty');
    await session.save();
    add('First');
    const slow = gate();
    writeGate = slow.wait;
    const first = session.save();
    add('Second');
    const second = session.save();
    slow.release();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(namesIn(read('a'))).toEqual(['First', 'Second']);
  });

  it('opens a file whose text is too long by repairing it, and says what changed', async () => {
    await session.newDocument('empty');
    add('Long');
    await session.save();
    const text = new TextDecoder().decode(files.get('a')!.bytes);
    put('a', new TextEncoder().encode(text.replace('"Long"', `"${'x'.repeat(300)}"`)));
    await session.close();
    await session.open();
    expect(names()[0]).toHaveLength(200);
    const [notice] = sessionStore.getState().notices;
    expect(notice).toMatchObject({ kind: 'repaired', originalBytes: files.get('a')!.bytes });
    expect(selectIsDirty(docStore.getState())).toBe(true);
    await session.save();
    expect(namesIn(read('a'))[0]).toHaveLength(200);
    expect(sessionStore.getState().notices).toEqual([]);
  });
});

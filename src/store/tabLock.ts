/**
 * Makes sure only one tab works on a file at a time, so two tabs never overwrite each other's
 * working copy. Each tab holds a Web Lock for the file it has open. Another tab can ask it to
 * let go over a BroadcastChannel. Without Web Locks (old browsers), every request succeeds.
 */
const APP = 'transact';
const lockName = (fileId: string) => `${APP}:doc:${fileId}`;

/** How long a tab gets to hand a file over before it is taken. */
const HANDOVER_MS = 5000;

const held = new Map<string, () => void>();
let onRequested: ((fileId: string) => void) | null = null;
let onLost: ((fileId: string) => void) | null = null;
let channel: BroadcastChannel | null = null;

const locks = (): LockManager | undefined =>
  typeof navigator === 'undefined' ? undefined : (navigator as Partial<Navigator>).locks;

function request(fileId: string, options: LockOptions): Promise<boolean> {
  const manager = locks();
  if (!manager || held.has(fileId)) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    manager
      .request(lockName(fileId), options, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        return new Promise<void>((release) => {
          held.set(fileId, release);
        });
      })
      .catch(() => {
        // Either the wait timed out, or another tab took the lock from this one.
        resolve(false);
        if (held.delete(fileId)) onLost?.(fileId);
      });
  });
}

export const tabLock = {
  /** Listens for other tabs: `requested` must save its work and then release the file. */
  listen(handlers: { requested: (fileId: string) => void; lost: (fileId: string) => void }): void {
    onRequested = handlers.requested;
    onLost = handlers.lost;
    if (channel || typeof BroadcastChannel === 'undefined') return;
    channel = new BroadcastChannel(`${APP}:tabs`);
    channel.onmessage = (event: MessageEvent<{ release?: string }>) => {
      const fileId = event.data.release;
      if (fileId !== undefined && held.has(fileId)) onRequested?.(fileId);
    };
  },

  /** Claims a file for this tab, waiting up to `waitMs`. False if another tab has it. */
  acquire(fileId: string, waitMs = 0): Promise<boolean> {
    return request(
      fileId,
      waitMs > 0 ? { signal: AbortSignal.timeout(waitMs) } : { ifAvailable: true },
    );
  },

  /** Asks the tab that has the file to hand it over, and takes it if there is no answer. */
  async takeOver(fileId: string): Promise<void> {
    channel?.postMessage({ release: fileId });
    if (await tabLock.acquire(fileId, HANDOVER_MS)) return;
    await request(fileId, { steal: true });
  },

  release(fileId: string): void {
    held.get(fileId)?.();
    held.delete(fileId);
  },

  /** Releases every file except the one now open. */
  releaseOthers(fileId: string): void {
    for (const id of [...held.keys()]) if (id !== fileId) tabLock.release(id);
  },

  /** Ids of the files open in other tabs. */
  async heldElsewhere(): Promise<Set<string>> {
    const prefix = lockName('');
    const state = await locks()?.query();
    const names = (state?.held ?? []).flatMap((l) => (l.name?.startsWith(prefix) ? [l.name] : []));
    return new Set(names.map((n) => n.slice(prefix.length)).filter((id) => !held.has(id)));
  },
};

/** Helpers for UI code to run document commands with user-facing error handling. */
import {
  CommandError,
  type CommandName,
  type CommandPayload,
  type CommandResult,
} from '@/domain/commands';
import { docStore } from './docStore';
import { removeToastAction, toast } from './toastStore';

/** Dispatches a command, saying so if it reopened a finished statement (unless that was the aim). */
function run<K extends CommandName>(name: K, payload: CommandPayload<K>): CommandResult<K> {
  const before = docStore.getState().doc;
  const result = docStore.getState().dispatch(name, payload);
  const after = docStore.getState().doc;
  if (!before || !after || before.statements === after.statements || name === 'reopenStatement')
    return result;
  const reopened = Object.values(after.statements).filter(
    (s) => s.status !== 'reconciled' && before.statements[s.id]?.status === 'reconciled',
  );
  const [first] = reopened;
  if (reopened.length > 1) toastWithUndo(`${String(reopened.length)} statements reopened`);
  else if (first)
    toastWithUndo(`${after.accounts[first.accountId]?.name ?? 'Account'} statement reopened`);
  return result;
}

/**
 * Dispatches a command; if it's rejected (CommandError), shows the reason as a toast and
 * returns undefined instead of throwing.
 */
export function tryDispatch<K extends CommandName>(
  name: K,
  payload: CommandPayload<K>,
): CommandResult<K> | undefined {
  try {
    return run(name, payload);
  } catch (err) {
    if (err instanceof CommandError) {
      toast(err.message, { kind: 'error' });
      return undefined;
    }
    throw err;
  }
}

/** Like `tryDispatch`, but reports success as a boolean (for commands that return nothing). */
export function tryRun<K extends CommandName>(name: K, payload: CommandPayload<K>): boolean {
  try {
    run(name, payload);
    return true;
  } catch (err) {
    if (err instanceof CommandError) {
      toast(err.message, { kind: 'error' });
      return false;
    }
    throw err;
  }
}

/**
 * Shows "<message> · Undo" after a destructive action. Undo applies to that action only, so
 * the button goes away as soon as anything else changes the document.
 */
export function toastWithUndo(message: string): void {
  const { contentId } = docStore.getState();
  const isLatest = () => docStore.getState().contentId === contentId;
  const id = toast(message, {
    action: {
      label: 'Undo',
      run: () => {
        if (isLatest()) docStore.getState().undo();
      },
    },
  });
  const unsubscribe = docStore.subscribe(() => {
    if (isLatest()) return;
    unsubscribe();
    removeToastAction(id);
  });
}

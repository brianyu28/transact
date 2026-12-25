/**
 * Text the user has typed but that isn't in the document yet: open editors that commit when
 * they close, and focused fields that commit on blur. Saving, closing or replacing the file
 * commits it first, so what's on screen is what gets saved.
 */
const editors = new Set<() => unknown>();

/**
 * Registers an open editor's commit function, which returns false if what was typed can't be
 * committed. Returns a function that removes it.
 */
export function trackPendingEdit(commit: () => unknown): () => void {
  editors.add(commit);
  return () => {
    editors.delete(commit);
  };
}

/** Commits everything typed. Returns false if an editor still holds something it couldn't. */
export function commitPendingEdits(): boolean {
  const committed = [...editors].map((commit) => commit()).every((result) => result !== false);
  if (typeof document === 'undefined') return committed;
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement))
    return committed;
  const { selectionStart, selectionEnd } = field;
  field.blur();
  // Give focus back where typing left off (a field may select its text a frame after focus).
  requestAnimationFrame(() => {
    if (!field.isConnected || document.activeElement !== document.body) return;
    field.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (document.activeElement === field && selectionStart !== null)
        field.setSelectionRange(selectionStart, selectionEnd);
    });
  });
  return committed;
}

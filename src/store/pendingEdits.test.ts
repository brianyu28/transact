// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { commitPendingEdits, trackPendingEdit } from './pendingEdits';

it('commits open editors and the focused field', () => {
  const editor = vi.fn();
  const untrack = trackPendingEdit(editor);
  const blurred = vi.fn();
  const input = document.body.appendChild(document.createElement('input'));
  input.addEventListener('blur', blurred);
  input.focus();

  commitPendingEdits();
  expect(editor).toHaveBeenCalledTimes(1);
  expect(blurred).toHaveBeenCalledTimes(1);

  untrack();
  commitPendingEdits();
  expect(editor).toHaveBeenCalledTimes(1);
});

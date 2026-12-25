/**
 * Moves focus to the first field in `root` that shows an error. Returns whether there was
 * one, in which case a dialog shouldn't save yet.
 */
export function focusInvalidField(root: HTMLElement | null): boolean {
  const field = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  field?.focus();
  return field != null;
}

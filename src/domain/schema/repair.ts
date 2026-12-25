/**
 * Fixes values that earlier versions of the app could store but not open again: text over
 * its limit, unreadable transaction dates, blank names and out-of-range planner numbers. It
 * runs only on files that fail validation, on exactly the fields that failed; anything it
 * doesn't recognize is left for the loader to report.
 */
import type { z } from 'zod';
import type { IntegrityIssue } from './integrity';
import { LIMITS } from './limits';
import type { JsonObject } from './migrations';

/** What the item is called, for messages. */
function describe(item: JsonObject): string {
  const text = [item.payee, item.name].find((v) => typeof v === 'string' && v.trim() !== '');
  return typeof text !== 'string' ? '' : text.length > 40 ? `“${text.slice(0, 40)}…”` : `“${text}”`;
}

/** Repairs what it can and returns the repaired copy, with one entry per change. */
export function repairDocument(
  doc: JsonObject,
  issues: readonly z.core.$ZodIssue[],
): { doc: JsonObject; repairs: IntegrityIssue[] } {
  const copy = structuredClone(doc);
  const repairs: IntegrityIssue[] = [];
  for (const issue of issues) {
    const key = issue.path.at(-1);
    let parent: unknown = copy;
    // The innermost record with an id, which is what the repair is reported on.
    let owner: JsonObject | undefined;
    for (const step of issue.path.slice(0, -1)) {
      parent = (parent as JsonObject | undefined)?.[step as string];
      if (typeof (parent as JsonObject | undefined)?.id === 'string') owner = parent as JsonObject;
    }
    if (typeof key !== 'string' || typeof parent !== 'object' || parent === null) continue;
    const target = parent as JsonObject;
    const value = target[key];
    const label = owner ? describe(owner) : '';
    const fix = (next: unknown, message: string) => {
      target[key] = next;
      repairs.push({
        entityId: typeof owner?.id === 'string' ? owner.id : 'settings',
        message: label ? `${label}: ${message}` : message,
      });
    };

    if (issue.code === 'too_big' && issue.origin === 'string' && typeof value === 'string') {
      const max = Number(issue.maximum);
      fix(value.slice(0, max), `${key} shortened to ${max.toLocaleString('en-US')} characters`);
    } else if (key === 'name' && typeof value === 'string' && value.trim() === '') {
      fix('Untitled', 'blank name changed to “Untitled”');
    } else if (issue.path[0] === 'transactions' && key === 'date' && issue.path.length === 3) {
      const created = typeof target.createdAt === 'string' ? target.createdAt.slice(0, 10) : '';
      fix(created, `unreadable date “${String(value)}” changed to ${created}, when it was added`);
    } else if (key === 'baseFactor' && typeof value === 'number') {
      // Nothing was taxed, which a switched-off rule also does.
      Reflect.deleteProperty(target, key);
      target.disabled = true;
      repairs.push({
        entityId: String(target.id),
        message: `${label}: taxed 0% of earnings, so it was turned off`,
      });
    } else if ((key === 'rate' || key === 'fraction') && typeof value === 'number') {
      const next = Math.min(1, Math.max(0, value));
      fix(next, `a rate of ${+(value * 100).toFixed(3)}% changed to ${next * 100}%`);
    } else if (key === 'reconcileGraceDays' && typeof value === 'number') {
      const next = Math.min(LIMITS.graceDays, Math.max(0, Math.round(value)));
      fix(next, `statement date flexibility changed from ${value} to ${next} days`);
    } else if (key === 'year' && typeof value === 'number') {
      fix(Math.round(value), `year ${value} changed to ${Math.round(value)}`);
    }
  }
  return { doc: copy, repairs };
}

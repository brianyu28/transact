import type { PeriodBounds } from '@/domain/budgets/periods';
import type { Id } from '@/domain/schema/types';
import { budgetTerm } from '@/domain/transactions/filter';
import { registerActions } from '@/features/transactions/registerStore';
import { docStore } from '@/store/docStore';

/**
 * Points the register at what a budget line (or custom budget) counted, or at unbudgeted
 * spending, optionally in a period.
 */
export function filterRegisterToBudget(
  budget: { id: Id; name: string } | 'unbudgeted',
  bounds?: PeriodBounds,
): void {
  const { doc } = docStore.getState();
  if (!doc) return;
  const term =
    budget === 'unbudgeted' ? 'budget:unbudgeted' : budgetTerm(doc, budget.id, budget.name);
  registerActions.setQuery(bounds ? `${term} ${bounds.start}..${bounds.end}` : term);
}

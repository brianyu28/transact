/**
 * The account's own balance after each of its statements, calculated from the closing balance
 * and the transactions as they are now, so it never goes stale.
 */
import type { Cents, ISODate, Id, Statement } from '../schema/types';

type DailyDelta = ReadonlyMap<ISODate, Cents>;

/**
 * The account's balance at the end of each statement's last day, by statement id. It differs
 * from the closing balance by what the bank and the account count on different days:
 * outstanding items (dated by then, but not on a statement by then) are added, and items on
 * a statement by then but dated later are left out.
 *
 * The opening balance is taken to include everything before the statement. Statements that
 * each open with the previous one's closing balance count as one, so an item stays
 * outstanding until some statement has it.
 *
 * @param statements every statement of one account
 * @param accountDelta net change per day of all the account's transactions
 * @param statementDelta net change per day of each statement's transactions
 */
export function statementBalances(
  statements: readonly Statement[],
  accountDelta: DailyDelta | undefined,
  statementDelta: ReadonlyMap<Id, DailyDelta>,
): Map<Id, Cents> {
  const sorted = [...statements].sort((a, b) =>
    a.endDate !== b.endDate
      ? a.endDate < b.endDate
        ? -1
        : 1
      : a.startDate !== b.startDate
        ? a.startDate < b.startDate
          ? -1
          : 1
        : a.id < b.id
          ? -1
          : 1,
  );
  const days = [...(accountDelta ?? [])].sort(([a], [b]) => (a < b ? -1 : 1));
  const out = new Map<Id, Cents>();

  /** Where the run of connected statements starts; earlier items are in its opening balance. */
  let from: ISODate = '';
  let nextDay = 0;
  /** Since `from`: everything dated by this statement's end, and everything on a statement. */
  let dated = 0;
  let cleared = 0;
  const addCleared = (statement: Statement) => {
    for (const [date, amount] of statementDelta.get(statement.id) ?? [])
      if (date >= from) cleared += amount;
  };

  sorted.forEach((statement, i) => {
    if (i === 0 || sorted[i - 1]?.closingBalance !== statement.openingBalance) {
      from = statement.startDate;
      dated = 0;
      cleared = 0;
      nextDay = days.findIndex(([date]) => date >= from);
      if (nextDay < 0) nextDay = days.length;
      for (const earlier of sorted.slice(0, i)) addCleared(earlier);
    }
    for (let day = days[nextDay]; day && day[0] <= statement.endDate; day = days[++nextDay])
      dated += day[1];
    addCleared(statement);
    out.set(statement.id, statement.closingBalance + dated - cleared);
  });
  return out;
}

/** The transaction editor's fields, and how filling in one affects the others. */
import {
  parseCategoryValue,
  categoryValue,
  transferValue,
  type CategoryValue,
} from '@/components/CategorySelect/categoryValue';
import { categoryTree, payeeIndex } from '@/domain/aggregates/lookups';
import { getTransaction, type DocModel } from '@/domain/model';
import type { Id, Transaction } from '@/domain/schema/types';
import { today } from '@/lib/date';
import { centsToInput } from '@/lib/money';

export interface TransactionFormState {
  date: string;
  accountId: Id | null;
  payee: string;
  category: CategoryValue;
  tags: string[];
  amount: string;
  note: string;
  /**
   * New transactions: while true, the amount's sign follows the chosen category (income
   * positive, expense negative). Turned off once the person chooses a sign themselves.
   */
  autoSign: boolean;
  /** New transactions: the payee changed since its usual category was last looked up. */
  payeePending: boolean;
}

/** The form for an existing transaction, or a blank one for a new transaction. */
export function initialForm(
  doc: DocModel | null,
  t: Transaction | undefined,
  defaultAccountId: Id | null,
): TransactionFormState {
  if (!t || !doc) {
    return {
      date: today(),
      accountId: defaultAccountId,
      payee: '',
      category: '',
      tags: [],
      amount: '',
      note: '',
      autoSign: true,
      payeePending: false,
    };
  }
  const peer = t.transfer ? getTransaction(doc, t.transfer.peerId) : undefined;
  return {
    date: t.date,
    accountId: t.accountId,
    payee: t.payee,
    category: peer ? transferValue(peer.accountId) : categoryValue(t.categoryId),
    tags: (t.tags ?? []).map((id) => doc.tags[id]?.name ?? '').filter(Boolean),
    amount: centsToInput(t.amount, doc.settings.locale),
    note: t.note ?? '',
    autoSign: false,
    payeePending: false,
  };
}

/** Whether a form holds anything that closing it would lose. */
export function hasChanges(
  doc: DocModel | null,
  t: Transaction | undefined,
  form: TransactionFormState,
): boolean {
  if (!t) {
    return [form.payee, form.category, form.amount, form.note, ...form.tags].some((v) => v.trim());
  }
  const saved = initialForm(doc, t, null);
  return (
    (['date', 'accountId', 'payee', 'category', 'amount', 'note'] as const).some(
      (key) => form[key] !== saved[key],
    ) || form.tags.join('\n') !== saved.tags.join('\n')
  );
}

/** Gives an amount the sign its category implies: positive for income, negative otherwise. */
function withCategorySign(
  doc: Pick<DocModel, 'categories'>,
  amount: string,
  category: CategoryValue,
): string {
  if (amount === '' || category === '') return amount;
  const { categoryId } = parseCategoryValue(category);
  const income =
    categoryId !== null && categoryTree(doc.categories).byId.get(categoryId)?.kind === 'income';
  if (income) return amount.replace(/^[-+]/, '');
  return amount.startsWith('-') ? amount : `-${amount.replace(/^\+/, '')}`;
}

export function changeCategory(
  doc: Pick<DocModel, 'categories'>,
  form: TransactionFormState,
  category: CategoryValue,
): TransactionFormState {
  const amount = form.autoSign ? withCategorySign(doc, form.amount, category) : form.amount;
  return { ...form, category, amount };
}

/** Applies text typed into the amount field. */
export function changeAmount(
  doc: Pick<DocModel, 'categories'>,
  form: TransactionFormState,
  amount: string,
): TransactionFormState {
  if (!form.autoSign || amount === '') return { ...form, amount };
  const signOf = (text: string) => /^[-+]/.exec(text)?.[0];
  const before = signOf(form.amount);
  const after = signOf(amount);
  // Typing a sign, or deleting just the sign, is a choice. Typing over the whole amount isn't.
  const chosen = after ? after !== before : before !== undefined && amount === form.amount.slice(1);
  if (chosen) return { ...form, amount, autoSign: false };
  return { ...form, amount: withCategorySign(doc, amount, form.category) };
}

/** New transactions: a known payee that was just entered fills in its usual category. */
export function completePayee(doc: DocModel, form: TransactionFormState): TransactionFormState {
  if (!form.payeePending) return form;
  const next = { ...form, payeePending: false };
  if (form.category) return next;
  const id = payeeIndex(doc.transactions).get(form.payee.trim().toLowerCase())?.lastCategoryId;
  return id && doc.categories[id] ? changeCategory(doc, next, categoryValue(id)) : next;
}

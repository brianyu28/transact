/**
 * Size limits of the file format, shared by the schema and the commands so nothing can be
 * stored that wouldn't open again. Kept apart from the schema so the UI can use them without
 * pulling in zod. Never raise one: older versions of the app would refuse the file.
 */
export const LIMITS = {
  /** Names of accounts, categories, tags, budgets, scenarios and their items. */
  name: 200,
  institution: 200,
  tagColor: 32,
  payee: 500,
  note: 10_000,
  /** Most days a statement's grace window can have. */
  graceDays: 60,
} as const;

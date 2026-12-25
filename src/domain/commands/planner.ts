/** Planner scenarios: income, deductions and tax rules for "what will I take home?". */
import type { PlannerScenario, TaxRule } from '../schema/types';
import { scenarioTemplate, usTaxRules, type TemplateOptions } from '../planner/templates';
import { applyTaxYearUpdate, planTaxYearUpdate } from '../planner/taxYearUpdate';
import { LIMITS } from '../schema/limits';
import type { Id } from '../schema/types';
import {
  checkName,
  checkNote,
  checkText,
  CommandError,
  defineCommand,
  required,
  tombstone,
} from './define';

const isRate = (rate: number) => rate >= 0 && rate <= 1;

function checkYear(year: number): number {
  if (!Number.isInteger(year)) throw new CommandError('Enter a whole year, such as 2026.');
  return year;
}

/** Rejects tax rules the file format can't store. */
function checkTaxes(taxes: readonly TaxRule[]): void {
  for (const t of taxes) {
    checkName(t.name, 'The tax’s name');
    if (t.baseFactor !== undefined && !(t.baseFactor > 0))
      throw new CommandError(`${t.name}: the percent of earnings taxed must be more than 0%.`);
    const { schedule } = t;
    const rates = schedule.kind === 'flat' ? [schedule.rate] : schedule.brackets.map((b) => b.rate);
    if (rates.length === 0) throw new CommandError(`${t.name}: add at least one bracket.`);
    if (!rates.every(isRate))
      throw new CommandError(`${t.name}: rates must be between 0% and 100%.`);
    if (t.lessTaxes && !t.lessTaxes.every((l) => isRate(l.fraction)))
      throw new CommandError(`${t.name}: the share of another tax must be between 0% and 100%.`);
  }
}

function checkTemplate({ stateRate }: TemplateOptions): void {
  if (!isRate(stateRate))
    throw new CommandError('The state income tax rate must be between 0% and 100%.');
}

/** Drops references to taxes that no longer exist (e.g. after deleting a rule). */
function cleanTaxes(taxes: readonly TaxRule[]): TaxRule[] {
  const ids = new Set(taxes.map((t) => t.id));
  return taxes.map((t) => {
    if (!t.lessTaxes) return t;
    const lessTaxes = t.lessTaxes.filter((l) => ids.has(l.taxId) && l.taxId !== t.id);
    const next: TaxRule = { ...t, lessTaxes };
    if (lessTaxes.length === 0) Reflect.deleteProperty(next, 'lessTaxes');
    return next;
  });
}

export const createScenario = defineCommand<
  { name: string; year: number; template: TemplateOptions | null },
  Id
>({
  label: 'Add scenario',
  run(draft, { name, year, template }, { now, newId }) {
    const scenarioName = checkText(name, 'The scenario’s name', LIMITS.name) || 'Scenario';
    checkYear(year);
    if (template) checkTemplate(template);
    const scenario: PlannerScenario = template
      ? scenarioTemplate({ ...template, name: scenarioName, year, now }, newId)
      : {
          id: newId('plannerScenario'),
          name: scenarioName,
          year,
          incomes: [],
          deductions: [],
          taxes: [],
          updatedAt: now,
        };
    draft.planner.scenarios[scenario.id] = scenario;
    return scenario.id;
  },
});

export type ScenarioChanges = Partial<
  Pick<
    PlannerScenario,
    'name' | 'year' | 'people' | 'incomes' | 'deductions' | 'taxes' | 'savings' | 'description'
  > & { savingsDisabled: boolean }
>;

export const updateScenario = defineCommand<{ id: Id; changes: ScenarioChanges }>({
  label: 'Edit scenario',
  run(draft, { id, changes }, { now }) {
    const s = required(draft.planner.scenarios[id], 'Scenario');
    if (changes.name !== undefined) {
      if (!changes.name.trim()) throw new CommandError('Give the scenario a name.');
      s.name = checkText(changes.name, 'The scenario’s name', LIMITS.name);
    }
    if (changes.year !== undefined) s.year = checkYear(changes.year);
    if (changes.description !== undefined) {
      const description = checkNote(changes.description);
      if (description) s.description = description;
      else Reflect.deleteProperty(s, 'description');
    }
    if (changes.savingsDisabled !== undefined) {
      if (changes.savingsDisabled) s.savingsDisabled = true;
      else Reflect.deleteProperty(s, 'savingsDisabled');
    }
    for (const i of changes.incomes ?? []) checkName(i.name, 'The income’s name');
    for (const d of changes.deductions ?? []) checkName(d.name, 'The deduction’s name');
    if (changes.taxes) checkTaxes(changes.taxes);
    if (changes.incomes) s.incomes = structuredClone(changes.incomes);
    if (changes.deductions) s.deductions = structuredClone(changes.deductions);
    if (changes.taxes) s.taxes = cleanTaxes(structuredClone(changes.taxes));
    if (changes.savings !== undefined) {
      if (changes.savings > 0) s.savings = changes.savings;
      else Reflect.deleteProperty(s, 'savings');
    }
    if (changes.people) {
      if (changes.people.some((p) => !p.name.trim()))
        throw new CommandError('Every person needs a name.');
      for (const p of changes.people) checkName(p.name, 'The person’s name');
      if (changes.people.length) s.people = structuredClone(changes.people);
      else Reflect.deleteProperty(s, 'people');
    }
    // Items that belonged to a removed person become the household's.
    const people = new Set((s.people ?? []).map((p) => p.id));
    for (const item of [...s.incomes, ...s.deductions]) {
      if (item.person !== undefined && !people.has(item.person))
        Reflect.deleteProperty(item, 'person');
    }
    s.updatedAt = now;
  },
});

/** Adds a template's tax rules to an existing scenario. */
export const addTemplateRules = defineCommand<{ id: Id; template: TemplateOptions }>({
  label: 'Add tax rules',
  run(draft, { id, template }, { now, newId }) {
    const s = required(draft.planner.scenarios[id], 'Scenario');
    checkTemplate(template);
    s.taxes.push(...usTaxRules(template, s.year, newId));
    s.updatedAt = now;
  },
});

/**
 * Moves a scenario to another tax year: template rules take that year's published figures
 * (edited rules only when listed in `replace`) and the scenario's year changes.
 */
export const updateScenarioTaxYear = defineCommand<{
  id: Id;
  year: number;
  replace: readonly Id[];
}>({
  label: 'Update tax rules',
  run(draft, { id, year, replace }, { now }) {
    const s = required(draft.planner.scenarios[id], 'Scenario');
    const plan = planTaxYearUpdate(s.taxes, year);
    if (!plan) throw new CommandError(`Tax figures for ${String(year)} aren’t available yet.`);
    s.taxes = applyTaxYearUpdate(s.taxes, plan, new Set(replace));
    s.year = year;
    s.updatedAt = now;
  },
});

export const duplicateScenario = defineCommand<{ id: Id }, Id>({
  label: 'Duplicate scenario',
  run(draft, { id }, { now, newId }) {
    const source = required(draft.planner.scenarios[id], 'Scenario');
    // JSON round-trip: a plain deep copy that also works on Immer drafts.
    const copy = JSON.parse(JSON.stringify(source)) as PlannerScenario;
    // New ids everywhere, keeping "less other taxes" links pointing at the copies.
    const remap = new Map<Id, Id>();
    for (const t of copy.taxes) {
      const fresh = newId('plannerItem');
      remap.set(t.id, fresh);
      t.id = fresh;
    }
    for (const t of copy.taxes) {
      for (const l of t.lessTaxes ?? []) l.taxId = remap.get(l.taxId) ?? l.taxId;
    }
    const people = new Map((copy.people ?? []).map((p) => [p.id, newId('plannerItem')]));
    const remapPerson = (person: Id | undefined) => {
      const mapped = person ? people.get(person) : undefined;
      return mapped ? { person: mapped } : {};
    };
    const scenario: PlannerScenario = {
      id: newId('plannerScenario'),
      name: `${copy.name.slice(0, LIMITS.name - ' (copy)'.length)} (copy)`,
      ...(copy.description ? { description: copy.description } : {}),
      year: copy.year,
      ...(copy.people?.length
        ? { people: copy.people.map((p) => ({ ...p, id: people.get(p.id) ?? p.id })) }
        : {}),
      incomes: copy.incomes.map((i) => ({
        ...i,
        id: newId('plannerItem'),
        ...remapPerson(i.person),
      })),
      deductions: copy.deductions.map((d) => ({
        ...d,
        id: newId('plannerItem'),
        ...remapPerson(d.person),
      })),
      taxes: copy.taxes,
      ...(copy.savings ? { savings: copy.savings } : {}),
      ...(copy.savingsDisabled ? { savingsDisabled: true as const } : {}),
      updatedAt: now,
    };
    draft.planner.scenarios[scenario.id] = scenario;
    return scenario.id;
  },
});

export const deleteScenario = defineCommand<{ id: Id }>({
  label: 'Delete scenario',
  run(draft, { id }, { now }) {
    required(draft.planner.scenarios[id], 'Scenario');
    Reflect.deleteProperty(draft.planner.scenarios, id);
    tombstone(draft, id, now);
  },
});

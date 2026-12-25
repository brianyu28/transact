import { LIMITS } from '../schema/limits';
import type { FileSettings } from '../schema/types';
import { CommandError, defineCommand } from './define';

export const updateSettings = defineCommand<Partial<FileSettings>>({
  label: 'Change settings',
  run(draft, changes) {
    const { reconcileGraceDays: days } = changes;
    if (days !== undefined && !(Number.isInteger(days) && days >= 0 && days <= LIMITS.graceDays))
      throw new CommandError(`Enter a whole number of days, up to ${LIMITS.graceDays}.`);
    Object.assign(draft.settings, changes);
  },
});

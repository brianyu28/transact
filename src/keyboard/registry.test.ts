import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prefsStore } from '@/store/prefsStore';
import { attachHandlers, installKeyboard } from './registry';

const help = vi.fn();
const save = vi.fn();
let detach: () => void;

beforeEach(() => {
  // “Enter” stands in for any command on a bare key, “s” for a letter bound by the user.
  prefsStore.setState({ keybindings: { 'app.help': ['enter'], 'file.save': ['s'] } });
  const uninstall = installKeyboard();
  const remove = attachHandlers({ 'app.help': { run: help }, 'file.save': { run: save } });
  detach = () => {
    remove();
    uninstall();
  };
});
afterEach(() => {
  detach();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  prefsStore.setState({ keybindings: {} });
});

it('runs a command unless the focused control uses the key itself', async () => {
  await userEvent.keyboard('{Enter}');
  expect(help).toHaveBeenCalledTimes(1);
  document.body.appendChild(document.createElement('button')).focus();
  await userEvent.keyboard('{Enter}');
  expect(help).toHaveBeenCalledTimes(1);
});

it('runs nothing behind an open modal, even with focus outside it', async () => {
  const modal = document.body.appendChild(document.createElement('div'));
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  await userEvent.keyboard('{Enter}');
  expect(help).not.toHaveBeenCalled();
});

it('types a bound letter into a field instead of running its command', async () => {
  const input = document.body.appendChild(document.createElement('input'));
  input.focus();
  await userEvent.keyboard('s');
  expect(input.value).toBe('s');
  expect(save).not.toHaveBeenCalled();
});

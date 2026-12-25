import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEmptyDocument } from '@/domain/schema/defaults';

const model = createEmptyDocument({ appVersion: 'test' });

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('does the work on the main thread if the worker can’t load', async () => {
  class BrokenWorker {
    onerror: ((e: { message: string }) => void) | null = null;
    terminate() {}
    postMessage() {
      setTimeout(() => this.onerror?.({ message: 'load failed' }));
    }
  }
  vi.stubGlobal('Worker', BrokenWorker);
  const { io } = await import('./io');
  expect((await io.encode(model)).length).toBeGreaterThan(0);
  expect((await io.encode(model)).length).toBeGreaterThan(0);
});

it('refuses to write a file it couldn’t open again', async () => {
  const { io } = await import('./io');
  const invalid = { ...model, settings: { ...model.settings, locale: 42 } } as never;
  await expect(io.encode(invalid)).resolves.toBeDefined(); // backups keep whatever there is
  await expect(io.encode(invalid, { validate: true })).rejects.toThrow(/locale/);
});

import { describe, expect, it } from 'vitest';
import {
  destroyAppWindow,
  watchAppClose,
  type AppCloseWindow,
} from './app-close';

/**
 * A fake Tauri window: records the close-request handler and destroy calls,
 * and can simulate the user pressing the title-bar X / Alt+F4.
 */
function createFakeWindow(): {
  window: AppCloseWindow;
  handlers: Array<(event: { preventDefault(): void }) => void>;
  destroyCount: () => number;
  emitClose: () => boolean;
} {
  const handlers: Array<(event: { preventDefault(): void }) => void> = [];
  let destroyed = 0;
  const window: AppCloseWindow = {
    onCloseRequested: async (handler) => {
      handlers.push(handler);
      return () => {
        handlers.length = 0;
      };
    },
    destroy: async () => {
      destroyed += 1;
    },
  };
  const emitClose = (): boolean => {
    const event = {
      prevented: false,
      preventDefault: () => {
        event.prevented = true;
      },
    };
    for (const handler of handlers) handler(event);
    return event.prevented;
  };
  return { window, handlers, destroyCount: () => destroyed, emitClose };
}

/** Lets the subscription promise settle before the assertions run. */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('watchAppClose', () => {
  it('vetoes the OS close and asks for confirmation while the document is dirty', async () => {
    const fake = createFakeWindow();
    let confirmNeeded = 0;
    const dispose = watchAppClose(() => fake.window, {
      isDirty: () => true,
      onConfirmNeeded: () => {
        confirmNeeded += 1;
      },
    });
    expect(typeof dispose).toBe('function');
    await flush();

    const prevented = fake.emitClose();
    expect(prevented).toBe(true);
    expect(confirmNeeded).toBe(1);
    // The window is still alive — nothing was destroyed behind the dialog's back.
    expect(fake.destroyCount()).toBe(0);
  });

  it('lets a clean document close untouched', async () => {
    const fake = createFakeWindow();
    let confirmNeeded = 0;
    watchAppClose(() => fake.window, {
      isDirty: () => false,
      onConfirmNeeded: () => {
        confirmNeeded += 1;
      },
    });
    await flush();

    expect(fake.emitClose()).toBe(false);
    expect(confirmNeeded).toBe(0);
  });

  it('reads dirtiness at close-request time, not subscribe time', async () => {
    const fake = createFakeWindow();
    let dirty = false;
    let confirmNeeded = 0;
    watchAppClose(() => fake.window, {
      isDirty: () => dirty,
      onConfirmNeeded: () => {
        confirmNeeded += 1;
      },
    });
    await flush();

    expect(fake.emitClose()).toBe(false);
    dirty = true;
    expect(fake.emitClose()).toBe(true);
    expect(confirmNeeded).toBe(1);
  });

  it('stops watching after the disposer runs', async () => {
    const fake = createFakeWindow();
    const dispose = watchAppClose(() => fake.window, {
      isDirty: () => true,
      onConfirmNeeded: () => {},
    });
    dispose();
    await flush();

    expect(fake.handlers.length).toBe(0);
    expect(fake.emitClose()).toBe(false);
  });

  it('returns a no-op disposer outside the Tauri runtime', () => {
    const dispose = watchAppClose(() => null, {
      isDirty: () => true,
      onConfirmNeeded: () => {},
    });
    expect(() => dispose()).not.toThrow();
  });
});

describe('destroyAppWindow', () => {
  it('destroys the window exactly once', async () => {
    const fake = createFakeWindow();
    await destroyAppWindow(() => fake.window);
    expect(fake.destroyCount()).toBe(1);
  });

  it('does nothing outside the Tauri runtime', async () => {
    await expect(destroyAppWindow(() => null)).resolves.toBeUndefined();
  });

  it('survives a destroy failure', async () => {
    const failing: AppCloseWindow = {
      onCloseRequested: async () => () => {},
      destroy: async () => {
        throw new Error('already gone');
      },
    };
    await expect(destroyAppWindow(() => failing)).resolves.toBeUndefined();
  });
});

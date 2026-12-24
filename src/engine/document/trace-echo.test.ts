import { afterEach, describe, expect, it, vi } from 'vitest';
import { emitTraceLine, setTraceEcho } from './trace-echo';

describe('trace-echo', () => {
  afterEach(() => {
    setTraceEcho(null);
    vi.restoreAllMocks();
  });

  it('forwards a single-line rendering of the report to the installed sink', () => {
    const echo = vi.fn();
    setTraceEcho(echo);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    emitTraceLine('[Studio][OpenTrace]', { id: 'x-1', file: 'A.studio', totalMs: 12.5 });

    expect(info).toHaveBeenCalledTimes(1);
    expect(echo).toHaveBeenCalledTimes(1);
    const line = echo.mock.calls[0]?.[0] as string;
    expect(line.startsWith('[Studio][OpenTrace] ')).toBe(true);
    expect(line).toContain('"file":"A.studio"');
    expect(line).not.toContain('\n');
  });

  it('still prints to the console when no sink is installed', () => {
    setTraceEcho(null);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    emitTraceLine('[Studio][SaveTrace]', { id: 'x-2' });

    expect(info).toHaveBeenCalledTimes(1);
  });

  it('swallows sink failures — the echo never breaks the traced path', () => {
    setTraceEcho(() => {
      throw new Error('terminal echo unavailable');
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    expect(() => emitTraceLine('[Studio][OpenTrace]', { id: 'x-3' })).not.toThrow();
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('removing the sink stops the forwarding', () => {
    const echo = vi.fn();
    setTraceEcho(echo);
    setTraceEcho(null);
    vi.spyOn(console, 'info').mockImplementation(() => {});

    emitTraceLine('[Studio][OpenTrace]', { id: 'x-4' });

    expect(echo).not.toHaveBeenCalled();
  });
});

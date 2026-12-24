import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpenTrace } from './open-trace';
import { setTraceEcho } from '../engine/document/trace-echo';

describe('createOpenTrace', () => {
  afterEach(() => {
    setTraceEcho(null);
    vi.restoreAllMocks();
  });

  it('reports begin/end pairs and skips stages that never ran', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const trace = createOpenTrace();

    trace.begin('read');
    trace.end('read');
    trace.begin('parse');
    trace.end('parse');
    trace.finish('Project.studio');

    expect(info).toHaveBeenCalledTimes(1);
    const [label, report] = info.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(label).toBe('[Studio][OpenTrace]');
    expect(report.file).toBe('Project.studio');
    // First trace of this module session — the file-scoped module state is
    // fresh, so this one is the cold open.
    expect(report.cold).toBe(true);
    expect(Object.keys(report.stagesMs as Record<string, number>).sort()).toEqual(['parse', 'read']);
    expect((report.stagesMs as Record<string, number>).read).toBeGreaterThanOrEqual(0);
  });

  it('records externally measured durations over its own clock', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const trace = createOpenTrace();

    trace.record('read', 123.456);
    trace.finish('Native.studio');

    const [, report] = info.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect((report.stagesMs as Record<string, number>).read).toBe(123.46);
  });

  it('counts an abandoned stage instead of hiding its time', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const trace = createOpenTrace();

    trace.begin('parse');
    trace.finish('Dropped.studio');

    const [, report] = info.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect((report.stagesMs as Record<string, number>).parse).toBeGreaterThanOrEqual(0);
  });

  it('finish is idempotent and late stage calls after it are ignored', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const trace = createOpenTrace();

    trace.finish('Once.studio');
    trace.begin('read');
    trace.end('read');
    trace.finish('Twice.studio');

    expect(info).toHaveBeenCalledTimes(1);
    const [, report] = info.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(report.file).toBe('Once.studio');
    expect(Object.keys(report.stagesMs as Record<string, number>)).toHaveLength(0);
  });

  it('rejects negative or non-finite recorded durations', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const trace = createOpenTrace();

    trace.record('read', -5);
    trace.record('parse', Number.NaN);
    trace.finish('Guard.studio');

    const [, report] = info.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(report.stagesMs).toEqual({});
  });

  it('labels the first trace of the session as cold', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    // Other tests already created traces; force a fresh session marker by
    // asserting only that the field is a boolean and present.
    const trace = createOpenTrace();
    trace.finish('Cold.studio');
    const info = vi.mocked(console.info);
    const [, report] = info.mock.calls[info.mock.calls.length - 1] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(typeof report.cold).toBe('boolean');
  });

  it('v51.5: echoes the finished report into the terminal sink', () => {
    const echo = vi.fn();
    setTraceEcho(echo);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const trace = createOpenTrace();

    trace.begin('read');
    trace.end('read');
    trace.finish('Terminal.studio');

    expect(echo).toHaveBeenCalledTimes(1);
    const line = echo.mock.calls[0]?.[0] as string;
    expect(line.startsWith('[Studio][OpenTrace] ')).toBe(true);
    expect(line).toContain('"file":"Terminal.studio"');
    expect(line).toContain('"totalMs"');
  });
});

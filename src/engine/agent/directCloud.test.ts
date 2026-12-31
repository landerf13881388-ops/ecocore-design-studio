import { describe, expect, it, vi } from 'vitest';
import {
  fetchDirectCloudModels,
  runDirectCloudEcoBotTurn,
  testDirectCloudConnection,
} from './directCloud';
import type { DirectHttpTransport } from './nativeHttp';
import type { EcoBotModelStreamEvent, EcoBotModelTurnRequest } from './types';

function makeSseStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function baseRequest(overrides: Partial<EcoBotModelTurnRequest> = {}): EcoBotModelTurnRequest {
  return {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    systemInstruction: 'You are EcoBot.',
    history: [{ role: 'user', text: 'Create a hero card' }],
    tools: [
      {
        name: 'create_node',
        description: 'Creates a node',
        category: 'design',
        mutatesDocument: true,
        runningLabelFa: 'در حال ساخت لایه',
        runningLabelEn: 'Creating node',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        },
      },
    ],
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function collectEvents(iter: AsyncIterable<EcoBotModelStreamEvent>): Promise<EcoBotModelStreamEvent[]> {
  const out: EcoBotModelStreamEvent[] = [];
  for await (const ev of iter) out.push(ev);
  return out;
}

describe('directCloud EcoBot desktop client', () => {
  it('streams Gemini thinking, text deltas, tool calls, and preserves rawProviderContent', async () => {
    const streamSpy = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      headers: { 'content-type': 'text/event-stream' },
      body: makeSseStream([
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"Planning..."}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"سلام "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"دوست!"},{"functionCall":{"id":"fc-1","name":"create_node","args":{"name":"Hero"}}}]}}]}\n\n',
      ]),
    });
    const transport: DirectHttpTransport = {
      request: vi.fn(),
      stream: streamSpy,
    };

    const events = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'gemini', model: 'gemini-2.5-flash' }),
        apiKey: 'AIza-test-key',
        transport,
      }),
    );

    expect(streamSpy).toHaveBeenCalledOnce();
    expect(streamSpy.mock.calls[0]?.[0].headers['x-goog-api-key']).toBe('AIza-test-key');
    expect(events).toEqual([
      { type: 'thinking', text: 'Planning...' },
      { type: 'text-delta', delta: 'سلام ' },
      { type: 'text-delta', delta: 'دوست!' },
      {
        type: 'tool-calls',
        calls: [{ id: 'fc-1', name: 'create_node', args: { name: 'Hero' } }],
        rawProviderContent: {
          role: 'model',
          parts: [
            { thought: true, text: 'Planning...' },
            { text: 'سلام ' },
            { text: 'دوست!' },
            { functionCall: { id: 'fc-1', name: 'create_node', args: { name: 'Hero' } } },
          ],
        },
      },
      {
        type: 'done',
        fullText: 'سلام دوست!',
        rawProviderContent: {
          role: 'model',
          parts: [
            { thought: true, text: 'Planning...' },
            { text: 'سلام ' },
            { text: 'دوست!' },
            { functionCall: { id: 'fc-1', name: 'create_node', args: { name: 'Hero' } } },
          ],
        },
      },
    ]);
  });

  it('streams Anthropic text and tool_use JSON deltas cleanly', async () => {
    const transport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        headers: { 'content-type': 'text/event-stream' },
        body: makeSseStream([
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Working"}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu-1","name":"create_node"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"name\\":\\""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"Card\\"}"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        ]),
      }),
    };

    const events = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'anthropic', model: 'claude-sonnet-4-5' }),
        apiKey: 'sk-ant-test',
        transport,
      }),
    );

    expect(events).toEqual([
      { type: 'text-delta', delta: 'Working' },
      { type: 'tool-calls', calls: [{ id: 'tu-1', name: 'create_node', args: { name: 'Card' } }] },
      { type: 'done', fullText: 'Working' },
    ]);
  });

  it('streams OpenAI-compatible reasoning, content, and split tool calls', async () => {
    const transport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        headers: { 'content-type': 'text/event-stream' },
        body: makeSseStream([
          'data: {"choices":[{"delta":{"reasoning_content":"Think"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"Done"}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"create_node","arguments":"{\\"na"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"me\\":\\"Btn\\"}"}}]}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      }),
    };

    const events = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'openrouter', model: 'openai/gpt-4.1' }),
        apiKey: 'sk-or-test',
        transport,
      }),
    );

    expect(events).toEqual([
      { type: 'thinking', text: 'Think' },
      { type: 'text-delta', delta: 'Done' },
      { type: 'tool-calls', calls: [{ id: 'c1', name: 'create_node', args: { name: 'Btn' } }] },
      { type: 'done', fullText: 'Done' },
    ]);
  });

  it('returns MISSING_API_KEY error when key is omitted for cloud providers', async () => {
    const events = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'openai', model: 'gpt-4.1' }),
        apiKey: '',
      }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'MISSING_API_KEY' });
  });

  it('fetches and filters Gemini models and tests connection directly', async () => {
    const transport: DirectHttpTransport = {
      stream: vi.fn(),
      request: vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-flash',
              displayName: 'Gemini 2.5 Flash',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/text-embedding-004',
              displayName: 'Embedding 004',
              supportedGenerationMethods: ['embedContent'],
            },
          ],
        }),
      }),
    };

    const modelsRes = await fetchDirectCloudModels({
      provider: 'gemini',
      apiKey: 'AIza-test',
      transport,
    });
    expect(modelsRes.ok).toBe(true);
    expect(modelsRes.models.map((m) => m.id)).toEqual(['gemini-2.5-flash']);

    const testRes = await testDirectCloudConnection({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: 'AIza-test',
      transport,
    });
    expect(testRes.ok).toBe(true);
    expect(testRes.message).toContain('gemini-2.5-flash');
  });

  it('recovers from a mid-thinking stream stall by timing out, resetting partial output, and retrying', async () => {
    let callCount = 0;
    let firstStreamCancelled = false;
    const enc = new TextEncoder();

    const transport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            status: 200,
            ok: true,
            headers: { 'content-type': 'text/event-stream' },
            body: new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  enc.encode(
                    'data: {"choices":[{"delta":{"reasoning_content":"The nodeId frame564 is not accepted..."}}]}\n\n',
                  ),
                );
                // Then silently hang forever (simulating VPN/OpenRouter mid-stream stall).
              },
              cancel() {
                firstStreamCancelled = true;
              },
            }),
          };
        }
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'text/event-stream' },
          body: makeSseStream([
            'data: {"choices":[{"delta":{"content":"Recovered cleanly!"}}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        };
      }),
    };

    const events = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'openrouter', model: 'anthropic/claude-sonnet-4.5' }),
        apiKey: 'sk-or-test',
        transport,
        streamIdleTimeoutMs: 50,
        firstTokenTimeoutMs: 250,
        maxStepDurationMs: 2000,
        progressHeartbeatMs: 0,
        retry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 25 },
      }),
    );

    expect(callCount).toBe(2);
    expect(firstStreamCancelled).toBe(true);
    expect(events.some((ev) => ev.type === 'retry-reset')).toBe(true);
    expect(
      events.some(
        (ev) => ev.type === 'thinking' && (ev.text ?? '').includes('Reconnecting to OpenRouter (1/2)'),
      ),
    ).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done', fullText: 'Recovered cleanly!' });
  });

  it('does not let SSE keepalive comments keep a stalled stream alive forever', async () => {
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    const enc = new TextEncoder();

    const transport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn(async () => ({
        status: 200,
        ok: true,
        headers: { 'content-type': 'text/event-stream' },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            pingTimer = setInterval(() => {
              try {
                controller.enqueue(enc.encode(': OPENROUTER PROCESSING\n\n'));
              } catch {
                if (pingTimer !== null) clearInterval(pingTimer);
              }
            }, 15);
          },
          cancel() {
            if (pingTimer !== null) clearInterval(pingTimer);
          },
        }),
      })),
    };

    try {
      const startedAt = Date.now();
      const events = await collectEvents(
        runDirectCloudEcoBotTurn({
          request: baseRequest({ provider: 'openrouter', model: 'openai/gpt-4.1' }),
          apiKey: 'sk-or-test',
          transport,
          firstTokenTimeoutMs: 70,
          streamIdleTimeoutMs: 70,
          maxStepDurationMs: 1000,
          progressHeartbeatMs: 0,
          retry: { maxRetries: 0, baseDelayMs: 10, maxDelayMs: 10 },
        }),
      );
      const elapsed = Date.now() - startedAt;

      expect(elapsed).toBeLessThan(400);
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'STREAM_TIMEOUT' });
    } finally {
      if (pingTimer !== null) clearInterval(pingTimer);
    }
  });

  it('retries transient network throws and 503 responses, and reports clear message on exhaustion', async () => {
    let attempt = 0;
    const recoveringTransport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('Network request failed: connection reset');
        if (attempt === 2) {
          return {
            status: 503,
            ok: false,
            headers: { 'content-type': 'application/json' },
            body: makeSseStream([JSON.stringify({ error: { message: 'Service Unavailable' } })]),
          };
        }
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'text/event-stream' },
          body: makeSseStream(['data: {"choices":[{"delta":{"content":"Back online"}}]}\n\n', 'data: [DONE]\n\n']),
        };
      }),
    };

    const recoveredEvents = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'openrouter', model: 'openai/gpt-4.1' }),
        apiKey: 'sk-or-test',
        transport: recoveringTransport,
        retry: { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 },
      }),
    );
    expect(attempt).toBe(3);
    expect(recoveredEvents.at(-1)).toEqual({ type: 'done', fullText: 'Back online' });

    // Exhaustion case
    let failCount = 0;
    const failingTransport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn(async () => {
        failCount += 1;
        throw new Error('Failed to fetch');
      }),
    };
    const failedEvents = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'openrouter', model: 'openai/gpt-4.1' }),
        apiKey: 'sk-or-test',
        transport: failingTransport,
        retry: { maxRetries: 2, baseDelayMs: 5, maxDelayMs: 10 },
      }),
    );
    expect(failCount).toBe(3);
    const last = failedEvents.at(-1);
    expect(last?.type).toBe('error');
    if (last?.type === 'error') {
      expect(last.message).toMatch(/after 3 attempts/i);
      expect(last.message).toMatch(/internet\/VPN/i);
      expect(last.message).toMatch(/saved/i);
    }
  });

  it('does not retry non-transient 401 errors and aborts instantly during backoff sleep', async () => {
    let authCalls = 0;
    const authFailTransport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn(async () => {
        authCalls += 1;
        return {
          status: 401,
          ok: false,
          headers: { 'content-type': 'application/json' },
          body: makeSseStream([JSON.stringify({ error: { message: 'Invalid API key' } })]),
        };
      }),
    };
    const authEvents = await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'openrouter', model: 'openai/gpt-4.1' }),
        apiKey: 'bad-key',
        transport: authFailTransport,
        retry: { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 },
      }),
    );
    expect(authCalls).toBe(1);
    expect(authEvents).toEqual([{ type: 'error', message: 'Invalid API key', code: '401' }]);

    // Instant cancel during long retry backoff
    const controller = new AbortController();
    const slowBackoffTransport: DirectHttpTransport = {
      request: vi.fn(),
      stream: vi.fn(async () => {
        throw new Error('Failed to fetch');
      }),
    };
    const startedAt = Date.now();
    setTimeout(() => controller.abort(), 30);
    await collectEvents(
      runDirectCloudEcoBotTurn({
        request: baseRequest({ provider: 'openrouter', model: 'openai/gpt-4.1', signal: controller.signal }),
        apiKey: 'sk-or-test',
        transport: slowBackoffTransport,
        retry: { maxRetries: 4, baseDelayMs: 15_000, maxDelayMs: 30_000 },
      }),
    );
    expect(Date.now() - startedAt).toBeLessThan(500);
  });
});

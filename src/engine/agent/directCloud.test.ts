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
});

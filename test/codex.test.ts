import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { streamCodex } from "../src/codex.js";

function streamLines(events: object[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const e of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      }
      controller.close();
    },
  });
}

async function consume<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const x of gen) result.push(x);
  return result;
}

interface FetchMockCall {
  url: string;
  init: { body: string; headers: Record<string, string> };
}

function lastCall(mock: ReturnType<typeof vi.fn>): FetchMockCall {
  const calls = mock.mock.calls;
  const [url, init] = calls[calls.length - 1] as [string, { body: string; headers: Record<string, string> }];
  return { url, init };
}

describe("streamCodex", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does NOT send max_output_tokens (Codex backend rejects it)", async () => {
    fetchMock.mockResolvedValueOnce(new Response(streamLines([]), { status: 200 }));

    await consume(
      streamCodex({
        accessToken: "tok",
        accountId: "acct",
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
      }),
    );

    const { init } = lastCall(fetchMock);
    const body = JSON.parse(init.body);
    expect(body.max_output_tokens).toBeUndefined();
    expect(body.max_completion_tokens).toBeUndefined();
    expect(body.max_tokens).toBeUndefined();
  });

  it("sends required Codex headers", async () => {
    fetchMock.mockResolvedValueOnce(new Response(streamLines([]), { status: 200 }));

    await consume(
      streamCodex({
        accessToken: "tok",
        accountId: "acct",
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
      }),
    );

    const { init } = lastCall(fetchMock);
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(init.headers["chatgpt-account-id"]).toBe("acct");
    expect(init.headers["OpenAI-Beta"]).toBe("responses=experimental");
    expect(init.headers.originator).toBe("codex-oauth-client");
  });

  it("syncs prompt_cache_key with session_id and x-client-request-id headers", async () => {
    fetchMock.mockResolvedValueOnce(new Response(streamLines([]), { status: 200 }));

    await consume(
      streamCodex({
        accessToken: "tok",
        accountId: "acct",
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
        promptCacheKey: "my-session-id",
      }),
    );

    const { init } = lastCall(fetchMock);
    const body = JSON.parse(init.body);
    expect(body.prompt_cache_key).toBe("my-session-id");
    expect(init.headers.session_id).toBe("my-session-id");
    expect(init.headers["x-client-request-id"]).toBe("my-session-id");
  });

  it("clamps long prompt_cache_key to 64 chars with hash suffix", async () => {
    fetchMock.mockResolvedValueOnce(new Response(streamLines([]), { status: 200 }));

    const longKey = `ggboss-worker:my-project:${"x".repeat(100)}`;
    await consume(
      streamCodex({
        accessToken: "tok",
        accountId: "acct",
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
        promptCacheKey: longKey,
      }),
    );

    const body = JSON.parse(lastCall(fetchMock).init.body);
    expect(body.prompt_cache_key.length).toBeLessThanOrEqual(64);
    expect(body.prompt_cache_key).toMatch(/:[0-9a-f]{8}$/);
    expect(body.prompt_cache_key.startsWith("ggboss-worker:my-project")).toBe(true);
  });

  it("throws CodexError with statusCode and surfaces 'detail' field", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Unsupported parameter: max_output_tokens" }), {
        status: 400,
        headers: { "content-type": "application/json", "x-oai-request-id": "req_abc" },
      }),
    );

    await expect(
      consume(
        streamCodex({
          accessToken: "tok",
          accountId: "acct",
          model: "gpt-5.5",
          messages: [{ role: "user", content: "hi" }],
        }),
      ),
    ).rejects.toMatchObject({
      message: "Unsupported parameter: max_output_tokens",
      statusCode: 400,
      requestId: "req_abc",
    });
  });

  it("yields text_delta events from SSE stream", async () => {
    const events = [
      { type: "response.output_text.delta", delta: "Hello" },
      { type: "response.output_text.delta", delta: ", world!" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 5, output_tokens: 3 } },
      },
    ];
    fetchMock.mockResolvedValueOnce(new Response(streamLines(events), { status: 200 }));

    const collected = await consume(
      streamCodex({
        accessToken: "tok",
        accountId: "acct",
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
      }),
    );

    expect(collected).toEqual([
      { type: "text_delta", text: "Hello" },
      { type: "text_delta", text: ", world!" },
      { type: "done", usage: { inputTokens: 5, outputTokens: 3 } },
    ]);
  });

  it("yields tool_call event when function_call appears", async () => {
    const events = [
      {
        type: "response.output_item.added",
        item: {
          type: "function_call",
          call_id: "call_1",
          name: "get_weather",
          arguments: '{"city":"Tokyo"}',
        },
      },
      { type: "response.completed", response: {} },
    ];
    fetchMock.mockResolvedValueOnce(new Response(streamLines(events), { status: 200 }));

    const collected = await consume(
      streamCodex({
        accessToken: "tok",
        accountId: "acct",
        model: "gpt-5.5",
        messages: [{ role: "user", content: "weather in Tokyo?" }],
      }),
    );

    expect(collected[0]).toEqual({
      type: "tool_call",
      id: "call_1",
      name: "get_weather",
      arguments: '{"city":"Tokyo"}',
    });
  });

  it("uses custom baseUrl when provided", async () => {
    fetchMock.mockResolvedValueOnce(new Response(streamLines([]), { status: 200 }));

    await consume(
      streamCodex({
        accessToken: "tok",
        accountId: "acct",
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
        baseUrl: "https://proxy.example.com/api",
      }),
    );

    expect(lastCall(fetchMock).url).toBe("https://proxy.example.com/api/codex/responses");
  });
});

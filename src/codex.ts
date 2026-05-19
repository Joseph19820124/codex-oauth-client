import os from "node:os";
import type { CodexEvent, CodexStreamOptions } from "./types.js";
import { CodexError } from "./errors.js";

const DEFAULT_BASE_URL = "https://chatgpt.com/backend-api";
const MAX_CACHE_KEY_LENGTH = 64;

function normalizeCacheKey(key: string): string {
  if (key.length <= MAX_CACHE_KEY_LENGTH) return key;
  // FNV-1a hash to keep different long keys distinguishable after truncation
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hashHex = (hash >>> 0).toString(16).padStart(8, "0");
  return `${key.slice(0, MAX_CACHE_KEY_LENGTH - hashHex.length - 1)}:${hashHex}`;
}

export async function* streamCodex(
  options: CodexStreamOptions,
): AsyncGenerator<CodexEvent, void, unknown> {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const url = `${baseUrl}/codex/responses`;

  const cacheKey = normalizeCacheKey(options.promptCacheKey ?? "codex-oauth-client");

  const body: Record<string, unknown> = {
    model: options.model,
    store: false,
    stream: true,
    instructions: options.systemPrompt ?? "You are a helpful coding assistant.",
    input: options.messages.map((m) => ({
      role: m.role,
      content: [
        {
          type: m.role === "assistant" ? "output_text" : "input_text",
          text: m.content,
        },
      ],
    })),
    tool_choice: "auto",
    parallel_tool_calls: true,
    include: ["reasoning.encrypted_content"],
    reasoning: { effort: options.reasoning ?? "none", summary: "auto" },
    prompt_cache_key: cacheKey,
  };

  if (options.tools?.length) {
    body.tools = options.tools.map((t) => ({
      type: "function",
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    Authorization: `Bearer ${options.accessToken}`,
    "OpenAI-Beta": "responses=experimental",
    originator: options.originator ?? "codex-oauth-client",
    "User-Agent": `codex-oauth-client (${os.platform()} ${os.release()}; ${os.arch()})`,
    "chatgpt-account-id": options.accountId,
    // Codex backend routes cache lookups by header, not body — these MUST match prompt_cache_key
    session_id: cacheKey,
    "x-client-request-id": cacheKey,
  };

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const parsed = parseErrorBody(text);
    const requestId =
      parsed.requestId ??
      response.headers.get("x-request-id") ??
      response.headers.get("openai-request-id") ??
      response.headers.get("x-oai-request-id") ??
      undefined;
    throw new CodexError(parsed.message ?? `Codex API returned HTTP ${response.status}.`, {
      statusCode: response.status,
      ...(requestId ? { requestId } : {}),
    });
  }

  if (!response.body) {
    throw new CodexError("No response body from Codex API");
  }

  yield* parseSSE(response.body);
}

async function* parseSSE(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<CodexEvent, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);

      const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (!dataLine) continue;
      const payload = dataLine.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;

      try {
        const event = JSON.parse(payload) as Record<string, unknown>;
        const mapped = mapCodexEvent(event);
        if (mapped) yield mapped;
      } catch {
        // malformed chunk — ignore
      }
    }
  }
}

function mapCodexEvent(event: Record<string, unknown>): CodexEvent | null {
  const type = event.type as string;
  switch (type) {
    case "response.output_text.delta":
      return { type: "text_delta", text: (event.delta as string) ?? "" };

    case "response.reasoning_summary_text.delta":
      return { type: "reasoning_delta", text: (event.delta as string) ?? "" };

    case "response.output_item.added": {
      const item = event.item as Record<string, unknown> | undefined;
      if (item?.type === "function_call") {
        return {
          type: "tool_call",
          id: (item.call_id as string) ?? "",
          name: (item.name as string) ?? "",
          arguments: (item.arguments as string) ?? "",
        };
      }
      return null;
    }

    case "response.completed": {
      const usage = (
        event.response as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined
      )?.usage;
      const result: CodexEvent = { type: "done" };
      if (usage) {
        result.usage = {
          inputTokens: usage.input_tokens ?? 0,
          outputTokens: usage.output_tokens ?? 0,
        };
      }
      return result;
    }

    case "error": {
      const nested = event.error as Record<string, unknown> | undefined;
      const message =
        (nested?.message as string | undefined) ??
        (event.message as string | undefined) ??
        "Codex stream emitted an error chunk without a message.";
      const code =
        (nested?.code as string | undefined) ??
        (nested?.type as string | undefined) ??
        (event.code as string | undefined);
      return code ? { type: "error", message, code } : { type: "error", message };
    }

    default:
      return null;
  }
}

function parseErrorBody(text: string): { message?: string; requestId?: string } {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const error = parsed.error as Record<string, unknown> | undefined;
    const detail = parsed.detail;
    const message =
      (error?.message as string | undefined) ??
      (parsed.message as string | undefined) ??
      (typeof detail === "string" ? detail : undefined);
    const requestId = (parsed.request_id as string | undefined) ?? undefined;
    return { message, requestId };
  } catch {
    return { message: text };
  }
}

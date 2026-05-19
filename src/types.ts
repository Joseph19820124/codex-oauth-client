export interface OAuthCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  accountId?: string;
}

export interface OAuthLoginCallbacks {
  onOpenUrl: (url: string) => void;
  onStatus?: (msg: string) => void;
}

export type CodexMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string }
  | { role: "system"; content: string };

export interface CodexTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface CodexStreamOptions {
  accessToken: string;
  accountId: string;
  model: string;
  messages: CodexMessage[];
  tools?: CodexTool[];
  systemPrompt?: string;
  promptCacheKey?: string;
  reasoning?: "none" | "low" | "medium" | "high";
  baseUrl?: string;
  originator?: string;
  signal?: AbortSignal;
}

export type CodexEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "done"; usage?: { inputTokens: number; outputTokens: number } }
  | { type: "error"; message: string; code?: string };

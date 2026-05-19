# codex-oauth-client

OAuth client for OpenAI's ChatGPT/Codex backend. Sign in with your **ChatGPT subscription** (Plus/Pro/Team) and stream `gpt-5.5`, `gpt-5.4`, `gpt-5.3-codex` via the same protocol the official Codex CLI uses — **no API key, no per-token billing**.

> ⚠️ This package talks to `chatgpt.com/backend-api/codex/responses`, OpenAI's product backend. It is reverse-engineered from publicly observed Codex CLI behavior and is **not an official OpenAI SDK**. See [Disclaimer](#disclaimer) before depending on it.

## Why

Two different OpenAI backends, two different cost models:

| Backend | Auth | Cost | Stable contract? |
|---------|------|------|-----------------|
| `api.openai.com/v1/responses` | API key (`sk-...`) | per token | ✅ Yes — versioned, documented |
| `chatgpt.com/backend-api/codex/responses` | ChatGPT OAuth | flat subscription | ❌ Internal API |

If you've already paid for ChatGPT Plus/Pro, this library lets you use that subscription for programmatic GPT-5 access. Same models, no extra API bill.

## Install

```bash
npm i codex-oauth-client
# or
pnpm add codex-oauth-client
# or
bun add codex-oauth-client
```

Requires **Node 20+** (uses Web Crypto and global `fetch`).

## Quickstart

### 1. Log in once

```typescript
import { loginOpenAI, InMemoryStore } from "codex-oauth-client";

const store = new InMemoryStore();
const creds = await loginOpenAI({
  callbacks: {
    onOpenUrl: (url) => console.log(`Open in browser: ${url}`),
    onStatus: (msg) => console.log(msg),
  },
});
await store.save(creds);
// creds = { accessToken, refreshToken, expiresAt, accountId }
```

The library opens a local server on `127.0.0.1:1455`, prints an OAuth URL,
you sign in with your ChatGPT account in the browser, and control returns
to your code with the tokens.

### 2. Stream a completion

```typescript
import { streamCodex } from "codex-oauth-client";

const stream = streamCodex({
  accessToken: creds.accessToken,
  accountId: creds.accountId!,
  model: "gpt-5.5",
  messages: [{ role: "user", content: "Explain CRDTs in two sentences." }],
});

for await (const event of stream) {
  if (event.type === "text_delta") process.stdout.write(event.text);
  if (event.type === "done") console.log("\nUsage:", event.usage);
}
```

### 3. Refresh tokens automatically

```typescript
import { refreshOpenAIToken, isTokenExpired } from "codex-oauth-client";

async function getValidToken(): Promise<string> {
  let creds = await store.load();
  if (!creds) throw new Error("Not logged in. Run loginOpenAI() first.");

  if (isTokenExpired(creds)) {
    creds = await refreshOpenAIToken(creds.refreshToken);
    await store.save(creds);
  }
  return creds.accessToken;
}
```

## API

### `loginOpenAI(opts) → Promise<OAuthCredentials>`

Runs the OAuth PKCE flow with a local callback server on `127.0.0.1:1455`.

```typescript
await loginOpenAI({
  callbacks: {
    onOpenUrl: (url: string) => void,    // show URL or auto-open browser
    onStatus?: (msg: string) => void,    // optional progress messages
  },
  originator?: string,                    // shown in OpenAI's audit logs (default: "codex-oauth-client")
  timeoutMs?: number,                     // default 120_000 (2 minutes)
});
```

### `refreshOpenAIToken(refreshToken) → Promise<OAuthCredentials>`

Exchanges a refresh token for a new access token. Refresh tokens are also rotated.

### `isTokenExpired(creds, marginMs?) → boolean`

Returns true if the access token will expire within `marginMs` (default 5 minutes).

### `streamCodex(opts) → AsyncGenerator<CodexEvent>`

Streams a response from `chatgpt.com/backend-api/codex/responses`.

```typescript
streamCodex({
  accessToken: string,
  accountId: string,
  model: "gpt-5.5" | "gpt-5.4" | "gpt-5.3-codex" | string,
  messages: CodexMessage[],
  tools?: CodexTool[],
  systemPrompt?: string,
  promptCacheKey?: string,                 // ≤64 chars; auto-clamped with FNV-1a hash if longer
  reasoning?: "none" | "low" | "medium" | "high",
  originator?: string,
  signal?: AbortSignal,
  baseUrl?: string,                        // override for testing
});
```

### `CodexEvent` variants

```typescript
type CodexEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "done"; usage?: { inputTokens: number; outputTokens: number } }
  | { type: "error"; message: string; code?: string };
```

### Persistent credential storage

`InMemoryStore` is provided for testing. **For production, implement `CredentialStore` with an OS keychain** — never write OAuth tokens to plain files.

```typescript
import type { CredentialStore } from "codex-oauth-client";
import * as keyring from "@napi-rs/keyring";

class KeychainStore implements CredentialStore {
  constructor(private service: string, private account: string) {}
  async save(creds) {
    await keyring.setPassword(this.service, this.account, JSON.stringify(creds));
  }
  async load() {
    const j = await keyring.getPassword(this.service, this.account);
    return j ? JSON.parse(j) : null;
  }
  async clear() {
    await keyring.deletePassword(this.service, this.account);
  }
}
```

## Context window gotcha

Same model, different limits depending on which backend:

| Model | API key | Codex (OAuth) |
|-------|---------|---------------|
| gpt-5.5 | 1,050,000 | **272,000** |
| gpt-5.4 | 1,050,000 | **272,000** |

If your code auto-compacts or chunks long conversations, detect Codex transport:

```typescript
const isCodexTransport = creds.accountId !== undefined;  // only set on OAuth path
```

## Known quirks (verified against current backend)

- ❌ Do **not** send `max_output_tokens` — Codex backend rejects it as "Unsupported parameter".
- ✅ `OpenAI-Beta: responses=experimental` header is required.
- ✅ `session_id` and `x-client-request-id` headers **must equal** `prompt_cache_key` (in body) for cache hits to register.
- ✅ Header is `chatgpt-account-id` (lowercase), not `x-account-id` or `account-id`.
- ✅ Request ID may appear in `x-oai-request-id` (newest), `openai-request-id`, or `x-request-id` headers — this library checks all three.
- ✅ `prompt_cache_key` is auto-clamped to 64 chars with FNV-1a hash suffix to keep cache key namespaces distinguishable.

## Disclaimer

This library calls **internal OpenAI ChatGPT product endpoints** under the same pattern the official Codex CLI uses. It is:

- 🟡 **Not** an official OpenAI SDK
- 🟡 **Not** affiliated with OpenAI in any way
- 🟡 Subject to backend changes without notice (no SLA, no deprecation policy)
- 🟡 Of unclear standing under OpenAI's Terms of Service — use at your own risk
- 🟡 May trigger fraud detection on heavy/parallel use — not recommended for high-throughput production

For commercial / SLA-bound workloads, use `api.openai.com` with an API key instead.

## Development

```bash
git clone https://github.com/Joseph19820124/codex-oauth-client
cd codex-oauth-client
npm install
npm test            # vitest
npm run build       # tsc → dist/
npm run typecheck   # tsc --noEmit
```

## License

MIT. See [LICENSE](LICENSE).

## Acknowledgments

The implementation is closely modeled on the OAuth + Codex protocol handling in [@kenkaiiii/ggcoder](https://github.com/KenKaiii/gg-framework). Many of the documented quirks above were discovered by ggcoder's maintainer; this library extracts that knowledge into a reusable, minimal form.

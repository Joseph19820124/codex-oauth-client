import http from "node:http";
import crypto from "node:crypto";
import { generatePKCE } from "./pkce.js";
import { extractAccountId } from "./jwt.js";
import type { OAuthCredentials, OAuthLoginCallbacks } from "./types.js";

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
const TOKEN_URL = "https://auth.openai.com/oauth/token";
const REDIRECT_PORT = 1455;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/auth/callback`;
const SCOPE = "openid profile email offline_access api.connectors.read api.connectors.invoke";

export interface LoginOptions {
  callbacks: OAuthLoginCallbacks;
  originator?: string;
  timeoutMs?: number;
}

export async function loginOpenAI(opts: LoginOptions): Promise<OAuthCredentials> {
  const { verifier, challenge } = await generatePKCE();
  const state = crypto.randomBytes(16).toString("hex");

  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("scope", SCOPE);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("id_token_add_organizations", "true");
  url.searchParams.set("codex_cli_simplified_flow", "true");
  url.searchParams.set("originator", opts.originator ?? "codex-oauth-client");

  const code = await loginWithLocalServer(url.toString(), state, opts);
  const creds = await exchangeCode(code, verifier);

  const accountId = extractAccountId(creds.accessToken);
  if (!accountId) {
    throw new Error(
      "Could not extract chatgpt_account_id from JWT — does this account have Codex access?",
    );
  }
  creds.accountId = accountId;
  return creds;
}

function loginWithLocalServer(
  authUrl: string,
  expectedState: string,
  opts: LoginOptions,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let received: string | null = null;

    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "", "http://localhost");
      if (url.pathname !== "/auth/callback") {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      if (url.searchParams.get("state") !== expectedState) {
        res.statusCode = 400;
        res.end("State mismatch");
        return;
      }
      received = url.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<html><body><h1>Login successful!</h1><p>You can close this tab.</p></body></html>",
      );
      server.close();
    });

    server.on("error", reject);
    server.on("close", () => {
      if (received) resolve(received);
      else reject(new Error("Local server closed without receiving authorization code."));
    });

    server.listen(REDIRECT_PORT, "127.0.0.1", () => {
      opts.callbacks.onOpenUrl(authUrl);
      opts.callbacks.onStatus?.("Waiting for browser callback...");
    });

    setTimeout(() => {
      if (!received) server.close();
    }, opts.timeoutMs ?? 120_000);
  });
}

async function exchangeCode(code: string, verifier: string): Promise<OAuthCredentials> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Token exchange failed (HTTP ${response.status}): ${text}`);
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
}

export async function refreshOpenAIToken(refreshToken: string): Promise<OAuthCredentials> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Token refresh failed (HTTP ${response.status}): ${text}`);
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };

  const creds: OAuthCredentials = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };

  const accountId = extractAccountId(creds.accessToken);
  if (accountId) creds.accountId = accountId;
  return creds;
}

export function isTokenExpired(creds: OAuthCredentials, marginMs: number = 5 * 60 * 1000): boolean {
  return creds.expiresAt - Date.now() < marginMs;
}

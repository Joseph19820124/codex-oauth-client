import type { OAuthCredentials } from "./types.js";

export interface CredentialStore {
  save(creds: OAuthCredentials): Promise<void>;
  load(): Promise<OAuthCredentials | null>;
  clear(): Promise<void>;
}

/**
 * In-memory store. NOT for production — tokens are lost on process exit.
 *
 * For production, implement CredentialStore with an OS keychain
 * (e.g. @napi-rs/keyring, keytar) — never write tokens to plain files.
 */
export class InMemoryStore implements CredentialStore {
  private creds: OAuthCredentials | null = null;

  async save(creds: OAuthCredentials): Promise<void> {
    this.creds = creds;
  }

  async load(): Promise<OAuthCredentials | null> {
    return this.creds;
  }

  async clear(): Promise<void> {
    this.creds = null;
  }
}

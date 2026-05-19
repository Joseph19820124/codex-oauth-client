import { describe, it, expect } from "vitest";
import { decodeJwt, extractAccountId } from "../src/jwt.js";

function makeJWT(payload: object): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.fakesignature`;
}

describe("decodeJwt", () => {
  it("decodes a valid JWT payload", () => {
    const token = makeJWT({ sub: "user-123", iat: 1700000000 });
    expect(decodeJwt(token)).toEqual({ sub: "user-123", iat: 1700000000 });
  });

  it("returns null for malformed tokens", () => {
    expect(decodeJwt("only-one-part")).toBeNull();
    expect(decodeJwt("two.parts")).toBeNull();
    expect(decodeJwt("")).toBeNull();
    expect(decodeJwt("a.b.c.d")).toBeNull();
  });

  it("returns null for invalid base64 in payload", () => {
    expect(decodeJwt("header.!!!invalid!!!.sig")).toBeNull();
  });
});

describe("extractAccountId", () => {
  it("extracts chatgpt_account_id from nested claim", () => {
    const token = makeJWT({
      sub: "user-123",
      "https://api.openai.com/auth": { chatgpt_account_id: "acct_abc123" },
    });
    expect(extractAccountId(token)).toBe("acct_abc123");
  });

  it("returns null when nested claim is missing", () => {
    const token = makeJWT({ sub: "user-123" });
    expect(extractAccountId(token)).toBeNull();
  });

  it("returns null when chatgpt_account_id is missing inside claim", () => {
    const token = makeJWT({ "https://api.openai.com/auth": { other_field: "x" } });
    expect(extractAccountId(token)).toBeNull();
  });

  it("returns null for empty chatgpt_account_id", () => {
    const token = makeJWT({ "https://api.openai.com/auth": { chatgpt_account_id: "" } });
    expect(extractAccountId(token)).toBeNull();
  });

  it("returns null for non-string chatgpt_account_id", () => {
    const token = makeJWT({ "https://api.openai.com/auth": { chatgpt_account_id: 123 } });
    expect(extractAccountId(token)).toBeNull();
  });
});

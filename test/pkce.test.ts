import { describe, it, expect } from "vitest";
import { generatePKCE } from "../src/pkce.js";

describe("generatePKCE", () => {
  it("generates verifier of expected length", async () => {
    const { verifier } = await generatePKCE();
    // 32 bytes base64url-encoded ≈ 43 chars
    expect(verifier.length).toBeGreaterThanOrEqual(42);
    expect(verifier.length).toBeLessThanOrEqual(44);
  });

  it("generates different verifier on each call", async () => {
    const a = await generatePKCE();
    const b = await generatePKCE();
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.challenge).not.toBe(b.challenge);
  });

  it("challenge is base64url-encoded (no +, /, or = chars)", async () => {
    const { challenge } = await generatePKCE();
    expect(challenge).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(challenge).not.toContain("+");
    expect(challenge).not.toContain("/");
    expect(challenge).not.toContain("=");
  });

  it("verifier is base64url-encoded", async () => {
    const { verifier } = await generatePKCE();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

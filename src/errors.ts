export class CodexError extends Error {
  readonly statusCode?: number;
  readonly requestId?: string;
  readonly hint?: string;

  constructor(
    message: string,
    opts: { statusCode?: number; requestId?: string; hint?: string } = {},
  ) {
    super(message);
    this.name = "CodexError";
    this.statusCode = opts.statusCode;
    this.requestId = opts.requestId;
    this.hint = opts.hint;
  }
}

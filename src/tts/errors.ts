export class TtsError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class TtsConnectionError extends TtsError {}

export class TtsProtocolError extends TtsError {}

export interface TtsRequestStateErrorOptions extends ErrorOptions {
  mayHaveExecuted: boolean;
  retryable: boolean;
}

export class TtsRequestTimeoutError extends TtsError {
  public readonly mayHaveExecuted: boolean;
  public readonly retryable: boolean;

  public constructor(message: string, options?: Partial<TtsRequestStateErrorOptions>) {
    super(message, options);
    this.mayHaveExecuted = options?.mayHaveExecuted ?? false;
    this.retryable = options?.retryable ?? !this.mayHaveExecuted;
  }
}

export class TtsRequestAbortedError extends TtsError {
  public readonly mayHaveExecuted: boolean;
  public readonly retryable: boolean;

  public constructor(message: string, options?: Partial<TtsRequestStateErrorOptions>) {
    super(message, options);
    this.mayHaveExecuted = options?.mayHaveExecuted ?? false;
    this.retryable = options?.retryable ?? !this.mayHaveExecuted;
  }
}

export class TtsLuaError extends TtsError {}

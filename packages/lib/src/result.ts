export const toError = (e: unknown): Error =>
  e instanceof Error ? e : new Error(String(e));

/** Tagged failure carried in a `Result` error channel. */
export interface TaggedError<K extends string> {
  readonly kind: K;
  readonly message: string;
  readonly cause?: unknown;
}

/** `onReject` / `onThrow` mapper that tags any thrown value with `kind`. */
export const tagError =
  <K extends string>(kind: K) =>
  (cause: unknown): TaggedError<K> => ({
    kind,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

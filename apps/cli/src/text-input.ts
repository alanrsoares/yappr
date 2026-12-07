/** Piped stdin, trimmed; "" from a terminal. Waits for the pipe to close. */
export const readStdin = async () =>
  process.stdin.isTTY ? "" : (await Bun.stdin.text()).trim();

/**
 * `speak`: the argument text, or piped stdin when there is none. Stdin is not
 * read when text is given, so an open pipe (ssh, CI, `while read`) never blocks it.
 */
export const textOrStdin = async (text: string, stdin: () => Promise<string>) =>
  text || stdin();

/** `chat`: the prompt, then piped stdin, so `git diff | yappr chat "review"` works. */
export const promptAndStdin = async (
  prompt: string,
  stdin: () => Promise<string>,
) => [prompt, await stdin()].filter(Boolean).join("\n\n");

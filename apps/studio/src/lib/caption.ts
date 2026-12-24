/** Extra weight for the pause a reader makes after punctuation, in characters. */
const pauseAfter = (word: string) =>
  /[.!?…]["')\]]*$/.test(word) ? 6 : /[,;:—–]$/.test(word) ? 3 : 0;

/**
 * Words with the whitespace that follows them, so that joining restores the text.
 * Only the first word looks for leading whitespace: a blank text stays linear.
 */
export const captionWords = (text: string) =>
  text.match(/^\s*\S+\s*|\S+\s*/g) ?? [];

/**
 * When each word of `text` starts, or nothing when the server divided the text into
 * other words: Python and JavaScript disagree on a few rare whitespace characters.
 */
export function startsOf(
  text: string,
  heard: readonly { text: string; start: number }[],
) {
  const words = captionWords(text);
  const same =
    words.length === heard.length &&
    heard.every((w, i) => w.text === words[i]?.trim());
  return same ? heard.map((w) => w.start) : undefined;
}

/** How many words have started at `time`, from the moments when they were heard. */
export function spokenCount(
  words: readonly string[],
  {
    starts,
    time,
    duration,
  }: { starts?: readonly number[]; time: number; duration: number },
) {
  if (time <= 0 || duration <= 0) return 0;
  // Also until the timings arrive, and always without a speech to text engine.
  if (starts?.length !== words.length)
    return estimatedCount(words, time / duration);
  const next = starts.findIndex((start) => start > time);
  return next < 0 ? words.length : next;
}

/** How many words have started at `progress` (0 to 1), judged by their length. */
function estimatedCount(words: readonly string[], progress: number) {
  const weights = words.map(
    (w) => w.trim().length + 1 + pauseAfter(w.trimEnd()),
  );
  const target = Math.min(1, progress) * weights.reduce((sum, w) => sum + w, 0);
  let sum = 0;
  let count = 0;
  for (const weight of weights) {
    if (sum >= target) break;
    sum += weight;
    count++;
  }
  return count;
}

/** The sentence being spoken: its words, and how many of them have started. */
export function currentLine(words: readonly string[], spoken: number) {
  const at = Math.max(0, spoken - 1);
  const ends = (w: string) => /[.!?…]["')\]]*\s*$|\n/.test(w);
  let from = at;
  while (from > 0 && !ends(words[from - 1] ?? "")) from--;
  let to = at;
  while (to < words.length - 1 && !ends(words[to] ?? "")) to++;
  return { words: words.slice(from, to + 1), spoken: spoken - from };
}

const MIN_CLIP_SEC = 0.5;
const round = (sec: number) => Math.round(sec * 100) / 100;

/** Move one edge of a trim, at least `MIN_CLIP_SEC` from the other and inside the clip. */
export function moveEdge(
  edge: "start" | "end",
  toSec: number,
  { start, end, duration }: { start: number; end: number; duration: number },
): { start: number; end: number } {
  // Round before the limits: a rounded limit can fall outside the clip.
  const to = round(toSec);
  return edge === "start"
    ? { start: Math.max(0, Math.min(to, end - MIN_CLIP_SEC)), end }
    : { start, end: Math.min(duration, Math.max(to, start + MIN_CLIP_SEC)) };
}

/** Advice about the length of a reference, from what cloning engines handle well. */
export const lengthAdvice = (sec: number) =>
  sec < 3
    ? "Too short for a good clone. Use 5 to 10 seconds."
    : sec > 15
      ? "Longer than needed. Use 5 to 10 seconds."
      : "Good length.";

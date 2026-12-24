/** How far the eyes move, in units of the face's 24-unit box. */
const REACH = 2.2;
/** At this distance in pixels the eyes are halfway to their limit. */
const HALF_WAY = 120;

/** Where eyes at `from` look to see `to`: far things pull them further, but never past `REACH`. */
export function gaze(
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const scale = REACH / (Math.hypot(dx, dy) + HALF_WAY);
  return { x: dx * scale, y: dy * scale };
}

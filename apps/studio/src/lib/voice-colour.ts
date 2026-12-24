/** Hues in `styles.css` (`[data-voice="0"]` and up). */
const HUES = 8;

/** The `data-voice` value of a voice. The id picks the hue, so it never changes; no id is white. */
export function voiceColour(voiceId: string | null | undefined): string {
  if (!voiceId) return "none";
  // FNV-1a. The seed was picked so that neighbours in Kokoro's list differ in hue.
  let hash = 2128;
  for (let i = 0; i < voiceId.length; i++) {
    hash = Math.imul(hash ^ voiceId.charCodeAt(i), 0x01000193) >>> 0;
  }
  // `>>> 0` keeps it unsigned: a negative remainder names no hue.
  return String(((hash ^ (hash >>> 15)) >>> 0) % HUES);
}

/** Hues in `styles.css` (`[data-voice="0"]` and up). */
const HUES = 8;

function voiceHash(voiceId: string) {
  // FNV-1a. The seed was picked so that neighbours in Kokoro's list differ in hue.
  let hash = 2128;
  for (let i = 0; i < voiceId.length; i++) {
    hash = Math.imul(hash ^ voiceId.charCodeAt(i), 0x01000193) >>> 0;
  }
  // `>>> 0` keeps it unsigned: a negative remainder names no hue.
  return (hash ^ (hash >>> 15)) >>> 0;
}

/** The `data-voice` value of a voice. The id picks the hue, so it never changes; no id has no hue. */
export const voiceColour = (voiceId: string | null | undefined) =>
  voiceId ? String(voiceHash(voiceId) % HUES) : "none";

/** Which pair of eyes a voice has. It uses other digits of the hash than the hue does. */
export const voiceEyes = (voiceId: string | null | undefined, pairs: number) =>
  voiceId ? Math.floor(voiceHash(voiceId) / HUES) % pairs : 0;

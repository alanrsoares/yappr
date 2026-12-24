import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";
import type { FC } from "react";
import { useId, useMemo } from "react";
import { captionWords, spokenCount } from "../lib/caption.js";
import { voiceColour } from "../lib/voice-colour.js";
import type { Track } from "../state/studio.js";
import { Caption } from "./caption.js";
import { Button, Hint, Kbd, Label, Mono } from "./ui.js";

interface SpeakViewProps {
  voice: ElevenLabsVoice | null;
  text: string;
  onText: (text: string) => void;
  speed: number;
  onSpeed: (speed: number) => void;
  health: HealthResponse | null;
  ready: boolean;
  speaking: boolean;
  error: string | null;
  onSpeak: () => void;
  track: Track | null;
  /** Position in the track, 0 to 1. */
  progress: number;
  playing: boolean;
}

export const SpeakView: FC<SpeakViewProps> = ({
  voice,
  text,
  onText,
  speed,
  onSpeed,
  health,
  ready,
  speaking,
  error,
  onSpeak,
  track,
  progress,
  playing,
}) => {
  const scriptId = useId();
  const speedId = useId();
  const words = useMemo(() => captionWords(text), [text]);
  // The script lights up only while the player holds a take of exactly this text.
  // Once it stops, a newly chosen voice takes the script over.
  const live =
    track !== null &&
    track.text === text.trim() &&
    (playing || track.voiceId === voice?.voice_id);
  const canSpeed = Boolean(health?.tts_features?.speed);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col gap-6">
      <div
        className="flex-1"
        data-voice={voiceColour(live ? track.voiceId : voice?.voice_id)}
      >
        <label
          className="mb-2 block text-lg font-semibold text-voice"
          htmlFor={scriptId}
        >
          {(live ? track.label : voice?.name) ?? "Choose a voice"}
          <span className="sr-only">, script</span>
        </label>
        <div className="script">
          <div aria-hidden="true">
            <Caption
              spoken={live ? spokenCount(words, progress) : 0}
              words={words}
            />
            {/* Keeps the box one line tall when empty and after a final line break. */}
            {"\u200b"}
          </div>
          <textarea
            id={scriptId}
            onChange={(e) => onText(e.target.value)}
            placeholder="Write what the voice should say"
            spellCheck
            value={text}
          />
        </div>
      </div>
      {error && (
        <p className="break-words text-alert" role="alert">
          {error}
        </p>
      )}
      <div
        className="sticky bottom-0 flex flex-wrap items-center gap-x-6 gap-y-3 bg-ground py-4"
        data-voice={voiceColour(voice?.voice_id)}
      >
        <Button
          $look="voice"
          $size="md"
          disabled={!ready || !voice || !text.trim() || speaking}
          onClick={onSpeak}
          type="button"
        >
          <span className="max-w-56 truncate">
            {speaking
              ? "Speaking…"
              : voice
                ? `Speak as ${voice.name}`
                : "Speak"}
          </span>
          <Kbd>⌘⏎</Kbd>
        </Button>
        <div className="flex items-center gap-3">
          <Label htmlFor={speedId}>Speed</Label>
          <input
            className="w-32"
            disabled={!canSpeed}
            id={speedId}
            max={2}
            min={0.5}
            onChange={(e) => onSpeed(Number(e.target.value))}
            step={0.05}
            type="range"
            value={canSpeed ? speed : 1}
          />
          {canSpeed ? (
            <Mono className="w-11 text-muted">{speed.toFixed(2)}×</Mono>
          ) : (
            health && (
              <Hint>
                {health.tts_backend ?? "This engine"} has no speed control
              </Hint>
            )
          )}
        </div>
        <Mono className="ml-auto text-muted">
          {text.trim().length}{" "}
          {text.trim().length === 1 ? "character" : "characters"}
        </Mono>
      </div>
    </div>
  );
};

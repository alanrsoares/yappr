import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import type { FC } from "react";
import { useId, useMemo } from "react";
import { captionWords, spokenCount } from "../lib/caption.js";
import type { Track } from "../state/studio.js";
import { Caption } from "./caption.js";
import { Button, Kbd } from "./ui.js";
import { YapprFace } from "./yappr-face.js";

const STARTERS = [
  [
    "Spill some gossip",
    "So, you didn't hear this from me, but the printer on the third floor has been lying about the paper jam. For months.",
  ],
  [
    "Rant about meetings",
    "This could have been an email. It could have been half an email. Honestly, it could have been a shrug.",
  ],
  [
    "Read the weather",
    "Good evening. Tomorrow will be sunny, then smug about it, with rain at the exact moment you hang the washing out.",
  ],
  [
    "Tell a bedtime story",
    "Once upon a time there was a very small dragon who was afraid of matches. Her name was Brenda, and this was a problem.",
  ],
] as const;

interface SpeakViewProps {
  voice: ElevenLabsVoice | null;
  text: string;
  onText: (text: string) => void;
  onPickVoice: () => void;
  ready: boolean;
  speaking: boolean;
  /** The paragraph that renders now, when the script has more than one. */
  step: string | null;
  /** Paragraphs in the script, and how many of them a take already speaks. */
  paragraphs: number;
  reused: number;
  error: string | null;
  onSpeak: () => void;
  track: Track | null;
  time: number;
  duration: number;
  /** How open the mouth of the voice is; `null` when the track does not play. */
  mouth: readonly number[] | null;
}

export const SpeakView: FC<SpeakViewProps> = ({
  voice,
  text,
  onText,
  onPickVoice,
  ready,
  speaking,
  step,
  paragraphs,
  reused,
  error,
  onSpeak,
  track,
  time,
  duration,
  mouth,
}) => {
  const scriptId = useId();
  const words = useMemo(() => captionWords(text), [text]);
  const length = text.trim().length;
  // The script follows along only while a take of exactly this text plays.
  const live = mouth !== null && track?.text === text.trim();

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[52rem] flex-col gap-4 pt-6 md:pt-12">
      <button
        className="-ml-2 flex max-w-full items-center gap-3 self-start rounded-xl p-2 pr-4 text-left transition-colors duration-150 hover:bg-raised"
        onClick={onPickVoice}
        title="Choose a voice (/)"
        type="button"
      >
        <YapprFace
          className="size-12"
          greets
          key={voice?.voice_id}
          mouth={live && track?.voiceId === voice?.voice_id ? mouth : null}
          thinking={speaking}
          voiceId={voice?.voice_id}
          watches
        />
        <span className="min-w-0">
          <span className="block truncate text-base font-semibold">
            {voice?.name ?? "Nobody yet"}
          </span>
          <span className="flex items-center gap-1.5 text-sm text-muted">
            {voice ? "Change voice" : "Choose a voice"}
            <Kbd>/</Kbd>
          </span>
        </span>
      </button>
      <label className="sr-only" htmlFor={scriptId}>
        Script
      </label>
      <div className="script flex-1">
        <div aria-hidden="true">
          <Caption
            spoken={
              live
                ? spokenCount(words, { starts: track.starts, time, duration })
                : words.length
            }
            words={words}
          />
          {/* Keeps the box one line tall when empty and after a final line break. */}
          {"\u200b"}
        </div>
        <textarea
          id={scriptId}
          onChange={(e) => onText(e.target.value)}
          placeholder="What should I say?"
          spellCheck
          value={text}
        />
      </div>
      {text === "" && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">Or let me yap about something</p>
          <div className="flex flex-wrap gap-2">
            {STARTERS.map(([name, script]) => (
              <Button key={name} onClick={() => onText(script)} type="button">
                {name}
              </Button>
            ))}
          </div>
        </div>
      )}
      {error && (
        <p className="break-words text-alert" role="alert">
          {error}
        </p>
      )}
      <div className="sticky bottom-0 flex items-center justify-between gap-4 bg-ground py-4">
        <span className="text-sm text-muted tabular-nums">
          {length.toLocaleString("en")}{" "}
          {length === 1 ? "character" : "characters"}
          {paragraphs > 1 &&
            `, ${paragraphs} paragraphs${reused > 0 ? ` (${reused} already spoken)` : ""}`}
        </span>
        <Button
          $look="primary"
          $size="md"
          disabled={!ready || !voice || length === 0 || speaking}
          onClick={onSpeak}
          type="button"
        >
          {speaking ? (step ?? "Clearing throat…") : "Yap it"}
          <Kbd>⌘⏎</Kbd>
        </Button>
      </div>
    </div>
  );
};

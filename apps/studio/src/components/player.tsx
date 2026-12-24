import {
  DownloadSimpleIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
} from "@phosphor-icons/react";
import type { FC } from "react";
import { useMemo } from "react";
import { formatTimecode } from "../lib/audio.js";
import { captionWords, currentLine, spokenCount } from "../lib/caption.js";
import { voiceColour } from "../lib/voice-colour.js";
import type { Track } from "../state/studio.js";
import { Bars } from "./bars.js";
import { Caption } from "./caption.js";
import { Button, Mono, Select } from "./ui.js";

interface PlayerProps {
  track: Track | null;
  voiceName: string | null;
  playing: boolean;
  time: number;
  duration: number;
  rate: number;
  volume: number;
  loop: boolean;
  onToggle: () => void;
  onSeek: (sec: number) => void;
  onRate: (rate: number) => void;
  onVolume: (volume: number) => void;
  onLoop: () => void;
}

export const Player: FC<PlayerProps> = ({
  track,
  voiceName,
  playing,
  time,
  duration,
  rate,
  volume,
  loop,
  onToggle,
  onSeek,
  onRate,
  onVolume,
  onLoop,
}) => {
  const progress = duration > 0 ? time / duration : 0;
  const words = useMemo(() => captionWords(track?.text ?? ""), [track?.text]);
  const line = currentLine(words, spokenCount(words, progress));

  return (
    <footer
      aria-label="Player"
      className="shrink-0 border-t border-line bg-panel px-3 pt-3 pb-3 md:px-4"
      data-voice={voiceColour(track?.voiceId)}
    >
      <p className="mb-2 flex min-h-6.5 items-baseline gap-3 text-lg font-semibold">
        {track ? (
          <>
            <span className="max-w-48 shrink-0 truncate text-voice">
              {voiceName ?? track.label}
            </span>
            <span className="min-w-0 truncate">
              {words.length > 0 ? (
                <Caption spoken={line.spoken} words={line.words} />
              ) : (
                <span className="font-normal text-muted">{track.label}</span>
              )}
            </span>
          </>
        ) : (
          <span className="text-base font-normal text-muted">
            Nothing to play yet
          </span>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 md:flex-nowrap">
        <Button
          $look="voice"
          aria-label={playing ? "Pause" : "Play"}
          className="size-10 rounded-full"
          $size="icon"
          disabled={!track}
          onClick={onToggle}
          type="button"
        >
          {playing ? (
            <PauseIcon size={18} weight="fill" />
          ) : (
            <PlayIcon size={18} weight="fill" />
          )}
        </Button>
        <Mono className="text-muted">
          <span className="text-ink">{formatTimecode(time)}</span> /{" "}
          {formatTimecode(duration)}
        </Mono>
        <div className="relative h-10 min-w-40 flex-1 rounded-md has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink">
          <Bars
            className="absolute inset-0 size-full"
            peaks={track?.peaks ?? []}
            progress={progress}
          />
          <input
            aria-label="Position"
            aria-valuetext={formatTimecode(time)}
            className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
            disabled={!track || duration <= 0}
            max={duration || 1}
            min={0}
            onChange={(e) => onSeek(Number(e.target.value))}
            step={0.01}
            type="range"
            value={Math.min(time, duration || 1)}
          />
        </div>
        <Button
          $look="quiet"
          $size="icon"
          aria-label="Repeat"
          aria-pressed={loop}
          className="aria-pressed:bg-raised aria-pressed:text-ink"
          onClick={onLoop}
          title="Repeat"
          type="button"
        >
          <RepeatIcon size={18} />
        </Button>
        <Select
          aria-label="Playback rate"
          onChange={(e) => onRate(Number(e.target.value))}
          title="Playback rate"
          value={rate}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </Select>
        <input
          aria-label="Volume"
          className="w-20"
          max={1}
          min={0}
          onChange={(e) => onVolume(Number(e.target.value))}
          step={0.05}
          title="Volume"
          type="range"
          value={volume}
        />
        {track ? (
          <a
            aria-label="Download WAV"
            className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-raised hover:text-ink"
            download={track.filename}
            href={track.url}
            title="Download WAV"
          >
            <DownloadSimpleIcon size={18} />
          </a>
        ) : null}
      </div>
    </footer>
  );
};

import {
  DownloadSimpleIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
} from "@phosphor-icons/react";
import type { FC } from "react";
import { useMemo, useState } from "react";
import { formatTimecode } from "../lib/audio.js";
import { captionWords, currentLine, spokenCount } from "../lib/caption.js";
import { voiceColour } from "../lib/voice-colour.js";
import type { Track } from "../state/studio.js";
import { Bars } from "./bars.js";
import { Caption } from "./caption.js";
import { Button, Mono, rangeFill, Select } from "./ui.js";
import { YapprFace } from "./yappr-face.js";

interface PlayerProps {
  track: Track;
  voiceName: string | null;
  playing: boolean;
  /** How open the mouth of the voice is; `null` when the track does not play. */
  mouth: readonly number[] | null;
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
  mouth,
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
  // Where the pointer is on the waveform, 0 to 1.
  const [hover, setHover] = useState<number | null>(null);
  const words = useMemo(() => captionWords(track.text ?? ""), [track.text]);
  const line = currentLine(
    words,
    spokenCount(words, { ...track, time, duration }),
  );

  return (
    <footer
      aria-label="Player"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 py-3 lg:flex-nowrap"
      data-voice={voiceColour(track.voiceId)}
    >
      <Button
        $look="primary"
        $size="icon"
        aria-label={playing ? "Pause" : "Play"}
        className="size-10 rounded-full"
        onClick={onToggle}
        type="button"
      >
        {playing ? (
          <PauseIcon size={18} weight="fill" />
        ) : (
          <PlayIcon size={18} weight="fill" />
        )}
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-3 lg:w-80 lg:flex-none">
        <YapprFace
          className="size-11"
          mouth={mouth}
          voiceId={track.voiceId}
          watches
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {voiceName ?? track.label}
          </p>
          <p className="truncate text-sm">
            {words.length > 0 ? (
              <Caption spoken={line.spoken} words={line.words} />
            ) : (
              <span className="text-muted">{track.label}</span>
            )}
          </p>
        </div>
      </div>
      <div className="flex min-w-40 flex-1 items-center gap-3 max-lg:order-last max-lg:basis-full">
        <Mono>{formatTimecode(time)}</Mono>
        <div
          className="relative h-10 min-w-0 flex-1 rounded-md has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const at = (e.clientX - box.left) / box.width;
            setHover(Math.min(1, Math.max(0, at)));
          }}
        >
          <Bars
            className="absolute inset-0 size-full"
            peaks={track.peaks}
            progress={progress}
          />
          {hover !== null && duration > 0 && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 w-px bg-ink"
              style={{ left: `${hover * 100}%` }}
            >
              <Mono className="absolute bottom-full left-1/2 mb-1 -translate-x-1/2 rounded-md bg-ink px-1.5 py-0.5 text-ground">
                {formatTimecode(hover * duration)}
              </Mono>
            </div>
          )}
          <input
            aria-label="Position"
            aria-valuetext={formatTimecode(time)}
            className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default [&::-moz-range-thumb]:w-px [&::-webkit-slider-thumb]:w-px"
            disabled={duration <= 0}
            max={duration || 1}
            min={0}
            onChange={(e) => onSeek(Number(e.target.value))}
            step={0.01}
            type="range"
            value={Math.min(time, duration || 1)}
          />
        </div>
        <Mono className="text-muted">{formatTimecode(duration)}</Mono>
      </div>
      <div className="flex items-center gap-2">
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
          className="w-20 max-sm:hidden"
          max={1}
          min={0}
          onChange={(e) => onVolume(Number(e.target.value))}
          step={0.05}
          style={rangeFill(volume)}
          title="Volume"
          type="range"
          value={volume}
        />
        <a
          aria-label="Download WAV"
          className="inline-flex size-8 items-center justify-center rounded-lg text-muted transition-colors duration-150 hover:bg-raised hover:text-ink"
          download={track.filename}
          href={track.url}
          title="Download WAV"
        >
          <DownloadSimpleIcon size={18} />
        </a>
      </div>
    </footer>
  );
};

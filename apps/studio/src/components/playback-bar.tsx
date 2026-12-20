import {
  DownloadSimpleIcon,
  PauseIcon,
  PlayIcon,
  SpeakerHighIcon,
} from "@phosphor-icons/react";
import tw from "@styled-cva/react";
import type { FC } from "react";
import { formatTimecode } from "../lib/audio.js";
import {
  BoxedSubLabel,
  HardwareButton,
  LedLens,
  OledScreen,
  SilkscreenLabel,
} from "./tui-frame.js";

const FaderCap = tw.span(
  [
    "pointer-events-none absolute top-1/2 flex h-4.5 w-3.5",
    "-translate-x-1/2 -translate-y-1/2",
    "items-center justify-center rounded-[2px] border border-zinc-900",
    "bg-linear-to-b from-zinc-200 via-zinc-300 to-zinc-500",
    "shadow-[0_2px_6px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.85)]",
    "transition-[left] duration-75",
  ],
  { variants: { $idle: "opacity-45" } },
);

export interface PlaybackTrack {
  id: string;
  label: string;
  badge: string;
  url: string;
  filename: string;
  /** The monitor owns `url` and revokes it once another track replaces it. */
  ephemeral?: boolean;
}

interface PlaybackBarProps {
  track: PlaybackTrack | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
}

export const PlaybackBar: FC<PlaybackBarProps> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  onTogglePlay,
  onSeek,
}) => {
  const progress =
    duration > 0
      ? Math.max(0, Math.min(100, (currentTime / duration) * 100))
      : 0;

  const seekDisabled = !track || duration <= 0;

  return (
    <div className="flex flex-col gap-2 rounded-[5px] border border-black/65 bg-linear-to-b from-[#25282d] via-[#1f2227] to-[#181a1e] p-3 shadow-[inset_0_2px_8px_rgba(0,0,0,0.62),0_1px_0_rgba(255,255,255,0.065)] transition-colors duration-300 group-data-[chassis=kpv]/chassis:border-zinc-300/90 group-data-[chassis=kpv]/chassis:from-[#f6f8fa] group-data-[chassis=kpv]/chassis:via-[#eff2f5] group-data-[chassis=kpv]/chassis:to-[#e7ebf0] group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_4px_rgba(15,23,42,0.07),0_1px_0_rgba(255,255,255,0.92)]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <LedLens color={isPlaying ? "green" : track ? "amber" : "off"} />
          <SpeakerHighIcon
            className="text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600"
            size={13}
            weight="bold"
          />
          <SilkscreenLabel>MONITOR / TRANSPORT</SilkscreenLabel>
          {track && <BoxedSubLabel>{track.badge}</BoxedSubLabel>}
        </div>
        <span className="truncate font-mono text-[11px] text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-500">
          {track ? (
            <span className="text-zinc-200 group-data-[chassis=kpv]/chassis:text-zinc-800">
              {track.label}
            </span>
          ) : (
            "NO CLIP LOADED"
          )}
        </span>
      </div>

      <div className="flex items-center gap-3">
        <HardwareButton
          $glow={isPlaying ? "green" : "off"}
          $size="sm"
          aria-label={isPlaying ? "Pause monitor" : "Play monitor"}
          disabled={!track}
          onClick={onTogglePlay}
          title="Play / Pause (Space)"
          type="button"
        >
          {isPlaying ? (
            <PauseIcon size={13} weight="fill" />
          ) : (
            <PlayIcon size={13} weight="fill" />
          )}
        </HardwareButton>

        <OledScreen className="flex flex-1 items-center gap-3 px-3 py-1.5">
          <span className="shrink-0 font-mono text-[11px] text-emerald-300 tabular-nums">
            {formatTimecode(currentTime)}
            <span className="text-zinc-600"> / </span>
            <span className="text-zinc-400">{formatTimecode(duration)}</span>
          </span>

          <div className="relative flex h-5 flex-1 items-center rounded-full has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-sky-400">
            {/* Invisible native range on top: pointer and keyboard seeking */}
            <input
              aria-label="Seek audio"
              aria-valuetext={`${formatTimecode(currentTime)} of ${formatTimecode(duration)}`}
              className="absolute inset-0 z-10 m-0 w-full cursor-pointer opacity-0 disabled:cursor-default"
              disabled={seekDisabled}
              max={Math.max(duration, 0)}
              min={0}
              onChange={(e) => onSeek(Number(e.target.value))}
              step={0.1}
              type="range"
              value={Math.min(currentTime, duration)}
            />
            {/* Recessed horizontal fader track */}
            <span className="relative h-2 w-full overflow-hidden rounded-full border border-zinc-800 bg-[#040608] shadow-[inset_0_2px_5px_rgba(0,0,0,1)]">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-25"
                style={{
                  backgroundImage:
                    "repeating-linear-gradient(90deg, rgba(161,161,170,0.45) 0px, rgba(161,161,170,0.45) 1px, transparent 1px, transparent 18px)",
                }}
              />
              <span
                className="block h-full bg-linear-to-r from-emerald-500 via-emerald-400 to-sky-400 shadow-[0_0_8px_rgba(52,211,153,0.55)] transition-[width] duration-75"
                style={{ width: `${progress}%` }}
              />
            </span>
            {/* Machined horizontal fader cap */}
            <FaderCap
              $idle={!track}
              aria-hidden="true"
              style={{ left: `${progress}%` }}
            >
              <span className="h-3 w-[1.5px] bg-zinc-800/85" />
            </FaderCap>
          </div>
        </OledScreen>

        {track ? (
          <a
            className="inline-flex h-7.5 items-center gap-1 rounded-[3px] border border-black/90 bg-linear-to-b from-[#2e3239] via-[#22252b] to-[#17191e] px-2.5 font-mono text-[10px] font-semibold tracking-[0.06em] text-zinc-200 uppercase shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_5px_rgba(0,0,0,0.85)] transition-colors hover:from-[#383d46] hover:text-white"
            download={track.filename}
            href={track.url}
          >
            <DownloadSimpleIcon size={13} weight="bold" />
            WAV
          </a>
        ) : (
          <HardwareButton $glow="dark" $size="sm" disabled type="button">
            <DownloadSimpleIcon size={13} weight="bold" />
            WAV
          </HardwareButton>
        )}
      </div>
    </div>
  );
};

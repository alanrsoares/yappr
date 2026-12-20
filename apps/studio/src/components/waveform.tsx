import tw from "@styled-cva/react";
import type { FC, KeyboardEvent, PointerEvent } from "react";
import { useRef, useState } from "react";
import { formatTimecode } from "../lib/audio.js";
import { OledScreen, SilkscreenLabel } from "./tui-frame.js";

interface WaveformProps {
  peaks: readonly number[];
  duration: number;
  startSec: number;
  endSec: number;
  playheadSec: number | null;
  onChangeTrim: (startSec: number, endSec: number) => void;
  onSeek?: (sec: number) => void;
}

const MIN_CLIP_SEC = 0.5;

const DurationBadge = tw.span(
  "font-mono text-[10px] font-semibold tracking-[0.08em]",
  {
    variants: {
      $tone: {
        warn: "text-amber-400",
        optimal: "text-emerald-400",
        good: "text-sky-400",
      },
    },
  },
);
const KEY_STEP_SEC = 0.1;

export const Waveform: FC<WaveformProps> = ({
  peaks,
  duration,
  startSec,
  endSec,
  playheadSec,
  onChangeTrim,
  onSeek,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<"start" | "end" | null>(null);

  const safeDuration = Math.max(duration, 0.01);
  const startPct = (startSec / safeDuration) * 100;
  const endPct = (endSec / safeDuration) * 100;
  const clipDuration = Math.max(0, endSec - startSec);
  const playheadPct =
    playheadSec !== null
      ? Math.max(0, Math.min(100, (playheadSec / safeDuration) * 100))
      : null;

  const isSweetSpot = clipDuration >= 4.5 && clipDuration <= 11;
  const durationBadge =
    clipDuration < 3
      ? ({ label: "SHORT (<3S)", tone: "warn" } as const)
      : isSweetSpot
        ? ({ label: "5-10S OPTIMAL", tone: "optimal" } as const)
        : clipDuration > 15
          ? ({ label: "LONG (>15S)", tone: "warn" } as const)
          : ({ label: "GOOD", tone: "good" } as const);

  const secFromClientX = (clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * safeDuration;
  };

  const handlePointerDown = (
    handle: "start" | "end",
    e: PointerEvent<HTMLButtonElement>,
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(handle);
  };

  // Each handle's live range; ARIA bounds and moveHandle share them.
  const startMax = Math.max(0, endSec - MIN_CLIP_SEC);
  const endMin = Math.min(safeDuration, startSec + MIN_CLIP_SEC);

  const moveHandle = (handle: "start" | "end", sec: number) => {
    if (handle === "start") {
      onChangeTrim(Math.max(0, Math.min(sec, startMax)), endSec);
    } else {
      onChangeTrim(startSec, Math.min(safeDuration, Math.max(sec, endMin)));
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!dragging) return;
    moveHandle(dragging, secFromClientX(e.clientX));
  };

  const handleKeyDown = (
    handle: "start" | "end",
    e: KeyboardEvent<HTMLButtonElement>,
  ) => {
    const current = handle === "start" ? startSec : endSec;
    const step = e.shiftKey ? KEY_STEP_SEC * 10 : KEY_STEP_SEC;
    const next =
      e.key === "ArrowLeft" || e.key === "ArrowDown"
        ? current - step
        : e.key === "ArrowRight" || e.key === "ArrowUp"
          ? current + step
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? safeDuration
              : null;
    if (next === null) return;
    e.preventDefault();
    // Drop float drift from repeated steps (0.1 * 8 → 0.7999…) without snapping to the grid.
    moveHandle(handle, Math.round(next * 1e6) / 1e6);
  };

  const handlePointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    if (dragging) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      setDragging(null);
    }
  };

  const handleTrackClick = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging || !onSeek) return;
    const sec = secFromClientX(e.clientX);
    onSeek(Math.max(startSec, Math.min(endSec, sec)));
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3 font-mono text-[10px]">
          <SilkscreenLabel>TRIM WINDOW</SilkscreenLabel>
          <span className="text-zinc-400">
            IN{" "}
            <strong className="text-zinc-100">
              {formatTimecode(startSec)}
            </strong>
          </span>
          <span className="text-zinc-400">
            OUT{" "}
            <strong className="text-zinc-100">{formatTimecode(endSec)}</strong>
          </span>
          <span className="text-zinc-400">
            LEN{" "}
            <strong className="text-emerald-300">
              {formatTimecode(clipDuration)}
            </strong>
          </span>
        </div>
        <DurationBadge $tone={durationBadge.tone}>
          {durationBadge.label}
        </DurationBadge>
      </div>

      <OledScreen
        className="relative h-28 w-full cursor-crosshair select-none"
        onPointerDown={handleTrackClick}
        ref={containerRef}
      >
        {/* Subtle oscilloscope grid lines */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(148,163,184,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.2) 1px, transparent 1px)",
            backgroundSize: "32px 28px",
          }}
        />
        {/* Center zero-crossing hairline */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-zinc-700/60"
        />

        {/* Dimmed regions outside the trim window */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 bg-black/65"
          style={{ width: `${startPct}%` }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 bg-black/65"
          style={{ width: `${Math.max(0, 100 - endPct)}%` }}
        />

        {/* Selected region subtle glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 border-y border-emerald-400/25 bg-emerald-400/[0.04]"
          style={{
            left: `${startPct}%`,
            width: `${Math.max(0, endPct - startPct)}%`,
          }}
        />

        {/* Waveform bars */}
        <svg
          aria-label="Audio waveform"
          className="relative z-10 h-full w-full"
          preserveAspectRatio="none"
          viewBox={`0 0 ${Math.max(peaks.length, 1)} 100`}
        >
          {peaks.map((peak, idx) => {
            const barRatio = (idx + 0.5) / Math.max(peaks.length, 1);
            const barSec = barRatio * safeDuration;
            const inRange = barSec >= startSec && barSec <= endSec;
            const height = Math.max(4, peak * 84);
            const y = 50 - height / 2;
            return (
              <rect
                fill={inRange ? "#34d399" : "#3f3f46"}
                height={height}
                key={idx}
                opacity={inRange ? 0.92 : 0.45}
                rx={0.35}
                width={0.7}
                x={idx + 0.15}
                y={y}
              />
            );
          })}
        </svg>

        {/* Playhead */}
        {playheadPct !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.9)]"
            style={{ left: `${playheadPct}%` }}
          />
        )}

        {/* Start trim handle */}
        <button
          aria-label="Trim start"
          aria-valuemax={Number(startMax.toFixed(1))}
          aria-valuemin={0}
          aria-valuenow={Number(startSec.toFixed(1))}
          aria-valuetext={formatTimecode(startSec)}
          className="group absolute inset-y-0 z-30 -ml-2 flex w-4 cursor-ew-resize items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          onKeyDown={(e) => handleKeyDown("start", e)}
          onPointerDown={(e) => handlePointerDown("start", e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          role="slider"
          style={{ left: `${startPct}%` }}
          type="button"
        >
          <span className="h-full w-0.5 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
          <span className="absolute top-1.5 rounded-[2px] border border-emerald-300 bg-emerald-500 px-1 py-0.5 font-mono text-[8px] font-bold text-zinc-950 shadow">
            IN
          </span>
        </button>

        {/* End trim handle */}
        <button
          aria-label="Trim end"
          aria-valuemax={Number(safeDuration.toFixed(1))}
          aria-valuemin={Number(endMin.toFixed(1))}
          aria-valuenow={Number(endSec.toFixed(1))}
          aria-valuetext={formatTimecode(endSec)}
          className="group absolute inset-y-0 z-30 -ml-2 flex w-4 cursor-ew-resize items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          onKeyDown={(e) => handleKeyDown("end", e)}
          onPointerDown={(e) => handlePointerDown("end", e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          role="slider"
          style={{ left: `${endPct}%` }}
          type="button"
        >
          <span className="h-full w-0.5 bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)]" />
          <span className="absolute bottom-1.5 rounded-[2px] border border-amber-200 bg-amber-400 px-1 py-0.5 font-mono text-[8px] font-bold text-zinc-950 shadow">
            OUT
          </span>
        </button>
      </OledScreen>
    </div>
  );
};

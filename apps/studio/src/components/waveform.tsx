import type { FC, KeyboardEvent, PointerEvent } from "react";
import { useRef } from "react";
import { formatTimecode } from "../lib/audio.js";
import { moveEdge } from "../lib/trim.js";
import { Bars } from "./bars.js";

interface WaveformProps {
  peaks: readonly number[];
  duration: number;
  startSec: number;
  endSec: number;
  onChangeTrim: (startSec: number, endSec: number) => void;
}

const KEY_STEP_SEC = 0.1;
const KEY_STEPS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageDown: -10,
  PageUp: 10,
};

/** The recording, with two handles that choose the part to clone. */
export const Waveform: FC<WaveformProps> = ({
  peaks,
  duration,
  startSec,
  endSec,
  onChangeTrim,
}) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const pct = (sec: number) => `${(sec / Math.max(duration, 0.01)) * 100}%`;

  const trim = { start: startSec, end: endSec, duration };
  const move = (edge: "start" | "end", toSec: number) => {
    const next = moveEdge(edge, toSec, trim);
    onChangeTrim(next.start, next.end);
  };

  const drag = (edge: "start" | "end") => (e: PointerEvent<HTMLElement>) => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    move(edge, ((e.clientX - box.left) / box.width) * duration);
  };

  const press = (edge: "start" | "end") => (e: KeyboardEvent<HTMLElement>) => {
    const at = edge === "start" ? startSec : endSec;
    const step = KEY_STEPS[e.key];
    const to =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? duration
          : step && at + step * KEY_STEP_SEC;
    if (to === undefined) return;
    e.preventDefault();
    move(edge, to);
  };

  return (
    <div className="relative h-32 touch-none select-none" ref={boxRef}>
      <Bars className="absolute inset-0 size-full" peaks={peaks} />
      <div
        className="absolute inset-y-0 left-0 bg-ground/75"
        style={{ width: pct(startSec) }}
      />
      <div
        className="absolute inset-y-0 right-0 bg-ground/75"
        style={{ left: pct(endSec) }}
      />
      {(["start", "end"] as const).map((edge) => {
        const at = edge === "start" ? startSec : endSec;
        return (
          <div
            aria-label={edge === "start" ? "Start of clip" : "End of clip"}
            aria-valuemax={moveEdge(edge, duration, trim)[edge]}
            aria-valuemin={moveEdge(edge, 0, trim)[edge]}
            aria-valuenow={at}
            aria-valuetext={formatTimecode(at)}
            className="absolute inset-y-0 -ml-3 flex w-6 cursor-ew-resize justify-center rounded"
            key={edge}
            onKeyDown={press(edge)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              e.currentTarget.focus();
            }}
            onPointerMove={drag(edge)}
            role="slider"
            style={{ left: pct(at) }}
            tabIndex={0}
          >
            <span className="h-full w-1 rounded-full bg-ink" />
          </div>
        );
      })}
    </div>
  );
};

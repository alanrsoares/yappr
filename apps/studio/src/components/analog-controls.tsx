import type { FC, KeyboardEvent, PointerEvent } from "react";
import { useRef } from "react";
import { SilkscreenLabel } from "./tui-frame.js";

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function quantize(v: number, min: number, max: number, step: number): number {
  const snapped = Math.round((v - min) / step) * step + min;
  return Number(clamp(snapped, min, max).toFixed(4));
}

// Arrows move one `step`; Shift+arrow or PageUp/PageDown move ten.
function keyDelta(
  e: KeyboardEvent,
  step: number,
  up: readonly string[],
  down: readonly string[],
): number {
  if (e.key === "PageUp") return step * 10;
  if (e.key === "PageDown") return -step * 10;
  const scale = e.shiftKey ? 10 : 1;
  if (up.includes(e.key)) return step * scale;
  if (down.includes(e.key)) return -step * scale;
  return 0;
}

const MIN_ANGLE = -135;
const MAX_ANGLE = 135;

const KNURL_BG =
  "repeating-conic-gradient(from 0deg, #e4e4e7 0deg 6deg, #71717a 6deg 12deg, #a1a1aa 12deg 15deg)";
const CAP_BG =
  "conic-gradient(from 215deg, #d4d4d8 0deg, #f4f4f5 65deg, #71717a 145deg, #d4d4d8 220deg, #52525b 300deg, #d4d4d8 360deg)";

interface AnalogKnobProps {
  label: string;
  sublabel?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  displayValue?: string;
  onChange: (value: number) => void;
  ariaValueText?: string;
}

/** Machined aluminum knurled rotary knob inspired by KORG Kaossilator Pro+ / KPV. */
export const AnalogKnob: FC<AnalogKnobProps> = ({
  label,
  sublabel,
  value,
  min,
  max,
  step = 0.01,
  defaultValue,
  displayValue,
  onChange,
  ariaValueText,
}) => {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);
  const ratio = clamp((value - min) / (max - min || 1), 0, 1);
  const angle = MIN_ANGLE + ratio * (MAX_ANGLE - MIN_ANGLE);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startVal: value };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const deltaY = drag.startY - e.clientY;
    const next = drag.startVal + (deltaY / 130) * (max - min);
    onChange(quantize(next, min, max, step));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const delta = keyDelta(
      e,
      step,
      ["ArrowUp", "ArrowRight"],
      ["ArrowDown", "ArrowLeft"],
    );
    if (delta === 0) return;
    e.preventDefault();
    onChange(quantize(value + delta, min, max, step));
  };

  const handleDoubleClick = () => {
    if (defaultValue !== undefined) {
      onChange(defaultValue);
    }
  };

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="flex flex-col items-center leading-none">
        <SilkscreenLabel className="text-[9px]">{label}</SilkscreenLabel>
        {sublabel && (
          <SilkscreenLabel className="mt-0.5 text-[8px] opacity-75">
            {sublabel}
          </SilkscreenLabel>
        )}
      </div>

      {/* Calibration ticks ring + machined knob */}
      <div className="relative flex size-14 items-center justify-center">
        {/* Min / Center / Max silkscreen tick dots */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-1.5 left-1 size-1 rounded-full bg-zinc-500/70 group-data-[chassis=kpv]/chassis:bg-zinc-500"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-1/2 h-1.5 w-0.5 -translate-x-1/2 rounded-full bg-zinc-400/80 group-data-[chassis=kpv]/chassis:bg-zinc-600"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-1 bottom-1.5 size-1 rounded-full bg-zinc-500/70 group-data-[chassis=kpv]/chassis:bg-zinc-500"
        />

        <div
          aria-label={`${label}${sublabel ? ` ${sublabel}` : ""}`}
          aria-valuemax={max}
          aria-valuemin={min}
          aria-valuenow={value}
          aria-valuetext={ariaValueText ?? displayValue}
          className="relative flex size-11.5 cursor-ns-resize touch-none items-center justify-center rounded-full bg-zinc-950/90 p-1 shadow-[0_6px_14px_rgba(0,0,0,0.85),inset_0_1px_2px_rgba(0,0,0,0.9)] focus-visible:ring-1 focus-visible:ring-amber-300 focus-visible:outline-none group-data-[chassis=kpv]/chassis:bg-zinc-800/90 group-data-[chassis=kpv]/chassis:shadow-[0_4px_10px_rgba(15,23,42,0.35),inset_0_1px_2px_rgba(0,0,0,0.6)]"
          onDoubleClick={handleDoubleClick}
          onKeyDown={handleKeyDown}
          onPointerCancel={handlePointerUp}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          role="slider"
          tabIndex={0}
          title={
            defaultValue !== undefined
              ? `${label} (drag vertically, double-click to reset)`
              : label
          }
        >
          <div
            className="relative flex size-full items-center justify-center rounded-full shadow-[inset_0_1px_1px_rgba(255,255,255,0.65)]"
            style={{
              background: KNURL_BG,
              transform: `rotate(${angle}deg)`,
            }}
          >
            <div
              className="relative size-[74%] rounded-full border border-zinc-300/60 shadow-[inset_0_2px_3px_rgba(255,255,255,0.55),0_1px_3px_rgba(0,0,0,0.65)]"
              style={{ background: CAP_BG }}
            >
              <span className="absolute top-0.5 left-1/2 h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-zinc-900/95 shadow-[0_0_1px_rgba(255,255,255,0.5)]" />
            </div>
          </div>
        </div>
      </div>

      {displayValue && (
        <span className="rounded-[2px] border border-zinc-800/90 bg-[#07090b] px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-emerald-300 tabular-nums shadow-[inset_0_1px_3px_rgba(0,0,0,0.9)] group-data-[chassis=kpv]/chassis:border-zinc-500/60 group-data-[chassis=kpv]/chassis:bg-[#141926] group-data-[chassis=kpv]/chassis:text-sky-300">
          {displayValue}
        </span>
      )}
    </div>
  );
};

interface VerticalFaderProps {
  label: string;
  sublabel?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  displayValue?: string;
  onChange: (value: number) => void;
  ariaValueText?: string;
}

const FADER_TICKS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

/** Recessed channel fader with machined aluminum cap & calibrated silkscreen ticks. */
export const VerticalFader: FC<VerticalFaderProps> = ({
  label,
  sublabel,
  value,
  min,
  max,
  step = 0.01,
  displayValue,
  onChange,
  ariaValueText,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const ratio = clamp((value - min) / (max - min || 1), 0, 1);

  const updateFromClientY = (clientY: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const norm = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
    const next = Math.round((min + norm * (max - min)) / step) * step;
    onChange(Number(clamp(next, min, max).toFixed(3)));
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientY(e.clientY);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const delta = keyDelta(e, step, ["ArrowUp"], ["ArrowDown"]);
    if (delta === 0) return;
    e.preventDefault();
    onChange(Number(clamp(value + delta, min, max).toFixed(3)));
  };

  const thumbTopPercent = (1 - ratio) * 100;

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="flex flex-col items-center leading-none">
        <SilkscreenLabel className="text-[9px]">{label}</SilkscreenLabel>
        {sublabel && (
          <SilkscreenLabel className="mt-0.5 text-[8px] opacity-75">
            {sublabel}
          </SilkscreenLabel>
        )}
      </div>

      <div
        aria-label={`${label}${sublabel ? ` ${sublabel}` : ""}`}
        aria-valuemax={max}
        aria-valuemin={min}
        aria-valuenow={value}
        aria-valuetext={ariaValueText ?? displayValue}
        className="relative flex h-34 w-13 cursor-ns-resize touch-none items-center justify-center py-2 focus-visible:ring-1 focus-visible:ring-amber-300 focus-visible:outline-none"
        onKeyDown={handleKeyDown}
        onPointerCancel={handlePointerUp}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        ref={trackRef}
        role="slider"
        tabIndex={0}
      >
        {/* Left & right calibrated fader tick marks */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-2.5 left-1 flex flex-col justify-between"
        >
          {FADER_TICKS.map((t) => (
            <span
              className={`h-px bg-zinc-500/60 group-data-[chassis=kpv]/chassis:bg-zinc-500/80 ${
                t === 0 || t === 4 || t === 8 ? "w-2.5" : "w-1.5"
              }`}
              key={t}
            />
          ))}
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-2.5 right-1 flex flex-col justify-between items-end"
        >
          {FADER_TICKS.map((t) => (
            <span
              className={`h-px bg-zinc-500/60 group-data-[chassis=kpv]/chassis:bg-zinc-500/80 ${
                t === 0 || t === 4 || t === 8 ? "w-2.5" : "w-1.5"
              }`}
              key={t}
            />
          ))}
        </div>

        {/* Recessed fader slot */}
        <div className="h-full w-2 rounded-full border border-zinc-700/70 bg-black shadow-[inset_0_2px_6px_rgba(0,0,0,1)] group-data-[chassis=kpv]/chassis:border-zinc-400/90 group-data-[chassis=kpv]/chassis:bg-zinc-900" />

        {/* Machined fader thumb cap */}
        <div
          className="pointer-events-none absolute left-1/2 flex h-5 w-9.5 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-[3px] border border-zinc-900 bg-linear-to-b from-zinc-200 via-zinc-300 to-zinc-500 shadow-[0_5px_10px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.85)] group-data-[chassis=kpv]/chassis:border-zinc-700 group-data-[chassis=kpv]/chassis:shadow-[0_4px_8px_rgba(15,23,42,0.4),inset_0_1px_0_rgba(255,255,255,0.9)]"
          style={{ top: `${thumbTopPercent}%` }}
        >
          <span className="h-[1.5px] w-full bg-zinc-800/85 shadow-[0_1px_0_rgba(255,255,255,0.5)]" />
        </div>
      </div>

      {displayValue && (
        <span className="rounded-[2px] border border-zinc-800/90 bg-[#07090b] px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-emerald-300 tabular-nums shadow-[inset_0_1px_3px_rgba(0,0,0,0.9)] group-data-[chassis=kpv]/chassis:border-zinc-500/60 group-data-[chassis=kpv]/chassis:bg-[#141926] group-data-[chassis=kpv]/chassis:text-sky-300">
          {displayValue}
        </span>
      )}
    </div>
  );
};

interface SlideLeverProps {
  label?: string;
  leftLabel: string;
  rightLabel: string;
  checked: boolean;
  onToggle: () => void;
  title?: string;
}

/** Tactile chrome sliding lever switch inspired by Kaossilator's INPUT SELECT switch. */
export const SlideLever: FC<SlideLeverProps> = ({
  label,
  leftLabel,
  rightLabel,
  checked,
  onToggle,
  title,
}) => (
  <div className="flex flex-col items-center gap-0.5">
    {label && (
      <SilkscreenLabel className="text-[8.5px]">{label}</SilkscreenLabel>
    )}
    <div className="flex w-13 justify-between px-0.5 font-mono text-[7.5px] font-semibold tracking-wider text-zinc-400 uppercase group-data-[chassis=kpv]/chassis:text-zinc-600">
      <span
        className={
          !checked
            ? "text-zinc-100 group-data-[chassis=kpv]/chassis:text-zinc-950"
            : ""
        }
      >
        {leftLabel}
      </span>
      <span
        className={
          checked
            ? "text-zinc-100 group-data-[chassis=kpv]/chassis:text-zinc-950"
            : ""
        }
      >
        {rightLabel}
      </span>
    </div>
    <button
      aria-checked={checked}
      aria-label={`${label ?? "Switch"}: ${checked ? rightLabel : leftLabel}`}
      className="relative flex h-4.5 w-12 cursor-pointer items-center rounded-full border border-zinc-800 bg-[#090b0d] p-0.5 shadow-[inset_0_2px_5px_rgba(0,0,0,1)] focus-visible:ring-1 focus-visible:ring-amber-300 focus-visible:outline-none group-data-[chassis=kpv]/chassis:border-zinc-400/90 group-data-[chassis=kpv]/chassis:bg-zinc-900"
      onClick={onToggle}
      role="switch"
      title={title}
      type="button"
    >
      <span
        className={`flex h-3 w-5.5 items-center justify-center rounded-full border border-zinc-500/40 bg-linear-to-b from-zinc-50 via-zinc-300 to-zinc-500 shadow-[0_1px_3px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.9)] transition-transform duration-150 ${
          checked ? "translate-x-5" : "translate-x-0"
        }`}
      >
        <span className="flex gap-0.5">
          <span className="h-1.5 w-px bg-zinc-600/70" />
          <span className="h-1.5 w-px bg-zinc-600/70" />
          <span className="h-1.5 w-px bg-zinc-600/70" />
        </span>
      </span>
    </button>
  </div>
);

import tw from "@styled-cva/react";
import type { FC } from "react";
import { SilkscreenLabel } from "./tui-frame.js";

/** Protruding gold TRS/RCA jacks & DC power inlet along the top rear edge of the chassis. */
export const TopRearJacks: FC = () => (
  <div
    aria-hidden="true"
    className="pointer-events-none flex w-full items-end justify-between px-8 sm:px-14"
  >
    <div className="flex items-end gap-3 sm:gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          className="h-2 w-5 rounded-t-[2px] border-x border-t border-amber-200/70 bg-linear-to-r from-amber-700 via-amber-300 to-amber-700 shadow-sm sm:w-6"
          key={i}
        />
      ))}
    </div>
    <div className="flex items-end gap-4">
      <div className="h-1.5 w-10 rounded-t-[2px] border-x border-t border-zinc-600/70 bg-linear-to-r from-zinc-900 via-zinc-700 to-zinc-900" />
      <div className="mr-4 h-2.5 w-8 rounded-t-[2px] border-x border-t border-zinc-700 bg-zinc-900 sm:mr-8" />
    </div>
  </div>
);

const ScrewHead = tw.span([
  "pointer-events-none inline-flex size-2.5 items-center justify-center",
  "rounded-full",
  "border border-black/80 bg-linear-to-br from-zinc-600 via-zinc-700",
  "to-zinc-900",
  "shadow-[inset_0_1px_1px_rgba(255,255,255,0.22),0_1px_0_rgba(255,255,255,0.08)]",
  "group-data-[chassis=kpv]/chassis:border-zinc-400/90",
  "group-data-[chassis=kpv]/chassis:from-zinc-200",
  "group-data-[chassis=kpv]/chassis:via-zinc-300",
  "group-data-[chassis=kpv]/chassis:to-zinc-400",
  "group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_1px_rgba(255,255,255,0.9),0_1px_0_rgba(255,255,255,0.7)]",
]);

/** Subtle recessed corner hex screw for faceplate authenticity. */
export const ChassisScrew: FC<{ className?: string }> = ({ className }) => (
  <ScrewHead aria-hidden="true" className={className}>
    <span className="h-px w-1.5 rotate-45 bg-black/75 group-data-[chassis=kpv]/chassis:bg-zinc-600/80" />
  </ScrewHead>
);

/** Front-edge hardware port silkscreen & tactile bottom thumbwheels. */
export const BottomThumbwheels: FC = () => (
  <div
    aria-hidden="true"
    className="pointer-events-none flex w-full items-start justify-between px-14 sm:px-24"
  >
    <div className="h-2.5 w-6 rounded-b-[2px] border-x border-b border-zinc-700 bg-linear-to-r from-zinc-950 via-zinc-600 to-zinc-950 shadow-md" />
    <div className="h-1.5 w-56 rounded-b-full bg-linear-to-b from-[#1a1c1e] to-[#0b0c0e] shadow-md sm:w-96" />
    <div className="h-2.5 w-6 rounded-b-[2px] border-x border-b border-zinc-700 bg-linear-to-r from-zinc-950 via-zinc-600 to-zinc-950 shadow-md" />
  </div>
);

/** Slim front-edge silkscreen legend (PHONES / MONITOR / MIC TRIM). */
export const BottomFrontEdge: FC = () => (
  <div className="relative z-10 flex w-full items-center justify-between border-t border-black/60 bg-linear-to-b from-[#1c1f24] to-[#15171b] px-5 py-1.5 transition-colors duration-300 group-data-[chassis=kpv]/chassis:border-zinc-300/90 group-data-[chassis=kpv]/chassis:from-[#e4e8ed] group-data-[chassis=kpv]/chassis:to-[#d7dce3]">
    <div className="flex items-center gap-1.5">
      <SilkscreenLabel className="text-[8.5px] text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600">
        PHONES
      </SilkscreenLabel>
      <svg
        aria-hidden="true"
        className="size-3 text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        viewBox="0 0 16 16"
      >
        <path d="M3 10V8a5 5 0 0 1 10 0v2" />
        <rect height="4" rx="1" width="2.5" x="2" y="9.5" />
        <rect height="4" rx="1" width="2.5" x="11.5" y="9.5" />
      </svg>
      <SilkscreenLabel className="text-[8.5px] text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600">
        MONITOR
      </SilkscreenLabel>
    </div>

    <span
      aria-hidden="true"
      className="h-2 w-1.5 rounded-t-[1px] bg-zinc-400/60 [clip-path:polygon(0_0,70%_0,100%_30%,100%_100%,0_100%)] group-data-[chassis=kpv]/chassis:bg-zinc-600/75"
    />

    <div className="flex items-center gap-1.5">
      <SilkscreenLabel className="text-[8.5px] text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600">
        TRIM
      </SilkscreenLabel>
      <svg
        aria-hidden="true"
        className="size-3 text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        viewBox="0 0 16 16"
      >
        <circle cx="6" cy="5.5" r="2.2" />
        <path d="M7.6 7.2 12.5 12" strokeLinecap="round" />
      </svg>
      <SilkscreenLabel className="text-[8.5px] text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600">
        MIC IN
      </SilkscreenLabel>
    </div>
  </div>
);

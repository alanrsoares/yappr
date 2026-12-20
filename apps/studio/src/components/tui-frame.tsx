import tw from "@styled-cva/react";
import type { FC, ReactNode } from "react";

export type ChassisTheme = "pro" | "kpv";

/** Outer hardware stage wrapper that gives room for rear jacks & front thumbwheels. */
export const ChassisWrapper = tw.div`
  relative mx-auto flex w-full max-w-[1380px] flex-col pt-1.5 pb-1.5
`;

/** Main anodized hardware chassis inspired by KORG Kaossilator Pro+ (dark) and Kaoss Pad KPV (light). */
export const ChassisBody = tw.div`
  group/chassis chassis-brushed relative flex min-h-[calc(100dvh-3.25rem)] w-full flex-col
  overflow-hidden rounded-[8px] border border-zinc-600/50
  text-zinc-200 transition-colors duration-300
  shadow-[0_38px_88px_-16px_rgba(0,0,0,0.94),inset_0_1px_0_rgba(255,255,255,0.18),inset_0_-2px_6px_rgba(0,0,0,0.85)]
  data-[chassis=kpv]:border-zinc-300/95
  data-[chassis=kpv]:text-zinc-800
  data-[chassis=kpv]:shadow-[0_36px_84px_-22px_rgba(15,23,42,0.34),inset_0_1px_0_rgba(255,255,255,0.96),inset_0_-2px_6px_rgba(0,0,0,0.12)]
`;

/** Recessed deck section inside the hardware chassis. */
export const DeckPanel = tw.section`
  relative flex flex-col gap-3 rounded-[5px] border border-black/65
  bg-linear-to-b from-[#25282d] via-[#202328] to-[#1a1c21] p-3.5 transition-colors duration-300
  shadow-[inset_0_2px_8px_rgba(0,0,0,0.62),0_1px_0_rgba(255,255,255,0.065)]
  group-data-[chassis=kpv]/chassis:border-zinc-300/90
  group-data-[chassis=kpv]/chassis:from-[#f6f8fa]
  group-data-[chassis=kpv]/chassis:via-[#eff2f5]
  group-data-[chassis=kpv]/chassis:to-[#e7ebf0]
  group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_4px_rgba(15,23,42,0.07),0_1px_0_rgba(255,255,255,0.92)]
`;

/** Deep recessed OLED/CRT cavity for waveforms, meters, and telemetry readouts. */
export const OledScreen = tw.div`
  relative overflow-hidden rounded-[4px] border border-zinc-800/95
  bg-[#06080a] font-mono text-zinc-200 transition-colors duration-300
  shadow-[inset_0_2px_10px_rgba(0,0,0,0.96),0_1px_0_rgba(255,255,255,0.055)]
  group-data-[chassis=kpv]/chassis:border-zinc-500/60
  group-data-[chassis=kpv]/chassis:bg-[#121723]
  group-data-[chassis=kpv]/chassis:shadow-[inset_0_2px_10px_rgba(0,0,0,0.85),0_1px_0_rgba(255,255,255,0.8)]
`;

/** Crisp uppercase silkscreen panel label. */
export const SilkscreenLabel = tw.span`
  font-sans text-[10px] leading-none font-bold
  tracking-[0.13em] text-zinc-300/85 uppercase select-none
  group-data-[chassis=kpv]/chassis:text-zinc-600
`;

/** Horizontal KORG-style hairline rule flanking a silkscreen heading. */
const DividerRow = tw.div`flex w-full items-center gap-2`;

export const SilkscreenDivider: FC<{
  children: ReactNode;
  className?: string;
}> = ({ children, className }) => (
  <DividerRow className={className}>
    <span
      aria-hidden="true"
      className="h-px flex-1 bg-zinc-500/35 group-data-[chassis=kpv]/chassis:bg-zinc-400/60"
    />
    <SilkscreenLabel>{children}</SilkscreenLabel>
    <span
      aria-hidden="true"
      className="h-px flex-1 bg-zinc-500/35 group-data-[chassis=kpv]/chassis:bg-zinc-400/60"
    />
  </DividerRow>
);

/** Boxed silkscreen sub-label / capability tag. */
export const BoxedSubLabel = tw.span`
  inline-flex items-center justify-center rounded-[2px] border
  border-zinc-500/55 bg-black/25 px-1.5 py-0.5 font-mono text-[9px] leading-none
  font-semibold tracking-[0.07em] text-zinc-300 uppercase select-none
  group-data-[chassis=kpv]/chassis:border-zinc-400/80
  group-data-[chassis=kpv]/chassis:bg-white/70
  group-data-[chassis=kpv]/chassis:text-zinc-700
`;

/** Tactile rubberized backlit hardware button. */
export const HardwareButton = tw.button(
  [
    "relative inline-flex items-center justify-center gap-1.5 select-none",
    "rounded-[3px] border border-black/90 font-mono font-semibold",
    "tracking-[0.06em] uppercase transition-all duration-100",
    "shadow-[inset_0_1px_1px_rgba(255,255,255,0.2),0_2px_5px_rgba(0,0,0,0.85)]",
    "group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_1px_rgba(255,255,255,0.22),0_2px_4px_rgba(15,23,42,0.32)]",
    "focus-visible:outline-none focus-visible:ring-1",
    "focus-visible:ring-amber-300",
    "active:translate-y-px cursor-pointer",
    "disabled:opacity-45 disabled:saturate-40 disabled:shadow-none",
    "disabled:cursor-not-allowed disabled:active:translate-y-0",
  ],
  {
    variants: {
      $glow: {
        off: [
          "bg-linear-to-b from-[#4f5560] via-[#414750] to-[#323740]",
          "text-zinc-100",
          "hover:from-[#5c6370] hover:to-[#3b414b]",
          "group-data-[chassis=kpv]/chassis:from-[#2e323a]",
          "group-data-[chassis=kpv]/chassis:via-[#22262d]",
          "group-data-[chassis=kpv]/chassis:to-[#16191f]",
          "group-data-[chassis=kpv]/chassis:hover:from-[#393e48]",
          "group-data-[chassis=kpv]/chassis:hover:to-[#1e2229]",
        ],
        dark: [
          "bg-linear-to-b from-[#2e3239] via-[#22252b] to-[#17191e]",
          "text-zinc-200 border-black/90",
          "shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_2px_4px_rgba(0,0,0,0.8)]",
          "hover:from-[#383d46] hover:to-[#1e2127] hover:text-white",
          "group-data-[chassis=kpv]/chassis:from-[#2b2e34]",
          "group-data-[chassis=kpv]/chassis:via-[#1f2227]",
          "group-data-[chassis=kpv]/chassis:to-[#15171b]",
          "group-data-[chassis=kpv]/chassis:text-zinc-100",
          "group-data-[chassis=kpv]/chassis:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18),0_2px_4px_rgba(15,23,42,0.32)]",
          "group-data-[chassis=kpv]/chassis:hover:from-[#363a42]",
          "group-data-[chassis=kpv]/chassis:hover:to-[#1c1f24]",
        ],
        green: [
          "bg-[radial-gradient(ellipse_at_50%_40%,#86efac_0%,#22c55e_42%,#15803d_84%,#14532d_100%)]",
          "text-zinc-950 font-bold border-emerald-950",
          "shadow-[0_0_16px_rgba(34,197,94,0.48),inset_0_1px_1px_rgba(255,255,255,0.55)]",
          "hover:brightness-105",
        ],
        cyan: [
          "bg-[radial-gradient(ellipse_at_50%_40%,#7dd3fc_0%,#0ea5e9_44%,#0369a1_84%,#0c4a6e_100%)]",
          "text-zinc-950 font-bold border-sky-950",
          "shadow-[0_0_16px_rgba(14,165,233,0.5),inset_0_1px_1px_rgba(255,255,255,0.55)]",
          "hover:brightness-105",
        ],
        red: [
          "bg-[radial-gradient(ellipse_at_50%_40%,#fb7185_0%,#e11d48_46%,#9f1239_86%,#6b1d30_100%)]",
          "text-white font-bold border-rose-950",
          "[text-shadow:0_1px_2px_rgba(0,0,0,0.55)]",
          "shadow-[0_0_16px_rgba(225,29,72,0.55),inset_0_1px_1px_rgba(255,255,255,0.42)]",
          "hover:brightness-105",
        ],
        amber: [
          "bg-[radial-gradient(ellipse_at_50%_40%,#fde047_0%,#eab308_46%,#a16207_86%,#713f12_100%)]",
          "text-zinc-950 font-bold border-amber-950",
          "shadow-[0_0_15px_rgba(234,179,8,0.48),inset_0_1px_1px_rgba(255,255,255,0.5)]",
          "hover:brightness-105",
        ],
      },
      $size: {
        xs: "h-6 px-2 text-[10px]",
        sm: "h-7.5 px-2.5 text-[11px]",
        md: "h-9 px-3.5 text-xs",
        tab: "h-8 px-4 text-[11px]",
      },
    },
    defaultVariants: {
      $glow: "off",
      $size: "sm",
    },
  },
);

/** Hardware status LED indicator. */
export const LedDot = tw.span(
  ["inline-block size-2 shrink-0 rounded-full transition-all", "duration-150"],
  {
    variants: {
      $color: {
        off: [
          "bg-zinc-800 border border-zinc-700/80",
          "shadow-[inset_0_1px_2px_rgba(0,0,0,0.8)]",
        ],
        green: "bg-emerald-400 shadow-[0_0_8px_2px_rgba(52,211,153,0.85)]",
        cyan: "bg-sky-400 shadow-[0_0_8px_2px_rgba(56,189,248,0.85)]",
        red: "bg-rose-500 shadow-[0_0_8px_2px_rgba(244,63,94,0.85)]",
        amber: "bg-amber-400 shadow-[0_0_8px_2px_rgba(251,191,36,0.85)]",
      },
    },
    defaultVariants: {
      $color: "off",
    },
  },
);

/** Recessed square LED lens housing (like Kaossilator PEAK indicator). */
export const LedLens: FC<{
  color: "off" | "green" | "cyan" | "red" | "amber";
}> = ({ color }) => (
  <span className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-[2px] border border-zinc-800/90 bg-[#080a0c] shadow-[inset_0_1px_3px_rgba(0,0,0,0.95)] group-data-[chassis=kpv]/chassis:border-zinc-500/70 group-data-[chassis=kpv]/chassis:bg-[#141822]">
    <LedDot $color={color} className="size-1.5" />
  </span>
);

/** Monospace keycap hint for the shortcut strip. */
export const Kbd = tw.kbd`
  inline-flex items-center rounded-[2px] border border-zinc-700/80
  bg-[#111317] px-1.5 py-0.5 font-mono text-[10px] leading-none
  text-zinc-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_1px_2px_rgba(0,0,0,0.6)]
  group-data-[chassis=kpv]/chassis:border-zinc-300
  group-data-[chassis=kpv]/chassis:bg-white
  group-data-[chassis=kpv]/chassis:text-zinc-700
  group-data-[chassis=kpv]/chassis:shadow-[0_1px_1px_rgba(15,23,42,0.08)]
`;

/** Recessed monospace text input (dark OLED in Pro+, crisp pearl well in KPV). */
export const StudioInput = tw.input`
  w-full rounded-[4px] border border-zinc-800 bg-[#080a0d] px-2.5 py-1.5
  font-mono text-xs text-zinc-100 placeholder:text-zinc-600
  shadow-[inset_0_2px_6px_rgba(0,0,0,0.85),0_1px_0_rgba(255,255,255,0.04)]
  focus:border-emerald-400/70 focus:outline-none focus:ring-1 focus:ring-emerald-400/35
  disabled:opacity-50
  group-data-[chassis=kpv]/chassis:border-zinc-300
  group-data-[chassis=kpv]/chassis:bg-white
  group-data-[chassis=kpv]/chassis:text-zinc-900
  group-data-[chassis=kpv]/chassis:placeholder:text-zinc-400
  group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_3px_rgba(15,23,42,0.08),0_1px_0_rgba(255,255,255,0.9)]
  group-data-[chassis=kpv]/chassis:focus:border-sky-500
  group-data-[chassis=kpv]/chassis:focus:ring-sky-500/30
`;

/** Recessed monospace textarea (dark OLED in Pro+, crisp pearl well in KPV). */
export const StudioTextarea = tw.textarea`
  w-full resize-y rounded-[4px] border border-zinc-800 bg-[#080a0d] px-2.5 py-2
  font-mono text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-600
  shadow-[inset_0_2px_6px_rgba(0,0,0,0.85),0_1px_0_rgba(255,255,255,0.04)]
  focus:border-emerald-400/70 focus:outline-none focus:ring-1 focus:ring-emerald-400/35
  disabled:opacity-50
  group-data-[chassis=kpv]/chassis:border-zinc-300
  group-data-[chassis=kpv]/chassis:bg-white
  group-data-[chassis=kpv]/chassis:text-zinc-900
  group-data-[chassis=kpv]/chassis:placeholder:text-zinc-400
  group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_3px_rgba(15,23,42,0.08),0_1px_0_rgba(255,255,255,0.9)]
  group-data-[chassis=kpv]/chassis:focus:border-sky-500
  group-data-[chassis=kpv]/chassis:focus:ring-sky-500/30
`;

/** Inline capability / offline guardrail readout banner. */
export const GuardrailBanner = tw.div(
  [
    "flex items-start gap-2.5 rounded-[4px] border px-3 py-2.5 font-mono",
    "text-xs leading-relaxed",
  ],
  {
    variants: {
      $tone: {
        amber: [
          "border-amber-500/35 bg-amber-950/35 text-amber-200/95",
          "shadow-[inset_0_1px_6px_rgba(0,0,0,0.6)]",
          "group-data-[chassis=kpv]/chassis:border-amber-400/70",
          "group-data-[chassis=kpv]/chassis:bg-amber-50",
          "group-data-[chassis=kpv]/chassis:text-amber-950",
          "group-data-[chassis=kpv]/chassis:shadow-none",
        ],
        red: [
          "border-rose-500/40 bg-rose-950/40 text-rose-200/95",
          "shadow-[inset_0_1px_6px_rgba(0,0,0,0.6)]",
          "group-data-[chassis=kpv]/chassis:border-rose-400/70",
          "group-data-[chassis=kpv]/chassis:bg-rose-50",
          "group-data-[chassis=kpv]/chassis:text-rose-950",
          "group-data-[chassis=kpv]/chassis:shadow-none",
        ],
      },
    },
    defaultVariants: {
      $tone: "amber",
    },
  },
);

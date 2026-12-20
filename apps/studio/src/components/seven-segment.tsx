import tw from "@styled-cva/react";
import type { FC } from "react";
import type { ChassisTheme } from "./tui-frame.js";

interface SevenSegmentDisplayProps {
  value: string;
  digits?: number;
  tone?: "lime" | "cyan" | "red";
  chassisTheme?: ChassisTheme;
  size?: "sm" | "md";
  ariaLabel?: string;
}

const SEG_MAP: Record<string, string> = {
  "0": "abcdef",
  "1": "bc",
  "2": "abdeg",
  "3": "abcdg",
  "4": "bcfg",
  "5": "acdfg",
  "6": "acdefg",
  "7": "abc",
  "8": "abcdefg",
  "9": "abcdfg",
  A: "abcefg",
  B: "cdefg",
  C: "adef",
  D: "bcdeg",
  E: "adefg",
  F: "aefg",
  G: "acdef",
  H: "bcefg",
  I: "ef",
  J: "bcde",
  L: "def",
  N: "ceg",
  O: "abcdef",
  P: "abefg",
  R: "eg",
  S: "acdfg",
  T: "defg",
  U: "bcdef",
  V: "cde",
  Y: "bcdfg",
  "-": "g",
  " ": "",
};

const SEGMENT_PATHS: readonly { id: string; d: string }[] = [
  { id: "a", d: "M 5 2 L 15 2 L 13 4.6 L 7 4.6 Z" },
  {
    id: "b",
    d: "M 15.8 2.6 L 17.5 4.4 L 16.4 13.4 L 14.5 14.7 L 13.4 13.1 L 14.3 5 Z",
  },
  {
    id: "c",
    d: "M 14.4 16.3 L 16.2 17.6 L 15.1 26.6 L 13.3 28.4 L 12 26 L 13 17.9 Z",
  },
  { id: "d", d: "M 2.6 29 L 12.6 29 L 11.4 26.4 L 5.4 26.4 Z" },
  {
    id: "e",
    d: "M 3.2 16.3 L 4.6 17.9 L 3.7 26 L 1.8 28.4 L 0.8 26.6 L 1.8 17.6 Z",
  },
  {
    id: "f",
    d: "M 4.4 2.6 L 6 5 L 5.1 13.1 L 3.4 14.7 L 2.2 13.4 L 3.2 4.4 Z",
  },
  {
    id: "g",
    d: "M 4.4 15.5 L 6.2 14.1 L 13.2 14.1 L 14.4 15.5 L 12.8 16.9 L 5.8 16.9 Z",
  },
];

const TONE_PALETTE = {
  lime: {
    lit: "#d9e84b",
    dim: "rgba(180, 195, 70, 0.08)",
    glow: "drop-shadow(0 0 2.5px rgba(217, 232, 75, 0.72))",
  },
  cyan: {
    lit: "#67e8f9",
    dim: "rgba(103, 232, 249, 0.09)",
    glow: "drop-shadow(0 0 2.5px rgba(56, 189, 248, 0.78))",
  },
  kpv: {
    lit: "#a5b8ff",
    dim: "rgba(165, 184, 255, 0.1)",
    glow: "drop-shadow(0 0 2.5px rgba(165, 184, 255, 0.8))",
  },
  red: {
    lit: "#fb7185",
    dim: "rgba(251, 113, 133, 0.09)",
    glow: "drop-shadow(0 0 2.5px rgba(244, 63, 94, 0.8))",
  },
} as const;

interface ParsedDigit {
  char: string;
  dot: boolean;
}

function parseDigits(raw: string, count: number): ParsedDigit[] {
  const out: ParsedDigit[] = [];
  const upper = raw.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    const ch = upper[i] ?? " ";
    if (ch === ".") {
      const prev = out[out.length - 1];
      if (prev) prev.dot = true;
      continue;
    }
    if (out.length < count) {
      out.push({ char: ch, dot: false });
    }
  }
  while (out.length < count) {
    out.push({ char: " ", dot: false });
  }
  return out;
}

const DisplayBox = tw.div(
  [
    "relative inline-flex shrink-0 items-center justify-center",
    "overflow-hidden",
    "rounded-[3px] border border-zinc-800 bg-[#050705] transition-colors",
    "duration-300",
    "shadow-[inset_0_2px_10px_rgba(0,0,0,1),0_1px_0_rgba(255,255,255,0.06)]",
  ],
  {
    variants: {
      $kpv: [
        "border-zinc-500/70 bg-[#1a1f2d]",
        "shadow-[inset_0_2px_10px_rgba(0,0,0,0.92),0_1px_0_rgba(255,255,255,0.85)]",
      ],
      $size: { sm: "h-7.5 gap-0.5 px-1.5", md: "h-9 gap-1 px-2" },
    },
  },
);

const DigitSvg = tw.svg("shrink-0 overflow-visible", {
  variants: { $size: { sm: "h-5 w-3.25", md: "h-6.5 w-4" } },
});

/** Authentic recessed 7-segment LED display inspired by KORG Kaossilator Pro+ / KPV. */
export const SevenSegmentDisplay: FC<SevenSegmentDisplayProps> = ({
  value,
  digits = 4,
  tone = "lime",
  chassisTheme = "pro",
  size = "md",
  ariaLabel,
}) => {
  const parsed = parseDigits(value, digits);
  const isKpv = chassisTheme === "kpv";
  const palette =
    isKpv && tone !== "red" ? TONE_PALETTE.kpv : TONE_PALETTE[tone];

  return (
    <DisplayBox
      $kpv={isKpv}
      $size={size}
      aria-label={ariaLabel ?? `Display: ${value.trim()}`}
      role="status"
    >
      {parsed.map((digit, index) => {
        const active = SEG_MAP[digit.char] ?? "";
        return (
          <DigitSvg
            $size={size}
            aria-hidden="true"
            key={index}
            viewBox="0 0 21 31"
          >
            {SEGMENT_PATHS.map((seg) => {
              const isLit = active.includes(seg.id);
              return (
                <path
                  d={seg.d}
                  fill={isLit ? palette.lit : palette.dim}
                  key={seg.id}
                  style={isLit ? { filter: palette.glow } : undefined}
                />
              );
            })}
            <circle
              cx="18.6"
              cy="27.4"
              fill={digit.dot ? palette.lit : palette.dim}
              r="1.45"
              style={digit.dot ? { filter: palette.glow } : undefined}
            />
          </DigitSvg>
        );
      })}
    </DisplayBox>
  );
};

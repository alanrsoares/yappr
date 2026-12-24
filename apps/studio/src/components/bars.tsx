import type { FC } from "react";

interface BarsProps {
  peaks: readonly number[];
  /** Share of the bars in the voice colour, from the left. */
  progress?: number;
  className?: string;
}

/** A waveform in the colour of the voice in scope. Decorative: controls sit on top. */
export const Bars: FC<BarsProps> = ({ peaks, progress = 1, className }) => (
  <svg
    aria-hidden="true"
    className={className}
    preserveAspectRatio="none"
    viewBox={`0 0 ${Math.max(peaks.length, 1)} 100`}
  >
    {[false, true].map((lit) => (
      <path
        d={peaks
          .map((peak, i) => {
            if (i < peaks.length * progress !== lit) return "";
            const h = Math.max(3, peak * 96);
            return `M${i + 0.2} ${50 - h / 2}h.6v${h}h-.6z`;
          })
          .join("")}
        data-lit={lit || undefined}
        className="fill-line data-lit:fill-voice"
        key={String(lit)}
      />
    ))}
  </svg>
);

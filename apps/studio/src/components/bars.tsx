import type { FC } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { fitPeaks } from "../lib/audio.js";

const BAR = 2;
const PITCH = 4;

interface BarsProps {
  peaks: readonly number[];
  /** Share of the waveform in the colour of the voice in scope, from the left. */
  progress?: number;
  /** Peaks still arrive: show the newest at the right, at their true height. */
  live?: boolean;
  className?: string;
}

/** A waveform. Bars keep their size, so a wider box shows more of them. Decorative: controls sit on top. */
export const Bars: FC<BarsProps> = ({
  peaks,
  progress = 1,
  live = false,
  className,
}) => {
  const ref = useRef<SVGSVGElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize(entry.contentRect);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  const path = useMemo(() => {
    const count = Math.floor((width + PITCH - BAR) / PITCH);
    if (count <= 0) return "";
    const bars = live ? peaks.slice(-count) : fitPeaks(peaks, count);
    const left = live ? width - bars.length * PITCH + PITCH - BAR : 0;
    return bars
      .map((peak, i) => {
        // The round ends add one bar width, so silence is a dot.
        const h = Math.min(1, peak) * (height - BAR);
        return `M${left + i * PITCH + BAR / 2} ${(height - h) / 2}v${h}`;
      })
      .join("");
  }, [peaks, live, width, height]);

  return (
    <svg aria-hidden="true" className={className} ref={ref}>
      <g fill="none" strokeLinecap="round" strokeWidth={BAR}>
        <path className="stroke-muted/45" d={path} />
        <path
          className="stroke-voice"
          d={path}
          style={{
            clipPath: `inset(0 ${(1 - progress) * 100}% 0 0) view-box`,
          }}
        />
      </g>
    </svg>
  );
};

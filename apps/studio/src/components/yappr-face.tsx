import tw from "@styled-cva/react";
import type { AnimationEvent, FC, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { gaze } from "../lib/gaze.js";
import { voiceColour, voiceEyes } from "../lib/voice-colour.js";

const Svg = tw.svg("yappr-face block shrink-0");

/** A soft square with one sharp corner: a speech bubble without the cartoon tail. */
const BODY =
  "M12 1C19.6 1 23 4.4 23 12S19.6 23 12 23H3.4A2.4 2.4 0 0 1 1 20.6V12C1 4.4 4.4 1 12 1z";

/** Round, tall, wide and close-set. Each is a stroke with round ends, like the bars. */
const EYES = [
  { d: "M8.2 8.6v.01M15.8 8.6v.01", width: 3.3 },
  { d: "M8.2 7.8v1.7M15.8 7.8v1.7", width: 2.6 },
  { d: "M7.2 8.6h2M14.8 8.6h2", width: 2.2 },
  { d: "M9.1 8.4v.5M14.9 8.4v.5", width: 3 },
];

/**
 * The mouth is a waveform of five bars. Silence is five dots on a smile, and
 * sound opens it: `up` and `down` are how far a bar grows from its dot.
 */
const BARS = [
  { x: 7, y: 13.9, up: 0, down: 1.4, from: 2 },
  { x: 9.5, y: 14.8, up: 0.8, down: 2.6, from: 1 },
  { x: 12, y: 15.1, up: 1, down: 3, from: 0 },
  { x: 14.5, y: 14.8, up: 0.8, down: 2.6, from: 1 },
  { x: 17, y: 13.9, up: 0, down: 1.4, from: 2 },
];

const middle = (el: Element) => {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

/** Point the eyes at the pointer, or at the field that the user types in. */
function useGaze(ref: RefObject<SVGGElement | null>, on: boolean) {
  useEffect(() => {
    const face = ref.current;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!on || !face || still) return;
    // Straight to the style: a render for each pointer move would be a waste.
    const look = ({ x, y }: { x: number; y: number }) => {
      face.style.setProperty("--gaze-x", `${x}px`);
      face.style.setProperty("--gaze-y", `${y}px`);
    };
    const onMove = (e: PointerEvent) =>
      look(gaze(middle(face), { x: e.clientX, y: e.clientY }));
    const onInput = (e: Event) => {
      if (e.target instanceof Element)
        look(gaze(middle(face), middle(e.target)));
    };
    const onLeave = () => look({ x: 0, y: 0 });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("input", onInput);
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("input", onInput);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [ref, on]);
}

interface YapprFaceProps {
  voiceId?: string | null;
  /** Yappr's own face, not a voice's. */
  brand?: boolean;
  /** Loudness from the middle of the mouth outwards, 0 to 1; `null` when it is quiet. */
  mouth?: readonly number[] | null;
  /** It waits for a render. */
  thinking?: boolean;
  /** Its eyes follow the pointer and the typing. */
  watches?: boolean;
  /** It hops in when it mounts: give it the voice id as `key`. */
  greets?: boolean;
  className?: string;
}

/** A voice's face. The id picks the colours and the eyes, so a voice looks the same everywhere. */
export const YapprFace: FC<YapprFaceProps> = ({
  voiceId,
  brand = false,
  mouth = null,
  thinking = false,
  watches = false,
  greets = false,
  className = "size-6",
}) => {
  const ref = useRef<SVGGElement>(null);
  useGaze(ref, watches);
  // Once only: a rule that matches again would play the greeting again.
  const [greeting, setGreeting] = useState(greets);
  const eyes = EYES[brand ? 0 : voiceEyes(voiceId, EYES.length)];
  return (
    <Svg
      aria-hidden="true"
      className={className}
      data-greets={greeting || undefined}
      data-speaking={(mouth !== null && !brand) || undefined}
      data-thinking={thinking || undefined}
      data-voice={brand ? "brand" : voiceColour(voiceId)}
      onAnimationEnd={(e: AnimationEvent) => {
        if (e.animationName === "hop") setGreeting(false);
      }}
      viewBox="0 0 24 24"
    >
      <path className="fill-(--body)" d={BODY} />
      <g
        className="yappr-features fill-none stroke-(--feature)"
        ref={ref}
        strokeLinecap="round"
      >
        <g className="yappr-gaze">
          <path className="yappr-eyes" d={eyes?.d} strokeWidth={eyes?.width} />
        </g>
        {BARS.map(({ x, y, up, down, from }) => {
          const open = mouth?.[from] ?? 0;
          return (
            <path
              className="yappr-bar"
              // A line of almost no length with round ends is a dot.
              d={`M${x} ${y - up * open}v${(up + down) * open + 0.01}`}
              key={x}
              strokeWidth={2.05}
            />
          );
        })}
      </g>
    </Svg>
  );
};

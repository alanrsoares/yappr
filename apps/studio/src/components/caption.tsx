import type { FC } from "react";

interface CaptionProps {
  words: readonly string[];
  spoken: number;
}

/** Words that light up in the voice's colour as they are spoken. */
export const Caption: FC<CaptionProps> = ({ words, spoken }) =>
  words.map((word, i) => (
    <span
      className="word data-lit:text-voice"
      data-lit={i < spoken || undefined}
      key={i}
    >
      {word}
    </span>
  ));

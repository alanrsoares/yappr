import type { FC } from "react";

interface CaptionProps {
  words: readonly string[];
  spoken: number;
}

/** Words that darken from grey to ink as they are spoken. */
export const Caption: FC<CaptionProps> = ({ words, spoken }) =>
  words.map((word, i) => (
    <span
      className="word data-ahead:text-muted"
      data-ahead={i >= spoken || undefined}
      key={i}
    >
      {word}
    </span>
  ));

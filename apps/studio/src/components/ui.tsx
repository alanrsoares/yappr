import tw from "@styled-cva/react";
import type { CSSProperties, FC, ReactNode } from "react";

export const Button = tw.button(
  [
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg",
    "font-medium whitespace-nowrap transition-colors duration-150",
  ],
  {
    variants: {
      $look: {
        primary: [
          "bg-ink text-ground hover:bg-ink/85 disabled:bg-raised",
          "disabled:text-muted",
        ],
        plain: [
          "border border-line text-ink hover:bg-raised disabled:text-muted",
          "disabled:hover:bg-transparent",
        ],
        quiet: [
          "text-muted hover:bg-raised hover:text-ink disabled:opacity-50",
          "disabled:hover:bg-transparent",
        ],
        alert: "bg-alert text-ground hover:bg-alert/85",
      },
      $size: {
        md: "h-10 px-4 text-sm",
        sm: "h-8 px-2.5 text-sm",
        icon: "size-8",
      },
    },
    defaultVariants: { $look: "plain", $size: "sm" },
  },
);

const FIELD =
  "w-full rounded-lg border border-line bg-ground px-3 text-ink transition-colors duration-150 hover:border-muted focus:border-ink focus:outline-none disabled:text-muted";
export const Input = tw.input([FIELD, "h-10 text-base"]);
export const Textarea = tw.textarea([FIELD, "resize-y py-2 text-base"]);
export const Select = tw.select([FIELD, "h-8 w-auto pr-2 pl-2 text-sm"]);

export const Label = tw.label("text-sm font-medium text-ink");
/** Inline style that fills a range slider up to its value, 0 to 1. */
export const rangeFill = (ratio: number) =>
  ({ "--fill": `${ratio * 100}%` }) as CSSProperties;

export const Hint = tw.p("max-w-[65ch] text-sm text-muted");
export const Mono = tw.span("font-mono text-xs tabular-nums");

export const Kbd = tw.kbd(
  "inline-flex h-5 min-w-5 items-center justify-center rounded border border-current/35 px-1 font-sans text-xs font-normal",
);

/** `code` in backticks, so that messages can name commands. */
const withCode = (text: string) =>
  text.split("`").map((part, i) =>
    i % 2 ? (
      <code className="font-mono text-ink" key={i}>
        {part}
      </code>
    ) : (
      part
    ),
  );

interface NoticeProps {
  title: string;
  detail?: string;
  tone?: "alert" | "info";
  children?: ReactNode;
}

export const Notice: FC<NoticeProps> = ({
  title,
  detail,
  tone = "alert",
  children,
}) => (
  <div
    className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-raised px-4 py-3 data-[tone=alert]:bg-alert/15"
    data-tone={tone}
    role={tone === "alert" ? "alert" : "status"}
  >
    <div className="min-w-0 flex-1">
      <p className="font-medium">{withCode(title)}</p>
      {detail && (
        <p className="mt-0.5 max-w-[75ch] break-words text-muted">
          {withCode(detail)}
        </p>
      )}
    </div>
    {children}
  </div>
);

import tw from "@styled-cva/react";
import type { FC } from "react";
import type { StudioJobEvent } from "../lib/event-types.js";
import type { ActiveStudioJob, SseStatus } from "../lib/events.js";
import { LedLens, OledScreen } from "./tui-frame.js";

interface ActivityStripProps {
  sseStatus: SseStatus;
  activeJob: ActiveStudioJob | null;
  liveElapsedMs: number;
  lastJob: StudioJobEvent | null;
}

function formatBytes(bytes: number | undefined): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatElapsed(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

const SCANNER_DOTS = [0, 1, 2, 3, 4, 5] as const;

const StatusTag = tw.span("shrink-0 font-bold tracking-[0.1em] uppercase", {
  variants: {
    $tone: {
      busy: "text-sky-300",
      error: "text-rose-400",
      live: "text-emerald-300",
      idle: "text-amber-300",
    },
  },
});

const Message = tw.span("truncate text-zinc-300", {
  variants: { $error: "text-rose-300" },
});

const ScannerDot = tw.span(
  "h-1.5 w-2.5 rounded-[1px] transition-colors duration-100",
  {
    variants: {
      $step: {
        head: "bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.9)]",
        trail: "bg-sky-500/45",
        off: "bg-zinc-800",
      },
    },
  },
);

/** Real-time OLED telemetry strip fed by `/api/_events` SSE stream. */
export const ActivityStrip: FC<ActivityStripProps> = ({
  sseStatus,
  activeJob,
  liveElapsedMs,
  lastJob,
}) => {
  const isBusy = activeJob !== null;
  const isError = !isBusy && lastJob?.phase === "error";
  const ledColor = isBusy
    ? activeJob.phase === "streaming"
      ? "cyan"
      : "amber"
    : isError
      ? "red"
      : sseStatus === "live"
        ? "green"
        : sseStatus === "reconnecting"
          ? "amber"
          : "red";

  const statusTag = isBusy
    ? activeJob.phase === "streaming"
      ? "STREAMING"
      : "WORKING"
    : isError
      ? "ERROR"
      : sseStatus === "live"
        ? "SSE LIVE"
        : sseStatus === "reconnecting"
          ? "RECONNECTING"
          : "SSE OFFLINE";

  const bytesLabel = formatBytes(isBusy ? activeJob.bytes : lastJob?.bytes);
  const elapsedLabel = isBusy
    ? formatElapsed(liveElapsedMs)
    : lastJob
      ? formatElapsed(lastJob.elapsedMs)
      : null;

  const message = isBusy
    ? activeJob.label
    : lastJob
      ? lastJob.phase === "error"
        ? `${lastJob.label} failed: ${lastJob.detail ?? `HTTP ${lastJob.status ?? 500}`}`
        : `Last: ${lastJob.label}`
      : sseStatus === "live"
        ? "Realtime telemetry connected — waiting for inference activity"
        : sseStatus === "reconnecting"
          ? "Reconnecting to realtime telemetry stream…"
          : "Telemetry stream offline — restart yappr studio to enable SSE";

  // Animated 6-LED scanner index derived from elapsed time
  const activeStep = isBusy ? Math.floor(liveElapsedMs / 140) % 6 : -1;

  return (
    <OledScreen
      aria-live="polite"
      className="oled-scanlines flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[10.5px]"
      role="status"
    >
      <div className="flex min-w-0 items-center gap-2">
        <LedLens color={ledColor} />
        <StatusTag
          $tone={
            isBusy
              ? "busy"
              : isError
                ? "error"
                : sseStatus === "live"
                  ? "live"
                  : "idle"
          }
        >
          {statusTag}
        </StatusTag>
        <span aria-hidden="true" className="text-zinc-700">
          ·
        </span>
        <Message $error={isError}>{message}</Message>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        {isBusy && (
          <div aria-hidden="true" className="flex items-center gap-1">
            {SCANNER_DOTS.map((idx) => (
              <ScannerDot
                $step={
                  idx === activeStep
                    ? "head"
                    : idx === (activeStep + 5) % 6
                      ? "trail"
                      : "off"
                }
                key={idx}
              />
            ))}
          </div>
        )}
        {bytesLabel && (
          <span className="font-mono text-[10px] text-sky-300/90 tabular-nums">
            {bytesLabel}
          </span>
        )}
        {elapsedLabel && (
          <span className="font-mono text-[10px] font-semibold text-emerald-300 tabular-nums">
            {elapsedLabel}
          </span>
        )}
      </div>
    </OledScreen>
  );
};

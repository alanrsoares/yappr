import {
  ArrowClockwiseIcon,
  type Icon,
  KeyboardIcon,
  MicrophoneIcon,
  MoonIcon,
  SlidersHorizontalIcon,
  SunIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import type { HealthResponse } from "@yappr/sdk/speech";
import { type FC, useEffect, useState } from "react";
import type { ActiveStudioJob } from "../state/studio.js";
import { Button, Mono } from "./ui.js";
import { YapprFace } from "./yappr-face.js";

export const WORKSPACES = ["speak", "clone", "design"] as const;
export type Workspace = (typeof WORKSPACES)[number];
const ITEMS: Record<Workspace, { name: string; Icon: Icon }> = {
  speak: { name: "Speak", Icon: WaveformIcon },
  clone: { name: "Clone", Icon: MicrophoneIcon },
  design: { name: "Design", Icon: SlidersHorizontalIcon },
};

export type Theme = "dark" | "light";

interface SidebarProps {
  active: Workspace;
  recording: boolean;
  onSelect: (workspace: Workspace) => void;
}

/** Full width on a wide window, icons only on a narrow one. */
export const Sidebar: FC<SidebarProps> = ({ active, recording, onSelect }) => (
  <aside className="flex w-14 shrink-0 flex-col border-r border-line bg-panel px-2 lg:w-60">
    <h1 className="flex h-14 items-center gap-2 px-1.5 text-base font-semibold tracking-tight">
      <YapprFace brand className="size-7" mouth={[0.7, 0.63, 0.5]} watches />
      <span className="max-lg:sr-only">
        Yappr <span className="font-medium text-muted">Studio</span>
      </span>
    </h1>
    <nav aria-label="Workspaces" className="flex flex-col gap-0.5">
      {WORKSPACES.map((id) => {
        const { name, Icon } = ITEMS[id];
        return (
          <button
            aria-current={active === id ? "page" : undefined}
            className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-muted transition-colors duration-150 hover:bg-raised hover:text-ink aria-[current]:bg-raised aria-[current]:text-ink"
            key={id}
            onClick={() => onSelect(id)}
            title={name}
            type="button"
          >
            <Icon className="shrink-0" size={18} />
            <span className="max-lg:sr-only">{name}</span>
            {id === "clone" && recording && (
              <span className="ml-auto size-2 shrink-0 rounded-full bg-alert">
                <span className="sr-only">recording</span>
              </span>
            )}
          </button>
        );
      })}
    </nav>
  </aside>
);

/** Seconds since `since`, in tenths. */
const Stopwatch: FC<{ since: number }> = ({ since }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <Mono className="text-ink">
      {(Math.max(0, now - since) / 1000).toFixed(1)} s
    </Mono>
  );
};

interface HeaderProps {
  active: Workspace;
  health: HealthResponse | null;
  ready: boolean;
  loading: boolean;
  job: ActiveStudioJob | null;
  theme: Theme;
  onToggleTheme: () => void;
  onRefresh: () => void;
  onShowShortcuts: () => void;
}

export const Header: FC<HeaderProps> = ({
  active,
  health,
  ready,
  loading,
  job,
  theme,
  onToggleTheme,
  onRefresh,
  onShowShortcuts,
}) => {
  const otherTheme = theme === "dark" ? "Use light theme" : "Use dark theme";
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-4">
      <h2 className="truncate text-sm font-medium">{ITEMS[active].name}</h2>
      <div
        aria-live="polite"
        className="mr-2 ml-auto flex min-w-0 items-center gap-2 whitespace-nowrap text-muted max-sm:sr-only"
      >
        {job ? (
          <>
            <span className="hidden max-w-72 truncate md:block">
              {job.label}
            </span>
            <Stopwatch since={job.startedClientAt} />
          </>
        ) : (
          <>
            <span
              className="size-2 shrink-0 rounded-full bg-muted data-ready:bg-good"
              data-ready={ready || undefined}
            />
            <span className="truncate">
              {ready
                ? `${health?.tts_backend ?? "Engine"} ready`
                : loading
                  ? "Connecting…"
                  : "Speech unavailable"}
            </span>
          </>
        )}
      </div>
      <div className="flex max-sm:ml-auto">
        <Button
          $look="quiet"
          $size="icon"
          aria-label="Reload voices and engine state"
          disabled={loading}
          onClick={onRefresh}
          title="Reload voices and engine state"
          type="button"
        >
          <ArrowClockwiseIcon size={18} />
        </Button>
        <Button
          $look="quiet"
          $size="icon"
          aria-label={otherTheme}
          onClick={onToggleTheme}
          title={otherTheme}
          type="button"
        >
          {theme === "dark" ? <SunIcon size={18} /> : <MoonIcon size={18} />}
        </Button>
        <Button
          $look="quiet"
          $size="icon"
          aria-label="Keyboard shortcuts"
          onClick={onShowShortcuts}
          title="Keyboard shortcuts (?)"
          type="button"
        >
          <KeyboardIcon size={18} />
        </Button>
      </div>
    </header>
  );
};

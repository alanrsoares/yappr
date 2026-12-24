import {
  ArrowClockwiseIcon,
  KeyboardIcon,
  ListIcon,
  MoonIcon,
  SunIcon,
} from "@phosphor-icons/react";
import type { HealthResponse } from "@yappr/sdk/speech";
import type { FC } from "react";
import type { ActiveStudioJob } from "../lib/events.js";
import { Button, Mono } from "./ui.js";

export const WORKSPACES = ["speak", "clone", "design"] as const;
export type Workspace = (typeof WORKSPACES)[number];
const NAMES: Record<Workspace, string> = {
  speak: "Speak",
  clone: "Clone",
  design: "Design",
};

export type Theme = "dark" | "light";

interface TopBarProps {
  active: Workspace;
  onSelect: (workspace: Workspace) => void;
  recording: boolean;
  health: HealthResponse | null;
  ready: boolean;
  loading: boolean;
  job: ActiveStudioJob | null;
  jobMs: number;
  theme: Theme;
  onToggleTheme: () => void;
  onRefresh: () => void;
  onShowShortcuts: () => void;
  onShowVoices: () => void;
}

export const TopBar: FC<TopBarProps> = ({
  active,
  onSelect,
  recording,
  health,
  ready,
  loading,
  job,
  jobMs,
  theme,
  onToggleTheme,
  onRefresh,
  onShowShortcuts,
  onShowVoices,
}) => (
  <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 md:px-4">
    <Button
      $look="quiet"
      $size="icon"
      aria-label="Show voices"
      className="lg:hidden"
      onClick={onShowVoices}
      type="button"
    >
      <ListIcon size={20} />
    </Button>
    <h1 className="hidden text-base font-bold sm:block lg:w-60">
      Yappr Studio
    </h1>
    <nav aria-label="Workspaces" className="flex h-full gap-1">
      {WORKSPACES.map((id) => (
        <button
          aria-current={active === id ? "page" : undefined}
          className="flex items-center gap-2 border-b-2 border-transparent px-3 text-base font-semibold text-muted transition-colors duration-150 hover:text-ink focus-visible:-outline-offset-2 aria-[current]:border-ink aria-[current]:text-ink"
          key={id}
          onClick={() => onSelect(id)}
          type="button"
        >
          {NAMES[id]}
          {id === "clone" && recording && (
            <span className="size-2 rounded-full bg-alert">
              <span className="sr-only">recording</span>
            </span>
          )}
        </button>
      ))}
    </nav>
    <div
      aria-live="polite"
      className="ml-auto flex min-w-0 items-center gap-2 whitespace-nowrap text-muted max-sm:sr-only"
    >
      {job ? (
        <>
          <span className="hidden max-w-72 truncate md:block">{job.label}</span>
          <Mono className="text-ink">{(jobMs / 1000).toFixed(1)} s</Mono>
        </>
      ) : (
        <span className="hidden truncate md:block">
          {ready
            ? `${health?.tts_backend ?? "Engine"} ready`
            : loading
              ? "Connecting…"
              : "Speech unavailable"}
        </span>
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
        aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}
        onClick={onToggleTheme}
        title={theme === "dark" ? "Use light theme" : "Use dark theme"}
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

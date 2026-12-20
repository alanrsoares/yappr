import {
  ArrowsClockwiseIcon,
  KeyboardIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import type { HealthResponse } from "@yappr/sdk/speech";
import type { FC } from "react";
import { useState } from "react";
import type { ActiveStudioJob, SseStatus } from "../lib/events.js";
import { SlideLever } from "./analog-controls.js";
import { SevenSegmentDisplay } from "./seven-segment.js";
import {
  type ChassisTheme,
  HardwareButton,
  Kbd,
  LedDot,
  LedLens,
  OledScreen,
  SilkscreenLabel,
} from "./tui-frame.js";

export type StudioTab = "clone" | "design";

interface TopDeckBarProps {
  activeTab: StudioTab;
  onSelectTab: (tab: StudioTab) => void;
  chassisTheme: ChassisTheme;
  onSelectChassisTheme: (theme: ChassisTheme) => void;
  health: HealthResponse | null;
  voiceCount: number;
  serverUrl: string;
  offline: boolean;
  loading: boolean;
  sseStatus: SseStatus;
  activeJob: ActiveStudioJob | null;
  liveElapsedMs: number;
  onRefresh: () => void;
  onToggleShortcuts: () => void;
}

const FeaturePill: FC<{ label: string; enabled: boolean }> = ({
  label,
  enabled,
}) => (
  <span className="inline-flex items-center gap-1.5 text-[10px] tracking-[0.08em] uppercase">
    <LedLens color={enabled ? "green" : "off"} />
    <span className={enabled ? "text-zinc-200" : "text-zinc-500"}>{label}</span>
    <span className="sr-only">{enabled ? "enabled" : "unsupported"}</span>
  </span>
);

export const TopDeckBar: FC<TopDeckBarProps> = ({
  activeTab,
  onSelectTab,
  chassisTheme,
  onSelectChassisTheme,
  health,
  voiceCount,
  serverUrl,
  offline,
  loading,
  sseStatus,
  activeJob,
  liveElapsedMs,
  onRefresh,
  onToggleShortcuts,
}) => {
  const [readoutMode, setReadoutMode] = useState<"mode" | "bank">("mode");
  const isKpv = chassisTheme === "kpv";
  const features = health?.tts_features;
  const engineName = offline
    ? "OFFLINE"
    : (health?.tts_backend ?? "UNAVAILABLE");

  const sevenSegValue = activeJob
    ? `${Math.min(99.9, liveElapsedMs / 1000)
        .toFixed(1)
        .padStart(4, "0")}`
    : offline
      ? "OFFL"
      : readoutMode === "bank"
        ? `V${String(Math.min(voiceCount, 999)).padStart(3, "0")}`
        : activeTab === "clone"
          ? "CLON"
          : "DSGN";

  const sevenSegTone = offline
    ? "red"
    : activeJob || activeTab === "design"
      ? "cyan"
      : "lime";

  return (
    <header className="relative flex flex-wrap items-center justify-between gap-3 border-b border-black/75 bg-linear-to-b from-[#33373d] via-[#282b30] to-[#1f2227] px-4 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_2px_6px_rgba(0,0,0,0.35)] transition-colors duration-300 group-data-[chassis=kpv]/chassis:border-zinc-300/95 group-data-[chassis=kpv]/chassis:from-[#f6f8fa] group-data-[chassis=kpv]/chassis:via-[#eceff3] group-data-[chassis=kpv]/chassis:to-[#e0e4ea] group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_rgba(15,23,42,0.06)]">
      {/* Brand + Mode Pads */}
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2.5">
          <div className="flex size-8 items-center justify-center rounded-[4px] border border-zinc-700/80 bg-[#080a0d] text-emerald-400 shadow-[inset_0_2px_6px_rgba(0,0,0,0.95),0_1px_0_rgba(255,255,255,0.06)] group-data-[chassis=kpv]/chassis:border-zinc-500/70 group-data-[chassis=kpv]/chassis:bg-[#141926] group-data-[chassis=kpv]/chassis:text-sky-400">
            <WaveformIcon size={17} weight="bold" />
          </div>
          <div className="flex flex-col">
            <div className="flex items-baseline gap-2">
              <h1 className="font-sans text-[15px] leading-none font-extrabold tracking-[0.09em] text-zinc-100 uppercase group-data-[chassis=kpv]/chassis:text-zinc-900">
                YAPPR STUDIO
              </h1>
              <span className="rounded-[2px] border border-zinc-600/60 bg-black/35 px-1 py-px font-mono text-[8.5px] font-semibold tracking-[0.1em] text-zinc-400 uppercase group-data-[chassis=kpv]/chassis:border-zinc-400/80 group-data-[chassis=kpv]/chassis:bg-white/75 group-data-[chassis=kpv]/chassis:text-zinc-700">
                {isKpv ? "KPV" : "PRO+"}
              </span>
            </div>
            <SilkscreenLabel className="mt-1 text-[8.5px] text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-500">
              VOICE CLONE / DESIGN WORKSTATION
            </SilkscreenLabel>
          </div>
        </div>

        <nav aria-label="Workspace mode" className="flex items-center gap-1.5">
          <HardwareButton
            $glow={activeTab === "clone" ? (isKpv ? "cyan" : "green") : "dark"}
            $size="tab"
            aria-pressed={activeTab === "clone"}
            className={
              activeTab === "clone"
                ? isKpv
                  ? "ring-1 ring-sky-200/60"
                  : "ring-1 ring-emerald-200/45"
                : ""
            }
            onClick={() => onSelectTab("clone")}
            type="button"
          >
            <span className="opacity-70">[1]</span> CLONE
          </HardwareButton>
          <HardwareButton
            $glow={activeTab === "design" ? "cyan" : "dark"}
            $size="tab"
            aria-pressed={activeTab === "design"}
            className={activeTab === "design" ? "ring-1 ring-sky-200/55" : ""}
            onClick={() => onSelectTab("design")}
            type="button"
          >
            <span className="opacity-70">[2]</span> DESIGN
          </HardwareButton>
        </nav>
      </div>

      {/* Telemetry 7-Segment + OLED Readout + Faceplate Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="hidden items-center gap-1.5 sm:flex">
          <SevenSegmentDisplay
            ariaLabel={`Deck readout: ${sevenSegValue}`}
            chassisTheme={chassisTheme}
            size="sm"
            tone={sevenSegTone}
            value={sevenSegValue}
          />
          <div className="flex flex-col gap-0.5">
            <button
              aria-pressed={readoutMode === "mode"}
              className={`h-3.5 w-9 cursor-pointer rounded-[2px] border border-zinc-800 bg-[#07090a] font-mono text-[6.5px] font-bold tracking-wider uppercase shadow-[inset_0_1px_4px_rgba(0,0,0,0.95)] transition-colors group-data-[chassis=kpv]/chassis:border-zinc-500/70 group-data-[chassis=kpv]/chassis:bg-[#141822] ${
                readoutMode === "mode"
                  ? "text-zinc-100 [text-shadow:0_0_6px_rgba(255,255,255,0.6)]"
                  : "text-zinc-600 hover:text-zinc-400"
              }`}
              onClick={() => setReadoutMode("mode")}
              type="button"
            >
              MODE
            </button>
            <button
              aria-pressed={readoutMode === "bank"}
              className={`h-3.5 w-9 cursor-pointer rounded-[2px] border border-zinc-800 bg-[#07090a] font-mono text-[6.5px] font-bold tracking-wider uppercase shadow-[inset_0_1px_4px_rgba(0,0,0,0.95)] transition-colors group-data-[chassis=kpv]/chassis:border-zinc-500/70 group-data-[chassis=kpv]/chassis:bg-[#141822] ${
                readoutMode === "bank"
                  ? "text-zinc-100 [text-shadow:0_0_6px_rgba(255,255,255,0.6)]"
                  : "text-zinc-600 hover:text-zinc-400"
              }`}
              onClick={() => setReadoutMode("bank")}
              type="button"
            >
              BANK
            </button>
          </div>
        </div>

        <OledScreen className="oled-scanlines flex flex-wrap items-center gap-2.5 px-3 py-1.5 text-[11px]">
          <div className="flex items-center gap-1.5">
            <span className="text-[9.5px] text-zinc-500">ENG</span>
            <span
              className={
                offline
                  ? "font-semibold text-rose-400"
                  : "font-semibold text-sky-300"
              }
            >
              {engineName}
            </span>
          </div>
          <span aria-hidden="true" className="text-zinc-700">
            |
          </span>
          <div className="flex items-center gap-2.5">
            <FeaturePill enabled={Boolean(features?.cloning)} label="CLONE" />
            <FeaturePill enabled={Boolean(features?.design)} label="DESIGN" />
            <FeaturePill enabled={Boolean(features?.speed)} label="SPEED" />
          </div>
          <span aria-hidden="true" className="hidden text-zinc-700 xl:inline">
            |
          </span>
          <div
            className="hidden items-center gap-1.5 xl:flex"
            title={`SSE telemetry: ${sseStatus}`}
          >
            <LedDot
              $color={
                offline
                  ? "red"
                  : sseStatus === "live"
                    ? "green"
                    : sseStatus === "reconnecting"
                      ? "amber"
                      : "red"
              }
            />
            <span className="max-w-[150px] truncate text-[10px] text-zinc-400">
              {serverUrl.replace(/^https?:\/\//, "")}
            </span>
          </div>
        </OledScreen>

        {/* Hardware Model Faceplate Sliding Lever (Pro+ / KPV) */}
        <SlideLever
          checked={isKpv}
          label="FACEPLATE"
          leftLabel="PRO+"
          onToggle={() => onSelectChassisTheme(isKpv ? "pro" : "kpv")}
          rightLabel="KPV"
          title="Switch between Pro+ (dark) and KPV (light) hardware faceplate"
        />

        <HardwareButton
          $glow="dark"
          $size="sm"
          aria-label="Refresh server health and voices"
          disabled={loading}
          onClick={onRefresh}
          title="Refresh server health & voices"
          type="button"
        >
          <ArrowsClockwiseIcon
            className={loading ? "animate-spin" : ""}
            size={14}
            weight="bold"
          />
        </HardwareButton>
        <HardwareButton
          $glow="dark"
          $size="sm"
          aria-label="Keyboard shortcuts"
          onClick={onToggleShortcuts}
          title="Keyboard shortcuts (?)"
          type="button"
        >
          <KeyboardIcon size={14} weight="bold" />
        </HardwareButton>
      </div>
    </header>
  );
};

export const BottomShortcutBar: FC = () => (
  <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-black/75 bg-linear-to-b from-[#25282d] to-[#1a1c21] px-4 py-2 font-mono text-[10px] text-zinc-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] transition-colors duration-300 group-data-[chassis=kpv]/chassis:border-zinc-300/90 group-data-[chassis=kpv]/chassis:from-[#eef1f5] group-data-[chassis=kpv]/chassis:to-[#e2e6ec] group-data-[chassis=kpv]/chassis:text-zinc-600 group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_0_rgba(255,255,255,0.85)]">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="inline-flex items-center gap-1.5">
        <Kbd>1</Kbd>
        <Kbd>2</Kbd>
        <span>switch deck</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Kbd>R</Kbd>
        <span>record</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Kbd>Space</Kbd>
        <span>play / pause</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Kbd>⌘⏎</Kbd>
        <span>primary action</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Kbd>Esc</Kbd>
        <span>blur / cancel</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Kbd>?</Kbd>
        <span>shortcuts</span>
      </span>
    </div>
    <span className="font-sans text-[9.5px] font-semibold tracking-[0.12em] text-zinc-500 uppercase group-data-[chassis=kpv]/chassis:text-zinc-500">
      LOCAL-FIRST SPEECH ENGINE
    </span>
  </footer>
);

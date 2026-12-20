import { match } from "@onrails/pattern";
import { isErr } from "@onrails/result";
import { WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";
import type { FC } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityStrip } from "./components/activity-strip.js";
import {
  BottomFrontEdge,
  BottomThumbwheels,
  ChassisScrew,
  TopRearJacks,
} from "./components/chassis-ports.js";
import { CloneView } from "./components/clone-view.js";
import { ControlWing } from "./components/control-wing.js";
import { type DesignTake, DesignView } from "./components/design-view.js";
import { PlaybackBar, type PlaybackTrack } from "./components/playback-bar.js";
import {
  BottomShortcutBar,
  type StudioTab,
  TopDeckBar,
} from "./components/status-bar.js";
import {
  ChassisBody,
  type ChassisTheme,
  ChassisWrapper,
  DeckPanel,
  GuardrailBanner,
  HardwareButton,
  Kbd,
  SilkscreenLabel,
} from "./components/tui-frame.js";
import { VoiceLibrary } from "./components/voice-library.js";
import { fetchStudioMeta, studioClient } from "./lib/api.js";
import { useStudioEvents } from "./lib/events.js";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

// Space on these elements activates them; it must not toggle playback.
const isInteractiveTarget = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest(
    'button, a[href], summary, [role="button"], [role="slider"], [role="switch"], [role="tab"], [tabindex]:not([tabindex="-1"])',
  ) !== null;

const THEME_STORAGE_KEY = "yappr-studio-chassis-theme";

function loadInitialChassisTheme(): ChassisTheme {
  if (typeof window === "undefined") return "pro";
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  return saved === "kpv" ? "kpv" : "pro";
}

export const App: FC = () => {
  const [activeTab, setActiveTab] = useState<StudioTab>("clone");
  const [chassisTheme, setChassisTheme] = useState<ChassisTheme>(
    loadInitialChassisTheme,
  );
  const [serverUrl, setServerUrl] = useState("http://localhost:8000");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [voices, setVoices] = useState<ElevenLabsVoice[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  // Bumped by every refresh and voice mutation; stale list results are dropped.
  const voicesGenRef = useRef(0);
  const shortcutsDialogRef = useRef<HTMLDialogElement>(null);

  // Ephemeral in-memory Voice Design A/B session history
  const [designTakes, setDesignTakes] = useState<DesignTake[]>([]);
  const [activeTakeId, setActiveTakeId] = useState<string | null>(null);

  // Analog master controls
  const [monitorVolume, setMonitorVolume] = useState(0.85);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [synthSpeed, setSynthSpeed] = useState(1);
  const [loopMonitor, setLoopMonitor] = useState(false);
  const [autoTranscribe, setAutoTranscribe] = useState(true);

  // Shared audio transport
  const audioRef = useRef<HTMLAudioElement>(null);
  const [track, setTrack] = useState<PlaybackTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // Active workspace shortcut hooks
  const cloneHandlersRef = useRef<{
    toggleRecord: () => void;
    cancelRecord: () => void;
    primaryAction: () => void;
  }>({
    toggleRecord: () => {},
    cancelRecord: () => {},
    primaryAction: () => {},
  });
  const designHandlersRef = useRef<{ primaryAction: () => void }>({
    primaryAction: () => {},
  });

  const registerCloneShortcuts = useCallback(
    (handlers: {
      toggleRecord: () => void;
      cancelRecord: () => void;
      primaryAction: () => void;
    }) => {
      cloneHandlersRef.current = handlers;
    },
    [],
  );

  const registerDesignShortcuts = useCallback(
    (handlers: { primaryAction: () => void }) => {
      designHandlersRef.current = handlers;
    },
    [],
  );

  const refresh = useCallback(async (selectId?: string) => {
    setLoading(true);
    const [metaRes, healthRes] = await Promise.all([
      fetchStudioMeta(),
      studioClient.health(),
    ]);
    if (!isErr(metaRes)) {
      setServerUrl(metaRes.value.serverUrl);
    }
    if (isErr(healthRes)) {
      setHealth(null);
      setOffline(true);
      setLoading(false);
      return;
    }
    setHealth(healthRes.value);
    setOffline(false);

    const gen = ++voicesGenRef.current;
    const voicesRes = await studioClient.listStudioVoices({ all: true });
    if (gen !== voicesGenRef.current) {
      setLoading(false);
      return;
    }
    if (isErr(voicesRes)) {
      setVoicesError(voicesRes.error.message);
    } else {
      setVoicesError(null);
      const list = voicesRes.value.voices;
      setVoices(list);
      if (selectId) {
        setSelectedVoiceId(selectId);
      } else {
        setSelectedVoiceId((curr) =>
          curr && list.some((v) => v.voice_id === curr)
            ? curr
            : (list[0]?.voice_id ?? null),
        );
      }
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.chassis = chassisTheme;
    window.localStorage.setItem(THEME_STORAGE_KEY, chassisTheme);
  }, [chassisTheme]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeJobRef = useRef(false);

  const { sseStatus, activeJob, liveElapsedMs, lastJob } = useStudioEvents({
    onServerUrl: setServerUrl,
    onHealth: (online, nextHealth) => {
      if (!online && activeJobRef.current) return;
      setOffline(!online);
      setHealth(nextHealth);
      setLoading(false);
    },
    onVoices: (list) => {
      voicesGenRef.current++;
      setVoicesError(null);
      setVoices(list);
      setSelectedVoiceId((curr) =>
        curr && list.some((v) => v.voice_id === curr)
          ? curr
          : (list[0]?.voice_id ?? null),
      );
    },
  });

  activeJobRef.current = activeJob !== null;

  useEffect(() => {
    if (activeJob || lastJob?.phase === "done") {
      setOffline(false);
    }
  }, [activeJob, lastJob]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = monitorVolume;
    audio.playbackRate = playbackRate;
    audio.loop = loopMonitor;
  }, [loopMonitor, monitorVolume, playbackRate]);

  const handlePlayTrack = useCallback(
    (next: PlaybackTrack) => {
      setTrack((prev) => {
        if (prev?.ephemeral && prev.url !== next.url) {
          URL.revokeObjectURL(prev.url);
        }
        return next;
      });
      setCurrentTime(0);
      setDuration(0);
      const audio = audioRef.current;
      if (!audio) return;
      audio.src = next.url;
      audio.volume = monitorVolume;
      audio.playbackRate = playbackRate;
      audio.loop = loopMonitor;
      void audio.play().catch(() => {
        setIsPlaying(false);
      });
    },
    [loopMonitor, monitorVolume, playbackRate],
  );

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    if (audio.paused) {
      void audio.play().catch(() => {
        setIsPlaying(false);
      });
    } else {
      audio.pause();
    }
  }, [track]);

  const handleSeek = useCallback((sec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = sec;
    setCurrentTime(sec);
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The modal dialog handles Escape itself; workspace shortcuts stay off.
      if (showShortcuts) {
        if (e.key === "?") {
          e.preventDefault();
          setShowShortcuts(false);
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        if (activeTab === "clone") {
          cloneHandlersRef.current.primaryAction();
        } else {
          designHandlersRef.current.primaryAction();
        }
        return;
      }

      if (e.key === "Escape") {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        cloneHandlersRef.current.cancelRecord();
        return;
      }

      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      if (e.key === "1") {
        e.preventDefault();
        setActiveTab("clone");
      } else if (e.key === "2") {
        e.preventDefault();
        setActiveTab("design");
      } else if (e.key === " ") {
        if (e.defaultPrevented || isInteractiveTarget(e.target)) return;
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key.toLowerCase() === "r" && activeTab === "clone") {
        e.preventDefault();
        cloneHandlersRef.current.toggleRecord();
      } else if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTab, handleTogglePlay, showShortcuts]);

  useEffect(() => {
    const dialog = shortcutsDialogRef.current;
    if (!showShortcuts || !dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [showShortcuts]);

  const effectiveOffline = offline && !activeJob;
  const canClone = Boolean(health?.tts_features?.cloning);
  const canDesign = Boolean(health?.tts_features?.design);
  const sttReady = health?.stt === "ready";
  const engineName = health?.tts_backend ?? "unknown";

  return (
    <div className="min-h-dvh p-2 sm:p-4">
      <ChassisWrapper>
        <TopRearJacks />
        <ChassisBody data-chassis={chassisTheme}>
          {/* Subtle faceplate corner screws */}
          <ChassisScrew className="absolute top-1.5 left-1.5 z-20" />
          <ChassisScrew className="absolute top-1.5 right-1.5 z-20" />
          <ChassisScrew className="absolute bottom-1.5 left-1.5 z-20" />
          <ChassisScrew className="absolute right-1.5 bottom-1.5 z-20" />

          <TopDeckBar
            activeJob={activeJob}
            activeTab={activeTab}
            chassisTheme={chassisTheme}
            health={health}
            liveElapsedMs={liveElapsedMs}
            loading={loading}
            offline={effectiveOffline}
            onRefresh={() => void refresh()}
            onSelectChassisTheme={setChassisTheme}
            onSelectTab={setActiveTab}
            onToggleShortcuts={() => setShowShortcuts((v) => !v)}
            serverUrl={serverUrl}
            sseStatus={sseStatus}
            voiceCount={voices.length}
          />

          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <VoiceLibrary
              canClone={canClone}
              offline={effectiveOffline}
              onDeleted={(deletedId) => {
                voicesGenRef.current++;
                setVoices((prev) =>
                  prev.filter((v) => v.voice_id !== deletedId),
                );
                setSelectedVoiceId((curr) =>
                  curr === deletedId ? null : curr,
                );
              }}
              onPlayTrack={handlePlayTrack}
              onSelect={setSelectedVoiceId}
              selectedId={selectedVoiceId}
              voices={voices}
            />

            <main className="flex min-w-0 flex-1 flex-col justify-between gap-4 bg-linear-to-b from-[#202328] via-[#1a1d22] to-[#16181d] p-4 shadow-[inset_1px_0_0_rgba(0,0,0,0.65)] transition-colors duration-300 group-data-[chassis=kpv]/chassis:from-[#e4e7eb] group-data-[chassis=kpv]/chassis:via-[#dcdfe5] group-data-[chassis=kpv]/chassis:to-[#e8ebef] group-data-[chassis=kpv]/chassis:shadow-[inset_1px_0_0_rgba(15,23,42,0.08)]">
              <div className="flex flex-col gap-3.5">
                <ActivityStrip
                  activeJob={activeJob}
                  lastJob={lastJob}
                  liveElapsedMs={liveElapsedMs}
                  sseStatus={sseStatus}
                />
                {effectiveOffline && (
                  <GuardrailBanner $tone="red">
                    <WarningCircleIcon
                      className="mt-0.5 shrink-0"
                      size={16}
                      weight="bold"
                    />
                    <div className="flex flex-1 flex-wrap items-center justify-between gap-2">
                      <span>
                        Yappr server is unreachable at{" "}
                        <strong>{serverUrl}</strong>. Start it with{" "}
                        <code className="text-rose-100">yappr serve</code> or{" "}
                        <code className="text-rose-100">
                          yappr service install
                        </code>
                        .
                      </span>
                      <HardwareButton
                        $glow="red"
                        $size="xs"
                        onClick={() => void refresh()}
                        type="button"
                      >
                        RETRY
                      </HardwareButton>
                    </div>
                  </GuardrailBanner>
                )}
                {!effectiveOffline && voicesError && (
                  <GuardrailBanner $tone="amber">
                    <WarningCircleIcon
                      className="mt-0.5 shrink-0"
                      size={16}
                      weight="bold"
                    />
                    <div className="flex flex-1 flex-wrap items-center justify-between gap-2">
                      <span>Could not load voices: {voicesError}</span>
                      <HardwareButton
                        $glow="dark"
                        $size="xs"
                        onClick={() => void refresh()}
                        type="button"
                      >
                        RETRY
                      </HardwareButton>
                    </div>
                  </GuardrailBanner>
                )}

                {match(activeTab)
                  .with("clone", () => (
                    <CloneView
                      autoTranscribe={autoTranscribe}
                      canClone={canClone}
                      chassisTheme={chassisTheme}
                      engineName={engineName}
                      offline={effectiveOffline}
                      onPlayTrack={handlePlayTrack}
                      onVoiceSaved={(voiceId) => void refresh(voiceId)}
                      registerShortcuts={registerCloneShortcuts}
                      sttReady={sttReady}
                    />
                  ))
                  .with("design", () => (
                    <DesignView
                      activeTakeId={activeTakeId}
                      canClone={canClone}
                      canDesign={canDesign}
                      engineName={engineName}
                      liveElapsedMs={liveElapsedMs}
                      offline={effectiveOffline}
                      onAddTake={(take) => {
                        setDesignTakes((prev) => [take, ...prev]);
                        setActiveTakeId(take.id);
                      }}
                      onPlayTrack={handlePlayTrack}
                      onSelectTake={(take) => {
                        setActiveTakeId(take.id);
                        handlePlayTrack({
                          id: take.id,
                          label: `Take #${String(take.index).padStart(2, "0")} — ${take.design.slice(0, 40)}`,
                          badge: `TAKE #${String(take.index).padStart(2, "0")}`,
                          url: take.blobUrl,
                          filename: `design-take-${String(take.index).padStart(2, "0")}.wav`,
                        });
                      }}
                      onVoiceFrozen={(voiceId) => void refresh(voiceId)}
                      registerShortcuts={registerDesignShortcuts}
                      synthSpeed={synthSpeed}
                      takes={designTakes}
                    />
                  ))
                  .exhaustive()}
              </div>

              <PlaybackBar
                currentTime={currentTime}
                duration={duration}
                isPlaying={isPlaying}
                onSeek={handleSeek}
                onTogglePlay={handleTogglePlay}
                track={track}
              />
            </main>

            <ControlWing
              autoTranscribe={autoTranscribe}
              loopMonitor={loopMonitor}
              monitorVolume={monitorVolume}
              onChangeMonitorVolume={setMonitorVolume}
              onChangePlaybackRate={setPlaybackRate}
              onChangeSynthSpeed={setSynthSpeed}
              onToggleAutoTranscribe={() => setAutoTranscribe((v) => !v)}
              onToggleLoopMonitor={() => setLoopMonitor((v) => !v)}
              playbackRate={playbackRate}
              synthSpeed={synthSpeed}
            />
          </div>

          <BottomShortcutBar />
          <BottomFrontEdge />

          {/* Hidden HTMLAudioElement for shared monitor playback */}
          <audio
            onEnded={() => setIsPlaying(false)}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
            onPause={() => setIsPlaying(false)}
            onPlay={() => setIsPlaying(true)}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            ref={audioRef}
          />

          {/* Compact ? shortcuts overlay */}
          {showShortcuts && (
            <dialog
              aria-label="Keyboard shortcuts"
              className="fixed inset-0 z-50 m-0 flex size-full max-h-none max-w-none items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
              onCancel={(e) => {
                e.preventDefault();
                setShowShortcuts(false);
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) setShowShortcuts(false);
              }}
              ref={shortcutsDialogRef}
            >
              <DeckPanel className="w-full max-w-md border-zinc-700 bg-[#1e2126] p-4 group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-[#f4f6f8]">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-2 group-data-[chassis=kpv]/chassis:border-zinc-300">
                  <SilkscreenLabel>KEYBOARD SHORTCUTS</SilkscreenLabel>
                  <HardwareButton
                    $glow="dark"
                    $size="xs"
                    aria-label="Close shortcuts"
                    onClick={() => setShowShortcuts(false)}
                    type="button"
                  >
                    <XIcon size={12} weight="bold" />
                  </HardwareButton>
                </div>
                <div className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 pt-1 font-mono text-xs text-zinc-300 group-data-[chassis=kpv]/chassis:text-zinc-700">
                  <div className="flex gap-1">
                    <Kbd>1</Kbd>
                    <Kbd>2</Kbd>
                  </div>
                  <span>Switch between Clone and Design decks</span>
                  <Kbd>R</Kbd>
                  <span>Start / stop microphone recording (Clone)</span>
                  <Kbd>Space</Kbd>
                  <span>Play / pause monitor playback</span>
                  <Kbd>⌘⏎</Kbd>
                  <span>Save voice (Clone) or Generate take (Design)</span>
                  <Kbd>Esc</Kbd>
                  <span>Blur input, close overlay, or cancel recording</span>
                  <Kbd>?</Kbd>
                  <span>Toggle this cheat sheet</span>
                </div>
              </DeckPanel>
            </dialog>
          )}
        </ChassisBody>
        <BottomThumbwheels />
      </ChassisWrapper>
    </div>
  );
};

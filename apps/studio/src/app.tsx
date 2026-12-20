import { match } from "@onrails/pattern";
import { isErr } from "@onrails/result";
import { WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import { useContainer, useStoreValues } from "@re-reduced/react";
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
import { DesignView } from "./components/design-view.js";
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
import { studioContainer } from "./state/studio.js";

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
  const store = useContainer(studioContainer);
  const { actions } = store;
  const {
    serverUrl,
    health,
    voices,
    selectedVoiceId,
    offline,
    loading,
    voicesError,
    designTakes,
    activeTakeId,
    track,
    isPlaying,
    currentTime,
    duration,
  } = useStoreValues(store);
  const [showShortcuts, setShowShortcuts] = useState(false);
  // Bumped by every refresh and voice mutation; stale list results are dropped.
  const voicesGenRef = useRef(0);
  const shortcutsDialogRef = useRef<HTMLDialogElement>(null);

  // Analog master controls
  const [monitorVolume, setMonitorVolume] = useState(0.85);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [synthSpeed, setSynthSpeed] = useState(1);
  const [loopMonitor, setLoopMonitor] = useState(false);
  const [autoTranscribe, setAutoTranscribe] = useState(true);

  // Shared audio transport
  const audioRef = useRef<HTMLAudioElement>(null);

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

  const refresh = useCallback(
    async (selectId?: string) => {
      if (selectId) actions.selectionRequested(selectId);
      actions.refreshStarted();
      const [metaRes, healthRes] = await Promise.all([
        fetchStudioMeta(),
        studioClient.health(),
      ]);
      if (!isErr(metaRes)) {
        actions.serverUrlResolved(metaRes.value.serverUrl);
      }
      if (isErr(healthRes)) {
        actions.healthReceived({ online: false, health: null });
        actions.refreshSettled();
        return;
      }
      actions.healthReceived({ online: true, health: healthRes.value });

      const gen = ++voicesGenRef.current;
      const voicesRes = await studioClient.listStudioVoices({
        all: true,
        metadata: true,
      });
      if (gen === voicesGenRef.current) {
        if (isErr(voicesRes)) {
          actions.voicesFailed(voicesRes.error.message);
        } else {
          actions.voicesLoaded(voicesRes.value.voices);
        }
      }
      actions.refreshSettled();
    },
    [actions],
  );

  useEffect(() => {
    document.documentElement.dataset.chassis = chassisTheme;
    window.localStorage.setItem(THEME_STORAGE_KEY, chassisTheme);
  }, [chassisTheme]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeJobRef = useRef(false);

  const { sseStatus, activeJob, liveElapsedMs, lastJob } = useStudioEvents({
    onServerUrl: (url) => actions.serverUrlResolved(url),
    onHealth: (online, nextHealth) => {
      if (!online && activeJobRef.current) return;
      actions.healthReceived({ online, health: nextHealth });
      actions.refreshSettled();
    },
    onVoices: (list) => {
      voicesGenRef.current++;
      actions.voicesLoaded(list);
    },
    onVoicesError: (message) => {
      voicesGenRef.current++;
      actions.voicesFailed(message);
    },
  });

  activeJobRef.current = activeJob !== null;

  useEffect(() => {
    if (activeJob || lastJob?.phase === "done") {
      actions.jobObserved();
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
      actions.trackLoaded(next);
      const audio = audioRef.current;
      if (!audio) return;
      audio.src = next.url;
      audio.volume = monitorVolume;
      audio.playbackRate = playbackRate;
      audio.loop = loopMonitor;
      void audio.play().catch(() => {
        actions.playingChanged(false);
      });
    },
    [loopMonitor, monitorVolume, playbackRate],
  );

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    if (audio.paused) {
      void audio.play().catch(() => {
        actions.playingChanged(false);
      });
    } else {
      audio.pause();
    }
  }, [track]);

  const handleSeek = useCallback((sec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = sec;
    actions.timeUpdated(sec);
  }, []);

  // The monitor owns ephemeral URLs: revoke one once its track is replaced.
  useEffect(
    () => () => {
      if (track?.ephemeral) URL.revokeObjectURL(track.url);
    },
    [track],
  );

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
                actions.voiceDeleted(deletedId);
              }}
              onPlayTrack={handlePlayTrack}
              onSelect={(id) => actions.voiceSelected(id)}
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
                        actions.takeAdded(take);
                      }}
                      onPlayTrack={handlePlayTrack}
                      onSelectTake={(take) => {
                        actions.takeSelected(take.id);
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
            onEnded={() => actions.playingChanged(false)}
            onLoadedMetadata={(e) =>
              actions.durationLoaded(e.currentTarget.duration || 0)
            }
            onPause={() => actions.playingChanged(false)}
            onPlay={() => actions.playingChanged(true)}
            onTimeUpdate={(e) =>
              actions.timeUpdated(e.currentTarget.currentTime)
            }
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

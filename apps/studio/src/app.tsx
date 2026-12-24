import { isErr } from "@onrails/result";
import { useContainer, useStoreValues } from "@re-reduced/react";
import type { FC } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { type CloneShortcuts, CloneView } from "./components/clone-view.js";
import { DesignView } from "./components/design-view.js";
import {
  Header,
  Sidebar,
  type Theme,
  WORKSPACES,
  type Workspace,
} from "./components/nav.js";
import { Player } from "./components/player.js";
import { SettingsPanel } from "./components/settings-panel.js";
import { ShortcutsDialog } from "./components/shortcuts-dialog.js";
import { SpeakView } from "./components/speak-view.js";
import { TakeList } from "./components/take-list.js";
import { Button, Notice } from "./components/ui.js";
import { VoicePicker } from "./components/voice-picker.js";
import { fetchStudioMeta, saveVoice, studioClient } from "./lib/api.js";
import { mouthAt } from "./lib/audio.js";
import { measureClip, wavName } from "./lib/clip.js";
import { engineProblem } from "./lib/engine-status.js";
import { useStudioEvents } from "./lib/events.js";
import { shortcutFor } from "./lib/shortcuts.js";
import { studioContainer, type Take, type Track } from "./state/studio.js";

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.matches("textarea, select") ||
    (target instanceof HTMLInputElement &&
      !["range", "checkbox"].includes(target.type)));

const isControl = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("button, a[href], input, label, [role='slider']") !== null;

const THEME_KEY = "yappr-studio-theme";
const savedTheme = (): Theme => {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") return saved;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
};

const takeTrack = (take: Take): Track => ({
  id: take.id,
  label: take.voiceName,
  voiceId: take.voiceId,
  text: take.text,
  peaks: take.peaks,
  url: take.url,
  filename: wavName(take.voiceName, "take", take.index),
});

export const App: FC = () => {
  const store = useContainer(studioContainer);
  const { actions } = store;
  const {
    serverUrl,
    health,
    voices,
    selectedVoiceId,
    offline,
    locked,
    loading,
    voicesError,
    takes,
    track,
    isPlaying,
    currentTime,
    duration,
  } = useStoreValues(store);

  const [workspace, setWorkspace] = useState<Workspace>("speak");
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [pickingVoice, setPickingVoice] = useState(false);
  const [panel, setPanel] = useState<"settings" | "takes">("settings");
  const [recording, setRecording] = useState(false);

  const [text, setText] = useState("");
  const [speed, setSpeed] = useState(1);
  const [description, setDescription] = useState(
    "Warm, grounded narrator in their 30s, crisp diction, calm documentary pace",
  );
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState<{
    in: Workspace;
    message: string;
  } | null>(null);

  const [volume, setVolume] = useState(0.85);
  const [rate, setRate] = useState(1);
  const [loop, setLoop] = useState(false);

  const audioRef = useRef<HTMLAudioElement>(null);
  const cloneRef = useRef<CloneShortcuts | null>(null);
  const designRef = useRef(() => {});
  // Bumped by every refresh and voice change; stale list results are dropped.
  const voicesGenRef = useRef(0);

  const refresh = useCallback(
    async (selectId?: string) => {
      if (selectId) actions.selectionRequested(selectId);
      actions.refreshStarted();
      const [meta, healthRes] = await Promise.all([
        fetchStudioMeta(),
        studioClient.health(),
      ]);
      if (!isErr(meta)) {
        if (meta.value.serverUrl === null) {
          actions.lockedOut();
          return;
        }
        actions.serverUrlResolved(meta.value.serverUrl);
      }
      if (isErr(healthRes)) {
        actions.healthReceived({ online: false, health: null });
        actions.refreshSettled();
        return;
      }
      actions.healthReceived({ online: true, health: healthRes.value });

      const gen = ++voicesGenRef.current;
      const list = await studioClient.listStudioVoices({
        all: true,
        metadata: true,
      });
      if (gen === voicesGenRef.current) {
        if (isErr(list)) actions.voicesFailed(list.error.message);
        else actions.voicesLoaded(list.value.voices);
      }
      actions.refreshSettled();
    },
    [actions],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const jobRef = useRef(false);
  const { activeJob, liveElapsedMs, lastJob } = useStudioEvents({
    onServerUrl: (url) => actions.serverUrlResolved(url),
    onHealth: (online, next) => {
      // A busy engine can miss a health check; that is not an outage.
      if (!online && jobRef.current) return;
      actions.healthReceived({ online, health: next });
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
  jobRef.current = activeJob !== null;

  useEffect(() => {
    if (activeJob || lastJob?.phase === "done") actions.jobObserved();
  }, [actions, activeJob, lastJob]);

  const isOffline = offline && !activeJob;
  const problem = engineProblem({
    locked,
    offline: isOffline,
    serverUrl,
    health,
  });
  const ready = !problem && health?.tts === "ready";
  const voice = voices.find((v) => v.voice_id === selectedVoiceId) ?? null;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.playbackRate = rate;
    // Loading a source resets the rate to the default one.
    audio.defaultPlaybackRate = rate;
    audio.loop = loop;
  }, [loop, rate, volume]);

  const play = useCallback(
    (next: Track) => {
      actions.trackLoaded(next);
      const audio = audioRef.current;
      if (!audio) return;
      audio.src = next.url;
      void audio.play().catch(() => actions.playingChanged(false));
    },
    [actions],
  );

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    if (audio.paused)
      void audio.play().catch(() => actions.playingChanged(false));
    else audio.pause();
  };

  // timeupdate fires about four times a second: too coarse to light single words.
  useEffect(() => {
    if (!isPlaying) return;
    let frame = 0;
    const tick = () => {
      if (audioRef.current) actions.timeUpdated(audioRef.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [actions, isPlaying]);

  // The player owns ephemeral URLs: revoke one once its track is replaced.
  useEffect(
    () => () => {
      if (track?.ephemeral) URL.revokeObjectURL(track.url);
    },
    [track],
  );

  const render = async (
    from: Workspace,
    request: () => ReturnType<typeof studioClient.synthesize>,
    details: Pick<Take, "text" | "voiceId" | "voiceName" | "design" | "speed">,
  ) => {
    if (rendering) return;
    setRendering(true);
    setRenderError(null);
    const res = await request();
    if (isErr(res)) {
      setRenderError({ in: from, message: res.error.message });
    } else {
      const blob = new Blob([res.value], { type: "audio/wav" });
      const id = crypto.randomUUID();
      actions.takeAdded({
        ...details,
        ...(await measureClip(blob)),
        id,
        engine: health?.tts_backend ?? "",
        blob,
        url: URL.createObjectURL(blob),
      });
      const take = store.get("takes").find((t) => t.id === id);
      if (take) play(takeTrack(take));
    }
    setRendering(false);
  };

  const speak = () => {
    const words = text.trim();
    if (!ready || !voice || !words) return;
    const used = health?.tts_features?.speed ? speed : 1;
    void render(
      "speak",
      () =>
        studioClient.synthesizeVoice(voice.voice_id, words, {
          // Strict: a voice deleted elsewhere must 404, not speak as the engine default.
          strict: true,
          speed: used === 1 ? undefined : used,
        }),
      {
        text: words,
        voiceId: voice.voice_id,
        voiceName: voice.name,
        speed: used,
      },
    );
  };

  const renderDesign = (line: string) => {
    const design = description.trim();
    void render("design", () => studioClient.synthesize(line, { design }), {
      text: line,
      voiceId: null,
      voiceName: "Unsaved design",
      design,
      speed: 1,
    });
  };

  const saveTake = async (take: Take, name: string) => {
    const res = await saveVoice({
      name,
      audio: take.blob,
      transcript: take.text,
      design: take.design,
    });
    if (isErr(res)) return res.error.message;
    actions.takeSaved({
      id: take.id,
      voiceId: res.value.voice_id,
      voiceName: name,
    });
    void refresh(res.value.voice_id);
  };

  const removeTake = (take: Take) => {
    if (track?.id === take.id) {
      audioRef.current?.removeAttribute("src");
      // Unloads the clip, so no late media event brings its position back.
      audioRef.current?.load();
    }
    actions.takeRemoved(take.id);
    URL.revokeObjectURL(take.url);
  };

  const stepTake = (step: 1 | -1) => {
    const at = takes.findIndex((t) => t.id === track?.id);
    const next = takes[at < 0 ? 0 : at + step];
    if (next) play(takeTrack(next));
  };

  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e) => {
    if (showShortcuts || pickingVoice || e.defaultPrevented) return;
    const shortcut = shortcutFor({
      key: e.key,
      command: e.metaKey || e.ctrlKey,
      alt: e.altKey,
      typing: isTyping(e.target),
      onControl: isControl(e.target),
    });
    if (!shortcut) return;
    if (shortcut.do === "record" && workspace !== "clone") return;
    e.preventDefault();
    switch (shortcut.do) {
      case "workspace":
        setWorkspace(shortcut.to);
        break;
      case "main":
        if (workspace === "speak") speak();
        else if (workspace === "clone") cloneRef.current?.save();
        else designRef.current();
        break;
      case "play":
        togglePlay();
        break;
      case "take":
        stepTake(shortcut.step);
        break;
      case "record":
        cloneRef.current?.toggleRecord();
        break;
      case "filter":
        setPickingVoice(true);
        break;
      case "help":
        setShowShortcuts(true);
        break;
      case "escape":
        if (isTyping(e.target)) (e.target as HTMLElement).blur();
        else if (workspace === "clone") cloneRef.current?.cancelRecord();
        break;
    }
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const errorIn = (id: Workspace) =>
    renderError?.in === id ? renderError.message : null;
  const engine = health?.tts_backend ?? null;
  const canClone = Boolean(health?.tts_features?.cloning);
  const progress = duration > 0 ? currentTime / duration : 0;
  const mouth =
    isPlaying && track ? mouthAt(track.peaks, progress, duration) : null;
  // Only text to speech has settings.
  const shownPanel = workspace === "speak" ? panel : "takes";

  return (
    <div className="flex h-dvh">
      <Sidebar
        active={workspace}
        onSelect={setWorkspace}
        recording={recording}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header
          active={workspace}
          health={health}
          job={activeJob}
          jobMs={liveElapsedMs}
          loading={loading}
          onRefresh={() => void refresh()}
          onShowShortcuts={() => setShowShortcuts(true)}
          onToggleTheme={() => {
            const next = theme === "dark" ? "light" : "dark";
            localStorage.setItem(THEME_KEY, next);
            setTheme(next);
          }}
          ready={ready}
          theme={theme}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden">
          <main className="flex min-w-0 flex-1 flex-col px-4 md:px-8 xl:overflow-y-auto">
            <div className="mx-auto w-full max-w-[52rem] pt-6 empty:hidden">
              {problem ? (
                <Notice detail={problem.detail} title={problem.title}>
                  <Button onClick={() => void refresh()} type="button">
                    Try again
                  </Button>
                </Notice>
              ) : (
                voicesError && (
                  <Notice detail={voicesError} title="The voices did not load">
                    <Button onClick={() => void refresh()} type="button">
                      Try again
                    </Button>
                  </Notice>
                )
              )}
            </div>
            {/* All three stay mounted, so a switch never loses a recording or a draft. */}
            {WORKSPACES.map((id) => (
              <div
                className="flex-1 data-padded:py-6 md:data-padded:py-12"
                data-padded={id !== "speak" || undefined}
                hidden={workspace !== id}
                key={id}
              >
                {id === "speak" && (
                  <SpeakView
                    error={errorIn("speak")}
                    onPickVoice={() => setPickingVoice(true)}
                    onSpeak={speak}
                    onText={setText}
                    mouth={mouth}
                    progress={progress}
                    ready={ready}
                    speaking={rendering}
                    text={text}
                    track={track}
                    voice={voice}
                  />
                )}
                {id === "clone" && (
                  <CloneView
                    canClone={canClone}
                    engine={engine}
                    offline={isOffline}
                    onPlay={play}
                    onRecording={setRecording}
                    onVoiceSaved={(voiceId) => void refresh(voiceId)}
                    shortcutsRef={cloneRef}
                    sttReady={health?.stt === "ready"}
                  />
                )}
                {id === "design" && (
                  <DesignView
                    actionRef={designRef}
                    canDesign={Boolean(health?.tts_features?.design)}
                    description={description}
                    engine={engine ?? "This engine"}
                    error={errorIn("design")}
                    onDescription={setDescription}
                    onRender={renderDesign}
                    ready={ready}
                    rendering={rendering}
                  />
                )}
              </div>
            ))}
          </main>
          <aside
            aria-label="Settings and takes"
            className="flex shrink-0 flex-col border-line max-xl:border-t xl:w-96 xl:border-l"
          >
            <div className="mx-4 flex gap-4 border-b border-line">
              {(["settings", "takes"] as const).map((id) => (
                <button
                  aria-pressed={shownPanel === id}
                  className="-mb-px h-11 border-b border-transparent text-sm font-medium text-muted transition-colors duration-150 hover:text-ink aria-pressed:border-ink aria-pressed:text-ink"
                  hidden={id === "settings" && workspace !== "speak"}
                  key={id}
                  onClick={() => setPanel(id)}
                  type="button"
                >
                  {id === "settings" ? "Settings" : "Takes"}
                  {id === "takes" && takes.length > 0 && (
                    <span className="ml-1.5 text-muted tabular-nums">
                      {takes.length}
                    </span>
                  )}
                </button>
              ))}
            </div>
            {shownPanel === "settings" ? (
              <SettingsPanel
                health={health}
                onPickVoice={() => setPickingVoice(true)}
                onSpeed={setSpeed}
                speed={speed}
                voice={voice}
              />
            ) : (
              <TakeList
                canSave={canClone && ready}
                onPlay={(take) => play(takeTrack(take))}
                onRemove={removeTake}
                onReuse={(take) => {
                  setText(take.text);
                  setWorkspace("speak");
                }}
                onSave={saveTake}
                playingId={track?.id ?? null}
                progress={progress}
                takes={takes}
              />
            )}
          </aside>
        </div>
        {track && (
          <Player
            duration={duration}
            loop={loop}
            onLoop={() => setLoop((v) => !v)}
            onRate={setRate}
            onSeek={(sec) => {
              if (audioRef.current) audioRef.current.currentTime = sec;
              actions.timeUpdated(sec);
            }}
            onToggle={togglePlay}
            onVolume={setVolume}
            mouth={mouth}
            playing={isPlaying}
            rate={rate}
            time={currentTime}
            track={track}
            voiceName={
              voices.find((v) => v.voice_id === track.voiceId)?.name ?? null
            }
            volume={volume}
          />
        )}
      </div>
      <audio
        onEnded={() => actions.playingChanged(false)}
        onLoadedMetadata={(e) =>
          actions.durationLoaded(e.currentTarget.duration || 0)
        }
        onPause={() => actions.playingChanged(false)}
        onPlay={() => actions.playingChanged(true)}
        // Animation frames stop in a background tab; this event does not.
        onTimeUpdate={(e) => actions.timeUpdated(e.currentTarget.currentTime)}
        ref={audioRef}
      />
      {pickingVoice && (
        <VoicePicker
          available={ready && !voicesError}
          loading={loading}
          onClose={() => setPickingVoice(false)}
          onDeleted={(id) => {
            voicesGenRef.current++;
            actions.voiceDeleted(id);
          }}
          onPlay={play}
          onSelect={(id) => actions.voiceSelected(id)}
          selectedId={selectedVoiceId}
          voices={voices}
        />
      )}
      {showShortcuts && (
        <ShortcutsDialog onClose={() => setShowShortcuts(false)} />
      )}
    </div>
  );
};

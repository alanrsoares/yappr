import { isErr, type ResultAsync } from "@onrails/result";
import { useContainer, useStoreValues } from "@re-reduced/react";
import { type SpeechError, STREAM_SAMPLE_RATE } from "@yappr/sdk/speech";
import type { FC } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { saveVoice, studioClient } from "./lib/api.js";
import { mouthAt } from "./lib/audio.js";
import { measureClip, wavName } from "./lib/clip.js";
import { type EngineLink, openEngineLink } from "./lib/engine-link.js";
import { engineProblem } from "./lib/engine-status.js";
import {
  type Part,
  paragraphsOf,
  type Spoken,
  speakScript,
  spokenIn,
} from "./lib/script.js";
import { shortcutFor } from "./lib/shortcuts.js";
import { loadTakes, saveTakes, takeChanges } from "./lib/take-store.js";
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

const SCRIPT_KEY = "yappr-studio-script";

const takeTrack = (take: Take): Track => ({
  id: take.id,
  label: take.voiceName,
  voiceId: take.voiceId,
  text: take.text,
  starts: take.starts,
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
    jobs,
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

  const [text, setText] = useState(
    () => localStorage.getItem(SCRIPT_KEY) ?? "",
  );
  const [speed, setSpeed] = useState(1);
  const [description, setDescription] = useState(
    "Warm, grounded narrator in their 30s, crisp diction, calm documentary pace",
  );
  const [rendering, setRendering] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  /** Paragraphs from a script that failed halfway, for the voice in `by`. */
  const [unfinished, setUnfinished] = useState<{
    by: string;
    spoken: Spoken;
  } | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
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
  const linkRef = useRef<EngineLink | null>(null);

  const refresh = () => void linkRef.current?.refresh();

  useEffect(() => {
    const link = openEngineLink(actions);
    linkRef.current = link;
    return () => link.close();
  }, [actions]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => localStorage.setItem(SCRIPT_KEY, text), [text]);

  // The takes that the browser holds; null until they are loaded.
  const keptRef = useRef<readonly Take[] | null>(null);
  useEffect(() => {
    void loadTakes().then((saved) => {
      if (isErr(saved)) return setStoreError(saved.error.message);
      keptRef.current ??= saved.value;
      actions.takesRestored(saved.value);
    });
  }, [actions]);
  useEffect(() => {
    if (!keptRef.current) return;
    const changes = takeChanges(keptRef.current, takes);
    if (changes.put.length + changes.remove.length === 0) return;
    void saveTakes(changes).then((saved) => {
      // After a failure the next change tries these again.
      if (!isErr(saved)) keptRef.current = takes;
      setStoreError(isErr(saved) ? saved.error.message : null);
    });
  }, [takes]);

  const job = jobs[0] ?? null;
  // A busy engine can miss a health check; that is not an outage.
  const isOffline = offline && !job;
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
    request: () => ResultAsync<{ blob: Blob; parts?: Part[] }, SpeechError>,
    details: Pick<Take, "text" | "voiceId" | "voiceName" | "design" | "speed">,
  ) => {
    if (rendering) return;
    setRendering(true);
    setRenderError(null);
    setStep(null);
    const res = await request();
    if (isErr(res)) {
      setRenderError({ in: from, message: res.error.message });
    } else {
      const { blob } = res.value;
      const id = crypto.randomUUID();
      actions.takeAdded({
        ...details,
        ...res.value,
        ...(await measureClip(blob)),
        id,
        engine: health?.tts_backend ?? "",
        url: URL.createObjectURL(blob),
      });
      const take = store.get("takes").find((t) => t.id === id);
      if (take) {
        play(takeTrack(take));
        if (health?.stt === "ready") void timeWords(take);
      }
    }
    setRendering(false);
  };

  /** Ask when each word is spoken. On an error the caption keeps its estimate. */
  const timeWords = async ({ id, blob, text }: Take) => {
    const heard = await studioClient.alignText(blob, text);
    if (isErr(heard)) return;
    actions.takeTimed({ id, starts: heard.value.words.map((w) => w.start) });
  };

  const usedSpeed = health?.tts_features?.speed ? speed : 1;
  const spokenBy = JSON.stringify([
    health?.tts_backend,
    voice?.voice_id,
    usedSpeed,
  ]);
  const script = useMemo(() => {
    const words = text.trim();
    const paragraphs = paragraphsOf(words);
    // shortcut: a voice saved again under its old id, or a changed engine setting, still
    // counts as the same voice; compare a fingerprint of them if the server reports one.
    const spoken = new Map([
      ...spokenIn(
        words,
        takes.filter(
          (t) =>
            t.parts &&
            JSON.stringify([t.engine, t.voiceId, t.speed]) === spokenBy,
        ),
      ),
      ...(unfinished?.by === spokenBy ? unfinished.spoken : []),
    ]);
    const reused = paragraphs.filter((p) => spoken.has(p)).length;
    return { words, paragraphs, spoken, reused };
  }, [spokenBy, takes, text, unfinished]);

  const speak = () => {
    const { words, paragraphs, spoken } = script;
    if (rendering || !ready || !voice || !words) return;
    void render(
      "speak",
      () =>
        speakScript(
          paragraphs,
          spoken,
          (paragraph) => {
            if (paragraphs.length > 1) {
              const at = paragraphs.indexOf(paragraph) + 1;
              setStep(`Paragraph ${at} of ${paragraphs.length}…`);
            }
            return studioClient.synthesizeVoice(voice.voice_id, paragraph, {
              // Strict: a voice deleted elsewhere must 404, not speak as the engine default.
              strict: true,
              speed: usedSpeed === 1 ? undefined : usedSpeed,
              outputFormat: `pcm_${STREAM_SAMPLE_RATE}`,
            });
          },
          (all) => setUnfinished({ by: spokenBy, spoken: all }),
        ).map((take) => {
          setUnfinished(null);
          return take;
        }),
      {
        text: words,
        voiceId: voice.voice_id,
        voiceName: voice.name,
        speed: usedSpeed,
      },
    );
  };

  const renderDesign = (line: string) => {
    const design = description.trim();
    void render(
      "design",
      () =>
        studioClient.synthesize(line, { design }).map((wav) => ({
          blob: new Blob([wav], { type: "audio/wav" }),
        })),
      {
        text: line,
        voiceId: null,
        voiceName: "Unsaved design",
        design,
        speed: 1,
      },
    );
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
    actions.selectionRequested(res.value.voice_id);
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
          job={job}
          loading={loading}
          onRefresh={refresh}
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
                  <Button onClick={refresh} type="button">
                    Try again
                  </Button>
                </Notice>
              ) : (
                voicesError && (
                  <Notice detail={voicesError} title="The voices did not load">
                    <Button onClick={refresh} type="button">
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
                    duration={duration}
                    mouth={mouth}
                    paragraphs={script.paragraphs.length}
                    ready={ready}
                    reused={script.reused}
                    speaking={rendering}
                    step={step}
                    text={text}
                    time={currentTime}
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
                    onVoiceSaved={(id) => actions.selectionRequested(id)}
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
                storeError={storeError}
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
          onDeleted={(id) => actions.voiceDeleted(id)}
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

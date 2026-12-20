import { isErr } from "@onrails/result";
import {
  ArrowCounterClockwiseIcon,
  CheckCircleIcon,
  PlayIcon,
  SnowflakeIcon,
  SparkleIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import tw from "@styled-cva/react";
import type { FC } from "react";
import { useCallback, useEffect, useId, useState } from "react";
import { studioClient } from "../lib/api.js";
import { decodeAudioBlob, formatTimecode } from "../lib/audio.js";
import type { PlaybackTrack } from "./playback-bar.js";
import {
  BoxedSubLabel,
  DeckPanel,
  GuardrailBanner,
  HardwareButton,
  LedDot,
  OledScreen,
  SilkscreenLabel,
  StudioInput,
  StudioTextarea,
} from "./tui-frame.js";

export interface DesignTake {
  id: string;
  index: number;
  timestamp: string;
  design: string;
  text: string;
  duration: number;
  blob: Blob;
  blobUrl: string;
}

const TraitChip = tw.button(
  [
    "inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border",
    "px-2 py-1 font-mono text-[10px] transition-all",
  ],
  {
    variants: {
      $active: {
        true: [
          "border-sky-400/60 bg-sky-950/45 text-sky-200",
          "shadow-[inset_0_1px_0_rgba(125,211,252,0.2)]",
          "group-data-[chassis=kpv]/chassis:border-sky-500",
          "group-data-[chassis=kpv]/chassis:bg-sky-50",
          "group-data-[chassis=kpv]/chassis:text-sky-900",
          "group-data-[chassis=kpv]/chassis:shadow-none",
        ],
        false: [
          "border-black/80 bg-linear-to-b from-[#23272e] to-[#17191e]",
          "text-zinc-300",
          "shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_1px_2px_rgba(0,0,0,0.6)]",
          "hover:border-zinc-600 hover:text-zinc-100",
          "group-data-[chassis=kpv]/chassis:border-zinc-300",
          "group-data-[chassis=kpv]/chassis:from-white",
          "group-data-[chassis=kpv]/chassis:to-zinc-100",
          "group-data-[chassis=kpv]/chassis:text-zinc-700",
          "group-data-[chassis=kpv]/chassis:shadow-[0_1px_2px_rgba(15,23,42,0.08)]",
          "group-data-[chassis=kpv]/chassis:hover:border-zinc-400",
          "group-data-[chassis=kpv]/chassis:hover:text-zinc-950",
        ],
      },
    },
  },
);

const TakeCard = tw(OledScreen)(
  "flex flex-col gap-2 border-zinc-800/90 p-2.5 transition-colors",
  { variants: { $active: "border-sky-400/60" } },
);
interface DesignViewProps {
  canDesign: boolean;
  canClone: boolean;
  offline: boolean;
  engineName: string;
  synthSpeed: number;
  liveElapsedMs?: number;
  takes: readonly DesignTake[];
  activeTakeId: string | null;
  onAddTake: (take: DesignTake) => void;
  onSelectTake: (take: DesignTake) => void;
  onVoiceFrozen: (voiceId: string, name: string) => void;
  onPlayTrack: (track: PlaybackTrack) => void;
  registerShortcuts: (handlers: { primaryAction: () => void }) => void;
}

const DEFAULT_SCRIPT =
  "Welcome back to the late-night studio. Every word carries warmth, clarity, and an unhurried rhythm.";

const TRAIT_CHIPS = [
  "warm baritone",
  "crisp female narrator",
  "unhurried documentary pace",
  "slightly raspy",
  "bright and upbeat",
  "close-mic studio intimacy",
  "calm British accent",
  "deep resonant bass",
] as const;

export const DesignView: FC<DesignViewProps> = ({
  canDesign,
  canClone,
  offline,
  engineName,
  synthSpeed,
  liveElapsedMs = 0,
  takes,
  activeTakeId,
  onAddTake,
  onSelectTake,
  onVoiceFrozen,
  onPlayTrack,
  registerShortcuts,
}) => {
  const promptId = useId();
  const scriptId = useId();

  const [prompt, setPrompt] = useState(
    "Warm, grounded narrator in their 30s, crisp diction, calm documentary pace",
  );
  const [script, setScript] = useState(DEFAULT_SCRIPT);
  const [generating, setGenerating] = useState(false);
  const [freezingId, setFreezingId] = useState<string | null>(null);
  const [freezeName, setFreezeName] = useState("");
  const [savingFreeze, setSavingFreeze] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasTrait = (chip: string) =>
    prompt.toLowerCase().includes(chip.toLowerCase());

  const toggleTrait = (chip: string) => {
    setPrompt((prev) => {
      const trimmed = prev.trim();
      const escaped = chip.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = new RegExp(`(?:,\\s*)?\\b${escaped}\\b`, "i");
      if (pattern.test(trimmed)) {
        return trimmed
          .replace(pattern, "")
          .replace(/^,\s*/, "")
          .replace(/,\s*,/g, ",")
          .trim();
      }
      if (!trimmed) return chip;
      return `${trimmed.replace(/,\s*$/, "")}, ${chip}`;
    });
  };

  const handleGenerate = useCallback(async () => {
    if (!canDesign || offline || generating) return;
    const cleanPrompt = prompt.trim();
    const cleanScript = script.trim();
    if (!cleanPrompt || !cleanScript) {
      setError("Both a voice description and sample script are required.");
      return;
    }
    setError(null);
    setNotice(null);
    setGenerating(true);
    const res = await studioClient.synthesize(cleanScript, {
      design: cleanPrompt,
      speed: synthSpeed !== 1 ? synthSpeed : undefined,
    });
    if (isErr(res)) {
      setGenerating(false);
      setError(res.error.message);
      return;
    }
    const blob = new Blob([res.value], { type: "audio/wav" });
    const decoded = await decodeAudioBlob(blob);
    const duration = isErr(decoded) ? 0 : decoded.value.duration;
    const index = takes.length + 1;
    const blobUrl = URL.createObjectURL(blob);
    const take: DesignTake = {
      id: `take-${Date.now()}-${index}`,
      index,
      timestamp: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
      design: cleanPrompt,
      text: cleanScript,
      duration,
      blob,
      blobUrl,
    };
    onAddTake(take);
    onPlayTrack({
      id: take.id,
      label: `Take #${String(index).padStart(2, "0")} — ${cleanPrompt.slice(0, 40)}`,
      badge: `TAKE #${String(index).padStart(2, "0")}`,
      url: blobUrl,
      filename: `design-take-${String(index).padStart(2, "0")}.wav`,
    });
    // Cleared only after the take is added so the next take gets a new index.
    setGenerating(false);
  }, [
    canDesign,
    generating,
    offline,
    onAddTake,
    onPlayTrack,
    prompt,
    script,
    synthSpeed,
    takes.length,
  ]);

  useEffect(() => {
    registerShortcuts({
      primaryAction: () => void handleGenerate(),
    });
  }, [handleGenerate, registerShortcuts]);

  const handleFreeze = async (take: DesignTake) => {
    const cleanName = freezeName.trim();
    if (!cleanName || savingFreeze) return;
    setError(null);
    setSavingFreeze(true);
    const res = await studioClient.addVoice({
      name: cleanName,
      audio: take.blob,
      transcript: take.text,
      design: take.design,
    });
    setSavingFreeze(false);
    if (isErr(res)) {
      setError(res.error.message);
      return;
    }
    setFreezingId(null);
    setFreezeName("");
    setNotice(
      `Frozen Take #${String(take.index).padStart(2, "0")} as "${cleanName}" (${res.value.voice_id})`,
    );
    onVoiceFrozen(res.value.voice_id, cleanName);
  };

  return (
    <div className="flex flex-col gap-3.5">
      {!offline && !canDesign && (
        <GuardrailBanner $tone="amber">
          <WarningIcon className="mt-0.5 shrink-0" size={16} weight="bold" />
          <div>
            Active engine <strong>{engineName}</strong> does not support Voice
            Design. Switch to <strong>breeze</strong> or{" "}
            <strong>qwen3-tts</strong> (VoiceDesign) to synthesize voices from
            text descriptions.
          </div>
        </GuardrailBanner>
      )}

      {/* Voice Description & Script Deck */}
      <DeckPanel>
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2" htmlFor={promptId}>
            <BoxedSubLabel>01</BoxedSubLabel>
            <SilkscreenLabel>DESCRIBE VOICE CHARACTER</SilkscreenLabel>
          </label>
          <span className="font-mono text-[10px] text-zinc-500">
            {prompt.length} / 500
          </span>
        </div>

        <StudioTextarea
          id={promptId}
          maxLength={500}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe timbre, age, pacing, accent, delivery…"
          rows={3}
          value={prompt}
        />

        {/* Tactile Hardware Trait Preset Keys */}
        <div className="flex flex-wrap gap-1.5">
          {TRAIT_CHIPS.map((chip) => {
            const active = hasTrait(chip);
            return (
              <TraitChip
                $active={active}
                aria-pressed={active}
                key={chip}
                onClick={() => toggleTrait(chip)}
                type="button"
              >
                <LedDot $color={active ? "cyan" : "off"} className="size-1.5" />
                <span>{chip}</span>
              </TraitChip>
            );
          })}
        </div>

        <div className="flex flex-col gap-1.5 pt-1">
          <label htmlFor={scriptId}>
            <SilkscreenLabel>AUDITION SCRIPT</SilkscreenLabel>
          </label>
          <StudioTextarea
            id={scriptId}
            onChange={(e) => setScript(e.target.value)}
            placeholder="Sentence the designed voice will speak…"
            rows={2}
            value={script}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="font-mono text-[10.5px] text-zinc-500">
            Each take is kept in session memory so you can A/B compare and
            freeze the winner.
          </span>
          <HardwareButton
            $glow="cyan"
            $size="md"
            disabled={
              !canDesign ||
              offline ||
              generating ||
              !prompt.trim() ||
              !script.trim()
            }
            onClick={() => void handleGenerate()}
            type="button"
          >
            <SparkleIcon size={15} weight="fill" />
            {generating
              ? `GENERATING… ${(liveElapsedMs / 1000).toFixed(1)}s`
              : "GENERATE TAKE [⌘⏎]"}
          </HardwareButton>
        </div>

        {notice && (
          <div className="flex items-center gap-2 font-mono text-xs text-emerald-400">
            <CheckCircleIcon size={15} weight="fill" />
            <span>{notice}</span>
          </div>
        )}
        {error && <p className="font-mono text-xs text-rose-400">{error}</p>}
      </DeckPanel>

      {/* A/B Session History Strip */}
      <DeckPanel>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BoxedSubLabel>02</BoxedSubLabel>
            <SilkscreenLabel>A/B SESSION TAKES</SilkscreenLabel>
          </div>
          <BoxedSubLabel>{takes.length} IN SESSION</BoxedSubLabel>
        </div>

        {takes.length === 0 ? (
          <OledScreen className="oled-scanlines relative flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-15"
              style={{
                backgroundImage:
                  "linear-gradient(to right, rgba(56,189,248,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(56,189,248,0.18) 1px, transparent 1px)",
                backgroundSize: "32px 28px",
              }}
            />
            <span className="relative z-10 rounded-[2px] border border-zinc-800 bg-[#06080a]/90 px-2.5 py-1 text-[10px] font-semibold tracking-[0.12em] text-zinc-500 uppercase">
              TAKE BANK STANDBY · 00 TAKES
            </span>
            <span className="relative z-10 text-[10.5px] text-zinc-600">
              Generate your first voice take above to start A/B auditioning.
            </span>
          </OledScreen>
        ) : (
          <div className="flex flex-col gap-2">
            {takes.map((take) => {
              const active = take.id === activeTakeId;
              const isFreezing = freezingId === take.id;
              return (
                <TakeCard $active={active} key={take.id}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <LedDot $color={active ? "cyan" : "off"} />
                      <span className="font-mono text-xs font-bold text-sky-300">
                        TAKE #{String(take.index).padStart(2, "0")}
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        {take.timestamp}
                      </span>
                      <span className="text-[10px] text-emerald-300">
                        {formatTimecode(take.duration)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <HardwareButton
                        $glow={active ? "cyan" : "dark"}
                        $size="xs"
                        onClick={() => onSelectTake(take)}
                        type="button"
                      >
                        <PlayIcon size={11} weight="fill" />
                        PLAY
                      </HardwareButton>
                      <HardwareButton
                        $glow="dark"
                        $size="xs"
                        onClick={() => {
                          setPrompt(take.design);
                          setScript(take.text);
                        }}
                        title="Restore this take's prompt and script"
                        type="button"
                      >
                        <ArrowCounterClockwiseIcon size={11} weight="bold" />
                        LOAD PROMPT
                      </HardwareButton>
                      <HardwareButton
                        $glow="amber"
                        $size="xs"
                        disabled={!canClone || offline}
                        onClick={() => {
                          setFreezingId(isFreezing ? null : take.id);
                          setFreezeName(
                            `Designed ${String(take.index).padStart(2, "0")}`,
                          );
                        }}
                        title={
                          canClone
                            ? "Lock this voice into your Voice Bank"
                            : "Saving frozen voices requires a cloning-capable engine"
                        }
                        type="button"
                      >
                        <SnowflakeIcon size={11} weight="bold" />
                        FREEZE AS VOICE
                      </HardwareButton>
                    </div>
                  </div>

                  <p className="line-clamp-2 font-mono text-[11px] text-zinc-300">
                    &ldquo;{take.design}&rdquo;
                  </p>

                  {isFreezing && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-2">
                      <StudioInput
                        aria-label="Voice name for Voice Bank"
                        className="max-w-[260px]"
                        onChange={(e) => setFreezeName(e.target.value)}
                        placeholder="Voice name for Voice Bank…"
                        value={freezeName}
                      />
                      <HardwareButton
                        $glow="green"
                        $size="xs"
                        disabled={!freezeName.trim() || savingFreeze}
                        onClick={() => void handleFreeze(take)}
                        type="button"
                      >
                        {savingFreeze ? "SAVING…" : "LOCK TO BANK"}
                      </HardwareButton>
                      <HardwareButton
                        $glow="dark"
                        $size="xs"
                        onClick={() => setFreezingId(null)}
                        type="button"
                      >
                        CANCEL
                      </HardwareButton>
                    </div>
                  )}
                </TakeCard>
              );
            })}
          </div>
        )}
      </DeckPanel>
    </div>
  );
};

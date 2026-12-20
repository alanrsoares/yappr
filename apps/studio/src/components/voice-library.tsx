import { isErr } from "@onrails/result";
import {
  CheckIcon,
  CopyIcon,
  PlayIcon,
  SpeakerHighIcon,
  TrashIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import tw from "@styled-cva/react";
import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import type { FC } from "react";
import { useId, useState } from "react";
import { studioClient } from "../lib/api.js";
import type { PlaybackTrack } from "./playback-bar.js";
import {
  BoxedSubLabel,
  DeckPanel,
  HardwareButton,
  LedDot,
  OledScreen,
  SilkscreenDivider,
  SilkscreenLabel,
  StudioInput,
} from "./tui-frame.js";

const VOICE_ROW = [
  "flex w-full cursor-pointer items-center gap-2 rounded-[3px] px-2 py-1.5",
  "text-left font-mono text-xs transition-colors",
];

const SavedVoiceRow = tw.button([...VOICE_ROW, "justify-between"], {
  variants: {
    $active: {
      true: [
        "bg-emerald-500/12 text-zinc-50 ring-1 ring-emerald-400/45",
        "group-data-[chassis=kpv]/chassis:bg-sky-50",
        "group-data-[chassis=kpv]/chassis:text-zinc-950",
        "group-data-[chassis=kpv]/chassis:ring-sky-400/60",
      ],
      false: [
        "text-zinc-300 hover:bg-zinc-900/90 hover:text-zinc-100",
        "group-data-[chassis=kpv]/chassis:text-zinc-700",
        "group-data-[chassis=kpv]/chassis:hover:bg-zinc-200/70",
        "group-data-[chassis=kpv]/chassis:hover:text-zinc-950",
      ],
    },
  },
});

const EngineVoiceRow = tw.button(VOICE_ROW, {
  variants: {
    $active: {
      true: [
        "bg-zinc-800 text-zinc-50 ring-1 ring-zinc-600",
        "group-data-[chassis=kpv]/chassis:bg-zinc-200/80",
        "group-data-[chassis=kpv]/chassis:text-zinc-950",
        "group-data-[chassis=kpv]/chassis:ring-zinc-400",
      ],
      false: [
        "text-zinc-400 hover:bg-zinc-900/90 hover:text-zinc-200",
        "group-data-[chassis=kpv]/chassis:text-zinc-600",
        "group-data-[chassis=kpv]/chassis:hover:bg-zinc-200/60",
        "group-data-[chassis=kpv]/chassis:hover:text-zinc-950",
      ],
    },
  },
});

const OriginBadge = tw.span(
  "shrink-0 rounded-[2px] border px-1 py-px text-[9px] font-bold",
  {
    variants: {
      $origin: {
        designed: [
          "border-sky-500/50 bg-sky-950/50 text-sky-300",
          "group-data-[chassis=kpv]/chassis:border-sky-400",
          "group-data-[chassis=kpv]/chassis:bg-sky-50",
          "group-data-[chassis=kpv]/chassis:text-sky-700",
        ],
        cloned: [
          "border-emerald-500/50 bg-emerald-950/50 text-emerald-300",
          "group-data-[chassis=kpv]/chassis:border-emerald-500/60",
          "group-data-[chassis=kpv]/chassis:bg-emerald-50",
          "group-data-[chassis=kpv]/chassis:text-emerald-700",
        ],
      },
    },
  },
);
interface VoiceLibraryProps {
  voices: readonly ElevenLabsVoice[];
  selectedId: string | null;
  onSelect: (voiceId: string) => void;
  onDeleted: (voiceId: string) => void;
  onPlayTrack: (track: PlaybackTrack) => void;
  canClone: boolean;
  offline: boolean;
}

const DEFAULT_TEST_PHRASE =
  "The quick brown fox jumps over the lazy dog in a warm studio room.";

export const VoiceLibrary: FC<VoiceLibraryProps> = ({
  voices,
  selectedId,
  onSelect,
  onDeleted,
  onPlayTrack,
  canClone,
  offline,
}) => {
  const testPhraseId = useId();
  const [testPhrase, setTestPhrase] = useState(DEFAULT_TEST_PHRASE);
  const [busyAction, setBusyAction] = useState<
    "ref" | "test" | "delete" | null
  >(null);
  // Bound to the voice it was opened for, so a selection change cannot retarget it.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const savedVoices = voices.filter((v) => v.source === "cloned");
  const engineVoices = voices.filter((v) => v.source === "engine");
  const selected = voices.find((v) => v.voice_id === selectedId) ?? null;

  const handleSelect = (id: string) => {
    setConfirmDeleteId(null);
    setError(null);
    onSelect(id);
  };

  const handlePlayRef = async () => {
    if (selected?.source !== "cloned") return;
    setError(null);
    setBusyAction("ref");
    const res = await studioClient.voiceSample(selected.voice_id);
    setBusyAction(null);
    if (isErr(res)) {
      setError(res.error.message);
      return;
    }
    const blob = new Blob([res.value], { type: "audio/wav" });
    onPlayTrack({
      id: `ref-${selected.voice_id}-${Date.now()}`,
      label: `${selected.name} (reference)`,
      badge: "REF",
      url: URL.createObjectURL(blob),
      ephemeral: true,
      filename: `${selected.name.toLowerCase().replace(/\s+/g, "-")}-ref.wav`,
    });
  };

  const handleTestSpeak = async () => {
    if (!selected || !testPhrase.trim()) return;
    setError(null);
    setBusyAction("test");
    const res = await studioClient.synthesizeVoice(
      selected.voice_id,
      testPhrase.trim(),
      // Strict: a voice deleted elsewhere must 404, not speak as the engine default.
      { strict: true },
    );
    setBusyAction(null);
    if (isErr(res)) {
      setError(res.error.message);
      return;
    }
    const blob = new Blob([res.value], { type: "audio/wav" });
    onPlayTrack({
      id: `test-${selected.voice_id}-${Date.now()}`,
      label: `${selected.name} — "${testPhrase.trim().slice(0, 36)}"`,
      badge: "TEST",
      url: URL.createObjectURL(blob),
      ephemeral: true,
      filename: `${selected.name.toLowerCase().replace(/\s+/g, "-")}-test.wav`,
    });
  };

  const handleCopyId = async () => {
    if (!selected) return;
    await navigator.clipboard.writeText(selected.voice_id);
    setCopiedId(selected.voice_id);
    setTimeout(() => {
      setCopiedId((curr) => (curr === selected.voice_id ? null : curr));
    }, 1500);
  };

  const handleDelete = async () => {
    const id = confirmDeleteId;
    if (!id || id !== selected?.voice_id) return;
    setError(null);
    setBusyAction("delete");
    const res = await studioClient.deleteVoice(id);
    setBusyAction(null);
    if (isErr(res)) {
      setError(res.error.message);
      return;
    }
    setConfirmDeleteId(null);
    onDeleted(id);
  };

  return (
    <aside className="flex w-full shrink-0 flex-col gap-3 border-b border-black/70 bg-linear-to-b from-[#31343a] via-[#272a2f] to-[#1f2227] p-3.5 shadow-[inset_-1px_0_0_rgba(255,255,255,0.05)] transition-colors duration-300 group-data-[chassis=kpv]/chassis:border-zinc-300/90 group-data-[chassis=kpv]/chassis:from-[#f3f5f7] group-data-[chassis=kpv]/chassis:via-[#e7eaee] group-data-[chassis=kpv]/chassis:to-[#dadde2] group-data-[chassis=kpv]/chassis:shadow-[inset_-1px_0_0_rgba(255,255,255,0.7)] lg:w-[316px] lg:border-r lg:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <SilkscreenDivider className="flex-1">VOICE BANK</SilkscreenDivider>
        <BoxedSubLabel>{voices.length} TOTAL</BoxedSubLabel>
      </div>

      {/* Scrollable voice list */}
      <OledScreen className="oled-scroll flex max-h-[360px] flex-1 flex-col divide-y divide-zinc-900/90 overflow-y-auto group-data-[chassis=kpv]/chassis:divide-zinc-200 group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-[#f8f9fb] group-data-[chassis=kpv]/chassis:text-zinc-800 group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_4px_rgba(15,23,42,0.08),0_1px_0_rgba(255,255,255,0.9)] lg:max-h-none">
        {/* Saved Voices */}
        <div className="flex flex-1 flex-col p-2.5">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-[9.5px] font-semibold tracking-[0.12em] text-zinc-400 uppercase group-data-[chassis=kpv]/chassis:text-zinc-500">
              SAVED ({savedVoices.length})
            </span>
            {!canClone && savedVoices.length > 0 && (
              <span className="text-[9px] text-amber-400/90 group-data-[chassis=kpv]/chassis:text-amber-700">
                READ-ONLY
              </span>
            )}
          </div>
          {savedVoices.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-[3px] border border-dashed border-zinc-800/80 bg-zinc-950/60 px-3 py-6 text-center group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-white/75">
              <WaveformIcon
                className="text-zinc-700 group-data-[chassis=kpv]/chassis:text-zinc-400"
                size={20}
                weight="bold"
              />
              <span className="text-[10.5px] font-semibold tracking-[0.06em] text-zinc-500 uppercase group-data-[chassis=kpv]/chassis:text-zinc-600">
                BANK EMPTY
              </span>
              <p className="max-w-[200px] text-[10.5px] leading-relaxed text-zinc-600 group-data-[chassis=kpv]/chassis:text-zinc-500">
                Clone a clip or freeze a design take to populate this bank.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {savedVoices.map((v) => {
                const active = v.voice_id === selectedId;
                const isDesigned = Boolean(v.design);
                return (
                  <SavedVoiceRow
                    $active={active}
                    aria-pressed={active}
                    key={v.voice_id}
                    onClick={() => handleSelect(v.voice_id)}
                    type="button"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <LedDot
                        $color={
                          active ? (isDesigned ? "cyan" : "green") : "off"
                        }
                      />
                      <span className="truncate">{v.name}</span>
                    </span>
                    <OriginBadge
                      $origin={isDesigned ? "designed" : "cloned"}
                      title={
                        isDesigned
                          ? "Frozen from Voice Design"
                          : "Cloned from audio reference"
                      }
                    >
                      {isDesigned ? "D" : "C"}
                    </OriginBadge>
                  </SavedVoiceRow>
                );
              })}
            </div>
          )}
        </div>

        {/* Engine Voices */}
        <div className="p-2.5">
          <div className="mb-1.5 px-1">
            <span className="text-[9.5px] font-semibold tracking-[0.12em] text-zinc-400 uppercase group-data-[chassis=kpv]/chassis:text-zinc-500">
              ENGINE ({engineVoices.length})
            </span>
          </div>
          {engineVoices.length === 0 ? (
            <p className="px-1 py-2 text-[10.5px] text-zinc-600 group-data-[chassis=kpv]/chassis:text-zinc-500">
              {offline
                ? "Server offline."
                : "No preset voices reported by active engine."}
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {engineVoices.map((v) => {
                const active = v.voice_id === selectedId;
                return (
                  <EngineVoiceRow
                    $active={active}
                    aria-pressed={active}
                    key={v.voice_id}
                    onClick={() => handleSelect(v.voice_id)}
                    type="button"
                  >
                    <LedDot $color={active ? "amber" : "off"} />
                    <span className="truncate">{v.name}</span>
                  </EngineVoiceRow>
                );
              })}
            </div>
          )}
        </div>
      </OledScreen>

      {/* Selected Voice Inspector */}
      <DeckPanel className="gap-2.5 p-3">
        <div className="flex items-center justify-between gap-2">
          <SilkscreenLabel>PATCH INSPECTOR</SilkscreenLabel>
          {selected && (
            <span className="max-w-[150px] truncate font-mono text-[10px] text-zinc-500">
              {selected.voice_id}
            </span>
          )}
        </div>

        {selected ? (
          <>
            <OledScreen className="flex flex-col gap-1 px-2.5 py-2 group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-white group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_3px_rgba(15,23,42,0.06)]">
              <div className="font-mono text-xs font-semibold text-zinc-100 group-data-[chassis=kpv]/chassis:text-zinc-900">
                {selected.name}
              </div>
              {selected.design && (
                <p className="line-clamp-2 font-mono text-[10.5px] leading-relaxed text-sky-300/90 group-data-[chassis=kpv]/chassis:text-sky-700">
                  design: &ldquo;{selected.design}&rdquo;
                </p>
              )}
              {selected.transcript && (
                <p className="line-clamp-2 font-mono text-[10.5px] leading-relaxed text-zinc-400 group-data-[chassis=kpv]/chassis:text-zinc-600">
                  ref: &ldquo;{selected.transcript}&rdquo;
                </p>
              )}
            </OledScreen>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={testPhraseId}>
                <SilkscreenLabel>QUICK TEST PHRASE</SilkscreenLabel>
              </label>
              <StudioInput
                id={testPhraseId}
                onChange={(e) => setTestPhrase(e.target.value)}
                placeholder="Type a line to audition this voice…"
                value={testPhrase}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {selected.source === "cloned" && (
                <HardwareButton
                  $glow="dark"
                  $size="xs"
                  disabled={busyAction !== null || offline}
                  onClick={handlePlayRef}
                  type="button"
                >
                  <PlayIcon size={11} weight="fill" />
                  {busyAction === "ref" ? "LOAD…" : "REF"}
                </HardwareButton>
              )}
              <HardwareButton
                $glow="green"
                $size="xs"
                disabled={
                  busyAction !== null ||
                  offline ||
                  !testPhrase.trim() ||
                  (selected.source === "cloned" && !canClone)
                }
                onClick={handleTestSpeak}
                title={
                  selected.source === "cloned" && !canClone
                    ? "Active engine does not support cloning"
                    : "Synthesize test phrase"
                }
                type="button"
              >
                <SpeakerHighIcon size={11} weight="fill" />
                {busyAction === "test" ? "GEN…" : "TEST"}
              </HardwareButton>
              <HardwareButton
                $glow="dark"
                $size="xs"
                onClick={handleCopyId}
                type="button"
              >
                {copiedId === selected.voice_id ? (
                  <>
                    <CheckIcon size={11} weight="bold" /> COPIED
                  </>
                ) : (
                  <>
                    <CopyIcon size={11} weight="bold" /> COPY ID
                  </>
                )}
              </HardwareButton>
            </div>

            {selected.source === "cloned" && (
              <div className="flex items-center gap-1.5 border-t border-zinc-800/80 pt-2">
                {confirmDeleteId === selected.voice_id ? (
                  <>
                    <span className="font-mono text-[10px] text-rose-300">
                      Delete permanently?
                    </span>
                    <HardwareButton
                      $glow="red"
                      $size="xs"
                      disabled={busyAction === "delete"}
                      onClick={handleDelete}
                      type="button"
                    >
                      {busyAction === "delete" ? "…" : "CONFIRM"}
                    </HardwareButton>
                    <HardwareButton
                      $glow="dark"
                      $size="xs"
                      onClick={() => setConfirmDeleteId(null)}
                      type="button"
                    >
                      CANCEL
                    </HardwareButton>
                  </>
                ) : (
                  <HardwareButton
                    $glow="dark"
                    $size="xs"
                    disabled={offline || !canClone}
                    onClick={() => setConfirmDeleteId(selected.voice_id)}
                    title={
                      canClone
                        ? "Delete this voice"
                        : "Bank is read-only on the active engine"
                    }
                    type="button"
                  >
                    <TrashIcon size={11} weight="bold" />
                    DELETE VOICE
                  </HardwareButton>
                )}
              </div>
            )}

            {error && (
              <p className="font-mono text-[10.5px] text-rose-400">{error}</p>
            )}
          </>
        ) : (
          <OledScreen className="px-2.5 py-3 text-[10.5px] leading-relaxed text-zinc-500 group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-white/85 group-data-[chassis=kpv]/chassis:text-zinc-500 group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_3px_rgba(15,23,42,0.06)]">
            Select a voice from the bank to inspect metadata, audition a phrase,
            or copy its ID.
          </OledScreen>
        )}
      </DeckPanel>
    </aside>
  );
};

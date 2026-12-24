import { isErr } from "@onrails/result";
import {
  CheckIcon,
  CopyIcon,
  MagnifyingGlassIcon,
  PlayIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import type { FC, KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { studioClient } from "../lib/api.js";
import { measureClip, wavName } from "../lib/clip.js";
import type { Track } from "../state/studio.js";
import { Button, Hint, Input } from "./ui.js";
import { YapprFace } from "./yappr-face.js";

const TABS = [
  { source: null, name: "All" },
  { source: "cloned", name: "Your voices" },
  { source: "engine", name: "Engine voices" },
] as const;

interface VoicePickerProps {
  voices: readonly ElevenLabsVoice[];
  selectedId: string | null;
  loading: boolean;
  /** The server answered with a list. */
  available: boolean;
  onSelect: (voiceId: string) => void;
  onDeleted: (voiceId: string) => void;
  onPlay: (track: Track) => void;
  onClose: () => void;
}

export const VoicePicker: FC<VoicePickerProps> = ({
  voices,
  selectedId,
  loading,
  available,
  onSelect,
  onDeleted,
  onPlay,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const [source, setSource] = useState<ElevenLabsVoice["source"] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(
    null,
  );

  useEffect(() => {
    dialogRef.current?.showModal();
    filterRef.current?.focus();
  }, []);

  const query = filter.trim().toLowerCase();
  const shown = voices.filter(
    (v) =>
      (source === null || v.source === source) &&
      `${v.name} ${v.voice_id} ${v.design ?? ""}`.toLowerCase().includes(query),
  );

  const choose = (id: string) => {
    onSelect(id);
    dialogRef.current?.close();
  };

  /** Arrows move the focus between voices; from the filter, Enter takes the first one. */
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const inFilter = e.target === filterRef.current;
    const first = shown[0];
    if (inFilter && e.key === "Enter" && first) {
      e.preventDefault();
      return choose(first.voice_id);
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const at = shown.findIndex(
      (v) => `voice-${v.voice_id}` === document.activeElement?.id,
    );
    const next = shown[at + step];
    if (next) document.getElementById(`voice-${next.voice_id}`)?.focus();
    else if (step < 0) filterRef.current?.focus();
  };

  const playReference = async (voice: ElevenLabsVoice) => {
    setError(null);
    setBusyId(voice.voice_id);
    const res = await studioClient.voiceSample(voice.voice_id);
    setBusyId(null);
    if (isErr(res))
      return setError({ id: voice.voice_id, message: res.error.message });
    const blob = new Blob([res.value], { type: "audio/wav" });
    const { peaks } = await measureClip(blob);
    onPlay({
      id: `reference-${voice.voice_id}`,
      label: "Reference recording",
      voiceId: voice.voice_id,
      text: voice.transcript ?? undefined,
      peaks,
      url: URL.createObjectURL(blob),
      ephemeral: true,
      filename: wavName(voice.name, "reference"),
    });
  };

  const copyId = async (id: string) => {
    await navigator.clipboard.writeText(id);
    setCopiedId(id);
  };

  const remove = async (id: string) => {
    setError(null);
    setBusyId(id);
    const res = await studioClient.deleteVoice(id);
    setBusyId(null);
    if (isErr(res)) return setError({ id, message: res.error.message });
    setConfirmId(null);
    onDeleted(id);
  };

  return (
    <dialog
      aria-label="Choose a voice"
      className="m-auto h-[min(40rem,calc(100dvh-2rem))] w-[min(48rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl bg-dialog text-ink shadow-dialog backdrop:bg-black/50 open:flex"
      onClick={(e) => {
        // Only the backdrop is the dialog itself; the content covers the rest.
        if (e.target === e.currentTarget) dialogRef.current?.close();
      }}
      onClose={onClose}
      onKeyDown={onKeyDown}
      ref={dialogRef}
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-line p-4">
        <fieldset className="flex rounded-lg bg-raised p-0.5">
          <legend className="sr-only">Show</legend>
          {TABS.map((tab) => (
            <button
              aria-pressed={source === tab.source}
              className="h-8 rounded-md px-3 text-sm font-medium text-muted transition-colors duration-150 hover:text-ink aria-pressed:bg-ground aria-pressed:text-ink"
              key={tab.name}
              onClick={() => setSource(tab.source)}
              type="button"
            >
              {tab.name}
            </button>
          ))}
        </fieldset>
        <div className="relative min-w-48 flex-1">
          <MagnifyingGlassIcon
            className="pointer-events-none absolute top-2.5 left-3 text-muted"
            size={16}
          />
          <Input
            aria-label="Search voices"
            className="h-9 pl-9 text-sm"
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search voices…"
            ref={filterRef}
            type="search"
            value={filter}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {shown.length === 0 && (
          <Hint className="p-3">
            {query
              ? "Nobody here by that name."
              : loading
                ? "Loading voices…"
                : available
                  ? "No voices here yet. Clone one from a recording, or design one from a description."
                  : "Your voices appear here once the server answers."}
          </Hint>
        )}
        <ul>
          {shown.map((voice) => {
            const id = voice.voice_id;
            const about =
              voice.design ||
              (voice.transcript && `“${voice.transcript}”`) ||
              (id !== voice.name && id) ||
              (voice.source === "cloned" ? "Cloned voice" : "Engine voice");
            return (
              <li
                className="rounded-xl transition-colors duration-150 hover:bg-raised"
                key={id}
              >
                <div className="flex items-center gap-1 pr-2">
                  <button
                    aria-pressed={id === selectedId}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-2.5 text-left focus-visible:-outline-offset-2"
                    id={`voice-${id}`}
                    onClick={() => choose(id)}
                    type="button"
                  >
                    <YapprFace className="size-10" voiceId={id} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {voice.name}
                      </span>
                      <span className="block truncate text-sm text-muted">
                        {about}
                      </span>
                    </span>
                    {id === selectedId && <CheckIcon size={18} />}
                  </button>
                  {voice.source === "cloned" && (
                    <Button
                      $look="quiet"
                      $size="icon"
                      aria-label={`Play the reference of ${voice.name}`}
                      disabled={busyId === id}
                      onClick={() => void playReference(voice)}
                      title="Play reference"
                      type="button"
                    >
                      <PlayIcon size={16} weight="fill" />
                    </Button>
                  )}
                  <Button
                    $look="quiet"
                    $size="icon"
                    aria-label={
                      copiedId === id
                        ? "Copied"
                        : `Copy the id of ${voice.name}`
                    }
                    onClick={() => void copyId(id)}
                    title={copiedId === id ? "Copied" : "Copy id"}
                    type="button"
                  >
                    {copiedId === id ? (
                      <CheckIcon size={16} />
                    ) : (
                      <CopyIcon size={16} />
                    )}
                  </Button>
                  {voice.source === "cloned" && (
                    <Button
                      $look="quiet"
                      $size="icon"
                      aria-label={`Delete ${voice.name}`}
                      onClick={() => setConfirmId(id)}
                      title="Delete voice"
                      type="button"
                    >
                      <TrashIcon size={16} />
                    </Button>
                  )}
                </div>
                {confirmId === id && (
                  <div className="flex flex-wrap items-center gap-2 px-2.5 pb-2.5">
                    <p className="flex-1">
                      Delete {voice.name}? This cannot be undone.
                    </p>
                    <Button onClick={() => setConfirmId(null)} type="button">
                      Keep
                    </Button>
                    <Button
                      $look="alert"
                      disabled={busyId === id}
                      onClick={() => void remove(id)}
                      type="button"
                    >
                      Delete voice
                    </Button>
                  </div>
                )}
                {error?.id === id && (
                  <p
                    className="px-2.5 pb-2.5 break-words text-alert"
                    role="alert"
                  >
                    {error.message}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </dialog>
  );
};

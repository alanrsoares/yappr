import { isErr } from "@onrails/result";
import { CopyIcon, PlayIcon, TrashIcon } from "@phosphor-icons/react";
import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import type { FC, KeyboardEvent, RefObject } from "react";
import { useState } from "react";
import { studioClient } from "../lib/api.js";
import { measureClip, wavName } from "../lib/clip.js";
import { voiceColour } from "../lib/voice-colour.js";
import type { Track } from "../state/studio.js";
import { Button, Hint, Input } from "./ui.js";

interface VoiceListProps {
  voices: readonly ElevenLabsVoice[];
  selectedId: string | null;
  loading: boolean;
  /** The server answered with a list. */
  available: boolean;
  filterRef: RefObject<HTMLInputElement | null>;
  onSelect: (voiceId: string) => void;
  onDeleted: (voiceId: string) => void;
  onPlay: (track: Track) => void;
}

export const VoiceList: FC<VoiceListProps> = ({
  voices,
  selectedId,
  loading,
  available,
  filterRef,
  onSelect,
  onDeleted,
  onPlay,
}) => {
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // Bound to the voice it was opened for, so a selection change cannot retarget it.
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = filter.trim().toLowerCase();
  const shown = voices.filter((v) =>
    `${v.name} ${v.voice_id} ${v.design ?? ""}`.toLowerCase().includes(query),
  );
  const groups = [
    { title: "Your voices", list: shown.filter((v) => v.source === "cloned") },
    {
      title: "Engine voices",
      list: shown.filter((v) => v.source === "engine"),
    },
  ].filter((g) => g.list.length > 0);
  const order = groups.flatMap((g) => g.list);

  const select = (id: string) => {
    setConfirmId(null);
    setError(null);
    setCopiedId(null);
    onSelect(id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step || order.length === 0) return;
    e.preventDefault();
    const at = order.findIndex((v) => v.voice_id === selectedId);
    const next =
      order[at < 0 ? 0 : Math.max(0, Math.min(order.length - 1, at + step))];
    if (!next) return;
    select(next.voice_id);
    // From the filter, keep typing; in the list, focus follows the selection.
    if (e.target !== filterRef.current)
      document.getElementById(`voice-${next.voice_id}`)?.focus();
  };

  const playReference = async (voice: ElevenLabsVoice) => {
    setError(null);
    setBusy(true);
    const res = await studioClient.voiceSample(voice.voice_id);
    setBusy(false);
    if (isErr(res)) return setError(res.error.message);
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
    setBusy(true);
    const res = await studioClient.deleteVoice(id);
    setBusy(false);
    if (isErr(res)) return setError(res.error.message);
    setConfirmId(null);
    onDeleted(id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      <div className="p-3">
        <Input
          aria-label="Filter voices"
          className="h-9 text-sm"
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter voices"
          ref={filterRef}
          type="search"
          value={filter}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {groups.length === 0 && (
          <Hint className="px-2">
            {query
              ? "No voice matches this filter."
              : loading
                ? "Loading voices…"
                : available
                  ? "No voices yet. Clone one from a recording, or design one from a description."
                  : "Your voices appear here once the server answers."}
          </Hint>
        )}
        {groups.map(({ title, list }) => (
          <section aria-label={title} className="mb-5" key={title}>
            <h2 className="mb-1 px-2 text-sm text-muted">
              {title} <span className="tabular-nums">({list.length})</span>
            </h2>
            <ul>
              {list.map((voice) => {
                const active = voice.voice_id === selectedId;
                return (
                  <li
                    className="rounded-lg has-aria-pressed:bg-raised"
                    data-voice={voiceColour(voice.voice_id)}
                    key={voice.voice_id}
                  >
                    <button
                      aria-pressed={active}
                      className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-base font-semibold text-voice transition-colors duration-150 hover:bg-raised"
                      id={`voice-${voice.voice_id}`}
                      onClick={() => select(voice.voice_id)}
                      type="button"
                    >
                      {voice.name}
                    </button>
                    {active && (
                      <div className="px-2 pb-2">
                        {(voice.design || voice.transcript) && (
                          <p className="mb-2 line-clamp-3 text-muted">
                            {voice.design || `“${voice.transcript}”`}
                          </p>
                        )}
                        {confirmId === voice.voice_id ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="w-full">
                              Delete {voice.name}? This cannot be undone.
                            </p>
                            <Button
                              $look="alert"
                              disabled={busy}
                              onClick={() => void remove(voice.voice_id)}
                              type="button"
                            >
                              Delete voice
                            </Button>
                            <Button
                              onClick={() => setConfirmId(null)}
                              type="button"
                            >
                              Keep
                            </Button>
                          </div>
                        ) : (
                          <div className="-ml-1.5 flex flex-wrap">
                            {voice.source === "cloned" && (
                              <Button
                                $look="quiet"
                                disabled={busy}
                                onClick={() => void playReference(voice)}
                                type="button"
                              >
                                <PlayIcon size={16} />
                                Reference
                              </Button>
                            )}
                            <Button
                              $look="quiet"
                              onClick={() => void copyId(voice.voice_id)}
                              type="button"
                            >
                              <CopyIcon size={16} />
                              {copiedId === voice.voice_id
                                ? "Copied"
                                : "Copy id"}
                            </Button>
                            {voice.source === "cloned" && (
                              <Button
                                $look="quiet"
                                $size="icon"
                                aria-label={`Delete ${voice.name}`}
                                onClick={() => setConfirmId(voice.voice_id)}
                                title="Delete voice"
                                type="button"
                              >
                                <TrashIcon size={16} />
                              </Button>
                            )}
                          </div>
                        )}
                        {error && (
                          <p
                            className="mt-1 break-words text-alert"
                            role="alert"
                          >
                            {error}
                          </p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
};

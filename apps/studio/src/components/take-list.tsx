import {
  DownloadSimpleIcon,
  FloppyDiskIcon,
  TextTIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import type { FC } from "react";
import { useState } from "react";
import { formatTimecode } from "../lib/audio.js";
import { wavName } from "../lib/clip.js";
import { voiceColour } from "../lib/voice-colour.js";
import type { Take } from "../state/studio.js";
import { Bars } from "./bars.js";
import { Button, Hint, Input, Mono } from "./ui.js";
import { YapprFace } from "./yappr-face.js";

interface TakeListProps {
  takes: readonly Take[];
  /** Why this browser does not keep the takes. */
  storeError: string | null;
  playingId: string | null;
  /** Position in the playing take, 0 to 1. */
  progress: number;
  canSave: boolean;
  onPlay: (take: Take) => void;
  onReuse: (take: Take) => void;
  onRemove: (take: Take) => void;
  /** Resolves to an error message, or nothing when the voice was saved. */
  onSave: (take: Take, name: string) => Promise<string | undefined>;
}

export const TakeList: FC<TakeListProps> = ({
  takes,
  storeError,
  playingId,
  progress,
  canSave,
  onPlay,
  onReuse,
  onRemove,
  onSave,
}) => {
  const [savingId, setSavingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (take: Take) => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const failed = await onSave(take, name.trim());
    setBusy(false);
    setError(failed ?? null);
    if (failed) return;
    setSavingId(null);
    setName("");
  };

  return (
    <section aria-label="Takes" className="flex min-h-0 flex-col">
      {storeError && (
        <p className="break-words px-4 pt-4 text-sm text-alert" role="alert">
          Your takes are not saved ({storeError}). Download the ones you need
          before you close this page.
        </p>
      )}
      {takes.length === 0 ? (
        <Hint className="p-4">
          Nobody has said a word yet. Every render lands here, so you can
          compare voices on the same words. Takes stay in this browser until you
          remove them.
        </Hint>
      ) : (
        <ol className="min-h-0 flex-1 overflow-y-auto p-2">
          {takes.map((take) => (
            <li
              aria-current={playingId === take.id || undefined}
              className="rounded-xl transition-colors duration-150 not-aria-current:hover:bg-raised/60 aria-[current]:bg-raised"
              data-voice={voiceColour(take.voiceId)}
              key={take.id}
            >
              <button
                aria-label={`Play take ${take.index}, ${take.voiceName}`}
                className="block w-full rounded-xl px-2 pt-2 text-left"
                onClick={() => onPlay(take)}
                type="button"
              >
                <span className="flex items-center gap-2">
                  <YapprFace voiceId={take.voiceId} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {take.voiceName}
                  </span>
                  {take.speed !== 1 && (
                    <Mono className="text-muted">{take.speed}×</Mono>
                  )}
                  <Mono className="text-muted">
                    {formatTimecode(take.duration)}
                  </Mono>
                </span>
                <Bars
                  className="my-1.5 h-8 w-full"
                  peaks={take.peaks}
                  progress={playingId === take.id ? progress : 1}
                />
                <span className="line-clamp-2 text-muted">{take.text}</span>
              </button>
              <div className="flex items-center px-1 pb-1">
                <Button
                  $look="quiet"
                  $size="icon"
                  aria-label={`Use the text of take ${take.index}`}
                  onClick={() => onReuse(take)}
                  title="Use this text"
                  type="button"
                >
                  <TextTIcon size={16} />
                </Button>
                <a
                  aria-label={`Download take ${take.index}`}
                  className="inline-flex size-8 items-center justify-center rounded-lg text-muted transition-colors duration-150 hover:bg-raised hover:text-ink"
                  download={wavName(take.voiceName, "take", take.index)}
                  href={take.url}
                  title="Download WAV"
                >
                  <DownloadSimpleIcon size={16} />
                </a>
                <Button
                  $look="quiet"
                  $size="icon"
                  aria-label={`Remove take ${take.index}`}
                  onClick={() => onRemove(take)}
                  title="Remove take"
                  type="button"
                >
                  <TrashIcon size={16} />
                </Button>
                {take.design && !take.voiceId && savingId !== take.id && (
                  <Button
                    $look="quiet"
                    className="ml-auto"
                    disabled={!canSave}
                    onClick={() => {
                      setSavingId(take.id);
                      setError(null);
                    }}
                    title={
                      canSave ? undefined : "This engine cannot save voices"
                    }
                    type="button"
                  >
                    <FloppyDiskIcon size={16} />
                    Save as voice
                  </Button>
                )}
              </div>
              {savingId === take.id && (
                <form
                  className="flex flex-wrap gap-2 px-2 pb-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save(take);
                  }}
                >
                  <Input
                    aria-label="Voice name"
                    autoFocus
                    className="h-8 min-w-0 flex-1 text-sm"
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") return;
                      e.stopPropagation();
                      setSavingId(null);
                    }}
                    placeholder="Voice name"
                    value={name}
                  />
                  <Button disabled={busy || !name.trim()} type="submit">
                    {busy ? "Saving…" : "Save voice"}
                  </Button>
                  {error && (
                    <p className="w-full break-words text-alert" role="alert">
                      {error}
                    </p>
                  )}
                </form>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};

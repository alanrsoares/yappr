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

interface TakeListProps {
  takes: readonly Take[];
  playingId: string | null;
  canSave: boolean;
  onPlay: (take: Take) => void;
  onReuse: (take: Take) => void;
  onRemove: (take: Take) => void;
  /** Resolves to an error message, or nothing when the voice was saved. */
  onSave: (take: Take, name: string) => Promise<string | undefined>;
}

export const TakeList: FC<TakeListProps> = ({
  takes,
  playingId,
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
      <h2 className="px-4 pt-4 pb-2 text-base font-semibold">
        Takes{" "}
        {takes.length > 0 && (
          <span className="font-normal text-muted tabular-nums">
            {takes.length}
          </span>
        )}
      </h2>
      {takes.length === 0 ? (
        <Hint className="px-4 pb-6">
          Every render lands here, so you can compare voices on the same words.
          Takes stay until you close this page.
        </Hint>
      ) : (
        <ol className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {takes.map((take) => (
            <li
              aria-current={playingId === take.id || undefined}
              className="rounded-lg transition-colors duration-150 not-aria-current:hover:bg-raised/60 aria-[current]:bg-raised"
              data-voice={voiceColour(take.voiceId)}
              key={take.id}
            >
              <button
                aria-label={`Play take ${take.index}, ${take.voiceName}`}
                className="block w-full rounded-lg px-2 pt-2 text-left"
                onClick={() => onPlay(take)}
                type="button"
              >
                <span className="flex items-baseline gap-2">
                  <Mono className="text-muted">{take.index}</Mono>
                  <span className="min-w-0 flex-1 truncate text-base font-semibold text-voice">
                    {take.voiceName}
                  </span>
                  {take.speed !== 1 && (
                    <Mono className="text-muted">{take.speed}×</Mono>
                  )}
                  <Mono className="text-muted">
                    {formatTimecode(take.duration)}
                  </Mono>
                </span>
                <Bars className="my-1.5 h-7 w-full" peaks={take.peaks} />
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
                  className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-raised hover:text-ink"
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

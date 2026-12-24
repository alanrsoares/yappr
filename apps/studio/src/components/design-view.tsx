import type { FC } from "react";
import { useId, useState } from "react";
import { hasTrait, toggleTrait } from "../lib/traits.js";
import { Button, Hint, Kbd, Label, Notice, Textarea } from "./ui.js";

const TRAITS = [
  "warm baritone",
  "crisp female narrator",
  "unhurried documentary pace",
  "slightly raspy",
  "bright and upbeat",
  "close-mic studio intimacy",
  "calm British accent",
  "deep resonant bass",
] as const;

/** The server rejects a longer description. */
const MAX_DESIGN = 500;

interface DesignViewProps {
  engine: string;
  canDesign: boolean;
  ready: boolean;
  rendering: boolean;
  error: string | null;
  description: string;
  onDescription: (value: string) => void;
  onRender: (text: string) => void;
  /** Lets the page run the main action of this workspace from the keyboard. */
  actionRef: { current: () => void };
}

export const DesignView: FC<DesignViewProps> = ({
  engine,
  canDesign,
  ready,
  rendering,
  error,
  description,
  onDescription,
  onRender,
  actionRef,
}) => {
  const descriptionId = useId();
  const lineId = useId();
  const [line, setLine] = useState(
    "Welcome back to the late-night studio. Every word carries warmth, clarity, and an unhurried rhythm.",
  );
  const blocked =
    !canDesign || !ready || rendering || !description.trim() || !line.trim();
  const render = () => {
    if (!blocked) onRender(line.trim());
  };
  actionRef.current = render;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {ready && !canDesign && (
        <Notice
          detail="Set `tts_backend = &quot;breeze&quot;` in config.toml, then run `yappr setup`."
          title={`${engine} cannot design voices`}
          tone="info"
        />
      )}
      <div className="flex flex-col gap-2">
        <Label className="text-lg" htmlFor={descriptionId}>
          Describe the voice
        </Label>
        <Textarea
          id={descriptionId}
          maxLength={MAX_DESIGN}
          onChange={(e) => onDescription(e.target.value)}
          placeholder="Who is speaking, how they sound, and how fast"
          rows={3}
          value={description}
        />
        <div className="flex flex-wrap gap-2 pt-1">
          {TRAITS.map((trait) => (
            <Button
              aria-pressed={hasTrait(description, trait)}
              className="font-normal aria-pressed:border-ink aria-pressed:bg-raised"
              key={trait}
              onClick={() => onDescription(toggleTrait(description, trait))}
              type="button"
            >
              {trait}
            </Button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={lineId}>Test line</Label>
        <Textarea
          id={lineId}
          onChange={(e) => setLine(e.target.value)}
          rows={3}
          value={line}
        />
      </div>
      {error && (
        <p className="break-words text-alert" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <Button
          $look="voice"
          $size="md"
          disabled={blocked}
          onClick={render}
          type="button"
        >
          {rendering ? "Rendering…" : "Render a take"}
          <Kbd>⌘⏎</Kbd>
        </Button>
        <Hint>Save the take you like as a voice, and it gets a colour.</Hint>
      </div>
    </div>
  );
};

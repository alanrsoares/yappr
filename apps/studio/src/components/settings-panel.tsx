import { CaretRightIcon } from "@phosphor-icons/react";
import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";
import type { FC } from "react";
import { useId } from "react";
import { Hint, Label, Mono, rangeFill } from "./ui.js";
import { YapprFace } from "./yappr-face.js";

interface SettingsPanelProps {
  voice: ElevenLabsVoice | null;
  health: HealthResponse | null;
  speed: number;
  onSpeed: (speed: number) => void;
  onPickVoice: () => void;
}

/** What the next render will use. */
export const SettingsPanel: FC<SettingsPanelProps> = ({
  voice,
  health,
  speed,
  onSpeed,
  onPickVoice,
}) => {
  const speedId = useId();
  const canSpeed = Boolean(health?.tts_features?.speed);
  const engine = health?.tts_backend ?? "This engine";
  return (
    <div className="flex flex-col gap-7 p-4">
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Voice</h3>
        <button
          className="flex h-12 items-center gap-2.5 rounded-xl border border-line px-3 text-left text-sm font-medium transition-colors duration-150 hover:bg-raised"
          onClick={onPickVoice}
          title="Choose a voice (/)"
          type="button"
        >
          <YapprFace className="size-7" voiceId={voice?.voice_id} />
          <span className="min-w-0 flex-1 truncate">
            {voice?.name ?? "Choose a voice"}
          </span>
          <CaretRightIcon className="text-muted" size={14} />
        </button>
        {(voice?.design || voice?.transcript) && (
          <Hint className="line-clamp-3">
            {voice.design || `“${voice.transcript}”`}
          </Hint>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <Label htmlFor={speedId}>Speed</Label>
          <Mono className="text-muted">
            {(canSpeed ? speed : 1).toFixed(2)}×
          </Mono>
        </div>
        <div
          aria-hidden="true"
          className="flex justify-between text-xs text-muted"
        >
          <span>Slower</span>
          <span>Faster</span>
        </div>
        <input
          className="w-full"
          disabled={!canSpeed}
          id={speedId}
          max={2}
          min={0.5}
          onChange={(e) => onSpeed(Number(e.target.value))}
          step={0.05}
          style={rangeFill(((canSpeed ? speed : 1) - 0.5) / 1.5)}
          type="range"
          value={canSpeed ? speed : 1}
        />
        {health && !canSpeed && <Hint>{engine} has no speed control.</Hint>}
      </div>
      <dl className="flex flex-col gap-4 text-sm font-medium">
        {[
          ["Engine", health?.tts_backend ?? "None"],
          ["Output format", "WAV"],
        ].map(([name, value]) => (
          <div className="flex items-center justify-between" key={name}>
            <dt>{name}</dt>
            <dd className="rounded-full bg-raised px-2.5 py-0.5 text-xs">
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
};

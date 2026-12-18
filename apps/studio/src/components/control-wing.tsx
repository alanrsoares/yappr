import type { FC } from "react";
import { AnalogKnob, SlideLever, VerticalFader } from "./analog-controls.js";
import { SilkscreenDivider } from "./tui-frame.js";

interface ControlWingProps {
  synthSpeed: number;
  onChangeSynthSpeed: (speed: number) => void;
  playbackRate: number;
  onChangePlaybackRate: (rate: number) => void;
  monitorVolume: number;
  onChangeMonitorVolume: (volume: number) => void;
  loopMonitor: boolean;
  onToggleLoopMonitor: () => void;
  autoTranscribe: boolean;
  onToggleAutoTranscribe: () => void;
}

/** Right-hand analog master strip inspired by Kaossilator Pro+ / KPV side wings. */
export const ControlWing: FC<ControlWingProps> = ({
  synthSpeed,
  onChangeSynthSpeed,
  playbackRate,
  onChangePlaybackRate,
  monitorVolume,
  onChangeMonitorVolume,
  loopMonitor,
  onToggleLoopMonitor,
  autoTranscribe,
  onToggleAutoTranscribe,
}) => (
  <aside
    aria-label="Master analog controls"
    className="flex w-full shrink-0 flex-col justify-between gap-4 border-t border-black/70 bg-linear-to-b from-[#31343a] via-[#272a2f] to-[#1f2227] px-3 py-3.5 shadow-[inset_1px_0_0_rgba(255,255,255,0.05)] transition-colors duration-300 group-data-[chassis=kpv]/chassis:border-zinc-300/90 group-data-[chassis=kpv]/chassis:from-[#f3f5f7] group-data-[chassis=kpv]/chassis:via-[#e7eaee] group-data-[chassis=kpv]/chassis:to-[#dadde2] group-data-[chassis=kpv]/chassis:shadow-[inset_1px_0_0_rgba(255,255,255,0.75)] lg:w-[116px] lg:border-t-0 lg:border-l"
  >
    <SilkscreenDivider>MASTER</SilkscreenDivider>

    <div className="flex flex-wrap items-center justify-around gap-4 lg:flex-1 lg:flex-col lg:justify-between lg:gap-4">
      {/* Rotary Knobs */}
      <div className="flex items-center gap-5 lg:flex-col lg:gap-3.5">
        <AnalogKnob
          ariaValueText={`Synthesis speed ${synthSpeed.toFixed(2)}x`}
          defaultValue={1}
          displayValue={`${synthSpeed.toFixed(2)}x`}
          label="TTS"
          max={1.6}
          min={0.6}
          onChange={onChangeSynthSpeed}
          step={0.05}
          sublabel="SPEED"
          value={synthSpeed}
        />

        <AnalogKnob
          ariaValueText={`Playback rate ${playbackRate.toFixed(2)}x`}
          defaultValue={1}
          displayValue={`${playbackRate.toFixed(2)}x`}
          label="PLAY"
          max={1.5}
          min={0.5}
          onChange={onChangePlaybackRate}
          step={0.05}
          sublabel="RATE"
          value={playbackRate}
        />
      </div>

      {/* Vertical Channel Fader */}
      <VerticalFader
        ariaValueText={`Monitor volume ${Math.round(monitorVolume * 100)}%`}
        displayValue={`${Math.round(monitorVolume * 100)}%`}
        label="MONITOR"
        max={1}
        min={0}
        onChange={onChangeMonitorVolume}
        step={0.01}
        sublabel="LEVEL"
        value={monitorVolume}
      />

      {/* Tactile Sliding Levers */}
      <div className="flex items-center gap-4 lg:flex-col lg:gap-3">
        <SlideLever
          checked={loopMonitor}
          label="PLAYBACK"
          leftLabel="1X"
          onToggle={onToggleLoopMonitor}
          rightLabel="LOOP"
          title="Loop monitor audio playback"
        />
        <SlideLever
          checked={autoTranscribe}
          label="AUTO STT"
          leftLabel="MAN"
          onToggle={onToggleAutoTranscribe}
          rightLabel="AUTO"
          title="Auto-transcribe clips when recorded or dropped"
        />
      </div>
    </div>
  </aside>
);

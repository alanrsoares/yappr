import { defineContainer } from "@re-reduced/react";
import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";
import type { DesignTake } from "../components/design-view.js";
import type { PlaybackTrack } from "../components/playback-bar.js";

/** App-wide Studio state: server link, voice bank, design session, monitor. */
type StudioState = {
  serverUrl: string;
  health: HealthResponse | null;
  offline: boolean;
  loading: boolean;
  voices: ElevenLabsVoice[];
  voicesError: string | null;
  selectedVoiceId: string | null;
  // Voice to select once a list containing it arrives (survives racing list updates).
  pendingSelectId: string | null;
  designTakes: DesignTake[];
  activeTakeId: string | null;
  track: PlaybackTrack | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
};

const initialState: StudioState = {
  serverUrl: "http://localhost:8000",
  health: null,
  offline: false,
  loading: true,
  voices: [],
  voicesError: null,
  selectedVoiceId: null,
  pendingSelectId: null,
  designTakes: [],
  activeTakeId: null,
  track: null,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
};

// Keep the current selection while it still exists; else fall back to the first voice.
const keepSelection = (curr: string | null, voices: ElevenLabsVoice[]) =>
  curr && voices.some((v) => v.voice_id === curr)
    ? curr
    : (voices[0]?.voice_id ?? null);

export const studioContainer = defineContainer("studio", {
  state: initialState,
  actions: (on) => ({
    serverUrlResolved: on<string>((_, serverUrl) => ({ serverUrl })),
    refreshStarted: on(() => ({ loading: true })),
    refreshSettled: on(() => ({ loading: false })),
    healthReceived: on<{ online: boolean; health: HealthResponse | null }>(
      (_, { online, health }) => ({ offline: !online, health }),
    ),
    jobObserved: on(() => ({ offline: false })),
    selectionRequested: on<string>((_, pendingSelectId) => ({
      pendingSelectId,
    })),
    voicesLoaded: on<ElevenLabsVoice[]>((s, voices) => {
      const pending = s.pendingSelectId;
      return pending && voices.some((v) => v.voice_id === pending)
        ? {
            voices,
            voicesError: null,
            selectedVoiceId: pending,
            pendingSelectId: null,
          }
        : {
            voices,
            voicesError: null,
            selectedVoiceId: keepSelection(s.selectedVoiceId, voices),
          };
    }),
    voicesFailed: on<string>((_, voicesError) => ({ voicesError })),
    voiceSelected: on<string | null>((_, selectedVoiceId) => ({
      selectedVoiceId,
      pendingSelectId: null,
    })),
    voiceDeleted: on<string>((s, id) => ({
      voices: s.voices.filter((v) => v.voice_id !== id),
      selectedVoiceId: s.selectedVoiceId === id ? null : s.selectedVoiceId,
    })),
    takeAdded: on<DesignTake>((s, take) => ({
      designTakes: [take, ...s.designTakes],
      activeTakeId: take.id,
    })),
    takeSelected: on<string>((_, activeTakeId) => ({ activeTakeId })),
    trackLoaded: on<PlaybackTrack>((_, track) => ({
      track,
      currentTime: 0,
      duration: 0,
    })),
    playingChanged: on<boolean>((_, isPlaying) => ({ isPlaying })),
    timeUpdated: on<number>((_, currentTime) => ({ currentTime })),
    durationLoaded: on<number>((_, duration) => ({ duration })),
  }),
});

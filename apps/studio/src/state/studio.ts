import { defineContainer } from "@re-reduced/react";
import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";

/** One render, kept until the user removes it. */
export interface Take {
  id: string;
  index: number;
  text: string;
  /** Null for a designed voice that is not saved yet. */
  voiceId: string | null;
  voiceName: string;
  design?: string;
  speed: number;
  engine: string;
  blob: Blob;
  url: string;
  duration: number;
  peaks: number[];
}

/** What the player holds: a take, a voice's reference or a trimmed clip. */
export interface Track {
  id: string;
  label: string;
  voiceId: string | null;
  /** The words spoken, when known: they become the live caption. */
  text?: string;
  peaks: number[];
  url: string;
  filename: string;
  /** The player owns `url` and revokes it once another track replaces it. */
  ephemeral?: boolean;
}

/** App-wide Studio state: server link, voices, takes and player. */
type StudioState = {
  serverUrl: string;
  health: HealthResponse | null;
  offline: boolean;
  locked: boolean;
  loading: boolean;
  voices: ElevenLabsVoice[];
  voicesError: string | null;
  selectedVoiceId: string | null;
  // Voice to select once a list containing it arrives (survives racing list updates).
  pendingSelectId: string | null;
  takes: Take[];
  takeCount: number;
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
};

const initialState: StudioState = {
  serverUrl: "http://localhost:8000",
  health: null,
  offline: false,
  locked: false,
  loading: true,
  voices: [],
  voicesError: null,
  selectedVoiceId: null,
  pendingSelectId: null,
  takes: [],
  takeCount: 0,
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
    serverUrlResolved: on<string>((_, serverUrl) => ({
      serverUrl,
      locked: false,
    })),
    lockedOut: on(() => ({ locked: true, loading: false })),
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
    // The index only grows, so a removed take never lends its number to a new one.
    takeAdded: on<Omit<Take, "index">>((s, take) => ({
      takes: [{ ...take, index: s.takeCount + 1 }, ...s.takes],
      takeCount: s.takeCount + 1,
    })),
    takeRemoved: on<string>((s, id) => ({
      takes: s.takes.filter((t) => t.id !== id),
      ...(s.track?.id === id && {
        track: null,
        isPlaying: false,
        currentTime: 0,
        duration: 0,
      }),
    })),
    takeSaved: on<{ id: string; voiceId: string; voiceName: string }>(
      (s, { id, voiceId, voiceName }) => ({
        takes: s.takes.map((t) =>
          t.id === id ? { ...t, voiceId, voiceName } : t,
        ),
        track:
          s.track?.id === id
            ? { ...s.track, voiceId, label: voiceName }
            : s.track,
      }),
    ),
    trackLoaded: on<Track>((_, track) => ({
      track,
      currentTime: 0,
      duration: 0,
    })),
    playingChanged: on<boolean>((_, isPlaying) => ({ isPlaying })),
    timeUpdated: on<number>((_, currentTime) => ({ currentTime })),
    durationLoaded: on<number>((_, duration) => ({ duration })),
  }),
});

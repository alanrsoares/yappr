import {
  type Actions,
  type ContainerDef,
  defineContainer,
} from "@re-reduced/react";
import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";
import type {
  StudioConnectedEvent,
  StudioHealthEvent,
  StudioJobEvent,
  StudioVoicesEvent,
} from "../lib/event-types.js";
import type { Part } from "../lib/script.js";

/** One render, kept in this browser until the user removes it. */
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
  /** The paragraphs of a script; a designed voice has none. */
  parts?: Part[];
  /** Second at which each word starts, once speech to text has heard the take. */
  starts?: number[];
}

/** What the player holds: a take, a voice's reference or a trimmed clip. */
export interface Track {
  id: string;
  label: string;
  voiceId: string | null;
  /** The words spoken, when known: they become the live caption. */
  text?: string;
  starts?: number[];
  peaks: number[];
  url: string;
  filename: string;
  /** The player owns `url` and revokes it once another track replaces it. */
  ephemeral?: boolean;
}

/** A request that the engine works on now. */
export interface ActiveStudioJob extends StudioJobEvent {
  /** When it started, by this page's clock. */
  startedClientAt: number;
}

/** App-wide Studio state: engine, voices, takes and player. */
type StudioState = {
  serverUrl: string;
  health: HealthResponse | null;
  offline: boolean;
  locked: boolean;
  loading: boolean;
  /** Oldest first. */
  jobs: ActiveStudioJob[];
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
  jobs: [],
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

/** The first of these voices that the list has, else its first voice. */
const pickVoice = (
  voices: readonly ElevenLabsVoice[],
  wanted: readonly (string | null | undefined)[],
) =>
  wanted.find((id) => id && voices.some((v) => v.voice_id === id)) ??
  voices[0]?.voice_id ??
  null;

export const studioContainer = defineContainer("studio", {
  state: initialState,
  actions: (on) => ({
    connected: on<StudioConnectedEvent>((s, { serverUrl, activeJobIds }) => ({
      serverUrl,
      locked: false,
      jobs: s.jobs.filter((job) => activeJobIds.includes(job.id)),
    })),
    lockedOut: on(() => ({ locked: true, loading: false })),
    refreshStarted: on(() => ({ loading: true })),
    refreshSettled: on(() => ({ loading: false })),
    healthReceived: on<StudioHealthEvent>((s, { online, health }) => ({
      offline: !online,
      health,
      // The voices follow only when the engine answers.
      loading: online && s.loading,
    })),
    jobReceived: on<ActiveStudioJob>((s, job) => {
      if (job.phase === "done" || job.phase === "error") {
        return {
          jobs: s.jobs.filter(({ id }) => id !== job.id),
          offline: s.offline && job.phase === "error",
        };
      }
      const known = s.jobs.find(({ id }) => id === job.id);
      if (!known) return { jobs: [...s.jobs, job] };
      const { startedClientAt } = known;
      return {
        jobs: s.jobs.map((j) =>
          j === known ? { ...job, startedClientAt } : j,
        ),
      };
    }),
    // Its list can arrive before or after this request.
    selectionRequested: on<string>((s, id) =>
      s.voices.some((v) => v.voice_id === id)
        ? { selectedVoiceId: id, pendingSelectId: null }
        : { pendingSelectId: id },
    ),
    voicesLoaded: on<StudioVoicesEvent>((s, { voices, defaultId }) => {
      const selectedVoiceId = pickVoice(voices, [
        s.pendingSelectId,
        s.selectedVoiceId,
        defaultId,
      ]);
      return {
        voices,
        voicesError: null,
        loading: false,
        selectedVoiceId,
        pendingSelectId:
          selectedVoiceId === s.pendingSelectId ? null : s.pendingSelectId,
      };
    }),
    voicesFailed: on<string>((_, voicesError) => ({
      voicesError,
      loading: false,
    })),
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
    // A take can be made before the saved ones arrive. It then counts on from them.
    takesRestored: on<Take[]>((s, saved) => {
      const older = saved.filter(({ id }) => !s.takes.some((t) => t.id === id));
      const highest = Math.max(0, ...older.map(({ index }) => index));
      const early = highest
        ? s.takes.map((t) => ({ ...t, index: t.index + highest }))
        : s.takes;
      return {
        takes: [...early, ...older],
        takeCount: s.takeCount + highest,
      };
    }),
    takeTimed: on<{ id: string; starts: number[] }>((s, { id, starts }) => ({
      takes: s.takes.map((t) => (t.id === id ? { ...t, starts } : t)),
      track: s.track?.id === id ? { ...s.track, starts } : s.track,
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

export type StudioActions =
  typeof studioContainer extends ContainerDef<
    infer _S,
    infer R,
    infer _D,
    infer _I
  >
    ? Actions<R>
    : never;

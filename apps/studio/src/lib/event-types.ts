import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";

export type StudioJobKind =
  "design" | "synthesize" | "transcribe" | "save-voice" | "delete-voice";

export type StudioJobPhase =
  "started" | "running" | "streaming" | "done" | "error";

/** The first event of every event stream. */
export interface StudioConnectedEvent {
  serverUrl: string;
  /** Every job in flight: one the page still shows that is not here has ended. */
  activeJobIds: string[];
}

export interface StudioJobEvent {
  id: string;
  kind: StudioJobKind;
  label: string;
  phase: StudioJobPhase;
  elapsedMs: number;
  bytes: number;
  status?: number;
  detail?: string;
  ts: number;
}

export interface StudioHealthEvent {
  online: boolean;
  health: HealthResponse | null;
}

export interface StudioVoicesEvent {
  voices: ElevenLabsVoice[];
  /** The voice that the engine uses when none is named. */
  defaultId?: string;
  /** Why the list did not load. */
  error?: string;
}

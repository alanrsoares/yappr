export type StudioJobKind =
  "design" | "synthesize" | "transcribe" | "save-voice" | "delete-voice";

export type StudioJobPhase =
  "started" | "running" | "streaming" | "done" | "error";

export interface StudioJobEvent {
  id: string;
  kind: StudioJobKind;
  label: string;
  phase: StudioJobPhase;
  elapsedMs: number;
  bytes?: number;
  status?: number;
  detail?: string;
  ts: number;
}

export interface StudioHealthEvent {
  online: boolean;
  health: unknown | null;
  ts: number;
}

export interface StudioVoicesEvent {
  voices: unknown[];
  /** Set when the upstream list does not match the Studio voice contract. */
  error?: string;
  ts: number;
}

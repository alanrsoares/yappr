import type { HealthResponse } from "@yappr/sdk/speech";

export type EngineProblem = { title: string; detail: string };

interface Connection {
  /** The page lost its launch secret (the proxy answered 401). */
  locked: boolean;
  offline: boolean;
  serverUrl: string;
  health: HealthResponse | null;
}

/** Why speech is unavailable and what to do about it; `null` when it is ready or still loading. */
export function engineProblem({
  locked,
  offline,
  serverUrl,
  health,
}: Connection): EngineProblem | null {
  if (locked)
    return {
      title: "This page is no longer signed in to Studio",
      detail: "Open the link that `yappr studio` printed when it started.",
    };
  if (offline)
    return {
      title: `No yappr server answers at ${serverUrl}`,
      detail: "Start it with `yappr serve` or `yappr service install`.",
    };
  if (health && health.tts !== "ready")
    return {
      title: "The speech engine did not load",
      detail: `${health.tts_error ?? "The server gave no reason."} Run \`yappr doctor\` to check the setup.`,
    };
  return null;
}

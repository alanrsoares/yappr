import type { ActiveStudioJob, StudioActions } from "../state/studio.js";
import type {
  StudioConnectedEvent,
  StudioHealthEvent,
  StudioJobEvent,
  StudioVoicesEvent,
} from "./event-types.js";

interface StudioEvents {
  connected: StudioConnectedEvent;
  health: StudioHealthEvent;
  voices: StudioVoicesEvent;
  job: StudioJobEvent;
}

type EventStream = Pick<
  EventSource,
  "addEventListener" | "close" | "readyState"
>;

/** `EventSource.CLOSED`: the browser gave up on the stream. */
const CLOSED = 2;

const toActiveJob = (job: StudioJobEvent): ActiveStudioJob => ({
  ...job,
  startedClientAt: Date.now() - job.elapsedMs,
});

/**
 * The page's only source of engine health, voices and jobs. Studio's server watches the
 * engine and sends what it sees in order; the page never asks the engine itself, so no
 * two answers can disagree.
 */
export function openEngineLink(
  actions: StudioActions,
  {
    open = () => new EventSource("/api/_events") as EventStream,
    askRefresh = () => fetch("/api/_refresh", { method: "POST" }),
  } = {},
) {
  /** Ask the server to look at the engine now. What it sees comes back as events. */
  const ask = async () => {
    const res = await askRefresh().catch(() => null);
    if (res?.status === 401) actions.lockedOut();
    else if (!res?.ok) actions.healthReceived({ online: false, health: null });
    actions.refreshSettled();
  };

  const connect = () => {
    const stream = open();
    const on = <K extends keyof StudioEvents>(
      type: K,
      receive: (data: StudioEvents[K]) => void,
    ) =>
      stream.addEventListener(type, (e) =>
        receive(JSON.parse((e as MessageEvent<string>).data)),
      );
    on("connected", actions.connected);
    on("health", actions.healthReceived);
    on("voices", (list) =>
      list.error
        ? actions.voicesFailed(list.error)
        : actions.voicesLoaded(list),
    );
    on("job", (job) => actions.jobReceived(toActiveJob(job)));
    // The browser reconnects by itself, but not after a refusal: find out why.
    stream.addEventListener("error", () => {
      if (stream.readyState === CLOSED) void ask();
    });
    return stream;
  };

  let stream = connect();
  return {
    /** Look at the engine again, over a new stream when the browser gave up on this one. */
    refresh: () => {
      actions.refreshStarted();
      if (stream.readyState === CLOSED) stream = connect();
      return ask();
    },
    close: () => stream.close(),
  };
}

export type EngineLink = ReturnType<typeof openEngineLink>;

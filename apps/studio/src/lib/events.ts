import type { ElevenLabsVoice, HealthResponse } from "@yappr/sdk/speech";
import { useEffect, useRef, useState } from "react";
import type {
  StudioHealthEvent,
  StudioJobEvent,
  StudioVoicesEvent,
} from "./event-types.js";

export type SseStatus = "live" | "reconnecting" | "offline";

export interface ActiveStudioJob extends StudioJobEvent {
  startedClientAt: number;
}

interface UseStudioEventsOptions {
  onServerUrl?: (url: string) => void;
  onHealth?: (online: boolean, health: HealthResponse | null) => void;
  onVoices?: (voices: ElevenLabsVoice[]) => void;
  onVoicesError?: (message: string) => void;
}

export function useStudioEvents(options: UseStudioEventsOptions) {
  const [sseStatus, setSseStatus] = useState<SseStatus>("reconnecting");
  const [activeJob, setActiveJob] = useState<ActiveStudioJob | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [lastJob, setLastJob] = useState<StudioJobEvent | null>(null);

  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  // Live 100ms stopwatch while a job is in flight
  useEffect(() => {
    if (!activeJob) {
      setLiveElapsedMs(0);
      return;
    }
    setLiveElapsedMs(Math.max(activeJob.elapsedMs, 0));
    const timer = setInterval(() => {
      setLiveElapsedMs(Date.now() - activeJob.startedClientAt);
    }, 100);
    return () => clearInterval(timer);
  }, [activeJob]);

  useEffect(() => {
    if (typeof EventSource === "undefined") {
      setSseStatus("offline");
      return;
    }

    const source = new EventSource("/api/_events");

    source.addEventListener("connected", (e) => {
      setSseStatus("live");
      try {
        const data = JSON.parse((e as MessageEvent).data) as {
          serverUrl?: string;
          activeJobIds?: string[];
        };
        if (data.serverUrl) callbacksRef.current.onServerUrl?.(data.serverUrl);
        // Reconcile after a reconnect: drop a job that finished while we were away.
        const live = data.activeJobIds;
        if (Array.isArray(live)) {
          setActiveJob((prev) =>
            prev && !live.includes(prev.id) ? null : prev,
          );
        }
      } catch {
        // ignore malformed payload
      }
    });

    source.addEventListener("health", (e) => {
      setSseStatus("live");
      try {
        const data = JSON.parse((e as MessageEvent).data) as StudioHealthEvent;
        callbacksRef.current.onHealth?.(
          data.online,
          (data.health as HealthResponse | null) ?? null,
        );
      } catch {
        // ignore malformed payload
      }
    });

    source.addEventListener("voices", (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as StudioVoicesEvent;
        if (data.error) {
          callbacksRef.current.onVoicesError?.(data.error);
        } else if (Array.isArray(data.voices)) {
          callbacksRef.current.onVoices?.(data.voices as ElevenLabsVoice[]);
        }
      } catch {
        // ignore malformed payload
      }
    });

    source.addEventListener("job", (e) => {
      try {
        const job = JSON.parse((e as MessageEvent).data) as StudioJobEvent;
        if (job.phase === "started") {
          setActiveJob({
            ...job,
            startedClientAt: Date.now() - job.elapsedMs,
          });
        } else if (job.phase === "running" || job.phase === "streaming") {
          setActiveJob((prev) => ({
            ...job,
            startedClientAt:
              prev?.id === job.id
                ? prev.startedClientAt
                : Date.now() - job.elapsedMs,
          }));
        } else {
          setActiveJob((prev) => (prev?.id === job.id ? null : prev));
          setLastJob(job);
        }
      } catch {
        // ignore malformed payload
      }
    });

    source.onerror = () => {
      setSseStatus(
        source.readyState === EventSource.CLOSED ? "offline" : "reconnecting",
      );
    };

    return () => {
      source.close();
    };
  }, []);

  return { sseStatus, activeJob, liveElapsedMs, lastJob };
}

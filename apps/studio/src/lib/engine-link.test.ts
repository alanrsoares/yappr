import { describe, expect, it } from "bun:test";
import { createContainer } from "@re-reduced/react";
import type { HealthResponse } from "@yappr/sdk/speech";
import { studioContainer } from "../state/studio.js";
import { openEngineLink } from "./engine-link.js";

const health = { tts: "ready", stt: "ready" } as HealthResponse;

class FakeStream extends EventTarget {
  readyState = 1;
  close() {
    this.readyState = 2;
  }
  send(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  /** What a browser does when the server refuses the stream. */
  refuse() {
    this.readyState = 2;
    this.dispatchEvent(new Event("error"));
  }
}

function setup(refresh: () => Promise<Response>) {
  const streams: FakeStream[] = [];
  const store = createContainer(studioContainer);
  const link = openEngineLink(store.actions, {
    open: () => {
      const stream = new FakeStream();
      streams.push(stream);
      return stream as unknown as EventSource;
    },
    askRefresh: refresh,
  });
  const send = (type: string, data: unknown) =>
    streams.at(-1)?.send(type, data);
  return { store, link, streams, send };
}

const done = async () => new Response(null, { status: 204 });

describe("engine link", () => {
  it("is loading until the voices arrive", () => {
    const { store, send } = setup(done);
    send("connected", { serverUrl: "http://gpu:8000", activeJobIds: [] });
    send("health", { online: true, health });
    expect(store.get("loading")).toBe(true);
    send("voices", {
      voices: [
        { voice_id: "af_alloy", name: "Alloy", source: "engine" },
        { voice_id: "af_aoede", name: "Aoede", source: "engine" },
      ],
      defaultId: "af_aoede",
    });
    expect(store.get("loading")).toBe(false);
    expect(store.get("serverUrl")).toBe("http://gpu:8000");
    expect(store.get("selectedVoiceId")).toBe("af_aoede");
  });

  it("shows why the voices did not load", () => {
    const { store, send } = setup(done);
    send("voices", { voices: [], error: "update the server" });
    expect(store.get("voicesError")).toBe("update the server");
    expect(store.get("loading")).toBe(false);
  });

  it("recovers by itself after a refresh that failed", async () => {
    const { store, link, send } = setup(async () => {
      throw new TypeError("network");
    });
    send("health", { online: true, health });
    await link.refresh();
    expect(store.get("offline")).toBe(true);
    send("health", { online: true, health });
    expect(store.get("offline")).toBe(false);
  });

  it("finds out that the page lost its launch secret", async () => {
    const { store, streams } = setup(
      async () => new Response(null, { status: 401 }),
    );
    streams[0]?.refuse();
    await Bun.sleep(0);
    expect(store.get("locked")).toBe(true);
    expect(streams).toHaveLength(1);
  });

  it("opens a new stream on refresh after the browser gave up", async () => {
    const { store, link, streams, send } = setup(done);
    streams[0]?.refuse();
    await link.refresh();
    expect(streams).toHaveLength(2);
    send("health", { online: true, health });
    expect(store.get("health")).toEqual(health);
    link.close();
    expect(streams[1]?.readyState).toBe(2);
  });
});

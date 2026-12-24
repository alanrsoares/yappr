import { describe, expect, it } from "bun:test";
import { createContainer } from "@re-reduced/react";
import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import { type ActiveStudioJob, studioContainer } from "./studio.js";

const list = (...ids: string[]) => ({
  voices: ids.map(
    (id): ElevenLabsVoice => ({ voice_id: id, name: id, source: "engine" }),
  ),
});

const job = (
  id: string,
  phase: ActiveStudioJob["phase"],
  startedClientAt = 0,
): ActiveStudioJob => ({
  id,
  kind: "synthesize",
  label: id,
  phase,
  elapsedMs: 0,
  bytes: 0,
  ts: 0,
  startedClientAt,
});

const take = (id: string) => ({
  id,
  text: "Hello",
  voiceId: null,
  voiceName: "Unsaved design",
  speed: 1,
  engine: "breeze",
  blob: new Blob(),
  url: `blob:${id}`,
  duration: 1,
  peaks: [],
});

describe("studio container", () => {
  it("never gives a new take the number of a removed one", () => {
    const store = createContainer(studioContainer);
    store.actions.takeAdded(take("a"));
    store.actions.takeAdded(take("b"));
    store.actions.takeRemoved("b");
    store.actions.takeAdded(take("c"));
    expect(store.get("takes").map((t) => t.index)).toEqual([3, 1]);
  });

  it("puts saved takes under the ones made since, which count on from them", () => {
    const store = createContainer(studioContainer);
    store.actions.takeAdded(take("new"));
    const saved = [
      { ...take("b"), index: 7 },
      { ...take("a"), index: 3 },
    ];
    store.actions.takesRestored(saved);
    store.actions.takesRestored(saved);
    store.actions.takeAdded(take("newest"));
    expect(store.get("takes").map((t) => [t.id, t.index])).toEqual([
      ["newest", 9],
      ["new", 8],
      ["b", 7],
      ["a", 3],
    ]);
  });

  it("gives word timings to the take and to the player that holds it", () => {
    const store = createContainer(studioContainer);
    store.actions.takeAdded(take("a"));
    store.actions.takeTimed({ id: "a", starts: [0, 1] });
    expect(store.get("takes")[0]?.starts).toEqual([0, 1]);
    expect(store.get("track")).toBeNull();
    store.actions.trackLoaded({
      id: "a",
      label: "a",
      voiceId: null,
      peaks: [],
      url: "blob:a",
      filename: "a.wav",
    });
    store.actions.takeTimed({ id: "b", starts: [5] });
    expect(store.get("track")?.starts).toBeUndefined();
    store.actions.takeTimed({ id: "a", starts: [0, 2] });
    expect(store.get("track")?.starts).toEqual([0, 2]);
  });

  it("clears the player only when its own take is removed", () => {
    const store = createContainer(studioContainer);
    store.actions.takeAdded(take("a"));
    store.actions.takeAdded(take("b"));
    store.actions.trackLoaded({
      id: "a",
      label: "a",
      voiceId: null,
      peaks: [],
      url: "blob:a",
      filename: "a.wav",
    });
    store.actions.durationLoaded(30);
    store.actions.timeUpdated(12);
    store.actions.playingChanged(true);
    const transport = () => ({
      track: store.get("track")?.id ?? null,
      isPlaying: store.get("isPlaying"),
      currentTime: store.get("currentTime"),
      duration: store.get("duration"),
    });

    store.actions.takeRemoved("b");
    expect(transport()).toEqual({
      track: "a",
      isPlaying: true,
      currentTime: 12,
      duration: 30,
    });
    store.actions.takeRemoved("a");
    expect(transport()).toEqual({
      track: null,
      isPlaying: false,
      currentTime: 0,
      duration: 0,
    });
  });

  it("gives a saved design its voice in the takes and in the player", () => {
    const store = createContainer(studioContainer);
    store.actions.takeAdded(take("a"));
    store.actions.trackLoaded({
      id: "a",
      label: "Unsaved design",
      voiceId: null,
      peaks: [],
      url: "blob:a",
      filename: "a.wav",
    });
    store.actions.takeSaved({ id: "a", voiceId: "v1", voiceName: "Nora" });
    expect(store.get("takes")[0]).toMatchObject({
      voiceId: "v1",
      voiceName: "Nora",
    });
    expect(store.get("track")).toMatchObject({ voiceId: "v1", label: "Nora" });
  });

  it("keeps the selection, else takes the engine's default, else the first voice", () => {
    const store = createContainer(studioContainer);
    store.actions.voicesLoaded({ ...list("a", "b", "c"), defaultId: "b" });
    expect(store.get("selectedVoiceId")).toBe("b");
    store.actions.voiceSelected("c");
    store.actions.voicesLoaded({ ...list("a", "b", "c"), defaultId: "b" });
    expect(store.get("selectedVoiceId")).toBe("c");
    store.actions.voicesLoaded({ ...list("x", "y"), defaultId: "gone" });
    expect(store.get("selectedVoiceId")).toBe("x");
  });

  it("applies a requested selection once, to the first list that has it", () => {
    const store = createContainer(studioContainer);
    store.actions.voicesLoaded(list("a"));
    store.actions.selectionRequested("new");
    // A racing list without the new voice keeps the pending request.
    store.actions.voicesLoaded(list("a"));
    expect(store.get("selectedVoiceId")).toBe("a");
    store.actions.voicesLoaded(list("a", "new"));
    expect(store.get("selectedVoiceId")).toBe("new");
    store.actions.voiceSelected("a");
    store.actions.voicesLoaded(list("a", "new"));
    expect(store.get("selectedVoiceId")).toBe("a");
  });

  it("selects a saved voice whose list came first", () => {
    const store = createContainer(studioContainer);
    store.actions.voicesLoaded(list("a", "new"));
    store.actions.selectionRequested("new");
    expect(store.get("selectedVoiceId")).toBe("new");
  });

  it("drops a deleted voice and clears its selection", () => {
    const store = createContainer(studioContainer);
    store.actions.voicesLoaded(list("a", "b"));
    store.actions.voiceDeleted("a");
    expect(store.get("voices").map((v) => v.voice_id)).toEqual(["b"]);
    expect(store.get("selectedVoiceId")).toBeNull();
  });

  it("keeps two jobs in the order they started, each with its own clock", () => {
    const store = createContainer(studioContainer);
    store.actions.jobReceived(job("one", "started", 100));
    store.actions.jobReceived(job("two", "started", 200));
    store.actions.jobReceived(job("two", "running", 205));
    store.actions.jobReceived(job("one", "running", 107));
    const shown = () => store.get("jobs").map((j) => [j.id, j.startedClientAt]);
    expect(shown()).toEqual([
      ["one", 100],
      ["two", 200],
    ]);
    store.actions.jobReceived(job("one", "done"));
    expect(shown()).toEqual([["two", 200]]);
    // It ended while this page was away.
    store.actions.connected({ serverUrl: "http://a", activeJobIds: [] });
    expect(shown()).toEqual([]);
  });

  it("counts a finished job, but not a failed one, as proof of a live engine", () => {
    const store = createContainer(studioContainer);
    store.actions.healthReceived({ online: false, health: null });
    store.actions.jobReceived(job("one", "started"));
    store.actions.jobReceived(job("one", "error"));
    expect(store.get("offline")).toBe(true);
    store.actions.jobReceived(job("two", "done"));
    expect(store.get("offline")).toBe(false);
  });

  it("resets transport position when a track loads", () => {
    const store = createContainer(studioContainer);
    store.actions.timeUpdated(12);
    store.actions.durationLoaded(30);
    store.actions.trackLoaded({
      id: "t",
      label: "t",
      voiceId: null,
      peaks: [],
      url: "blob:t",
      filename: "t.wav",
    });
    expect(store.get("currentTime")).toBe(0);
    expect(store.get("duration")).toBe(0);
  });
});

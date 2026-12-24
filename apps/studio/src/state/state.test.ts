import { describe, expect, it } from "bun:test";
import { createFormStore } from "@re-reduced/form";
import { createContainer } from "@re-reduced/react";
import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import { cloneSessionContainer, defineCloneForm } from "./clone.js";
import { studioContainer } from "./studio.js";

const voice = (voice_id: string) =>
  ({ voice_id, name: voice_id }) as ElevenLabsVoice;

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

  it("keeps the selection while it exists, else selects the first voice", () => {
    const store = createContainer(studioContainer);
    store.actions.voicesLoaded([voice("a"), voice("b")]);
    expect(store.get("selectedVoiceId")).toBe("a");
    store.actions.voiceSelected("b");
    store.actions.voicesLoaded([voice("a"), voice("b")]);
    expect(store.get("selectedVoiceId")).toBe("b");
    store.actions.voicesLoaded([voice("c")]);
    expect(store.get("selectedVoiceId")).toBe("c");
  });

  it("applies a requested selection to the first list that contains it", () => {
    const store = createContainer(studioContainer);
    store.actions.voicesLoaded([voice("a")]);
    store.actions.selectionRequested("new");
    // A racing list without the new voice keeps the pending request.
    store.actions.voicesLoaded([voice("a")]);
    expect(store.get("selectedVoiceId")).toBe("a");
    store.actions.voicesLoaded([voice("a"), voice("new")]);
    expect(store.get("selectedVoiceId")).toBe("new");
    // Consumed: a later list does not re-select it.
    store.actions.voiceSelected("a");
    store.actions.voicesLoaded([voice("a"), voice("new")]);
    expect(store.get("selectedVoiceId")).toBe("a");
  });

  it("drops a deleted voice and clears its selection", () => {
    const store = createContainer(studioContainer);
    store.actions.voicesLoaded([voice("a"), voice("b")]);
    store.actions.voiceDeleted("a");
    expect(store.get("voices").map((v) => v.voice_id)).toEqual(["b"]);
    expect(store.get("selectedVoiceId")).toBeNull();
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

describe("clone session container", () => {
  it("selects at most the default slice of a new source", () => {
    const store = createContainer(cloneSessionContainer);
    const buffer = { duration: 42 } as AudioBuffer;
    store.actions.sourceLoaded({ buffer, peaks: [], label: "a.wav" });
    expect(store.get("startSec")).toBe(0);
    expect(store.get("endSec")).toBe(10);
  });
});

describe("clone form", () => {
  it("rejects a blank voice name without saving", () => {
    let saves = 0;
    const store = createFormStore(
      defineCloneForm(async () => {
        saves++;
        return undefined;
      }),
    );
    store.actions.submit();
    expect(store.get("errors").voiceName).toBe("Enter a name for this voice.");
    expect(store.get("isSubmitting")).toBe(false);
    expect(saves).toBe(0);
  });

  it("saves valid values and surfaces a save failure as the form error", async () => {
    const seen: string[] = [];
    const store = createFormStore(
      defineCloneForm(async (values) => {
        seen.push(values.voiceName);
        return "server said no";
      }),
    );
    store.actions.setField({ name: "voiceName", value: "Mic" });
    store.actions.submit();
    expect(store.get("isSubmitting")).toBe(true);
    await Bun.sleep(0);
    expect(seen).toEqual(["Mic"]);
    expect(store.get("formError")).toBe("server said no");
    expect(store.get("isSubmitting")).toBe(false);
  });
});

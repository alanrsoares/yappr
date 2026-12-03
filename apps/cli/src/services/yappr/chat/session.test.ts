import { describe, expect, it } from "bun:test";
import { isErr, unwrapOk } from "@onrails/result";
import type { ChatTool } from "@yappr/sdk/mcp";

import type { ChatAdapter } from "./provider.js";
import { type ChatOptions, chat } from "./session.js";

const provider = { name: "fake", model: "m", adapter: {} as ChatAdapter };

/** Fake `@tanstack/ai` chat: records its args and yields `chunks`. */
function fakeRun(chunks: object[]) {
  const calls: { args?: Record<string, unknown> } = {};
  const run = ((args: Record<string, unknown>) => {
    calls.args = args;
    return (async function* () {
      yield* chunks;
    })();
  }) as unknown as NonNullable<ChatOptions["run"]>;
  return { run, calls };
}

describe("chat", () => {
  it("streams deltas and returns the full text", async () => {
    const { run, calls } = fakeRun([
      { type: "TEXT_MESSAGE_CONTENT", delta: "Hel" },
      { type: "TEXT_MESSAGE_CONTENT", delta: "" },
      { type: "TEXT_MESSAGE_CONTENT", delta: "lo" },
    ]);
    const updates: string[] = [];
    const out = unwrapOk(
      await chat(provider, "hi", {
        run,
        systemPrompts: ["be brief"],
        messages: [
          { role: "user", content: "prior" },
          { role: "assistant", content: "reply" },
        ],
        onUpdate: (c) => updates.push(c),
      }),
    );
    expect(out).toBe("Hello");
    expect(updates).toEqual(["Hel", "Hello"]);
    expect(calls.args).toMatchObject({
      systemPrompts: ["be brief"],
      messages: [
        { role: "user", content: "prior" },
        { role: "assistant", content: "reply" },
        { role: "user", content: "hi" },
      ],
    });
  });

  it("returns null for an empty reply", async () => {
    const { run } = fakeRun([]);
    expect(unwrapOk(await chat(provider, "hi", { run }))).toBeNull();
  });

  it("turns a RUN_ERROR chunk into an error", async () => {
    const { run } = fakeRun([
      { type: "RUN_ERROR", error: { message: "boom" } },
    ]);
    const r = await chat(provider, "hi", { run });
    expect(isErr(r) && r.error.message).toBe("boom");
  });

  it("bounds the agent loop only when tools are given", async () => {
    const without = fakeRun([]);
    await chat(provider, "hi", { run: without.run });
    expect(without.calls.args?.agentLoopStrategy).toBeUndefined();
    expect(without.calls.args?.systemPrompts).toBeUndefined();

    const withTools = fakeRun([]);
    const tool = { name: "t" } as ChatTool;
    await chat(provider, "hi", { run: withTools.run, tools: [tool] });
    expect(withTools.calls.args?.tools).toEqual([tool]);
    expect(withTools.calls.args?.agentLoopStrategy).toBeFunction();
  });
});

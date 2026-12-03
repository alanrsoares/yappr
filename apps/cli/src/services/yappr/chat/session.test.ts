import { describe, expect, it } from "bun:test";
import { isErr, okAsync, unwrapOk } from "@onrails/result";

import type { ChatAdapter } from "./provider.js";
import type { ChatRuntime } from "./runtime.js";
import { chat } from "./session.js";

const provider = { name: "fake", model: "m", adapter: {} as ChatAdapter };

function fakeRuntime(chunks: object[]) {
  const calls = { closed: 0, args: undefined as unknown };
  const runtime = {
    createMcpManager: () => ({
      loadConfigAndGetStatuses: () => okAsync([]),
      getTanStackTools: () => [],
      close: async () => {
        calls.closed++;
      },
    }),
    tanstackChat: ((args: unknown) => {
      calls.args = args;
      return (async function* () {
        yield* chunks;
      })();
    }) as unknown as ChatRuntime["tanstackChat"],
  } as ChatRuntime;
  return { runtime, calls };
}

describe("chat", () => {
  it("streams deltas, returns the full text and closes MCP", async () => {
    const { runtime, calls } = fakeRuntime([
      { type: "TEXT_MESSAGE_CONTENT", delta: "Hel" },
      { type: "TEXT_MESSAGE_CONTENT", delta: "lo" },
    ]);
    const updates: string[] = [];
    const out = unwrapOk(
      await chat(provider, "hi", {
        runtime,
        systemPrompts: ["be brief"],
        onUpdate: (c) => updates.push(c),
      }),
    );
    expect(out).toBe("Hello");
    expect(updates).toEqual(["Hel", "Hello"]);
    expect(calls.closed).toBe(1);
    expect(calls.args).toMatchObject({
      systemPrompts: ["be brief"],
      messages: [{ role: "user", content: "hi" }],
    });
  });

  it("turns a RUN_ERROR chunk into an error and still closes MCP", async () => {
    const { runtime, calls } = fakeRuntime([
      { type: "RUN_ERROR", error: { message: "boom" } },
    ]);
    const r = await chat(provider, "hi", { runtime });
    expect(isErr(r) && r.error.message).toBe("boom");
    expect(calls.closed).toBe(1);
  });
});

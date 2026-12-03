import { describe, expect, it } from "bun:test";
import { isErr, isOk } from "@onrails/result";

import { type ChatAdapter, resolveChatProvider } from "./provider.js";

const fake = (tag: string) => tag as unknown as ChatAdapter;
const factories = {
  ollama: (model: string, host?: string) => fake(`ollama:${model}@${host}`),
  openrouter: (model: string, key: string) => fake(`or:${model}:${key}`),
};

describe("resolveChatProvider", () => {
  it.each([
    [{}, {}, "ollama:qwen2.5:14b@undefined"],
    [
      { model: "llama3" },
      { OLLAMA_HOST: "http://h:1" },
      "ollama:llama3@http://h:1",
    ],
    [{}, { OLLAMA_HOST: "  " }, "ollama:qwen2.5:14b@undefined"],
    [
      { provider: "openrouter", model: "a/b" },
      { OPENROUTER_API_KEY: "k" },
      "or:a/b:k",
    ],
  ])("%o + env %o → %s", (flags, env, adapter) => {
    const r = resolveChatProvider({ ...flags, env }, factories);
    expect(isOk(r) && r.value.adapter).toBe(fake(adapter));
  });

  it.each([
    [{ provider: "openrouter" }, { OPENROUTER_API_KEY: "k" }, "--model"],
    [{ provider: "openrouter", model: "a/b" }, {}, "OPENROUTER_API_KEY"],
    [
      { provider: "openrouter", model: "a/b" },
      { OPENROUTER_API_KEY: " " },
      "OPENROUTER_API_KEY",
    ],
    [{ provider: "nope" }, {}, "Unknown --provider"],
    [{ provider: "toString" }, {}, "Unknown --provider"],
  ])("%o + env %o → ConfigError mentioning %s", (flags, env, needle) => {
    const r = resolveChatProvider({ ...flags, env }, factories);
    expect(isErr(r) && r.error.kind).toBe("ConfigError");
    expect(isErr(r) && r.error.message).toContain(needle);
  });
});

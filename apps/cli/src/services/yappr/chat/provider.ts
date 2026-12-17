import { err, ok, type Result } from "@onrails/result";
import type { chat as tanstackChat } from "@tanstack/ai";
import { createOllamaChat } from "@tanstack/ai-ollama";
import { createOpenRouterText } from "@tanstack/ai-openrouter";
import type { TaggedError } from "@yappr/lib/result";

/** A bad --provider, missing --model or missing credential. */
export type ConfigError = TaggedError<"ConfigError">;

/** The adapter shape `@tanstack/ai`'s `chat` accepts. */
export type ChatAdapter = Parameters<typeof tanstackChat>[0]["adapter"];

export interface ChatProvider {
  name: string;
  model: string;
  adapter: ChatAdapter;
}

export interface ProviderInput {
  provider?: string | undefined;
  model?: string | undefined;
  env: Record<string, string | undefined>;
}

export interface AdapterFactories {
  ollama: (model: string, host?: string) => ChatAdapter;
  openrouter: (model: string, apiKey: string) => ChatAdapter;
}

const defaultFactories: AdapterFactories = {
  ollama: (model, host) => createOllamaChat(model, host),
  // OpenRouter model ids are user-configured; the adapter's union is autocomplete-only.
  openrouter: (model, apiKey) =>
    createOpenRouterText(
      model as Parameters<typeof createOpenRouterText>[0],
      apiKey,
    ),
};

const configError = (message: string): ConfigError => ({
  kind: "ConfigError",
  message,
});

const blankToUndefined = (v: string | undefined) => v?.trim() || undefined;

type Resolve = (
  model: string | undefined,
  env: ProviderInput["env"],
  factories: AdapterFactories,
) => Result<ChatProvider, ConfigError>;

export const DEFAULT_OLLAMA_MODEL = "qwen2.5:14b";

const PROVIDERS: Record<string, Resolve> = {
  ollama: (model = DEFAULT_OLLAMA_MODEL, env, f) =>
    ok({
      name: "ollama",
      model,
      adapter: f.ollama(model, blankToUndefined(env.OLLAMA_HOST)),
    }),
  openrouter: (model, env, f) => {
    if (!model)
      return err(configError("--provider openrouter needs --model <id>."));
    const apiKey = blankToUndefined(env.OPENROUTER_API_KEY);
    if (!apiKey)
      return err(
        configError("--provider openrouter needs OPENROUTER_API_KEY."),
      );
    return ok({
      name: "openrouter",
      model,
      adapter: f.openrouter(model, apiKey),
    });
  },
};

/** Turn --provider, --model and env into a ready chat adapter, or a ConfigError. No IO. */
export function resolveChatProvider(
  { provider = "ollama", model, env }: ProviderInput,
  factories: AdapterFactories = defaultFactories,
): Result<ChatProvider, ConfigError> {
  const resolve = Object.hasOwn(PROVIDERS, provider)
    ? PROVIDERS[provider]
    : undefined;
  if (!resolve)
    return err(
      configError(`Unknown --provider ${provider}. Use ollama or openrouter.`),
    );
  return resolve(blankToUndefined(model), env, factories);
}

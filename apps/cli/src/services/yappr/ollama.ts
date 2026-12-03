import ollama, { Ollama } from "ollama";

const DEFAULT_OLLAMA_URL = "http://localhost:11434";

export function getOllamaClient(baseUrl?: string): Ollama {
  const url = baseUrl?.trim() || DEFAULT_OLLAMA_URL;
  return url === DEFAULT_OLLAMA_URL
    ? (ollama as Ollama)
    : new Ollama({ host: url });
}

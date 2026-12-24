import { isErr, trySync } from "@onrails/result";

/** Write to local storage. Returns why the browser refused, or null: a full one throws. */
export function remember(key: string, value: string) {
  const saved = trySync(() => localStorage.setItem(key, value));
  return isErr(saved) ? saved.error.message : null;
}

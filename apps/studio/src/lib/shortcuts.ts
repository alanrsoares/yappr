import type { Workspace } from "../components/top-bar.js";

export type Shortcut =
  | { do: "main" | "escape" | "play" | "record" | "help" | "filter" }
  | { do: "workspace"; to: Workspace }
  | { do: "take"; step: 1 | -1 };

interface KeyPress {
  key: string;
  /** Command or Control is down. */
  command: boolean;
  alt: boolean;
  /** Focus is in a text field, where plain keys type. */
  typing: boolean;
  /** Focus is on a control that uses Space itself. */
  onControl: boolean;
}

const PLAIN: Record<string, Shortcut> = {
  "1": { do: "workspace", to: "speak" },
  "2": { do: "workspace", to: "clone" },
  "3": { do: "workspace", to: "design" },
  "/": { do: "filter" },
  "?": { do: "help" },
  "[": { do: "take", step: 1 },
  "]": { do: "take", step: -1 },
  r: { do: "record" },
};

/** What a key press means on the page, or `null` when the page must leave it alone. */
export function shortcutFor(press: KeyPress): Shortcut | null {
  if (press.key === "Escape") return { do: "escape" };
  if (press.command) return press.key === "Enter" ? { do: "main" } : null;
  if (press.alt || press.typing) return null;
  if (press.key === " ") return press.onControl ? null : { do: "play" };
  return PLAIN[press.key.toLowerCase()] ?? null;
}

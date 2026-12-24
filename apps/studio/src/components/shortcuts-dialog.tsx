import type { FC } from "react";
import { useEffect, useRef } from "react";
import { Button, Kbd } from "./ui.js";

const ROWS: [string[], string][] = [
  [["1", "2", "3"], "Go to Speak, Clone or Design"],
  [["⌘⏎"], "Speak, save the clone, or render a design"],
  [["Space"], "Play or pause"],
  [["[", "]"], "Play the previous or next take"],
  [["/"], "Filter voices, then ↑ ↓ to choose"],
  [["R"], "Start or stop recording in Clone"],
  [["Esc"], "Leave a field, or discard a recording"],
  [["?"], "Show this list"],
];

export const ShortcutsDialog: FC<{ onClose: () => void }> = ({ onClose }) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      aria-labelledby="shortcuts-title"
      className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border border-line bg-panel p-6 text-ink backdrop:bg-black/60"
      onClose={onClose}
      ref={ref}
    >
      <h2 className="mb-4 text-lg font-semibold" id="shortcuts-title">
        Keyboard shortcuts
      </h2>
      <dl className="mb-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5">
        {ROWS.map(([keys, action]) => (
          <div className="contents" key={action}>
            <dt className="flex gap-1">
              {keys.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
            </dt>
            <dd>{action}</dd>
          </div>
        ))}
      </dl>
      <form method="dialog">
        <Button type="submit">Close</Button>
      </form>
    </dialog>
  );
};

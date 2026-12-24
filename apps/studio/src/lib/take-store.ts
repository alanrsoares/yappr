import { isErr, type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import type { Take } from "../state/studio.js";

export type TakeStoreError = TaggedError<"TakeStoreError">;

const toStoreError = tagError("TakeStoreError");

/** An object URL ends with the page, so it is made again on load. */
type SavedTake = Omit<Take, "url">;

const settled = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const openStore = async (mode: IDBTransactionMode) => {
  const request = indexedDB.open("yappr-studio", 1);
  request.onupgradeneeded = () =>
    request.result.createObjectStore("takes", { keyPath: "id" });
  const db = await settled(request);
  const transaction = db.transaction("takes", mode);
  const done = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => {
      const { message, name } = transaction.error ?? {};
      // A full disk can come without a message.
      reject(new Error(message || name || "the browser stopped the write"));
    };
  }).finally(() => db.close());
  return { store: transaction.objectStore("takes"), done };
};

/** What to write so that a store holding `kept` holds `takes`. */
export const takeChanges = (kept: readonly Take[], takes: readonly Take[]) => ({
  put: takes.filter((take) => !kept.includes(take)),
  remove: kept
    .filter(({ id }) => !takes.some((take) => take.id === id))
    .map(({ id }) => id),
});

/** The takes that this browser keeps, newest first. */
export const loadTakes = (): ResultAsync<Take[], TakeStoreError> =>
  tryAsync(async () => {
    const { store, done } = await openStore("readonly");
    const [saved] = await Promise.all([
      settled<SavedTake[]>(store.getAll()),
      done,
    ]);
    return saved
      .sort((a, b) => b.index - a.index)
      .map((take) => ({ ...take, url: URL.createObjectURL(take.blob) }));
  }, toStoreError);

const saveTakes = ({
  put,
  remove,
}: ReturnType<typeof takeChanges>): ResultAsync<void, TakeStoreError> =>
  tryAsync(async () => {
    const { store, done } = await openStore("readwrite");
    for (const { url: _, ...take } of put) store.put(take);
    for (const id of remove) store.delete(id);
    await done;
  }, toStoreError);

/**
 * Keeps the store equal to the newest list of takes, one write at a time: a take that is
 * removed while it is being saved must be deleted after that save. `report` hears why a
 * write failed, or null.
 */
export function takeKeeper(
  report: (error: string | null) => void,
  save = saveTakes,
) {
  let kept: readonly Take[] | null = null;
  let latest: readonly Take[] = [];
  let writing = false;
  return {
    /** The takes that the store holds. Nothing is written before they are known. */
    loaded(saved: readonly Take[]) {
      kept ??= saved;
    },
    async changed(takes: readonly Take[]) {
      latest = takes;
      if (writing) return;
      writing = true;
      while (kept) {
        const target = latest;
        const changes = takeChanges(kept, target);
        if (changes.put.length + changes.remove.length === 0) break;
        const saved = await save(changes);
        report(isErr(saved) ? saved.error.message : null);
        if (!isErr(saved)) kept = target;
        // The next change tries a failed write again.
        else if (latest === target) break;
      }
      writing = false;
    },
  };
}

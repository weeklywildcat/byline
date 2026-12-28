import type { ProposedChange } from "@byline/editor/passages";

/**
 * Saves what one person suggests, as they type
 * (docs/collaborative-writing.md#suggesting). It always sends everything they
 * currently suggest, one request at a time, so a lost or repeated request
 * leaves nothing behind. What isn't stored yet is kept here, not in the
 * editor, so it survives Payload remounting the editor.
 */
export type SuggestionSource = {
  changes: () => ProposedChange[];
  conflicts: () => ProposedChange[];
  clearConflicts: (stored: readonly ProposedChange[]) => void;
  drop: (changes: readonly ProposedChange[]) => void;
  subscribe: (listener: () => void) => () => void;
};
/** What became of the changes sent, by their place in the list. */
export type SavedSuggestions = { decided: Array<{ index: number; status: string }>; conflicted: number[] };
export type SyncState = { state: "saved" | "saving" } | { state: "failed"; message: string };
export type SuggestionSync = ReturnType<typeof createSuggestionSync>;

type Options = {
  save: (changes: ProposedChange[]) => Promise<SavedSuggestions>;
  /** An editor turned some of these down. */
  onRejected?: (count: number) => void;
  /** Trying again won't help until the person changes something (too long, no access). */
  isFinal?: (error: unknown) => boolean;
  delay?: number;
  retryDelay?: number;
};

export function createSuggestionSync({ save, onRejected, isFinal = () => false, delay = 800, retryDelay = 3000 }: Options) {
  let source: SuggestionSource | null = null;
  let detach: (() => void) | null = null;
  let kept: ProposedChange[] = [];
  let stored = "[]";
  let ask = false;
  let running: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let state: SyncState = { state: "saved" };
  let disposed = false;
  const listeners = new Set<() => void>();

  const read = () => {
    if (source) kept = [...source.changes(), ...source.conflicts()];
    return kept;
  };
  const dirty = () => JSON.stringify(read()) !== stored;
  const set = (next: SyncState) => {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const plan = (wait: number) => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void send().catch(() => undefined); }, wait);
  };
  const changed = () => {
    if (!dirty()) return;
    set({ state: "saving" });
    plan(delay);
  };

  async function once() {
    const from = source;
    const sent = read();
    const conflicts = new Set(from?.conflicts() ?? []);
    const said = JSON.stringify(sent);
    ask = false;
    const result = await save(sent);
    stored = said;
    failures = 0;
    if (!from || from !== source) return;
    const decided = new Map(result.decided.map((entry) => [entry.index, entry.status]));
    // An editor settles these now. One the server could still place stays here, or the next save would withdraw it.
    from.clearConflicts(sent.filter((change, index) => conflicts.has(change) && (result.conflicted.includes(index) || decided.has(index))));
    const rejected = sent.filter((change, index) => decided.get(index) === "rejected" && !conflicts.has(change));
    if (rejected.length) {
      from.drop(rejected);
      onRejected?.(rejected.length);
    }
  }

  function send(): Promise<void> {
    if (running) return running;
    if (timer) { clearTimeout(timer); timer = null; }
    const work = (async () => {
      try {
        while (!disposed && (ask || dirty())) {
          set({ state: "saving" });
          await once();
        }
        set({ state: "saved" });
      } catch (error) {
        failures += 1;
        set({ state: "failed", message: error instanceof Error ? error.message : "Your suggestions couldn't be saved." });
        if (!isFinal(error)) plan(Math.min(retryDelay * 2 ** (failures - 1), 30_000));
        throw error;
      }
    })();
    // Cleared after it is set, even when there was nothing to send and it finished at once.
    const mine = work.finally(() => { if (running === mine) running = null; });
    running = mine;
    return mine;
  }

  return {
    state: () => state,
    /** What this person suggests now, stored or not: what the next editor starts with. */
    current: () => [...read()],
    /** Start over from what the server has. */
    reset(changes: readonly ProposedChange[]) {
      kept = [...changes];
      stored = JSON.stringify(kept);
      failures = 0;
      set({ state: "saved" });
    },
    attach(next: SuggestionSource | null) {
      read();
      detach?.();
      detach = null;
      source = next;
      if (!next) return;
      // The draft may have moved while no editor was open; how the copy now reads is where we start.
      detach = next.subscribe(changed);
      changed();
    },
    /** Someone decided on a suggestion: ask what became of ours. */
    recheck() {
      if (!read().length) return;
      ask = true;
      plan(150);
    },
    /** Resolves once everything suggested so far is stored. */
    async flush() {
      if (running) await running.catch(() => undefined);
      if (ask || dirty()) await send();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** On while the screen is mounted. React may mount, unmount and mount it again with the same saver. */
    start() {
      disposed = false;
      if (dirty()) plan(delay);
      return () => {
        disposed = true;
        if (timer) { clearTimeout(timer); timer = null; }
      };
    }
  };
}

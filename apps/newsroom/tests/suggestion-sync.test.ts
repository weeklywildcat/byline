import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposedChange } from "@byline/editor/passages";
import { createSuggestionSync, type SavedSuggestions, type SuggestionSource } from "../src/ui/collab/suggestion-sync";

const change = (text: string): ProposedChange => ({ passages: ["1:1"], after: null, base: [{ type: "paragraph", text: "was" }], proposed: [{ type: "paragraph", text }] });
const fine: SavedSuggestions = { decided: [], conflicted: [] };

function editor(initial: ProposedChange[] = []) {
  let changes = initial;
  let conflicts: ProposedChange[] = [];
  const listeners = new Set<() => void>();
  const say = () => { for (const listener of listeners) listener(); };
  const source: SuggestionSource = {
    changes: () => changes, conflicts: () => conflicts,
    clearConflicts: (list) => { conflicts = conflicts.filter((entry) => !list.includes(entry)); },
    drop: (list) => { changes = changes.filter((entry) => !list.includes(entry)); say(); },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }
  };
  return { source, type: (...next: ProposedChange[]) => { changes = next; say(); }, conflict: (...next: ProposedChange[]) => { conflicts = next; changes = []; say(); }, now: () => ({ changes, conflicts }) };
}

describe("saving suggestions as they are typed", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("saves once typing pauses, with everything suggested so far", async () => {
    const save = vi.fn(async () => fine);
    const sync = createSuggestionSync({ save });
    const page = editor();
    sync.attach(page.source);
    page.type(change("a"));
    page.type(change("ab"));
    expect(sync.state().state).toBe("saving");
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith([change("ab")]);
    expect(sync.state().state).toBe("saved");
  });

  it("sends what was typed during a save afterwards, one request at a time", async () => {
    let finish: (value: SavedSuggestions) => void = () => undefined;
    const save = vi.fn(() => new Promise<SavedSuggestions>((resolve) => { finish = resolve; }));
    const sync = createSuggestionSync({ save });
    const page = editor();
    sync.attach(page.source);
    page.type(change("a"));
    await vi.advanceTimersByTimeAsync(1000);
    page.type(change("ab"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
    finish(fine);
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenLastCalledWith([change("ab")]);
    finish(fine);
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.state().state).toBe("saved");
  });

  it("keeps unsaved words through a failure and an editor remount, then sends them", async () => {
    const save = vi.fn<() => Promise<SavedSuggestions>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(fine);
    const sync = createSuggestionSync({ save });
    const page = editor();
    sync.attach(page.source);
    page.type(change("kept"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.state()).toEqual({ state: "failed", message: "offline" });
    sync.attach(null);
    expect(sync.current()).toEqual([change("kept")]);
    sync.attach(editor(sync.current()).source);
    await vi.advanceTimersByTimeAsync(4000);
    expect(save).toHaveBeenLastCalledWith([change("kept")]);
    expect(sync.state().state).toBe("saved");
  });

  it("takes a turned-down suggestion out and says so", async () => {
    const onRejected = vi.fn();
    const save = vi.fn<() => Promise<SavedSuggestions>>().mockResolvedValueOnce(fine).mockResolvedValueOnce({ decided: [{ index: 0, status: "rejected" }], conflicted: [] }).mockResolvedValue(fine);
    const sync = createSuggestionSync({ save, onRejected });
    const page = editor();
    sync.attach(page.source);
    page.type(change("a"), change("b"));
    await vi.advanceTimersByTimeAsync(1000);
    sync.recheck();
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.now().changes).toEqual([change("b")]);
    expect(onRejected).toHaveBeenCalledWith(1);
  });

  it("lets go of a conflict only once the server holds it as one", async () => {
    const save = vi.fn<() => Promise<SavedSuggestions>>().mockResolvedValueOnce(fine).mockResolvedValue({ decided: [], conflicted: [0] });
    const sync = createSuggestionSync({ save });
    const page = editor();
    sync.attach(page.source);
    page.conflict(change("mine"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.now().conflicts).toHaveLength(1);
    sync.recheck();
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.now().conflicts).toHaveLength(0);
  });

  it("does not keep retrying something that can't be saved", async () => {
    const save = vi.fn(async () => { throw new Error("too long"); });
    const sync = createSuggestionSync({ save, isFinal: () => true });
    const page = editor();
    sync.attach(page.source);
    page.type(change("a"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
    await expect(sync.flush()).rejects.toThrow("too long");
  });

  it("goes on saving after React unmounts and mounts the screen again", async () => {
    const save = vi.fn(async () => fine);
    const sync = createSuggestionSync({ save });
    sync.start()();
    sync.start();
    const page = editor();
    sync.attach(page.source);
    page.type(change("a"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps saving after a change is made and taken back before it was sent", async () => {
    const save = vi.fn(async () => fine);
    const sync = createSuggestionSync({ save });
    const page = editor();
    sync.attach(page.source);
    page.type(change("a"));
    page.type();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();
    expect(sync.state()).toEqual({ state: "saved" });
    page.type(change("b"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

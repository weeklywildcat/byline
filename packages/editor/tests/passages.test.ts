import { describe, expect, it } from "vitest";
import {
  bodyPassages, comparePassages, countChanges, mapRange, mergePassages, placeSuggestion, plainPassage, relocate, retext, settleMerge, splitChange, stable, suggestionParts, suggestionRanges, toBody, toPassage, wordDiff, withTokens,
  type Passage, type SerializedNode
} from "../src/passages";

const text = (value: string, format = 0) => ({ type: "text", version: 1, text: value, format, detail: 0, mode: "normal", style: "" });
const p = (...children: Array<string | SerializedNode>): SerializedNode => ({ type: "paragraph", version: 1, direction: "ltr", format: "", indent: 0, textFormat: 0, textStyle: "", children: children.map((child) => (typeof child === "string" ? text(child) : child)) });
const block = (id: string, fields: Record<string, unknown>): SerializedNode => ({ type: "block", version: 2, format: "", fields: { id, blockType: "photo", blockName: "", ...fields } });
const passages = (...nodes: SerializedNode[]) => nodes.map(toPassage);
const placed = (...nodes: SerializedNode[]) => passages(...nodes).map((passage, index) => ({ id: `p${index}`, passage }));
const words = (nodes: readonly SerializedNode[]) => nodes.map((node) => toPassage(node).text);

const item = (value: number, indent: number, ...children: SerializedNode[]): SerializedNode => ({ type: "listitem", version: 1, direction: "ltr", format: "", indent, value, children });
const list = (...children: SerializedNode[]): SerializedNode => ({ type: "list", version: 1, direction: "ltr", format: "", indent: 0, listType: "bullet", start: 1, tag: "ul", children });

describe("passages", () => {
  it("rebuilds exactly what it read, with formatting, links and nested lists", () => {
    const link: SerializedNode = { type: "link", version: 3, direction: "ltr", format: "", indent: 0, id: "l1", fields: { url: "https://example.test", linkType: "custom", newTab: false }, children: [text("the budget", 1)] };
    const nodes = [
      p("The council passed ", link, " on Tuesday.", { type: "linebreak", version: 1 }, text("Again.", 2)),
      { ...p("Sunday hours"), type: "heading", tag: "h3", textFormat: undefined, textStyle: undefined },
      list(item(1, 0, text("One")), item(2, 0, list(item(1, 1, text("Inside")), item(2, 1, text("Also")))), item(2, 0, text("Two", 1)))
    ].map((node) => JSON.parse(JSON.stringify(node)) as SerializedNode);
    for (const node of nodes) {
      const passage = toPassage(node);
      expect(passage.kind).toBe("text");
      expect(stable(withTokens(passage, passage.tokens).node)).toBe(stable(node));
    }
  });

  it("treats anything it can't change word by word as a block, never as words", () => {
    expect(toPassage(p({ ...text("x"), mode: "token" })).kind).toBe("block");
    expect(toPassage({ type: "paragraph", children: [{ type: "mystery", version: 1 }] }).kind).toBe("block");
  });

  it("matches edited passages in order and keeps new, removed and formatted apart", () => {
    const before = passages(p("The council met on Tuesday."), p("Residents spoke for an hour."), p("Sunday hours return."), block("a", { media: 3, caption: "The room" }));
    const after = passages(p("The council met on Wednesday."), p("A new opening paragraph entirely."), p("Sunday ", text("hours", 1), " return."), block("a", { media: 3, caption: "The full room" }));
    const rows = comparePassages(before, after);
    expect(rows.map((row) => row.change)).toEqual(["changed", "removed", "added", "changed", "changed"]);
    expect(rows[0]!.parts.filter((part) => part.change !== "same")).toMatchObject([{ text: "Tuesday", change: "removed" }, { text: "Wednesday", change: "added" }]);
    expect(rows[3]!.parts.filter((part) => part.change !== "same")).toMatchObject([{ text: "hours", change: "formatted", format: 1 }]);
    expect(rows[4]!.fields).toEqual(["caption"]);
    expect(countChanges(rows)).toMatchObject({ added: 1, removed: 1, changed: 3 });
  });

  it("tells a photo swapped for another from the same photo edited", () => {
    expect(comparePassages(passages(block("a", { media: 1 })), passages(block("b", { media: 1 }))).map((row) => row.change).sort()).toEqual(["added", "removed"]);
  });
});

describe("merging", () => {
  const base = passages(p("The council met on Tuesday night."), p("Residents spoke for an hour."), block("a", { media: 1, caption: "Room" }));

  it("combines separate changes, in one passage and in one block", () => {
    const current = passages(p("The council met on Wednesday night."), p("Residents spoke for an hour."), block("a", { media: 2, caption: "Room" }));
    const proposed = passages(p("The city council met on Tuesday night."), p("Residents spoke for two hours."), block("a", { media: 1, caption: "The room" }), p("A new ending."));
    const items = mergePassages(base, current, proposed);
    expect(items.map((entry) => entry.state)).toEqual(["merged", "proposed", "merged", "proposed"]);
    const { nodes, unsettled } = settleMerge(items, {});
    expect(unsettled).toEqual([]);
    expect(words(nodes)).toEqual(["The city council met on Wednesday night.", "Residents spoke for two hours.", "The room", "A new ending."]);
    expect((nodes[2]!.fields as { media: number }).media).toBe(2);
  });

  it("asks when both changed the same words, or one deleted what the other edited", () => {
    const current = passages(p("The council met on Friday night."), block("a", { media: 1, caption: "Room" }));
    const proposed = passages(p("The council met on Monday night."), p("Residents spoke for two hours."), block("a", { media: 1, caption: "Room" }));
    const items = mergePassages(base, current, proposed);
    expect(items.map((entry) => [entry.state, entry.reason])).toEqual([["conflict", "edited-both"], ["conflict", "edited-removed"], ["same", null]]);
    expect(settleMerge(items, {}).unsettled).toEqual(["m0", "m1"]);
    expect(words(settleMerge(items, { m0: { use: "text", text: "The council met on Friday or Monday night." }, m1: { use: "proposed" } }).nodes).slice(0, 2)).toEqual(["The council met on Friday or Monday night.", "Residents spoke for two hours."]);
    expect(words(settleMerge(items, { m0: { use: "both" }, m1: { use: "current" } }).nodes)).toEqual(["The council met on Friday night.", "The council met on Monday night.", "Room"]);
  });

  it("keeps the formatting of words that stay when someone writes a combined version", () => {
    const passage = toPassage(p("The ", text("whole council", 1), " met."));
    expect(retext(passage, "The whole council never met.").node.children).toEqual([text("The "), text("whole council", 1), text(" never met.")].map((entry) => expect.objectContaining({ text: entry.text, format: entry.format })));
  });

  it("holds its invariants over many random edits", () => {
    let seed = 7;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
    const word = () => ["council", "vote", "library", "budget", "Sunday", "hours", "the", "a", "and", "."][random(10)]!;
    const sentence = () => Array.from({ length: 3 + random(9) }, word).join(" ");
    const mutate = (nodes: SerializedNode[]) => {
      const next = [...nodes];
      for (let count = random(4); count > 0; count -= 1) {
        const at = random(next.length + 1);
        const kind = random(5);
        if (kind === 0) next.splice(at, 0, p(sentence()));
        else if (at < next.length && kind === 1 && next.length > 1) next.splice(at, 1);
        else if (at < next.length) {
          const passage = toPassage(next[at]!);
          const tokens = [...passage.tokens];
          const from = random(tokens.length + 1);
          tokens.splice(from, random(3), ...plainPassage(` ${word()}`).tokens);
          next[at] = withTokens(passage, tokens).node;
        }
      }
      return next;
    };
    for (let round = 0; round < 1500; round += 1) {
      const nodes = Array.from({ length: 1 + random(6) }, () => p(sentence()));
      const [one, two] = [mutate(nodes), mutate(nodes)];
      const [b, a, c] = [passages(...nodes), passages(...one), passages(...two)];
      const same = (left: readonly SerializedNode[], right: readonly SerializedNode[]) => expect(left.map((node) => toPassage(node).key)).toEqual(right.map((node) => toPassage(node).key));
      // One side unchanged: the other side's draft, exactly.
      same(settleMerge(mergePassages(b, b, c), {}).nodes, two);
      same(settleMerge(mergePassages(b, a, b), {}).nodes, one);
      same(settleMerge(mergePassages(b, a, a), {}).nodes, one);
      // Keeping the current draft everywhere changes nothing; comparing never loses a passage.
      const items = mergePassages(b, a, c);
      same(settleMerge(items, Object.fromEntries(items.map((entry) => [entry.id, { use: "current" as const }]))).nodes, one);
      const rows = comparePassages(a, c);
      expect(rows.filter((row) => row.before).map((row) => row.before!.key)).toEqual(a.map((entry) => entry.key));
      expect(rows.filter((row) => row.after).map((row) => row.after!.key)).toEqual(c.map((entry) => entry.key));
      for (const row of rows) if (row.before && row.after) expect(row.parts.filter((part) => part.change !== "removed").map((part) => part.text).join("")).toBe(row.after.text);
    }
  });
});

describe("suggestions", () => {
  const apply = (draft: ReturnType<typeof placed>, changes: ReturnType<typeof splitChange>, ids = ["p0"]): Passage[] => {
    let next = draft;
    for (const change of changes) {
      const spot = placeSuggestion(next, { passages: ids, after: null }, change);
      if (!spot.ok) throw new Error(spot.reason);
      next = [...next.slice(0, spot.index), ...spot.insert.map((passage, index) => ({ id: next[spot.index + index]?.id ?? "new", passage })), ...next.slice(spot.index + spot.remove)];
    }
    return next.map((entry) => entry.passage);
  };

  it("makes one suggestion per phrase, and together they are the whole edit in any order", () => {
    const before = toPassage(p("The council met on Tuesday night to vote on the new budget for the main library branch."));
    const after = toPassage(p("The city council met on Tuesday to vote on the new ", text("budget", 1), " for the main library branch downtown."));
    const changes = splitChange(before, after);
    expect(changes.map((change) => change.kind)).toEqual(["insert", "delete", "format", "insert"]);
    expect(apply(placed(before.node), changes)[0]!.key).toBe(after.key);
    expect(apply(placed(before.node), [...changes].reverse())[0]!.key).toBe(after.key);
  });

  it("applies where it was made even after words elsewhere changed, and conflicts where they changed", () => {
    const before = toPassage(p("The council met on Tuesday night."));
    const [change] = splitChange(before, toPassage(p("The council met on Monday night.")));
    const at = { passages: ["p1"], after: null };
    const twin = p("The council met on Tuesday night.");
    const elsewhere = placeSuggestion(placed(twin, p("The city council met on Tuesday night, late.")), at, change!);
    expect(elsewhere).toMatchObject({ ok: true, index: 1 });
    expect(elsewhere.ok && elsewhere.insert[0]!.text).toBe("The city council met on Monday night, late.");
    expect(placeSuggestion(placed(twin, p("The council met on Friday night.")), at, change!)).toEqual({ ok: false, reason: "edited" });
    // The same words in another passage are never a stand-in for the one it was about.
    expect(placeSuggestion(placed(twin), at, change!)).toEqual({ ok: false, reason: "missing" });
  });

  it("splits, joins and removes passages only while they are as they were", () => {
    const [one, a, b] = [p("One. Two."), p("One."), p("Two.")];
    expect(placeSuggestion(placed(one), { passages: ["p0"], after: null }, { base: [one], proposed: [a, b] })).toMatchObject({ ok: true, remove: 1 });
    expect(placeSuggestion(placed(p("One. Three.")), { passages: ["p0"], after: null }, { base: [one], proposed: [a, b] })).toEqual({ ok: false, reason: "edited" });
    expect(placeSuggestion(placed(a, b), { passages: ["p0", "p1"], after: null }, { base: [a, b], proposed: [one] })).toMatchObject({ ok: true, remove: 2 });
    expect(placeSuggestion(placed(a, p("Between."), b), { passages: ["p0", "p2"], after: null }, { base: [a, b], proposed: [one] })).toEqual({ ok: false, reason: "missing" });
    expect(placeSuggestion(placed(a), { passages: [], after: "p0" }, { base: [], proposed: [block("x", { media: 1 })] })).toEqual({ ok: false, reason: "blocks" });
  });

  it("finds its passage in a replaced document only when exactly one still reads the same", () => {
    const change = { base: [p("One.")] };
    expect(relocate(placed(p("Zero."), p("One.")), change, null)).toEqual({ passages: ["p1"], after: null });
    expect(relocate(placed(p("One."), p("One.")), change, null)).toBeNull();
    expect(relocate(placed(p("One!")), change, null)).toBeNull();
  });

  it("changes a paragraph into a heading without touching its words", () => {
    const before = toPassage(p("Sunday hours"));
    const changes = splitChange(before, withTokens(before, before.tokens, { type: "heading", attrs: { tag: "h2" } }));
    expect(changes).toHaveLength(1);
    expect(toPassage(changes[0]!.proposed[0]!)).toMatchObject({ type: "heading", text: "Sunday hours" });
    expect(suggestionParts(changes[0]!).every((part) => part.change === "same")).toBe(true);
  });

  it("follows a quoted phrase through edits around it, and lets go when it's gone", () => {
    const quote = { start: 4, end: 11 };
    expect(mapRange("The council met.", "Then the council met.", { start: 4, end: 11 }, wordDiff)).toMatchObject({ start: 9, end: 16, intact: true });
    expect(mapRange("The council met.", "The mayor met.", quote, wordDiff)).toBeNull();
    expect(toBody(null, []).root.children).toHaveLength(1);
    expect(bodyPassages(null)).toEqual([]);
  });
});

describe("where a suggestion is marked", () => {
  const marked = (base: SerializedNode[], proposed: SerializedNode[], current: string) => suggestionRanges({ base, proposed }, 0, current).map(({ start, end, change }) => [change, current.slice(start, end)]);
  it("marks the words taken out, wherever they are now", () => {
    expect(marked([p("The council met on Tuesday.")], [p("The council met on Monday.")], "The council met on Tuesday.")).toEqual([["removed", "Tuesday"]]);
    expect(marked([p("The council met on Tuesday.")], [p("The council met on Monday.")], "Yesterday the council met on Tuesday.")).toEqual([["removed", "Tuesday"]]);
  });
  it("marks the word an addition goes beside", () => {
    expect(marked([p("The council met.")], [p("The council met again.")], "The council met.")).toEqual([["changed", "met"]]);
  });
  it("marks new formatting without striking the words", () => {
    expect(marked([p("The council met.")], [p("The ", text("council", 1), " met.")], "The council met.")).toEqual([["changed", "council"]]);
  });
  it("marks a whole passage that would go or become a heading", () => {
    expect(marked([p("The council met.")], [], "The council met.")).toEqual([["removed", "The council met."]]);
    expect(marked([p("Sunday hours")], [{ ...p("Sunday hours"), type: "heading", tag: "h2" }], "Sunday hours")).toEqual([["changed", "Sunday hours"]]);
  });
  it("marks nothing once those words are gone", () => {
    expect(marked([p("The council met on Tuesday.")], [p("The council met on Monday.")], "The council met on Friday.")).toEqual([]);
  });
});

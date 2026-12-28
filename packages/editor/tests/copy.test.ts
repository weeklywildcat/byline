import { describe, expect, it } from "vitest";
import { alreadyMade, changesIn, isEmptyPassage, marksBetween, placeChanges, plainPassage, retext, toPassage, tokensText, withTokens, type CopiedPassage, type Passage, type PlacedPassage } from "../src/passages";

const draft = (...texts: string[]): PlacedPassage[] => texts.map((text, index) => ({ id: `p${index}`, passage: plainPassage(text) }));
const copyOf = (base: PlacedPassage[]): CopiedPassage[] => base.map((entry) => ({ ...entry }));
const texts = (entries: ReadonlyArray<{ passage: Passage }>) => entries.map((entry) => entry.passage.text);
const said = (nodes: Parameters<typeof toPassage>[0][]) => nodes.map((node) => toPassage(node).text);

describe("suggesting on a private copy", () => {
  it("makes one suggestion per phrase, passage and deletion, and none for an empty line", () => {
    const base = draft("The council met on Tuesday to vote on the budget.", "Residents spoke.", "It ended late.");
    const copy = copyOf(base);
    copy[0] = { ...copy[0]!, passage: retext(copy[0]!.passage, "The city council met on Tuesday to vote on the plan.") };
    copy.splice(1, 1, { id: null, passage: plainPassage("") }, { id: null, passage: plainPassage("A wholly different sentence here now.") });
    const changes = changesIn(base, copy);
    expect(changes.map((change) => [said(change.base), said(change.proposed)])).toEqual([
      [["The council met on Tuesday to vote on the budget."], ["The city council met on Tuesday to vote on the budget."]],
      [["The council met on Tuesday to vote on the budget."], ["The council met on Tuesday to vote on the plan."]],
      [[], ["A wholly different sentence here now."]],
      [["Residents spoke."], []]
    ]);
    expect(changes[2]!.after).toBe("p0");
  });

  it("keeps a split and a join whole, and reads a cleared paragraph as removed", () => {
    const base = draft("One sentence here. Another sentence there.", "Third.");
    const split = [{ id: "p0", passage: plainPassage("One sentence here.") }, { id: null, passage: plainPassage(" Another sentence there.") }, { id: "p1", passage: base[1]!.passage }];
    expect(changesIn(base, split)).toMatchObject([{ passages: ["p0"], proposed: [{}, {}] }]);
    const joined = [{ id: "p0", passage: plainPassage("One sentence here. Another sentence there.Third.") }];
    expect(changesIn(base, joined)).toMatchObject([{ passages: ["p0", "p1"], proposed: [{}] }]);
    expect(changesIn(base, [copyOf(base)[0]!, { id: "p1", passage: plainPassage("") }])).toMatchObject([{ passages: ["p1"], proposed: [] }]);
  });

  it("knows a paragraph made into a heading is still that paragraph", () => {
    const base = draft("Sunday hours return", "Body text.");
    const heading = withTokens(base[0]!.passage, base[0]!.passage.tokens, { type: "heading", attrs: { tag: "h2" } });
    expect(changesIn(base, [{ id: null, passage: heading }, copyOf(base)[1]!])).toMatchObject([{ passages: ["p0"], proposed: [{ type: "heading", tag: "h2" }] }]);
  });

  it("notices a change that is in the draft already", () => {
    const before = draft("The council met on Tuesday.", "Residents spoke.");
    const edit = changesIn(before, [{ id: "p0", passage: plainPassage("The council met on Friday.") }, copyOf(before)[1]!])[0]!;
    const insert = changesIn(before, [copyOf(before)[0]!, { id: null, passage: plainPassage("Something new was said.") }, copyOf(before)[1]!])[0]!;
    const remove = changesIn(before, [copyOf(before)[0]!])[0]!;
    for (const change of [edit, insert, remove]) expect(alreadyMade(before, before, change)).toBe(false);
    expect(alreadyMade(before, [{ id: "p0", passage: plainPassage("The council met on Friday, late.") }, before[1]!], edit)).toBe(true);
    expect(alreadyMade(before, [before[0]!, { id: "n", passage: plainPassage("Something new was said.") }, before[1]!], insert)).toBe(true);
    expect(alreadyMade(before, [before[0]!], remove)).toBe(true);
  });

  it("strikes only the letters removed from a word, and the whole word when it was replaced", () => {
    const marks = (a: string, b: string) => marksBetween(plainPassage(a), plainPassage(b));
    expect(marks("on Tuesday", "on Tues")).toEqual({ struck: [{ before: 2, inside: 4, runs: [{ text: "day", format: 0 }] }], marked: [] });
    expect(marks("on Tuesday", "on Tuesxday").marked).toEqual([{ token: 2, start: 4, end: 5, change: "added" }]);
    expect(marks("on Tuesday", "on Monday")).toEqual({ struck: [{ before: 2, inside: 0, runs: [{ text: "Tuesday", format: 0 }] }], marked: [{ token: 2, start: 0, end: 6, change: "added" }] });
    const base = plainPassage("in bold");
    expect(marksBetween(base, withTokens(base, base.tokens.map((token) => ({ ...token, format: token.text === "bold" ? 1 : 0 })))).marked).toEqual([{ token: 2, start: 0, end: 4, change: "formatted" }]);
  });

  it("puts back exactly what was written, over many random edits", () => {
    let seed = 11;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
    const word = () => ["council", "vote", "library", "budget", "Sunday", "hours", "the", "a", "and", "."][random(10)]!;
    const sentence = () => Array.from({ length: 2 + random(9) }, word).join(" ");
    for (let round = 0; round < 3000; round += 1) {
      const base = draft(...Array.from({ length: 1 + random(5) }, sentence));
      const copy = copyOf(base);
      for (let count = 1 + random(4); count > 0; count -= 1) {
        const at = random(copy.length);
        const entry = copy[at];
        const kind = random(6);
        if (kind === 0 || !entry) copy.splice(at, 0, { id: null, passage: plainPassage(sentence()) });
        else if (kind === 1 && copy.length > 1) copy.splice(at, 1);
        else if (kind === 2) {
          const cut = random(entry.passage.tokens.length + 1);
          copy.splice(at, 1, { id: entry.id, passage: withTokens(entry.passage, entry.passage.tokens.slice(0, cut)) }, { id: null, passage: withTokens(entry.passage, entry.passage.tokens.slice(cut)) });
        } else if (kind === 3 && copy[at + 1]) copy.splice(at, 2, { id: entry.id, passage: withTokens(entry.passage, [...entry.passage.tokens, ...copy[at + 1]!.passage.tokens]) });
        else {
          const tokens = [...entry.passage.tokens];
          tokens.splice(random(tokens.length + 1), random(4), ...plainPassage(` ${word()}`).tokens);
          copy[at] = { ...entry, passage: withTokens(entry.passage, tokens) };
        }
      }
      const changes = changesIn(base, copy);
      const { copy: placed, outcomes } = placeChanges(base, changes);
      expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
      expect(texts(placed)).toEqual(texts(copy.filter((entry) => !isEmptyPassage(entry.passage))));
      // What is drawn is the draft's words when the marks are read one way, and the copy's the other.
      const pair = copy.find((entry) => entry.id === "p0");
      if (pair) {
        const { struck, marked } = marksBetween(base[0]!.passage, pair.passage);
        const added = marked.filter((mark) => mark.change === "added");
        let was = "";
        for (let index = 0; index <= pair.passage.tokens.length; index += 1) {
          const token = pair.passage.tokens[index];
          const chars = token ? [...token.text].map((char, i) => (added.some((mark) => mark.token === index && i >= mark.start && i < mark.end) ? "" : char)) : [];
          for (const entry of struck.filter((one) => one.before === index)) chars.splice(entry.inside, 0, entry.runs.map((run) => run.text).join(""));
          was += chars.join("");
        }
        expect(was).toBe(tokensText(base[0]!.passage.tokens));
      }
    }
  });
});

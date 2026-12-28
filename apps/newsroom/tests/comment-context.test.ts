import { describe, expect, it } from "vitest";
import { wordsInContext } from "../src/ui/story/comment-context";

const on = (before: string, quote: string) => {
  const start = before.indexOf(quote);
  return { before, quote, start, end: start + quote.length };
};

describe("the words a comment is about, away from the article", () => {
  it("shows a single word inside its sentence", () => {
    expect(wordsInContext(on("Residents spoke for an hour before the vote.", "hour"))).toEqual({ lead: "Residents spoke for an ", words: "hour", tail: " before the vote." });
  });

  it("keeps only the nearby words of a long passage, never part of one", () => {
    const { lead, words, tail } = wordsInContext(on(`${"earlier ".repeat(40)}the vote ${"later ".repeat(40)}`, "the vote"));
    expect(words).toBe("the vote");
    expect(lead).toMatch(/^…(earlier )+$/);
    expect(tail).toMatch(/^( later)+…$/);
    expect(lead.length + tail.length).toBeLessThan(125);
  });

  it("has nothing around a whole passage, and leaves out embeds and line breaks", () => {
    expect(wordsInContext(on("The vote was 5-2.", "The vote was 5-2."))).toEqual({ lead: "", words: "The vote was 5-2.", tail: "" });
    expect(wordsInContext(on("The\uFFFC vote\nwas 5-2.", "was"))).toEqual({ lead: "The vote ", words: "was", tail: " 5-2." });
  });
});

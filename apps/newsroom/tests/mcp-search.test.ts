import { describe, expect, it } from "vitest";
import { rankCandidates, relevance, searchTerms, termWhere, type Candidate } from "../src/mcp/planning-search";

const row = (title: string, recordId: number, updatedAt = "2026-01-01T00:00:00Z", aliases?: string[]): Candidate =>
  ({ kind: "story", recordId, title, updatedAt, aliases });

describe("MCP planning search relevance", () => {
  it("normalizes punctuation, deduplicates terms and ignores common query filler", () => {
    expect(searchTerms("Find me the SCHOOL—board, school")).toEqual({ phrase: "find me the school board school", terms: ["school", "board"] });
    expect(searchTerms("???").terms).toEqual([]);
    expect(searchTerms("The").terms).toEqual(["the"]);
    expect(termWhere(searchTerms("board school"), ["headline", "slug"])).toEqual({ and: [
      { or: [{ headline: { like: "board" } }, { slug: { like: "board" } }] },
      { or: [{ headline: { like: "school" } }, { slug: { like: "school" } }] }
    ] });
  });
  it("ranks exact and phrase titles ahead of recency, reversed terms and metadata matches", () => {
    const terms = searchTerms("school board");
    const rows = [
      row("District meeting", 1, "2026-12-01", ["school board"]),
      row("Board and school business", 2, "2026-12-01"),
      row("School board approves calendar", 3, "2026-11-01"),
      row("School Board", 4, "2026-01-01"),
      row("School photos", 5, "2026-12-01"),
      row("Boarding schools", 6, "2026-12-01")
    ];
    expect(rankCandidates(terms, rows).map(r => r.recordId)).toEqual([4, 3, 2, 6, 1]);
    expect(relevance(terms, rows[4]!)).toBe(0);
    expect(rankCandidates(searchTerms("Find me the school board"), rows).map(r => r.recordId)).toEqual([4, 3, 2, 6, 1]);
  });
  it("uses stable, deterministic ties across types and IDs", () => {
    const rows: Candidate[] = [row("Board", 3), { ...row("Board", 1), kind: "meeting" }, row("Board", 2), row("Board", 4, "2026-12-01")];
    expect(rankCandidates(searchTerms("Board"), rows).map(r => r.recordId)).toEqual([4, 2, 3, 1]);
  });
});

import { describe, expect, it } from "vitest";
import { aggregatePollResults } from "../src/mcp/poll-results";
import type { QuestionResult, SurveyResults } from "../src/polls/engine/results";

const base = { total: 10, shown: 10, answered: 10, skipped: 0, unanswered: 0, notApplicable: 0 };
const question = (extra: Partial<QuestionResult>): QuestionResult => ({ name: "q", label: "Question", kind: "select_one", kindLabel: "Choice", section: "", base, ...extra });
const results = (questions: QuestionResult[], extra: Partial<SurveyResults> = {}): SurveyResults => ({ responses: 10, minimumGroup: 5, questions, matrices: [], breakdowns: [], ...extra });
const choice = (count: number) => ({ name: "option", label: "Option", count, percent: count * 10 });

describe("MCP poll aggregate privacy", () => {
  it("withholds totals below both the fixed floor and the configured reporting minimum", () => {
    expect(aggregatePollResults(results([], { minimumGroup: 3, responses: 4 }), 0, 10)).toEqual({ minimumGroup: 5, suppressed: true, questions: [], nextOffset: null });
    expect(aggregatePollResults(results([], { minimumGroup: 12 }), 0, 10)).not.toHaveProperty("responses");
  });
  it("withholds rare or complementary cells, including rank positions and response status", () => {
    const questions = [
      question({ choices: [choice(9)] }),
      question({ choices: [choice(1)] }),
      question({ base: { ...base, answered: 9, skipped: 1 }, choices: [choice(5)] }),
      question({ kind: "rank", ranking: [{ name: "x", label: "X", base: 10, averagePosition: 1.1, positions: [9, 1], firstPlaceCount: 9, firstPlacePercent: 90 }] }),
      question({ kind: "acknowledge", confirmation: { confirmed: 9, base: 10 } })
    ];
    expect(aggregatePollResults(results(questions), 0, 10).questions.every((q) => q.suppressed)).toBe(true);
  });
  it("returns only safe choices and bounded aggregate numeric information, never written responses", () => {
    const questions = [
      question({ choices: [choice(5)] }),
      question({ kind: "text", texts: [{ responseId: 123, text: "PRIVATE" }] }),
      question({ kind: "decimal", numeric: { mean: 7, median: 7, min: 1, max: 9, distribution: [{ value: 1, count: 1 }] } })
    ];
    const page = aggregatePollResults(results(questions), 0, 2);
    expect(page.nextOffset).toBe(2);
    expect(page.questions[0]).toMatchObject({ suppressed: false, choices: [choice(5)] });
    expect(page.questions[1]).toMatchObject({ suppressed: true });
    expect(JSON.stringify(page)).not.toMatch(/PRIVATE|responseId/);
    const numeric = aggregatePollResults(results(questions), 2, 2);
    expect(numeric.questions[0]).toMatchObject({ numeric: { mean: 7, median: 7 } });
    expect(JSON.stringify(numeric)).not.toMatch(/"min"|"max"|distribution/);
  });
});

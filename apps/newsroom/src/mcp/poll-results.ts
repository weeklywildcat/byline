import type { QuestionResult, SurveyResults } from "../polls/engine/results";

/** A deliberately narrower result surface than Poll Studio. No response IDs,
 * written answers, exact timestamps, exports, cross-tabs or rare-cell statistics.
 * Suppress the entire question if a small nonzero cell can be inferred by
 * subtracting from its base (including multiple-choice and ranking cells). */
export function aggregatePollResults(results: SurveyResults, offset: number, limit: number) {
  const minimumGroup = Math.max(5, results.minimumGroup);
  const safe = (count: number, base: number) =>
    (count === 0 || count >= minimumGroup) && (base - count === 0 || base - count >= minimumGroup);
  const withheld = (q: QuestionResult, reason: string) => ({ name: q.name, label: q.label, kind: q.kind, suppressed: true, reason });
  if (results.responses < minimumGroup) {
    return { minimumGroup, suppressed: true, questions: [], nextOffset: null };
  }
  const questions = results.questions.slice(offset, offset + limit).map((q) => {
    if (q.kind === "text") return withheld(q, "Individual written answers are not exposed to agents.");
    if (q.base.answered < minimumGroup || !Object.values(q.base).every((count) => safe(count, q.base.total))) {
      return withheld(q, "Too few responses or a small response-status group.");
    }
    if (q.choices?.some((c) => !safe(c.count, q.base.answered)) ||
        q.ranking?.some((r) => !safe(r.base, q.base.answered) || r.positions.some((count) => !safe(count, r.base))) ||
        (q.confirmation && !safe(q.confirmation.confirmed, q.confirmation.base))) {
      return withheld(q, "A small choice or ranking cell would be disclosed.");
    }
    return {
      name: q.name, label: q.label, kind: q.kind, base: q.base, suppressed: false,
      ...(q.choices ? { choices: q.choices, multiple: q.multiple ?? false } : {}),
      ...(q.ranking ? { ranking: q.ranking } : {}),
      ...(q.confirmation ? { confirmation: q.confirmation } : {}),
      // No min/max or frequency table: those can contain individual observed values.
      ...(q.numeric ? { numeric: { mean: q.numeric.mean, median: q.numeric.median } } : {})
    };
  });
  return { minimumGroup, suppressed: false, responses: results.responses, questions, nextOffset: offset + limit < results.questions.length ? offset + limit : null };
}

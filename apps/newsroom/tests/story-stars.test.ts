import { describe, expect, it } from "vitest";
import { normalizeStoryStars, STORY_STARS_LIMIT, toggleStoryStar } from "../src/ui/shell/story-stars-model";

describe("personal story stars", () => {
  it("keeps only unique positive numeric IDs, with a bounded preference", () => {
    expect(normalizeStoryStars([4, "3", 0, -1, null, 4, 7, 1.5])).toEqual([4, 7]);
    expect(normalizeStoryStars({ ids: [1] })).toEqual([]);
    expect(normalizeStoryStars(Array.from({ length: STORY_STARS_LIMIT + 10 }, (_, i) => i + 1))).toHaveLength(STORY_STARS_LIMIT);
  });

  it("adds and removes IDs without changing the input", () => {
    const ids = [2, 3];
    expect(toggleStoryStar(ids, 9)).toEqual([9, 2, 3]);
    expect(toggleStoryStar(ids, 2)).toEqual([3]);
    expect(toggleStoryStar(ids, -5)).toEqual(ids);
    expect(ids).toEqual([2, 3]);
  });
});

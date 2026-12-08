// Only positive numeric Story IDs are stored, never headlines or other editorial data.
export const STORY_STARS_PREFERENCE = "byline:story:stars:v1";
export const STORY_STARS_LIMIT = 500;

export function normalizeStoryStars(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<number>();
  for (const id of value) {
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) ids.add(id);
    if (ids.size >= STORY_STARS_LIMIT) break;
  }
  return [...ids];
}

export function toggleStoryStar(ids: readonly number[], id: number): number[] {
  if (!Number.isSafeInteger(id) || id <= 0) return [...ids];
  return ids.includes(id) ? ids.filter((item) => item !== id) : normalizeStoryStars([id, ...ids]);
}

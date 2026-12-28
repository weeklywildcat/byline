import { storedAttribution } from "../activity/attribution";
import { staffPeople } from "../activity/feed";
import type { ScreenContext } from "../newsroom/screen-models";

export type Credit = { id: number | null; name: string; avatarUrl: string | null; app: string | null };

/** Names for the accounts behind a set of records, and the app each acted through. Deleted accounts read as former members. */
export async function credits(ctx: ScreenContext, ids: ReadonlyArray<number | null | undefined>) {
  const people = await staffPeople(ctx, [...new Set(ids.filter((id): id is number => typeof id === "number"))]);
  return (id: number | null | undefined, origin?: unknown, application?: unknown): Credit => {
    const person = typeof id === "number" ? people.get(id) : undefined;
    return { id: id ?? null, name: person?.name ?? (id ? "Former newsroom member" : "Byline"), avatarUrl: (person as { avatarUrl?: string | null } | undefined)?.avatarUrl ?? null, app: storedAttribution(origin, application).application?.name ?? null };
  };
}

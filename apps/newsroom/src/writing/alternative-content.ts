import { and, eq } from "drizzle-orm";
import { APIError, type PayloadRequest } from "payload";
import { collabDb } from "../collab/db";
import { storyAlternatives, type DraftContent } from "./db";

/** An alternative draft's stored content, for the shared document written over it (`alt:<id>`). */

export const alternativeKey = (id: number) => `alt:${id}`;
export function alternativeIdOf(key: string): number | null {
  const id = /^alt:([1-9]\d{0,9})$/.exec(key)?.[1];
  return id ? Number(id) : null;
}

const mine = (storyId: number, key: string) => and(eq(storyAlternatives.id, alternativeIdOf(key) ?? 0), eq(storyAlternatives.storyId, storyId));

export async function alternativeContent(req: PayloadRequest, storyId: number, key: string): Promise<DraftContent> {
  const db = await collabDb(req.payload, req);
  const [row] = await db.select({ content: storyAlternatives.content, status: storyAlternatives.status }).from(storyAlternatives).where(mine(storyId, key));
  if (!row) throw new APIError("That alternative draft doesn't exist.", 404);
  if (row.status !== "open" && row.status !== "submitted") throw new APIError("This alternative draft is closed.", 409);
  return row.content;
}

export async function saveAlternativeContent(req: PayloadRequest, storyId: number, key: string, content: DraftContent): Promise<void> {
  const db = await collabDb(req.payload, req);
  await db.update(storyAlternatives).set({ content, updatedAt: new Date() }).where(mine(storyId, key));
}

import { and, eq } from "drizzle-orm";
import type { PayloadRequest } from "payload";
import { scopeManages, storyScope } from "../access/story-context";
import { atLeast, requestUser } from "../access/user";
import { alternativeIdOf } from "../writing/alternative-content";
import { storyAlternatives } from "../writing/db";
import { collabDb } from "./db";
import type { CollabRole } from "./protocol";

/**
 * Who may do what in a Story's shared document, decided only on the server
 * from story context (src/access/story-context.ts), never from the room name,
 * the editing mode or anything else a client sends.
 *
 * - `write`: the Story's managers (editors, its creator, assigned editor and
 *   contributors), who may change the draft today.
 * - `suggest`: its participants (a task, a source, a production assignment or
 *   a review on it), who may follow the live draft and propose changes to it
 *   (docs/collaborative-writing.md#suggesting) but never change it.
 * - `view`: follow only. Nobody has it today; the protocol keeps it so a
 *   narrower role needs no wire change.
 *
 * An alternative draft (`alt:<id>`) belongs to the person who started it: they
 * and the Story's managers write in it, its other participants read along.
 *
 * Everyone else gets nothing. Nor do participants once a Story is public: its
 * unpublished rewrite is the managers' (Stories.access.readVersions), as it is
 * everywhere else in Byline.
 */
export async function collabRoleFor(req: PayloadRequest, storyId: number, key = "main"): Promise<CollabRole | null> {
  const role = await storyRoleFor(req, storyId);
  if (role !== "suggest" || key === "main") return role;
  const db = await collabDb(req.payload, req);
  const [row] = await db.select({ author: storyAlternatives.author }).from(storyAlternatives).where(and(eq(storyAlternatives.id, alternativeIdOf(key) ?? 0), eq(storyAlternatives.storyId, storyId)));
  return row ? (row.author === Number(requestUser(req)?.id) ? "write" : "view") : null;
}

async function storyRoleFor(req: PayloadRequest, storyId: number): Promise<CollabRole | null> {
  const scope = await storyScope(req);
  if (!scope) return null;
  if (scopeManages(scope, storyId)) return "write";
  if (scope.all || !scope.participant.some((id) => Number(id) === storyId)) return null;
  const story = await req.payload.findByID({ collection: "stories", id: storyId, depth: 0, overrideAccess: true, disableErrors: true, req, select: { _status: true } });
  return story && story._status !== "published" ? "suggest" : null;
}

export function isEditor(req: PayloadRequest): boolean {
  return atLeast(requestUser(req), "editor");
}

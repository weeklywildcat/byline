import type { PayloadRequest } from "payload";
import { scopeManages, storyScope } from "../access/story-context";
import { atLeast, requestUser } from "../access/user";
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
 * Everyone else gets nothing. Nor do participants once a Story is public: its
 * unpublished rewrite is the managers' (Stories.access.readVersions), as it is
 * everywhere else in Byline.
 */
export async function collabRoleFor(req: PayloadRequest, storyId: number): Promise<CollabRole | null> {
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

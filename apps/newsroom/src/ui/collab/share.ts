/**
 * The parts of writing together that load Yjs and y-websocket. Loaded only
 * when a Story is shared (StoryCollab imports it dynamically): lib0 reads
 * localStorage as it loads, which throws in browsers that block storage
 * (school Chromebooks), so it must never be in the bundle every admin page
 * loads.
 */
import { cursorPassage } from "@byline/editor/collab";
import { Doc, encodeStateAsUpdate } from "yjs";
import { connectStory, type StoryConnection } from "../../collab/client";

export { cursorPassage };
export type Share = { doc: Doc; connection: StoryConnection; snapshot: () => Uint8Array };

export function openShare(options: { url: string; storyId: number; generation: string; draft?: string }): Share {
  const doc = new Doc();
  const connection = connectStory({ ...options, doc });
  return { doc, connection, snapshot: () => encodeStateAsUpdate(doc) };
}

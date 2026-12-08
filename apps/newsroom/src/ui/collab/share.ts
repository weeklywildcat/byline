/**
 * The parts of writing together that load Yjs and y-websocket. Loaded only
 * when a Story is shared (StoryCollab imports it dynamically): lib0 reads
 * localStorage as it loads, which throws in browsers that block storage
 * (school Chromebooks), so it must never be in the bundle every admin page
 * loads.
 */
import { Doc, encodeStateAsUpdate } from "yjs";
import { connectStory, type StoryConnection } from "../../collab/client";

export type Share = { doc: Doc; connection: StoryConnection; snapshot: () => Uint8Array };

export function openShare(options: { url: string; storyId: number; generation: string; initialState: Uint8Array | null }): Share {
  const doc = new Doc();
  const connection = connectStory({ ...options, doc });
  return { doc, connection, snapshot: () => encodeStateAsUpdate(doc) };
}

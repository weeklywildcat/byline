"use client";

import { lazy, Suspense } from "react";
import { useStoryCollab } from "./StoryCollab";

// Loads Yjs only for a shared Story (see ./share.ts for why).
const Sync = lazy(() => import("./SharedFieldsSync").then((module) => ({ default: module.SharedStoryFieldsSync })));

/** Keeps the Story form and the shared document in step, when the Story is shared. */
export function SharedStoryFields() {
  const collab = useStoryCollab();
  if (!collab?.session?.enabled || !collab.doc) return null;
  // One document per mount: an alternative draft's headline must never be taken for an edit to the Story's.
  return <Suspense fallback={null}><Sync key={collab.doc.clientID} /></Suspense>;
}

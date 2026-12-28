/** Request-context key a shared-draft checkpoint writes under (src/collab/document.ts). Kept tiny so Story hooks can import it. */
export const COLLAB_WRITE = "bylineCollabWrite";
export type CollabWriteContext = { documentId: number; seq: number; contributors: number[] };

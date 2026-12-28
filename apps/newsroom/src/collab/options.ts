import type { CollaborationMode } from "./config";

export const WRITING_TOGETHER_OPTIONS = [
  { value: "on", label: "Every story" },
  { value: "pilot", label: "Only stories you choose" },
  { value: "off", label: "Off" }
] satisfies Array<{ value: CollaborationMode; label: string }>;

export type WritingTogether = { mode: CollaborationMode; /** Set by BYLINE_COLLABORATION on the server, so it can't be changed here. */ locked: boolean };

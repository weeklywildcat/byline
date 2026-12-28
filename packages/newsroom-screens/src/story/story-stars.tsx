"use client";

import { createContext, use } from "react";

/** Personal UI state, supplied by the host. Never a Story field or workflow state. */
export type StoryStars = {
  ids: ReadonlySet<number>;
  ready: boolean;
  error?: boolean;
  reload: () => void;
  busy: boolean;
  toggle: (id: number) => void;
};

export const StoryStarsProvider = createContext<StoryStars | null>(null);
export const useStoryStars = () => use(StoryStarsProvider);

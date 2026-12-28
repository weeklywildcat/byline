"use client";

import { createContext, use } from "react";
import { Star } from "lucide-react";
import { Button } from "@byline/newsroom-ui/ui/button";
import { cn } from "@byline/newsroom-ui/lib/utils";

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

export function StoryStarButton({ id }: { id: number }) {
  const stars = useStoryStars();
  if (!stars) return null;
  const starred = stars.ids.has(id);
  const label = starred ? "Unstar story" : "Star story";
  return <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={stars.error ? "Starred stories unavailable" : label} aria-pressed={starred} disabled={!stars.ready || stars.busy} onClick={() => stars.toggle(id)} data-story-star="">
    <Star aria-hidden="true" className={cn(starred && "fill-current text-amber-600 dark:text-amber-400")} />
  </Button>;
}

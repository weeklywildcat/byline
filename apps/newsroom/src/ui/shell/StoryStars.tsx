"use client";

import { StoryStarsProvider } from "@byline/newsroom-screens/story/story-stars";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { useNewsroomAccount, useNewsroomRoutes } from "./account";
import { normalizeStoryStars, STORY_STARS_LIMIT, STORY_STARS_PREFERENCE, toggleStoryStar } from "./story-stars-model";

/** Payload's own per-account Preferences endpoint. Check write results before
 * changing the stars, so a failed save never silently claims success. */
export function StoryStars({ children }: { children: ReactNode }) {
  const account = useNewsroomAccount();
  const { api } = useNewsroomRoutes();
  const accountId = account?.id;
  const endpoint = `${api}/payload-preferences/${encodeURIComponent(STORY_STARS_PREFERENCE)}`;
  const queryKey = ["byline", "story-stars", accountId] as const;
  const client = useQueryClient();
  const query = useQuery({
    queryKey,
    enabled: accountId != null,
    queryFn: async ({ signal }) => {
      const response = await fetch(endpoint, { signal, credentials: "include", headers: { Accept: "application/json" } });
      if (response.status === 404) return [];
      if (!response.ok) throw new Error("Starred stories could not be loaded.");
      return normalizeStoryStars((await response.json()).value);
    },
    staleTime: 30_000,
    retry: false
  });
  const lock = useRef(false);
  const mutation = useMutation({
    mutationFn: async ({ ids }: { ids: number[]; accountId: typeof accountId }) => {
      const response = await fetch(endpoint, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value: ids }) });
      if (!response.ok) throw new Error("Starred stories could not be saved.");
      return ids;
    },
    onMutate: (variables) => client.cancelQueries({ queryKey: ["byline", "story-stars", variables.accountId] }),
    onSuccess: (ids, variables) => client.setQueryData(["byline", "story-stars", variables.accountId], ids),
    onError: () => toast.error("Could not save starred stories. Try again."),
    onSettled: () => { lock.current = false; }
  });
  const ids = useMemo(() => new Set(query.data ?? []), [query.data]);
  const ready = query.data !== undefined;
  const toggle = (id: number) => {
    if (!ready || lock.current || accountId == null) return;
    if (!ids.has(id) && ids.size >= STORY_STARS_LIMIT) { toast.error("Unstar a story before adding another."); return; }
    lock.current = true;
    mutation.mutate({ ids: toggleStoryStar(query.data ?? [], id), accountId });
  };
  return <StoryStarsProvider value={account ? { ids, ready, error: query.isError, reload: () => void query.refetch(), busy: mutation.isPending, toggle } : null}>{children}</StoryStarsProvider>;
}

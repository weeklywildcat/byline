import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Button } from "@byline/newsroom-ui/ui/button";
import { NewsroomLink } from "@byline/newsroom-ui/components/newsroom-link";
import { ActivityList, ActivitySkeleton } from "./ActivityList";
import { activityKeys, type ActivityFetchers } from "./activity-api";
import { activityQuery, type ActivityScope } from "./activity-model";

/** How many entries Home shows before "View all activity". */
export const HOME_ACTIVITY_LIMIT = 10;

/**
 * Home's recent activity: the latest work in the newsroom, or on the reader's
 * own stories and Projects (the Home scope). Its own query, refreshed in the
 * background, so the rest of Home never waits on it or fails with it.
 */
export function HomeActivity({ fetchers, scope, href, timezone, now }: { fetchers: ActivityFetchers; scope: ActivityScope; href?: string; timezone: string; now: Date }) {
  const query = useQuery({
    queryKey: activityKeys.home(scope),
    queryFn: () => fetchers.getActivity(activityQuery({ scope }, null, HOME_ACTIVITY_LIMIT)),
    refetchInterval: 120_000,
    refetchOnWindowFocus: true,
    staleTime: 30_000
  });
  const items = query.data?.items ?? [];
  return <div className="flex flex-col px-4.5 py-2" aria-busy={query.isPending || undefined}>
    {query.isPending ? <ActivitySkeleton rows={4} />
      : query.isError && !query.data ? <p className="py-2 text-sm text-muted-foreground">Activity couldn't be loaded. <Button variant="link" size="xs" className="h-auto p-0 align-baseline" onClick={() => void query.refetch()}>Try again</Button></p>
        : items.length ? <ActivityList entries={items} timezone={query.data?.timezone ?? timezone} now={now} label="Recent activity" />
          : <p className="py-2 text-sm text-muted-foreground">{scope === "mine" ? "Nothing has happened on your work yet." : "No newsroom activity yet."}</p>}
    {href && items.length ? <NewsroomLink href={href} className="mt-1 inline-flex items-center gap-1 self-start py-1 text-sm font-medium text-primary underline-offset-4 hover:underline">View all activity<ChevronRight className="size-4" aria-hidden="true" /></NewsroomLink> : null}
  </div>;
}

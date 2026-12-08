import { useMemo, useState, type KeyboardEvent } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { NewsroomLink } from "@byline/newsroom-ui/components/newsroom-link";
import { initials } from "@byline/newsroom-ui/components/attribution";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "@byline/newsroom-ui/ui/avatar";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@byline/newsroom-ui/ui/card";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@byline/newsroom-ui/ui/tooltip";
import { exactDate } from "../home/newsroom-model";
import { ActivityList, ActivitySkeleton } from "./ActivityList";
import { activityKeys, type ActivityFetchers } from "./activity-api";
import {
  ACTIVITY_CATEGORIES,
  activityQuery,
  CATEGORY_LABELS,
  contributionLevel,
  contributionWeeks,
  type ContributionDay,
  type StaffProfile as Profile
} from "./activity-model";

/**
 * A staff member's internal profile (docs/newsroom-activity.md#staff-profiles):
 * who they are, their public bylines, and what they've worked on, as far as
 * the reader may see. Not the public author page and not People admin. No
 * rankings, scores or streaks: the calendar is shaded against this person's
 * own year only.
 */

const LEVEL_CLASS = ["bg-muted", "bg-primary/25", "bg-primary/45", "bg-primary/70", "bg-primary"] as const;
const PRESENCE: Record<NonNullable<Profile["presence"]>, { label: string; className: string }> = {
  active: { label: "Active in Byline now", className: "bg-green-600" },
  away: { label: "Away", className: "bg-amber-500" },
  offline: { label: "Not in Byline", className: "bg-muted-foreground/40" }
};

const dayLabel = (day: string) => new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

function describeDay(day: ContributionDay): string {
  if (!day.count) return `No contributions on ${dayLabel(day.day)}`;
  const kinds = ACTIVITY_CATEGORIES.filter((category) => day.categories[category]).map((category) => `${CATEGORY_LABELS[category].toLowerCase()} ${day.categories[category]}`);
  return `${day.count} contribution${day.count === 1 ? "" : "s"} on ${dayLabel(day.day)}: ${kinds.join(", ")}`;
}

/** Arrow keys between days: up and down within a week, left and right across weeks. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
  const from = (event.target as HTMLElement).dataset.index;
  if (!step || from === undefined) return;
  const target = event.currentTarget.querySelector<HTMLElement>(`[role="gridcell"][data-index="${Number(from) + step}"]`);
  if (!target) return;
  event.preventDefault();
  (event.target as HTMLElement).tabIndex = -1;
  target.tabIndex = 0;
  target.focus();
}

/** A year of work as a week-by-day grid. Each cell is focusable and named, so it reads without the colours. */
export function ContributionCalendar({ contributions, period = "the last year" }: { contributions: Profile["contributions"]; period?: string }) {
  const weeks = useMemo(() => contributionWeeks(contributions), [contributions]);
  const max = Math.max(0, ...contributions.days.map((day) => day.count));
  const total = contributions.days.reduce((sum, day) => sum + day.count, 0);
  const months = weeks.map((week, index) => {
    const first = week.find(Boolean);
    const month = first ? first.day.slice(0, 7) : "";
    const previous = weeks[index - 1]?.find(Boolean)?.day.slice(0, 7);
    return month && month !== previous ? new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" }).format(new Date(`${month}-15T12:00:00Z`)) : "";
  });
  return <div className="flex flex-col gap-3">
    <p className="text-sm text-muted-foreground">{total ? `${total} contribution${total === 1 ? "" : "s"} in ${period}` : `No contributions in ${period}`}{contributions.partial ? " (the busiest days may be undercounted)" : ""}.</p>
    <div className="overflow-x-auto pb-1 [scrollbar-width:thin]">
      <div role="grid" aria-label={`Contributions in ${period}, by week. Use the arrow keys to move between days.`} onKeyDown={moveFocus} className="inline-grid grid-flow-col grid-rows-[auto_repeat(7,0.75rem)] gap-[3px]">
        {weeks.map((week, column) => <div key={column} role="row" className="contents">
          <span aria-hidden="true" className="h-4 w-3 overflow-visible text-[10px] leading-4 whitespace-nowrap text-muted-foreground">{months[column]}</span>
          {week.map((day, row) => day
            ? <Tooltip key={day.day}>
              <TooltipTrigger render={<span role="gridcell" tabIndex={day.day === contributions.end ? 0 : -1} data-index={column * 7 + row} data-day={day.day} data-count={day.count} aria-label={describeDay(day)} className={cn("size-3 rounded-[3px] outline-none focus-visible:ring-2 focus-visible:ring-ring", LEVEL_CLASS[contributionLevel(day.count, max)])} />} />
              <TooltipContent>{describeDay(day)}</TooltipContent>
            </Tooltip>
            : <span key={`${column}-${row}`} role="presentation" className="size-3" />)}
        </div>)}
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
      <span className="flex items-center gap-1" aria-hidden="true">Less{LEVEL_CLASS.map((className) => <span key={className} className={cn("size-3 rounded-[3px]", className)} />)}More</span>
      {ACTIVITY_CATEGORIES.filter((category) => contributions.totals[category]).map((category) => <span key={category}>{CATEGORY_LABELS[category]} <span className="font-medium text-foreground tabular-nums">{contributions.totals[category]}</span></span>)}
    </div>
  </div>;
}

function ProfileHeader({ profile }: { profile: Profile }) {
  const { person, presence } = profile;
  return <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
    <div className="relative w-fit">
      <Avatar size="lg" className={cn("size-16 data-[size=lg]:size-16", person.active === false && "grayscale")}>
        {person.avatarUrl ? <AvatarImage src={person.avatarUrl} alt="" /> : null}
        <AvatarFallback className="text-lg font-medium">{initials(person.name)}</AvatarFallback>
      </Avatar>
      {presence ? <span role="img" aria-label={PRESENCE[presence].label} title={PRESENCE[presence].label} className={cn("absolute right-0.5 bottom-0.5 size-3.5 rounded-full ring-2 ring-background", PRESENCE[presence].className)} /> : null}
    </div>
    <div className="flex min-w-0 flex-col gap-1">
      <h1 className="text-xl font-semibold text-balance">{person.name}{person.pronouns ? <span className="ml-2 text-sm font-normal text-muted-foreground">{person.pronouns}</span> : null}</h1>
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {person.newsroomRole ? <span>{person.newsroomRole}</span> : null}
        <Badge variant="secondary">{person.role}</Badge>
        {person.active === false ? <Badge variant="outline">Account disabled</Badge> : null}
        {person.self ? <Badge variant="outline">You</Badge> : null}
      </div>
      {person.bio ? <p className="max-w-prose text-sm text-pretty">{person.bio}</p> : null}
      {person.publicHref ? <a href={person.publicHref} target="_blank" rel="noreferrer" className="inline-flex w-fit items-center gap-1 text-sm text-primary underline-offset-4 hover:underline">Public author page<ExternalLink className="size-3.5" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span></a> : null}
    </div>
  </div>;
}

export function StaffProfileView({ fetchers, userId, timezone, now = new Date() }: { fetchers: ActivityFetchers; userId: number; timezone: string; now?: Date }) {
  const [year, setYear] = useState<string | null>(null);
  const profile = useQuery({ queryKey: activityKeys.staff(userId, year), queryFn: () => fetchers.getStaff(userId, year), placeholderData: previous => previous?.person.id === userId ? previous : undefined });
  const feed = useInfiniteQuery({
    queryKey: activityKeys.feed(`staff:${userId}`),
    queryFn: ({ pageParam }) => fetchers.getActivity(activityQuery({ person: userId }, pageParam, 25)),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined
  });
  const entries = useMemo(() => feed.data?.pages.flatMap((page) => page.items) ?? [], [feed.data]);
  if (profile.isPending) return <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading profile"><div className="flex items-center gap-4"><Skeleton className="size-16 rounded-full" /><div className="flex flex-col gap-2"><Skeleton className="h-6 w-48" /><Skeleton className="h-4 w-32" /></div></div><Skeleton className="h-32 w-full" /></div>;
  if (profile.isError || !profile.data) return <InlineAlert title="This profile isn't available">{(profile.error as { message?: string } | null)?.message ?? "It couldn't be loaded."} <Button variant="link" size="xs" className="h-auto p-0 align-baseline" onClick={() => void profile.refetch()}>Try again</Button></InlineAlert>;
  const data = profile.data;
  const zone = data.timezone ?? timezone;
  const currentYear = new Intl.DateTimeFormat("en", { timeZone: zone, year: "numeric" }).format(now);
  return <div className="flex min-w-0 flex-col gap-5" data-staff-profile={userId}>
    <ProfileHeader profile={data} />
    <Card className="shadow-xs">
      <CardHeader><CardTitle role="heading" aria-level={2}>Contributions</CardTitle><CardDescription>Newsroom work you can see, including historical imports: one per story, project or kind of work each day, however many saves it took.</CardDescription>
        <div className="flex flex-wrap items-center gap-2 pt-1" aria-label="Contribution period">
          <Button size="sm" variant="outline" aria-label="Earlier contribution year" disabled={year === "1900"} onClick={() => setYear(year ? String(Number(year) - 1) : currentYear)}><ChevronLeft aria-hidden="true" /></Button>
          <span className="text-sm tabular-nums" aria-live="polite">{year ?? "Last 12 months"}</span>
          <Button size="sm" variant="outline" aria-label="Later contribution year" disabled={year === null} onClick={() => setYear(year === currentYear ? null : String(Number(year) + 1))}><ChevronRight aria-hidden="true" /></Button>
          {year ? <Button size="sm" variant="ghost" onClick={() => setYear(null)}>Last 12 months</Button> : null}
        </div>
      </CardHeader>
      <CardContent>{profile.isPlaceholderData ? <Skeleton className="h-36 w-full" aria-label="Loading contribution year" /> : <ContributionCalendar contributions={data.contributions} period={year ?? "the last year"} />}</CardContent>
    </Card>
    <div className="grid grid-cols-1 gap-5 @min-[900px]/staff:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] @min-[900px]/staff:items-start">
      <Card className="shadow-xs">
        <CardHeader><CardTitle role="heading" aria-level={2}>Recent activity</CardTitle><CardDescription>Internal work, newest first. Never shown publicly.</CardDescription></CardHeader>
        <CardContent className="flex flex-col gap-3">
          {feed.isPending ? <ActivitySkeleton /> : feed.isError && !feed.data ? <p className="text-sm text-muted-foreground">Activity couldn't be loaded.</p>
            : entries.length ? <ActivityList entries={entries} timezone={zone} now={now} byDay label={`${data.person.name}'s activity`} />
              : <p className="text-sm text-muted-foreground">No activity you can see yet.</p>}
          {feed.hasNextPage ? <Button type="button" variant="outline" size="sm" className="self-center" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>{feed.isFetchingNextPage ? "Loading…" : "Show older activity"}</Button> : null}
        </CardContent>
      </Card>
      <Card className="shadow-xs">
        <CardHeader><CardTitle role="heading" aria-level={2}>Published bylines</CardTitle><CardDescription>Public credit on the site. Separate from who published or edited a story.</CardDescription></CardHeader>
        <CardContent>
          {data.credits.stories.length ? <ItemGroup className="gap-0" aria-label="Published bylines">{data.credits.stories.map((story) => <Item key={story.id} size="xs" className="px-0" render={<NewsroomLink href={story.href} />}>
            <ItemContent><ItemTitle className="line-clamp-2">{story.title}</ItemTitle>{story.publishedAt ? <ItemDescription>{exactDate(story.publishedAt, zone)}</ItemDescription> : null}</ItemContent>
          </Item>)}</ItemGroup> : <p className="text-sm text-muted-foreground">{data.person.publicHref || data.credits.total === 0 ? "No published bylines yet." : ""}</p>}
          {data.credits.total > data.credits.stories.length ? <p className="pt-2 text-xs text-muted-foreground">{data.credits.total} published stories in all.</p> : null}
        </CardContent>
      </Card>
    </div>
  </div>;
}

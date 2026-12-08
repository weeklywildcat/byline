import { Fragment, useMemo, type ReactNode } from "react";
import { Attribution } from "@byline/newsroom-ui/components/attribution";
import { NewsroomLink } from "@byline/newsroom-ui/components/newsroom-link";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@byline/newsroom-ui/ui/tooltip";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { exactDate, relativeTime } from "../home/newsroom-model";
import {
  activityByDay,
  activitySentence,
  actorLabel,
  dayHeading,
  groupActivity,
  historicalSourceLabel,
  type ActivityEntry,
  type ActivityGroup,
  type ActivitySubject
} from "./activity-model";

/**
 * Activity rows, shared by Home, the Activity workspace, staff profiles, a
 * Story and a Project. Who (with the app they worked through), a sentence
 * whose record is a link, and when: relative, exact on hover or focus.
 */

type Here = { kind: ActivitySubject["kind"]; id: number };

function When({ at, timezone, now }: { at: string; timezone: string; now: Date }) {
  const exact = exactDate(at, timezone);
  return <Tooltip>
    <TooltipTrigger render={<time dateTime={at} tabIndex={0} aria-label={exact} className="touch-hit rounded-sm text-xs whitespace-nowrap text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50" />}>
      {relativeTime(at, timezone, now)}
    </TooltipTrigger>
    <TooltipContent>{exact}</TooltipContent>
  </Tooltip>;
}

function SubjectText({ subject, here }: { subject: ActivitySubject; here?: Here | null }) {
  if (here && here.kind === subject.kind && here.id === subject.id) return <>{subject.kind === "story" ? "this story" : subject.kind === "project" ? "this project" : subject.label}</>;
  const label = subject.kind === "story" || subject.kind === "project" || subject.kind === "poll" || subject.kind === "data-project" ? <span className="font-medium">{subject.label}</span> : <>{subject.label}</>;
  return subject.href
    ? <NewsroomLink href={subject.href} className="underline-offset-2 hover:underline focus-visible:underline">{label}</NewsroomLink>
    : label;
}

export function ActivityRow({ group, timezone, now, here, className }: { group: ActivityGroup; timezone: string; now: Date; here?: Here | null; className?: string }) {
  const { first, count } = group;
  const name = actorLabel(first);
  const parts = activitySentence(group);
  const detail = count === 1 ? first.detail : null;
  return <Item size="xs" role="listitem" data-activity={first.action} data-activity-id={first.id} className={cn("items-start gap-2.5 rounded-none px-0", className)}>
    <ItemMedia className="pt-0.5"><Attribution value={{ actor: first.actor, origin: first.attribution.origin, application: first.attribution.application, onBehalfOf: first.attribution.onBehalfOf }} /></ItemMedia>
    <ItemContent className="min-w-0 gap-0.5">
      <ItemTitle className="line-clamp-none block font-normal leading-5 text-pretty">
        {first.actor?.href ? <NewsroomLink href={first.actor.href} className="font-medium underline-offset-2 hover:underline focus-visible:underline">{name}</NewsroomLink> : <span className="font-medium">{name}</span>}
        {" "}
        {parts.map((part, index) => part.kind === "text" ? <Fragment key={index}>{part.text}</Fragment> : <SubjectText key={index} subject={part.subject} here={here} />)}
      </ItemTitle>
      {first.historical ? <ItemDescription className="text-xs leading-4">Archived · {historicalSourceLabel(first.historical.source)}{first.historical.evidence === "unattributed" ? " · Actor not recorded" : first.historical.evidence === "revision" ? " · Saved revision" : first.historical.evidence === "verified-media" ? " · Verified upload" : " · Original activity log"}</ItemDescription> : null}
      {detail ? <ItemDescription className="line-clamp-2 text-xs leading-4">{detail}</ItemDescription> : null}
    </ItemContent>
    <ItemActions className="pt-0.5"><When at={first.occurredAt} timezone={timezone} now={now} /></ItemActions>
  </Item>;
}

/** Rows, grouped into bursts. `byDay` adds date headings (the Activity workspace and profiles). */
export function ActivityList({ entries, timezone, now, here, byDay = false, label = "Activity", className }: { entries: ActivityEntry[]; timezone: string; now: Date; here?: Here | null; byDay?: boolean; label?: string; className?: string }) {
  const groups = useMemo(() => groupActivity(entries), [entries]);
  if (!byDay) {
    return <ItemGroup role="list" aria-label={label} className={cn("gap-0 divide-y divide-border/60", className)}>
      {groups.map((group) => <ActivityRow key={group.key} group={group} timezone={timezone} now={now} here={here} className="py-2" />)}
    </ItemGroup>;
  }
  return <div className={cn("flex flex-col gap-5", className)}>
    {activityByDay(groups, timezone).map(({ day, groups: rows }) => {
      const heading = dayHeading(day, timezone, now);
      return <section key={day} aria-label={heading} className="flex flex-col gap-1">
        <h3 className="sticky top-0 z-[1] bg-background/95 py-1 text-xs font-medium tracking-wide text-muted-foreground uppercase backdrop-blur">{heading}</h3>
        <ItemGroup role="list" aria-label={`${label}, ${heading}`} className="gap-0 divide-y divide-border/60">
          {rows.map((group) => <ActivityRow key={group.key} group={group} timezone={timezone} now={now} here={here} className="py-2" />)}
        </ItemGroup>
      </section>;
    })}
  </div>;
}

export function ActivitySkeleton({ rows = 5 }: { rows?: number }) {
  return <div aria-label="Loading activity" aria-busy="true" className="flex flex-col gap-3 py-1">
    {Array.from({ length: rows }, (_, index) => <div key={index} className="flex items-start gap-2.5">
      <Skeleton className="size-6 shrink-0 rounded-full" />
      <div className="flex flex-1 flex-col gap-1.5"><Skeleton className="h-4 w-4/5" /><Skeleton className="h-3 w-1/4" /></div>
    </div>)}
  </div>;
}

export function ActivityNote({ children }: { children: ReactNode }) {
  return <p className="py-3 text-sm text-muted-foreground">{children}</p>;
}

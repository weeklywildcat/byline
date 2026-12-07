"use client";

import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Card } from "@byline/newsroom-ui/ui/card";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import type { UseQueryResult } from "@tanstack/react-query";
import { AlertTriangle, CalendarDays, ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { DECISION_LABELS, needsDecision, type ForwardPlanningPayload, type PlannedEvent } from "../../forward-planning/model";
import { formatWhen } from "./forward-planning-api";

const COLLAPSED = 4;

function status(item: PlannedEvent) {
  if (item.change) return <Badge variant="destructive"><AlertTriangle data-icon="inline-start" aria-hidden="true" />{item.change.cancelled ? "Cancelled" : "Moved"}</Badge>;
  if (item.cancelled) return <Badge variant="secondary">Cancelled</Badge>;
  if (item.decision === null) return <Badge variant="outline">No plan</Badge>;
  return <Badge variant={item.decision === "cover" ? "default" : "secondary"}>{DECISION_LABELS[item.decision]}</Badge>;
}

/**
 * Forward planning beside the Calendar: the next three weeks of school and
 * private events, changed plans and undecided events first. Each row opens
 * the event's plan; nothing here is edited inline.
 */
export function ComingUp({ query, timeZone, onOpen }: { query: UseQueryResult<ForwardPlanningPayload>; timeZone: string; onOpen: (key: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  if (query.isPending) return <Skeleton className="h-24 w-full rounded-xl" />;
  if (query.isError) return <InlineAlert onAction={() => void query.refetch()} actionLabel="Try again">Upcoming events couldn't be loaded. The calendar still shows everything else.</InlineAlert>;
  const data = query.data;
  if (!data.items.length) return null;
  // What needs someone first, then the rest in time order.
  const attention = data.items.filter((item) => item.change || needsDecision(item));
  const ordered = [...attention, ...data.items.filter((item) => !attention.includes(item))];
  const shown = expanded ? ordered : ordered.slice(0, COLLAPSED);

  return (
    <Card className="gap-0 py-0" data-coming-up="">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-sm font-medium">Coming up</h2>
        <span className="text-xs text-muted-foreground">Next {Math.round((Date.parse(`${data.to}T00:00:00Z`) - Date.parse(`${data.from}T00:00:00Z`)) / 86_400_000) + 1} days</span>
        <div className="ml-auto flex flex-wrap gap-1.5">
          {data.counts.changed ? <Badge variant="destructive">{data.counts.changed} changed</Badge> : null}
          {data.counts.undecided ? <Badge variant="outline">{data.counts.undecided} need a decision</Badge> : null}
          {data.counts.covering ? <Badge variant="secondary">{data.counts.covering} covering</Badge> : null}
        </div>
      </div>
      <ul className="divide-y">
        {shown.map((item) => (
          <li key={item.key}>
            <button type="button" className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none any-pointer-coarse:min-h-11" onClick={() => onOpen(item.key)} data-coming-up-item={item.key}>
              <span className="w-full text-xs tabular-nums text-muted-foreground sm:w-44 sm:shrink-0">{formatWhen(item.startAt, item.endAt, item.allDay, timeZone)}</span>
              <span className={`min-w-0 flex-1 truncate text-sm font-medium ${item.cancelled ? "line-through opacity-70" : ""}`}>{item.title}{item.private ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">Private</span> : null}</span>
              {item.lead ? <span className="text-xs text-muted-foreground">{item.lead.name}</span> : null}
              {status(item)}
            </button>
          </li>
        ))}
      </ul>
      {ordered.length > COLLAPSED ? <div className="border-t px-2 py-1.5">
        <Button variant="ghost" size="sm" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
          {expanded ? <><ChevronUp data-icon="inline-start" aria-hidden="true" />Show fewer</> : <><ChevronDown data-icon="inline-start" aria-hidden="true" />Show all {ordered.length}</>}
        </Button>
      </div> : null}
    </Card>
  );
}

"use client";

import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@byline/newsroom-ui/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@byline/newsroom-ui/ui/input-group";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { calendarFeedKey, type ForwardPlanningApi, type NewFeed } from "./forward-planning-api";

const when = (value: string | null) => (value ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : null);

/**
 * Subscribe to your own commitments in Apple Calendar, Google Calendar or
 * Outlook. The address is shown once, when it is made; making a new one or
 * turning it off stops the old one at once.
 */
export function CalendarFeedDialog({ api, open, onOpenChange }: { api: ForwardPlanningApi; open: boolean; onOpenChange: (open: boolean) => void }) {
  const client = useQueryClient();
  const status = useQuery({ queryKey: calendarFeedKey, queryFn: api.feed, enabled: open });
  const [fresh, setFresh] = useState<NewFeed | null>(null);
  const rotate = useMutation({
    mutationFn: api.rotateFeed,
    onSuccess: (feed) => { setFresh(feed); client.setQueryData(calendarFeedKey, feed); },
    onError: (error) => toast.error("Couldn't make a calendar link", { description: (error as Error).message })
  });
  const revoke = useMutation({
    mutationFn: api.revokeFeed,
    onSuccess: (feed) => { setFresh(null); client.setQueryData(calendarFeedKey, feed); toast.success("Calendar link turned off"); },
    onError: (error) => toast.error("Couldn't turn the link off", { description: (error as Error).message })
  });
  const url = fresh ? fresh.url ?? (typeof window === "undefined" ? fresh.path : `${window.location.origin}${fresh.path}`) : null;
  const webcal = url ? url.replace(/^https?:/, "webcal:") : null;
  const pending = rotate.isPending || revoke.isPending;
  const active = status.data?.active ?? false;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) setFresh(null); onOpenChange(next); }}>
      <DialogContent className="sm:max-w-lg" data-calendar-feed-dialog="">
        <DialogHeader>
          <DialogTitle>Subscribe in your calendar app</DialogTitle>
          <DialogDescription>A private link to your own work: appointments, interviews, meetings, due dates, story deadlines and events you're leading. It holds titles and times only, and updates about once an hour.</DialogDescription>
        </DialogHeader>
        {status.isPending ? <Skeleton className="h-16" /> : null}
        {url ? <Field>
          <FieldLabel htmlFor="calendar-feed-url">Your calendar link</FieldLabel>
          <InputGroup>
            <InputGroupInput id="calendar-feed-url" readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
            <InputGroupAddon align="inline-end">
              <InputGroupButton aria-label="Copy link" onClick={() => { void navigator.clipboard?.writeText(url).then(() => toast.success("Link copied")); }}><Copy aria-hidden="true" /></InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription>Copy it now: Byline won't show it again. Anyone with the link can see these titles and times, so don't share it.</FieldDescription>
        </Field> : status.data ? <InlineAlert title={active ? "Your link is on" : "No link yet"}>
          {active ? `Made ${when(status.data.createdAt)}.${status.data.lastUsedAt ? ` Last read ${when(status.data.lastUsedAt)}.` : " Not read yet."} For a fresh copy, make a new link: the old one stops working.` : "Make a link, then add it to your calendar app as a subscription."}
        </InlineAlert> : null}
        <DialogFooter className="flex-row flex-wrap">
          {webcal ? <Button render={<a href={webcal} />} nativeButton={false}><CalendarPlus data-icon="inline-start" aria-hidden="true" />Open in calendar app</Button> : null}
          <Button variant={url ? "outline" : "default"} disabled={pending || status.isPending} onClick={() => rotate.mutate()}>{active ? "Make a new link" : "Make my link"}</Button>
          {active ? <Button variant="ghost" className="text-destructive sm:mr-auto" disabled={pending} onClick={() => revoke.mutate()}>Turn off</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

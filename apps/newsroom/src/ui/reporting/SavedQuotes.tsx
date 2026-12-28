"use client";

import { StatusBadge } from "@byline/newsroom-ui/components/status-badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { useQuery } from "@tanstack/react-query";
import type { StoryScreenContext } from "../story/StoryScreen";
import { loadQuotes } from "./api";

/** Quotes from this Story's transcripts, with their verification status. */
export function SavedQuotes({ context }: { context: StoryScreenContext }) {
  const storyId = Number(context.storyId);
  const query = useQuery({ queryKey: ["byline", "story-quotes", storyId], queryFn: () => loadQuotes(context.api, storyId), enabled: Number.isSafeInteger(storyId) && storyId > 0 });
  const quotes = query.data?.quotes ?? [];
  if (!quotes.length) return null;
  const verified = quotes.filter((quote) => quote.state === "verified").length;
  return (
    <section aria-labelledby="plan-quotes" className="flex flex-col gap-2" data-plan-quotes="">
      <h3 id="plan-quotes" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Saved quotes <span className="ml-1 font-normal normal-case tabular-nums">{verified} of {quotes.length} verified</span></h3>
      <ul className="grid gap-3 @min-[600px]/plan-card:grid-cols-2 @min-[600px]/plan-card:gap-x-8">
        {quotes.map((quote) => (
          <li key={quote.id} className="grid gap-1 border-l-2 border-border pl-3" data-saved-quote={quote.id} data-state={quote.state}>
            <p className="text-sm [overflow-wrap:anywhere]">“{quote.text}”</p>
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{quote.attribution || "No attribution recorded"}</span>
              <StatusBadge tone={quote.state === "verified" ? "done" : "neutral"}>{quote.state === "verified" ? "Verified" : "Not verified"}</StatusBadge>
              {quote.use.action === "blocked" ? <span className="font-medium text-destructive">Off the record</span> : null}
            </p>
            <Button type="button" size="xs" variant="ghost" className="-ml-2 w-fit text-muted-foreground" onClick={() => context.openReporting?.(quote.transcriptId)}>Open transcript</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

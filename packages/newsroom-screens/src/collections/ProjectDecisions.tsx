import { useState } from "react";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Field, FieldDescription, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { shortDateTime } from "../home/newsroom-model";
import type { CollectionDetail } from "./collection-model";
import type { CollectionActions } from "./collection-query";

const SHOWN = 5;

/**
 * The Project's decision log, newest first. Recording is one step and
 * permanent: a change of mind is a new decision, so the log stays a true
 * record of what was decided, by whom and when.
 */
export function ProjectDecisions({
  detail,
  actions,
  timezone,
  editable,
}: {
  detail: CollectionDetail;
  actions: CollectionActions;
  timezone: string;
  editable: boolean;
}) {
  const [text, setText] = useState("");
  const [all, setAll] = useState(false);
  const decisions = [...(detail.decisions ?? [])].reverse();
  const shown = all ? decisions : decisions.slice(0, SHOWN);
  return (
    <section aria-labelledby="project-decisions">
      <h2 id="project-decisions" className="mb-3 text-base font-semibold">
        Decisions
        {decisions.length ? <span className="ml-2 text-sm font-normal text-muted-foreground">{decisions.length}</span> : null}
      </h2>
      {editable ? (
        <form
          className="mb-4 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!text.trim()) return;
            actions.decision.mutate(text.trim(), { onSuccess: () => setText("") });
          }}
        >
          <Field>
            <FieldLabel htmlFor="project-decision" className="sr-only">New decision</FieldLabel>
            <Textarea id="project-decision" rows={2} maxLength={2000} value={text} placeholder="We decided to…" onChange={(event) => setText(event.target.value)} />
            <FieldDescription>Decisions are permanent. To change course, record a new one.</FieldDescription>
          </Field>
          <div>
            <Button type="submit" size="sm" disabled={!text.trim() || actions.decision.isPending}>Record decision</Button>
          </div>
        </form>
      ) : null}
      {decisions.length ? (
        <ItemGroup className="gap-0" data-project-decisions="">
          {shown.map((d) => (
            <Item key={d.id} size="sm">
              <ItemContent>
                <ItemTitle className="line-clamp-none font-normal whitespace-pre-wrap">{d.text}</ItemTitle>
                <ItemDescription>{[d.decidedBy?.name, d.decidedAt ? shortDateTime(d.decidedAt, timezone) : ""].filter(Boolean).join(" · ")}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <p className="text-sm text-muted-foreground">No decisions recorded yet.</p>
      )}
      {decisions.length > SHOWN ? (
        <Button variant="link" className="h-auto px-0" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${decisions.length}`}
        </Button>
      ) : null}
    </section>
  );
}

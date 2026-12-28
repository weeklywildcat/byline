"use client";

import type { WordPart } from "@byline/editor/passages";
import { Button } from "@byline/newsroom-ui/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@byline/newsroom-ui/ui/toggle-group";
import { useState, type ReactNode } from "react";
import type { Comparison, FieldChange, PassageView, RowView } from "../../writing/compare";

/**
 * How changes look everywhere they are shown: History, suggestions, merging
 * (docs/collaborative-writing.md#comparing). Added words are underlined and
 * tinted, removed ones struck through, so neither depends on colour, and
 * `ins` and `del` say the same to assistive technology.
 */
const ADDED = "rounded-sm bg-green-100 text-green-900 underline decoration-green-700 underline-offset-2 dark:bg-green-950 dark:text-green-200";
const REMOVED = "rounded-sm text-red-800 line-through decoration-red-800 dark:text-red-300 dark:decoration-red-300";

export function Words({ parts, show = "both" }: { parts: readonly WordPart[]; show?: "both" | "before" | "after" }) {
  return <>{parts.filter((part) => (show === "before" ? part.change !== "added" : show === "after" ? part.change !== "removed" : true)).map((part, index) => (
    part.change === "added" ? <ins key={index} className={ADDED}>{part.text}</ins>
      : part.change === "removed" ? <del key={index} className={REMOVED}>{part.text}</del>
        : part.change === "formatted" ? <span key={index} className="rounded-sm bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200" title="Formatting changed"><span className="sr-only">Formatting changed: </span>{part.text}</span>
          : <span key={index}>{part.text}</span>
  ))}</>;
}

const countLabel = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "+12 −4 words" with its meaning spelled out for assistive technology. */
export function Counts({ counts }: { counts: { wordsAdded: number; wordsRemoved: number } }) {
  if (!counts.wordsAdded && !counts.wordsRemoved) return null;
  return <span className="text-xs tabular-nums" aria-label={`${countLabel(counts.wordsAdded, "word")} added, ${countLabel(counts.wordsRemoved, "word")} removed`}>
    <span aria-hidden="true"><span className="text-green-800 dark:text-green-300">+{counts.wordsAdded}</span> <span className="text-red-800 dark:text-red-300">−{counts.wordsRemoved}</span></span>
  </span>;
}

function Side({ passage, parts, show, empty }: { passage: PassageView | null; parts: readonly WordPart[]; show: "before" | "after"; empty: string }) {
  if (!passage) return <p className="text-sm text-muted-foreground italic">{empty}</p>;
  return <PassageWords passage={passage}>{parts.length ? <Words parts={parts} show={show} /> : passage.text || passage.label}</PassageWords>;
}

function PassageWords({ passage, children }: { passage: PassageView; children: ReactNode }) {
  if (passage.kind === "block") return <div className="rounded-md border border-dashed p-2 text-sm"><p className="text-xs font-medium text-muted-foreground">{passage.label}{passage.media.length ? ` · Media ${passage.media.map((id) => `#${id}`).join(", ")}` : ""}</p><p className="[overflow-wrap:anywhere] whitespace-pre-wrap">{children}</p></div>;
  return <p className={`text-sm [overflow-wrap:anywhere] whitespace-pre-wrap ${passage.type === "heading" ? "text-base font-semibold" : passage.type === "quote" ? "border-l-2 pl-3 italic" : ""}`}>{children}</p>;
}

const whole = (text: string, change: "added" | "removed"): WordPart[] => [{ text, change }];

function Row({ row, view, action }: { row: RowView; view: "inline" | "side"; action: ReactNode }) {
  const parts = row.parts.length ? row.parts : row.change === "added" ? whole(row.after!.text || row.after!.label, "added") : row.change === "removed" ? whole(row.before!.text || row.before!.label, "removed") : [];
  const passage = (row.after ?? row.before)!;
  return <li className="grid gap-1.5 border-t py-3 first:border-t-0" data-compare-row={row.change}>
    <div className="flex min-h-6 items-center justify-between gap-2"><p className="text-xs text-muted-foreground">{passage.label} {row.change}{row.notes.length ? ` · ${row.notes.join(" · ")}` : ""}</p>{action}</div>
    {view === "inline"
      ? <PassageWords passage={passage}>{parts.length ? <Words parts={parts} /> : passage.text || passage.label}</PassageWords>
      : <div className="grid gap-3 sm:grid-cols-2"><div className="min-w-0"><span className="sr-only">Before: </span><Side passage={row.before} parts={parts} show="before" empty="Not there" /></div><div className="min-w-0"><span className="sr-only">After: </span><Side passage={row.after} parts={parts} show="after" empty="Taken out" /></div></div>}
  </li>;
}

const plain = (value: unknown): string => {
  if (value === null || value === undefined || value === "") return "(empty)";
  if (Array.isArray(value)) return value.length ? countLabel(value.length, "entry", "entries") : "(empty)";
  return typeof value === "object" ? "Set" : String(value);
};

function FieldRow({ change, action }: { change: FieldChange; action: ReactNode }) {
  return <li className="grid gap-1.5 border-t py-3 first:border-t-0" data-compare-field={change.field}>
    <div className="flex min-h-6 items-center justify-between gap-2"><p className="text-xs text-muted-foreground">{change.label}</p>{action}</div>
    <p className="text-sm [overflow-wrap:anywhere]">{change.parts ? <Words parts={change.parts} /> : <><del className={REMOVED}>{plain(change.before)}</del> <ins className={ADDED}>{plain(change.after)}</ins></>}</p>
  </li>;
}

/** Two drafts or versions against each other. `restore` offers each change's earlier side back, one at a time. */
export function ComparisonView({ comparison, restore }: { comparison: Comparison; restore?: { busy: boolean; row: (row: RowView) => void; field: (field: FieldChange) => void } | null }) {
  const [view, setView] = useState<"inline" | "side">("inline");
  const [all, setAll] = useState(false);
  const changed = comparison.rows.filter((row) => row.change !== "same");
  const shown = all ? comparison.rows : changed;
  const nothing = !changed.length && !comparison.fields.length;
  return <div className="grid gap-3" data-comparison="">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm" role="status">{nothing ? "These are the same." : <>{countLabel(changed.length + comparison.fields.length, "change")} <Counts counts={comparison.counts} /></>}</p>
      {nothing ? null : <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="xs" variant="ghost" aria-pressed={all} onClick={() => setAll(!all)}>{all ? "Only what changed" : "Show the whole story"}</Button>
        <ToggleGroup value={[view]} onValueChange={(next: string[]) => { if (next[0]) setView(next[0] as typeof view); }} variant="outline" size="sm" aria-label="How to show changes">
          <ToggleGroupItem value="inline">Together</ToggleGroupItem>
          <ToggleGroupItem value="side">Side by side</ToggleGroupItem>
        </ToggleGroup>
      </div>}
    </div>
    {comparison.fields.length ? <ul aria-label="Changed details" className="rounded-md border px-3">{comparison.fields.map((change) => <FieldRow key={change.field} change={change} action={restore && change.field !== "publishedAt" ? <Button type="button" size="xs" variant="ghost" disabled={restore.busy} onClick={() => restore.field(change)}>Restore this<span className="sr-only">: {change.label}</span></Button> : null} />)}</ul> : null}
    {shown.length ? <ul aria-label="Changed passages" className="rounded-md border px-3">{shown.map((row) => <Row key={row.id} row={row} view={view} action={restore && row.change !== "same" ? <Button type="button" size="xs" variant="ghost" disabled={restore.busy} onClick={() => restore.row(row)}>{row.change === "added" ? "Take out" : "Restore this"}<span className="sr-only">: {(row.before ?? row.after)!.text.slice(0, 60)}</span></Button> : null} />)}</ul> : null}
  </div>;
}

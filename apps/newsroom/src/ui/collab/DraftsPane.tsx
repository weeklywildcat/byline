"use client";

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { InlineForm } from "@byline/newsroom-ui/components/inline-form";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@byline/newsroom-ui/ui/dialog";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Label } from "@byline/newsroom-ui/ui/label";
import { RadioGroup, RadioGroupItem } from "@byline/newsroom-ui/ui/radio-group";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import type { MergeChoice } from "@byline/editor/passages";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { AlternativeView, FieldMergeView, MergeItemView, MergeView } from "../../writing/alternatives";
import type { Comparison } from "../../writing/compare";
import { deleteJson, getJson, patchJson, postJson } from "../story/api";
import { formatDay } from "../story/parts";
import { ComparisonView, Words } from "./Changes";
import { alternativesKey, useStoryCollab } from "./StoryCollab";
import { By, type PaneContext } from "./SuggestionsPane";

const STATUS: Record<AlternativeView["status"], string> = { open: "Being written", submitted: "Ready to merge", merged: "Merged", archived: "Put away" } as Record<AlternativeView["status"], string>;

/** Other takes on the same article (docs/collaborative-writing.md#alternatives). */
export function DraftsPane({ context }: { context: PaneContext }) {
  const { api, storyId } = context;
  const collab = useStoryCollab()!;
  const cache = useQueryClient();
  const path = `/byline/stories/${storyId}/alternatives`;
  const query = useQuery({ queryKey: alternativesKey(storyId), queryFn: () => getJson<{ canCreate: boolean; alternatives: AlternativeView[] }>(api, path) });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [comparing, setComparing] = useState<AlternativeView | null>(null);
  const [merging, setMerging] = useState<AlternativeView | null>(null);
  const [discarding, setDiscarding] = useState<AlternativeView | null>(null);
  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      if (done) toast.success(done);
    } catch (error) { toast.error((error as Error).message); } finally {
      setBusy(false);
      void cache.invalidateQueries({ queryKey: alternativesKey(storyId) });
    }
  };
  const create = () => run(async () => {
    await collab.whenSaved();
    const made = await postJson<AlternativeView>(api, path, { name, note });
    setCreating(false); setName(""); setNote("");
    await collab.openAlternative(made.id);
  });
  const leaveIfOpen = async (id: number) => { if (collab.alternative?.id === id) await collab.openAlternative(null); };
  const list = query.data?.alternatives ?? [];
  const open = list.filter((entry) => entry.status === "open" || entry.status === "submitted");
  const closed = list.filter((entry) => !open.includes(entry));
  const card = (entry: AlternativeView) => <li key={entry.id} className="grid gap-2 rounded-md border p-3 data-current:border-foreground/40 data-current:bg-muted/40" data-alternative={entry.id} data-current={collab.alternative?.id === entry.id ? "" : undefined}>
    <div className="flex items-start justify-between gap-2"><p className="text-sm font-medium [overflow-wrap:anywhere]">{entry.name}</p><Badge variant={entry.status === "submitted" ? "default" : "secondary"}>{STATUS[entry.status]}</Badge></div>
    {entry.note ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{entry.note}</p> : null}
    <div className="flex min-w-0 items-center gap-2"><By credit={entry.author} admin={context.admin} /><span className="shrink-0 text-xs text-muted-foreground">Started {formatDay(entry.createdAt, context.timeZone)}</span></div>
    {entry.closed ? <p className="text-xs text-muted-foreground">{STATUS[entry.status]} by {entry.closed.by.name} · {formatDay(entry.closed.at, context.timeZone)}</p> : null}
    <div className="flex flex-wrap gap-1.5">
      {open.includes(entry) ? <>
        {collab.alternative?.id === entry.id ? <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void run(() => collab.openAlternative(null))}>Back to the story’s draft</Button> : <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void run(() => collab.openAlternative(entry.id))} data-open-alternative="">Open</Button>}
        <Button type="button" size="xs" variant="ghost" onClick={() => setComparing(entry)}>Compare</Button>
        {entry.can.merge ? <Button type="button" size="xs" variant={entry.status === "submitted" ? "default" : "ghost"} onClick={() => setMerging(entry)} data-merge-alternative="">Merge…</Button> : null}
        {entry.can.manage ? entry.status === "open" ? <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void run(async () => { await collab.whenSaved(); await patchJson(api, `${path}/${entry.id}`, { status: "submitted" }); }, "Proposed. The story’s editors have been told.")}>Propose for merging</Button>
          : <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void run(() => patchJson(api, `${path}/${entry.id}`, { status: "open" }), "Back to being written.")}>Keep writing</Button> : null}
        {entry.can.manage ? <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void run(async () => { await leaveIfOpen(entry.id); await patchJson(api, `${path}/${entry.id}`, { status: "archived" }); }, "Put away. It can be brought back.")}>Put away</Button> : null}
      </> : entry.status === "archived" && entry.can.manage ? <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void run(() => patchJson(api, `${path}/${entry.id}`, { status: "open" }), "Brought back.")}>Bring back</Button> : null}
      {entry.can.manage && entry.status !== "merged" ? <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setDiscarding(entry)}>Discard…</Button> : null}
    </div>
  </li>;
  return <div className="grid gap-3">
    <p className="text-sm text-muted-foreground">Try another version of this story without touching the draft. Nothing in it is published until someone merges it.</p>
    {creating ? <InlineForm label="New alternative draft" className="grid gap-2 rounded-md border p-3" onSubmit={() => { if (!busy && name.trim()) void create(); }}>
      <Input aria-label="Name" placeholder="Name, such as “Shorter opening”" maxLength={120} value={name} onChange={(event) => setName(event.target.value)} autoFocus />
      <Textarea aria-label="What it tries (optional)" placeholder="What it tries (optional)" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
      <div className="flex gap-1.5"><Button type="button" size="xs" disabled={busy || !name.trim()} onClick={() => void create()}>Start writing</Button><Button type="button" size="xs" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button></div>
    </InlineForm> : query.data?.canCreate ? <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setCreating(true)} data-new-alternative=""><Plus data-icon="inline-start" aria-hidden="true" />New alternative draft</Button> : null}
    {query.isError ? <p role="alert" className="text-sm">Alternative drafts could not be loaded. <Button type="button" size="xs" variant="outline" onClick={() => void query.refetch()}>Try again</Button></p> : query.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading…</p> : null}
    {open.length ? <ul className="grid gap-2">{open.map(card)}</ul> : null}
    {closed.length ? <section className="grid gap-2" aria-label="Finished alternative drafts"><h3 className="text-xs font-medium text-muted-foreground">Finished</h3><ul className="grid gap-2">{closed.map(card)}</ul></section> : null}
    {comparing ? <CompareDialog context={context} from="current" to={`alt:${comparing.id}`} title={`“${comparing.name}” against the draft`} onClose={() => setComparing(null)} /> : null}
    {merging ? <MergeDialog context={context} alternative={merging} onClose={() => setMerging(null)} onMerged={async () => { await leaveIfOpen(merging.id); setMerging(null); void cache.invalidateQueries({ queryKey: alternativesKey(storyId) }); }} /> : null}
    <AlertDialog open={discarding !== null} onOpenChange={(next) => { if (!next && !busy) setDiscarding(null); }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Discard “{discarding?.name}”?</AlertDialogTitle><AlertDialogDescription>Everything written in it is deleted and can’t be brought back. To keep it, put it away instead. The story’s own draft doesn’t change.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel type="button" disabled={busy}>Cancel</AlertDialogCancel><Button type="button" variant="destructive" disabled={busy} onClick={() => void run(async () => { await leaveIfOpen(discarding!.id); await deleteJson(api, `${path}/${discarding!.id}`, {}); setDiscarding(null); }, "Discarded.")}>Discard it</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

export function CompareDialog({ context, from, to, title, onClose }: { context: Pick<PaneContext, "api" | "storyId">; from: string; to: string; title: string; onClose: () => void }) {
  const query = useQuery({ queryKey: ["story-compare", context.storyId, from, to], queryFn: () => getJson<Comparison>(context.api, `/byline/stories/${context.storyId}/compare?from=${from}&to=${to}`), staleTime: 0, gcTime: 0 });
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-4xl"><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>Struck-through words are only in the first; underlined words are only in the second.</DialogDescription></DialogHeader>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{(query.error as Error).message}</p> : query.isPending ? <p role="status" className="text-sm">Comparing…</p> : <ComparisonView comparison={query.data} />}
    </DialogContent>
  </Dialog>;
}

const said = (side: MergeItemView["base"] | null) => (side ?? []).map((entry) => entry.text || entry.label).join("\n\n") || "Nothing here";
const words = (value: unknown): string => (value === null || value === undefined || value === "" ? "(empty)" : typeof value === "boolean" ? (value ? "On" : "Off") : typeof value === "object" ? (Array.isArray(value) ? `${value.length} ${value.length === 1 ? "entry" : "entries"}` : "Set") : String(value));

/** Brings an alternative's changes into the draft. Everything that fits goes in; whatever both changed is asked about. */
function MergeDialog({ context, alternative, onClose, onMerged }: { context: PaneContext; alternative: AlternativeView; onClose: () => void; onMerged: () => Promise<void> }) {
  const collab = useStoryCollab()!;
  const path = `/byline/stories/${context.storyId}/alternatives/${alternative.id}/merge`;
  const query = useQuery({ queryKey: ["story-merge", alternative.id], queryFn: async () => { await collab.whenSaved(); return getJson<MergeView>(context.api, path); }, staleTime: 0, gcTime: 0, retry: false });
  const [choices, setChoices] = useState<Record<string, MergeChoice>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const view = query.data;
  const fields = view?.fields.filter((entry) => entry.state !== "same") ?? [];
  const items = view?.items.filter((entry) => entry.state !== "same") ?? [];
  const settled = (id: string, state: string) => state !== "conflict" || (choices[id] !== undefined && (choices[id]!.use !== "text" || Boolean(choices[id]!.text?.trim())));
  const left = fields.filter((entry) => !settled(`field:${entry.field}`, entry.state)).length + items.filter((entry) => !settled(entry.id, entry.state)).length;
  const choose = (id: string, choice: MergeChoice) => setChoices((current) => ({ ...current, [id]: choice }));
  const merge = async () => {
    setBusy(true); setError("");
    try {
      await postJson(context.api, path, { revision: view!.revision, choices });
      toast.success(`“${alternative.name}” is in the draft. The draft before it was kept in History.`);
      await onMerged();
    } catch (failure) {
      setError(`${(failure as Error).message} Your choices are still here.`);
      void query.refetch();
    } finally { setBusy(false); }
  };
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-4xl" data-merge-dialog="">
      <DialogHeader><DialogTitle>Merge “{alternative.name}”</DialogTitle><DialogDescription>Its changes go into the story’s draft, beside anything written there since. Nothing is published, and the draft as it is now is kept in History.</DialogDescription></DialogHeader>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{(query.error as Error).message} <Button type="button" size="xs" variant="outline" onClick={() => void query.refetch()}>Try again</Button></p> : !view ? <p role="status" className="text-sm">Working out what changes…</p> : <>
        <p className="text-sm" role="status">{view.changes === 0 ? "It says the same as the draft." : left ? `${left} ${left === 1 ? "change needs" : "changes need"} your decision.` : "Every change has a place."}</p>
        {fields.length ? <ul className="rounded-md border px-3" aria-label="Details">{fields.map((entry) => <MergeField key={entry.field} entry={entry} choice={choices[`field:${entry.field}`]} onChoose={(choice) => choose(`field:${entry.field}`, choice)} />)}</ul> : null}
        {items.length ? <ul className="rounded-md border px-3" aria-label="Passages">{items.map((entry) => <MergeRow key={entry.id} entry={entry} choice={choices[entry.id]} onChoose={(choice) => choose(entry.id, choice)} />)}</ul> : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="button" disabled={busy || !view || left > 0 || query.isFetching || view.changes === 0} onClick={() => void merge()} data-merge-confirm="">{busy ? "Merging…" : "Merge into the draft"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

const REASONS: Record<string, string> = { conflict: "Both drafts changed this", proposed: "Changed in the alternative", merged: "Changed in both, in different places" };

function Choices({ id, state, choice, canWrite, start, both, onChoose }: { id: string; state: string; choice: MergeChoice | undefined; canWrite: boolean; start: string; both: boolean; onChoose: (choice: MergeChoice) => void }) {
  const value = choice?.use ?? (state === "conflict" ? "" : "merged");
  const options: Array<[MergeChoice["use"], string]> = [...(state === "conflict" ? [] : [["merged", state === "merged" ? "Take both changes" : "Take this change"] as [MergeChoice["use"], string]]), ["current", "Keep what the draft says"], ...(state === "proposed" ? [] : [["proposed", "Use the alternative"] as [MergeChoice["use"], string]]), ...(both ? [["both", "Keep both, one after the other"] as [MergeChoice["use"], string]] : []), ...(canWrite ? [["text", "Write a version that combines them"] as [MergeChoice["use"], string]] : [])];
  return <div className="grid gap-2">
    <RadioGroup value={value} onValueChange={(next) => onChoose(next === "text" ? { use: "text", text: start } : { use: next as "current" })} aria-label="Which version to use" className="flex flex-wrap gap-x-4 gap-y-1.5">
      {options.map(([use, label]) => <Label key={use} className="flex items-center gap-2 text-sm font-normal"><RadioGroupItem value={use} />{label}</Label>)}
    </RadioGroup>
    {choice?.use === "text" ? <Textarea aria-label={`Combined version (${id})`} rows={4} value={choice.text} onChange={(event) => onChoose({ use: "text", text: event.target.value })} /> : null}
  </div>;
}

function Sides({ base, current, proposed }: { base: string; current: string; proposed: string }) {
  return <dl className="grid gap-2 text-sm sm:grid-cols-3">{[["When it was started", base], ["In the draft now", current], ["In the alternative", proposed]].map(([label, value]) => <div key={label} className="grid content-start gap-1 rounded-md border p-2"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="[overflow-wrap:anywhere] whitespace-pre-wrap">{value}</dd></div>)}</dl>;
}

function MergeRow({ entry, choice, onChoose }: { entry: MergeItemView; choice: MergeChoice | undefined; onChoose: (choice: MergeChoice) => void }) {
  const label = (entry.proposed[0] ?? entry.current[0] ?? entry.base[0])?.label ?? "Passage";
  return <li className="grid gap-2 border-t py-3 first:border-t-0" data-merge-item={entry.state}>
    <p className="text-xs text-muted-foreground">{label} · {REASONS[entry.state]}</p>
    {entry.state === "conflict" ? <Sides base={said(entry.base)} current={said(entry.current)} proposed={said(entry.proposed)} />
      : <p className="text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">{entry.parts.length ? <Words parts={entry.parts} /> : <><Words parts={entry.current.length ? [{ text: said(entry.current), change: "removed" }] : []} /> <Words parts={(entry.result ?? entry.proposed).length ? [{ text: said(entry.result ?? entry.proposed), change: "added" }] : []} /></>}</p>}
    <Choices id={entry.id} state={entry.state} choice={choice} canWrite={entry.canWrite} both={entry.state === "conflict" && entry.current.length > 0 && entry.proposed.length > 0} start={(entry.proposed.length ? entry.proposed : entry.current).map((side) => side.text).join("\n\n")} onChoose={onChoose} />
  </li>;
}

function MergeField({ entry, choice, onChoose }: { entry: FieldMergeView; choice: MergeChoice | undefined; onChoose: (choice: MergeChoice) => void }) {
  return <li className="grid gap-2 border-t py-3 first:border-t-0" data-merge-field={entry.field}>
    <p className="text-xs text-muted-foreground">{entry.label} · {REASONS[entry.state]}</p>
    {entry.state === "conflict" ? <Sides base={words(entry.base)} current={words(entry.current)} proposed={words(entry.proposed)} />
      : <p className="text-sm [overflow-wrap:anywhere]">{entry.parts ? <Words parts={entry.parts} /> : <Words parts={[{ text: words(entry.current), change: "removed" }, { text: " ", change: "same" }, { text: words(entry.result ?? entry.proposed), change: "added" }]} />}</p>}
    <Choices id={entry.label} state={entry.state} choice={choice} canWrite={entry.text} both={false} start={String(entry.proposed ?? "")} onChoose={onChoose} />
  </li>;
}

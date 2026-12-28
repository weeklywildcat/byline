"use client";

import { Attribution } from "@byline/newsroom-ui/components/attribution";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@byline/newsroom-ui/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@byline/newsroom-ui/ui/radio-group";
import { Label } from "@byline/newsroom-ui/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { wordDiff } from "@byline/editor/passages";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, MessageSquare, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { Credit } from "../../writing/people";
import type { Decision, DecisionResult, SuggestionView, suggestionConflict } from "../../writing/suggestions";
import { getJson, patchJson, postJson } from "../story/api";
import { formatDay } from "../story/parts";
import type { CanvasMarks, Active } from "./canvas-marks";
import { Words } from "./Changes";
import { suggestionsKey, useStoryCollab, type SuggestionList } from "./StoryCollab";

export type PaneContext = { api: string; admin: string; storyId: number; timeZone: string; active: Active; setActive: (active: Active) => void; marks: CanvasMarks };

export function By({ credit, admin }: { credit: Credit; admin: string }) {
  const actor = credit.id ? { id: credit.id, name: credit.name, avatarUrl: credit.avatarUrl, href: `${admin}/staff/${credit.id}` } : null;
  return <span className="flex min-w-0 items-center gap-1.5"><Attribution value={{ actor, origin: credit.app ? "integration" : credit.id ? "direct" : "system", application: credit.app ? { id: credit.app, name: credit.app, icon: "generic" } : null }} /><span className="truncate text-sm font-medium">{credit.name}{credit.app ? <span className="font-normal text-muted-foreground"> via {credit.app}</span> : null}</span></span>;
}

const KINDS: Record<SuggestionView["kind"], string> = { insert: "Add", delete: "Delete", replace: "Replace", format: "Format", passage: "Paragraphs" };
const STATUS: Record<SuggestionView["status"], string> = { pending: "Open", conflicted: "Needs a decision", accepted: "Accepted", rejected: "Turned down", withdrawn: "Withdrawn" } as Record<SuggestionView["status"], string>;
const FILTERS = [{ value: "open", label: "Open" }, { value: "conflicted", label: "Needs a decision" }, { value: "decided", label: "Decided" }] as const;
type Filter = (typeof FILTERS)[number]["value"];

function Choose({ label, value, onChange, items }: { label: string; value: string; onChange: (value: string) => void; items: ReadonlyArray<{ value: string; label: string }> }) {
  return <Select items={[...items]} value={value} onValueChange={(next) => { if (next) onChange(next); }}>
    <SelectTrigger size="sm" aria-label={label} className="max-w-full flex-auto"><SelectValue /></SelectTrigger>
    <SelectContent alignItemWithTrigger={false} align="start">{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
  </Select>;
}

export function SuggestionsPane({ context, onDiscuss }: { context: PaneContext; onDiscuss: (suggestion: SuggestionView) => void }) {
  const { api, storyId, active, setActive, marks } = context;
  const collab = useStoryCollab()!;
  const cache = useQueryClient();
  const [filter, setFilter] = useState<Filter>("open");
  const [author, setAuthor] = useState("all");
  const [kind, setKind] = useState("all");
  const [busy, setBusy] = useState(false);
  const [bulk, setBulk] = useState<{ ids: number[]; decision: Decision; title: string; preview: DecisionResult | null } | null>(null);
  const [conflict, setConflict] = useState<SuggestionView | null>(null);
  const everything = useQuery({ queryKey: [...suggestionsKey(storyId), "all"], queryFn: () => getJson<SuggestionList>(api, `/byline/stories/${storyId}/suggestions?status=all`), enabled: filter === "decided" });

  const base = filter === "decided" ? (everything.data?.suggestions ?? []).filter((entry) => entry.status !== "pending" && entry.status !== "conflicted") : (collab.suggestions?.suggestions ?? []).filter((entry) => filter === "open" || entry.status === "conflicted");
  const order = useMemo(() => new Map((collab.canvas?.passages() ?? []).map((passage, index) => [passage.id, index])), [collab.canvas, collab.suggestions]); // eslint-disable-line react-hooks/exhaustive-deps
  const place = (entry: SuggestionView) => order.get(entry.passages[0] ?? entry.after ?? "") ?? Number.MAX_SAFE_INTEGER;
  const authors = [...new Map(base.map((entry) => [`${entry.author.id}:${entry.author.app ?? ""}`, entry.author.app ? `${entry.author.name} via ${entry.author.app}` : entry.author.name]))];
  const list = base.filter((entry) => (author === "all" || `${entry.author.id}:${entry.author.app ?? ""}` === author) && (kind === "all" || entry.kind === kind));
  if (filter !== "decided") list.sort((a, b) => place(a) - place(b) || a.id - b.id);
  const mayDecide = list.filter((entry) => entry.can.decide && entry.status === "pending");
  const at = active?.kind === "suggestion" ? list.findIndex((entry) => entry.id === active.id) : -1;

  const go = (entry: SuggestionView | undefined) => {
    if (!entry) return;
    setActive({ kind: "suggestion", id: entry.id });
    marks.reveal({ kind: "suggestion", id: entry.id });
    document.querySelector<HTMLElement>(`[data-suggestion="${entry.id}"]`)?.focus({ preventScroll: false });
  };

  async function decide(ids: number[], decision: Decision, options: { preview?: boolean; expectedRevision?: string } = {}): Promise<DecisionResult | null> {
    setBusy(true);
    try {
      // What this person is still typing has to be stored before anything is decided about it.
      if (!options.preview) await collab.whenSaved();
      const result = await postJson<DecisionResult>(api, `/byline/stories/${storyId}/suggestions/decision`, { ids, decision, ...options });
      if (options.preview) return result;
      await cache.invalidateQueries({ queryKey: suggestionsKey(storyId) });
      const count = (what: string) => result.outcomes.filter((entry) => entry.result === what).length;
      const [done, stuck, before] = [count("accepted") + count("rejected") + count("withdrawn"), count("conflicted"), count("already")];
      const word = decision === "accept" ? "accepted" : decision === "reject" ? "turned down" : "withdrawn";
      if (done) toast.success(done === 1 ? `Suggestion ${word}.` : `${done} suggestions ${word}.`);
      if (stuck) toast.warning(stuck === 1 ? "One suggestion no longer fits the draft. Choose what it should say." : `${stuck} suggestions no longer fit the draft. Choose what they should say.`);
      if (!done && !stuck && before) toast.info("Someone already decided on that.");
      return result;
    } catch (error) {
      toast.error((error as Error).message);
      void cache.invalidateQueries({ queryKey: suggestionsKey(storyId) });
      return null;
    } finally {
      setBusy(false);
    }
  }
  const review = async (entries: SuggestionView[], decision: Decision, title: string) => {
    const ids = entries.map((entry) => entry.id);
    const preview = decision === "accept" ? await decide(ids, decision, { preview: true }) : null;
    if (decision === "accept" && !preview) return;
    setBulk({ ids, decision, title, preview });
  };

  if (collab.alternative) return <p className="text-sm text-muted-foreground">Suggestions are made on the story’s own draft. Go back to it to see them.</p>;
  const sets = [...new Map(mayDecide.filter((entry) => entry.changeset).map((entry) => [entry.changeset!.id, entry.changeset!])).values()];
  return <div className="grid gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <Choose label="Which suggestions" value={filter} onChange={(next) => setFilter(next as Filter)} items={FILTERS} />
      <Choose label="Whose suggestions" value={author} onChange={setAuthor} items={[{ value: "all", label: "Everyone" }, ...authors.map(([value, label]) => ({ value, label }))]} />
      <Choose label="Type of change" value={kind} onChange={setKind} items={[{ value: "all", label: "Any change" }, ...Object.entries(KINDS).map(([value, label]) => ({ value, label }))]} />
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground tabular-nums" role="status">{list.length ? at >= 0 ? `${at + 1} of ${list.length}` : `${list.length} ${list.length === 1 ? "suggestion" : "suggestions"}` : null}</p>
      {list.length ? <div className="flex items-center gap-1">
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Previous suggestion" disabled={at === 0} onClick={() => go(at < 0 ? list.at(-1) : list[at - 1])}><ChevronUp aria-hidden="true" /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Next suggestion" disabled={at === list.length - 1} onClick={() => go(list[at + 1])}><ChevronDown aria-hidden="true" /></Button>
        {mayDecide.length > 1 ? <>
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void review(mayDecide, "reject", `Turn down ${mayDecide.length} suggestions?`)}>Turn down all…</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void review(mayDecide, "accept", `Accept ${mayDecide.length} suggestions?`)} data-accept-all="">Accept all…</Button>
        </> : null}
      </div> : null}
    </div>
    {sets.map((set) => {
      const members = mayDecide.filter((entry) => entry.changeset!.id === set.id);
      return <div key={set.id} className="grid gap-1.5 rounded-md border bg-muted/40 p-3 text-sm">
        <p className="font-medium">{set.title}</p>
        {set.note ? <p className="text-muted-foreground">{set.note}</p> : null}
        <div className="flex flex-wrap gap-2"><Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void review(members, "accept", `Accept “${set.title}”?`)}>Accept this set…</Button><Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void review(members, "reject", `Turn down “${set.title}”?`)}>Turn down this set…</Button></div>
      </div>;
    })}
    {!list.length ? <p className="text-sm text-muted-foreground">{collab.suggestions === null || (filter === "decided" && everything.isPending) ? "Loading suggestions…" : filter === "open" && author === "all" && kind === "all" ? "No open suggestions. Switch your mode to Suggesting to propose a change." : "Nothing here with these filters."}</p> : null}
    <ul className="grid gap-2">{list.map((entry) => <SuggestionCard key={entry.id} entry={entry} context={context} busy={busy} current={active?.kind === "suggestion" && active.id === entry.id} onOpen={() => { setActive({ kind: "suggestion", id: entry.id }); marks.reveal({ kind: "suggestion", id: entry.id }); }} onDecide={(decision) => void decide([entry.id], decision)} onResolve={() => setConflict(entry)} onDiscuss={() => onDiscuss(entry)} />)}</ul>

    <AlertDialog open={bulk !== null} onOpenChange={(open) => { if (!open && !busy) setBulk(null); }}>
      <AlertDialogContent className="max-h-[85dvh] overflow-auto">
        <AlertDialogHeader><AlertDialogTitle>{bulk?.title}</AlertDialogTitle>
          <AlertDialogDescription>{bulk?.decision === "accept" ? <BulkSummary preview={bulk.preview} /> : "They will be taken out, and the people who suggested them will be told."}</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="grid gap-2 text-sm">{bulk ? base.filter((entry) => bulk.ids.includes(entry.id)).map((entry) => {
          const stuck = bulk.preview?.outcomes.find((outcome) => outcome.id === entry.id)?.result === "conflicted";
          return <li key={entry.id} className="rounded-md border p-2 [overflow-wrap:anywhere]"><p className="text-xs text-muted-foreground">{entry.where} · {entry.author.name}{stuck ? " · No longer fits, will be left for a decision" : ""}</p><p className="whitespace-pre-wrap"><Words parts={entry.parts} /></p></li>;
        }) : null}</ul>
        <AlertDialogFooter><AlertDialogCancel type="button" disabled={busy}>Cancel</AlertDialogCancel>
          <Button type="button" disabled={busy} onClick={() => { if (bulk) void decide(bulk.ids, bulk.decision, bulk.preview?.revision ? { expectedRevision: bulk.preview.revision } : {}).then(() => setBulk(null)); }} data-bulk-confirm="">{bulk?.decision === "accept" ? "Accept them" : "Turn them down"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {conflict ? <ConflictDialog context={context} suggestion={conflict} onClose={() => setConflict(null)} onReject={() => { void decide([conflict.id], "reject").then((result) => { if (result) setConflict(null); }); }} /> : null}
  </div>;
}

function BulkSummary({ preview }: { preview: DecisionResult | null }) {
  const fits = preview?.outcomes.filter((entry) => entry.result === "accepted").length ?? 0;
  const stuck = preview?.outcomes.filter((entry) => entry.result === "conflicted").length ?? 0;
  return <>{fits} will go into the draft.{stuck ? ` ${stuck} no longer fit${stuck === 1 ? "s" : ""} and will wait for a decision.` : ""} Nothing is published by accepting.</>;
}

function SuggestionCard({ entry, context, busy, current, onOpen, onDecide, onResolve, onDiscuss }: { entry: SuggestionView; context: PaneContext; busy: boolean; current: boolean; onOpen: () => void; onDecide: (decision: Decision) => void; onResolve: () => void; onDiscuss: () => void }) {
  const cache = useQueryClient();
  const [explaining, setExplaining] = useState(false);
  const [note, setNote] = useState(entry.note ?? "");
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => { if (current) ref.current?.scrollIntoView({ block: "nearest" }); }, [current]);
  const explain = async () => {
    try {
      await patchJson(context.api, `/byline/stories/${context.storyId}/suggestions/${entry.id}`, { note });
      setExplaining(false);
      await cache.invalidateQueries({ queryKey: suggestionsKey(context.storyId) });
    } catch (error) { toast.error((error as Error).message); }
  };
  return <li ref={ref} tabIndex={-1} className="grid gap-2 rounded-md border p-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-current:border-foreground/40 data-current:bg-muted/40" data-suggestion={entry.id} data-suggestion-status={entry.status} data-current={current ? "" : undefined}>
    <div className="flex items-center justify-between gap-2"><By credit={entry.author} admin={context.admin} />{entry.status !== "pending" ? <Badge variant={entry.status === "conflicted" ? "destructive" : "secondary"}>{STATUS[entry.status]}</Badge> : null}</div>
    <button type="button" className="grid gap-1 rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50" onClick={onOpen} aria-label={`${KINDS[entry.kind]}, ${entry.where}. Show it in the article`}>
      <span className="text-xs text-muted-foreground">{KINDS[entry.kind]} · {entry.where} · {formatDay(entry.updatedAt, context.timeZone)}</span>
    </button>
    <p className="text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">{entry.parts.length ? <Words parts={entry.parts} /> : "Changes how this passage looks, not its words."}</p>
    {entry.note && !explaining ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">“{entry.note}”</p> : null}
    {entry.decided ? <p className="text-xs text-muted-foreground">{STATUS[entry.status]} by {entry.decided.by.name} · {formatDay(entry.decided.at, context.timeZone)}</p> : null}
    {explaining ? <div className="grid gap-2"><Textarea aria-label="Why this change" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} autoFocus /><div className="flex gap-2"><Button type="button" size="xs" onClick={() => void explain()}>Save</Button><Button type="button" size="xs" variant="ghost" onClick={() => setExplaining(false)}>Cancel</Button></div></div> : null}
    {entry.status === "pending" || entry.status === "conflicted" ? <div className="flex flex-wrap items-center gap-1.5">
      {entry.can.decide && entry.status === "conflicted" ? <Button type="button" size="xs" disabled={busy} onClick={onResolve}>Resolve…</Button> : null}
      {entry.can.decide && entry.status === "pending" ? <><Button type="button" size="xs" disabled={busy} onClick={() => onDecide("accept")} data-accept=""><Check data-icon="inline-start" aria-hidden="true" />Accept</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => onDecide("reject")} data-reject=""><X data-icon="inline-start" aria-hidden="true" />Turn down</Button></> : null}
      {entry.can.edit ? <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => onDecide("withdraw")} data-withdraw=""><Undo2 data-icon="inline-start" aria-hidden="true" />Withdraw</Button> : null}
      {entry.can.edit && !explaining ? <Button type="button" size="xs" variant="ghost" onClick={() => setExplaining(true)}>{entry.note ? "Edit reason" : "Explain"}</Button> : null}
      <Button type="button" size="xs" variant="ghost" onClick={onDiscuss}><MessageSquare data-icon="inline-start" aria-hidden="true" />Discuss</Button>
    </div> : null}
  </li>;
}

type Conflict = Awaited<ReturnType<typeof suggestionConflict>>;

/** Someone changed the same words. Shows all three versions; the person chooses or writes what it says. */
function ConflictDialog({ context, suggestion, onClose, onReject }: { context: PaneContext; suggestion: SuggestionView; onClose: () => void; onReject: () => void }) {
  const cache = useQueryClient();
  const path = `/byline/stories/${context.storyId}/suggestions/${suggestion.id}/settle`;
  const query = useQuery({ queryKey: ["story-suggestion-conflict", suggestion.id], queryFn: () => getJson<Conflict>(context.api, path), gcTime: 0, staleTime: 0 });
  const [chosen, setChosen] = useState<string | null>(null);
  const [use, setUse] = useState<"current" | "proposed" | "text">("proposed");
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const data = query.data;
  const passage = data?.passages.find((entry) => entry.id === (chosen ?? data.passage)) ?? null;
  const written = text ?? data?.proposed ?? "";
  const result = use === "current" ? passage?.text ?? "" : use === "proposed" ? data?.proposed ?? "" : written;
  const settle = async () => {
    if (use === "current") return onReject();
    if (!passage) return;
    setBusy(true); setError("");
    try {
      await postJson(context.api, path, { use, text: use === "text" ? written : undefined, passage: passage.id, current: passage.text });
      await cache.invalidateQueries({ queryKey: suggestionsKey(context.storyId) });
      toast.success("Resolved. The draft has the version you chose.");
      onClose();
    } catch (failure) {
      // The passage moved on while this was open: show what it says now, and let the person look again.
      setError((failure as Error).message);
      void query.refetch();
    } finally { setBusy(false); }
  };
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-3xl" data-conflict-dialog="">
      <DialogHeader><DialogTitle>Choose what this passage says</DialogTitle><DialogDescription>{data?.reason === "missing" || !passage ? "The passage this was suggested for is gone or has moved." : "The same words were changed since this was suggested."} Nothing changes until you save.</DialogDescription></DialogHeader>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{(query.error as Error).message}</p> : !data ? <p role="status" className="text-sm">Loading…</p> : <>
        {data.passages.length ? <Choose label="Passage it belongs in" value={passage?.id ?? ""} onChange={setChosen} items={[...(passage ? [] : [{ value: "", label: "Choose the passage it belongs in" }]), ...data.passages.map((entry) => ({ value: entry.id, label: `${entry.label}: ${entry.text.slice(0, 70) || "(empty)"}` }))]} /> : null}
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          {[["When suggested", data.original], ["In the draft now", passage?.text ?? "Not there"], [`${data.author.name} suggests`, data.proposed || "Take it out"]].map(([label, value]) => <div key={label} className="grid content-start gap-1 rounded-md border p-3"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="[overflow-wrap:anywhere] whitespace-pre-wrap">{value}</dd></div>)}
        </dl>
        <RadioGroup value={use} onValueChange={(next) => setUse(next as typeof use)} aria-label="Which version to use">
          {([["current", "Keep what the draft says"], ["proposed", "Use the suggestion"], ["text", "Write a version that combines them"]] as const).map(([value, label]) => <Label key={value} className="flex items-center gap-2 font-normal"><RadioGroupItem value={value} />{label}</Label>)}
        </RadioGroup>
        {use === "text" ? <Textarea aria-label="Combined version" rows={4} value={written} onChange={(event) => setText(event.target.value)} /> : null}
        <div className="grid gap-1 rounded-md bg-muted/50 p-3 text-sm"><p className="text-xs font-medium text-muted-foreground">What changes in the draft</p><p className="[overflow-wrap:anywhere] whitespace-pre-wrap">{result === (passage?.text ?? "") ? "Nothing." : <Words parts={wordDiff(passage?.text ?? "", result)} />}</p></div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Decide later</Button><Button type="button" disabled={busy || !data || (use !== "current" && !passage) || (use === "text" && !written.trim())} onClick={() => void settle()}>Save this version</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

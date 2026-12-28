"use client";

import { Button } from "@byline/newsroom-ui/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@byline/newsroom-ui/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import type { StoryVersions } from "../../newsroom/story-history";
import type { Comparison } from "../../writing/compare";
import { ComparisonView } from "../collab/Changes";
import { getJson, postJson } from "./api";
import { formatDay } from "./parts";
import type { StoryScreenContext } from "./StoryScreen";

export type Entry = StoryVersions["versions"][number];
export const entryLabel = (entry: Pick<Entry, "name" | "kind" | "at">, timeZone: string) => `${entry.name ?? entry.kind} · ${formatDay(entry.at, timeZone)}`;

/**
 * Any two of this story's versions, its draft and its published copy against
 * each other (docs/collaborative-writing.md#comparing). Against the draft,
 * one passage or detail can be put back without touching the rest.
 */
export function VersionCompare({ context, storyId, versions, published, initial, canRestore, onRestored, onClose }: {
  context: StoryScreenContext; storyId: number; versions: Entry[]; published: boolean; initial: { from: string; to: string };
  canRestore: boolean; onRestored: () => Promise<void>; onClose: () => void;
}) {
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [busy, setBusy] = useState(false);
  const { api, timeZone } = context;
  const query = useQuery({ queryKey: ["story-compare", storyId, from, to], queryFn: () => getJson<Comparison>(api, `/byline/stories/${storyId}/compare?from=${from}&to=${to}`), staleTime: 0, gcTime: 0, retry: false });
  const items = [{ value: "current", label: "Current draft" }, ...(published ? [{ value: "published", label: "Published story" }] : []), ...versions.map((entry) => ({ value: String(entry.id), label: entryLabel(entry, timeZone) }))];
  const put = async (change: { row: string; current: string | null } | { field: string; current: unknown }) => {
    setBusy(true);
    try {
      const { changed } = await postJson<{ changed: boolean }>(api, `/byline/stories/${storyId}/restore-passage`, { from, ...change });
      if (changed) { await onRestored(); toast.success("Put back in the draft."); }
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
      void query.refetch();
    }
  };
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-4xl" data-version-compare="">
      <DialogHeader><DialogTitle>Compare versions</DialogTitle><DialogDescription>Struck-through words are only in the first; underlined words are only in the second.</DialogDescription></DialogHeader>
      <div className="flex flex-wrap items-end gap-2">
        <Choose label="From" items={items} value={from} onChange={setFrom} />
        <ArrowRight className="mb-2 size-4 text-muted-foreground max-sm:hidden" aria-hidden="true" />
        <Choose label="To" items={items} value={to} onChange={setTo} />
        <Button type="button" size="sm" variant="ghost" onClick={() => { setFrom(to); setTo(from); }}>Swap</Button>
      </div>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{(query.error as Error).message}</p>
        : query.isPending ? <p role="status" className="text-sm">Comparing…</p>
          : <ComparisonView comparison={query.data} restore={canRestore && to === "current" && from !== "current" ? {
            busy: busy || query.isFetching,
            row: (row) => void put({ row: row.id, current: row.after?.text ?? null }),
            field: (field) => void put({ field: field.field, current: field.after ?? null })
          } : null} />}
    </DialogContent>
  </Dialog>;
}

function Choose({ label, items, value, onChange }: { label: string; items: Array<{ value: string; label: string }>; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return <div className="grid min-w-0 flex-1 basis-56 gap-1">
    <span id={id} className="text-xs text-muted-foreground">{label}</span>
    <Select items={items} value={value} onValueChange={(next) => { if (next) onChange(next); }}>
      <SelectTrigger size="sm" aria-labelledby={id} className="w-full min-w-0"><SelectValue /></SelectTrigger>
      <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}

"use client";

import { invalidateStoryData } from "@byline/newsroom-screens/story/story-query";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@byline/newsroom-ui/ui/collapsible";
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Attribution, attributionLabel, StaffAvatar } from "@byline/newsroom-ui/components/attribution";
import { Input } from "@byline/newsroom-ui/ui/input";
import { useDocumentInfo, useForm, useFormBackgroundProcessing, useFormModified, useFormProcessing } from "@payloadcms/ui";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { ChangeCounts } from "@byline/editor/passages";
import type { StoryVersion, StoryVersions } from "../../newsroom/story-history";
import type { Story } from "../../payload-types";
import { Counts } from "../collab/Changes";
import { useStoryCollab } from "../collab/StoryCollab";
import { getJson, postJson } from "./api";
import { InlineForm } from "@byline/newsroom-ui/components/inline-form";
import { formatDay, SectionHeading } from "./parts";
import { StoryDistribution } from "./StoryDistribution";
import { StoryFrontPage } from "./StoryFrontPage";
import { StoryCorrections } from "./StoryCorrections";
import type { StoryScreenContext } from "./StoryScreen";
import { VersionCompare, type Entry } from "./VersionCompare";

/** How many entries of the timeline to show at first, and with each "Show older". */
const PAGE = 30;

/** Autosaves in a row by one person are one entry. A named or submitted version always stands on its own. */
export function groups(versions: Entry[]): Entry[][] {
  const result: Entry[][] = [];
  for (const row of versions) {
    const last = result.at(-1);
    if (row.kind === "Autosave" && !row.name && !row.submitted && last?.[0]?.kind === "Autosave" && !last[0].name && !last[0].submitted && last[0].actor === row.actor && last[0].attribution.application?.id === row.attribution.application?.id) last.push(row);
    else result.push([row]);
  }
  return result;
}

export function HistoryTab({ context }: { context: StoryScreenContext }) {
  const { id, hasPublishedDoc, hasPublishPermission, unpublishedVersionCount, versionCount, lastUpdateTime, setData, setHasPublishedDoc, setUnpublishedVersionCount, setMostRecentVersionIsAutosaved, setLastUpdateTime, incrementVersionCount } = useDocumentInfo();
  const workspace = useQueryClient();
  const { reset } = useForm();
  const modified = useFormModified();
  const processing = useFormProcessing();
  const autosaving = useFormBackgroundProcessing();
  const [selected, setSelected] = useState<Entry | null>(null);
  const [restoring, setRestoring] = useState<{ version: Entry["id"]; discard?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const focus = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [comparing, setComparing] = useState<{ from: string; to: string } | null>(null);
  const [naming, setNaming] = useState<{ version: Entry["id"] | null; name: string } | null>(null);
  const collab = useStoryCollab();
  const shared = collab?.session?.enabled === true;
  const collabRef = useRef(collab);
  collabRef.current = collab;
  const endpoint = `/byline/stories/${id}`;
  const history = useQuery({
    queryKey: ["story-versions", id, versionCount, lastUpdateTime, shared ? collab.facts?.checkpoint?.seq ?? null : null], placeholderData: (previous) => previous,
    queryFn: () => getJson<StoryVersions>(context.api, `${endpoint}/versions`), enabled: id != null
  });
  const refetch = useRef(history.refetch);
  refetch.current = history.refetch;
  // A shared draft becomes a version when writing pauses. Whoever may write saves it now, so the newest words are listed.
  const latest = collab?.session?.enabled === true && collab.session.role === "write";
  const { api } = context;
  useEffect(() => {
    if (!latest) return;
    void (async () => {
      await collabRef.current?.whenSaved();
      await postJson(api, `${endpoint}/collab/save`, {});
      void refetch.current();
    })().catch(() => undefined);
  }, [api, endpoint, latest]);
  const version = useQuery({
    queryKey: ["story-version", id, selected?.id, selected?.at], enabled: selected !== null,
    queryFn: () => getJson<StoryVersion>(context.api, `${endpoint}/versions/${selected!.id}`)
  });
  const timeline = groups(history.data?.versions ?? []);
  const visible = timeline.slice(0, shown);
  // Each entry against the one before it, a page at a time; pages share an end so none is missed.
  const heads = timeline.slice(0, shown + 1).map((entries) => String(entries[0]!.id));
  const pages = Array.from({ length: Math.ceil(Math.max(heads.length - 1, 0) / PAGE) }, (_, page) => heads.slice(page * PAGE, page * PAGE + PAGE + 1));
  const counted = useQueries({ queries: pages.map((ids) => ({
    queryKey: ["story-version-counts", id, ids.join(",")], staleTime: Infinity,
    queryFn: () => getJson<Record<string, ChangeCounts & { fields: string[] }>>(context.api, `${endpoint}/version-counts?ids=${ids.join(",")}`)
  })) });
  const counts = Object.assign({}, ...counted.map((page) => page.data ?? {})) as Record<string, ChangeCounts & { fields: string[] }>;
  const canRestore = !context.readOnly && !modified && !processing && !autosaving;
  const openRestore = (input: NonNullable<typeof restoring>) => {
    focus.current = document.activeElement as HTMLElement | null;
    setError(""); setRestoring(input);
  };
  /** A passage or detail went back into the draft on the server. A shared draft hears of it by itself; the form has to be told. */
  async function restoredPart() {
    if (!shared) {
      const doc = await getJson<Story>(context.api, `/stories/${id}?draft=true&depth=0`);
      await reset(doc);
      setData(doc);
      setMostRecentVersionIsAutosaved(false);
      setLastUpdateTime(Date.parse(doc.updatedAt));
      incrementVersionCount();
    }
    if (hasPublishedDoc) setUnpublishedVersionCount(unpublishedVersionCount + 1);
    void invalidateStoryData(context.shellQueries, Number(id));
    void invalidateStoryData(workspace, Number(id));
    void history.refetch();
  }
  async function saveName() {
    if (!naming || busy || (!naming.version && !naming.name.trim())) return;
    setBusy(true);
    try {
      if (!naming.version) await collab?.whenSaved();
      const { name } = await postJson<{ name: string | null }>(context.api, `${endpoint}/version-name`, { version: naming.version ?? undefined, name: naming.name });
      setNaming(null);
      toast.success(name ? `Kept as “${name}”.` : "Name taken away.");
      void history.refetch();
    } catch (error) { toast.error((error as Error).message); } finally { setBusy(false); }
  }
  async function restore() {
    if (!restoring || !canRestore) return;
    setBusy(true);
    setError("");
    try {
      const { doc, published } = await postJson<{ doc: Story; published: boolean }>(context.api, `${endpoint}/restore-version`, { ...restoring, expected: history.data?.latest });
      await reset(doc);
      setData(doc);
      setHasPublishedDoc(published);
      setMostRecentVersionIsAutosaved(false);
      setUnpublishedVersionCount(restoring.discard ? 0 : unpublishedVersionCount + 1);
      setLastUpdateTime(Date.parse(doc.updatedAt));
      incrementVersionCount();
      setRestoring(null);
      toast.success(restoring.discard ? "Unpublished changes discarded." : "Version restored to the draft.");
      void invalidateStoryData(context.shellQueries, Number(id));
      void invalidateStoryData(workspace, Number(id));
      void workspace.invalidateQueries({ queryKey: ["story-public-url", id] });
    } catch (error) {
      setError((error as Error).message);
      void history.refetch();
    } finally {
      setBusy(false);
    }
  }

  if (id == null) return <p className="text-sm">Save the story to start its history.</p>;
  const nameForm = naming ? <InlineForm label="Name a version" className="flex flex-wrap items-center gap-2" onSubmit={() => void saveName()}>
    <Input aria-label="Name for this version" placeholder="Such as “Before the rewrite”" className="w-auto min-w-0 flex-1 basis-56" maxLength={120} value={naming.name} onChange={(event) => setNaming({ ...naming, name: event.target.value })} autoFocus />
    <Button type="button" size="sm" disabled={busy || (!naming.version && !naming.name.trim())} onClick={() => void saveName()} data-save-version-name="">Keep it</Button>
    <Button type="button" size="sm" variant="ghost" onClick={() => setNaming(null)}>Cancel</Button>
  </InlineForm> : null;
  const row = (entry: Entry) => <Item key={entry.id} variant="outline" size="sm">
    <ItemMedia>{entry.contributors.length > 1 ? <span className="flex -space-x-2">{entry.contributors.slice(0, 4).map((person) => <StaffAvatar key={person.id} person={person} />)}</span> : <Attribution value={entry.attribution} />}</ItemMedia>
    <ItemContent className="min-w-0">
      <ItemTitle className="[overflow-wrap:anywhere]">{entry.name ?? entry.kind}{entry.id === history.data?.current ? <Badge>Currently published</Badge> : null}{entry.submitted ? <Badge variant="secondary">Sent for review</Badge> : null}</ItemTitle>
      <p className="text-xs text-muted-foreground">{entry.name ? `${entry.kind} · ` : ""}{formatDay(entry.at, context.timeZone)} · {entry.contributors.length > 1 ? `Written by ${entry.contributors.map((person) => person.name).join(", ")}` : attributionLabel(entry.attribution)}</p>
      <Summary counts={counts[String(entry.id)]} />
    </ItemContent>
    <Button nativeButton={false} size="sm" variant="outline" render={<a href={`/preview/story-version?story=${id}&version=${entry.id}`} target="_blank" rel="noopener noreferrer" aria-label={`Preview version from ${formatDay(entry.at, context.timeZone)} (opens in a new tab)`} />}>
      Preview <ExternalLink data-icon="inline-end" aria-hidden="true" />
    </Button>
    <Button type="button" size="sm" variant="outline" onClick={() => setComparing({ from: String(entry.id), to: "current" })} data-compare-version={entry.id}>Compare<span className="sr-only"> version from {formatDay(entry.at, context.timeZone)}</span></Button>
    <Button type="button" size="sm" variant="outline" aria-expanded={selected?.id === entry.id} onClick={() => setSelected(selected?.id === entry.id ? null : entry)}>{selected?.id === entry.id ? "Hide details" : "View details"}</Button>
    {selected?.id === entry.id ? <div className="w-full border-t border-border pt-2">
      {version.isPending ? <p role="status">Loading version…</p> : version.isError ? <p role="alert">The version could not be loaded.</p> : <div className="grid gap-2 text-sm [overflow-wrap:anywhere]">
        <p className="font-medium">{version.data.title}</p>
        {version.data.deck ? <p>{version.data.deck}</p> : null}
        <p className="text-muted-foreground">Slug: {version.data.slug}</p>
        {version.data.changes?.length ? <ul className="grid gap-1">{version.data.changes.map((change) => <li key={change.label}>
          <strong>{change.label}</strong>{change.before === null ? " changed." : <><del className="mx-2 text-muted-foreground">{change.before || "(empty)"}</del><span>{change.after || "(empty)"}</span></>}
        </li>)}</ul> : <p className="text-muted-foreground">{version.data.changes ? "No tracked fields changed from the preceding version." : "This is the earliest available version."}</p>}
        {naming?.version === entry.id ? nameForm : <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={!canRestore} onClick={() => openRestore({ version: entry.id })}>Restore to draft…</Button>
          {context.readOnly ? null : <Button type="button" size="sm" variant="ghost" onClick={() => setNaming({ version: entry.id, name: entry.name ?? "" })}>{entry.name ? "Rename…" : "Name this version…"}</Button>}
        </div>}
      </div>}
    </div> : null}
  </Item>;

  return <div className="mx-auto grid w-full max-w-3xl gap-5">
    <section className="grid gap-2" aria-label="Versions">
      <SectionHeading action={hasPublishPermission && hasPublishedDoc && unpublishedVersionCount > 0 && history.data?.current ? <Button type="button" size="sm" variant="outline" disabled={!canRestore} onClick={() => openRestore({ version: history.data!.current!, discard: true })}>Discard unpublished changes…</Button> : null}>Versions</SectionHeading>
      <p className="text-sm text-muted-foreground">Preview or compare any saved version without changing the current draft. Restoring is a separate action. Named versions are always kept.</p>
      {naming && naming.version === null ? nameForm : <div className="flex flex-wrap gap-2">
        {context.readOnly ? null : <Button type="button" size="sm" variant="outline" disabled={modified && !shared} onClick={() => setNaming({ version: null, name: "" })} data-name-draft="">Name the draft as it is now…</Button>}
        {hasPublishedDoc ? <Button type="button" size="sm" variant="outline" onClick={() => setComparing({ from: "published", to: "current" })} data-compare-published="">Compare the draft with the published story</Button> : null}
      </div>}
      {hasPublishedDoc && unpublishedVersionCount > 0 ? <p className="text-sm text-muted-foreground">The published story has unpublished changes.</p> : null}
      {history.isError ? <p className="text-sm" role="status">Versions are unavailable for this story or your account. <Button type="button" size="xs" variant="outline" onClick={() => void history.refetch()}>Retry</Button></p> : history.isPending ? <p role="status" className="text-sm">Loading versions…</p> : !history.data.versions.length ? <p className="text-sm text-muted-foreground">No saved versions yet.</p> : null}
      <ItemGroup className="gap-2">
        {visible.map((entries) => entries.length === 1 ? row(entries[0]) : <Collapsible key={entries[0].id}>
          <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" className="w-full justify-start" />}>
            <ChevronDown aria-hidden="true" /> <span className="min-w-0 truncate">{entries.length} autosaves · {formatDay(entries[0].at, context.timeZone)}</span> <Counts counts={counts[String(entries[0].id)] ?? NONE} />
          </CollapsibleTrigger>
          <CollapsibleContent><ItemGroup className="gap-2 p-2">{entries.map(row)}</ItemGroup></CollapsibleContent>
        </Collapsible>)}
      </ItemGroup>
      {timeline.length > shown ? <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setShown(shown + PAGE)}>Show older versions</Button> : null}
    </section>
    {hasPublishedDoc ? <StoryFrontPage context={context} /> : null}
    <StoryDistribution context={context} />
    {hasPublishPermission && !context.readOnly ? <StoryCorrections context={context} /> : null}
    {comparing ? <VersionCompare context={context} storyId={Number(id)} versions={history.data?.versions ?? []} published={hasPublishedDoc} initial={comparing} canRestore={canRestore} onRestored={restoredPart} onClose={() => setComparing(null)} /> : null}
    <AlertDialog open={restoring !== null} onOpenChange={(open) => { if (!open && !busy) setRestoring(null); }}>
      <AlertDialogContent finalFocus={() => focus.current?.isConnected ? focus.current : true}>
        <AlertDialogHeader><AlertDialogTitle>{restoring?.discard ? "Discard unpublished changes?" : "Restore this version?"}</AlertDialogTitle>
          <AlertDialogDescription>{restoring?.discard ? "The current draft will match the published story. Earlier work will still be available in Versions." : "This version will replace the current draft. The public story and the planning records will stay as they are."}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <AlertDialogFooter><AlertDialogCancel type="button" disabled={busy}>Cancel</AlertDialogCancel><Button type="button" disabled={!canRestore || busy} onClick={() => void restore()}>{busy ? "Restoring…" : restoring?.discard ? "Discard changes" : "Restore draft"}</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

const NONE = { wordsAdded: 0, wordsRemoved: 0 };

/** What changed since the version before: words, passages, and which details. */
function Summary({ counts }: { counts: (ChangeCounts & { fields: string[] }) | undefined }) {
  if (!counts) return null;
  const passages = counts.added + counts.removed + counts.changed;
  const said = [passages ? `${passages} ${passages === 1 ? "passage" : "passages"} changed` : null, counts.fields.length ? counts.fields.join(", ") : null].filter(Boolean).join(" · ");
  if (!said) return null;
  return <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" data-version-summary=""><Counts counts={counts} /><span>{said}</span></p>;
}

"use client";

import { AppointmentDialog } from "@byline/newsroom-screens/workspace/AppointmentDialog";
import { useDialogTarget } from "@byline/newsroom-screens/workspace/dialog-target";
import { useOptionalWorkspace } from "@byline/newsroom-screens/workspace/StoryWorkspace";
import type { StoryAppointment } from "@byline/newsroom-screens/workspace/workspace-types";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { InlineForm } from "@byline/newsroom-ui/components/inline-form";
import { useDebouncedValue } from "@byline/newsroom-ui/lib/hooks";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from "@byline/newsroom-ui/ui/attachment";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@byline/newsroom-ui/ui/card";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@byline/newsroom-ui/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@byline/newsroom-ui/ui/empty";
import { FieldError } from "@byline/newsroom-ui/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@byline/newsroom-ui/ui/input-group";
import { Kbd, KbdGroup } from "@byline/newsroom-ui/ui/kbd";
import { Progress } from "@byline/newsroom-ui/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@byline/newsroom-ui/ui/sheet";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@byline/newsroom-ui/ui/toggle-group";
import { usePreferences } from "@payloadcms/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, FolderOpen, LayoutGrid, Link2, List, Mic, Plus, Search, Smartphone, StickyNote, Upload, Users, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { materialFiltersFor, materialMatchesFilter, materialMatchesSearch, reportingMimeType, reportingUploadProblem, sortMaterial, type MaterialFilter } from "../../domain/reporting";
import { useShellNavigation } from "../shell/navigation";
import { postJson } from "../story/api";
import type { StoryScreenContext } from "../story/StoryScreen";
import type { CaptureIntent } from "../story/story-view";
import { Material, type FilesView } from "./Materials";
import { RecorderPanel, type Recording } from "./Recorder";
import { SourcesPanel, type Bound } from "./SourcesPanel";
import { loadReporting, newClientKey, reportingKey, saveNote, uploadFile } from "./api";
import { TranscriptView } from "./TranscriptView";

type CaptureActions = { note: () => void; record: () => void; file: () => void; link: () => void; transcript: () => void };
type UploadKind = "file" | "transcript";
type Upload = { id: string; name: string; kind: UploadKind; progress: number; error: string | null; /** Byline can't keep it, so there is nothing to retry. */ refused?: boolean; blob: Blob; extra: Record<string, unknown> };

const DONE: Record<UploadKind, (count: number) => string> = {
  file: (count) => (count === 1 ? "File added." : `${count} files added.`),
  transcript: () => "Transcript imported."
};

/** Whether what is being dragged over the page is files (never text or a link from inside Byline). */
const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");

const FILES_VIEW_KEY = "byline:story:files-view:v1";

/** Grid or list, remembered per account like the other reader preferences. */
function useFilesView(): [FilesView, (view: FilesView) => void] {
  const { getPreference, setPreference } = usePreferences();
  const [view, setView] = useState<FilesView>("grid");
  const chosen = useRef(false);
  useEffect(() => {
    let current = true;
    void getPreference<unknown>(FILES_VIEW_KEY).then((stored) => { if (current && !chosen.current && (stored === "grid" || stored === "list")) setView(stored); }).catch(() => undefined);
    return () => { current = false; };
  }, [getPreference]);
  return [view, (next) => { chosen.current = true; setView(next); void setPreference(FILES_VIEW_KEY, next).catch(() => undefined); }];
}

/**
 * A Story's Files (docs/reporting.md#screens): one folder to drop anything
 * into. Nobody picks a category; Byline keeps each thing in its proper home
 * (`routeCapture`) and shows them together. Who the reporting is about, and
 * what was agreed with them, is one click away in Sources.
 */
export type ReportingProps = {
  context: StoryScreenContext;
  /** A capture shortcut from the address ("Record audio"…), run once when Files opens. */
  capture?: CaptureIntent | null;
  /** A deep-linked appointment (Home, Calendar): opened once. */
  appointmentId?: string;
  /** Field Mode for this Story, offered beside the other ways to add. */
  fieldHref?: string | null;
  /** The open transcript, from the address so Back returns to the Files. */
  transcriptId?: number | null;
  onTranscript?: (id: number | null) => void;
};

export function ReportingTab({ context, capture: captureIntent, appointmentId, fieldHref, transcriptId, onTranscript }: ReportingProps) {
  const storyId = Number(context.storyId);
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: reportingKey(storyId),
    queryFn: () => loadReporting(context.api, storyId),
    refetchInterval: 20_000
  });
  const [view, setView] = useFilesView();
  const [filter, setFilter] = useState<MaterialFilter>("all");
  const [search, setSearch] = useState("");
  const needle = useDebouncedValue(search, 150);
  const [panel, setPanel] = useState<null | "note" | "link" | "record">(null);
  const [bound, setBound] = useState<Bound | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const sourcesTrigger = useRef<HTMLButtonElement | null>(null);
  /** Set when a capture closed Sources: the composer it opened keeps the focus. */
  const capturing = useRef(false);
  const [localTranscript, setLocalTranscript] = useState<number | null>(transcriptId ?? null);
  const openTranscript = onTranscript ? transcriptId ?? null : localTranscript;
  const setOpenTranscript = (id: number | null) => (onTranscript ? onTranscript(id) : setLocalTranscript(id));
  const [uploads, setUploads] = useState<Upload[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const added = useRef<Record<UploadKind, number>>({ file: 0, transcript: 0 });
  const fileInput = useRef<HTMLInputElement | null>(null);
  const transcriptInput = useRef<HTMLInputElement | null>(null);
  const pendingBound = useRef<Bound | null>(null);
  const data = query.data;
  const refresh = useCallback(() => cache.invalidateQueries({ queryKey: reportingKey(storyId) }), [cache, storyId]);
  const canCapture = !context.readOnly && data?.capabilities.capture === true;

  const patchUpload = useCallback((id: string, patch: Partial<Upload>) => setUploads((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item))), []);
  const send = useCallback(async (entry: Upload) => {
    const route = entry.kind === "transcript" ? "transcripts" : "files";
    try {
      await uploadFile(context.api, `/byline/stories/${storyId}/reporting/${route}`, entry.blob, entry.name, { clientKey: entry.id, ...entry.extra }, (fraction) => patchUpload(entry.id, { progress: fraction }));
      setUploads((list) => list.filter((item) => item.id !== entry.id));
      added.current[entry.kind] += 1;
      await refresh();
    } catch (error) {
      patchUpload(entry.id, { error: (error as Error).message });
    }
  }, [context.api, patchUpload, refresh, storyId]);
  /** One at a time, so thirty dropped photos never compete; one message when the last has landed. */
  const upload = useCallback((entry: Upload) => {
    patchUpload(entry.id, { error: null, progress: 0 });
    waiting.current += 1;
    queue.current = queue.current.then(() => send(entry)).then(() => {
      waiting.current -= 1;
      if (waiting.current) return;
      for (const kind of Object.keys(DONE) as UploadKind[]) {
        if (added.current[kind]) toast.success(DONE[kind](added.current[kind]));
        added.current[kind] = 0;
      }
    });
  }, [patchUpload, send]);

  const enqueue = useCallback((kind: UploadKind, file: Blob, name: string, extra: Record<string, unknown> = {}) => {
    const from = pendingBound.current ?? bound;
    const problem = kind === "file" ? reportingUploadProblem(name, file.type, file.size) : null;
    // Browsers leave some types blank (.md, .srt) or invent one; send the type the server knows.
    const type = kind === "file" ? reportingMimeType(name, file.type) : null;
    const blob = type && type !== file.type ? new Blob([file], { type }) : file;
    const entry: Upload = { id: newClientKey(), name, kind, progress: 0, error: problem, refused: Boolean(problem), blob, extra: { ...(from?.sourceId ? { sourceId: from.sourceId } : {}), ...(from?.appointmentId ? { appointmentId: from.appointmentId } : {}), ...(from?.fileId ? { fileId: from.fileId } : {}), ...(from?.replaceTranscript ? { replace: true } : {}), ...extra } };
    setUploads((list) => [...list, entry]);
    if (!problem) upload(entry);
  }, [bound, upload]);

  const pick = (input: React.RefObject<HTMLInputElement | null>, from?: Bound) => {
    pendingBound.current = from ?? bound;
    input.current?.click();
  };
  const onFiles = (files: Iterable<File> | null) => {
    if (!files) return;
    for (const file of files) enqueue("file", file, file.name);
    pendingBound.current = null;
  };

  /** A recorded or uploaded interview: the same private file, carrying the bound Source or Appointment. */
  const keepRecording = (recording: Recording) => {
    enqueue("file", recording.blob, recording.filename, recording.durationMs ? { durationMs: recording.durationMs } : {});
    setPanel(null);
    setBound(null);
  };

  const capture = (from?: Bound): CaptureActions => ({
    note: () => { pendingBound.current = null; setBound(from ?? null); setPanel("note"); },
    record: () => { pendingBound.current = null; setBound(from ?? null); setPanel("record"); },
    file: () => pick(fileInput, from),
    transcript: () => pick(transcriptInput, from),
    link: () => { pendingBound.current = null; setBound(from ?? null); setPanel("link"); }
  });
  /** From Sources: the panel gets out of the way and the composer opens in Files. */
  const captureFromSource = (from?: Bound) => {
    const actions = capture(from);
    const leave = (run: () => void) => () => { capturing.current = true; setSourcesOpen(false); run(); };
    return { note: leave(actions.note), record: leave(actions.record) };
  };

  // Capture shortcuts and appointment links land here once, after the Files load.
  const consumed = useRef({ capture: false, appointment: false });
  const workspace = useOptionalWorkspace();
  const appointmentDialog = useDialogTarget<StoryAppointment>("[data-files-sources]");
  useEffect(() => {
    if (!data) return;
    if (captureIntent && canCapture && !consumed.current.capture) {
      consumed.current.capture = true;
      capture()[captureIntent === "photo" ? "file" : captureIntent]();
    }
  });
  useEffect(() => {
    if (!data || !appointmentId || consumed.current.appointment || !workspace) return;
    consumed.current.appointment = true;
    const match = workspace.data.appointments.find((appointment) => appointment.id === appointmentId);
    if (match) appointmentDialog.openWith(match);
    else toast("That appointment isn't on this story any more.");
  });

  const drop = useFileDrop(canCapture, (files) => onFiles(files));

  if (openTranscript !== null) {
    return <TranscriptView context={context} transcriptId={openTranscript} onBack={() => { setOpenTranscript(null); void refresh(); }} />;
  }
  if (query.isError) return <InlineAlert title="Files aren't available" onAction={() => void query.refetch()}>{(query.error as Error).message}</InlineAlert>;
  if (!data) return <FilesSkeleton />;

  const all = sortMaterial(data.materials);
  const filters = materialFiltersFor(all);
  const showing = filters.some((entry) => entry.value === filter) ? filter : "all";
  const visible = all.filter((item) => materialMatchesFilter(item, showing) && materialMatchesSearch(item, needle));
  const sourceCount = data.sources.length;

  return (
    <div className="relative flex min-w-0 flex-col gap-3" data-reporting="" {...drop.handlers}>
      <input ref={fileInput} type="file" multiple hidden onChange={(event) => { onFiles(event.target.files); event.target.value = ""; }} aria-label="Upload files" />
      <input ref={transcriptInput} type="file" accept=".txt,.srt,.vtt,text/plain,text/vtt" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) { enqueue("transcript", file, file.name); setPanel(null); setBound(null); } pendingBound.current = null; event.target.value = ""; }} aria-label="Upload a transcript" />

      <div className="flex flex-wrap items-center gap-2">
        {canCapture ? <NewMenu capture={capture()} fieldHref={fieldHref} /> : null}
        <Button ref={sourcesTrigger} type="button" variant="outline" aria-label="Sources & appointments" data-files-sources="" onClick={() => setSourcesOpen(true)}><Users data-icon="inline-start" aria-hidden="true" />Sources{sourceCount ? <span className="text-muted-foreground tabular-nums">{sourceCount}</span> : null}</Button>
        {all.length ? <>
          <div className="flex min-w-0 flex-1 gap-2 @max-[640px]/plan-card:order-last @max-[640px]/plan-card:basis-full">
            <InputGroup className="min-w-0 flex-1">
              <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
              <InputGroupInput type="search" value={search} placeholder="Search files" aria-label="Search this story's files" onChange={(event) => setSearch(event.target.value)} />
              {search ? <InputGroupAddon align="inline-end"><InputGroupButton type="button" size="icon-xs" aria-label="Clear search" onClick={() => setSearch("")}><X /></InputGroupButton></InputGroupAddon> : null}
            </InputGroup>
            {filters.length > 2 ? (
              <Select items={filters.map((entry) => ({ value: entry.value, label: entry.label }))} value={showing} onValueChange={(value) => { if (value) setFilter(value as MaterialFilter); }}>
                <SelectTrigger aria-label="Show" className="shrink-0"><SelectValue /></SelectTrigger>
                <SelectContent align="end" alignItemWithTrigger={false}>{filters.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
              </Select>
            ) : null}
          </div>
          <ToggleGroup variant="outline" spacing={0} aria-label="Layout" className="@max-[640px]/plan-card:ml-auto" value={[view]} onValueChange={(next: unknown[]) => { if (next[0] === "grid" || next[0] === "list") setView(next[0]); }}>
            <ToggleGroupItem value="grid" aria-label="Grid"><LayoutGrid /></ToggleGroupItem>
            <ToggleGroupItem value="list" aria-label="List"><List /></ToggleGroupItem>
          </ToggleGroup>
        </> : null}
      </div>

      {bound?.label && panel ? <div className="flex items-center gap-2" data-capture-context=""><span className="text-xs text-muted-foreground">Filing with</span><Badge variant="secondary" className="gap-1 pr-1"><span className="max-w-64 truncate">{bound.label}</span><button type="button" className="touch-hit rounded-sm p-0.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={"Clear " + bound.label} onClick={() => setBound(null)}><X className="size-3" /></button></Badge></div> : null}
      {panel === "note" ? <NoteComposer context={context} bound={bound} onDone={() => { setPanel(null); setBound(null); void refresh(); }} onCancel={() => { setPanel(null); setBound(null); }} /> : null}
      {panel === "link" ? <LinkComposer context={context} onDone={() => { setPanel(null); void refresh(); void workspace?.reload(); }} onCancel={() => setPanel(null)} /> : null}
      {panel === "record" ? (
        <Card size="sm" data-record-panel="">
          <CardHeader>
            <CardTitle>Interview</CardTitle>
            <CardDescription>Record here, or upload audio you already have. It stays private, and you can add its transcript afterwards.</CardDescription>
          </CardHeader>
          <CardContent><p className="text-xs text-muted-foreground">MP3, M4A, WAV, AAC, Ogg or WebM.</p></CardContent>
          <CardFooter className="flex-wrap gap-3">
            <RecorderPanel onRecorded={keepRecording} onUploaded={keepRecording} onCancel={() => { setPanel(null); setBound(null); }} />
          </CardFooter>
        </Card>
      ) : null}

      {uploads.length ? <ul className="grid gap-2" aria-label="Uploads">{uploads.map((entry) => <li key={entry.id}><UploadRow upload={entry} onRetry={() => upload(entry)} onDismiss={() => setUploads((list) => list.filter((item) => item.id !== entry.id))} /></li>)}</ul> : null}

      {!all.length && !uploads.length ? (
        <Empty className="border py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon"><FolderOpen /></EmptyMedia>
            <EmptyTitle>{canCapture ? "Drop files here" : "No files yet"}</EmptyTitle>
            <EmptyDescription>{canCapture ? "Documents, photos, recordings, anything for this story. Only the newsroom sees them." : "Files added to this story will show up here."}</EmptyDescription>
          </EmptyHeader>
          {canCapture ? <EmptyContent><Button type="button" variant="outline" onClick={() => capture().file()}><Upload data-icon="inline-start" aria-hidden="true" />Upload files</Button></EmptyContent> : null}
        </Empty>
      ) : !visible.length && all.length ? (
        <Empty className="py-8">
          <EmptyHeader><EmptyTitle>Nothing matches</EmptyTitle></EmptyHeader>
          <EmptyContent><Button type="button" variant="outline" onClick={() => { setSearch(""); setFilter("all"); }}>Show everything</Button></EmptyContent>
        </Empty>
      ) : visible.length ? (
        <ul aria-label="Files" className={view === "grid" ? "grid grid-cols-[repeat(auto-fill,minmax(min(9.5rem,45%),1fr))] gap-3" : "flex flex-col"} data-files-view={view}>
          {visible.map((item) => (
            <li key={item.key} className="min-w-0">
              <Material context={context} item={item} view={view} refresh={refresh} onOpenTranscript={setOpenTranscript} onImport={() => item.kind === "file" ? capture({ sourceId: item.source?.id, appointmentId: item.appointment?.id, fileId: item.id, replaceTranscript: Boolean(item.transcript) }).transcript() : capture().transcript()} />
            </li>
          ))}
        </ul>
      ) : null}

      {drop.over ? <div aria-hidden="true" className="pointer-events-none absolute -inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-ring bg-background/85" data-files-drop=""><p className="flex items-center gap-2 text-sm font-medium"><Upload className="size-4" />Drop to add to this story</p></div> : null}

      {workspace ? <AppointmentDialog key={`deep-appointment-${appointmentDialog.session}`} open={appointmentDialog.open} appointment={appointmentDialog.target} onClose={() => { appointmentDialog.close(); void refresh(); }} finalFocus={appointmentDialog.finalFocus} /> : null}
      <Sheet open={sourcesOpen} onOpenChange={(next) => { capturing.current = false; setSourcesOpen(next); }}>
        <SheetContent side="right" finalFocus={() => (capturing.current ? false : sourcesTrigger.current)} className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-sm">
          <SheetHeader className="pr-12"><SheetTitle>Sources & appointments</SheetTitle><SheetDescription>Notes and recordings started here are filed with that person.</SheetDescription></SheetHeader>
          <div className="px-4 pb-6"><SourcesPanel context={context} data={data} capture={captureFromSource} canCapture={canCapture} refresh={refresh} /></div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/**
 * Drag files in from the desktop. The browser fires enter and leave for every
 * element crossed, so they are counted; only files count, never dragged text.
 */
function useFileDrop(enabled: boolean, onDrop: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  // A near miss: without this the browser opens the file in place of the Story.
  useEffect(() => {
    const keepPage = (event: globalThis.DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files") || (event.target instanceof HTMLInputElement && event.target.type === "file")) return;
      if (event.type === "dragover" && !event.defaultPrevented) event.dataTransfer.dropEffect = "none";
      event.preventDefault();
    };
    window.addEventListener("dragover", keepPage);
    window.addEventListener("drop", keepPage);
    return () => { window.removeEventListener("dragover", keepPage); window.removeEventListener("drop", keepPage); };
  }, []);
  const reset = () => { depth.current = 0; setOver(false); };
  const handlers = {
    onDragEnter: (event: DragEvent) => { if (!enabled || !carriesFiles(event)) return; event.preventDefault(); depth.current += 1; setOver(true); },
    onDragOver: (event: DragEvent) => { if (!enabled || !carriesFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; },
    onDragLeave: (event: DragEvent) => { if (!enabled || !carriesFiles(event)) return; depth.current -= 1; if (depth.current <= 0) reset(); },
    onDrop: (event: DragEvent) => {
      if (!enabled || !carriesFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      reset();
      // A dropped folder arrives as an unreadable "file"; say so instead of failing its upload.
      const entries = Array.from(event.dataTransfer.items).filter((item) => item.kind === "file").map((item) => ({ file: item.getAsFile(), folder: item.webkitGetAsEntry?.()?.isDirectory === true }));
      const files = entries.flatMap((entry) => (entry.file && !entry.folder ? [entry.file] : []));
      if (entries.some((entry) => entry.folder)) toast("Folders can't be dropped in. Open the folder and drop the files, or zip it first.");
      if (files.length) onDrop(files);
    }
  };
  return { over: enabled && over, handlers };
}

function FilesSkeleton() {
  return (
    <div className="grid gap-3" role="status" aria-label="Loading files">
      <div className="flex gap-2"><Skeleton className="h-8 w-20" /><Skeleton className="h-8 w-28" /><Skeleton className="h-8 flex-1" /></div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(9.5rem,45%),1fr))] gap-3">{[0, 1, 2, 3].map((item) => <Skeleton key={item} className={cn("aspect-4/3", item > 1 && "max-sm:hidden")} />)}</div>
      <span className="sr-only">Loading files…</span>
    </div>
  );
}

/** Every way to add something, in plain words. Uploading is first because it is most of them. */
function NewMenu({ capture, fieldHref }: { capture: CaptureActions; fieldHref?: string | null }) {
  const { navigate } = useShellNavigation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" data-files-new="" />}><Plus data-icon="inline-start" aria-hidden="true" />New</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-60">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={capture.file}><Upload />Upload files</DropdownMenuItem>
          <DropdownMenuItem onClick={capture.note}><StickyNote />Note</DropdownMenuItem>
          <DropdownMenuItem onClick={capture.link}><Link2 />Link</DropdownMenuItem>
          <DropdownMenuItem onClick={capture.record}><Mic />Record an interview</DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={capture.transcript}><FileText />Transcript without a recording</DropdownMenuItem>
          {fieldHref ? <DropdownMenuItem onClick={() => navigate(fieldHref)}><Smartphone />Open in Field Mode</DropdownMenuItem> : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NoteComposer({ context, bound, onDone, onCancel }: { context: StoryScreenContext; bound: Bound | null; onDone: () => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  const [confidential, setConfidential] = useState(false);
  const key = useRef(newClientKey());
  const save = useMutation({
    mutationFn: () => saveNote(context.api, Number(context.storyId), { text, confidential, clientKey: key.current, ...(bound?.sourceId ? { sourceId: bound.sourceId } : {}), ...(bound?.appointmentId ? { appointmentId: bound.appointmentId } : {}) }),
    onSuccess: () => { toast.success("Note saved. It is private."); onDone(); },
    onError: (error: Error) => toast.error(error.message)
  });
  return (
    <InlineForm label="New note" className="grid gap-2" onSubmit={() => { if (text.trim() && !save.isPending) save.mutate(); }} onCancel={onCancel} data-note-composer="">
      <InputGroup>
        <InputGroupTextareaAutoFocus value={text} onChange={setText} onSubmit={() => { if (text.trim() && !save.isPending) save.mutate(); }} />
        <InputGroupAddon align="block-end" className="justify-between">
          <label className="flex items-center gap-2 text-xs font-normal text-muted-foreground"><Checkbox checked={confidential} onCheckedChange={(next) => setConfidential(next === true)} />Confidential</label>
          <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="button" size="sm" disabled={!text.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Spinner data-icon="inline-start" /> : null}Save note</Button></div>
        </InputGroupAddon>
      </InputGroup>
      <p className="text-xs text-muted-foreground">{confidential ? "Only you, the story's editor and administrators can see it." : "Visible to the people on this story."} <span className="max-sm:hidden">Press <KbdGroup><Kbd>⌘/Ctrl</Kbd><Kbd>Enter</Kbd></KbdGroup> to save.</span></p>
    </InlineForm>
  );
}

function InputGroupTextareaAutoFocus({ value, onChange, onSubmit }: { value: string; onChange: (value: string) => void; onSubmit: () => void }) {
  return <Textarea autoFocus value={value} rows={3} maxLength={8000} placeholder="What do you want to remember?" aria-label="Note" className="min-h-20 resize-y border-0 shadow-none focus-visible:ring-0" onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSubmit(); } }} />;
}

function LinkComposer({ context, onDone, onCancel }: { context: StoryScreenContext; onDone: () => void; onCancel: () => void }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      let label = url;
      try { label = new URL(url).hostname.replace(/^www\./, ""); } catch { /* the server explains it */ }
      return postJson(context.api, `/byline/stories/${Number(context.storyId)}/resources`, { label, url, purpose: "research" });
    },
    onSuccess: () => { toast.success("Link added to this story."); onDone(); },
    onError: (failure: Error) => setError(failure.message)
  });
  const submit = () => {
    if (!url.trim() || save.isPending) return;
    setError(null);
    save.mutate();
  };
  return (
    <InlineForm label="Add a link" className="grid gap-1.5" onSubmit={submit} onCancel={onCancel}>
      <InputGroup>
        <InputGroupAddon><Link2 aria-hidden="true" /></InputGroupAddon>
        <InputGroupInput autoFocus type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={url} placeholder="Paste a link" aria-label="Link address" aria-invalid={error ? true : undefined} onChange={(event) => setUrl(event.target.value)} />
        <InputGroupAddon align="inline-end"><Button type="button" size="xs" disabled={!url.trim() || save.isPending} onClick={submit}>Add link</Button><Button type="button" size="xs" variant="ghost" onClick={onCancel}>Cancel</Button></InputGroupAddon>
      </InputGroup>
      {error ? <FieldError>{error}</FieldError> : null}
    </InlineForm>
  );
}

/** An upload in flight or failed: an Attachment in its real state, with retry and dismiss. */
function UploadRow({ upload, onRetry, onDismiss }: { upload: Upload; onRetry: () => void; onDismiss: () => void }) {
  return (
    <Attachment state={upload.error ? "error" : "uploading"} className="w-full" data-upload={upload.error ? "failed" : "sending"}>
      <AttachmentMedia><Upload aria-hidden="true" /></AttachmentMedia>
      <AttachmentContent className="flex-1">
        <AttachmentTitle>{upload.name}</AttachmentTitle>
        {upload.error
          ? <AttachmentDescription role="alert" className="whitespace-normal">{upload.error}</AttachmentDescription>
          : <><AttachmentDescription>{upload.progress > 0 ? `Uploading · ${Math.round(upload.progress * 100)}%` : "Waiting to upload…"}</AttachmentDescription><Progress value={Math.round(upload.progress * 100)} aria-label={`Uploading ${upload.name}`} className="mt-1.5" /></>}
      </AttachmentContent>
      {upload.error ? (
        <AttachmentActions className="gap-1 pr-1">
          {upload.refused ? null : <Button type="button" size="xs" variant="outline" onClick={onRetry}>Retry</Button>}
          <AttachmentAction type="button" aria-label="Dismiss" onClick={onDismiss}><X /></AttachmentAction>
        </AttachmentActions>
      ) : null}
    </Attachment>
  );
}

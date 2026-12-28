"use client";

import { ResourceDialog } from "@byline/newsroom-screens/workspace/ResourcesSection";
import { useDialogTarget } from "@byline/newsroom-screens/workspace/dialog-target";
import { useOptionalWorkspace } from "@byline/newsroom-screens/workspace/StoryWorkspace";
import type { StoryResource } from "@byline/newsroom-screens/workspace/workspace-types";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { Attachment, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from "@byline/newsroom-ui/ui/attachment";
import { Button } from "@byline/newsroom-ui/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@byline/newsroom-ui/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@byline/newsroom-ui/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@byline/newsroom-ui/ui/dropdown-menu";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { useMutation } from "@tanstack/react-query";
import { ExternalLink, File as FileIcon, FileArchive, FileSpreadsheet, FileText, Image as ImageIcon, Link2, Lock, LockOpen, Mic, MoreHorizontal, Pencil, Play, Presentation, Radio, RefreshCw, StickyNote, Trash2, Upload, Video, type LucideIcon } from "lucide-react";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { groundRuleLabel, type StoryMaterialItem } from "../../domain/reporting";
import type { StoryScreenContext } from "../story/StoryScreen";
import { clock } from "./Recorder";
import { editFile, editNote, removeFile, removeNote } from "./api";

export type FilesView = "grid" | "list";

export const fileSize = (bytes: number) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** "8:47 PM" today, "Oct 27" before that, in the newsroom's timezone. */
function shortWhen(iso: string, timeZone: string, now = new Date()): string {
  const date = new Date(iso);
  const day = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(value);
  return new Intl.DateTimeFormat("en-US", day(date) === day(now) ? { timeZone, hour: "numeric", minute: "2-digit" } : { timeZone, month: "short", day: "numeric" }).format(date);
}

/** What a thing is, in a word, and its icon. The file's type decides, never how Byline stores it. */
function describe(item: StoryMaterialItem): { word: string; Icon: LucideIcon } {
  if (item.kind === "note") return { word: "Note", Icon: StickyNote };
  if (item.kind === "live") return { word: item.state === "published" ? "Posted live" : "Live draft", Icon: Radio };
  if (item.kind === "media") return { word: "Photo in Media", Icon: ImageIcon };
  if (item.kind === "resource") return { word: "Link", Icon: Link2 };
  if (item.fileKind === "audio") return { word: "Recording", Icon: Mic };
  if (item.fileKind === "image") return { word: "Image", Icon: ImageIcon };
  if (item.mimeType.startsWith("video/")) return { word: "Video", Icon: Video };
  if (item.mimeType === "application/pdf") return { word: "PDF", Icon: FileText };
  if (/spreadsheet|excel|csv/.test(item.mimeType)) return { word: "Spreadsheet", Icon: FileSpreadsheet };
  if (/presentation|powerpoint/.test(item.mimeType)) return { word: "Slides", Icon: Presentation };
  if (item.mimeType === "application/zip") return { word: "Zip", Icon: FileArchive };
  return item.fileKind === "document" ? { word: "Document", Icon: FileText } : { word: "File", Icon: FileIcon };
}

function titleOf(item: StoryMaterialItem): string {
  switch (item.kind) {
    case "note": case "live": return item.text;
    case "file": case "media": return item.filename;
    case "resource": return item.label;
  }
}

/** The facts a reporter has to notice: whose words these are, what was agreed, and how far the transcript has got. */
function factsOf(item: StoryMaterialItem): string[] {
  const facts: string[] = [];
  if (item.source) facts.push(item.source.label);
  else if (item.appointment) facts.push(item.appointment.title);
  if (item.kind === "file") {
    if (item.groundRules.rule !== "unspecified") facts.push(groundRuleLabel(item.groundRules.rule));
    if (item.transcript) facts.push(item.transcript.state !== "ready" ? "Transcript incomplete" : item.transcript.quoteCount ? `${item.transcript.verifiedCount} of ${item.transcript.quoteCount} quote${item.transcript.quoteCount === 1 ? "" : "s"} verified` : "Transcript");
    if (item.transcript?.usedSelectionCount) facts.push("Used in article");
  }
  return facts;
}

type Action = { label: string; Icon: LucideIcon; run?: () => void; href?: string; destructive?: boolean; disabled?: boolean; separated?: boolean };

export type MaterialProps = {
  context: StoryScreenContext;
  item: StoryMaterialItem;
  view: FilesView;
  onOpenTranscript: (id: number) => void;
  onImport: () => void;
  refresh: () => Promise<unknown>;
};

/**
 * One thing in a Story's Files, as a tile or a row. Clicking opens it, as in
 * any file folder: a file or link in a new tab, a note or recording in a
 * dialog, a transcribed interview at its transcript. Everything else is in
 * its menu, which a right-click opens too.
 */
export function Material({ context, item, view, onOpenTranscript, onImport, refresh }: MaterialProps) {
  const [dialog, setDialog] = useState<null | "note" | "recording" | "remove" | "replace">(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const link = useStoryLink(context, item, refresh, menuTrigger);
  const { word, Icon } = describe(item);
  const title = titleOf(item);
  const file = item.kind === "file" ? item : null;
  const transcript = file?.transcript ?? null;
  const editable = item.canEdit && !context.readOnly && (item.kind === "note" || item.kind === "file");

  const remove = useMutation({
    mutationFn: () => (item.kind === "note" ? removeNote(context.api, item.id) : removeFile(context.api, item.id)),
    onSuccess: async () => { setDialog(null); toast.success("Removed."); await refresh(); },
    onError: (error: Error) => toast.error(error.message)
  });
  const toggle = useMutation({
    mutationFn: () => (item.kind === "note" ? editNote(context.api, item.id, { confidential: !item.confidential }) : editFile(context.api, item.id, { confidential: !item.confidential })),
    onSuccess: async () => { toast.success(item.confidential ? "Now visible to the story team." : "Now confidential."); await refresh(); },
    onError: (error: Error) => toast.error(error.message)
  });

  /** What a click does: go somewhere, or show it here. */
  const href = item.kind === "resource" ? item.url
    : item.kind === "media" ? `${context.admin}/media?asset=${item.id}`
      : file && file.fileKind !== "audio" && transcript?.state !== "ready" ? file.url || null : null;
  const open = href ? null
    : item.kind === "note" ? () => setDialog("note")
      : file && transcript?.state === "ready" ? () => onOpenTranscript(transcript.id)
        : file ? () => setDialog("recording") : null;

  const actions: Action[] = [];
  if (href) actions.push({ label: item.kind === "media" ? "Open in Media" : "Open", Icon: ExternalLink, href });
  if (item.kind === "note") actions.push({ label: editable ? "Edit note" : "Open note", Icon: editable ? Pencil : StickyNote, run: () => setDialog("note") });
  if (transcript?.state === "ready") actions.push({ label: "Open transcript", Icon: FileText, run: () => onOpenTranscript(transcript.id) });
  if (file?.fileKind === "audio") {
    actions.push({ label: "Play recording", Icon: Play, run: () => setDialog("recording") });
    if (editable) actions.push(!transcript
      ? { label: "Add transcript", Icon: Upload, run: onImport }
      : { label: "Replace transcript", Icon: RefreshCw, run: transcript.selectionCount ? () => setDialog("replace") : onImport });
  }
  actions.push(...link.actions);
  if (editable) {
    actions.push({ label: item.confidential ? "Make visible to story team" : "Make confidential", Icon: item.confidential ? LockOpen : Lock, run: () => toggle.mutate(), disabled: toggle.isPending, separated: true });
    // A recording whose quotes are in an article stays until the article lets go of them.
    if (!transcript?.usedSelectionCount) actions.push({ label: "Remove…", Icon: Trash2, run: () => setDialog("remove"), destructive: true, disabled: remove.isPending });
  }

  const lock = item.confidential ? <Lock role="img" aria-label="Confidential" className="size-3.5 shrink-0 text-muted-foreground" /> : null;
  const name = item.kind === "note" ? `Note: ${title.slice(0, 80)}` : title;
  // A narrow tile cuts the end off, so the date comes first there.
  const parts = [item.author?.name, item.kind === "resource" ? "" : shortWhen(item.occurredAt, context.timeZone)].filter(Boolean);
  const byline = (view === "grid" ? parts.reverse() : parts).join(" · ");
  const measure = file ? (file.durationMs ? clock(file.durationMs) : fileSize(file.filesize)) : "";
  const facts = factsOf(item);
  const menu = actions.length ? <MaterialMenu triggerRef={menuTrigger} name={name} actions={actions} /> : null;
  const target = (className: string, children?: ReactNode) => href
    ? <a href={href} target="_blank" rel="noreferrer noopener" className={className} aria-label={`Open ${name}`}>{children}</a>
    : open ? <button type="button" className={className} aria-label={`Open ${name}`} onClick={open}>{children}</button> : null;

  const body = view === "grid" ? <>
    <AttachmentMedia className="aspect-4/3">
      {item.kind === "note" || item.kind === "live"
        ? <p className="line-clamp-4 w-full self-start p-1 text-left text-xs/relaxed whitespace-pre-line [overflow-wrap:anywhere]">{title}</p>
        : <><Icon aria-hidden="true" className="size-7 text-muted-foreground" /><Picture context={context} item={item} /></>}
    </AttachmentMedia>
    <AttachmentContent className="w-full">
      <div className="flex min-w-0 items-center gap-1">
        <AttachmentTitle className="flex min-w-0 flex-1 items-center gap-1" title={title}><span className="truncate">{item.kind === "note" || item.kind === "live" ? word : title}</span>{lock}</AttachmentTitle>
        {menu ? <div className="relative z-20 -mr-1 shrink-0">{menu}</div> : null}
      </div>
      <AttachmentDescription>{byline || word}</AttachmentDescription>
      {facts.length ? <AttachmentDescription title={facts.join(" · ")}>{facts.join(" · ")}</AttachmentDescription> : null}
    </AttachmentContent>
    {target("absolute inset-0 z-10 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50")}
  </> : <>
    <ItemMedia variant="icon" className="text-muted-foreground"><Icon aria-hidden="true" /></ItemMedia>
    <ItemContent className="min-w-0">
      <ItemTitle className="w-full min-w-0 gap-1.5"><span className="flex min-w-0">{target("block min-w-0 truncate rounded-sm text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset", title) ?? <span className="truncate">{title}</span>}</span>{lock}</ItemTitle>
      <ItemDescription className="line-clamp-1">{[word, ...facts, byline, measure].filter(Boolean).join(" · ")}</ItemDescription>
    </ItemContent>
    {menu ? <ItemActions className="relative z-10">{menu}</ItemActions> : null}
  </>;
  const shell = view === "grid"
    ? <Attachment orientation="vertical" className="w-full bg-transparent has-data-[slot=attachment-content]:w-full" data-material={item.kind} data-key={item.key} />
    : <Item size="xs" className="relative flex-nowrap rounded-none border-0 border-b border-b-border/60 px-1 last:border-b-0 hover:bg-muted/50" data-material={item.kind} data-key={item.key} />;

  return (
    <>
      <ContextMenu disabled={!actions.length}>
        <ContextMenuTrigger render={shell}>{body}</ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">
          {actions.map((action, index) => (
            <Fragment key={action.label}>
              {index > 0 && action.separated ? <ContextMenuSeparator /> : null}
              <ContextMenuItem variant={action.destructive ? "destructive" : "default"} disabled={action.disabled} onClick={() => perform(action)}><action.Icon aria-hidden="true" />{action.label}</ContextMenuItem>
            </Fragment>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      {link.dialog}
      {item.kind === "note" ? <NoteDialog key={`${item.id}:${dialog === "note"}`} context={context} note={item} editable={editable} open={dialog === "note"} onClose={() => setDialog(null)} refresh={refresh} /> : null}
      {file?.fileKind === "audio" ? (
        <Dialog open={dialog === "recording"} onOpenChange={(next) => { if (!next) setDialog(null); }}>
          <DialogContent>
            <DialogHeader><DialogTitle className="[overflow-wrap:anywhere]">{file.filename}</DialogTitle><DialogDescription>{[...facts, byline, fileSize(file.filesize)].filter(Boolean).join(" · ")}</DialogDescription></DialogHeader>
            <audio controls preload="metadata" src={file.url} className="w-full" aria-label={`Recording: ${file.filename}`} />
            {editable ? <DialogFooter><Button type="button" variant="outline" onClick={() => { setDialog(null); onImport(); }}><Upload data-icon="inline-start" aria-hidden="true" />{transcript ? "Replace transcript" : "Add transcript"}</Button></DialogFooter> : null}
          </DialogContent>
        </Dialog>
      ) : null}
      {editable ? <ConfirmRemoveMaterialDialog item={item} open={dialog === "remove"} onOpenChange={(next) => setDialog(next ? "remove" : null)} removing={remove.isPending} onRemove={() => remove.mutate()} finalFocus={menuTrigger} /> : null}
      {editable && transcript?.selectionCount ? <ConfirmReplaceTranscriptDialog selectionCount={transcript.selectionCount} open={dialog === "replace"} onOpenChange={(next) => setDialog(next ? "replace" : null)} onReplace={onImport} finalFocus={menuTrigger} /> : null}
    </>
  );
}

function perform(action: Action) {
  if (action.href) window.open(action.href, "_blank", "noopener,noreferrer");
  else action.run?.();
}

function MaterialMenu({ triggerRef, name, actions }: { triggerRef: React.RefObject<HTMLButtonElement | null>; name: string; actions: Action[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={triggerRef} type="button" size="icon-xs" variant="ghost" className="touch-hit text-muted-foreground" aria-label={`More actions for ${name}`} />}><MoreHorizontal /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {actions.map((action, index) => (
          <Fragment key={action.label}>
            {index > 0 && action.separated ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem variant={action.destructive ? "destructive" : "default"} disabled={action.disabled} onClick={() => perform(action)}><action.Icon aria-hidden="true" />{action.label}</DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The picture over a tile's icon, when there is one to show. If it can't load, the icon underneath stands. */
function Picture({ context, item }: { context: StoryScreenContext; item: StoryMaterialItem }) {
  const [failed, setFailed] = useState(false);
  const src = item.kind === "media" ? item.previewUrl : item.kind === "file" && item.fileKind === "image" ? `${context.api}/byline/reporting/files/${item.id}/preview` : null;
  if (!src || failed) return null;
  return <img src={src} alt={item.kind === "media" ? item.alt : ""} loading="lazy" className="absolute inset-0 size-full object-cover" onError={() => setFailed(true)} />;
}

function NoteDialog({ context, note, editable, open, onClose, refresh }: { context: StoryScreenContext; note: Extract<StoryMaterialItem, { kind: "note" }>; editable: boolean; open: boolean; onClose: () => void; refresh: () => Promise<unknown> }) {
  const [text, setText] = useState(note.text);
  const save = useMutation({
    mutationFn: () => editNote(context.api, note.id, { text }),
    onSuccess: async () => { onClose(); await refresh(); },
    onError: (error: Error) => toast.error(error.message)
  });
  const submit = () => { if (text.trim() && text !== note.text && !save.isPending) save.mutate(); };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !save.isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Note</DialogTitle><DialogDescription>{[note.author?.name, shortWhen(note.occurredAt, context.timeZone), note.confidential ? "Confidential" : "", note.source?.label].filter(Boolean).join(" · ")}</DialogDescription></DialogHeader>
        {editable ? <>
          <Textarea value={text} rows={8} maxLength={8000} aria-label="Note" onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit(); } }} />
          <DialogFooter><Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button><Button type="button" disabled={!text.trim() || text === note.text || save.isPending} onClick={submit}>{save.isPending ? <Spinner data-icon="inline-start" /> : null}Save</Button></DialogFooter>
        </> : <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>}
      </DialogContent>
    </Dialog>
  );
}

/** A link's own actions: it is the plan's record (Files & links), edited in its existing dialog. */
function useStoryLink(context: StoryScreenContext, item: StoryMaterialItem, refresh: () => Promise<unknown>, trigger: React.RefObject<HTMLButtonElement | null>): { actions: Action[]; dialog: ReactNode } {
  const workspace = useOptionalWorkspace();
  const dialog = useDialogTarget<StoryResource>("[data-files-new]");
  const record = item.kind === "resource" ? workspace?.data.resources.find((entry) => entry.id === item.resourceId) ?? null : null;
  const remove = useMutation({
    mutationFn: async () => {
      if (!workspace || !record) throw new Error("This link is no longer available.");
      return workspace.client.removeResource(Number(context.storyId), record.id);
    },
    onSuccess: async () => {
      if (!workspace || !record) return;
      toast.success("Link removed.", {
        action: {
          label: "Undo",
          onClick: () => {
            void workspace.client.addResource(Number(context.storyId), { label: record.label, url: record.url, purpose: record.purpose })
              .then(async () => { await Promise.all([workspace.reload(), refresh()]); toast.success("Link restored."); })
              .catch((error: Error) => toast.error(error.message));
          }
        }
      });
      await Promise.all([workspace.reload(), refresh()]);
    },
    onError: (error: Error) => toast.error(error.message)
  });
  if (!workspace || !record || !item.canEdit || context.readOnly || !workspace.caps.manageResources) return { actions: [], dialog: null };
  return {
    actions: [
      { label: "Edit link", Icon: Pencil, run: () => dialog.openWith(record, trigger.current) },
      { label: "Remove link", Icon: Trash2, run: () => remove.mutate(), destructive: true, disabled: remove.isPending, separated: true }
    ],
    dialog: <ResourceDialog key={`files-link-${dialog.session}`} open={dialog.open} resource={dialog.target} onClose={() => { dialog.close(); void refresh(); }} finalFocus={dialog.finalFocus} />
  };
}

function ConfirmReplaceTranscriptDialog({ selectionCount, open, onOpenChange, onReplace, finalFocus }: { selectionCount: number; open: boolean; onOpenChange: (open: boolean) => void; onReplace: () => void; finalFocus: React.RefObject<HTMLButtonElement | null> }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm" finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogMedia><RefreshCw /></AlertDialogMedia>
          <AlertDialogTitle>Replace this transcript?</AlertDialogTitle>
          <AlertDialogDescription>
            The transcript text will be replaced. {selectionCount === 1 ? "The saved quote or highlight stays exactly as saved, including any verification." : `All ${selectionCount} saved quotes and highlights stay exactly as saved, including verification.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="default" onClick={() => { onOpenChange(false); onReplace(); }}>Choose transcript</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ConfirmRemoveMaterialDialog({ item, open, onOpenChange, removing, onRemove, finalFocus }: { item: StoryMaterialItem; open: boolean; onOpenChange: (open: boolean) => void; removing: boolean; onRemove: () => void; finalFocus: React.RefObject<HTMLButtonElement | null> }) {
  const file = item.kind === "file" ? item : null;
  const transcript = file?.transcript ?? null;
  const interview = file?.fileKind === "audio";
  const title = item.kind === "note" ? "Remove this note?" : interview ? "Remove this interview?" : "Remove this file?";
  const transcriptPart = transcript ? " and its transcript" : "";
  const savedMaterialPart = transcript?.selectionCount ? " Saved quotes or highlights from that transcript will also be deleted." : "";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm" finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogMedia><Trash2 /></AlertDialogMedia>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {item.kind === "note" ? "This permanently deletes the private reporting note." : <>This permanently deletes {interview ? "the recording" : "this file"}{transcriptPart}.{savedMaterialPart}</>} This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={removing} onClick={onRemove}>{removing ? "Removing…" : "Remove"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

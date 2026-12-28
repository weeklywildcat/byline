"use client";

import { PeopleAvatars } from "@byline/newsroom-ui/components/people-avatars";
import { Button } from "@byline/newsroom-ui/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@byline/newsroom-ui/ui/dropdown-menu";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { Check, ChevronDown, CloudOff, MessageSquareText, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useStoryCollab, type Collaborator, type EditingMode } from "./StoryCollab";

/**
 * The Story header's writing-together controls
 * (docs/collaborative-writing.md#the-story-screen): whether everything is
 * saved, who else is here, and this person's editing mode. Shown only for a
 * shared Story; it replaces Payload's "Saved / Unsaved changes" line, which
 * no longer applies (Payload doesn't autosave a shared Story).
 */
export function CollabSaveStatus() {
  const collab = useStoryCollab();
  if (collab?.failed) return (
    <span className="flex items-center gap-1.5 text-xs text-destructive max-sm:order-last max-sm:w-full max-sm:justify-end" role="status" data-collab-status="failed">
      Byline couldn’t open this draft for writing.
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={collab.reload}>Try again</Button>
    </span>
  );
  if (!collab?.session?.enabled) return null;
  const status = collab.status;
  const role = collab.facts?.role ?? collab.session.role;
  let content;
  if (!status || status.state === "connecting") content = <><Spinner className="size-3" />Connecting…</>;
  else if (status.state === "closed") {
    content = <>
      <span className="text-destructive">{status.reason}</span>
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => window.location.reload()}>Reload</Button>
    </>;
  } else if (status.state === "offline") content = <><CloudOff className="size-3" aria-hidden="true" />Offline · your changes are kept and sent when you reconnect</>;
  else if (collab.suggesting) {
    const saving = collab.suggesting;
    content = saving.state === "failed" ? <span className="text-destructive">Your suggestions aren’t saved yet: {saving.message}</span> : saving.state === "saving" ? <><Spinner className="size-3" />Saving suggestions…</> : <><Check className="size-3" aria-hidden="true" />Suggestions saved</>;
  } else if (role !== "write" || collab.mode === "viewing") content = <>Viewing the live draft</>;
  else if (status.state === "saving") content = <><Spinner className="size-3" />Saving…</>;
  else content = <><Check className="size-3" aria-hidden="true" />Saved</>;
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground max-sm:order-last max-sm:w-full max-sm:justify-end" role="status" aria-live="polite" data-collab-status={status?.state ?? "connecting"}>
      {content}
    </span>
  );
}

const MODE_LABELS: Record<EditingMode, string> = { writing: "Writing", suggesting: "Suggesting", viewing: "Viewing" };
const MODE_HINTS: Record<EditingMode, string> = { writing: "Change the draft directly", suggesting: "Propose changes for someone to accept", viewing: "Read along, with suggestions shown in place" };

export function CollabMenu() {
  const collab = useStoryCollab();
  const [busy, setBusy] = useState(false);
  if (!collab?.session?.enabled) return null;
  const { collaborators, mode, modes, setMode, session } = collab;
  const choose = async (next: EditingMode) => {
    setBusy(true);
    try { await setMode(next); } catch (error) { toast.error(`Your mode didn’t change. ${(error as Error).message}`); } finally { setBusy(false); }
  };
  const others = collaborators.filter((person) => !person.self);
  const label = others.length ? `${others.length + 1} here` : "Only you";
  const stop = async () => {
    setBusy(true);
    try {
      await collab.setEnabled(false);
      toast.success("This story is back to one writer at a time. Everything written together was saved.");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className="gap-2" aria-label={`Writing together: ${label}. Your mode: ${MODE_LABELS[mode]}`} data-collab-menu="" />}>
        {others.some((person) => person.avatar) ? <PeopleAvatars people={others.map((person) => ({ name: person.name, avatarUrl: person.avatar }))} tooltips={false} /> : <Users aria-hidden="true" />}
        <span className="max-sm:sr-only">{label}</span>
        <span className="text-muted-foreground max-md:hidden">· {MODE_LABELS[mode]}</span>
        <ChevronDown aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Writing together</DropdownMenuLabel>
          {collaborators.map((person) => person.self ? <PersonRow key={person.clientId} person={person} /> : <DropdownMenuItem key={person.clientId} className="p-0" onClick={() => collab.follow(collab.following === person.clientId ? null : person.clientId)} aria-label={`${person.name}, ${MODE_LABELS[person.mode].toLowerCase()}. ${collab.following === person.clientId ? "Stop following" : "Follow where they are"}`}><PersonRow person={person} following={collab.following === person.clientId} /></DropdownMenuItem>)}
        </DropdownMenuGroup>
        {modes.length > 1 ? <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Your mode</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={mode} onValueChange={(next) => void choose(next as EditingMode)}>
              {modes.map((value) => <DropdownMenuRadioItem key={value} value={value} disabled={busy} data-collab-mode={value}>
                <span className="flex flex-col"><span>{MODE_LABELS[value]}</span><span className="text-xs text-muted-foreground">{MODE_HINTS[value]}</span></span>
              </DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </> : null}
        {session.canToggle ? <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={busy} onClick={() => void stop()} data-collab-stop="">Stop writing together</DropdownMenuItem>
        </> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PersonRow({ person, following = false }: { person: Collaborator; following?: boolean }) {
  return (
    <div className="flex w-full items-center gap-2 px-2 py-1.5 text-sm" data-collab-person={person.self ? "self" : person.userId}>
      <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: person.color }} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{person.self ? "You" : person.name}</span>
      <span className="text-xs text-muted-foreground">{following ? "Following" : person.self || !person.passage ? MODE_LABELS[person.mode] : `${MODE_LABELS[person.mode]} · Follow`}</span>
    </div>
  );
}

/** Opens what is beside the article: suggestions, comments and alternative drafts. */
export function WritingPanelButton() {
  const collab = useStoryCollab();
  if (!collab?.session?.enabled) return null;
  const open = collab.suggestions?.open ?? 0;
  return (
    <Button type="button" variant="outline" size="sm" aria-pressed={collab.panel !== null} aria-label={open ? `Suggestions and comments, ${open} open` : "Suggestions and comments"} onClick={() => collab.setPanel(collab.panel ? null : "suggestions")} data-writing-panel-button="">
      <MessageSquareText aria-hidden="true" />
      {open ? <span className="tabular-nums">{open}</span> : null}
    </Button>
  );
}

/** "Write together" in the Story's More menu, for a pilot Story that isn't shared yet. */
export function useStartWritingTogether(): (() => Promise<void>) | null {
  const collab = useStoryCollab();
  if (!collab?.session || collab.session.enabled || !collab.session.canToggle) return null;
  return async () => {
    try {
      await collab.setEnabled(true);
      toast.success("Anyone who can edit this story can now write in it at the same time.");
    } catch (error) {
      toast.error((error as Error).message);
    }
  };
}

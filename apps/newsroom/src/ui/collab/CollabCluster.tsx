"use client";

import { PeopleAvatars } from "@byline/newsroom-ui/components/people-avatars";
import { Button } from "@byline/newsroom-ui/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@byline/newsroom-ui/ui/dropdown-menu";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { Check, ChevronDown, CloudOff, Users } from "lucide-react";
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
  else if (role !== "write") content = <>Viewing the live draft</>;
  else if (status.state === "saving") content = <><Spinner className="size-3" />Saving…</>;
  else content = <><Check className="size-3" aria-hidden="true" />Saved</>;
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground max-sm:order-last max-sm:w-full max-sm:justify-end" role="status" aria-live="polite" data-collab-status={status?.state ?? "connecting"}>
      {content}
    </span>
  );
}

const MODE_LABELS: Record<EditingMode, string> = { writing: "Writing", viewing: "Viewing" };

export function CollabMenu() {
  const collab = useStoryCollab();
  const [busy, setBusy] = useState(false);
  if (!collab?.session?.enabled) return null;
  const { collaborators, mode, setMode, session } = collab;
  const role = collab.facts?.role ?? session.role;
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
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className="gap-2" aria-label={`Writing together: ${label}. ${role === "write" ? MODE_LABELS[mode] : "Viewing"}`} data-collab-menu="" />}>
        {others.some((person) => person.avatar) ? <PeopleAvatars people={others.map((person) => ({ name: person.name, avatarUrl: person.avatar }))} tooltips={false} /> : <Users aria-hidden="true" />}
        <span className="max-sm:sr-only">{label}</span>
        <span className="text-muted-foreground max-md:hidden">· {role === "write" ? MODE_LABELS[mode] : "Viewing"}</span>
        <ChevronDown aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Writing together</DropdownMenuLabel>
          {collaborators.map((person) => <PersonRow key={person.clientId} person={person} />)}
        </DropdownMenuGroup>
        {role === "write" ? <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Your mode</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={mode} onValueChange={(next) => setMode(next as EditingMode)}>
              <DropdownMenuRadioItem value="writing" data-collab-mode="writing">
                <span className="flex flex-col"><span>Writing</span><span className="text-xs text-muted-foreground">Change the draft directly</span></span>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="viewing" data-collab-mode="viewing">
                <span className="flex flex-col"><span>Viewing</span><span className="text-xs text-muted-foreground">Read along without changing anything</span></span>
              </DropdownMenuRadioItem>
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

function PersonRow({ person }: { person: Collaborator }) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 text-sm" data-collab-person={person.self ? "self" : person.userId}>
      <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: person.color }} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{person.self ? "You" : person.name}</span>
      <span className="text-xs text-muted-foreground">{MODE_LABELS[person.mode]}</span>
    </div>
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

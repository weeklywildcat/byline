"use client";

import { AppointmentDialog } from "@byline/newsroom-screens/workspace/AppointmentDialog";
import { SourceDialog } from "@byline/newsroom-screens/workspace/SourceDialog";
import { useDialogTarget } from "@byline/newsroom-screens/workspace/dialog-target";
import { useOptionalWorkspace } from "@byline/newsroom-screens/workspace/StoryWorkspace";
import type { StoryAppointment, StorySource } from "@byline/newsroom-screens/workspace/workspace-types";
import { useAnyCoarsePointer } from "@byline/newsroom-ui/lib/hooks";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle, DrawerTrigger } from "@byline/newsroom-ui/ui/drawer";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@byline/newsroom-ui/ui/dropdown-menu";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Popover, PopoverContent, PopoverTrigger } from "@byline/newsroom-ui/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { useMutation } from "@tanstack/react-query";
import { Mic, MoreHorizontal, Pencil, Plus, StickyNote } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { GROUND_RULE_OPTIONS, groundRuleLabel } from "../../domain/reporting";
import type { ReportingAppointment, ReportingSource } from "../../reporting/material";
import { LinkedPolls } from "../polls/LinkedPolls";
import { formatDay } from "../story/parts";
import type { StoryScreenContext } from "../story/StoryScreen";
import { saveGroundRules, type ReportingWorkspace as ReportingData } from "./api";

/** What a capture is filed with: the Source, Appointment or recording it was started from. */
export type Bound = { sourceId?: number; appointmentId?: number; fileId?: number; replaceTranscript?: boolean; label?: string };

/** One person or appointment: who or what on the left, and the same two controls on the right of every row. */
function Row({ title, details, name, capture, onEdit, editLabel, ...props }: { title: string; details: ReactNode; name: string; capture?: { note: () => void; record: () => void }; onEdit?: (element: HTMLElement) => void; editLabel: string } & Record<`data-${string}`, string | number>) {
  const menu = useRef<HTMLButtonElement | null>(null);
  return (
    <Item size="xs" role="listitem" className="flex-nowrap items-start gap-3 rounded-none border-0 border-b border-b-border/60 px-0 py-3 last:border-b-0" {...props}>
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">{title}</ItemTitle>
        {details}
      </ItemContent>
      {capture || onEdit ? (
        <ItemActions className="shrink-0 gap-1">
          {capture ? <Button type="button" size="sm" variant="outline" aria-label={`Record interview: ${name}`} onClick={capture.record}><Mic data-icon="inline-start" aria-hidden="true" />Record</Button> : null}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button ref={menu} type="button" size="icon-sm" variant="ghost" aria-label={`More actions for ${name}`} />}><MoreHorizontal /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {onEdit ? <DropdownMenuItem onClick={() => { if (menu.current) onEdit(menu.current); }}><Pencil aria-hidden="true" />{editLabel}</DropdownMenuItem> : null}
              {capture ? <DropdownMenuItem onClick={capture.note}><StickyNote aria-hidden="true" />Write a note</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** A heading with its Add button, whose right edge is the rows' right edge. */
function Section({ id, title, add, empty, children }: { id: string; title: string; add: ReactNode; empty: string | null; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col">
      <div className="flex min-h-8 items-center justify-between gap-2 border-b pb-2">
        <h3 id={id} className="text-sm font-semibold">{title}</h3>
        {add}
      </div>
      {empty ? <p className="py-3 text-sm text-muted-foreground">{empty}</p> : <ItemGroup className="gap-0 has-data-[size=xs]:gap-0" aria-labelledby={id}>{children}</ItemGroup>}
    </section>
  );
}

function appointmentTime(appointment: ReportingAppointment, timeZone: string): string {
  if (!appointment.startAt) return formatDay(appointment.windowStart, timeZone) || "No time yet";
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(appointment.startAt));
}

/**
 * Who the Story is reporting on and when, one click from its Files: created,
 * edited and captured from without going anywhere else. The dialogs are the Story
 * Workspace's own (one Source, one Appointment record, whoever edits it).
 */
export function SourcesPanel({ context, data, capture, canCapture, refresh }: { context: StoryScreenContext; data: ReportingData; capture: (from?: Bound) => { note: () => void; record: () => void }; canCapture: boolean; refresh: () => Promise<unknown> }) {
  const workspace = useOptionalWorkspace();
  const sourceDialog = useDialogTarget<StorySource>("[data-reporting-add=source]");
  const appointmentDialog = useDialogTarget<StoryAppointment>("[data-reporting-add=appointment]");
  const caps = workspace?.caps;
  const writable = !context.readOnly && Boolean(workspace);
  const canAddSource = writable && Boolean(caps?.addSource);
  const canAddAppointment = writable && Boolean(caps?.addAppointment);
  const sourceRecord = (id: number) => workspace?.data.sources.find((source) => source.id === String(id)) ?? null;
  const appointmentRecord = (id: number) => workspace?.data.appointments.find((appointment) => appointment.id === String(id)) ?? null;
  const closeAnd = (close: () => void) => () => { close(); void refresh(); };
  return (
    <div className="flex min-w-0 flex-col gap-7 text-sm">
      <Section
        id="reporting-sources"
        title="Sources"
        add={canAddSource ? <Button type="button" size="sm" variant="ghost" className="-mr-2" data-reporting-add="source" onClick={(event) => sourceDialog.openWith(null, event.currentTarget)}><Plus data-icon="inline-start" aria-hidden="true" />Add source</Button> : null}
        empty={data.sources.length ? null : "No one yet. Add the people you're talking to."}
      >
        {data.sources.map((source) => {
          const record = sourceRecord(source.id);
          return (
            <Row
              key={source.id}
              title={source.label}
              name={source.label}
              details={<>
                {source.role ? <ItemDescription className="line-clamp-none text-xs">{source.role}</ItemDescription> : null}
                <GroundRulesEditor context={context} source={source} canEdit={data.capabilities.manage && !context.readOnly} refresh={refresh} />
              </>}
              capture={canCapture ? capture({ sourceId: source.id, label: source.label }) : undefined}
              onEdit={record && writable ? (element) => sourceDialog.openWith(record, element) : undefined}
              editLabel="Edit source"
              data-source-id={source.id}
            />
          );
        })}
      </Section>
      <Section
        id="reporting-appointments"
        title="Appointments"
        add={canAddAppointment ? <Button type="button" size="sm" variant="ghost" className="-mr-2" data-reporting-add="appointment" onClick={(event) => appointmentDialog.openWith(null, event.currentTarget)}><Plus data-icon="inline-start" aria-hidden="true" />Add appointment</Button> : null}
        empty={data.appointments.length ? null : "Nothing scheduled."}
      >
        {data.appointments.map((appointment) => {
          const record = appointmentRecord(appointment.id);
          const source = data.sources.find((entry) => entry.id === appointment.sourceId);
          const cancelled = appointment.status === "cancelled";
          return (
            <Row
              key={appointment.id}
              title={appointment.title}
              name={appointment.title}
              details={<ItemDescription className="line-clamp-none">{[cancelled ? "Cancelled" : "", appointmentTime(appointment, data.timeZone), source?.label].filter(Boolean).join(" · ")}</ItemDescription>}
              capture={canCapture && !cancelled && appointment.kind !== "photo" ? capture({ appointmentId: appointment.id, ...(source ? { sourceId: source.id } : {}), label: appointment.title }) : undefined}
              onEdit={record && writable ? (element) => appointmentDialog.openWith(record, element) : undefined}
              editLabel="Edit appointment"
              data-appointment-id={appointment.id}
            />
          );
        })}
      </Section>
      <LinkedPolls kind="story" id={Number(context.storyId)} headingClassName="border-b pb-2 text-sm font-semibold" />
      {workspace ? <>
        <SourceDialog key={`source-${sourceDialog.session}`} open={sourceDialog.open} source={sourceDialog.target} onClose={closeAnd(sourceDialog.close)} finalFocus={sourceDialog.finalFocus} />
        <AppointmentDialog key={`appointment-${appointmentDialog.session}`} open={appointmentDialog.open} appointment={appointmentDialog.target} onClose={closeAnd(appointmentDialog.close)} finalFocus={appointmentDialog.finalFocus} />
      </> : null}
    </div>
  );
}

/** Ground rules are recorded by a person, never inferred: a line of text under the name that is also the editor. */
function GroundRulesEditor({ context, source, canEdit, refresh }: { context: StoryScreenContext; source: ReportingSource; canEdit: boolean; refresh: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const touch = useAnyCoarsePointer();
  const [rule, setRule] = useState(source.groundRules);
  const [permission, setPermission] = useState(source.recordingPermission);
  const [note, setNote] = useState(source.groundRulesNote);
  const save = useMutation({
    mutationFn: () => saveGroundRules(context.api, source.id, { groundRules: rule, recordingPermission: permission, note }),
    onSuccess: async () => { setOpen(false); toast.success("Ground rules saved. Recordings already made keep what was agreed then."); await refresh(); },
    onError: (error: Error) => toast.error(error.message)
  });
  const label = source.groundRules === "unspecified" ? "Ground rules not set" : groundRuleLabel(source.groundRules);
  const tone = source.groundRules === "off-record" ? "font-medium text-destructive" : "text-muted-foreground";
  if (!canEdit) return <p className={cn("text-xs", tone)}>{label}</p>;
  const form = <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); save.mutate(); }}>
    <p className="text-sm font-medium">What did {source.label} agree to?</p>
    <Select items={GROUND_RULE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))} value={rule} onValueChange={(next) => { if (next) setRule(next as typeof rule); }}>
      <SelectTrigger aria-label="Ground rules" className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>{GROUND_RULE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
    </Select>
    <label className="flex items-center gap-2 text-sm any-pointer-coarse:min-h-11"><Checkbox checked={permission} onCheckedChange={(next) => setPermission(next === true)} />Recording permission confirmed</label>
    <Input value={note} maxLength={600} placeholder="Note (optional)" aria-label="Ground rules note" onChange={(event) => setNote(event.target.value)} />
    <p className="text-xs text-muted-foreground">Byline only carries this forward; it doesn't decide what it means. Off the record material can't be inserted as a quote.</p>
    <Button type="submit" size="sm" disabled={save.isPending}>{save.isPending ? <Spinner data-icon="inline-start" /> : null}Save ground rules</Button>
  </form>;
  const trigger = <button type="button" className={cn("touch-hit w-fit rounded-sm text-left text-xs underline decoration-border underline-offset-4 outline-none hover:text-foreground hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50", tone)} aria-label={`Ground rules for ${source.label}: ${groundRuleLabel(source.groundRules)}. Change`} />;
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) {
      setRule(source.groundRules);
      setPermission(source.recordingPermission);
      setNote(source.groundRulesNote);
    }
  };
  return touch ? <Drawer open={open} onOpenChange={changeOpen}>
    <DrawerTrigger render={trigger}>{label}</DrawerTrigger>
    <DrawerContent keyboardAware>
      <DrawerHeader><DrawerTitle>Edit ground rules</DrawerTitle><DrawerDescription>{source.label}</DrawerDescription></DrawerHeader>
      <div className="px-4 pb-2">{form}</div>
    </DrawerContent>
  </Drawer> : <Popover open={open} onOpenChange={changeOpen}>
    <PopoverTrigger render={trigger}>{label}</PopoverTrigger>
    <PopoverContent align="start" className="w-72">{form}</PopoverContent>
  </Popover>;
}

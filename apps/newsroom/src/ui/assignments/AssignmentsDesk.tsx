"use client";

import { AdminRoot } from "@byline/newsroom-ui/components/admin-root";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { PeopleAvatars } from "@byline/newsroom-ui/components/people-avatars";
import { StatusBadge } from "@byline/newsroom-ui/components/status-badge";
import { useElementWidth } from "@byline/newsroom-ui/lib/hooks";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle, DrawerTrigger } from "@byline/newsroom-ui/ui/drawer";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@byline/newsroom-ui/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@byline/newsroom-ui/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@byline/newsroom-ui/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@byline/newsroom-ui/ui/tabs";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { usePreferences } from "@payloadcms/ui";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Check, CircleCheck, Plus, Search, SlidersHorizontal, UserPlus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ASSIGNMENT_GROUPINGS,
  ASSIGNMENT_KINDS,
  ASSIGNMENT_VIEWS,
  awaitingAcknowledgment,
  EMPTY_FILTERS,
  GROUPING_LABELS,
  groupAssignments,
  isAssignmentView,
  isGrouping,
  isOverdue,
  KIND_LABELS,
  nextAction,
  selectAssignments,
  sharedActions,
  VIEW_LABELS,
  viewCounts,
  type Assignment,
  type AssignmentAction,
  type AssignmentActionResult,
  type AssignmentFilters,
  type AssignmentGrouping,
  type AssignmentKind,
  type AssignmentsPayload,
  type AssignmentView,
  type Clock
} from "../../assignments/model";
import { useBylineCreate } from "../shell/create";
import { ShellLink } from "../shell/navigation";
import { getJson, postJson } from "../story/api";
import { formatDay } from "../story/parts";
import { AssignmentSheet, StateBadge } from "./AssignmentSheet";

/**
 * Assignments (`/admin/assignments`, docs/newsroom-coordination.md): one list
 * of everything assigned in the newsroom, from the records that own it. The
 * address holds the view, filters, grouping and open item, so Back/Forward,
 * reloads and links land in the same place; the last view and grouping are
 * also remembered in Payload Preferences.
 */

export const ASSIGNMENTS_KEY = ["byline", "assignments"] as const;
export const ASSIGNMENTS_PREFERENCES_KEY = "byline:assignments:view:v1";
const ANY = "__any__";

type Address = AssignmentFilters & { view: AssignmentView; group: AssignmentGrouping; item: string | null };

function readAddress(fallback: { view: AssignmentView; group: AssignmentGrouping }): Address {
  const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const id = (key: string) => { const value = Number(params.get(key)); return Number.isSafeInteger(value) && value > 0 ? value : null; };
  const kind = params.get("kind");
  const view = params.get("view");
  const group = params.get("group");
  return {
    view: isAssignmentView(view) ? view : fallback.view,
    group: isGrouping(group) ? group : fallback.group,
    person: id("person"), project: id("project"), section: id("section"),
    kind: (ASSIGNMENT_KINDS as readonly string[]).includes(kind ?? "") ? (kind as AssignmentKind) : null,
    q: params.get("q") ?? "",
    item: params.get("item")
  };
}

function writeAddress(address: Address): string {
  const params = new URLSearchParams();
  params.set("view", address.view);
  if (address.group !== "due") params.set("group", address.group);
  for (const key of ["person", "project", "section", "kind"] as const) if (address[key] !== null) params.set(key, String(address[key]));
  if (address.q) params.set("q", address.q);
  if (address.item) params.set("item", address.item);
  return `?${params.toString()}`;
}

function useAddress(preferred: { view: AssignmentView; group: AssignmentGrouping } | null) {
  const [address, setAddress] = useState<Address | null>(null);
  useEffect(() => {
    if (!preferred) return;
    setAddress(readAddress(preferred));
    const pop = () => setAddress(readAddress(preferred));
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [preferred]);
  const update = useCallback((patch: Partial<Address>, replace = false) => {
    setAddress((current) => {
      if (!current) return current;
      const next = { ...current, ...patch };
      const query = writeAddress(next);
      if (window.location.search !== query) window.history[replace ? "replaceState" : "pushState"](null, "", `${window.location.pathname}${query}`);
      return next;
    });
  }, []);
  return [address, update] as const;
}

export function AssignmentsDesk({ api, admin }: { api: string; admin: string }) {
  // AdminRoot mounts its children a render late; the desk lives inside it.
  return <AdminRoot className="byline-assignments" toaster={false}><DeskBody api={api} admin={admin} /></AdminRoot>;
}

function DeskBody({ api, admin }: { api: string; admin: string }) {
  const { getPreference, setPreference } = usePreferences();
  const [preferred, setPreferred] = useState<{ view: AssignmentView; group: AssignmentGrouping } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.resolve(getPreference<unknown>(ASSIGNMENTS_PREFERENCES_KEY)).catch(() => null).then((stored) => {
      const value = (stored && typeof stored === "object" ? stored : {}) as { view?: unknown; group?: unknown };
      if (live) setPreferred({ view: isAssignmentView(value.view) ? value.view : "mine", group: isGrouping(value.group) ? value.group : "due" });
    });
    return () => { live = false; };
  }, [getPreference]);
  const [address, update] = useAddress(preferred);
  const remember = (patch: { view?: AssignmentView; group?: AssignmentGrouping }) => {
    if (!address) return;
    void Promise.resolve(setPreference(ASSIGNMENTS_PREFERENCES_KEY, { view: patch.view ?? address.view, group: patch.group ?? address.group })).catch(() => undefined);
  };

  const client = useQueryClient();
  const query = useQuery({ queryKey: ASSIGNMENTS_KEY, queryFn: () => getJson<AssignmentsPayload>(api, "/byline/assignments"), placeholderData: keepPreviousData, refetchOnWindowFocus: true });
  const data = query.data;
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterRef, filterWidth] = useElementWidth<HTMLDivElement>();
  const { openCreate } = useBylineCreate();

  useEffect(() => { if (address) setText(address.q); }, [address?.q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!address || text === address.q) return;
    const timer = setTimeout(() => update({ q: text.trim() }, true), 250);
    return () => clearTimeout(timer);
  }, [text, address, update]);
  // A selection belongs to one view: switching views or filters starts fresh.
  useEffect(() => setSelected(new Set()), [address?.view, address?.person, address?.kind, address?.project, address?.section]);

  const action = useMutation({
    mutationFn: (input: { action: AssignmentAction; ids: string[]; assigneeId?: number | null; reason?: string }) => postJson<{ results: AssignmentActionResult[] }>(api, "/byline/assignments/actions", input),
    onSuccess: ({ results }, input) => {
      const failed = results.filter((result) => !result.ok);
      const done = results.length - failed.length;
      if (done) toast.success(done === 1 ? "Assignment updated." : `${done} assignments updated.`);
      if (failed.length) toast.error(failed.length === 1 ? failed[0]!.error ?? "One assignment couldn't be changed." : `${failed.length} couldn't be changed: ${failed[0]!.error ?? "try again"}`);
      if (input.ids.length > 1) setSelected(new Set(failed.map((result) => result.id)));
      void client.invalidateQueries({ queryKey: ASSIGNMENTS_KEY });
      void client.invalidateQueries({ queryKey: ["byline", "home"] });
    },
    onError: (error) => toast.error((error as Error).message || "That didn't work. Try again.")
  });

  const clock: Clock = useMemo(() => ({ now: data ? new Date(data.generatedAt) : new Date(), timeZone: data?.timezone ?? "UTC" }), [data]);
  const viewerId = data?.viewer.id ?? 0;
  const filters: AssignmentFilters = address ? { person: address.person, kind: address.kind, project: address.project, section: address.section, q: address.q } : EMPTY_FILTERS;
  const rows = useMemo(() => (data && address ? selectAssignments(data.assignments, address.view, filters, viewerId, clock) : []), [data, address, viewerId, clock]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => (data ? viewCounts(data.assignments, filters, viewerId, clock) : null), [data, address, viewerId, clock]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = useMemo(() => (address ? groupAssignments(rows, address.group, clock) : []), [rows, address, clock]);
  const chosen = rows.filter((row) => selected.has(row.id));
  const can = sharedActions(chosen);
  const openItem = address?.item ? data?.assignments.find((row) => row.id === address.item) ?? null : null;

  if (query.isError && !data) return <div className="p-6"><InlineAlert title="Assignments aren't available" onAction={() => void query.refetch()} actionLabel="Try again">{(query.error as Error).message}</InlineAlert></div>;

  const people = [{ value: ANY, label: "Anyone" }, ...(data?.people ?? []).map((person) => ({ value: String(person.id), label: person.id === viewerId ? `${person.name} (you)` : person.name }))];
  const kinds = [{ value: ANY, label: "All types" }, ...ASSIGNMENT_KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))];
  const projects = [{ value: ANY, label: "All projects" }, ...(data?.projects ?? []).map((project) => ({ value: String(project.id), label: project.name }))];
  const sections = [{ value: ANY, label: "All sections" }, ...(data?.sections ?? []).map((section) => ({ value: String(section.id), label: section.name }))];
  const groupings = ASSIGNMENT_GROUPINGS.map((group) => ({ value: group, label: GROUPING_LABELS[group] }));
  const structured = address ? [address.person, address.kind, address.project, address.section].filter((value) => value !== null).length : 0;
  const filtered = structured > 0 || Boolean(address?.q);
  const compact = filterWidth > 0 && filterWidth < 760;
  const pick = (key: "person" | "project" | "section") => (value: unknown) => update({ [key]: !value || value === ANY ? null : Number(value) });
  const clearFilters = () => { setText(""); update({ person: null, kind: null, project: null, section: null, q: "" }); };

  const filterFields = (wide: boolean) => <>
    <Select items={people} value={address?.person !== null && address?.person !== undefined ? String(address.person) : ANY} onValueChange={pick("person")}><SelectTrigger aria-label="Person" className={wide ? "w-40" : "w-full"}><SelectValue /></SelectTrigger><SelectContent>{people.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select>
    <Select items={kinds} value={address?.kind ?? ANY} onValueChange={(value) => update({ kind: !value || value === ANY ? null : (value as AssignmentKind) })}><SelectTrigger aria-label="Type" className={wide ? "w-36" : "w-full"}><SelectValue /></SelectTrigger><SelectContent>{kinds.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select>
    <Select items={projects} value={address?.project !== null && address?.project !== undefined ? String(address.project) : ANY} onValueChange={pick("project")}><SelectTrigger aria-label="Project" className={wide ? "w-40" : "w-full"}><SelectValue /></SelectTrigger><SelectContent>{projects.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select>
    <Select items={sections} value={address?.section !== null && address?.section !== undefined ? String(address.section) : ANY} onValueChange={pick("section")}><SelectTrigger aria-label="Section" className={wide ? "w-36" : "w-full"}><SelectValue /></SelectTrigger><SelectContent>{sections.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select>
  </>;
  const groupSelect = (wide: boolean) => <Select items={groupings} value={address?.group ?? "due"} onValueChange={(value) => { if (isGrouping(value)) { update({ group: value }); remember({ group: value }); } }}><SelectTrigger aria-label="Group by" className={wide ? "w-40" : "w-full"}><span className="text-muted-foreground">Group:</span><SelectValue /></SelectTrigger><SelectContent>{groupings.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select>;

  const run = (input: { action: AssignmentAction; ids: string[]; assigneeId?: number | null; reason?: string }) => action.mutate(input);
  const toggle = (id: string, on: boolean) => setSelected((current) => { const next = new Set(current); if (on) next.add(id); else next.delete(id); return next; });
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));

  return (
    <div className="mx-auto grid w-full min-w-0 max-w-6xl grid-cols-[minmax(0,1fr)] gap-4 p-4 md:p-6" data-assignments-desk="">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">Assignments</h1>
          <p className="text-sm text-muted-foreground">Everything assigned in the newsroom, from stories and reporting to media, reviews and distribution.</p>
        </div>
        <Button type="button" onClick={() => openCreate("task", { storyId: null })}><Plus data-icon="inline-start" />New task</Button>
      </header>

      {data?.errors.length ? <InlineAlert title="Some work couldn't be loaded">Missing: {data.errors.join(", ")}. The rest of the list is current.</InlineAlert> : null}

      <Tabs className="min-w-0" value={address?.view ?? "mine"} onValueChange={(value) => { if (isAssignmentView(value)) { update({ view: value }); remember({ view: value }); } }}>
        <div className="overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsList className="w-max min-w-full justify-start" aria-label="Assignment views">
            {ASSIGNMENT_VIEWS.map((view) => <TabsTrigger key={view} value={view} data-assignment-view={view}>{VIEW_LABELS[view].label}{counts ? <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">{counts[view]}</span> : null}</TabsTrigger>)}
          </TabsList>
        </div>
      </Tabs>

      <div ref={filterRef} className="flex items-center gap-2" role="search" aria-label="Filter assignments">
        <InputGroup className="min-w-0 flex-1 sm:max-w-xs">
          <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
          <InputGroupInput type="search" value={text} placeholder="Search assignments…" aria-label="Search assignments" onChange={(event) => setText(event.target.value)} />
          {text ? <InputGroupAddon align="inline-end"><InputGroupButton type="button" size="icon-xs" aria-label="Clear search" onClick={() => { setText(""); update({ q: "" }, true); }}><X /></InputGroupButton></InputGroupAddon> : null}
        </InputGroup>
        {compact ? <Drawer open={filterOpen} onOpenChange={setFilterOpen}>
          <DrawerTrigger render={<Button type="button" variant="outline" className="shrink-0" />}><SlidersHorizontal data-icon="inline-start" />Filters{structured ? <Badge variant="secondary" className="ml-1">{structured}</Badge> : null}</DrawerTrigger>
          <DrawerContent>
            <DrawerHeader><DrawerTitle>Filter assignments</DrawerTitle><DrawerDescription>Person, type, project, section and grouping.</DrawerDescription></DrawerHeader>
            <div className="px-4"><FieldGroup className="gap-3">
              <Field><FieldLabel>Show</FieldLabel><div className="grid gap-3">{filterFields(false)}</div></Field>
              <Field><FieldLabel>Group by</FieldLabel>{groupSelect(false)}</Field>
            </FieldGroup></div>
            <DrawerFooter className="flex-row">
              {structured ? <Button type="button" variant="ghost" className="flex-1" onClick={clearFilters}>Clear filters</Button> : null}
              <DrawerClose render={<Button type="button" className="flex-1" />}>Done</DrawerClose>
            </DrawerFooter>
          </DrawerContent>
        </Drawer> : <>
          {filterFields(true)}
          {groupSelect(true)}
          {filtered ? <Button type="button" variant="ghost" size="sm" onClick={clearFilters}><X data-icon="inline-start" />Clear</Button> : null}
        </>}
      </div>

      {chosen.length ? <BulkBar count={chosen.length} can={can} people={data?.people ?? []} pending={action.isPending} onClear={() => setSelected(new Set())} onRun={(input) => run({ ...input, ids: chosen.map((row) => row.id) })} /> : null}

      {!data || !address ? <div className="grid gap-2" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div> : !rows.length ? (
        <Empty className="border border-dashed py-10">
          <EmptyHeader><EmptyTitle>{filtered ? "Nothing matches." : VIEW_LABELS[address.view].empty}</EmptyTitle>{filtered ? <EmptyDescription>Try clearing a filter.</EmptyDescription> : address.view === "completed" ? <EmptyDescription>Completed work is listed for {data.completedDays} days.</EmptyDescription> : null}</EmptyHeader>
        </Empty>
      ) : (
        <div className={cn("grid gap-5", query.isPlaceholderData && "opacity-60 transition-opacity")}>
          <label className="flex w-max items-center gap-2 text-xs text-muted-foreground any-pointer-coarse:min-h-11">
            <Checkbox checked={allSelected} indeterminate={!allSelected && chosen.length > 0} onCheckedChange={(on) => setSelected(on === true ? new Set(rows.map((row) => row.id)) : new Set())} aria-label="Select every assignment in this view" />
            {rows.length} {rows.length === 1 ? "assignment" : "assignments"}
          </label>
          {groups.map((group) => (
            <section key={group.key} aria-label={group.label} className="grid gap-1.5">
              {address.group !== "none" ? <h2 className="flex items-baseline gap-2 text-sm font-semibold">{group.label}<span className="text-xs font-normal tabular-nums text-muted-foreground">{group.items.length}</span></h2> : null}
              <ul className="divide-y rounded-lg border bg-card" role="list">
                {group.items.map((row) => <AssignmentRow key={`${group.key}:${row.id}`} row={row} admin={admin} clock={clock} viewerId={viewerId} selected={selected.has(row.id)} onSelect={(on) => toggle(row.id, on)} onOpen={() => update({ item: row.id })} onAcknowledge={() => run({ action: "acknowledge", ids: [row.id] })} pending={action.isPending} />)}
              </ul>
            </section>
          ))}
        </div>
      )}

      <AssignmentSheet item={openItem} loading={Boolean(address?.item) && !data} missing={Boolean(address?.item) && Boolean(data) && !openItem} admin={admin} clock={clock} viewerId={viewerId} people={data?.people ?? []} pending={action.isPending}
        onRun={(input) => openItem && run({ ...input, ids: [openItem.id] })} onClose={() => update({ item: null })} />
    </div>
  );
}

function AssignmentRow({ row, admin, clock, viewerId, selected, onSelect, onOpen, onAcknowledge, pending }: { row: Assignment; admin: string; clock: Clock; viewerId: number; selected: boolean; onSelect: (on: boolean) => void; onOpen: () => void; onAcknowledge: () => void; pending: boolean }) {
  const overdue = isOverdue(row, clock);
  const next = nextAction(row, viewerId, clock);
  const needsAck = awaitingAcknowledgment(row, viewerId);
  const context = [row.story && row.source !== "story" && row.source !== "review" && row.source !== "distribution" ? row.story.name : null, ...row.projects.map((project) => project.name), row.section?.name].filter(Boolean).join(" · ");
  return (
    <li className="flex items-start gap-3 px-3 py-2.5 sm:items-center" data-assignment={row.id} data-assignment-state={row.state}>
      <Checkbox className="mt-1 sm:mt-0" checked={selected} onCheckedChange={(on) => onSelect(on === true)} aria-label={`Select ${row.title}`} />
      <div className="grid min-w-0 flex-1 gap-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4">
        <div className="min-w-0">
          <button type="button" className="text-left text-sm font-medium [overflow-wrap:anywhere] hover:underline focus-visible:underline focus-visible:outline-none any-pointer-coarse:min-h-11" onClick={onOpen}>{row.title}</button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground/80">{row.typeLabel}</span>
            {context ? <span className="min-w-0 [overflow-wrap:anywhere]">{context}</span> : null}
            {row.blockedReason && row.state === "blocked" ? <span className="text-warning [overflow-wrap:anywhere]">Blocked: {row.blockedReason}</span> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs sm:justify-end">
          <StateBadge row={row} />
          {row.priority === "urgent" || row.priority === "high" ? <StatusBadge tone="attention">{row.priority === "urgent" ? "Urgent" : "High"}</StatusBadge> : null}
          {row.due ? <span className={cn("tabular-nums", overdue ? "font-medium text-destructive" : "text-muted-foreground")}>{overdue ? "Overdue · " : ""}{formatDay(row.due, clock.timeZone)}</span> : row.unscheduled && row.state !== "done" ? <span className="text-muted-foreground">Not scheduled</span> : null}
          <span className="flex items-center gap-1.5">
            <PeopleAvatars people={row.assignees} />
            <span className={cn("max-w-40 truncate", row.assignees.length ? "text-muted-foreground" : "font-medium text-warning")}>{row.assignees.length ? row.assignees.map((person) => person.name).join(", ") : "Unassigned"}</span>
          </span>
          {needsAck ? <Button type="button" size="xs" variant="outline" disabled={pending} onClick={onAcknowledge}><Check data-icon="inline-start" />Acknowledge</Button>
            : next ? <ShellLink href={`${admin}${row.path}`} className="text-xs font-medium text-primary underline-offset-4 hover:underline any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center">{next}</ShellLink> : null}
        </div>
      </div>
    </li>
  );
}

type BulkInput = { action: AssignmentAction; assigneeId?: number | null; reason?: string };

function BulkBar({ count, can, people, pending, onClear, onRun }: { count: number; can: ReturnType<typeof sharedActions>; people: AssignmentsPayload["people"]; pending: boolean; onClear: () => void; onRun: (input: BulkInput) => void }) {
  const [reason, setReason] = useState("");
  const [blockOpen, setBlockOpen] = useState(false);
  const assignees = [{ value: "none", label: "No one" }, ...people.map((person) => ({ value: String(person.id), label: person.name }))];
  return (
    <div role="toolbar" aria-label="Selected assignments" className="sticky top-12 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-background/95 p-2 shadow-sm backdrop-blur">
      <span className="px-1 text-sm font-medium tabular-nums">{count} selected</span>
      {can.complete ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => onRun({ action: "complete" })}><CircleCheck data-icon="inline-start" />Mark done</Button> : null}
      {can.acknowledge ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => onRun({ action: "acknowledge" })}><Check data-icon="inline-start" />Acknowledge</Button> : null}
      {can.assign ? <Select items={assignees} value={null} onValueChange={(value) => { if (value) onRun({ action: "assign", assigneeId: value === "none" ? null : Number(value) }); }}>
        <SelectTrigger size="sm" aria-label="Assign selected to" disabled={pending}><UserPlus aria-hidden="true" />Assign to…</SelectTrigger>
        <SelectContent>{assignees.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
      </Select> : null}
      {can.block ? <Popover open={blockOpen} onOpenChange={setBlockOpen}>
        <PopoverTrigger render={<Button type="button" size="sm" variant="outline" disabled={pending} />}><Ban data-icon="inline-start" />Mark blocked</PopoverTrigger>
        <PopoverContent className="grid w-72 gap-2">
          <FieldLabel htmlFor="bulk-blocked-reason">What is it waiting on?</FieldLabel>
          <Textarea id="bulk-blocked-reason" value={reason} maxLength={280} onChange={(event) => setReason(event.target.value)} placeholder="The athletic director's reply" />
          <Button type="button" size="sm" disabled={!reason.trim() || pending} onClick={() => { onRun({ action: "block", reason }); setBlockOpen(false); setReason(""); }}>Mark blocked</Button>
        </PopoverContent>
      </Popover> : null}
      {!can.complete && !can.acknowledge && !can.assign && !can.block ? <span className="text-xs text-muted-foreground">These can only be changed where they live.</span> : null}
      <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={onClear}><X data-icon="inline-start" />Clear</Button>
    </div>
  );
}

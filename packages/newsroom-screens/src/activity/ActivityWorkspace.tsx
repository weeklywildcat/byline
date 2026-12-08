import { useDeferredValue, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { SlidersHorizontal, X } from "lucide-react";
import { DateButton } from "@byline/newsroom-ui/components/date-fields";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { useElementWidth } from "@byline/newsroom-ui/lib/hooks";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@byline/newsroom-ui/ui/combobox";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle, DrawerTrigger } from "@byline/newsroom-ui/ui/drawer";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@byline/newsroom-ui/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@byline/newsroom-ui/ui/toggle-group";
import { ActivityList, ActivitySkeleton } from "./ActivityList";
import { activityKeys, type ActivityFetchers } from "./activity-api";
import { activityQuery, EMPTY_ACTIVITY_FILTERS, isActivityCategory, type ActivityFilters } from "./activity-model";

/**
 * The Activity workspace (docs/newsroom-activity.md#activity-workspace): what
 * happened in the newsroom, newest first, grouped by day, filtered by person,
 * kind of work, story, Project, dates and My work. Controlled: the host keeps
 * the filters in the address so links and Back land on the same view.
 */

const ANY = "__any__";
const PAGE = 30;
const SCOPE_ITEM_CLASS = "aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90 aria-pressed:hover:text-primary-foreground";

type Option = { value: string; label: string };

export function activeFilterCount(filters: ActivityFilters): number {
  return (["person", "category", "story", "project", "from", "to"] as const).filter((key) => filters[key] !== null && filters[key] !== "").length;
}

function StoryFilter({ fetchers, value, label, onChange, className }: { fetchers: ActivityFetchers; value: number | null; label: string | null; onChange: (id: number | null, label: string | null) => void; className?: string }) {
  const [input, setInput] = useState("");
  const query = useDeferredValue(input.trim());
  const search = useQuery({
    queryKey: ["byline", "activity", "story-search", query],
    queryFn: () => fetchers.searchStories!(query),
    enabled: Boolean(fetchers.searchStories) && query.length > 1,
    placeholderData: keepPreviousData
  });
  const items = useMemo(() => {
    const found = search.data?.stories.map((story) => ({ value: String(story.id), label: story.title || "Untitled story" })) ?? [];
    const current = value !== null ? [{ value: String(value), label: label ?? "Selected story" }] : [];
    return [...current, ...found.filter((item) => item.value !== String(value))];
  }, [search.data, value, label]);
  const selected = items.find((item) => item.value === String(value)) ?? null;
  if (!fetchers.searchStories) return null;
  return <Combobox items={items} value={selected} filter={null} inputValue={input} onInputValueChange={setInput}
    onValueChange={(next: Option | null) => onChange(next ? Number(next.value) : null, next?.label ?? null)}
    itemToStringLabel={(item: Option) => item.label} isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}>
    <ComboboxInput aria-label="Story" placeholder={selected ? selected.label : "Any story"} showClear={Boolean(selected)} className={className} />
    <ComboboxContent>
      <ComboboxEmpty>{query.length > 1 ? "No stories found." : "Type to find a story."}</ComboboxEmpty>
      <ComboboxList>{(item: Option) => <ComboboxItem key={item.value} value={item}><span className="truncate">{item.label}</span></ComboboxItem>}</ComboboxList>
    </ComboboxContent>
  </Combobox>;
}

export function ActivityWorkspace({ fetchers, filters, onFiltersChange, storyLabel, timezone, now = new Date() }: {
  fetchers: ActivityFetchers;
  filters: ActivityFilters;
  onFiltersChange: (next: ActivityFilters, storyLabel?: string | null) => void;
  /** The chosen story's title, when the host knows it. */
  storyLabel?: string | null;
  timezone: string;
  now?: Date;
}) {
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const compact = width > 0 && width < 760;
  const [filterOpen, setFilterOpen] = useState(false);
  const query = activityQuery(filters);
  const feed = useInfiniteQuery({
    queryKey: activityKeys.feed(query),
    queryFn: ({ pageParam }) => fetchers.getActivity(activityQuery(filters, pageParam, PAGE)),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false
  });
  const options = useQuery({ queryKey: activityKeys.filters, queryFn: () => fetchers.getFilters(), staleTime: 5 * 60_000 });
  const entries = useMemo(() => feed.data?.pages.flatMap((page) => page.items) ?? [], [feed.data]);
  const zone = feed.data?.pages[0]?.timezone ?? timezone;
  const knownStory = storyLabel ?? entries.find((entry) => entry.subject?.kind === "story" && entry.subject.id === filters.story)?.subject?.label ?? null;

  const update = (patch: Partial<ActivityFilters>, label?: string | null) => onFiltersChange({ ...filters, ...patch }, label);
  const people: Option[] = [{ value: ANY, label: "Anyone" }, ...(options.data?.people ?? []).map((person) => ({ value: String(person.id), label: person.name }))];
  const categories: Option[] = [{ value: ANY, label: "All kinds of work" }, ...(options.data?.categories ?? []).map((category) => ({ value: category.id, label: category.label }))];
  const projects: Option[] = [{ value: ANY, label: "Any project" }, ...(options.data?.projects ?? []).map((project) => ({ value: String(project.id), label: project.name }))];
  const id = (value: unknown) => (value && value !== ANY ? Number(value) : null);
  const count = activeFilterCount(filters);
  const clear = () => onFiltersChange({ ...EMPTY_ACTIVITY_FILTERS, scope: filters.scope }, null);

  const controls = (wide: boolean) => <>
    <Select items={people} value={filters.person !== null ? String(filters.person) : ANY} onValueChange={(value) => update({ person: id(value) })}>
      <SelectTrigger aria-label="Person" className={wide ? "w-40" : "w-full"}><SelectValue /></SelectTrigger>
      <SelectContent>{people.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
    <Select items={categories} value={filters.category ?? ANY} onValueChange={(value) => update({ category: isActivityCategory(value) ? value : null })}>
      <SelectTrigger aria-label="Kind of work" className={wide ? "w-48" : "w-full"}><SelectValue /></SelectTrigger>
      <SelectContent>{categories.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
    <Select items={projects} value={filters.project !== null ? String(filters.project) : ANY} onValueChange={(value) => update({ project: id(value) })}>
      <SelectTrigger aria-label="Project" className={wide ? "w-40" : "w-full"}><SelectValue /></SelectTrigger>
      <SelectContent>{projects.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
    <StoryFilter fetchers={fetchers} value={filters.story} label={knownStory} onChange={(story, label) => update({ story }, label)} className={wide ? "w-48" : "w-full"} />
    <div className={wide ? "flex items-center gap-1.5" : "grid grid-cols-2 gap-2"}>
      <DateButton aria-label="From" placeholder="From" value={filters.from ?? ""} onChange={(value) => update({ from: value || null })} className={wide ? "w-36 justify-start font-normal" : undefined} />
      <DateButton aria-label="To" placeholder="To" value={filters.to ?? ""} onChange={(value) => update({ to: value || null })} className={wide ? "w-36 justify-start font-normal" : undefined} />
    </div>
  </>;

  const scope = <ToggleGroup variant="outline" size="sm" spacing={0} aria-label="Show activity for" value={[filters.scope]} onValueChange={(next: unknown[]) => { const value = next[0]; if (value === "mine" || value === "newsroom") update({ scope: value }); }}>
    <ToggleGroupItem value="newsroom" className={SCOPE_ITEM_CLASS}>Newsroom</ToggleGroupItem>
    <ToggleGroupItem value="mine" className={SCOPE_ITEM_CLASS}>My work</ToggleGroupItem>
  </ToggleGroup>;

  const invalidRange = filters.from && filters.to && filters.to < filters.from;

  return <div ref={measure} className="flex min-w-0 flex-col gap-4" data-activity-workspace="">
    <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter activity">
      {scope}
      {compact ? <Drawer open={filterOpen} onOpenChange={setFilterOpen}>
        <DrawerTrigger render={<Button type="button" variant="outline" size="sm" className="shrink-0" />}><SlidersHorizontal data-icon="inline-start" />Filters{count ? <Badge variant="secondary" className="ml-1">{count}</Badge> : null}</DrawerTrigger>
        <DrawerContent>
          <DrawerHeader><DrawerTitle>Filter activity</DrawerTitle><DrawerDescription>Person, kind of work, project, story and dates.</DrawerDescription></DrawerHeader>
          <div className="px-4"><FieldGroup className="gap-3"><Field><FieldLabel>Show</FieldLabel><div className="grid gap-3">{controls(false)}</div></Field></FieldGroup></div>
          <DrawerFooter className="flex-row">
            {count ? <Button type="button" variant="ghost" className="flex-1" onClick={clear}>Clear filters</Button> : null}
            <DrawerClose render={<Button type="button" className="flex-1" />}>Done</DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer> : controls(true)}
      {count && !compact ? <Button type="button" variant="ghost" size="sm" onClick={clear}><X data-icon="inline-start" aria-hidden="true" />Clear</Button> : null}
    </div>

    {invalidRange ? <InlineAlert>The end date is before the start date.</InlineAlert> : null}
    <div aria-live="polite" className="sr-only">{feed.isFetching && !feed.isFetchingNextPage ? "Loading activity" : feed.data ? `${entries.length} entries shown` : ""}</div>

    {feed.isPending ? <ActivitySkeleton rows={8} />
      : feed.isError && !feed.data ? <InlineAlert title="Activity isn't available">Activity couldn't be loaded. <Button variant="link" size="xs" className="h-auto p-0 align-baseline" onClick={() => void feed.refetch()}>Try again</Button></InlineAlert>
        : entries.length ? <div className={feed.isPlaceholderData ? "opacity-60 transition-opacity" : undefined}>
          <ActivityList entries={entries} timezone={zone} now={now} byDay label="Activity" />
        </div>
          : <Empty className="border py-10"><EmptyHeader><EmptyTitle>No activity</EmptyTitle><EmptyDescription>{count || filters.scope === "mine" ? "Nothing matches these filters. Try a wider date range or clear a filter." : "Work in the newsroom will appear here as it happens."}</EmptyDescription></EmptyHeader></Empty>}

    {feed.hasNextPage ? <Button type="button" variant="outline" className="self-center" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>{feed.isFetchingNextPage ? "Loading…" : "Show older activity"}</Button>
      : entries.length && !feed.isPending ? <p className="text-center text-xs text-muted-foreground">That's everything{count ? " for these filters" : ""}.</p> : null}
    {feed.isFetchNextPageError ? <InlineAlert>Older activity couldn't be loaded. Try again.</InlineAlert> : null}
  </div>;
}

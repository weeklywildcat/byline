"use client";

import { AdminRoot } from "@byline/newsroom-ui/components/admin-root";
import { ActivityWorkspace } from "@byline/newsroom-screens/activity/ActivityWorkspace";
import { StaffProfileView } from "@byline/newsroom-screens/activity/StaffProfile";
import { EMPTY_ACTIVITY_FILTERS, isActivityCategory, activityQuery, type ActivityFilters } from "@byline/newsroom-screens/activity/activity-model";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createActivityFetchers } from "./activity-fetchers";

/**
 * Activity (`/admin/activity`) and staff profiles (`/admin/staff/<id>`),
 * docs/newsroom-activity.md. The address holds the filters, so Back, reloads
 * and shared links land on the same view.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function readActivityAddress(search: string): ActivityFilters {
  const params = new URLSearchParams(search);
  const id = (key: string) => { const value = Number(params.get(key)); return Number.isSafeInteger(value) && value > 0 ? value : null; };
  const day = (key: string) => { const value = params.get(key) ?? ""; return DAY.test(value) ? value : null; };
  const category = params.get("category");
  return {
    scope: params.get("scope") === "mine" ? "mine" : "newsroom",
    person: id("person"), story: id("story"), project: id("project"),
    category: isActivityCategory(category) ? category : null,
    from: day("from"), to: day("to")
  };
}

export function ActivityScreen({ api }: { api: string }) {
  const fetchers = useMemo(() => createActivityFetchers(api), [api]);
  const [filters, setFilters] = useState<ActivityFilters | null>(null);
  const [storyLabel, setStoryLabel] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setFilters(readActivityAddress(window.location.search));
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  const change = useCallback((next: ActivityFilters, label?: string | null) => {
    if (label !== undefined) setStoryLabel(label);
    setFilters(next);
    const query = activityQuery(next);
    if (window.location.search !== query) window.history.pushState(null, "", `${window.location.pathname}${query}`);
  }, []);
  return <AdminRoot className="byline-activity" toaster={false}>
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-[max(1rem,var(--byline-safe-left))] py-5 pr-[max(1rem,var(--byline-safe-right))] pb-[max(1.25rem,var(--byline-safe-bottom))]">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">Activity</h1>
        <p className="text-sm text-muted-foreground">What's happening across the newsroom: stories, reviews, reporting, photos, projects and data you can open.</p>
      </header>
      <ActivityWorkspace fetchers={fetchers} filters={filters ?? EMPTY_ACTIVITY_FILTERS} onFiltersChange={change} storyLabel={storyLabel} timezone={browserZone()} />
    </div>
  </AdminRoot>;
}

export function StaffScreen({ api, userId }: { api: string; userId: number }) {
  const fetchers = useMemo(() => createActivityFetchers(api), [api]);
  return <AdminRoot className="byline-staff" toaster={false}>
    <div className="@container/staff mx-auto flex w-full max-w-5xl flex-col gap-4 px-[max(1rem,var(--byline-safe-left))] py-5 pr-[max(1rem,var(--byline-safe-right))] pb-[max(1.25rem,var(--byline-safe-bottom))]">
      <StaffProfileView fetchers={fetchers} userId={userId} timezone={browserZone()} />
    </div>
  </AdminRoot>;
}

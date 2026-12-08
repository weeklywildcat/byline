import type { ActivityFilterOptions, ActivityPage, StaffProfile } from "./activity-model";

/** What a host supplies for activity screens. Every response is already access-checked by the server. */
export type ActivityFetchers = {
  /** `query` is `activityQuery(...)`: "" or "?scope=mine&cursor=…". */
  getActivity: (query: string) => Promise<ActivityPage>;
  getFilters: () => Promise<ActivityFilterOptions>;
  getStaff: (id: number) => Promise<StaffProfile>;
  /** Stories this reader can open, for the story filter. */
  searchStories?: (query: string) => Promise<{ stories: Array<{ id: number; title: string }> }>;
};

export const activityKeys = {
  all: ["byline", "activity"] as const,
  home: (scope: string) => ["byline", "activity", "home", scope] as const,
  feed: (query: string) => ["byline", "activity", "feed", query] as const,
  filters: ["byline", "activity", "filters"] as const,
  staff: (id: number) => ["byline", "activity", "staff", id] as const
};

import type { ActivityFetchers } from "@byline/newsroom-screens/activity/activity-api";
import type { ActivityFilterOptions, ActivityPage, StaffProfile } from "@byline/newsroom-screens/activity/activity-model";
import { createBylineRequest } from "../home/payload-fetchers";

/** The newsroom's activity endpoints (docs/newsroom-activity.md). Every response is already access-checked. */
export function createActivityFetchers(api: string): ActivityFetchers {
  const request = createBylineRequest(api);
  return {
    getActivity: (query) => request<ActivityPage>(`/activity${query}`),
    getFilters: () => request<ActivityFilterOptions>("/activity/filters"),
    getStaff: (id, year) => request<StaffProfile>(`/staff/${id}${year ? `?year=${encodeURIComponent(year)}` : ""}`),
    searchStories: (query) => request(`/home/search?query=${encodeURIComponent(query)}`)
  };
}

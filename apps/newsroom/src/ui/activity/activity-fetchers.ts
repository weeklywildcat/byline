import type { ActivityFetchers } from "@byline/newsroom-screens/activity/activity-api";
import type { ActivityFilterOptions, ActivityPage, StaffProfile } from "@byline/newsroom-screens/activity/activity-model";
import { createBylineRequest } from "../home/payload-fetchers";

/** The newsroom's activity endpoints (docs/newsroom-activity.md). Every response is already access-checked. */
export function createActivityFetchers(api: string): ActivityFetchers {
  const request = createBylineRequest(api);
  return {
    getActivity: (query) => request<ActivityPage>(`/activity${query}`),
    getFilters: () => request<ActivityFilterOptions>("/activity/filters"),
    getStaff: (id) => request<StaffProfile>(`/staff/${id}`),
    searchStories: (query) => request(`/home/search?query=${encodeURIComponent(query)}`)
  };
}

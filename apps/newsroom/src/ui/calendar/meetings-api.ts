"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { ActionItemInput, MeetingDetail, MeetingInput } from "../../meetings/model";
import { createBylineRequest } from "../home/payload-fetchers";

/** Meetings' client calls (`/api/byline/meetings/*`). */
export const meetingKey = (id: number) => ["byline", "meeting", id] as const;

export function meetingsApi(api: string) {
  const request = createBylineRequest(api);
  return {
    detail: (id: number) => request<MeetingDetail>(`/meetings/${id}`),
    create: (input: MeetingInput) => request<MeetingDetail>("/meetings", "POST", input),
    update: (id: number, input: MeetingInput) => request<MeetingDetail>(`/meetings/${id}`, "PATCH", input),
    remove: (id: number) => request<unknown>(`/meetings/${id}`, "DELETE"),
    decide: (id: number, text: string) => request<MeetingDetail>(`/meetings/${id}/decisions`, "POST", { text }),
    addItem: (id: number, input: ActionItemInput) => request<MeetingDetail>(`/meetings/${id}/action-items`, "POST", input),
    next: (id: number) => request<MeetingDetail>(`/meetings/${id}/next`, "POST", {})
  };
}

export type MeetingsApi = ReturnType<typeof meetingsApi>;

/** A meeting changed: its sheet, the Calendar feed, and (for action items) Assignments and Home. */
export async function invalidateMeeting(client: QueryClient, detail?: MeetingDetail) {
  if (detail) client.setQueryData(meetingKey(detail.id), detail);
  await Promise.all([
    client.invalidateQueries({ queryKey: ["byline", "meeting"] }),
    client.invalidateQueries({ queryKey: ["byline", "schedule"] }),
    client.invalidateQueries({ queryKey: ["byline", "assignments"] }),
    client.invalidateQueries({ queryKey: ["byline", "home"] })
  ]);
}

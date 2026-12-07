"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { ForwardPlanningPayload, PlannedEventDetail } from "../../forward-planning/model";
import { createBylineRequest } from "../home/payload-fetchers";

/** Forward planning's client calls (`/api/byline/forward-planning`, `/event-plans/*`, `/calendar-feed`). */
export const forwardPlanningKey = ["byline", "forward-planning"] as const;
export const eventPlanKey = (key: string) => ["byline", "event-plan", key] as const;
export const calendarFeedKey = ["byline", "calendar-feed"] as const;

export type FeedStatus = { active: boolean; createdAt: string | null; lastUsedAt: string | null };
export type NewFeed = FeedStatus & { path: string; url: string | null };

export type PlanSave = {
  eventId?: number;
  title?: string | null;
  startAt?: string | null;
  endAt?: string | null;
  allDay?: boolean;
  location?: string | null;
  decision?: string;
  leadId?: number | null;
  notes?: string | null;
  outputs?: Array<{ id?: string; kind: string; storyId: number | null; note: string | null }>;
  expectedUpdatedAt?: string | null;
};

export function forwardPlanningApi(api: string) {
  const request = createBylineRequest(api);
  return {
    list: (days?: number) => request<ForwardPlanningPayload>(`/forward-planning${days ? `?days=${days}` : ""}`),
    detail: (key: string) => request<PlannedEventDetail>(`/event-plans/${encodeURIComponent(key)}`),
    create: (input: PlanSave) => request<PlannedEventDetail>("/event-plans", "POST", input),
    update: (id: number, input: PlanSave) => request<PlannedEventDetail>(`/event-plans/${id}`, "PATCH", input),
    remove: (id: number) => request<{ deleted: number }>(`/event-plans/${id}`, "DELETE"),
    acknowledge: (id: number) => request<PlannedEventDetail>(`/event-plans/${id}/acknowledge-change`, "POST", {}),
    feed: () => request<FeedStatus>("/calendar-feed"),
    rotateFeed: () => request<NewFeed>("/calendar-feed", "POST", {}),
    revokeFeed: () => request<FeedStatus>("/calendar-feed", "DELETE")
  };
}

export type ForwardPlanningApi = ReturnType<typeof forwardPlanningApi>;

/** A plan changed: the panel, the open sheet and the calendar's feed all read it. */
export async function invalidatePlanning(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: forwardPlanningKey }),
    client.invalidateQueries({ queryKey: ["byline", "event-plan"] }),
    client.invalidateQueries({ queryKey: ["byline", "schedule"] })
  ]);
}

/** "Fri, Dec 11 · 7:00–9:30 PM" or "Fri, Dec 11 (all day)", in the newsroom timezone. */
export function formatWhen(startAt: string, endAt: string | null, allDay: boolean, timeZone: string, locale?: string): string {
  const day = new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", timeZone });
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone });
  const start = new Date(startAt);
  if (allDay) return `${day.format(start)} (all day)`;
  if (!endAt) return `${day.format(start)} · ${time.format(start)}`;
  const end = new Date(endAt);
  const sameDay = day.format(start) === day.format(end);
  return sameDay ? `${day.format(start)} · ${time.format(start)}–${time.format(end)}` : `${day.format(start)} ${time.format(start)} – ${day.format(end)} ${time.format(end)}`;
}

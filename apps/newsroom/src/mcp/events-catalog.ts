import { z } from "zod";
import type { LoggedAction } from "../activity/catalog";

/** Stable names and resource types. Only identifiers cross the webhook boundary. */
export const storyEvents = {
  "story-created": "A story was created.",
  "review-submitted": "A story was submitted for editorial review; successful routing is not confirmed.",
  "review-resubmitted": "A story was resubmitted for editorial review; successful routing is not confirmed.",
  "review-changes-requested": "Changes were requested on a story in review.",
  "review-approved": "A story's editorial review was approved.",
  "story-published": "A story went live.",
  "workflow-changed": "A story moved to another editorial stage.",
  "editor-changed": "A story's assigned editor changed.",
  "publication-scheduled": "A story's publication was scheduled.",
  "publication-rescheduled": "A story's scheduled publication changed.",
  "publication-cancelled": "A story's scheduled publication was cancelled.",
  "story-unpublished": "A story was unpublished."
} as const satisfies Partial<Record<LoggedAction, string>>;

export const projectEvents = {
  "project-created": "A newsroom project was created.",
  "milestone-reached": "A project milestone was completed.",
  "decision-recorded": "A project decision was recorded."
} as const satisfies Partial<Record<LoggedAction, string>>;

const projectNativeEvents = {
  "project-status-changed": "The status of a newsroom project changed.",
  "project-team-changed": "A newsroom project's lead or team changed."
} as const;
const taskEvents = {
  "task-created": "A story, project or newsroom task was created.",
  "task-assigned": "A task's assignees changed to a nonempty set.",
  "task-completed": "A task was completed.",
  "task-reopened": "A completed task was reopened.",
  "task-blocked": "A task became blocked.",
  "task-unblocked": "A task's blocker was cleared."
} as const;
const appointmentEvents = {
  "appointment-assigned": "A reporting appointment's assignees changed to a nonempty set.",
  "appointment-added": "A reporting appointment was added.",
  "appointment-updated": "A reporting appointment's timing changed.",
  "appointment-completed": "A reporting appointment was completed."
} as const;
const productionEvents = {
  "production-assigned": "A production assignment's assignees changed to a nonempty set.",
  "production-added": "A production assignment was added.",
  "production-changed": "A production assignment's status changed."
} as const;
const meetingEvents = {
  "meeting-created": "A newsroom meeting was created.",
  "meeting-rescheduled": "A newsroom meeting's start or end time changed.",
  "meeting-held": "A newsroom meeting was marked held.",
  "meeting-cancelled": "A newsroom meeting was cancelled.",
  "meeting-decision-recorded": "One or more decisions were appended to a newsroom meeting."
} as const;
const planEvents = {
  "coverage-plan-created": "A forward-planning coverage plan was created.",
  "coverage-decision-changed": "The decision to cover an event changed.",
  "coverage-lead-changed": "The lead responsible for a coverage plan changed.",
  "coverage-plan-rescheduled": "A private coverage plan's date or time changed.",
  "coverage-event-changed": "The published event linked to a coverage plan changed time or cancellation status."
} as const;

export const resourceIds = {
  story: "storyId", project: "projectId", task: "taskId", appointment: "appointmentId",
  production: "productionId", meeting: "meetingId", plan: "planId"
} as const;
export type EventResource = keyof typeof resourceIds;
export type EventName = keyof typeof storyEvents | keyof typeof projectEvents | keyof typeof projectNativeEvents | keyof typeof taskEvents |
  keyof typeof appointmentEvents | keyof typeof productionEvents | keyof typeof meetingEvents | keyof typeof planEvents;
type EventSpec = { resource: EventResource; description: string; assignments?: true };

function specs(resource: EventResource, events: Record<string, string>, assignments?: true) {
  return Object.fromEntries(Object.entries(events).map(([name, description]) => [name, { resource, description, assignments }]));
}
export const eventSpecs = {
  ...specs("story", storyEvents), ...specs("project", { ...projectEvents, ...projectNativeEvents }), ...specs("task", taskEvents, true),
  ...specs("appointment", appointmentEvents, true), ...specs("production", productionEvents, true),
  ...specs("meeting", meetingEvents), ...specs("plan", planEvents)
} as Record<EventName, EventSpec>;

export function isEventName(name: string): name is EventName { return Object.hasOwn(eventSpecs, name); }
export function isStoryEvent(name: string): name is keyof typeof storyEvents { return Object.hasOwn(storyEvents, name); }
export function isProjectEvent(name: string): name is keyof typeof projectEvents { return Object.hasOwn(projectEvents, name); }

const resourceId = z.number().int().positive().max(2_147_483_647);
const idProperty = { type: "integer", minimum: 1, maximum: 2_147_483_647 };
/** Parse using the advertised, per-event schema; reject unrelated filters. */
export function parseEventArguments(name: EventName, args: unknown) {
  const spec = eventSpecs[name];
  const field = resourceIds[spec.resource];
  const schema = z.strictObject({
    [field]: resourceId.optional(),
    ...(spec.assignments ? { assignedToMe: z.boolean().optional() } : {})
  });
  const parsed = schema.safeParse(args);
  return parsed.success ? { resourceId: ((parsed.data as Record<string, unknown>)[field] as number | undefined) ?? null, assignedToMe: parsed.data.assignedToMe === true } : null;
}

export function eventData(name: EventName, id: number) { return { [resourceIds[eventSpecs[name].resource]]: id }; }

export const eventCatalog = Object.entries(eventSpecs).map(([name, spec]) => {
  const field = resourceIds[spec.resource];
  return {
    name, description: spec.description + " Only records the connected account can currently access; omit " + field + " for all authorized records." +
      (spec.assignments ? " Set assignedToMe to limit to your work (for assignment events, only newly assigned work)." : ""),
    delivery: ["webhook"],
    inputSchema: { type: "object", properties: { [field]: idProperty, ...(spec.assignments ? { assignedToMe: { type: "boolean", description: "Only records assigned to the account at the change and still assigned when delivered; assignment events match newly added assignees." } } : {}) }, additionalProperties: false },
    payloadSchema: { type: "object", properties: { [field]: idProperty }, required: [field], additionalProperties: false }
  };
});

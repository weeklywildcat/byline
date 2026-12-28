"use client";

import type { LucideIcon } from "lucide-react";
import { QuickCreateRelation } from "./QuickCreateRelation";
import { relationIdOf, relationIdsOf, useStoryField } from "./form";
import { MultiPicker, SinglePicker, useOptions } from "./RelationPickers";
import type { StoryScreenContext } from "./StoryScreen";
import type { Id } from "./types";

/** The public byline and section live in Payload's Story form, including when edited from Plan. An `icon` draws the compact chip Write uses. */
export function StoryBylineField({ context, label = "Byline", icon }: { context: StoryScreenContext; label?: string; icon?: LucideIcon }) {
  const contributors = useStoryField<Id[]>("contributors");
  const people = useOptions(context.api, "people", "name");
  return <MultiPicker
    icon={icon}
    label={label}
    placeholder="Add contributors"
    options={people}
    value={relationIdsOf(contributors.value)}
    onChange={(ids) => contributors.setValue(ids)}
    disabled={context.readOnly}
    footer={!context.readOnly && (context.role === "editor" || context.role === "administrator")
      ? <QuickCreateRelation context={context} kind="guest" onCreated={(id) => contributors.setValue([...relationIdsOf(contributors.value), id])} />
      : null}
  />;
}

export function StorySectionField({ context, icon }: { context: StoryScreenContext; icon?: LucideIcon }) {
  const section = useStoryField<Id | null>("section");
  const sections = useOptions(context.api, "sections", "name");
  return <SinglePicker icon={icon} label="Section" placeholder="No section" options={sections} value={relationIdOf(section.value)} onChange={(id) => section.setValue(id)} disabled={context.readOnly} />;
}

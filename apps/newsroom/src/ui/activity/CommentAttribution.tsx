"use client";

import { Attribution } from "@byline/newsroom-ui/components/attribution";
import { useConfig } from "@payloadcms/ui";
import type { ApplicationIdentity } from "../../activity/attribution";

/** Who left a comment or note, and the connected app they used if any (docs/newsroom-activity.md#attribution). */
export function CommentAttribution({ author, via }: { author: { id: number; name: string; avatarUrl?: string | null } | null; via?: ApplicationIdentity | null }) {
  const { config } = useConfig();
  const actor = author && author.id > 0 ? { ...author, href: `${config.routes.admin}/staff/${author.id}` } : null;
  return <Attribution value={{ actor, origin: via ? "integration" : "direct", application: via ?? null }} className="align-middle" />;
}

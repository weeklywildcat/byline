import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { notFound } from "next/navigation";
import { redirectIfSignedOut } from "../auth/session";
import { ActivityScreen, StaffScreen } from "../ui/activity/ActivityScreen";

/** Activity (docs/newsroom-activity.md): every signed-in account; the read model decides what each sees. */
export function BylineActivity({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, locale, permissions, visibleEntities } = initPageResult;
  redirectIfSignedOut({ req, params, searchParams });
  return <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
    <ActivityScreen api={req.payload.config.routes.api} />
  </DefaultTemplate>;
}

/** A staff member's internal profile, `/staff/<account id>`. The endpoint decides what the reader may see. */
export function BylineStaff({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, locale, permissions, visibleEntities } = initPageResult;
  redirectIfSignedOut({ req, params, searchParams });
  const segments = (params as { segments?: string[] } | undefined)?.segments ?? [];
  const userId = Number(segments[segments.length - 1]);
  if (!Number.isSafeInteger(userId) || userId <= 0) notFound();
  return <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
    <StaffScreen api={req.payload.config.routes.api} userId={userId} />
  </DefaultTemplate>;
}

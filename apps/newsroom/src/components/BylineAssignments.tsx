import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { redirectIfSignedOut } from "../auth/session";
import { AssignmentsDesk } from "../ui/assignments/AssignmentsDesk";

/** Assignments (docs/newsroom-coordination.md): every signed-in account; the read model decides what each sees. */
export function BylineAssignments({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, locale, permissions, visibleEntities } = initPageResult;
  redirectIfSignedOut({ req, params, searchParams });
  return <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
    <AssignmentsDesk api={req.payload.config.routes.api} admin={req.payload.config.routes.admin} />
  </DefaultTemplate>;
}

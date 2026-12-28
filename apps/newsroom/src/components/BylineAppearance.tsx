import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { AccountPage } from "../ui/account/AccountTabs";
import { AppearanceSettings } from "../ui/appearance/AppearanceSettings";
import { linkedPerson } from "../ui/shell/account-server";
import { requestUser } from "../access/user";
import { redirectIfSignedOut } from "../auth/session";

export async function BylineAppearance({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, locale, permissions, visibleEntities } = initPageResult;
  redirectIfSignedOut({ req, params, searchParams });
  const account = requestUser(req);
  const person = account ? await linkedPerson(req.payload, req.user ?? undefined, account.linkedPerson) : null;
  return <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
    <AccountPage current="appearance" hasProfile={person?.exists ?? false}>
      <div className="grid gap-1"><h1 className="text-2xl font-semibold">Appearance</h1><p className="text-sm text-muted-foreground">How Byline looks for you, on every device you sign in to.</p></div>
      <AppearanceSettings />
    </AccountPage>
  </DefaultTemplate>;
}

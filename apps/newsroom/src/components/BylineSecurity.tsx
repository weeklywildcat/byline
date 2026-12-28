import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { AccountPage } from "../ui/account/AccountTabs";
import { linkedPerson } from "../ui/shell/account-server";
import { requestUser } from "../access/user";
import { redirectIfSignedOut } from "../auth/session";
import { PasskeySettings } from "../auth/PasskeySettings";
import { PASSKEY, passkeyConfig } from "../auth/modern-config";
import { isChromebook } from "../auth/chromebook";

export async function BylineSecurity({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, locale, permissions, visibleEntities } = initPageResult;
  redirectIfSignedOut({ req, params, searchParams });
  const chromebook = isChromebook(req.headers);
  const account = requestUser(req);
  const person = account ? await linkedPerson(req.payload, req.user ?? undefined, account.linkedPerson) : null;
  const base = account && !chromebook && passkeyConfig() ? req.payload.config.routes.api + PASSKEY : null;
  return <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
    <AccountPage current="security" hasProfile={person?.exists ?? false}>
      <div className="grid gap-1"><h1 className="text-2xl font-semibold">Account security</h1><p className="text-sm text-muted-foreground">Manage your Byline sign-in methods.</p></div>
      <PasskeySettings base={base} chromebook={chromebook} />
    </AccountPage>
  </DefaultTemplate>;
}

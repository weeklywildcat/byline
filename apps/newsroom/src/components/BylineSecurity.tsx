import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { AdminRoot } from "@byline/newsroom-ui/components/admin-root";
import { requestUser } from "../access/user";
import { redirectIfSignedOut } from "../auth/session";
import { PasskeySettings } from "../auth/PasskeySettings";
import { PASSKEY, passkeyConfig } from "../auth/modern-config";
import { isChromebook } from "../auth/chromebook";

export function BylineSecurity({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, locale, permissions, visibleEntities } = initPageResult;
  redirectIfSignedOut({ req, params, searchParams });
  const chromebook = isChromebook(req.headers);
  const base = requestUser(req) && !chromebook && passkeyConfig() ? req.payload.config.routes.api + PASSKEY : null;
  return <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
    <AdminRoot toaster={false}>
      <main className="mx-auto grid w-full max-w-3xl min-w-0 gap-4 px-4 py-6 md:px-8">
        <div className="grid gap-1"><h1 className="text-2xl font-semibold">Account security</h1><p className="text-sm text-muted-foreground">Manage your Byline sign-in methods.</p></div>
        <PasskeySettings base={base} chromebook={chromebook} />
      </main>
    </AdminRoot>
  </DefaultTemplate>;
}

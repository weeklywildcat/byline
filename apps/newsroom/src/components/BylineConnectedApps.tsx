import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { AdminRoot } from "@byline/newsroom-ui/components/admin-root";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@byline/newsroom-ui/ui/card";
import { requestUser } from "../access/user";
import { redirectIfSignedOut } from "../auth/session";
import { authorization, consentTicket, MCP_READ_WRITE, mcpConfig } from "../mcp/config";
import { connectedApps } from "../mcp/oauth";

export async function BylineConnectedApps({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, locale, permissions, visibleEntities } = initPageResult;
  redirectIfSignedOut({ req, params, searchParams });
  const user = requestUser(req);
  const config = mcpConfig();
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) if (typeof item === "string") query.append(key, item);
  }
  const auth = config && authorization(query, config);
  const write = auth?.scope === MCP_READ_WRITE;
  const client = auth && config?.clients.find((item) => item.id === auth.client_id);
  const grants = user && config ? await connectedApps(req.payload, Number(user.id)) : [];
  const ticket = auth && user ? consentTicket(auth, user.id, req.payload.secret) : null;
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <AdminRoot toaster={false}>
        <main className="mx-auto grid w-full max-w-3xl min-w-0 gap-4 px-4 py-6 md:px-8">
          <div className="grid gap-1"><h1 className="text-2xl font-semibold">Connected apps</h1><p className="text-sm text-muted-foreground">Manage external access to your Byline account.</p></div>
          {!user || !config ? <Card><CardContent className="py-4 text-sm text-muted-foreground">External connections are unavailable. Ask your newsroom administrator.</CardContent></Card> : <>
            {auth && ticket && client ? <Card>
              <CardHeader><CardTitle>Connect {client.name}?</CardTitle><CardDescription>This app will be able to read the newsroom planning information your account can access, including unpublished story titles, assignments and appointment timing. {write ? "It may also read and edit authorized article drafts and private story briefs, create pitches, change plans, assign work, and submit stories for editorial review. Changes can notify newsroom staff. It cannot publish, delete or read confidential reporting materials." : "It cannot change or publish stories, or read article bodies, sources, notes, resource links or transcripts."}</CardDescription></CardHeader>
              <CardContent className="grid gap-4">
                <p className="break-all text-sm text-muted-foreground">Return address: {auth.redirect_uri}</p>
                <form action="/mcp/authorize" method="post" className="flex flex-wrap gap-2">
                  {Object.entries(auth).map(([key, value]) => <input type="hidden" key={key} name={key} value={value} />)}
                  <input type="hidden" name="ticket" value={ticket} />
                  <Button type="submit" name="decision" value="approve">{write ? "Allow read and write access" : "Allow read access"}</Button>
                  <Button type="submit" name="decision" value="deny" variant="outline">Deny</Button>
                </form>
              </CardContent>
            </Card> : query.has("client_id") ? <Card><CardContent className="py-4 text-sm">This authorization request is invalid or the app is no longer registered.</CardContent></Card> : null}
            <Card>
              <CardHeader><CardTitle>Byline MCP</CardTitle><CardDescription>Connect a registered app using OAuth. Connections expire after 30 days and can be disconnected at any time.</CardDescription></CardHeader>
              <CardContent className="grid gap-4">
                <div className="grid gap-1 text-sm"><span className="font-medium">Server URL</span><code className="break-all text-muted-foreground">{config.resource}</code></div>
                {!grants.length ? <p className="text-sm text-muted-foreground">No active connections.</p> : <ul className="grid gap-3">
                  {grants.map((grant) => <li key={grant.id} className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                    <div className="grid min-w-0 gap-1">
                      <span className="font-medium">{config.clients.find((item) => item.id === grant.clientId)?.name ?? "Removed app"}</span>
                      <span className="text-sm text-muted-foreground">{grant.writeEnabled ? "Read and write" : "Read-only"} · Expires {grant.expiresAt.toISOString().slice(0, 10)} UTC</span>
                    </div>
                    <form action="/mcp/disconnect" method="post"><input type="hidden" name="id" value={grant.id} /><Button type="submit" variant="outline">Disconnect</Button></form>
                  </li>)}
                </ul>}
              </CardContent>
            </Card>
          </>}
        </main>
      </AdminRoot>
    </DefaultTemplate>
  );
}

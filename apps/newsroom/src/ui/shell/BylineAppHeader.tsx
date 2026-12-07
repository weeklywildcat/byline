import type { ServerProps } from "payload";
import { headers } from "next/headers";
import { isChromebook } from "../../auth/chromebook";
import { newsroomUser } from "../../access/user";
import { linkedPerson } from "./account-server";
import { BylineHeaderBar } from "./BylineHeaderBar";

export async function BylineAppHeader({ user, payload }: ServerProps) {
  const account = newsroomUser(user);
  if (!account) return null;
  const { routes, admin } = payload.config;
  const [person, requestHeaders] = await Promise.all([linkedPerson(payload, user, account.linkedPerson), headers()]);
  return <BylineHeaderBar chromebook={isChromebook(requestHeaders)} role={account.role} hasProfile={person.exists} loginHref={`${routes.admin}${admin.routes.login}`} />;
}

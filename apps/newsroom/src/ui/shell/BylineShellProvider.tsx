import { cookies } from "next/headers";
import type { ServerProps } from "payload";
import type { ReactNode } from "react";
import { InterfaceFontProvider } from "../appearance/InterfaceFont";
import { interfaceFontFor } from "../appearance/interface-font-server";
import { BylineShell } from "./BylineShell";
import { SIDEBAR_COOKIE } from "./shell-config";

/**
 * `admin.components.providers`: mounts the Byline shell above every admin
 * view. A server component only so the remembered sidebar state and the
 * account's font are known on the first paint.
 */
export async function BylineShellProvider({ children, payload, user }: { children?: ReactNode } & Partial<Pick<ServerProps, "payload" | "user">>) {
  const store = await cookies();
  return (
    <InterfaceFontProvider initial={await interfaceFontFor(payload, user)}>
      <BylineShell defaultOpen={store.get(SIDEBAR_COOKIE)?.value !== "false"}>{children}</BylineShell>
    </InterfaceFontProvider>
  );
}

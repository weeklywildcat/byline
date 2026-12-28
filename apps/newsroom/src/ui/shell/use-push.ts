"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { PushStatus } from "../../newsroom/push";
import { currentSubscription, disablePush, enablePush, pushRequest, pushSupport, type PushSupport } from "./push";

export type PushState = {
  support: PushSupport;
  status: PushStatus | null;
  /** This browser's subscription, when it is on. */
  endpoint: string | null;
  blocked: boolean;
  busy: boolean;
  /** The check with the newsroom didn't get through. */
  failed: boolean;
  retry: () => void;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  test: () => Promise<void>;
  remove: (id: number) => Promise<void>;
};

/** Push for the signed-in person on this browser. */
export function usePush(api: string, accountId: number | string | null): PushState {
  const [support, setSupport] = useState<PushSupport>("unsupported");
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (accountId === null) return;
    setFailed(false);
    setSupport(pushSupport());
    setBlocked("Notification" in window && Notification.permission === "denied");
    void (async () => {
      const [next, subscription] = await Promise.all([pushRequest(api, ""), currentSubscription()]);
      setStatus(next);
      // A subscription the account no longer lists was removed from another device, or is someone else's: drop it.
      if (subscription && !next.devices.some((device) => device.endpoint === subscription.endpoint)) {
        await disablePush(api);
        setEndpoint(null);
      } else setEndpoint(subscription?.endpoint ?? null);
    })().catch(() => setFailed(true));
  }, [api, accountId, attempt]);

  const run = useCallback(async (action: () => Promise<PushStatus | null | void>) => {
    setBusy(true);
    try {
      const next = await action();
      if (next) setStatus(next);
      setEndpoint((await currentSubscription())?.endpoint ?? null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That didn't work. Try again.");
    } finally {
      setBlocked("Notification" in window && Notification.permission === "denied");
      setBusy(false);
    }
  }, []);

  return {
    support, status, endpoint, blocked, busy, failed,
    retry: () => setAttempt((current) => current + 1),
    enable: () => run(async () => (status?.publicKey ? enablePush(api, status.publicKey) : null)),
    disable: () => run(() => disablePush(api)),
    test: () => run(async () => { await pushRequest(api, "/test", {}); toast.success("Test sent."); }),
    remove: (id) => run(() => pushRequest(api, "/unsubscribe", { id }))
  };
}

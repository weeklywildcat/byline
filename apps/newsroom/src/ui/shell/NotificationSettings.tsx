"use client";

import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { usePreferences } from "@payloadcms/ui";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  defaultNotificationPreferences, NOTIFICATION_KINDS, NOTIFICATION_LABELS, NOTIFICATION_PREFERENCES_KEY, resolveNotificationPreferences,
  type NotificationChannel, type NotificationKind, type NotificationPreferences
} from "../../domain/notifications";
import { useNewsroomTimeZone } from "./timezone";
import type { PushState } from "./use-push";

const CHANNELS: ReadonlyArray<{ key: NotificationChannel; label: string; spoken: string }> = [
  { key: "inApp", label: "Byline", spoken: "in Byline" },
  { key: "push", label: "Push", spoken: "by push" },
  { key: "email", label: "Email", spoken: "by email" }
];
const EDITOR_KINDS: ReadonlySet<NotificationKind> = new Set(["publishingFailures", "distributionApproval", "frontPageFailures", "reviewRouting"]);

/** This device's push switch and the others on the account. */
function Devices({ push }: { push: PushState }) {
  const { support, status, endpoint, busy, blocked, failed } = push;
  const timeZone = useNewsroomTimeZone();
  if (status && !status.configured) return <p className="text-xs text-muted-foreground">Push notifications aren't set up for this newsroom yet.</p>;
  if (!status && failed) {
    return (
      <div className="flex items-center gap-2 text-sm">
        <span className="mr-auto">Byline couldn't check push notifications.</span>
        <Button type="button" size="sm" variant="outline" onClick={push.retry}>Try again</Button>
      </div>
    );
  }
  const others = status?.devices.filter((device) => device.endpoint !== endpoint) ?? [];
  return (
    <div className="grid gap-2">
      {support === "install-first" ? (
        <p className="text-sm">To get push notifications on an iPhone or iPad, add Byline to your Home Screen (Share, then Add to Home Screen), open it from there and come back here.</p>
      ) : support === "unsupported" ? (
        <p className="text-sm text-muted-foreground">This browser can't receive push notifications.</p>
      ) : blocked ? (
        <p className="text-sm">Notifications are blocked for Byline. Allow them in your browser or device settings.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto text-sm font-medium">{endpoint ? "On for this device" : "Off for this device"}</span>
          {endpoint ? (
            <>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void push.test()}>Send a test</Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void push.disable()}>Turn off</Button>
            </>
          ) : (
            <Button type="button" size="sm" disabled={busy || !status} onClick={() => void push.enable()}>Turn on</Button>
          )}
        </div>
      )}
      {others.length ? (
        <ul className="grid gap-1" aria-label="Your other devices">
          {others.map((device) => (
            <li key={device.id} className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="mr-auto">{device.label} · added {new Date(device.addedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone })}</span>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void push.remove(device.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function NotificationSettings({ push, emailConfigured, editor }: { push: PushState; emailConfigured: boolean; editor: boolean }) {
  const { getPreference, setPreference } = usePreferences();
  // Null until the stored choices arrive, so a quick tap never saves defaults over them.
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);

  useEffect(() => {
    void getPreference<unknown>(NOTIFICATION_PREFERENCES_KEY).then(
      (stored) => setPreferences(resolveNotificationPreferences(stored)),
      () => toast.error("Your notification settings couldn't load.")
    );
  }, [getPreference]);

  const shown = preferences ?? defaultNotificationPreferences();
  const save = (next: NotificationPreferences) => {
    setPreferences(next);
    void setPreference(NOTIFICATION_PREFERENCES_KEY, next, true);
  };
  const off: Record<NotificationChannel, boolean> = { inApp: false, push: push.status?.configured === false, email: !emailConfigured };

  return (
    <div className="grid gap-4 px-4 py-3">
      <Devices push={push} />
      <label className="flex items-start gap-2.5 text-sm">
        <Checkbox checked={shown.quietHours} disabled={!preferences} onCheckedChange={(value) => preferences && save({ ...preferences, quietHours: value === true })} />
        <span>
          <span className="block font-medium">Quiet overnight</span>
          <span className="block text-xs text-muted-foreground">Pushes wait from 9 p.m. to 7 a.m., except the live desk and appointments about to start.</span>
        </span>
      </label>
      <div className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-3 gap-y-2.5 text-sm">
        <span />
        {CHANNELS.map((channel) => <span key={channel.key} className="text-center text-xs text-muted-foreground">{channel.label}</span>)}
        {NOTIFICATION_KINDS.filter((kind) => editor || !EDITOR_KINDS.has(kind)).map((kind) => (
          <div key={kind} className="contents">
            <div className="min-w-0">
              <div className="font-medium">{NOTIFICATION_LABELS[kind].label}</div>
              <div className="text-xs text-muted-foreground">{NOTIFICATION_LABELS[kind].description}</div>
            </div>
            {CHANNELS.map((channel) => (
              <Checkbox
                key={channel.key}
                checked={shown[channel.key][kind]}
                disabled={!preferences || off[channel.key]}
                onCheckedChange={(value) => preferences && save({ ...preferences, [channel.key]: { ...preferences[channel.key], [kind]: value === true } })}
                aria-label={`${NOTIFICATION_LABELS[kind].label}: ${channel.spoken}`}
              />
            ))}
          </div>
        ))}
      </div>
      {!emailConfigured ? <p className="text-xs text-muted-foreground">Email isn't set up for this newsroom yet.</p> : null}
    </div>
  );
}

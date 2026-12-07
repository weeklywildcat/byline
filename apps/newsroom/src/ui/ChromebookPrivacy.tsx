"use client";

import { Alert, AlertDescription, AlertTitle } from "@byline/newsroom-ui/ui/alert";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@byline/newsroom-ui/ui/popover";
import { TriangleAlert } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

const PERSONAL_KEY = "byline:chromebook-privacy:v1";
const PREFERENCE_EVENT = "byline:chromebook-privacy-changed";
const PERSONAL = "personal";

function readPersonal(): boolean {
  try {
    return window.localStorage.getItem(PERSONAL_KEY) === PERSONAL;
  } catch {
    // Managed browsers may block storage. The warning remains available.
    return false;
  }
}

function rememberPersonal(personal: boolean): boolean {
  try {
    if (personal) window.localStorage.setItem(PERSONAL_KEY, PERSONAL);
    else window.localStorage.removeItem(PERSONAL_KEY);
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(PREFERENCE_EVENT));
  return true;
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(PREFERENCE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(PREFERENCE_EVENT, onChange);
  };
}

function usePersonalChromebook() {
  // Read the browser-local preference only after hydration. Neither the
  // preference nor the acknowledgment is an account setting or auth grant.
  return useSyncExternalStore<boolean | null>(subscribe, readPersonal, () => null);
}

const monitoring = "If this is a school-issued or managed Chromebook, your school district may monitor your activity, including pages you visit, content you view, and information you enter in Byline.";
const sensitive = "Do not use a school-managed device for confidential sources, sensitive interviews, unpublished investigations, or other restricted newsroom material. Use a personal or newsroom-owned device instead.";

/** Only mounted for detected ChromeOS requests. Do not mount any sign-in UI
 * (including the Google SDK) until the reporter acknowledges or opts out. */
export function ChromebookLoginGate({ children }: { children: ReactNode }) {
  const personal = usePersonalChromebook();
  const [checked, setChecked] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [storageError, setStorageError] = useState<"save" | "reset" | null>(null);

  if (personal === null) return <p className="text-center text-sm text-muted-foreground" role="status">Checking device preference…</p>;

  if (personal || acknowledged) return <>
    {children}
    {personal && <Button className="mt-3 w-full whitespace-normal" type="button" variant="link" onClick={() => {
      setAcknowledged(false);
      setChecked(false);
      setStorageError(rememberPersonal(false) ? null : "reset");
    }}>Show Chromebook privacy warning again</Button>}
    {storageError && <p className="mt-2 text-center text-sm text-muted-foreground" role="status">{storageError === "save" ? "This browser could not save the preference. The warning may appear again." : "This browser could not reset the preference. Clear Byline’s site data to restore the warning."}</p>}
  </>;

  return <div className="grid gap-4">
    <Alert className="border-amber-200 bg-amber-50 text-amber-950">
      <TriangleAlert aria-hidden="true" className="text-amber-700" />
      <AlertTitle>School Chromebook privacy warning</AlertTitle>
      <AlertDescription className="text-amber-950">
        <p>It looks like you’re using a Chromebook. {monitoring}</p>
        <p>{sensitive}</p>
      </AlertDescription>
    </Alert>
    <label className="flex items-start gap-2 text-sm">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={setChecked} aria-labelledby="byline-chromebook-ack" />
      <span id="byline-chromebook-ack">I understand the privacy risks of using a school-managed device.</span>
    </label>
    <div className="grid gap-2">
      <Button type="button" size="lg" disabled={!checked} onClick={() => setAcknowledged(true)}>Acknowledge and continue</Button>
      <Button type="button" variant="outline" size="lg" className="h-auto min-h-9 whitespace-normal" onClick={() => {
        if (!rememberPersonal(true)) {
          // Respect the choice for this visit, even when persistent storage is denied.
          setStorageError("save");
          setAcknowledged(true);
        }
      }}>This is a personal Chromebook</Button>
      <p className="text-center text-xs text-muted-foreground">Personal Chromebook preferences are saved only in this browser profile.</p>
    </div>
  </div>;
}

/** Persistent, advisory reminder in the existing newsroom header. */
export function ChromebookPrivacyReminder() {
  const personal = usePersonalChromebook();
  if (personal !== false) return null;
  return <Popover>
    <PopoverTrigger render={<Button type="button" variant="ghost" size="icon" className="shrink-0 text-amber-700" aria-label="Chromebook privacy warning" title="Chromebook privacy warning" />}>
      <TriangleAlert aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent align="end">
      <PopoverHeader>
        <PopoverTitle>Chromebook privacy warning</PopoverTitle>
        <PopoverDescription>{monitoring}</PopoverDescription>
      </PopoverHeader>
      <p className="text-muted-foreground">{sensitive}</p>
    </PopoverContent>
  </Popover>;
}

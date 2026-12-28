"use client";

import { Button } from "@byline/newsroom-ui/ui/button";
import { Check } from "lucide-react";
import { relativeTime } from "../../domain/notifications";
import type { InboxItem } from "../../newsroom/notifications";
import { ShellLink } from "./navigation";

export type NotificationListProps = {
  waiting: readonly InboxItem[];
  updates: readonly InboxItem[];
  hasMore: boolean;
  onOpen: (item: InboxItem) => void;
  onRead: (item: InboxItem) => void;
  onAcknowledge: (item: InboxItem) => void;
  onMore: () => void;
};

const heading = "sticky top-0 z-[1] border-b bg-popover px-4 py-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase";

function Row({ item, onOpen, onRead, onAcknowledge }: { item: InboxItem } & Pick<NotificationListProps, "onOpen" | "onRead" | "onAcknowledge">) {
  const unread = !item.readAt;
  const count = item.ids.length;
  const body = (
    <>
      <span className="block text-xs text-muted-foreground">
        <span className="sr-only">{unread ? "Unread. " : "Read. "}</span>
        {item.kicker} · {relativeTime(item.createdAt)}{count > 1 ? ` · ${count} updates` : ""}
      </span>
      <span className={`mt-0.5 block text-sm text-pretty ${unread || item.waiting ? "font-medium" : "text-muted-foreground"}`}>{item.text}</span>
    </>
  );
  const link = "block rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
  return (
    <li className="flex items-start gap-2.5 border-b px-4 py-3 last:border-b-0" data-notification={item.kind}>
      <span aria-hidden="true" className={`mt-1 size-2 shrink-0 rounded-full ${unread ? "bg-primary" : "bg-transparent"}`} />
      <div className="min-w-0 flex-1">
        {item.href ? (
          <ShellLink href={item.href} className={link} onClick={() => onOpen(item)}>{body}</ShellLink>
        ) : (
          <button type="button" className={`${link} w-full text-left`} onClick={() => onRead(item)}>{body}</button>
        )}
        {item.items.length ? (
          <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
            {item.items.slice(0, 5).map((entry, index) => <li key={index}>{entry.title} · {entry.when}</li>)}
            {item.items.length > 5 ? <li>and {item.items.length - 5} more</li> : null}
          </ul>
        ) : null}
        {item.waiting ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {item.href ? <Button size="sm" nativeButton={false} render={<ShellLink href={item.href} />} onClick={() => onOpen(item)}>{item.action}</Button> : null}
            {item.acknowledge ? <Button type="button" size="sm" variant="outline" onClick={() => onAcknowledge(item)}>Got it</Button> : null}
          </div>
        ) : null}
        {item.done ? <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><Check aria-hidden="true" className="size-3.5" />Done</p> : null}
      </div>
    </li>
  );
}

/** What still needs the person, then everything else. */
export function NotificationList({ waiting, updates, hasMore, onOpen, onRead, onAcknowledge, onMore }: NotificationListProps) {
  if (!waiting.length && !updates.length) return <p className="px-4 py-8 text-center text-sm text-muted-foreground">You're all caught up.</p>;
  const rows = (items: readonly InboxItem[]) => items.map((item) => <Row key={item.id} item={item} onOpen={onOpen} onRead={onRead} onAcknowledge={onAcknowledge} />);
  return (
    <>
      {waiting.length ? (
        <section aria-labelledby="notifications-waiting">
          <h3 id="notifications-waiting" className={heading}>Waiting on you · {waiting.length}</h3>
          <ul>{rows(waiting)}</ul>
        </section>
      ) : null}
      {updates.length ? (
        <section aria-labelledby="notifications-updates">
          <h3 id="notifications-updates" className={heading}>{waiting.length ? "Updates" : "Recent"}</h3>
          <ul>{rows(updates)}</ul>
        </section>
      ) : null}
      {hasMore ? <div className="p-2 text-center"><Button type="button" variant="ghost" size="sm" onClick={onMore}>Show more</Button></div> : null}
    </>
  );
}

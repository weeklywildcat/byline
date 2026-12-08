import { Card, CardContent, CardHeader, CardTitle } from "@byline/newsroom-ui/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@byline/newsroom-ui/ui/empty";
import { ActivityList } from "../activity/ActivityList";
import { SectionFailed } from "./parts";
import { useWorkspace } from "./workspace-context";

export function ActivitySection() {
  const { data, timezone, now, reload, sectionError, caps } = useWorkspace();
  // The audit trail names other people's work; a participant never receives it.
  if (caps.role === "participant") return null;
  const failed = sectionError("activity");
  const items = data.activity.slice(0, 8);
  return <Card size="sm" role="region" aria-labelledby="ws-activity-title" id="ws-activity" className="order-4 lg:order-none">
    <CardHeader><CardTitle id="ws-activity-title" role="heading" aria-level={2}>Recent Activity</CardTitle></CardHeader>
    <CardContent>
      {failed ? <SectionFailed what="recent activity" onRetry={() => void reload()} /> : items.length
        ? <ActivityList entries={items} timezone={timezone} now={now} here={{ kind: "story", id: data.story.id }} label="Recent activity" />
        : <Empty className="py-5"><EmptyHeader><EmptyTitle>No recent activity.</EmptyTitle></EmptyHeader></Empty>}
    </CardContent>
  </Card>;
}

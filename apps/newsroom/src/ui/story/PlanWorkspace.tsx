"use client";

import { Button } from "@byline/newsroom-ui/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@byline/newsroom-ui/ui/card";
import { StoryBrief, useOpenWorkCount } from "@byline/newsroom-screens/story-context/StoryPlan";
import { StoryTodo } from "@byline/newsroom-screens/story-context/StoryTodo";
import { useOptionalWorkspace, WorkspaceGate, WorkspaceStaleNotice } from "@byline/newsroom-screens/workspace/StoryWorkspace";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveCoverage } from "../live/LiveCoverageProvider";
import { SavedQuotes } from "../reporting/SavedQuotes";
import { ReportingTab } from "../reporting/ReportingTab";
import { StoryBylineField, StorySectionField } from "./StoryAssignmentFields";
import { StoryComments, useOpenCommentCount } from "./StoryComments";
import type { StoryScreenContext } from "./StoryScreen";
import { PLAN_SECTIONS, type PlanSection, type StoryLocation, type StoryPlace } from "./story-view";

const SECTION_TITLES: Record<PlanSection, string> = { brief: "Brief", activity: "Comments", todo: "To-do", reporting: "Files" };
/** What a reader does to move on from where a link put them. */
const TAKING_OVER = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
export const planSectionId = (section: PlanSection) => `plan-${section}`;

/**
 * Plan (docs/story-screen.md#plan): the working space for preparing,
 * researching and coordinating the Story. Four parts, each its own Card:
 *
 * - **Brief**: what the story is, who has it and by when;
 * - **Comments**: the team's questions, beside everything else on a wide
 *   screen and right after the brief on a narrow one, never at the end;
 * - **To-do**: one list of everything still needed;
 * - **Files**: one folder to drop anything into.
 *
 * Narrow screens get sticky jump links; a wide one shows it all at once.
 * Plan never changes the article or the Story's stage.
 */
export function PlanWorkspace({ context, location, go }: { context: StoryScreenContext; location: StoryLocation; go: (place: StoryPlace) => void }) {
  const live = useLiveCoverage();
  const active = useSectionInView();
  const comments = useOpenCommentCount(context);
  const jump = (section: PlanSection) => {
    const target = document.getElementById(planSectionId(section));
    if (!target) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    // The heading takes focus so a keyboard or screen reader user continues from the section.
    target.querySelector<HTMLElement>("[data-plan-heading]")?.focus({ preventScroll: true });
  };
  // A link that names a section (a comment notification, `?section=`) lands on
  // it once, and stays there while the sections above it finish loading, until
  // the reader does anything themselves.
  const landed = useRef(false);
  const frame = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const target = location.section && location.section !== "brief" ? document.getElementById(planSectionId(location.section)) : null;
    if (landed.current || !target || !frame.current) return;
    const land = () => { landed.current = true; target.scrollIntoView({ behavior: "auto", block: "start" }); };
    const watch = new ResizeObserver(land);
    watch.observe(frame.current);
    const stop = () => { watch.disconnect(); window.clearTimeout(timer); for (const type of TAKING_OVER) window.removeEventListener(type, stop, true); };
    const timer = window.setTimeout(stop, 5_000);
    for (const type of TAKING_OVER) window.addEventListener(type, stop, { capture: true, passive: true });
    target.querySelector<HTMLElement>("[data-plan-heading]")?.focus({ preventScroll: true });
    return stop;
  }, [location.section]);

  return (
    <div ref={frame} className="@container/plan mx-auto w-full max-w-[1440px] px-4 md:px-8" data-plan-workspace="">
      <nav aria-label="Plan sections" className="sticky top-12 z-10 -mx-4 -mt-2 mb-4 overflow-x-auto overscroll-x-contain border-b border-border/70 bg-background/95 px-4 py-1.5 backdrop-blur-sm [scrollbar-width:none] supports-[backdrop-filter]:bg-background/80 md:-mx-8 md:px-8 @min-[780px]/plan:hidden [&::-webkit-scrollbar]:hidden" data-plan-jump="">
        <div className="flex w-max min-w-full items-center gap-1 text-sm">
          {PLAN_SECTIONS.map((section) => {
            const current = section === active;
            return (
              <Button key={section} type="button" variant={current ? "secondary" : "ghost"} size="sm" className={cn("h-9 shrink-0 px-2.5", current ? "text-foreground" : "text-muted-foreground")} aria-current={current ? "true" : undefined} onClick={() => jump(section)} data-plan-jump-target={section}>
                {SECTION_TITLES[section]}{section === "todo" ? <TodoCount /> : section === "activity" ? <Count value={comments} /> : null}
              </Button>
            );
          })}
        </div>
      </nav>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 sm:gap-6 @min-[780px]/plan:grid-cols-[minmax(0,1fr)_18rem] @min-[900px]/plan:grid-cols-[minmax(0,1fr)_20rem] @min-[780px]/plan:grid-rows-[auto_auto_1fr]">
        <PlanSectionFrame section="brief">
          <WorkspaceGate>
            <WorkspaceStaleNotice />
            <StoryBrief
              writersControl={context.readOnly ? undefined : <StoryBylineField context={context} label="Reporters" />}
              sectionControl={context.readOnly ? undefined : <StorySectionField context={context} />}
            />
          </WorkspaceGate>
        </PlanSectionFrame>

        <PlanSectionFrame
          section="activity"
          count={<Count value={comments} />}
          actions={<Button type="button" size="sm" variant="ghost" className="-mr-2 text-muted-foreground" onClick={() => go({ mode: "history" })}>View history</Button>}
          className="@min-[780px]/plan:sticky @min-[780px]/plan:top-16 @min-[780px]/plan:col-start-2 @min-[780px]/plan:row-span-3 @min-[780px]/plan:row-start-1 @min-[780px]/plan:max-h-[calc(100dvh-5.5rem)] @min-[780px]/plan:overflow-y-auto @min-[780px]/plan:overscroll-contain @min-[780px]/plan:[--card-spacing:--spacing(4)]"
        >
          <StoryComments context={context} onWrite={() => go({ workspace: "write", panel: "comments" })} />
        </PlanSectionFrame>

        <PlanSectionFrame section="todo" count={<TodoCount />}>
          <WorkspaceGate><StoryTodo /></WorkspaceGate>
        </PlanSectionFrame>

        <PlanSectionFrame section="reporting">
          <ReportingTab
            context={context}
            capture={location.capture}
            appointmentId={location.appointment}
            fieldHref={live?.fieldHref}
            transcriptId={null}
            onTranscript={(transcript) => { if (transcript) go({ mode: "transcript", transcript, workspace: "plan", section: "reporting" }); }}
          />
          <SavedQuotes context={context} />
        </PlanSectionFrame>
      </div>
    </div>
  );
}

function PlanSectionFrame({ section, count, actions, className, children }: { section: PlanSection; count?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  const id = planSectionId(section);
  return (
    <Card id={id} role="region" aria-labelledby={`${id}-title`} className={cn("min-w-0 scroll-mt-28 gap-4 overflow-visible [--card-spacing:--spacing(4)] md:[--card-spacing:--spacing(5)] @min-[780px]/plan:scroll-mt-16", className)} data-plan-section={section}>
      <CardHeader className="items-center">
        <CardTitle className="flex items-center gap-1">
          <h2 id={`${id}-title`} tabIndex={-1} className="text-base font-semibold tracking-tight outline-none" data-plan-heading="">{SECTION_TITLES[section]}</h2>{count}
        </CardTitle>
        {actions ? <CardAction className="row-span-1 self-center">{actions}</CardAction> : null}
      </CardHeader>
      <CardContent className="@container/plan-card flex min-w-0 flex-col gap-5">{children}</CardContent>
    </Card>
  );
}

/** "To-do 3": the open count, once the workspace has loaded. */
function TodoCount() {
  return useOptionalWorkspace() ? <OpenTodoCount /> : null;
}

function OpenTodoCount() {
  return <Count value={useOpenWorkCount()} />;
}

function Count({ value }: { value: number }) {
  return value ? <span className="ml-1 rounded-full bg-muted px-1.5 text-xs font-normal tabular-nums text-foreground">{value}<span className="sr-only"> open</span></span> : null;
}

/**
 * Which Plan section the reader is in: the last one whose top has passed
 * just under the sticky jump links (the app header plus the links), or the
 * last section once the page cannot scroll any further.
 */
function useSectionInView(): PlanSection {
  const [active, setActive] = useState<PlanSection>("brief");
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      const line = 120;
      let current: PlanSection = PLAN_SECTIONS[0];
      for (const section of PLAN_SECTIONS) {
        const element = document.getElementById(planSectionId(section));
        if (element && element.getBoundingClientRect().top <= line) current = section;
      }
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      if (atEnd && window.scrollY > 0) current = PLAN_SECTIONS[PLAN_SECTIONS.length - 1];
      setActive(current);
    };
    const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); };
  }, []);
  return active;
}

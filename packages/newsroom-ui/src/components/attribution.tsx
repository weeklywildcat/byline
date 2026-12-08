import { useState, type FocusEvent } from "react";
import { CalendarClock, Cog, UserRound } from "lucide-react";
import { cn } from "../lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { APPLICATION_TONES, ApplicationIcon, type ApplicationIconName } from "./application-icons";
import { NewsroomLink } from "./newsroom-link";

/**
 * Who did something in the newsroom, and through what (docs/newsroom-activity.md#attribution).
 *
 * Like a co-authored commit: the person's avatar, and when they worked
 * through a connected app, the app's mark beside it. The app is never the
 * author and is never shown as a person. Hovering or focusing the person
 * names them (and their avatar opens their staff profile); hovering,
 * focusing or tapping the app says "Performed via ChatGPT".
 *
 * Unlike PeopleAvatars (bylines and assignees, pictures only), attribution
 * always shows someone: a picture, or initials when there is none.
 */

export type AttributedPerson = { id: number; name: string; avatarUrl?: string | null; href?: string | null; active?: boolean };
export type AttributedApplication = { id: string; name: string; icon: ApplicationIconName };
export type AttributionOrigin = "direct" | "integration" | "system" | "unknown";
export type AttributionValue = { actor: AttributedPerson | null; origin: AttributionOrigin; application: AttributedApplication | null; onBehalfOf?: AttributedPerson | null };

type Size = "sm" | "default";

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const first = words[0]!.match(/\p{L}|\p{N}/u)?.[0] ?? "";
  const last = words.length > 1 ? words[words.length - 1]!.match(/\p{L}|\p{N}/u)?.[0] ?? "" : "";
  return (first + last).toUpperCase() || "?";
}

const ring = "ring-2 ring-background";
const trigger = "touch-hit rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/** One staff member. A link to their staff profile when there is one; a picture or their initials. */
export function StaffAvatar({ person, size = "sm", className }: { person: AttributedPerson; size?: Size; className?: string }) {
  const disabled = person.active === false;
  const label = disabled ? `${person.name} (account disabled)` : person.name;
  const avatar = <Avatar size={size} className={cn(ring, disabled && "opacity-60 grayscale", className)}>
    {person.avatarUrl ? <AvatarImage src={person.avatarUrl} alt="" /> : null}
    <AvatarFallback className="font-medium">{initials(person.name)}</AvatarFallback>
  </Avatar>;
  const target = person.href
    ? <NewsroomLink href={person.href} aria-label={`${label}: staff profile`} className={cn(trigger, "inline-flex")} />
    : <span role="img" aria-label={label} tabIndex={0} className={cn(trigger, "inline-flex")} />;
  return <Tooltip>
    <TooltipTrigger data-attribution="person" render={target}>{avatar}</TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>;
}

/** Someone the record doesn't name: kept before Byline recorded who, or an account that's gone. */
function UnnamedAvatar({ size }: { size: Size }) {
  return <Tooltip>
    <TooltipTrigger data-attribution="person" render={<span role="img" aria-label="A staff member" tabIndex={0} className={cn(trigger, "inline-flex")} />}>
      <Avatar size={size} className={ring}><AvatarFallback><UserRound className="size-3.5" aria-hidden="true" /></AvatarFallback></Avatar>
    </TooltipTrigger>
    <TooltipContent>A staff member</TooltipContent>
  </Tooltip>;
}

/** Byline's own work: a scheduled publication, a background job. Says who arranged it, when someone did. */
function SystemAvatar({ size, onBehalfOf }: { size: Size; onBehalfOf?: AttributedPerson | null }) {
  const label = onBehalfOf ? `Byline, on a schedule ${onBehalfOf.name} set` : "Byline, automatically";
  const Icon = onBehalfOf ? CalendarClock : Cog;
  return <Tooltip>
    <TooltipTrigger data-attribution="system" render={<span role="img" aria-label={label} tabIndex={0} className={cn(trigger, "inline-flex")} />}>
      <Avatar size={size} className={ring}><AvatarFallback className="bg-primary text-primary-foreground"><Icon className="size-3.5" aria-hidden="true" /></AvatarFallback></Avatar>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>;
}

/**
 * The connected app a person worked through. A button, so it can be focused
 * and tapped: hover, keyboard focus and a tap all show what it means.
 */
export function ApplicationAvatar({ application, person, size = "sm" }: { application: AttributedApplication; person?: AttributedPerson | null; size?: Size }) {
  const [open, setOpen] = useState(false);
  const title = `Performed via ${application.name}`;
  const onFocus = (event: FocusEvent<HTMLButtonElement>) => {
    // Keyboard focus opens it; a mouse press is a click, which toggles it itself.
    let keyboard = true;
    try { keyboard = event.currentTarget.matches(":focus-visible"); } catch { /* older engines */ }
    if (keyboard) setOpen(true);
  };
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger
      openOnHover delay={120} closeDelay={80}
      data-attribution="application" data-application={application.icon}
      aria-label={title}
      onFocus={onFocus} onBlur={() => setOpen(false)}
      className={cn(trigger, "inline-flex cursor-default")}
    >
      <Avatar size={size} className={cn(ring, "after:hidden")}>
        <span className={cn("flex size-full items-center justify-center rounded-full", APPLICATION_TONES[application.icon])}>
          <ApplicationIcon icon={application.icon} className={size === "sm" ? "size-3.5" : "size-4.5"} />
        </span>
      </Avatar>
    </PopoverTrigger>
    <PopoverContent side="top" className="w-64" initialFocus={false} finalFocus={false}>
      <PopoverHeader>
        <PopoverTitle className="m-0 text-sm leading-5">{title}</PopoverTitle>
        <PopoverDescription>
          {person ? `${person.name} made this change through ${application.name}, connected to their Byline account.` : `Made through ${application.name}, a connected app.`}
        </PopoverDescription>
      </PopoverHeader>
    </PopoverContent>
  </Popover>;
}

/** The plain-language version, for accessible names and anywhere avatars don't fit. */
export function attributionLabel({ actor, origin, application, onBehalfOf }: AttributionValue): string {
  if (origin === "system") return onBehalfOf ? `Byline, on a schedule ${onBehalfOf.name} set` : "Byline";
  const who = actor?.name ?? "A staff member";
  return origin === "integration" && application ? `${who}, via ${application.name}` : who;
}

/** Person, plus the app they worked through. Overlapping, with the background ring between them. */
export function Attribution({ value, size = "sm", className }: { value: AttributionValue; size?: Size; className?: string }) {
  const { actor, origin, application, onBehalfOf } = value;
  const app = origin === "integration" && application ? application : null;
  return <span role="group" aria-label={attributionLabel(value)} data-slot="attribution" className={cn("inline-flex shrink-0 items-center -space-x-1.5", className)}>
    {origin === "system" ? <SystemAvatar size={size} onBehalfOf={onBehalfOf} /> : actor ? <StaffAvatar person={actor} size={size} /> : <UnnamedAvatar size={size} />}
    {app ? <ApplicationAvatar application={app} person={actor} size={size} /> : null}
  </span>;
}

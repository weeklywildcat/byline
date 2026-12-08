import { createContext, use, type ComponentProps, type MouseEvent } from "react";

const NavigateContext = createContext<((href: string) => void) | null>(null);

/** The host's client navigation (with its unsaved-work guard) for shared links. Absent: ordinary page loads. */
export const NewsroomNavigateProvider = NavigateContext;

const opensElsewhere = (event: MouseEvent<HTMLAnchorElement>) => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/** A link to a newsroom screen: the host's navigation for a plain click, an ordinary link otherwise (new tab, copy link). */
export function NewsroomLink({ href, onClick, ...props }: ComponentProps<"a"> & { href: string }) {
  const navigate = use(NavigateContext);
  return <a href={href} {...props} onClick={(event) => {
    onClick?.(event);
    if (!navigate || event.defaultPrevented || opensElsewhere(event) || props.target === "_blank") return;
    event.preventDefault();
    navigate(href);
  }} />;
}

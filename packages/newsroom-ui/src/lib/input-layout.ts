// ChromeOS laptops can report both fine and coarse pointers even when nobody
// uses the touchscreen. The host opts into last-input layout; other hosts keep
// their capability-based touch ergonomics.
type InputMode = "mouse" | "touch";
const ATTRIBUTE = "data-byline-input-mode";
const MARKER_ID = "byline-chromebook-input";
const listeners = new Set<() => void>();

export function touchLayoutOverride(): boolean | null {
  if (typeof document === "undefined") return null;
  const mode = document.documentElement.getAttribute(ATTRIBUTE);
  if (mode !== null) return mode === "touch";
  // The server-rendered marker also keeps the initial layout compact before
  // the client starts listening.
  return document.getElementById(MARKER_ID) ? false : null;
}

export function isTouchLayout(): boolean {
  return touchLayoutOverride() ?? (typeof window !== "undefined" && (window.matchMedia?.("(any-pointer: coarse)").matches ?? false));
}

export function subscribeTouchLayout(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Switching presentation can replace a Dialog with a Drawer (or a Popover
// with a Sheet). Never do so while a popup is open: preserve focus and drafts.
const POPUPS = ["dialog", "alert-dialog", "drawer", "sheet", "popover", "dropdown-menu", "context-menu", "select", "combobox"]
  .map(slot => `[data-slot="${slot}-content"]:is([data-open], [data-state="open"])`).join(", ");

export function trackInputLayout(): () => void {
  const root = document.documentElement;
  const activePointers = new Set<number>();
  let wanted: InputMode = "mouse";
  let frame: number | null = null;
  let observer: MutationObserver | null = null;

  const publish = (mode: InputMode) => {
    if (root.getAttribute(ATTRIBUTE) === mode) return;
    root.setAttribute(ATTRIBUTE, mode);
    listeners.forEach(listener => listener());
  };
  const stopWaiting = () => { observer?.disconnect(); observer = null; };
  const schedule = () => {
    if (frame !== null || activePointers.size) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      if (activePointers.size || root.getAttribute(ATTRIBUTE) === wanted) { stopWaiting(); return; }
      if (document.querySelector(POPUPS)) {
        // Observe only while a change is waiting for a popup to close.
        if (!observer) {
          observer = new MutationObserver(schedule);
          observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-open", "data-state"] });
        }
        return;
      }
      stopWaiting();
      publish(wanted);
    });
  };
  const down = (event: PointerEvent) => {
    activePointers.add(event.pointerId);
    if (event.pointerType === "touch" || event.pointerType === "pen") wanted = "touch";
    else if (event.pointerType === "mouse") wanted = "mouse";
  };
  const end = (event: PointerEvent) => {
    activePointers.delete(event.pointerId);
    // Let the pointerup/click (or the start of a scroll) finish before reflow.
    schedule();
  };
  const move = (event: PointerEvent) => {
    // Real mouse/trackpad movement, not a stationary pointer event produced by
    // a layout change, and not simulated mouse events following a touch.
    if (event.pointerType === "mouse" && event.buttons === 0 && (event.movementX || event.movementY) && !activePointers.size) {
      wanted = "mouse";
      if (root.getAttribute(ATTRIBUTE) !== wanted || observer) schedule();
    }
  };
  const wheel = () => {
    if (activePointers.size) return;
    wanted = "mouse";
    if (root.getAttribute(ATTRIBUTE) !== wanted || observer) schedule();
  };
  const blur = () => { activePointers.clear(); schedule(); };
  const options = { capture: true, passive: true };
  publish("mouse");
  window.addEventListener("pointerdown", down, options);
  window.addEventListener("pointerup", end, options);
  window.addEventListener("pointercancel", end, options);
  window.addEventListener("pointermove", move, options);
  window.addEventListener("wheel", wheel, options);
  window.addEventListener("blur", blur);
  return () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    stopWaiting();
    window.removeEventListener("pointerdown", down, true);
    window.removeEventListener("pointerup", end, true);
    window.removeEventListener("pointercancel", end, true);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("wheel", wheel, true);
    window.removeEventListener("blur", blur);
    root.removeAttribute(ATTRIBUTE);
    listeners.forEach(listener => listener());
  };
}

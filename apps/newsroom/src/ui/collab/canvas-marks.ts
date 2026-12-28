"use client";

import { clearHighlight, highlight, type StoryCanvas } from "@byline/editor/client";
import { mapRange, suggestionRanges, wordDiff } from "@byline/editor/passages";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { NoteAnchor } from "../../newsroom/story-notes";
import type { SuggestionView } from "../../writing/suggestions";

/**
 * Comments and suggestions marked on the article
 * (docs/collaborative-writing.md#comments). Nothing is added to the draft:
 * each keeps the passage and words it was made on, and where those are now is
 * worked out from the draft as it reads. Words that are gone have no place,
 * and the panel says so.
 */
export type Active = { kind: "suggestion" | "comment"; id: number } | null;
export type AnchoredNote = { id: number; anchor: NoteAnchor | null };
type Spot = { passage: string; start: number; end: number; change?: "removed" | "changed" };

export function noteSpot(canvas: Pick<StoryCanvas, "passages">, anchor: NoteAnchor, generation: string | null): Spot | null {
  if (anchor.generation !== generation) return null;
  const passage = canvas.passages().find((entry) => entry.id === anchor.passage);
  const at = passage && mapRange(anchor.before, passage.text, anchor, wordDiff);
  return at ? { passage: passage.id, start: at.start, end: at.end } : null;
}

export function suggestionSpots(canvas: Pick<StoryCanvas, "passages">, entry: Pick<SuggestionView, "generation" | "passages" | "after" | "base" | "proposed">, generation: string | null): Spot[] {
  if (entry.generation !== generation) return [];
  const passages = canvas.passages();
  if (!entry.passages.length) {
    const after = passages.find((passage) => passage.id === entry.after);
    const last = after?.text.match(/[^\s\uFFFC]+\s*$/)?.[0];
    return after && last ? [{ passage: after.id, start: after.text.length - last.length, end: after.text.length, change: "changed" }] : [];
  }
  return entry.passages.flatMap((id, index) => {
    const passage = passages.find((candidate) => candidate.id === id);
    return passage ? suggestionRanges(entry, index, passage.text).map((spot) => ({ passage: id, ...spot })) : [];
  });
}

const rangesOf = (canvas: StoryCanvas, spots: readonly Spot[]) => spots.map((spot) => canvas.range(spot.passage, spot.start, spot.end)).filter((range): range is Range => range !== null);

export type CanvasMarks = { reveal: (target: NonNullable<Active>) => boolean; placed: (target: NonNullable<Active>) => boolean };

/** Paints them, and says which was clicked. */
export function useCanvasMarks({ canvas, generation, suggestions, notes, active, onPick }: { canvas: StoryCanvas | null; generation: string | null; /** Others' suggestions to mark in the words (none where the copy already shows them). */ suggestions: readonly SuggestionView[]; notes: readonly AnchoredNote[]; active: Active; onPick: (target: NonNullable<Active>) => void }): CanvasMarks {
  const spotsOf = useCallback((target: NonNullable<Active>): Spot[] => {
    if (!canvas) return [];
    if (target.kind === "comment") {
      const anchor = notes.find((note) => note.id === target.id)?.anchor;
      const spot = anchor ? noteSpot(canvas, anchor, generation) : null;
      return spot ? [spot] : [];
    }
    const entry = suggestions.find((candidate) => candidate.id === target.id);
    return entry ? suggestionSpots(canvas, entry, generation) : [];
  }, [canvas, generation, notes, suggestions]);
  const pick = useRef(onPick);
  pick.current = onPick;

  useEffect(() => {
    if (!canvas) return undefined;
    let frame = 0;
    let drawn: Array<{ target: NonNullable<Active>; ranges: Range[] }> = [];
    const paint = () => {
      frame = 0;
      const comments = notes.map((note) => ({ target: { kind: "comment" as const, id: note.id }, ranges: rangesOf(canvas, spotsOf({ kind: "comment", id: note.id })) }));
      const changes = suggestions.map((entry) => ({ target: { kind: "suggestion" as const, id: entry.id }, spots: spotsOf({ kind: "suggestion", id: entry.id }) }));
      highlight("byline-comments", comments.flatMap((entry) => entry.ranges));
      highlight("byline-others-removed", rangesOf(canvas, changes.flatMap((entry) => entry.spots.filter((spot) => spot.change === "removed"))));
      highlight("byline-others-changed", rangesOf(canvas, changes.flatMap((entry) => entry.spots.filter((spot) => spot.change === "changed"))));
      highlight("byline-active", active ? rangesOf(canvas, spotsOf(active)) : []);
      drawn = [...comments, ...changes.map(({ target, spots }) => ({ target, ranges: rangesOf(canvas, spots) }))];
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(paint); };
    paint();
    const stop = canvas.subscribe(later);
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".byline-article-canvas") || !window.getSelection()?.isCollapsed) return;
      const hit = drawn.find(({ ranges }) => ranges.some((range) => [...range.getClientRects()].some((box) => event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom)));
      if (hit) pick.current(hit.target);
    };
    document.addEventListener("click", onClick);
    return () => {
      stop();
      cancelAnimationFrame(frame);
      document.removeEventListener("click", onClick);
      for (const name of ["byline-comments", "byline-others-removed", "byline-others-changed", "byline-active"]) clearHighlight(name);
    };
  }, [active, canvas, notes, spotsOf, suggestions]);

  return useMemo(() => ({
    placed: (target) => spotsOf(target).length > 0,
    reveal: (target) => {
      const spot = spotsOf(target)[0];
      if (!canvas || !spot) return false;
      reveal(canvas.range(spot.passage, spot.start, spot.end) ?? canvas.element(spot.passage));
      return true;
    }
  }), [canvas, spotsOf]);
}

/** Bring something on the page to the middle of the window, at once for people who prefer less motion. */
export function reveal(target: Range | HTMLElement | null) {
  const box = target?.getBoundingClientRect();
  if (!box || (!box.height && !box.width)) return;
  if (box.top > 120 && box.bottom < window.innerHeight - 120) return;
  window.scrollTo({ top: Math.max(0, window.scrollY + box.top - window.innerHeight / 3), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

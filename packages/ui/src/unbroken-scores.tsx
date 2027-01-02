import type { ReactNode } from "react";

// "2-3" must not break after its hyphen: a score split across two lines reads as a typo.
const SCORE = /(\d+[-–]\d+)/;
const SCORE_OUTSIDE_TAGS = /(\d+[-–]\d+)(?![^<]*>)/g;

/** A plain-text headline with every score kept on one line. */
export function unbrokenScores(title: string): ReactNode {
  const parts = title.split(SCORE);
  if (parts.length === 1) return title;
  return parts.map((part, index) => index % 2 === 1 ? <span key={index} className="unbroken-score">{part}</span> : part);
}

/** The same for a headline that is already HTML; text inside tags is left alone. */
export function unbrokenScoresHtml(html: string): string {
  return html.replace(SCORE_OUTSIDE_TAGS, '<span class="unbroken-score">$1</span>');
}

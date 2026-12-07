/**
 * A minimal RFC 5545 writer for private newsroom feeds. Titles and times
 * only: no notes, locations, people or links, because a calendar app keeps
 * and syncs whatever it is given.
 */

export type FeedEntry = {
  /** Stable across refreshes so calendar apps update rather than duplicate: `task-12`. */
  uid: string;
  title: string;
  /** An instant (ISO with zone) for timed entries; `YYYY-MM-DD` for all-day ones. */
  start: string;
  end: string | null;
  allDay: boolean;
  cancelled?: boolean;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Fold a content line at 75 octets, never inside a UTF-8 character. */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    // Continuation lines start with a space, which counts toward their 75.
    if (size + bytes > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

const utc = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const dateValue = (day: string) => day.replace(/-/g, "");
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

function entryLines(entry: FeedEntry, stamp: string, host: string): string[] {
  const lines = ["BEGIN:VEVENT", `UID:${entry.uid}@${host}`, `DTSTAMP:${stamp}`];
  if (entry.allDay) {
    const start = DAY.test(entry.start) ? entry.start : entry.start.slice(0, 10);
    const lastDay = entry.end && DAY.test(entry.end) && entry.end > start ? entry.end : start;
    // DTEND is exclusive for dates.
    lines.push(`DTSTART;VALUE=DATE:${dateValue(start)}`, `DTEND;VALUE=DATE:${dateValue(nextDay(lastDay))}`);
  } else {
    const start = Date.parse(entry.start);
    const end = entry.end ? Date.parse(entry.end) : NaN;
    lines.push(`DTSTART:${utc(entry.start)}`, `DTEND:${utc(new Date(Number.isFinite(end) && end > start ? end : start + 30 * 60_000).toISOString())}`);
  }
  lines.push(`SUMMARY:${escapeText(entry.title)}`, `STATUS:${entry.cancelled ? "CANCELLED" : "CONFIRMED"}`, "TRANSP:OPAQUE", "END:VEVENT");
  return lines;
}

export function icalendar(entries: FeedEntry[], options: { name: string; timeZone: string; now: Date; host: string }): string {
  const stamp = utc(options.now.toISOString());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Byline//Newsroom feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(options.name)}`,
    `X-WR-TIMEZONE:${options.timeZone}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...entries.flatMap((entry) => entryLines(entry, stamp, options.host)),
    "END:VCALENDAR"
  ];
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}

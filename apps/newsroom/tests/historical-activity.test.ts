import { describe, expect, it } from "vitest";
import { eventDetails, parseHistoricalManifest, sourceKey } from "../src/activity/historical-import";

const row = { source: "ionos_wp", kind: "revision", sourceRecordId: 9, storyLegacyId: 5, occurredAt: "2026-01-09T15:50:37Z", actor: { name: "Writer", sourceUserId: 2 } };
const manifest = (records: unknown[]) => ({ format: "byline-historical-activity/v1", batch: "test-archive", before: "2026-11-08T00:00:00Z", records });
describe("historical activity manifest", () => {
  it("keeps source installations separate and maps revisions to an archive-only action", () => {
    const parsed = parseHistoricalManifest(manifest([row, { ...row, source: "bell_wp" }]));
    expect(parsed.records.map(sourceKey)).toEqual(["ionos_wp:revision:9", "bell_wp:revision:9"]);
    expect(eventDetails(parsed.records[0]!)).toEqual({ action: "legacy-story-revised", evidence: "revision", at: "2026-01-09T15:50:37.000Z" });
  });
  it("rejects duplicate source keys, conflicting identities, native-period dates and invalid times", () => {
    expect(() => parseHistoricalManifest(manifest([row, row]))).toThrow(/Repeated historical source key/);
    expect(() => parseHistoricalManifest(manifest([row, { ...row, sourceRecordId: 10, actor: { ...row.actor, name: "Someone else" } }]))).toThrow(/Conflicting historical identity/);
    expect(() => parseHistoricalManifest(manifest([{ ...row, occurredAt: "2026-11-08T00:00:00Z" }]))).toThrow(/cutover/);
    expect(() => parseHistoricalManifest(manifest([{ ...row, occurredAt: "2026-02-30T00:00:00Z" }]))).toThrow();
  });
  it("never turns a story's byline into the actor of a legacy creation or publication", () => {
    const event = { ...row, source: "bell_wp", kind: "activity", originalAction: "story_published" };
    expect(() => parseHistoricalManifest(manifest([event]))).toThrow(/story author/);
    const [parsed] = parseHistoricalManifest(manifest([{ ...event, actor: null }])).records;
    expect(eventDetails(parsed!)).toMatchObject({ action: "story-published", evidence: "unattributed" });
  });
  it("rejects build events, unverified attachment claims and arbitrary actor IDs", () => {
    expect(() => parseHistoricalManifest(manifest([{ ...row, source: "bell_wp", kind: "activity", originalAction: "build_started" }]))).toThrow();
    expect(() => parseHistoricalManifest(manifest([{ ...row, kind: "attachment", storyLegacyId: undefined, mediaLegacyId: 9, verifiedFileAndUploader: false }]))).toThrow();
    expect(() => parseHistoricalManifest(manifest([{ ...row, actor: { ...row.actor, userId: 1 } }]))).toThrow();
  });
});

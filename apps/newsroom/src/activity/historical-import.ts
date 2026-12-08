import { sql, type PostgresAdapter } from "@payloadcms/db-postgres";
import { commitTransaction, createLocalReq, initTransaction, killTransaction, type Payload } from "payload";
import { z } from "zod";


/** Offline operator import only. Never exposed through an endpoint, MCP, or a collection mutation.
 * The native log and versions remain authoritative for native work. We write only reviewed evidence
 * into the same log (as the original activity migration does), keeping the original event time in
 * createdAt, the batch and the date we imported it separately. No story or version is changed.
 */
const SOURCES = ["ionos_wp", "bell_wp"] as const;
const EVENTS = {
  story_created: "story-created", story_published: "story-published", workflow_changed: "workflow-changed",
  contributor_changed: "contributors-changed", source_added: "source-added", task_created: "task-created",
  task_completed: "task-completed", assignment_changed: "legacy-assignment-changed", deadline_changed: "legacy-deadline-changed",
  correction_created: "correction-added", correction_deleted: "correction-removed",
  media_assignment_created: "production-added", media_assignment_assigned: "production-changed",
  coverage_added: "legacy-coverage-added", coverage_removed: "legacy-coverage-removed"
} as const;

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const actor = z.object({ sourceUserId: id, name: z.string().trim().min(1).max(250) }).strict();
const common = { source: z.enum(SOURCES), sourceRecordId: id, occurredAt: z.iso.datetime(), actor: actor.nullable() };
const activity = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("revision"), storyLegacyId: id, actor }).strict(),
  z.object({ ...common, kind: z.literal("activity"), source: z.literal("bell_wp"), storyLegacyId: id, originalAction: z.enum(Object.keys(EVENTS) as [keyof typeof EVENTS, ...(keyof typeof EVENTS)[]]) }).strict(),
  z.object({ ...common, kind: z.literal("attachment"), mediaLegacyId: id, actor, verifiedFileAndUploader: z.literal(true) }).strict()
]);
const manifestSchema = z.object({
  format: z.literal("byline-historical-activity/v1"),
  batch: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/),
  /** The first instant of native Byline operation. No reconstructed entry may overlap it. */
  before: z.iso.datetime(),
  records: z.array(activity).min(1).max(5000)
}).strict();

export type HistoricalManifest = z.infer<typeof manifestSchema>;
type RecordInput = HistoricalManifest["records"][number];
export const sourceKey = (row: RecordInput) => `${row.source}:${row.kind}:${row.sourceRecordId}`;

export function parseHistoricalManifest(value: unknown): HistoricalManifest {
  const manifest = manifestSchema.parse(value);
  const seen = new Set<string>();
  const identities = new Map<string, string>();
  if (Date.parse(manifest.before) > Date.now()) throw new Error("The cutover cannot be in the future.");
  for (const row of manifest.records) {
    const key = sourceKey(row);
    if (seen.has(key)) throw new Error(`Repeated historical source key: ${key}`);
    seen.add(key);
    if (Date.parse(row.occurredAt) >= Date.parse(manifest.before)) throw new Error(`Activity at or after native cutover: ${key}`);
    if (row.kind === "activity" && ["story_created", "story_published"].includes(row.originalAction) && row.actor !== null) {
      throw new Error(`The legacy logger recorded the story author, not the actor: ${key}`);
    }
    if (row.actor) {
      const identity = `${row.source}:${row.actor.sourceUserId}`;
      const prior = identities.get(identity);
      if (prior && prior !== row.actor.name) throw new Error(`Conflicting historical identity: ${identity}`);
      identities.set(identity, row.actor.name);
    }
  }
  return manifest;
}

export function eventDetails(row: RecordInput) {
  return {
    action: row.kind === "revision" ? "legacy-story-revised" : row.kind === "attachment" ? "media-uploaded" : EVENTS[row.originalAction],
    evidence: row.kind === "revision" ? "revision" : row.kind === "attachment" ? "verified-media" : row.actor ? "recorded" : "unattributed",
    at: new Date(row.occurredAt).toISOString()
  };
}

type Lookup = Map<string, number[]>;
function add(map: Lookup, key: unknown, value: unknown) {
  const normalized = String(key);
  const values = map.get(normalized) ?? [];
  values.push(Number(value));
  map.set(normalized, values);
}
function single(map: Lookup, key: string | number) {
  const candidates = map.get(String(key)) ?? [];
  return candidates.length === 1 ? candidates[0]! : null;
}

type ImportOutcome = { key: string; status: "ready" | "existing" | "duplicate" | "blocked"; reason?: string; story?: number | null; media?: number | null; actor?: number | null };
type Mode = "dry-run" | "apply";
type Existing = { id: number; historical_key: string | null; historical_source: string | null; historical_evidence: string | null; action: string; story_id: number | null; actor_id: number | null; record_id: number | null; subject: string | null; created_at: Date | string };
const semanticKey = (row: Pick<Existing, "action" | "story_id" | "actor_id" | "record_id" | "subject" | "created_at">) =>
  JSON.stringify([row.action, row.story_id, row.actor_id, row.record_id, row.subject, new Date(row.created_at).toISOString()]);

/** DB access is intentionally limited to this script, with a transaction and a global import lock.
 * Matching uses the existing canonical WP legacy IDs, never headlines or guessed current IDs.
 * User identity matches are exact and uniquely resolved, not simply the historical numeric ID.
 */
export async function importHistoricalActivity(payload: Payload, value: unknown, mode: Mode = "dry-run") {
  const manifest = parseHistoricalManifest(value);
  const req = await createLocalReq({ context: { bylineImport: true } }, payload);
  if (!await initTransaction(req)) throw new Error("Historical import requires a database transaction.");
  try {
    const db = (payload.db as unknown as PostgresAdapter).sessions[String(await req.transactionID)]?.db;
    if (!db) throw new Error("Historical import transaction is unavailable.");
    await db.execute(sql`SELECT pg_advisory_xact_lock(461230123, 1)`);
    const stories: Lookup = new Map(), media: Lookup = new Map(), users: Lookup = new Map();
    for (const row of (await db.execute(sql`SELECT id, legacy_word_press_id FROM stories WHERE legacy_word_press_id IS NOT NULL AND deleted_at IS NULL`)).rows) add(stories, row.legacy_word_press_id, row.id);
    for (const row of (await db.execute(sql`SELECT id, legacy_word_press_id FROM media WHERE legacy_word_press_id IS NOT NULL`)).rows) add(media, row.legacy_word_press_id, row.id);
    for (const row of (await db.execute(sql`SELECT id, name FROM users`)).rows) add(users, row.name, row.id);
    // Only the old time window and imported keys are relevant. Read native rows as well to avoid an exact overlap.
    const existing = (await db.execute(sql`SELECT id, historical_key, historical_source, historical_evidence, action, story_id, actor_id, record_id, subject, created_at
       FROM story_activity WHERE created_at < ${manifest.before}::timestamptz OR historical_key IS NOT NULL`)).rows as unknown as Existing[];
    const keys = new Map(existing.filter(row => row.historical_key).map(row => [row.historical_key!, row]));
    const semantic = new Map<string, Set<string | null>>();
    const remember = (row: Omit<Existing, "id">) => {
      const key = semanticKey(row);
      const sources = semantic.get(key) ?? new Set<string | null>();
      sources.add(row.historical_source);
      semantic.set(key, sources);
    };
    existing.forEach(remember);
    const outcomes: ImportOutcome[] = [];
    const ready: Array<Omit<Existing, "id">> = [];
    for (const input of manifest.records) {
      const key = sourceKey(input);
      const story = input.kind === "attachment" ? null : single(stories, input.storyLegacyId);
      const asset = input.kind === "attachment" ? single(media, input.mediaLegacyId) : null;
      const account = input.actor ? single(users, input.actor.name) : null;
      const outcome = { key, story, media: asset, actor: account };
      if ((input.kind === "attachment" ? asset === null : story === null) || (input.actor && account === null)) {
        outcomes.push({ ...outcome, status: "blocked", reason: input.actor && account === null ? "missing or ambiguous staff account" : "missing, trashed or ambiguous legacy record" });
        continue;
      }
      const { action, at, evidence } = eventDetails(input);
      const row: Omit<Existing, "id"> = { historical_key: key, historical_source: input.source, historical_evidence: evidence, action, story_id: story, actor_id: account, record_id: asset, subject: input.kind === "attachment" ? "media" : null, created_at: at };
      const signature = semanticKey(row);
      const prior = keys.get(key);
      if (prior) {
        const same = semanticKey(prior) === signature && prior.historical_source === input.source && prior.historical_evidence === evidence;
        outcomes.push({ ...outcome, status: same ? "existing" : "blocked", ...(same ? {} : { reason: "source key already bound to different evidence" }) });
        continue;
      }
      if ([...(semantic.get(signature) ?? [])].some(source => source !== input.source)) {
        outcomes.push({ ...outcome, status: "duplicate", reason: "same actor, event, record and instant" });
        continue;
      }
      remember(row);
      outcomes.push({ ...outcome, status: "ready" });
      ready.push(row);
    }
    const blocked = outcomes.some((row) => row.status === "blocked");
    if (mode === "apply" && !blocked) {
      for (const row of ready) {
        await db.execute(sql`INSERT INTO story_activity (story_id, actor_id, action, record_id, subject,
          historical_key, historical_source, historical_evidence, historical_batch, historical_imported_at, created_at, updated_at)
          VALUES (${row.story_id}, ${row.actor_id}, ${row.action}::enum_story_activity_action, ${row.record_id}, ${row.subject}::enum_story_activity_subject,
          ${row.historical_key}, ${row.historical_source}::enum_story_activity_historical_source, ${row.historical_evidence}::enum_story_activity_historical_evidence,
          ${manifest.batch}, now(), ${row.created_at}::timestamptz, now())`);
      }
      await commitTransaction(req);
    } else await killTransaction(req);
    const summary = { ready: 0, existing: 0, duplicate: 0, blocked: 0 };
    for (const outcome of outcomes) summary[outcome.status]++;
    return { batch: manifest.batch, mode, inserted: mode === "apply" && !blocked ? ready.length : 0, blocked, summary, outcomes };
  } catch (error) {
    await killTransaction(req);
    throw error;
  }
}

/** Roll back only imported rows in a named batch; native log rows cannot match. */
export async function rollbackHistoricalActivity(payload: Payload, batch: string, apply = false) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(batch)) throw new Error("Invalid batch name.");
  const req = await createLocalReq({ context: { bylineImport: true } }, payload);
  if (!await initTransaction(req)) throw new Error("Historical rollback requires a database transaction.");
  try {
    const db = (payload.db as unknown as PostgresAdapter).sessions[String(await req.transactionID)]?.db;
    if (!db) throw new Error("Historical import transaction is unavailable.");
    await db.execute(sql`SELECT pg_advisory_xact_lock(461230123, 1)`);
    const result = apply
      ? await db.execute(sql`DELETE FROM story_activity WHERE historical_batch = ${batch} AND historical_key IS NOT NULL RETURNING id`)
      : await db.execute(sql`SELECT id FROM story_activity WHERE historical_batch = ${batch} AND historical_key IS NOT NULL`);
    if (apply) await commitTransaction(req); else await killTransaction(req);
    return { batch, apply, count: result.rows.length };
  } catch (error) {
    await killTransaction(req);
    throw error;
  }
}

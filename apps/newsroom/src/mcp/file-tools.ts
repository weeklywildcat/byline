import type { McpServer } from "@modelcontextprotocol/server";
import { APIError } from "payload";
import { z } from "zod";
import { relationId } from "../access/user";
import { MEDIA_MIME_TYPES } from "../collections/Media";
import { REPORTING_FILE_MIME_TYPES } from "../domain/reporting";
import { uploadMedia } from "../newsroom/media-library";
import type { ScreenContext } from "../newsroom/screen-models";
import { uploadReportingFile } from "../reporting/capture";
import { resolveCaptureContext } from "../reporting/context";
import { importTranscript } from "../reporting/transcripts";
import { MCP_REPORTING_SCOPE, type AdvancedScope } from "./config";
import { downloadMcpFile, fileIdentity, fileParam, MCP_FILE_MAX_BYTES, MCP_TRANSCRIPT_MAX_BYTES, payloadFile, type FileParam } from "./file-input";
import { hasCapability, mutate, type McpAccess } from "./mutations";
import { toolMetadata } from "./tool-policy";
import { id, requestId, writeAnnotations, type ToolResult } from "./write-tools";

const mediaTypes = [...MEDIA_MIME_TYPES, "image/heic", "image/heif"];
const transcriptTypes = ["text/plain", "text/vtt", "application/x-subrip"];
const contextFields = { storyId: id, sourceId: id.optional(), appointmentId: id.optional(), confidential: z.boolean().default(false) };

// A small newsroom server can process only a few simultaneous remote uploads.
// Keep the bound through native image processing and storage, not just fetch.
let active = 0;
async function withFile<T>(ctx: ScreenContext, file: FileParam, allowed: readonly string[], maxBytes: number, work: () => Promise<T>): Promise<T> {
  if (active >= 2) throw new APIError("Two attachments are already being imported. Try again shortly.", 429);
  active++;
  const previous = ctx.req.file;
  try {
    ctx.req.file = await payloadFile(file, await downloadMcpFile(file, maxBytes), allowed);
    return await work();
  } finally {
    ctx.req.file = previous;
    active--;
  }
}

/** Attachments are distinct tools; no generic download/read, and private files
 * cannot be routed into the shared Media Library by a reporting tool. */
export function registerFileTools(server: McpServer, access: McpAccess, result: ToolResult) {
  const write = <S extends z.ZodObject>(name: string, description: string, inputSchema: S,
    run: (ctx: ScreenContext, input: z.output<S>) => Promise<Record<string, unknown>>, capability?: AdvancedScope) => {
    if (!access.write || (capability && !hasCapability(access, capability))) return;
    server.registerTool(name, {
      description, inputSchema: inputSchema as z.ZodObject, annotations: writeAnnotations,
      _meta: { ...toolMetadata(true, capability ?? [], name), "openai/fileParams": ["file"] }
    }, (raw) => result((ctx) => {
      const input = raw as z.output<S> & { requestId: string; file: FileParam };
      return mutate(ctx, access, name, { ...input, file: fileIdentity(input.file) }, () => run(ctx, input), capability);
    }));
  };

  write("media_upload", "Save one user-selected ChatGPT attachment to Byline's shared newsroom Media Library (JPEG, PNG, WebP, AVIF, GIF, HEIC, PDF, MP3, M4A, WAV; under 50 MiB). Do not upload confidential reporting material here. No publication, story attachment or photographer credit is inferred; use media_update and existing Story/production tools afterward.", z.strictObject({
    requestId, file: fileParam, folderId: id.nullable().optional()
  }), async (ctx, input) => withFile(ctx, input.file, mediaTypes, MCP_FILE_MAX_BYTES, async () => {
    const media = await uploadMedia(ctx, input.folderId ?? null);
    return { mediaId: media.id, updatedAt: media.updatedAt };
  }));

  write("reporting_file_upload", "Save one supplied document, image or interview recording (under 50 MiB) in a Story's private Reporting workspace. Requires reporting consent and native participation or manager rights. Explicitly mark confidential when appropriate; source and appointment ground rules are inherited. Never publishes or transcribes.", z.strictObject({
    requestId, file: fileParam, ...contextFields
  }), async (ctx, input) => {
    await resolveCaptureContext(ctx.req, input);
    return withFile(ctx, input.file, REPORTING_FILE_MIME_TYPES, MCP_FILE_MAX_BYTES, () => uploadReportingFile(ctx, input.storyId, input));
  }, MCP_REPORTING_SCOPE);

  write("reporting_transcript_import", "Import one user-supplied UTF-8 TXT, SRT or VTT transcript (up to 2 MiB) into a Story's private Reporting workspace. Can attach to an existing recording by recordingId, inheriting its confidentiality and ground rules, or import as standalone reporting material. Never transcribes audio, replaces an existing ready transcript, verifies quotes or publishes.", z.strictObject({
    requestId, file: fileParam, ...contextFields, recordingId: id.optional()
  }), async (ctx, input) => {
    if (input.recordingId) {
      if (input.sourceId !== undefined || input.appointmentId !== undefined || input.confidential) throw new APIError("A recording's context is inherited. Omit standalone context fields.", 400);
      const recording = await ctx.req.payload.findByID({ collection: "reporting-files", id: input.recordingId, req: ctx.req, overrideAccess: false, depth: 0 });
      if (relationId(recording.story) !== input.storyId || recording.kind !== "audio") throw new APIError("That recording is not on this story.", 404);
      await resolveCaptureContext(ctx.req, { storyId: input.storyId });
    } else await resolveCaptureContext(ctx.req, input);
    return withFile(ctx, input.file, transcriptTypes, MCP_TRANSCRIPT_MAX_BYTES, () => importTranscript(ctx, input.storyId, { ...input, fileId: input.recordingId }));
  }, MCP_REPORTING_SCOPE);
}

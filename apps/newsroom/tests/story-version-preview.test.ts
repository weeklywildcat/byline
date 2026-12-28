import { describe, expect, it, vi } from "vitest";
import { plainTextToLexical } from "../src/newsroom/live-text";
import { previewStoryVersion } from "../src/newsroom/story-history";
import type { ScreenContext } from "../src/newsroom/screen-models";
import { payloadPublicStory } from "../src/preview/payload-story";
import { DEFAULT_PREVIEW_PUBLICATION } from "../src/preview/publication";

function fixture() {
  const saved = { headline: "Original headline", deck: "Original deck", contentFormat: "byline-v1", body: plainTextToLexical("The original paragraphs.\n\nAnother paragraph.") };
  const findVersionByID = vi.fn().mockResolvedValue({ parent: 14, updatedAt: "2026-12-07T02:00:00.000Z", version: saved });
  const findByID = vi.fn();
  const update = vi.fn();
  const req = { payload: { findVersionByID, findByID, update } };
  return { ctx: { req } as unknown as ScreenContext, req, findVersionByID, findByID, update, saved };
}

describe("read-only saved story preview", () => {
  it("reads the selected version as the requester and projects its saved article, never the current draft", async () => {
    const { ctx, req, findVersionByID, findByID, update } = fixture();
    const { doc } = await previewStoryVersion(ctx, 14, 7);
    expect(findVersionByID).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      collection: "stories", id: "7", req, overrideAccess: false, depth: 2,
      select: expect.objectContaining({ version: expect.objectContaining({ body: true, headline: true }) })
    }));
    expect(findByID).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    const { story } = payloadPublicStory(doc, { publication: DEFAULT_PREVIEW_PUBLICATION });
    expect(story.title).toBe("Original headline");
    expect(story.excerptHtml).toContain("Original deck");
    expect(JSON.stringify(story.body)).toContain("The original paragraphs.");
    expect(JSON.stringify(story.body)).toContain("Another paragraph.");
  });

  it("rejects a version of another story and propagates access denials", async () => {
    const { ctx, findVersionByID } = fixture();
    await expect(previewStoryVersion(ctx, 15, 7)).rejects.toThrow("This version does not belong to this story.");
    findVersionByID.mockRejectedValueOnce(new Error("Forbidden"));
    await expect(previewStoryVersion(ctx, 14, 7)).rejects.toThrow("Forbidden");
  });
});

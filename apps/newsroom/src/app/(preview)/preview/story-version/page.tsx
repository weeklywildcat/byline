import config from "@payload-config";
import { headers } from "next/headers";
import { createLocalReq, getPayload } from "payload";
import { newsroomUser } from "../../../../access/user";
import { previewStoryVersion } from "../../../../newsroom/story-history";
import { screenContext } from "../../../../newsroom/screen-models";
import { loadPreviewPublication } from "../../../../preview/publication";
import { SavedStoryPreview } from "../../../../preview/StoryPreview";

export const dynamic = "force-dynamic";
export const metadata = { title: "Saved story version" };

function positiveId(value: string | string[] | undefined) {
  return typeof value === "string" && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
}

/** A private, immutable version read. No Live Preview subscription or restore. */
export default async function StoryVersionPreviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const payload = await getPayload({ config });
  const { user } = await payload.auth({ headers: await headers() });
  if (!newsroomUser(user)) return <main className="byline-preview-message">Sign in to the newsroom to preview saved versions.</main>;
  const params = await searchParams;
  const story = positiveId(params.story);
  const version = positiveId(params.version);
  if (story === null || version === null) return <main className="byline-preview-message">Choose a saved version in Story History.</main>;
  const req = await createLocalReq({ user: { ...user, collection: "users" } as never }, payload);
  const publication = await loadPreviewPublication(payload);
  const saved = await previewStoryVersion(screenContext(req, publication.timeZone), story, version).catch(() => null);
  if (!saved) return <main className="byline-preview-message">This version is unavailable. It may have been removed, or your account cannot read it.</main>;
  const date = new Intl.DateTimeFormat(publication.locale, { dateStyle: "medium", timeStyle: "short", timeZone: publication.timeZone }).format(new Date(saved.at));
  return <>
    <aside className="byline-version-preview-notice" aria-label="Saved version">
      <strong>Saved version · {date}</strong>
      <span>Read-only. The current draft is unchanged. Linked media, data and presentation styles may have changed since this save.</span>
    </aside>
    <SavedStoryPreview doc={saved.doc} publication={publication} fixtures={process.env.BYLINE_STORY_PRESENTATION_FIXTURES === "1" && process.env.NODE_ENV !== "production"} />
  </>;
}

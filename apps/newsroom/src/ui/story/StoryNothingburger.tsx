"use client";

import { Field, FieldContent, FieldDescription, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { Switch } from "@byline/newsroom-ui/ui/switch";
import { useStoryField } from "./form";

/**
 * "Nothingburger": a small story the homepage never leads with on its own
 * (docs/front-page.md#nothingburgers). It is an ordinary Story field, so it
 * saves with the draft and reaches the homepage when the story is published.
 */
export function StoryNothingburger({ disabled }: { disabled: boolean }) {
  const { value, setValue } = useStoryField<boolean>("nothingburger");
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor="story-nothingburger">Nothingburger</FieldLabel>
        <FieldDescription id="story-nothingburger-help">Keep this small story out of the homepage's lead spot. It still appears everywhere else. Applies when you publish.</FieldDescription>
      </FieldContent>
      <Switch id="story-nothingburger" aria-describedby="story-nothingburger-help" checked={value === true} onCheckedChange={(checked) => setValue(checked)} disabled={disabled} />
    </Field>
  );
}

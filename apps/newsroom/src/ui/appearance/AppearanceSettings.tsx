"use client";

import { useState } from "react";
import { Card, CardContent } from "@byline/newsroom-ui/ui/card";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@byline/newsroom-ui/ui/field";
import { RadioGroup, RadioGroupItem } from "@byline/newsroom-ui/ui/radio-group";
import { INTERFACE_FONT_PREFERENCES_KEY, SYSTEM_FONT_STACK, type InterfaceFont } from "../../domain/interface-font";
import { useNewsroomRoutes } from "../shell/account";
import { useInterfaceFont } from "./InterfaceFont";

const CHOICES: ReadonlyArray<{ value: InterfaceFont; name: string; description: string; family: string }> = [
  { value: "geist", name: "Geist", description: "Byline's standard font.", family: `"Geist", ${SYSTEM_FONT_STACK}` },
  { value: "system", name: "System", description: "Your device's own font, such as San Francisco on Apple devices or Segoe UI on Windows.", family: SYSTEM_FONT_STACK }
];

/** The font choice on My profile → Appearance. It applies at once and is saved to the account. */
export function AppearanceSettings() {
  const { font, setFont } = useInterfaceFont();
  const { api } = useNewsroomRoutes();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function choose(next: InterfaceFont) {
    const previous = font;
    if (next === previous) return;
    setFont(next);
    setFailed(false);
    setSaving(true);
    try {
      const response = await fetch(`${api}/payload-preferences/${encodeURIComponent(INTERFACE_FONT_PREFERENCES_KEY)}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: { font: next } })
      });
      if (!response.ok) throw new Error(String(response.status));
    } catch {
      setFont(previous);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardContent>
        <FieldSet disabled={saving}>
          <FieldLegend>Font</FieldLegend>
          <RadioGroup aria-label="Font" value={font} disabled={saving} onValueChange={(value) => void choose(value as InterfaceFont)}>
            {CHOICES.map((choice) => (
              <FieldLabel key={choice.value} htmlFor={`interface-font-${choice.value}`}>
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldTitle style={{ fontFamily: choice.family }}>{choice.name}</FieldTitle>
                    <FieldDescription style={{ fontFamily: choice.family }}>{choice.description}</FieldDescription>
                  </FieldContent>
                  <RadioGroupItem id={`interface-font-${choice.value}`} value={choice.value} />
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
          {failed ? <FieldError>Your choice could not be saved. Try again.</FieldError> : null}
        </FieldSet>
      </CardContent>
    </Card>
  );
}

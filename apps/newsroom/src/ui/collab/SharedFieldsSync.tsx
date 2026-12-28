"use client";

import { useField, useForm, useFormModified } from "@payloadcms/ui";
import { useEffect, useRef } from "react";
import { Text as YText, YMapEvent, type Doc } from "yjs";
import { COLLAB_FIELDS, fieldsMap, storedValue, writeField, type CollabField } from "../../collab/fields";
import { useStoryCollab } from "./StoryCollab";

/**
 * Keeps Payload's Story form and the shared document in step for the Story
 * fields outside the body (headline, deck, section, byline, lead image …).
 *
 * - A local edit goes into the shared document (text fields as character
 *   splices, so two people typing in a headline both land).
 * - A colleague's edit sets the form value without marking the form changed.
 * - The form is never "modified" while the Story is shared: Payload's
 *   autosave never runs, because the collaboration server is the only writer.
 */
export function SharedStoryFieldsSync() {
  const collab = useStoryCollab();
  const doc = collab?.session?.enabled ? collab.doc : null;
  if (!doc) return null;
  // Only writers send changes; the server closes any other socket that tries.
  const canWrite = (collab?.facts?.role ?? (collab?.session?.enabled ? collab.session.role : "view")) === "write" && collab?.mode === "writing";
  return (
    <>
      <KeepFormUnmodified />
      {COLLAB_FIELDS.map((field) => <SharedField key={field} doc={doc} field={field} canWrite={canWrite} />)}
    </>
  );
}

const FROM_FORM = Symbol("byline-form");

function same(field: CollabField, a: unknown, b: unknown) {
  return JSON.stringify(storedValue(field, a)) === JSON.stringify(storedValue(field, b));
}

function SharedField({ doc, field, canWrite }: { doc: Doc; field: CollabField; canWrite: boolean }) {
  const { value, setValue } = useField<unknown>({ path: field });
  const applied = useRef<unknown>(undefined);

  // Shared → form: on any change not made by this form (a colleague, or the first sync).
  useEffect(() => {
    const map = fieldsMap(doc);
    const read = () => {
      const entry = map.get(field);
      return entry instanceof YText ? entry.toString() : entry;
    };
    const pull = () => {
      if (!map.has(field)) return;
      const next = read();
      applied.current = next;
      // The second argument keeps the form unmodified (no autosave).
      setValue(next ?? null, true);
    };
    const onMap = (event: YMapEvent<unknown>) => {
      if (event.transaction.origin === FROM_FORM) return;
      if (event.keysChanged.has(field)) pull();
    };
    const text = () => map.get(field) as YText | undefined;
    const onText = (_event: unknown, transaction: { origin: unknown }) => { if (transaction.origin !== FROM_FORM) pull(); };
    let observed: YText | undefined;
    const observeText = () => {
      const next = text();
      if (observed === next) return;
      observed?.unobserve(onText as never);
      observed = next instanceof YText ? next : undefined;
      observed?.observe(onText as never);
    };
    observeText();
    const onMapAll = (event: YMapEvent<unknown>) => { observeText(); onMap(event); };
    map.observe(onMapAll);
    pull();
    return () => {
      map.unobserve(onMapAll);
      observed?.unobserve(onText as never);
    };
  }, [doc, field, setValue]);

  // Form → shared: a change the person made here. Never on mount: the shared document, not the form's copy, is the starting point.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (!canWrite || (applied.current !== undefined && same(field, value, applied.current))) return;
    if (writeField(doc, field, value, FROM_FORM)) applied.current = value;
  }, [canWrite, doc, field, value]);

  return null;
}

function KeepFormUnmodified() {
  const modified = useFormModified();
  const { setModified } = useForm();
  useEffect(() => {
    if (modified) setModified(false);
  }, [modified, setModified]);
  return null;
}

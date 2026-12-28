import { createUndoManager, createYjsBinding, syncLexicalUpdateToYjs, syncYjsChangesToLexical, type Binding, type Provider } from "@lexical/yjs";
import { $createParagraphNode, $getRoot, $parseSerializedNode, COLLABORATION_TAG, type LexicalEditor, type SerializedLexicalNode } from "@payloadcms/richtext-lexical/lexical";
import { Doc, type UndoManager, type YEvent, type Text as YText } from "yjs";
import { $applyAllStateToFields, $mirrorAllFieldsToState, $mirrorFieldsToState, blockExcludedProperties, fieldNodeClasses } from "./block-state";

/**
 * One Lexical editor bound to one Yjs document (docs/adr/0001-collaborative-editing.md).
 *
 * The same wiring runs in the browser (inside Payload's editor, with a real
 * provider) and headless on the server (initializing a document from a
 * Payload draft, and materializing the shared document back into Lexical JSON
 * for a Payload version). Byline's additions to @lexical/yjs's own wiring:
 * block fields sync per field (block-state.ts) and the stored JSON never
 * carries the synchronization shadow.
 */

/** The Yjs document layout. Changing it is a schema change (COLLAB_SCHEMA_VERSION). */
export const BODY_ROOT = "body";
/** Bumped whenever the Yjs layout or the set of synced node properties changes; clients and server must agree. */
export const COLLAB_SCHEMA_VERSION = 1;

/** A provider with nobody else on it: what headless sessions and tests pass where Lexical wants awareness. */
export function silentProvider(): Provider {
  const states = new Map<number, never>();
  return {
    awareness: {
      getLocalState: () => null,
      getStates: () => states,
      off: () => {},
      on: () => {},
      setLocalState: () => {},
      setLocalStateField: () => {}
    },
    connect: () => {},
    disconnect: () => {},
    off: () => {},
    on: () => {}
  } as unknown as Provider;
}

export type CollabSession = {
  binding: Binding;
  doc: Doc;
  /** Undo and redo of this session's own changes only. */
  undoManager: () => UndoManager;
  dispose: () => void;
};

/**
 * Bind `editor` to `doc`. Lexical edits flow into Yjs; remote Yjs changes flow
 * into Lexical, then each block's fields are reconciled from its synchronized
 * state in the same tick (so a block never renders half-applied).
 */
export function bindEditor(editor: LexicalEditor, doc: Doc, provider: Provider = silentProvider(), options: { id?: string; onRemoteChange?: () => void } = {}): CollabSession {
  const docMap = new Map<string, Doc>([[options.id ?? BODY_ROOT, doc]]);
  const binding = createYjsBinding({ editor, id: options.id ?? BODY_ROOT, doc, docMap, rootName: BODY_ROOT, excludedProperties: blockExcludedProperties(editor) });
  const sharedRoot = binding.root.getSharedType();
  let undo: UndoManager | null = null;

  const removeTransforms = fieldNodeClasses(editor).map((klass) => editor.registerNodeTransform(klass, (node) => $mirrorFieldsToState(node)));
  const removeUpdate = editor.registerUpdateListener(({ prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags }) => {
    syncLexicalUpdateToYjs(binding, provider, prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags);
  });
  const onYjs = (events: Array<YEvent<YText>>, transaction: { origin: unknown }) => {
    if (transaction.origin === binding) return;
    const fromUndo = undo !== null && transaction.origin === undo;
    syncYjsChangesToLexical(binding, provider, events, fromUndo);
    editor.update(() => { $applyAllStateToFields(); }, { tag: fromUndo ? "historic" : COLLABORATION_TAG, skipTransforms: true });
    options.onRemoteChange?.();
  };
  sharedRoot.observeDeep(onYjs as never);

  return {
    binding,
    doc,
    undoManager: () => (undo ??= createUndoManager(binding, sharedRoot)),
    dispose: () => {
      sharedRoot.unobserveDeep(onYjs as never);
      removeUpdate();
      for (const remove of removeTransforms) remove();
      undo?.destroy();
    }
  };
}

type SerializedRoot = { root: { children: SerializedLexicalNode[] } & Record<string, unknown> };

/**
 * Put a stored body into an empty, bound document. The caller guarantees
 * this happens once per document (the server does it under a database lock,
 * never a client: two clients bootstrapping at once would duplicate the
 * story).
 */
export function seedEditor(session: CollabSession, editor: LexicalEditor, state: SerializedRoot | null | undefined): void {
  if (session.binding.root.getSharedType().length > 0) throw new Error("This document already has content; it is seeded once.");
  editor.update(() => {
    const root = $getRoot();
    root.clear();
    for (const child of state?.root?.children ?? []) root.append($parseSerializedNode(child));
    // Never an empty document: every browser would add its own first paragraph at once.
    if (root.getChildrenSize() === 0) root.append($createParagraphNode());
    $mirrorAllFieldsToState();
  }, { discrete: true });
}

/** Strip the synchronization shadow (NodeState `$`) from exported Lexical JSON. */
export function withoutSyncState<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => withoutSyncState(entry)) as T;
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === "$") continue;
    out[key] = key === "fields" ? entry : withoutSyncState(entry);
  }
  return out as T;
}

/** The bound editor's body as stored Lexical JSON (what a Payload version keeps). */
export function exportBody(editor: LexicalEditor): SerializedRoot {
  return withoutSyncState(editor.getEditorState().toJSON()) as unknown as SerializedRoot;
}

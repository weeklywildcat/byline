"use client";

import {
  $getRoot,
  BLUR_COMMAND,
  CAN_REDO_COMMAND,
  CAN_UNDO_COMMAND,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_EDITOR,
  FOCUS_COMMAND,
  HISTORY_MERGE_TAG,
  REDO_COMMAND,
  UNDO_COMMAND,
  type LexicalEditor
} from "@payloadcms/richtext-lexical/lexical";
import { useLexicalComposerContext } from "@payloadcms/richtext-lexical/lexical/react/LexicalComposerContext";
import { useEffect } from "react";
import { useOptionalEditorHost, type EditorCollaboration } from "./host";

/**
 * Binds Payload's Story editor to the host's shared document
 * (docs/adr/0001-collaborative-editing.md). Without a collaboration host it
 * does nothing, and the editor works exactly as before.
 *
 * - The stored value Payload loaded is cleared without history or a form
 *   change; the shared document fills the editor once it syncs.
 * - The editor is read-only until it has synced and while the server says
 *   this person may only view.
 * - Undo and redo cover only this writer's own changes (Yjs's undo manager),
 *   never a colleague's.
 * - Colleagues' cursors are drawn by @lexical/yjs, labelled with the names
 *   the server stamps on them.
 *
 * Yjs loads only here, and only when there is a shared document: lib0 reads
 * localStorage as it loads, which throws where the browser blocks storage.
 */
export function CollaborationPlugin() {
  const [editor] = useLexicalComposerContext();
  const collaboration = useOptionalEditorHost()?.collaboration ?? null;

  useEffect(() => {
    if (!collaboration) return undefined;
    let cleanup: (() => void) | null = null;
    let cancelled = false;
    const wasEditable = editor.isEditable();
    // Not typed into until the shared document is bound and synced (or the host says there isn't one).
    editor.setEditable(false);
    if (collaboration === "pending") return () => { if (editor.isEditable() !== wasEditable) editor.setEditable(wasEditable); };
    void Promise.all([import("../collab/binding"), import("@lexical/yjs")]).then(([binding, yjs]) => {
      if (cancelled) return;
      cleanup = bindShared(editor, collaboration, binding.bindEditor, yjs, wasEditable);
    });
    return () => {
      cancelled = true;
      cleanup?.();
      if (editor.isEditable() !== wasEditable) editor.setEditable(wasEditable);
    };
  }, [collaboration, editor]);

  return null;
}

function bindShared(editor: LexicalEditor, collaboration: EditorCollaboration, bindEditor: typeof import("../collab/binding").bindEditor, { initLocalState, setLocalStateFocus, syncCursorPositions }: typeof import("@lexical/yjs"), wasEditable: boolean): () => void {
  const handle = collaboration.open();
  editor.update(() => { $getRoot().clear(); }, { tag: HISTORY_MERGE_TAG, discrete: true });

  const session = bindEditor(editor, handle.doc, handle.provider);
  const cursors = document.createElement("div");
  cursors.className = "byline-collab-cursors";
  cursors.setAttribute("aria-hidden", "true");
  document.body.append(cursors);
  session.binding.cursorsContainer = cursors;
  // Keep what the host put in awareness (the editing mode); Lexical's focus updates replace the whole object.
  const awarenessData = () => ((handle.provider.awareness.getLocalState()?.awarenessData ?? {}) as object);
  initLocalState(handle.provider, handle.name, handle.color, document.activeElement === editor.getRootElement(), awarenessData());

  const undo = session.undoManager();
  const announceStacks = () => {
    editor.dispatchCommand(CAN_UNDO_COMMAND, undo.undoStack.length > 0);
    editor.dispatchCommand(CAN_REDO_COMMAND, undo.redoStack.length > 0);
  };
  undo.on("stack-item-added", announceStacks);
  undo.on("stack-item-popped", announceStacks);
  undo.on("stack-cleared", announceStacks);

  const applyEditable = () => {
    const next = wasEditable && handle.editable();
    if (editor.isEditable() !== next) editor.setEditable(next);
  };
  applyEditable();
  const unsubscribe = handle.subscribe(applyEditable);
  const onAwareness = () => syncCursorPositions(session.binding, handle.provider);
  handle.provider.awareness.on("update", onAwareness);

  const removeCommands = [
    // Above Payload's history plugin: in a shared document, undo is this writer's own changes only.
    editor.registerCommand(UNDO_COMMAND, () => { undo.undo(); return true; }, COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(REDO_COMMAND, () => { undo.redo(); return true; }, COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(FOCUS_COMMAND, () => { setLocalStateFocus(handle.provider, handle.name, handle.color, true, awarenessData()); return false; }, COMMAND_PRIORITY_EDITOR),
    editor.registerCommand(BLUR_COMMAND, () => { setLocalStateFocus(handle.provider, handle.name, handle.color, false, awarenessData()); return false; }, COMMAND_PRIORITY_EDITOR)
  ];

  handle.start();
  return () => {
    for (const remove of removeCommands) remove();
    handle.provider.awareness.off("update", onAwareness);
    unsubscribe();
    undo.off("stack-item-added", announceStacks);
    undo.off("stack-item-popped", announceStacks);
    undo.off("stack-cleared", announceStacks);
    session.dispose();
    cursors.remove();
    handle.close();
  };
}

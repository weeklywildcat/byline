"use client";

import {
  $getRoot,
  $setSelection,
  BLUR_COMMAND,
  CAN_REDO_COMMAND,
  CAN_UNDO_COMMAND,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_EDITOR,
  DELETE_CHARACTER_COMMAND,
  DELETE_LINE_COMMAND,
  DELETE_WORD_COMMAND,
  FOCUS_COMMAND,
  HISTORY_MERGE_TAG,
  REDO_COMMAND,
  UNDO_COMMAND,
  type LexicalEditor
} from "@payloadcms/richtext-lexical/lexical";
import { useLexicalComposerContext } from "@payloadcms/richtext-lexical/lexical/react/LexicalComposerContext";
import { useEffect } from "react";
import { useOptionalEditorHost, type CollaborationHandle } from "./host";
import { clearHighlight, highlight, storyCanvas } from "./story-canvas";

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
 * In Suggesting mode the editor isn't bound at all: it gets a private copy
 * (collab/suggesting.ts), and only the copy is typed in.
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
    const handle = collaboration.open();
    if (handle.suggesting) {
      const setup = handle.suggesting;
      void Promise.all([import("../collab"), import("@payloadcms/richtext-lexical/lexical/headless")]).then(([collab, headless]) => {
        if (cancelled) return handle.close();
        cleanup = bindCopy(editor, handle, setup, collab, headless.createHeadlessEditor);
      });
    } else {
      void Promise.all([import("../collab"), import("@lexical/yjs")]).then(([collab, yjs]) => {
        if (cancelled) return handle.close();
        cleanup = bindShared(editor, handle, collab, yjs, wasEditable);
      });
    }
    return () => {
      cancelled = true;
      cleanup?.();
      if (editor.isEditable() !== wasEditable) editor.setEditable(wasEditable);
    };
  }, [collaboration, editor]);

  return null;
}

function bindShared(editor: LexicalEditor, handle: CollaborationHandle, { bindEditor, sharedPassages, ...spots }: typeof import("../collab"), { initLocalState, setLocalStateFocus, syncCursorPositions }: typeof import("@lexical/yjs"), wasEditable: boolean): () => void {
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

  handle.onCanvas?.(storyCanvas(editor, spots, () => {
    const ids = sharedPassages(handle.doc);
    const keys = editor.getEditorState().read(() => $getRoot().getChildrenKeys());
    return ids.length === keys.length ? ids.map((entry, index) => ({ id: entry.id, key: keys[index]! })) : [];
  }));
  handle.start();
  return () => {
    handle.onCanvas?.(null);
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

/** Suggesting: wait for the whole draft, then work on a private copy of it. */
function bindCopy(editor: LexicalEditor, handle: CollaborationHandle, setup: NonNullable<CollaborationHandle["suggesting"]>, { openSuggesting, $skipStruck, ...spots }: typeof import("../collab"), createHeadlessEditor: typeof import("@payloadcms/richtext-lexical/lexical/headless").createHeadlessEditor): () => void {
  let disposed = false;
  let opening = false;
  const cleanups: Array<() => void> = [];
  editor.update(() => { $getRoot().clear(); }, { tag: HISTORY_MERGE_TAG, discrete: true });

  const open = async () => {
    if (opening || disposed || !handle.synced()) return;
    opening = true;
    const nodes = [...editor._nodes.values()].flatMap((entry) => [entry.klass, ...(entry.replace ? [{ replace: entry.klass, with: entry.replace, withKlass: entry.replaceWithKlass ?? undefined }] : [])]);
    const session = await openSuggesting(editor, handle.doc, {
      detached: () => createHeadlessEditor({ nodes: nodes as never, onError: (error) => { throw error; } }),
      initial: setup.initial, onRefused: setup.onRefused
    });
    if (disposed) { session.dispose(); return; }
    const announceStacks = () => {
      editor.dispatchCommand(CAN_UNDO_COMMAND, session.canUndo());
      editor.dispatchCommand(CAN_REDO_COMMAND, session.canRedo());
    };
    const applyEditable = () => {
      // Not whether the form is editable: someone who can't change the draft can still suggest.
      const next = handle.editable();
      if (editor.isEditable() !== next) editor.setEditable(next);
    };
    const paint = () => {
      const marks = session.marks();
      for (const change of ["added", "formatted"] as const) highlight(`byline-suggested-${change}`, marks.filter((mark) => mark.change === change).map((mark) => ({ element: editor.getElementByKey(mark.key), start: mark.start, end: mark.end })));
    };
    const skip = (backward: boolean) => { $skipStruck(backward); return false; };
    const composed = () => { setTimeout(() => session.redraw(), 0); };
    cleanups.push(
      // After the key press's own update: inside it, the editor still reads as it did before.
      editor.registerCommand(UNDO_COMMAND, () => { queueMicrotask(() => { if (!disposed) session.undo(); }); return true; }, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(REDO_COMMAND, () => { queueMicrotask(() => { if (!disposed) session.redo(); }); return true; }, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(DELETE_CHARACTER_COMMAND, skip, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(DELETE_WORD_COMMAND, skip, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(DELETE_LINE_COMMAND, skip, COMMAND_PRIORITY_CRITICAL),
      editor.registerRootListener((root, previous) => {
        previous?.classList.remove("byline-suggesting");
        previous?.removeEventListener("compositionend", composed);
        root?.classList.add("byline-suggesting");
        root?.addEventListener("compositionend", composed);
      }),
      () => { editor.getRootElement()?.classList.remove("byline-suggesting"); },
      session.subscribe(() => { announceStacks(); paint(); }),
      editor.registerUpdateListener(paint),
      handle.subscribe(applyEditable),
      () => { clearHighlight("byline-suggested-added"); clearHighlight("byline-suggested-formatted"); },
      () => { setup.onSession(null); handle.onCanvas?.(null); session.dispose(); }
    );
    applyEditable();
    announceStacks();
    paint();
    handle.onCanvas?.(storyCanvas(editor, spots, session.passages));
    setup.onSession(session);
  };

  cleanups.push(handle.subscribe(() => void open()));
  handle.start();
  void open();
  return () => {
    disposed = true;
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    editor.update(() => { $setSelection(null); }, { discrete: true });
    handle.close();
  };
}

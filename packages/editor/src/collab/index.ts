/**
 * Collaborative editing core shared by the browser and the collaboration
 * server (docs/adr/0001-collaborative-editing.md). No React, no DOM.
 */
export { bindEditor, COLLAB_SCHEMA_VERSION, BODY_ROOT, exportBody, seedEditor, silentProvider, withoutSyncState, type CollabSession } from "./binding";
export { cursorPassage, privilegedFingerprint, sharedPassages, type SharedPassage } from "./passages";
export { $applyAllStateToFields, $mirrorAllFieldsToState, blockExcludedProperties, EXCLUDED_BLOCK_PROPERTIES, FIELD_NODE_TYPES, isFieldNode } from "./block-state";
export { applyPassages, type TargetPassage } from "./passage-edit";
export { openSuggesting, withoutStruck, $skipStruck, type SuggestingSession, type SuggestionMark } from "./suggesting";
export { $walk, cleanText, isStruck, SUGGESTION_STYLE } from "./spots";

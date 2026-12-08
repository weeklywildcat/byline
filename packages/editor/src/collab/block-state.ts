import {
  $getRoot,
  $getState,
  $isDecoratorNode,
  $isElementNode,
  $setState,
  createState,
  type Klass,
  type LexicalEditor,
  type LexicalNode,
  type StateConfig
} from "@payloadcms/richtext-lexical/lexical";

/**
 * Per-field synchronization for Payload blocks (docs/adr/0001-collaborative-editing.md#block-fields).
 *
 * Payload keeps every field of a block in one `__fields` object. Synced as a
 * single Yjs attribute, two people editing different fields of one block
 * would overwrite each other (the last whole object wins). Byline excludes
 * `__fields` from attribute sync and mirrors each top-level field into the
 * node's Lexical NodeState instead, which @lexical/yjs syncs key by key. A
 * caption edit and a photo replacement on the same block both survive; two
 * edits of the *same* field still resolve to one of them, as any field does.
 *
 * `__fields` stays the block's authoritative value inside Lexical (Payload and
 * the Byline block editors read it); the state is its synchronized shadow.
 */

/** Node types whose fields are mirrored. Payload's block and inline block. */
export const FIELD_NODE_TYPES = ["block", "inlineBlock"] as const;
/** Properties of those nodes that never sync as Yjs attributes. */
export const EXCLUDED_BLOCK_PROPERTIES = ["__fields", "__cacheBuster"] as const;

const PREFIX = "bf:";
const configs = new Map<string, StateConfig<string, unknown>>();

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function fieldState(name: string): StateConfig<string, unknown> {
  let config = configs.get(name);
  if (!config) {
    config = createState(`${PREFIX}${name}`, { parse: (value: unknown) => (value === undefined ? undefined : value), isEqual: same });
    configs.set(name, config);
  }
  return config;
}

type FieldNode = LexicalNode & { __fields?: Record<string, unknown> | undefined; getFields(): Record<string, unknown> | undefined; setFields(fields: Record<string, unknown>, preventFormStateUpdate?: boolean): void };

export function isFieldNode(node: LexicalNode | null | undefined): node is FieldNode {
  return Boolean(node) && (FIELD_NODE_TYPES as readonly string[]).includes(node!.getType()) && typeof (node as FieldNode).setFields === "function";
}

/** The field names a node's state carries. */
function stateFieldNames(node: LexicalNode): string[] {
  const state = node.getLatest().__state;
  if (!state) return [];
  const json = state.toJSON() as Record<string, unknown>;
  const flat = (json.$ && typeof json.$ === "object" ? json.$ : json) as Record<string, unknown>;
  return Object.keys(flat).filter((key) => key.startsWith(PREFIX)).map((key) => key.slice(PREFIX.length));
}

/** The fields a node's synchronized state describes, or null when it has none yet. */
export function $fieldsFromState(node: LexicalNode): Record<string, unknown> | null {
  const names = stateFieldNames(node);
  if (!names.length) return null;
  const fields: Record<string, unknown> = {};
  for (const name of names) {
    const value = $getState(node, fieldState(name));
    if (value !== undefined) fields[name] = value;
  }
  return fields;
}

/** Write the changed top-level fields of a block into its state (local edit → Yjs). */
export function $mirrorFieldsToState(node: LexicalNode): void {
  if (!isFieldNode(node)) return;
  const fields = node.getFields() ?? {};
  for (const [name, value] of Object.entries(fields)) {
    if (!same($getState(node, fieldState(name)), value)) $setState(node, fieldState(name), value);
  }
  for (const name of stateFieldNames(node)) {
    if (!(name in fields) && $getState(node, fieldState(name)) !== undefined) $setState(node, fieldState(name), undefined);
  }
}

/** Make a block's fields equal its synchronized state (Yjs → local), without a Payload form-state refetch. */
export function $applyStateToFields(node: LexicalNode): boolean {
  if (!isFieldNode(node)) return false;
  const next = $fieldsFromState(node);
  if (!next || same(next, node.getFields() ?? {})) return false;
  node.setFields(next, true);
  return true;
}

function visit(node: LexicalNode, each: (node: LexicalNode) => void) {
  each(node);
  if ($isElementNode(node)) for (const child of node.getChildren()) visit(child, each);
}

/** Every block in the document, mirrored (used once when a document is seeded). */
export function $mirrorAllFieldsToState(): void {
  visit($getRoot(), (node) => {
    if (isFieldNode(node)) $mirrorFieldsToState(node);
  });
}

/** Every block in the document, reconciled from state (after a remote or undo change). */
export function $applyAllStateToFields(): number {
  let changed = 0;
  visit($getRoot(), (node) => {
    if (($isDecoratorNode(node) || $isElementNode(node)) && $applyStateToFields(node)) changed += 1;
  });
  return changed;
}

/** The registered classes of the mirrored node types in this editor, for transforms and exclusions. */
export function fieldNodeClasses(editor: LexicalEditor): Array<Klass<LexicalNode>> {
  return FIELD_NODE_TYPES.map((type) => editor._nodes.get(type)?.klass).filter((klass): klass is Klass<LexicalNode> => Boolean(klass));
}

/** The `excludedProperties` map for createYjsBinding. */
export function blockExcludedProperties(editor: LexicalEditor): Map<Klass<LexicalNode>, Set<string>> {
  return new Map(fieldNodeClasses(editor).map((klass) => [klass, new Set<string>(EXCLUDED_BLOCK_PROPERTIES)]));
}

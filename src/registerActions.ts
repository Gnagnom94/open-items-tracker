// ── Register and inbox actions ───────────────────────────────────────────────
// Every action that touches the decision register or the inbox sources is
// prepared here as a Transaction: the host commits it, records it for undo and
// re-renders. Keeping the logic pure means every action is tested against an
// in-memory store, with no VS Code in the loop.

import * as path from 'path';
import type { DecisionSectionKey, DecisionStatus, InboxSourceKind } from './shared/types';
import { Transaction, type FileStore } from './transaction';
import {
  buildRegister, formatDecisionFile, decisionFileName, nextDecisionId,
  withDecisionFields, withDecisionSection, renderIndex, DECISION_STATUSES,
  type DecisionFile, type DecisionFieldUpdates,
} from './decisions';
import { withBackReference, DISCARDED } from './inbox';
import { setItemDecisions, markItemRework, addDetailedItem, type LinesTransform } from './fileTransforms';

export interface ActionContext {
  store: FileStore;
  /** Absolute path of the backlog file. */
  backlogPath: string;
  /** Absolute path of the decision register directory (may not exist yet). */
  registerDir: string;
  /** Absolute workspace root, used to resolve root-relative source paths. */
  workspaceRoot?: string;
  /** Absolute paths of the ADR files currently on disk. */
  listDecisionFiles(): string[];
  /** YYYY-MM-DD */
  today: string;
}

const ADR_NAME_RE = /^ADR-\d{4}/;

// ── helpers ──────────────────────────────────────────────────────────────────

/** ADR files as the transaction sees them: on disk plus the ones it created. */
function decisionFiles(ctx: ActionContext, tx: Transaction): DecisionFile[] {
  const paths = new Set(ctx.listDecisionFiles());
  for (const staged of tx.staged) {
    if (path.dirname(staged) === ctx.registerDir && ADR_NAME_RE.test(path.basename(staged))) { paths.add(staged); }
  }
  return [...paths]
    .map(p => ({ path: p, content: tx.read(p) }))
    .filter((f): f is DecisionFile => f.content !== undefined);
}

function decisionPath(ctx: ActionContext, tx: Transaction, id: string): string | undefined {
  return decisionFiles(ctx, tx).find(f => path.basename(f.path).startsWith(id))?.path;
}

/** The index depends only on the ADR files, so it is regenerated with every register change. */
function stageIndex(ctx: ActionContext, tx: Transaction): void {
  const register = buildRegister(decisionFiles(ctx, tx), []);
  tx.write(path.join(ctx.registerDir, 'README.md'), renderIndex(register));
}

function updateBacklog(ctx: ActionContext, tx: Transaction, transform: LinesTransform): void {
  tx.update(ctx.backlogPath, content => transform(content.split('\n')).join('\n'));
}

function resolveSource(ctx: ActionContext, sourcePath: string): string {
  return ctx.workspaceRoot && !path.isAbsolute(sourcePath) ? path.join(ctx.workspaceRoot, sourcePath) : sourcePath;
}

function writeBackReference(
  ctx: ActionContext, tx: Transaction, sourcePath: string, rawLine: string, kind: InboxSourceKind, target: string
): void {
  tx.update(resolveSource(ctx, sourcePath), content => content
    .split('\n')
    .map(line => (line === rawLine ? withBackReference(line, kind, target) : line))
    .join('\n'));
}

// ── decisions ────────────────────────────────────────────────────────────────

export interface CreateDecisionInput {
  title?: string;
  status?: DecisionStatus;
  date?: string;
  source?: string;
  /** Decision this one supersedes: marked superseded in the same transaction. */
  supersedes?: string;
  /** Backlog item to attach the new decision to. */
  rawLine?: string;
  context?: string;
  decision?: string;
}

export function createDecision(ctx: ActionContext, input: CreateDecisionInput, tx?: Transaction): { tx: Transaction; id: string } {
  const t = tx ?? new Transaction(ctx.store, '');
  const id = nextDecisionId(buildRegister(decisionFiles(ctx, t), []).decisions);
  const title = (input.title ?? '').trim() || 'Nuova decisione';
  const supersedes = input.supersedes ? [input.supersedes] : [];

  t.write(path.join(ctx.registerDir, decisionFileName(id, title)), formatDecisionFile({
    id, title,
    status: input.status ?? 'accepted',
    date: input.date ?? ctx.today,
    source: input.source,
    supersedes,
    context: input.context,
    decision: input.decision,
  }));

  for (const old of supersedes) {
    const oldPath = decisionPath(ctx, t, old);
    if (oldPath) { t.update(oldPath, c => withDecisionFields(c, { status: 'superseded' })); }
  }
  if (input.rawLine) { updateBacklog(ctx, t, setItemDecisions(input.rawLine, [id])); }
  stageIndex(ctx, t);
  t.label = `Created ${id}`;
  return { tx: t, id };
}

export interface SupersedeInput {
  oldId: string;
  /** Existing decision that replaces the old one… */
  newId?: string;
  /** …or the title of a new decision to create for it. */
  newTitle?: string;
  /** Governed items that follow the new decision (♻️ rework). Others are untouched. */
  itemRawLines?: string[];
  delta?: string;
}

export function supersedeDecision(ctx: ActionContext, input: SupersedeInput): { tx: Transaction; newId: string } | undefined {
  const { oldId } = input;
  if (!oldId) { return undefined; }
  const tx = new Transaction(ctx.store, '');

  let newId = input.newId ?? '';
  if (!newId && input.newTitle?.trim()) {
    newId = createDecision(ctx, { title: input.newTitle, supersedes: oldId }, tx).id;
  } else {
    if (!newId || newId === oldId) { return undefined; }
    const oldPath = decisionPath(ctx, tx, oldId);
    const newPath = decisionPath(ctx, tx, newId);
    if (!oldPath || !newPath) { return undefined; }
    tx.update(oldPath, c => withDecisionFields(c, { status: 'superseded' }));
    tx.update(newPath, c => withDecisionFields(c, { addSupersedes: oldId }));
  }

  for (const rawLine of input.itemRawLines ?? []) {
    updateBacklog(ctx, tx, markItemRework(rawLine, oldId, newId, input.delta));
  }
  stageIndex(ctx, tx);
  tx.label = `${oldId} superseded by ${newId}`;
  return { tx, newId };
}

export type DecisionField = 'status' | 'title' | 'date' | 'source' | 'scopeChange' | 'supersedes';

/**
 * Frontmatter update for one field edited in the UI, or undefined when the value
 * is not acceptable. Shared by the panel (through a transaction) and by the ADR
 * editor (through its TextDocument).
 */
export function decisionFieldUpdate(field: DecisionField, value: unknown): DecisionFieldUpdates | undefined {
  switch (field) {
    case 'status':
      return (DECISION_STATUSES as readonly string[]).includes(String(value)) ? { status: value as DecisionStatus } : undefined;
    case 'scopeChange':
      return { scopeChange: value === true };
    case 'supersedes':
      return { supersedes: Array.isArray(value) ? value.map(String) : [] };
    default:
      return { [field]: String(value ?? '') };
  }
}

export function updateDecisionField(ctx: ActionContext, id: string, field: DecisionField, value: unknown): Transaction | undefined {
  const tx = new Transaction(ctx.store, `Updated ${id}`);
  const file = decisionPath(ctx, tx, id);
  const updates = decisionFieldUpdate(field, value);
  if (!file || !updates) { return undefined; }
  tx.update(file, c => withDecisionFields(c, updates));
  stageIndex(ctx, tx);
  return tx;
}

/**
 * The backlog an ADR file belongs to: `open-items.md` next to its `decisions/`
 * folder, then the workspace defaults, then the backlog the panel last used.
 */
export function locateBacklog(
  decisionFilePath: string, workspaceRoot: string | undefined, storedPath: string | undefined, exists: (p: string) => boolean
): string | undefined {
  const candidates = [path.join(path.dirname(path.dirname(decisionFilePath)), 'open-items.md')];
  if (workspaceRoot) {
    candidates.push(path.join(workspaceRoot, 'docs', 'open-items.md'), path.join(workspaceRoot, 'docs', 'releases', 'open-items.md'));
  }
  if (storedPath) { candidates.push(storedPath); }
  return candidates.find(exists);
}

/** Marker of a generated index: only such a README is ever rewritten automatically. */
export const INDEX_MARKER = '<!-- generated by the Open Items Tracker extension';

/**
 * Regenerate the register index after an ADR was saved by hand, if the folder
 * already has a generated index. A hand-written README is never touched.
 */
export function refreshIndex(store: FileStore, registerDir: string, decisionFiles: string[]): Transaction | undefined {
  const indexPath = path.join(registerDir, 'README.md');
  const current = store.read(indexPath);
  if (current === undefined || !current.startsWith(INDEX_MARKER)) { return undefined; }
  const files = decisionFiles
    .map(p => ({ path: p, content: store.read(p) }))
    .filter((f): f is DecisionFile => f.content !== undefined);
  const tx = new Transaction(store, 'Regenerated decision index');
  tx.write(indexPath, renderIndex(buildRegister(files, [])));
  return tx;
}

export function updateDecisionSection(ctx: ActionContext, id: string, section: DecisionSectionKey | string, text: string): Transaction | undefined {
  const tx = new Transaction(ctx.store, `Updated ${id}`);
  const file = decisionPath(ctx, tx, id);
  if (!file) { return undefined; }
  tx.update(file, c => withDecisionSection(c, section, text));
  return tx;
}

// ── inbox ────────────────────────────────────────────────────────────────────

export interface ImportInput {
  parentRawLine: string;
  text: string;
  itemId?: string;
  sourcePath?: string;
  sourceLabel?: string;
  rawLine?: string;
  kind?: InboxSourceKind;
  adrRefs?: string[];
}

/** New backlog item from an action item, plus the back-reference in its source. */
export function importInboxEntry(ctx: ActionContext, input: ImportInput): Transaction | undefined {
  const text = input.text.trim();
  if (!input.parentRawLine || !text) { return undefined; }
  const tx = new Transaction(ctx.store, `Imported ${input.itemId ?? text}`);
  const label = input.sourceLabel ?? input.sourcePath;
  updateBacklog(ctx, tx, addDetailedItem(input.parentRawLine, {
    id: input.itemId,
    title: text,
    adrRefs: input.adrRefs,
    note: input.sourcePath ? `da [${label}](${input.sourcePath})` : undefined,
  }));
  if (input.sourcePath && input.rawLine && input.itemId) {
    writeBackReference(ctx, tx, input.sourcePath, input.rawLine, input.kind ?? 'call', input.itemId);
  }
  return tx;
}

/** Point an action item at an existing backlog item, or discard it (`→ —`). Only the source changes. */
export function resolveInboxEntry(
  ctx: ActionContext,
  input: { sourcePath: string; rawLine: string; kind: InboxSourceKind; itemId?: string }
): Transaction | undefined {
  if (!input.sourcePath || !input.rawLine) { return undefined; }
  const target = input.itemId || DISCARDED;
  const tx = new Transaction(ctx.store, target === DISCARDED ? 'Discarded action item' : `Linked to ${target}`);
  writeBackReference(ctx, tx, input.sourcePath, input.rawLine, input.kind, target);
  return tx;
}


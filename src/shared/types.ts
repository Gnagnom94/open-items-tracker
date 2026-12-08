// ── Shared type definitions ──────────────────────────────────────────────────
// Imported by both the extension host (Node) and the webview client (browser).
// Only pure type declarations — no runtime code, no VS Code or Node imports.

// ── Parser types ─────────────────────────────────────────────────────────────

export type ItemStatus = 'done' | 'open' | 'partial' | 'future' | 'rework' | 'archived';

/** Schema v2 evidence tag: where the proof of an item's state lives. */
export type Evidence = 'Impl' | 'Proto' | 'Spec' | 'TBD';

/** Schema v2 lifecycle markers. */
export type Marker = '🔄' | '♻️' | '🔮' | '⛔';

export interface OpenItem {
  text: string;
  status: ItemStatus;
  note?: string;
  date?: string;
  rawLine: string;
  // ── Schema v2 (present only on lines that carry provenance metadata) ──
  /** Requirement id parsed from the title, e.g. `RF-1.1`. */
  id?: string;
  evidence?: Evidence;
  /** ADR segments as written, e.g. `ADR-0001`, `ADR-0002 → ADR-0014`. */
  adrRefs?: string[];
  /** Line-level consistency problems (human-readable). */
  issues?: string[];
}

export interface SubSection {
  title: string;
  rawLine: string;
  items: OpenItem[];
}

export interface Module {
  title: string;
  rawLine: string;
  context: string;
  subSections: SubSection[];
  items: OpenItem[];
  /** Archive module (title contains 🗄️): its items are `archived` and excluded from coverage. */
  isArchive?: boolean;
}

export interface ParsedDocument {
  lastUpdated?: string;
  filePath?: string;
  modules: Module[];
  /** 2 when the file contains `<!-- open-items-schema: v2 -->`, 1 otherwise. */
  schemaVersion: 1 | 2;
  stats: {
    total: number;
    done: number;
    open: number;
    partial: number;
    future: number;
    rework: number;
    archived: number;
    /** Denominator of `pct`. v1: all items. v2: excludes future and archived. */
    counted: number;
    /** Numerator of `pct`. v1: done. v2: done with `Impl` evidence. */
    completed: number;
    /** Completion percentage, rounded. */
    pct: number;
    /** v2 evidence breakdown over counted items that are not rework (`none` = no tag). */
    evidence: Record<Evidence | 'none', number>;
    /** Items with at least one line-level issue. */
    issues: number;
  };
}

// ── Decision register types ──────────────────────────────────────────────────

export type DecisionStatus = 'proposed' | 'accepted' | 'superseded' | 'rejected';

export type DecisionSectionKey = 'context' | 'decision' | 'consequences' | 'notes';

/** A `## ` section of an ADR body. `key` is set for the canonical sections. */
export interface DecisionSection {
  heading: string;
  key?: DecisionSectionKey;
  text: string;
}

/** One ADR file in the decision register (`decisions/` next to the backlog). */
export interface Decision {
  id: string;
  title: string;
  status: DecisionStatus;
  /** Date the decision was taken (call date), YYYY-MM-DD. */
  date?: string;
  /** Root-relative path of the minutes / diary entry it came from. */
  source?: string;
  /** Decisions this one replaces. The inverse (`supersededBy`) is derived, never stored. */
  supersedes: string[];
  /** Derived: decisions that list this one in `supersedes`. */
  supersededBy: string[];
  /** Derived from the backlog: ids of items whose governing decision this is. */
  governs: string[];
  /** Derived from the backlog: ids of items that moved away from this decision (`ADR-this → ADR-other`). */
  movedAway: string[];
  /** True when a later decision contradicts a signed/contractual document. */
  scopeChange?: boolean;
  /** Markdown body after the frontmatter. */
  body: string;
  /** Parsed `## ` sections of the body. */
  sections: DecisionSection[];
  /** Path of the file, relative to the workspace when possible. */
  filePath: string;
  /** Register-level problems (human-readable). */
  issues: string[];
}

export interface DecisionRegister {
  /** Directory holding the ADR files, or undefined when there is no register yet. */
  dirPath?: string;
  decisions: Decision[];
  /** Backlog item ids referencing an ADR that does not exist, keyed by the missing id. */
  unknownRefs: Record<string, string[]>;
}

// ── Inbox types (action items not yet in the backlog) ────────────────────────

export type InboxSourceKind = 'call' | 'diary';

export interface InboxEntry {
  /** Stable key: source path + row index. */
  key: string;
  /** 1-based line of the entry in its source, for jumping straight to it. */
  line: number;
  kind: InboxSourceKind;
  text: string;
  owner?: string;
  priority?: string;
  due?: string;
  status?: string;
  /** Root-relative source document. */
  sourcePath: string;
  /** Source document title (call slug or diary entry name). */
  sourceLabel: string;
  /** Date parsed from the source file name, when present. */
  sourceDate?: string;
  /** The exact source line, used to write the back-reference. */
  rawLine: string;
  /** Backlog item id this entry was imported into or linked to (`→ RF-1.2` in the source). */
  linkedItemId?: string;
  /** Marked `→ —` in the source: deliberately not backlog work. */
  discarded: boolean;
  /** Existing backlog item with very similar text, if any: likely already tracked. */
  similarItemId?: string;
  similarity?: number;
}

// ── View state passed to the webview ─────────────────────────────────────────

export type PanelTab = 'items' | 'decisions' | 'inbox' | 'map';

/** Where the webview should land after a render: a tab, a decision, an item, an inbox entry, or a map node. */
export interface UiFocus {
  tab?: PanelTab;
  decisionId?: string;
  itemId?: string;
  inboxKey?: string;
  graphNodeId?: string;
  highlightLabel?: string;
}

export interface BacklogCandidate {
  label: string;
  path: string;
}

export interface WorkspaceChoice {
  name: string;
  root: string;
  backlogPath?: string;
}

export type ActivityDomain = 'items' | 'decisions' | 'inbox' | 'validation' | 'panel';
export type ActivityPhase = 'start' | 'done' | 'rejected';

export interface AgentActivityEvent {
  seq: number;
  timestamp: string;
  phase: ActivityPhase;
  domain: ActivityDomain;
  tool: string;
  summary: string;
  workspaceRoot?: string;
  targetLabel?: string;
  focus?: UiFocus;
  error?: string;
}

export interface ViewExtras {
  /** `decision`: the page shows a single decision (ADR editor), not the backlog. */
  view?: 'backlog' | 'decision';
  /** The decision shown when `view` is `decision`. */
  decisionId?: string;
  focus?: UiFocus;
  /** Host surface rendering the webview (`vscode` by default, `antigravity` in MCP App). */
  hostKind?: 'vscode' | 'antigravity';
  /** Antigravity surface (`aux` = side pane with chat context, `global` = full-page dashboard). */
  surfaceKind?: 'aux' | 'global';
  /** Whether chat @ context attachment is available on this surface. */
  chatContextEnabled?: boolean;
  backlogCandidates?: BacklogCandidate[];
  activeBacklogPath?: string;
  workspaces?: WorkspaceChoice[];
  activeWorkspaceRoot?: string;
  selectedContextKeys?: string[];
}

export interface SnapshotInitData extends ViewExtras {
  data: ParsedDocument;
  settings: ExtensionSettings;
  historyState: HistoryState;
  gitState: RenderGitState;
  isFixedFile?: boolean;
  demoMode?: boolean;
  register?: DecisionRegister;
  inbox?: InboxEntry[];
}

// ── Settings types ───────────────────────────────────────────────────────────

export type SortStrategy = 'manual' | 'status' | 'alpha' | 'done-last' | 'done-first';

export interface ExtensionSettings {
  defaultSort: SortStrategy;
  collapseByDefault: boolean;
  showDoneItems: boolean;
  showFutureItems: boolean;
  gitIntegration: boolean;
  gitHighlight: boolean;
  gitShowInlineDiff: boolean;
  undoRedoStackSize: number;
  fontSize: number;
}

// ── Git diff types ───────────────────────────────────────────────────────────

export interface GitItemInfo {
  text: string;
  status: ItemStatus;
  note?: string;
  date?: string;
}

export interface RenderGitState {
  isRepo: boolean;
  status: 'clean' | 'modified' | 'untracked' | 'error';
  stats: {
    added: number;
    modified: number;
    deleted: number;
  };
  itemStatus: Record<string, 'added' | 'modified' | 'clean'>;
  itemDiffHtml: Record<string, string>;
  itemNoteDiffHtml: Record<string, string>;
  deletedItems: Record<string, GitItemInfo[]>;
}

// ── History state ────────────────────────────────────────────────────────────

export interface HistoryState {
  hasUndo: boolean;
  hasRedo: boolean;
}

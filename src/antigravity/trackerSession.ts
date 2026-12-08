// Host-agnostic session engine for the Antigravity MCP App and Domain Tools.
// Coordinates workspace discovery, ETag snapshots, ActivityBus events, mutations, and ADR/Inbox transactions.

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseDocument } from '../parser';
import { applyFsTransform, revertFileContent } from '../fileEditor';
import { getGitState } from '../gitManager';
import { computeGitDiff } from '../webview/gitDiff';
import { undoRedoManager } from '../undoRedoManager';
import { formatItemLine, isSchemaV2, parseItemLine, withStatus } from '../itemLine';
import { buildRegister, type DecisionFile } from '../decisions';
import { buildInbox, type SourceDoc } from '../inbox';
import { Transaction, type CommittedTransaction, type FileStore } from '../transaction';
import {
  createDecision,
  supersedeDecision,
  updateDecisionField,
  updateDecisionSection,
  importInboxEntry,
  resolveInboxEntry,
  type ActionContext,
  type DecisionField,
} from '../registerActions';
import {
  toggleItem,
  changeItemStatus,
  changeItemEvidence,
  editItemText,
  editItemNote,
  editHeader,
  editModuleContext,
  addItem,
  addDetailedItem,
  deleteItem,
  setItemDecisions,
  markItemRework,
  addModule,
  deleteModule,
  addSubSection,
  deleteSubSection,
  reorderItems,
  reorderModules,
  reorderSubSections,
  type LinesTransform,
} from '../fileTransforms';
import type {
  BacklogCandidate,
  DecisionStatus,
  Evidence,
  ExtensionSettings,
  HistoryState,
  ItemStatus,
  OpenItem,
  ParsedDocument,
  SnapshotInitData,
  SortStrategy,
  UiFocus,
  WorkspaceChoice,
} from '../shared/types';
import { ActivityBus } from './activityBus';
import { fileUriToFsPath, fsFileStore, normalizeFsPathKey } from './fsStore';
import { discoverAntigravityWorkspaces } from './projectDiscovery';
import { StagedContextStore } from './stagedContextStore';

const ADR_FILE_RE = /^ADR-\d{4}/;
const VALID_SORTS: readonly SortStrategy[] = ['manual', 'status', 'alpha', 'done-last', 'done-first'];
const ARCHIVE_ICON = '\u{1F5C4}\uFE0F';

export const DEFAULT_ANTIGRAVITY_SETTINGS: ExtensionSettings = {
  defaultSort: 'manual',
  collapseByDefault: false,
  showDoneItems: true,
  showFutureItems: true,
  gitIntegration: true,
  gitHighlight: true,
  gitShowInlineDiff: true,
  undoRedoStackSize: 50,
  fontSize: 13,
};

interface PersistedPluginState {
  selectedFiles: Record<string, string>;
  activeWorkspaceRoot?: string;
  knownWorkspaces: string[];
  settings: Partial<ExtensionSettings>;
}

export class PluginStateStore {
  private state: PersistedPluginState = { selectedFiles: {}, knownWorkspaces: [], settings: {} };
  private lastLoadedMtimeMs = 0;

  constructor(private readonly stateFilePath?: string) {
    this.loadFromDisk();
  }

  public get storageDir(): string | undefined {
    return this.stateFilePath ? path.dirname(this.stateFilePath) : undefined;
  }

  public getSelectedFile(workspaceKey: string): string | undefined {
    this.reloadIfChanged();
    return this.state.selectedFiles[workspaceKey];
  }

  public setSelectedFile(workspaceKey: string, filePath: string | undefined): void {
    this.reloadIfChanged();
    if (filePath) {
      this.state.selectedFiles[workspaceKey] = filePath;
    } else {
      delete this.state.selectedFiles[workspaceKey];
    }
    this.persist();
  }

  public getActiveWorkspaceRoot(): string | undefined {
    this.reloadIfChanged();
    return this.state.activeWorkspaceRoot;
  }

  public recordWorkspaceRoot(root: string | undefined): void {
    if (!root || !fs.existsSync(root)) {
      return;
    }
    this.reloadIfChanged();
    const resolved = path.resolve(root);
    this.state.activeWorkspaceRoot = resolved;
    const key = normalizeFsPathKey(resolved);
    if (!this.state.knownWorkspaces.some(w => normalizeFsPathKey(w) === key)) {
      this.state.knownWorkspaces.unshift(resolved);
      if (this.state.knownWorkspaces.length > 25) {
        this.state.knownWorkspaces.length = 25;
      }
    }
    this.persist();
  }

  public getKnownWorkspaces(): string[] {
    this.reloadIfChanged();
    return [...this.state.knownWorkspaces];
  }

  public getSettings(): ExtensionSettings {
    this.reloadIfChanged();
    const merged: ExtensionSettings = {
      ...DEFAULT_ANTIGRAVITY_SETTINGS,
      ...this.state.settings,
    };
    if (!VALID_SORTS.includes(merged.defaultSort)) {
      merged.defaultSort = 'manual';
    }
    merged.fontSize = Math.min(24, Math.max(8, Math.round(Number(merged.fontSize) || 13)));
    merged.undoRedoStackSize = Math.max(1, Math.round(Number(merged.undoRedoStackSize) || 50));
    return merged;
  }

  public updateSettings(patch: Partial<ExtensionSettings>): ExtensionSettings {
    this.reloadIfChanged();
    this.state.settings = { ...this.state.settings, ...patch };
    const current = this.getSettings();
    undoRedoManager.setMaxStackSize(current.undoRedoStackSize);
    this.persist();
    return current;
  }

  private loadFromDisk(): void {
    if (!this.stateFilePath || !fs.existsSync(this.stateFilePath)) {
      return;
    }
    try {
      const stat = fs.statSync(this.stateFilePath);
      const parsed = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf8')) as Partial<PersistedPluginState>;
      this.state = {
        selectedFiles: parsed.selectedFiles && typeof parsed.selectedFiles === 'object' ? { ...parsed.selectedFiles } : {},
        activeWorkspaceRoot: typeof parsed.activeWorkspaceRoot === 'string' ? parsed.activeWorkspaceRoot : undefined,
        knownWorkspaces: Array.isArray(parsed.knownWorkspaces) ? parsed.knownWorkspaces.map(String) : [],
        settings: parsed.settings && typeof parsed.settings === 'object' ? { ...parsed.settings } : {},
      };
      this.lastLoadedMtimeMs = stat.mtimeMs;
    } catch {
      // Keep current in-memory state on transient read/parse errors
    }
  }

  private reloadIfChanged(): void {
    if (!this.stateFilePath) {
      return;
    }
    try {
      if (!fs.existsSync(this.stateFilePath)) {
        return;
      }
      const stat = fs.statSync(this.stateFilePath);
      if (stat.mtimeMs !== this.lastLoadedMtimeMs) {
        this.loadFromDisk();
      }
    } catch {
      // Ignore transient stat race
    }
  }

  private persist(): void {
    if (!this.stateFilePath) {
      return;
    }
    fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
    const tmp = `${this.stateFilePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.stateFilePath);
    try {
      this.lastLoadedMtimeMs = fs.statSync(this.stateFilePath).mtimeMs;
    } catch {
      // Ignore stat error
    }
  }
}

export interface ResolvedWorkspaceContext {
  workspaceKey: string;
  workspaceRoots: string[];
  owningRoot?: string;
  backlogPath?: string;
  candidates: BacklogCandidate[];
  availableWorkspaces: WorkspaceChoice[];
}

export interface SnapshotResult {
  hasFile: boolean;
  unchanged: boolean;
  etag: string;
  workspaceRoots: string[];
  owningRoot?: string;
  backlogPath?: string;
  candidates: BacklogCandidate[];
  availableWorkspaces: WorkspaceChoice[];
  snapshot?: SnapshotInitData;
}

export interface CommandExecutionResult {
  ok: boolean;
  error?: string;
  focus?: UiFocus;
  createdId?: string;
}

export function flattenDocumentItems(doc: ParsedDocument): Array<{ item: OpenItem; moduleTitle: string; subSectionTitle?: string; inArchive: boolean }> {
  const result: Array<{ item: OpenItem; moduleTitle: string; subSectionTitle?: string; inArchive: boolean }> = [];
  for (const mod of doc.modules) {
    const inArchive = Boolean(mod.isArchive);
    for (const item of mod.items) {
      result.push({ item, moduleTitle: mod.title, inArchive });
    }
    for (const sub of mod.subSections) {
      for (const item of sub.items) {
        result.push({ item, moduleTitle: mod.title, subSectionTitle: sub.title, inArchive });
      }
    }
  }
  return result;
}

export function resolveItemRawLine(
  doc: ParsedDocument,
  selector: { itemId?: string; rawLine?: string }
): string | undefined {
  const entries = flattenDocumentItems(doc);
  if (selector.rawLine) {
    const exact = entries.find(e => e.item.rawLine === selector.rawLine);
    if (exact) {
      return exact.item.rawLine;
    }
    return selector.rawLine;
  }
  if (selector.itemId) {
    const targetId = selector.itemId.trim();
    const exactId = entries.find(e => e.item.id === targetId);
    if (exactId) {
      return exactId.item.rawLine;
    }
    const lowerId = targetId.toLowerCase();
    const caseInsensitive = entries.find(e => (e.item.id ?? '').toLowerCase() === lowerId);
    if (caseInsensitive) {
      return caseInsensitive.item.rawLine;
    }
    const textPrefix = entries.find(({ item }) => {
      const lowerText = item.text.toLowerCase();
      return lowerText === lowerId || lowerText.startsWith(lowerId + ':') || lowerText.startsWith(lowerId + ' ');
    });
    if (textPrefix) {
      return textPrefix.item.rawLine;
    }
  }
  return undefined;
}

export function updateLastUpdatedHeader(lines: string[], today: string): string[] {
  const result = [...lines];
  const firstModIdx = result.findIndex(l => l.startsWith('## '));
  const limit = firstModIdx === -1 ? result.length : firstModIdx;
  for (let i = 0; i < limit; i++) {
    if (/(?:Last updated|Ultimo aggiornamento)\s*:\**\s*\d{4}-\d{2}-\d{2}/i.test(result[i])) {
      result[i] = result[i].replace(/((?:Last updated|Ultimo aggiornamento)\s*:\**\s*)\d{4}-\d{2}-\d{2}/i, `$1${today}`);
      break;
    }
  }
  return result;
}

export function archiveItemTransform(
  rawLine: string,
  options: { absorbedBy?: string; reason?: string; adrTransition?: { fromId: string; toId: string }; today?: string }
): LinesTransform {
  return (lines) => {
    const idx = lines.findIndex(l => l === rawLine);
    if (idx === -1) {
      return [...lines];
    }
    const today = options.today ?? new Date().toISOString().slice(0, 10);
    const result = [...lines];
    const removedLine = result[idx];
    result.splice(idx, 1);

    const parsed = parseItemLine(removedLine);
    let archivedLine: string;
    const reasonClause = options.absorbedBy
      ? `assorbito da ${options.absorbedBy} (${today}).`
      : `${options.reason ?? 'obsoleto'} (${today}).`;

    if (parsed) {
      const archivedModel = withStatus(parsed, 'archived', today, isSchemaV2(result));
      let adrRefs = [...archivedModel.adrRefs];
      if (options.adrTransition) {
        const { fromId, toId } = options.adrTransition;
        adrRefs = [
          ...adrRefs.filter(r => !r.includes(fromId) && !r.includes(toId)),
          `${fromId} \u2192 ${toId}`,
        ];
      }
      const existingNote = archivedModel.note ? ` ${archivedModel.note}` : '';
      archivedLine = formatItemLine({
        ...archivedModel,
        adrRefs,
        note: `${reasonClause}${existingNote}`,
      });
    } else {
      const text = removedLine.replace(/^\s*-\s*\[[xX ]\]\s*/, '').trim();
      archivedLine = `- [ ] ~~${text}~~ \u26D4 \u2014 ${reasonClause}`;
    }

    let archiveHeaderIdx = result.findIndex(l => l.startsWith('## ') && l.includes('\u{1F5C4}'));
    if (archiveHeaderIdx === -1) {
      while (result.length > 0 && result[result.length - 1].trim() === '') {
        result.pop();
      }
      result.push(
        '',
        '---',
        '',
        `## ${ARCHIVE_ICON} Archivio`,
        'Item obsoleti o assorbiti. Non si cancellano: mantengono tracciabilita storica.',
        '',
        archivedLine,
        ''
      );
      return updateLastUpdatedHeader(result, today);
    }

    let insertAfter = archiveHeaderIdx;
    for (let i = archiveHeaderIdx + 1; i < result.length; i++) {
      if (result[i].startsWith('## ')) {
        break;
      }
      if (result[i].startsWith('- [') || result[i].trim() !== '') {
        insertAfter = i;
      }
    }
    result.splice(insertAfter + 1, 0, archivedLine);
    return updateLastUpdatedHeader(result, today);
  };
}

export class TrackerSession {
  public readonly activityBus = new ActivityBus();
  public readonly stagedContextStore: StagedContextStore;
  private lastTransaction?: CommittedTransaction;
  private readonly store: FileStore;
  private watchedRoot?: string;
  private watchers: fs.FSWatcher[] = [];
  private watchDebounce?: ReturnType<typeof setTimeout>;
  private readonly tempStagedFile?: string;

  constructor(
    public readonly stateStore: PluginStateStore = new PluginStateStore(),
    store: FileStore = fsFileStore,
    private readonly projectsDir?: string
  ) {
    this.store = store;
    if (this.stateStore.storageDir) {
      this.stagedContextStore = new StagedContextStore(
        path.join(this.stateStore.storageDir, 'staged-context.json')
      );
    } else {
      const unique = `oit-staged-${process.pid}-${crypto.randomBytes(6).toString('hex')}.json`;
      this.tempStagedFile = path.join(os.tmpdir(), unique);
      this.stagedContextStore = new StagedContextStore(this.tempStagedFile);
    }
    undoRedoManager.setMaxStackSize(this.stateStore.getSettings().undoRedoStackSize);
  }

  public disposeWatchers(): void {
    if (this.tempStagedFile && fs.existsSync(this.tempStagedFile)) {
      try {
        fs.unlinkSync(this.tempStagedFile);
      } catch {
        // Ignore cleanup errors
      }
    }
    if (this.watchDebounce) {
      clearTimeout(this.watchDebounce);
      this.watchDebounce = undefined;
    }
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // Ignore close errors.
      }
    }
    this.watchers = [];
    this.watchedRoot = undefined;
  }

  public resolveContext(workspaceInputs: readonly string[], explicitBacklogPath?: string): ResolvedWorkspaceContext {
    const workspaceRoots: string[] = [];
    const seenRoots = new Set<string>();
    const addRoot = (raw: string | undefined): void => {
      if (!raw) {
        return;
      }
      const fsPath = fileUriToFsPath(raw);
      if (!fsPath || !fs.existsSync(fsPath)) {
        return;
      }
      const key = normalizeFsPathKey(fsPath);
      if (!seenRoots.has(key)) {
        seenRoots.add(key);
        workspaceRoots.push(fsPath);
      }
    };

    for (const raw of workspaceInputs) {
      addRoot(raw);
    }

    if (workspaceRoots.length > 0) {
      this.stateStore.recordWorkspaceRoot(workspaceRoots[0]);
    }

    const availableWorkspaces = discoverAntigravityWorkspaces(
      this.projectsDir,
      this.stateStore.getKnownWorkspaces()
    );

    if (workspaceRoots.length === 0) {
      const remembered = this.stateStore.getActiveWorkspaceRoot();
      if (remembered && fs.existsSync(remembered)) {
        addRoot(remembered);
      } else if (availableWorkspaces.length > 0) {
        addRoot(availableWorkspaces[0].root);
      }
    }

    const workspaceKey = workspaceRoots.length > 0
      ? workspaceRoots.map(r => normalizeFsPathKey(r)).sort().join('|')
      : '__global__';

    const candidates: BacklogCandidate[] = [];
    const seenCandidates = new Set<string>();
    const addCandidate = (candidatePath: string, rootForLabel?: string): void => {
      const key = normalizeFsPathKey(candidatePath);
      if (seenCandidates.has(key) || !fs.existsSync(candidatePath)) {
        return;
      }
      const stat = fs.statSync(candidatePath);
      if (!stat.isFile()) {
        return;
      }
      seenCandidates.add(key);
      const prefix = workspaceRoots.length > 1 && rootForLabel ? `${path.basename(rootForLabel)}: ` : '';
      const rel = rootForLabel
        ? path.relative(rootForLabel, candidatePath).split(path.sep).join('/')
        : path.basename(candidatePath);
      candidates.push({ label: `${prefix}${rel}`, path: candidatePath });
    };

    const storedPath = this.stateStore.getSelectedFile(workspaceKey);
    const explicitResolved = explicitBacklogPath ? fileUriToFsPath(explicitBacklogPath) ?? (
      workspaceRoots[0] ? path.resolve(workspaceRoots[0], explicitBacklogPath) : undefined
    ) : undefined;

    if (explicitResolved && fs.existsSync(explicitResolved)) {
      const owning = this.findOwningRoot(explicitResolved, workspaceRoots);
      addCandidate(explicitResolved, owning);
    }
    if (storedPath && fs.existsSync(storedPath)) {
      const owning = this.findOwningRoot(storedPath, workspaceRoots);
      addCandidate(storedPath, owning);
    }

    const defaultRels = [
      ['docs', 'open-items.md'],
      ['docs', 'releases', 'open-items.md'],
      ['open-items.md'],
    ];
    for (const root of workspaceRoots) {
      for (const rel of defaultRels) {
        addCandidate(path.join(root, ...rel), root);
      }
    }

    let backlogPath: string | undefined;
    if (explicitResolved && fs.existsSync(explicitResolved)) {
      backlogPath = explicitResolved;
    } else if (storedPath && fs.existsSync(storedPath)) {
      backlogPath = storedPath;
    } else if (candidates.length > 0) {
      backlogPath = candidates[0].path;
    }

    const owningRoot = backlogPath
      ? this.findOwningRoot(backlogPath, workspaceRoots) ?? workspaceRoots[0] ?? path.dirname(backlogPath)
      : workspaceRoots[0];

    this.ensureWatching(owningRoot, backlogPath);

    return {
      workspaceKey,
      workspaceRoots,
      owningRoot,
      backlogPath,
      candidates,
      availableWorkspaces,
    };
  }

  public async computeSnapshot(options: {
    workspaceInputs: readonly string[];
    explicitBacklogPath?: string;
    clientEtag?: string;
    focus?: UiFocus;
  }): Promise<SnapshotResult> {
    const ctx = this.resolveContext(options.workspaceInputs, options.explicitBacklogPath);
    const settings = this.stateStore.getSettings();

    if (!ctx.backlogPath || !fs.existsSync(ctx.backlogPath)) {
      const emptyEtag = this.hashParts([
        'empty',
        ctx.workspaceKey,
        JSON.stringify(settings),
        ctx.candidates.map(c => c.path).join(','),
        ctx.availableWorkspaces.map(w => w.root).join(','),
      ]);
      return {
        hasFile: false,
        unchanged: Boolean(options.clientEtag && options.clientEtag === emptyEtag),
        etag: emptyEtag,
        workspaceRoots: ctx.workspaceRoots,
        owningRoot: ctx.owningRoot,
        candidates: ctx.candidates,
        availableWorkspaces: ctx.availableWorkspaces,
      };
    }

    const backlogPath = ctx.backlogPath;
    const owningRoot = ctx.owningRoot;
    const registerDir = this.resolveRegisterDir(backlogPath, owningRoot);
    const registerFiles = this.readRegisterFiles(registerDir, owningRoot);
    const inboxDocs = this.readInboxDocs(owningRoot);
    const historyState = this.getHistoryState(backlogPath);

    const rawGit = settings.gitIntegration
      ? await getGitState(backlogPath)
      : { isRepo: false, status: 'clean' as const, gitPath: '', headContent: undefined };

    const backlogStat = fs.statSync(backlogPath);
    const etag = this.hashParts([
      backlogPath,
      `${backlogStat.mtimeMs}:${backlogStat.size}`,
      JSON.stringify(settings),
      `${historyState.hasUndo}:${historyState.hasRedo}`,
      `${rawGit.isRepo}:${rawGit.status}:${(rawGit.headContent ?? '').length}`,
      ...registerFiles.map(f => `${f.path}:${f.content.length}:${this.quickContentHash(f.content)}`),
      ...inboxDocs.map(d => `${d.path}:${d.content.length}:${this.quickContentHash(d.content)}`),
    ]);

    if (options.clientEtag && options.clientEtag === etag && !options.focus) {
      return {
        hasFile: true,
        unchanged: true,
        etag,
        workspaceRoots: ctx.workspaceRoots,
        owningRoot,
        backlogPath,
        candidates: ctx.candidates,
        availableWorkspaces: ctx.availableWorkspaces,
      };
    }

    const content = fs.readFileSync(backlogPath, 'utf8');
    const doc = parseDocument(content, backlogPath);
    const gitState = settings.gitIntegration
      ? computeGitDiff(doc, rawGit.headContent, rawGit.isRepo, rawGit.status)
      : computeGitDiff(doc, undefined, false, 'clean');

    const register = buildRegister(
      registerFiles,
      doc.modules,
      registerDir ? this.toRelativePath(owningRoot, registerDir) : undefined
    );
    const inbox = buildInbox(inboxDocs, doc.modules);

    const snapshot: SnapshotInitData = {
      data: doc,
      settings,
      historyState,
      gitState,
      isFixedFile: false,
      demoMode: false,
      register,
      inbox,
      focus: options.focus,
      hostKind: 'antigravity',
      backlogCandidates: ctx.candidates,
      activeBacklogPath: backlogPath,
      workspaces: ctx.availableWorkspaces,
      activeWorkspaceRoot: owningRoot,
    };

    return {
      hasFile: true,
      unchanged: false,
      etag,
      workspaceRoots: ctx.workspaceRoots,
      owningRoot,
      backlogPath,
      candidates: ctx.candidates,
      availableWorkspaces: ctx.availableWorkspaces,
      snapshot,
    };
  }

  public async executeCommand(
    workspaceInputs: readonly string[],
    msg: { command: string; [key: string]: unknown },
    explicitBacklogPath?: string
  ): Promise<CommandExecutionResult> {
    if (msg.command === 'selectWorkspace') {
      const targetRoot = fileUriToFsPath(String(msg.workspaceRoot ?? ''));
      if (!targetRoot || !fs.existsSync(targetRoot) || !fs.statSync(targetRoot).isDirectory()) {
        return { ok: false, error: `Workspace directory not found: ${String(msg.workspaceRoot ?? '')}` };
      }
      this.stateStore.recordWorkspaceRoot(targetRoot);
      this.activityBus.notifyExternalFileChange(targetRoot);
      return { ok: true };
    }

    const ctx = this.resolveContext(workspaceInputs, explicitBacklogPath);

    switch (msg.command) {
      case 'selectFile':
      case 'dropFile': {
        const rawTarget = String(msg.path ?? msg.uri ?? '').trim();
        const resolved = fileUriToFsPath(rawTarget) ?? (
          ctx.workspaceRoots[0] && rawTarget ? path.resolve(ctx.workspaceRoots[0], rawTarget) : undefined
        );
        if (!resolved || !fs.existsSync(resolved) || !resolved.toLowerCase().endsWith('.md')) {
          return { ok: false, error: `Markdown file not found: ${rawTarget}` };
        }
        this.stateStore.setSelectedFile(ctx.workspaceKey, resolved);
        this.activityBus.notifyExternalFileChange(ctx.owningRoot);
        return { ok: true };
      }
      case 'clearFile': {
        this.stateStore.setSelectedFile(ctx.workspaceKey, undefined);
        this.activityBus.notifyExternalFileChange(ctx.owningRoot);
        return { ok: true };
      }
      case 'setFontSize': {
        const size = Number(msg.size);
        if (!Number.isFinite(size) || size < 8 || size > 24) {
          return { ok: false, error: 'Font size must be between 8 and 24.' };
        }
        this.stateStore.updateSettings({ fontSize: size });
        return { ok: true };
      }
      case 'updateSettings': {
        const patch = (msg.settings ?? {}) as Partial<ExtensionSettings>;
        this.stateStore.updateSettings(patch);
        return { ok: true };
      }
    }

    if (!ctx.backlogPath || !fs.existsSync(ctx.backlogPath)) {
      return { ok: false, error: 'No open-items.md backlog found in the active workspace.' };
    }

    const backlogPath = ctx.backlogPath;

    if (msg.command === 'undo') {
      if (this.lastTransaction?.isCurrent()) {
        const tx = this.lastTransaction;
        this.lastTransaction = undefined;
        await tx.revert();
        this.activityBus.notifyExternalFileChange(ctx.owningRoot);
        return { ok: true };
      }
      this.lastTransaction = undefined;
      const currentContent = fs.readFileSync(backlogPath, 'utf8');
      const previousContent = undoRedoManager.undo(backlogPath, currentContent);
      if (previousContent !== undefined) {
        revertFileContent(backlogPath, previousContent);
        this.activityBus.notifyExternalFileChange(ctx.owningRoot);
      }
      return { ok: true };
    }

    if (msg.command === 'redo') {
      const currentContent = fs.readFileSync(backlogPath, 'utf8');
      const nextContent = undoRedoManager.redo(backlogPath, currentContent);
      if (nextContent !== undefined) {
        revertFileContent(backlogPath, nextContent);
        this.activityBus.notifyExternalFileChange(ctx.owningRoot);
      }
      return { ok: true };
    }

    const registerResult = await this.tryExecuteRegisterAction(ctx, msg);
    if (registerResult) {
      return registerResult;
    }

    return this.executeLineMutation(backlogPath, msg);
  }

  public getHistoryState(backlogPath: string): HistoryState {
    return {
      hasUndo: undoRedoManager.hasUndo(backlogPath) || Boolean(this.lastTransaction?.isCurrent()),
      hasRedo: undoRedoManager.hasRedo(backlogPath),
    };
  }

  public resolveRegisterDir(backlogPath: string, owningRoot?: string): string {
    const candidates: string[] = [path.join(path.dirname(backlogPath), 'decisions')];
    if (owningRoot) {
      candidates.push(path.join(owningRoot, 'docs', 'decisions'));
    }
    return candidates.find(c => fs.existsSync(c)) ?? candidates[0];
  }

  public readRawRegisterFiles(backlogPath: string, owningRoot?: string): DecisionFile[] {
    const registerDir = this.resolveRegisterDir(backlogPath, owningRoot);
    return this.readRegisterFiles(registerDir, owningRoot);
  }

  private ensureWatching(owningRoot?: string, backlogPath?: string): void {
    const watchKey = `${owningRoot ?? ''}|${backlogPath ?? ''}`;
    if (this.watchedRoot === watchKey) {
      return;
    }
    this.disposeWatchers();
    this.watchedRoot = watchKey;

    const trigger = (): void => {
      if (this.watchDebounce) {
        clearTimeout(this.watchDebounce);
      }
      this.watchDebounce = setTimeout(() => {
        this.watchDebounce = undefined;
        this.activityBus.notifyExternalFileChange(owningRoot);
      }, 120);
    };

    const dirsToWatch = new Set<string>();
    if (backlogPath && fs.existsSync(path.dirname(backlogPath))) {
      dirsToWatch.add(path.dirname(backlogPath));
      const regDir = this.resolveRegisterDir(backlogPath, owningRoot);
      if (fs.existsSync(regDir)) {
        dirsToWatch.add(regDir);
      }
    }
    if (owningRoot) {
      for (const sub of ['calls', 'diary']) {
        const subDir = path.join(owningRoot, 'docs', sub);
        if (fs.existsSync(subDir)) {
          dirsToWatch.add(subDir);
        }
      }
    }

    for (const dir of dirsToWatch) {
      try {
        this.watchers.push(fs.watch(dir, { persistent: false }, (_event, filename) => {
          if (!filename || filename.toLowerCase().endsWith('.md')) {
            trigger();
          }
        }));
      } catch {
        // Ignore platform watcher limits in ephemeral temp folders.
      }
    }
  }

  private async tryExecuteRegisterAction(
    ctx: ResolvedWorkspaceContext,
    msg: { command: string; [key: string]: unknown }
  ): Promise<CommandExecutionResult | undefined> {
    const backlogPath = ctx.backlogPath!;
    const registerDir = this.resolveRegisterDir(backlogPath, ctx.owningRoot);
    const today = new Date().toISOString().slice(0, 10);
    const actionCtx: ActionContext = {
      store: this.store,
      backlogPath,
      registerDir,
      workspaceRoot: ctx.owningRoot,
      listDecisionFiles: () => (fs.existsSync(registerDir) ? fs.readdirSync(registerDir) : [])
        .filter(name => ADR_FILE_RE.test(name))
        .map(name => path.join(registerDir, name)),
      today,
    };

    const str = (key: string): string => (msg[key] === undefined ? '' : String(msg[key]));
    const opt = (key: string): string | undefined => (msg[key] ? String(msg[key]) : undefined);
    const kind = msg.kind === 'diary' ? 'diary' as const : 'call' as const;

    const resolveOptionalItemLine = (): string | undefined => {
      if (msg.rawLine) {
        return String(msg.rawLine);
      }
      if (msg.itemId) {
        const doc = parseDocument(fs.readFileSync(backlogPath, 'utf8'), backlogPath);
        return resolveItemRawLine(doc, { itemId: String(msg.itemId) });
      }
      return undefined;
    };

    switch (msg.command) {
      case 'createDecision': {
        const { tx, id } = createDecision(actionCtx, {
          title: opt('title'),
          status: opt('status') as DecisionStatus | undefined,
          date: opt('date'),
          source: opt('source'),
          supersedes: opt('supersedes'),
          rawLine: resolveOptionalItemLine(),
          context: opt('context'),
          decision: opt('decision'),
        });
        await this.commitTransaction(tx);
        return { ok: true, createdId: id, focus: { tab: 'decisions', decisionId: id } };
      }
      case 'supersedeDecision': {
        let itemRawLines = msg.itemRawLines as string[] | undefined;
        if (!itemRawLines && Array.isArray(msg.itemIds)) {
          const doc = parseDocument(fs.readFileSync(backlogPath, 'utf8'), backlogPath);
          itemRawLines = (msg.itemIds as unknown[])
            .map(id => resolveItemRawLine(doc, { itemId: String(id) }))
            .filter((line): line is string => Boolean(line));
        }
        const res = supersedeDecision(actionCtx, {
          oldId: str('oldId'),
          newId: opt('newId'),
          newTitle: opt('newTitle'),
          itemRawLines,
          delta: opt('delta'),
        });
        if (!res) {
          return { ok: false, error: 'Unable to supersede decision: verify oldId and newId/newTitle.' };
        }
        await this.commitTransaction(res.tx);
        return { ok: true, createdId: res.newId, focus: { tab: 'decisions', decisionId: res.newId } };
      }
      case 'overrideDecisionForItems': {
        // Precedence Rule 2 ("Specific beats baseline"): baseline ADR stays accepted;
        // targeted items point from baseline -> specific ADR (rework if built, arrow if unbuilt).
        const baseId = str('oldId');
        const itemIds = Array.isArray(msg.itemIds) ? msg.itemIds.map(String) : [];
        if (!baseId || itemIds.length === 0) {
          return { ok: false, error: 'oldId and non-empty itemIds are required for item_override.' };
        }
        const tx = new Transaction(actionCtx.store, '');
        let specificId = opt('newId') ?? '';
        if (!specificId) {
          const created = createDecision(actionCtx, {
            title: opt('newTitle') ?? 'Decisione specifica',
            status: 'accepted',
            date: opt('date'),
            source: opt('source'),
            context: opt('context'),
            decision: opt('decision'),
          }, tx);
          specificId = created.id;
        }
        const doc = parseDocument(tx.read(backlogPath) ?? fs.readFileSync(backlogPath, 'utf8'), backlogPath);
        const flat = flattenDocumentItems(doc);
        for (const targetItemId of itemIds) {
          const found = flat.find(e => e.item.id === targetItemId);
          if (!found) {
            continue;
          }
          const wasBuilt = found.item.status === 'done' || found.item.evidence === 'Impl' || found.item.evidence === 'Proto';
          if (wasBuilt) {
            tx.update(backlogPath, content => markItemRework(
              found.item.rawLine,
              baseId,
              specificId,
              opt('delta')
            )(content.split('\n')).join('\n'));
          } else {
            const others = (found.item.adrRefs ?? []).filter(r => !r.includes(baseId) && !r.includes(specificId));
            tx.update(backlogPath, content => setItemDecisions(
              found.item.rawLine,
              [...others, `${baseId} \u2192 ${specificId}`]
            )(content.split('\n')).join('\n'));
          }
        }
        tx.label = `${specificId} overrides ${baseId} on ${itemIds.join(', ')}`;
        await this.commitTransaction(tx);
        return { ok: true, createdId: specificId, focus: { tab: 'decisions', decisionId: specificId } };
      }
      case 'updateDecisionField': {
        const id = str('id');
        const tx = updateDecisionField(actionCtx, id, str('field') as DecisionField, msg.value);
        if (!tx) {
          return { ok: false, error: `Unable to update field "${str('field')}" on decision "${id}".` };
        }
        await this.commitTransaction(tx);
        return { ok: true, focus: { tab: 'decisions', decisionId: id } };
      }
      case 'updateDecisionSection': {
        const id = str('id');
        const tx = updateDecisionSection(actionCtx, id, str('section'), str('text'));
        if (!tx) {
          return { ok: false, error: `Decision "${id}" not found.` };
        }
        await this.commitTransaction(tx);
        return { ok: true, focus: { tab: 'decisions', decisionId: id } };
      }
      case 'importInboxEntry': {
        const tx = importInboxEntry(actionCtx, {
          parentRawLine: str('parentRawLine'),
          text: str('text'),
          itemId: opt('itemId'),
          sourcePath: opt('sourcePath'),
          sourceLabel: opt('sourceLabel'),
          rawLine: opt('rawLine'),
          kind,
          adrRefs: msg.adrRefs as string[] | undefined,
        });
        if (!tx) {
          return { ok: false, error: 'Unable to import inbox entry: parentRawLine and text are required.' };
        }
        await this.commitTransaction(tx);
        return { ok: true, createdId: opt('itemId'), focus: { tab: 'items', itemId: opt('itemId') ?? str('text') } };
      }
      case 'resolveInboxEntry': {
        const tx = resolveInboxEntry(actionCtx, {
          sourcePath: str('sourcePath'),
          rawLine: str('rawLine'),
          kind,
          itemId: opt('itemId'),
        });
        if (!tx) {
          return { ok: false, error: 'Unable to resolve inbox entry: sourcePath and rawLine are required.' };
        }
        await this.commitTransaction(tx);
        return { ok: true, focus: { tab: 'inbox' } };
      }
    }

    return undefined;
  }

  private executeLineMutation(
    backlogPath: string,
    msg: { command: string; [key: string]: unknown }
  ): CommandExecutionResult {
    const today = new Date().toISOString().slice(0, 10);
    const resolveTargetLine = (): string | undefined => {
      if (typeof msg.rawLine === 'string' && msg.rawLine) {
        return msg.rawLine;
      }
      if (typeof msg.itemId === 'string' && msg.itemId) {
        const doc = parseDocument(fs.readFileSync(backlogPath, 'utf8'), backlogPath);
        return resolveItemRawLine(doc, { itemId: msg.itemId });
      }
      return undefined;
    };

    const runTransform = (transform: LinesTransform, focus?: UiFocus): CommandExecutionResult => {
      applyFsTransform(backlogPath, lines => updateLastUpdatedHeader(transform(lines), today));
      return { ok: true, focus };
    };

    switch (msg.command) {
      case 'toggleItem': {
        const rawLine = resolveTargetLine();
        return rawLine ? runTransform(toggleItem(rawLine)) : { ok: false, error: 'Target item not found.' };
      }
      case 'changeStatus': {
        const rawLine = resolveTargetLine();
        if (!rawLine || !msg.newStatus) {
          return { ok: false, error: 'Target item and newStatus are required.' };
        }
        return runTransform(changeItemStatus(rawLine, msg.newStatus as ItemStatus));
      }
      case 'changeEvidence': {
        const rawLine = resolveTargetLine();
        if (!rawLine) {
          return { ok: false, error: 'Target item not found.' };
        }
        const ev = msg.evidence ? (String(msg.evidence) as Evidence) : undefined;
        return runTransform(changeItemEvidence(rawLine, ev));
      }
      case 'setItemDecisions': {
        const rawLine = resolveTargetLine();
        if (!rawLine) {
          return { ok: false, error: 'Target item not found.' };
        }
        const adrRefs = Array.isArray(msg.adrRefs) ? msg.adrRefs.map(String) : [];
        return runTransform(setItemDecisions(rawLine, adrRefs));
      }
      case 'markRework': {
        const rawLine = resolveTargetLine();
        if (!rawLine || !msg.fromId || !msg.toId) {
          return { ok: false, error: 'Target item, fromId, and toId are required.' };
        }
        return runTransform(markItemRework(
          rawLine,
          String(msg.fromId),
          String(msg.toId),
          msg.delta ? String(msg.delta) : undefined
        ));
      }
      case 'archiveItem': {
        const rawLine = resolveTargetLine();
        if (!rawLine) {
          return { ok: false, error: 'Target item not found for archiveItem.' };
        }
        const adrTransition = msg.fromId && msg.toId
          ? { fromId: String(msg.fromId), toId: String(msg.toId) }
          : undefined;
        return runTransform(archiveItemTransform(rawLine, {
          absorbedBy: msg.absorbedBy ? String(msg.absorbedBy) : undefined,
          reason: msg.reason ? String(msg.reason) : undefined,
          adrTransition,
          today,
        }));
      }
      case 'createDetailedItem': {
        if (!msg.parentRawLine || !msg.title) {
          return { ok: false, error: 'parentRawLine and title are required.' };
        }
        const itemId = msg.itemId ? String(msg.itemId) : undefined;
        return runTransform(
          addDetailedItem(String(msg.parentRawLine), {
            id: itemId,
            title: String(msg.title),
            evidence: msg.evidence ? (String(msg.evidence) as Evidence) : undefined,
            adrRefs: Array.isArray(msg.adrRefs) ? msg.adrRefs.map(String) : undefined,
            note: msg.note ? String(msg.note) : undefined,
          }),
          { tab: 'items', itemId: itemId ?? String(msg.title) }
        );
      }
      case 'editItem': {
        const rawLine = resolveTargetLine();
        if (!rawLine || !msg.newText) {
          return { ok: false, error: 'Target item and newText are required.' };
        }
        return runTransform(editItemText(rawLine, String(msg.newText)));
      }
      case 'editItemNote': {
        const rawLine = resolveTargetLine();
        if (!rawLine) {
          return { ok: false, error: 'Target item not found.' };
        }
        return runTransform(editItemNote(rawLine, msg.newNote ? String(msg.newNote) : ''));
      }
      case 'editHeader': {
        if (!msg.rawLine || !msg.newText) {
          return { ok: false, error: 'rawLine and newText are required.' };
        }
        return runTransform(editHeader(String(msg.rawLine), String(msg.newText)));
      }
      case 'editModuleContext': {
        if (!msg.moduleRawLine || msg.newContext === undefined) {
          return { ok: false, error: 'moduleRawLine and newContext are required.' };
        }
        return runTransform(editModuleContext(String(msg.moduleRawLine), String(msg.newContext)));
      }
      case 'addItem': {
        if (!msg.parentRawLine || !msg.text) {
          return { ok: false, error: 'parentRawLine and text are required.' };
        }
        return runTransform(addItem(String(msg.parentRawLine), String(msg.text)));
      }
      case 'deleteItem': {
        const rawLine = resolveTargetLine();
        return rawLine ? runTransform(deleteItem(rawLine)) : { ok: false, error: 'Target item not found.' };
      }
      case 'addModule': {
        if (!msg.title) {
          return { ok: false, error: 'Module title is required.' };
        }
        return runTransform(addModule(String(msg.title)));
      }
      case 'deleteModule': {
        if (!msg.moduleRawLine) {
          return { ok: false, error: 'moduleRawLine is required.' };
        }
        return runTransform(deleteModule(String(msg.moduleRawLine)));
      }
      case 'addSubSection': {
        if (!msg.moduleRawLine || !msg.title) {
          return { ok: false, error: 'moduleRawLine and title are required.' };
        }
        return runTransform(addSubSection(String(msg.moduleRawLine), String(msg.title)));
      }
      case 'deleteSubSection': {
        if (!msg.subRawLine) {
          return { ok: false, error: 'subRawLine is required.' };
        }
        return runTransform(deleteSubSection(String(msg.subRawLine)));
      }
      case 'reorderItems': {
        if (!Array.isArray(msg.oldOrder) || !Array.isArray(msg.newOrder)) {
          return { ok: false, error: 'oldOrder and newOrder arrays are required.' };
        }
        return runTransform(reorderItems(msg.oldOrder.map(String), msg.newOrder.map(String)));
      }
      case 'reorderModules': {
        if (!Array.isArray(msg.oldOrder) || !Array.isArray(msg.newOrder)) {
          return { ok: false, error: 'oldOrder and newOrder arrays are required.' };
        }
        return runTransform(reorderModules(msg.oldOrder.map(String), msg.newOrder.map(String)));
      }
      case 'reorderSubSections': {
        if (!msg.moduleRawLine || !Array.isArray(msg.oldOrder) || !Array.isArray(msg.newOrder)) {
          return { ok: false, error: 'moduleRawLine, oldOrder, and newOrder are required.' };
        }
        return runTransform(reorderSubSections(
          String(msg.moduleRawLine),
          msg.oldOrder.map(String),
          msg.newOrder.map(String)
        ));
      }
    }

    return { ok: false, error: `Unsupported command: ${msg.command}` };
  }

  private async commitTransaction(tx: Transaction): Promise<void> {
    const committed = await tx.commit();
    if (committed) {
      this.lastTransaction = committed;
    }
  }

  private findOwningRoot(filePath: string, roots: readonly string[]): string | undefined {
    const normTarget = normalizeFsPathKey(filePath);
    for (const root of roots) {
      const normRoot = normalizeFsPathKey(root);
      const sep = process.platform === 'win32' ? '\\' : '/';
      if (normTarget === normRoot || normTarget.startsWith(normRoot + sep)) {
        return root;
      }
    }
    return undefined;
  }

  private toRelativePath(root: string | undefined, absPath: string): string {
    return root ? path.relative(root, absPath).split(path.sep).join('/') : absPath;
  }

  private readMarkdownFiles(dir: string, depth: number): Array<{ abs: string; content: string }> {
    if (depth < 0 || !fs.existsSync(dir)) {
      return [];
    }
    const entries: Array<{ abs: string; content: string }> = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        entries.push(...this.readMarkdownFiles(abs, depth - 1));
      } else if (entry.name.endsWith('.md')) {
        entries.push({ abs, content: fs.readFileSync(abs, 'utf8') });
      }
    }
    return entries;
  }

  private readRegisterFiles(registerDir: string | undefined, owningRoot?: string): DecisionFile[] {
    if (!registerDir || !fs.existsSync(registerDir)) {
      return [];
    }
    return this.readMarkdownFiles(registerDir, 0)
      .filter(f => ADR_FILE_RE.test(path.basename(f.abs)))
      .map(f => ({ path: this.toRelativePath(owningRoot, f.abs), content: f.content }));
  }

  private readInboxDocs(owningRoot?: string): SourceDoc[] {
    if (!owningRoot) {
      return [];
    }
    return [path.join(owningRoot, 'docs', 'calls'), path.join(owningRoot, 'docs', 'diary')]
      .flatMap(dir => this.readMarkdownFiles(dir, 3))
      .map(f => ({ path: this.toRelativePath(owningRoot, f.abs), content: f.content }));
  }

  private quickContentHash(text: string): string {
    return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
  }

  private hashParts(parts: readonly string[]): string {
    return crypto.createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16);
  }
}

// ── Abstract base class for webview hosts ────────────────────────────────────
// Shared logic between SidebarProvider, OpenItemsPanel, and CustomEditorHost.
// Provides default fs-based implementations for mutations, rendering, and
// change-listening. CustomEditorHost overrides these with TextDocument-based
// implementations.

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { parseDocument } from './parser';
import { getHtml, getNoFileHtml, getErrorHtml, computeGitDiff } from './webview/index';
import { applyFsTransform, revertFileContent } from './fileEditor';
import { getStoredPath, setStoredPath, onPathChange } from './store';
import { readSettings } from './settings';
import type { FontSizeKey } from './settings';
import { getGitState } from './gitManager';
import { undoRedoManager } from './undoRedoManager';
import type { LinesTransform } from './fileTransforms';
import type { HistoryState, Evidence, ItemStatus, DecisionStatus, UiFocus } from './shared/types';
import { buildRegister, type DecisionFile } from './decisions';
import { buildInbox, type SourceDoc } from './inbox';
import type { FileStore, Transaction, CommittedTransaction } from './transaction';
import {
  createDecision, supersedeDecision, updateDecisionField, updateDecisionSection,
  importInboxEntry, resolveInboxEntry, type ActionContext, type DecisionField,
} from './registerActions';
import { workspaceStore, dirtyDocuments } from './workspaceStore';
import { DECISION_EDITOR_VIEW_TYPE } from './viewTypes';
import {
  toggleItem, changeItemStatus, changeItemEvidence, editItemText, editItemNote,
  editHeader, editModuleContext, addItem, deleteItem,
  setItemDecisions, markItemRework,
  addModule, deleteModule, addSubSection, deleteSubSection,
  reorderItems, reorderModules, reorderSubSections
} from './fileTransforms';
import { validateBacklogWorkspace } from './antigravity/skillRulesValidator';

const ADR_FILE_RE = /ADR-\d{4}/;

export abstract class WebviewHost {
  protected _disposables: vscode.Disposable[] = [];
  protected _watcher?: vscode.FileSystemWatcher;

  constructor(protected readonly _extensionUri: vscode.Uri) {}

  // ── Abstract methods — implemented by subclasses ───────────────────────────

  /** Return the current webview instance, or undefined if not available yet. */
  protected abstract getWebview(): vscode.Webview | undefined;

  /** Set the HTML content of the webview. */
  protected abstract setHtml(html: string): void;

  // ── Optional overrides ─────────────────────────────────────────────────────

  /** Set the title (only meaningful for WebviewPanel, no-op for sidebar). */
  protected setTitle(_title: string): void { /* no-op by default */ }

  /** Whether the host is bound to a fixed file (e.g. custom editor). Default: false. */
  protected isFixedFile(): boolean { return false; }

  /** Which font-size setting to use. Default: sidebar. */
  protected fontSizeKey(): FontSizeKey { return 'fontSizeSidebar'; }

  // ── Overridable I/O methods ────────────────────────────────────────────────
  // Default implementations are fs-based. CustomEditorHost overrides these
  // with TextDocument + WorkspaceEdit implementations.

  /** Read the current file content and path. Default: fs.readFileSync. */
  protected readFileContent(): { content: string; filePath: string } | undefined {
    const fp = this.resolveFile();
    if (!fp || !fs.existsSync(fp)) { return undefined; }
    return { content: fs.readFileSync(fp, 'utf8'), filePath: fp };
  }

  /** Apply a pure line transformation. Default: fs-based via fileEditor. */
  protected executeMutation(transform: LinesTransform): void {
    const fp = this.resolveFile();
    if (!fp) { return; }
    applyFsTransform(fp, transform);
  }

  /** Handle undo action. Default: undoRedoManager. */
  protected handleUndo(): void {
    if (this.lastTransaction?.isCurrent()) { this.track(this.undoTransaction().then(() => undefined)); return; }
    const fp = this.resolveFile();
    if (!fp) { return; }
    const currentContent = fs.readFileSync(fp, 'utf8');
    const prevContent = undoRedoManager.undo(fp, currentContent);
    if (prevContent !== undefined) {
      this.tryAction(() => revertFileContent(fp, prevContent));
      this.render();
    }
  }

  /** Handle redo action. Default: undoRedoManager. */
  protected handleRedo(): void {
    const fp = this.resolveFile();
    if (!fp) { return; }
    const currentContent = fs.readFileSync(fp, 'utf8');
    const nextContent = undoRedoManager.redo(fp, currentContent);
    if (nextContent !== undefined) {
      this.tryAction(() => revertFileContent(fp, nextContent));
      this.render();
    }
  }

  /** Get undo/redo availability for rendering. Default: undoRedoManager state. */
  protected getHistoryState(): HistoryState {
    const fp = this.resolveFile();
    if (!fp) { return { hasUndo: false, hasRedo: false }; }
    return {
      hasUndo: undoRedoManager.hasUndo(fp) || !!this.lastTransaction?.isCurrent(),
      hasRedo: undoRedoManager.hasRedo(fp),
    };
  }

  /** Setup listener for file changes. Default: FileSystemWatcher. */
  protected setupChangeListener(): void {
    this._watcher?.dispose();
    const fp = this.resolveFile();
    if (!fp) { return; }
    const pattern = new vscode.RelativePattern(path.dirname(fp), path.basename(fp));
    this._watcher = vscode.workspace.createFileSystemWatcher(pattern);
    /* c8 ignore start -- async callback: requires external file modification to trigger */
    this._watcher.onDidChange(() => {
      if (!undoRedoManager.isInternalWrite) {
        undoRedoManager.clearRedo(fp);
      }
      this.render();
    }, null, this._disposables);
    /* c8 ignore stop */
    this._watcher.onDidCreate(() => this.render(), null, this._disposables);
    this._disposables.push(this._watcher);
  }

  // ── Decision register and inbox ────────────────────────────────────────────

  /** Workspace root the backlog belongs to, used to resolve sources and display paths. */
  protected workspaceRoot(): string | undefined {
    const fp = this.resolveFile();
    const folders = vscode.workspace.workspaceFolders ?? [];
    const owning = fp ? folders.find(f => fp.startsWith(f.uri.fsPath)) : undefined;
    /* c8 ignore next -- the "a folder is open" path: the test host runs without a workspace folder */
    return (owning ?? folders[0])?.uri.fsPath;
  }

  protected rel(absPath: string): string {
    const root = this.workspaceRoot();
    return root ? path.relative(root, absPath).split(path.sep).join('/') : absPath;
  }

  /** `decisions/` next to the backlog, falling back to `docs/decisions/` in the workspace. */
  protected resolveRegisterDir(): string | undefined {
    const fp = this.resolveFile();
    const candidates: string[] = [];
    if (fp) { candidates.push(path.join(path.dirname(fp), 'decisions')); }
    const root = this.workspaceRoot();
    if (root) { candidates.push(path.join(root, 'docs', 'decisions')); }
    return candidates.find(c => fs.existsSync(c)) ?? candidates[0];
  }

  private readMarkdown(dir: string, depth: number): { abs: string; content: string }[] {
    if (depth < 0 || !fs.existsSync(dir)) { return []; }
    const out: { abs: string; content: string }[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { out.push(...this.readMarkdown(abs, depth - 1)); }
      else if (entry.name.endsWith('.md')) { out.push({ abs, content: fs.readFileSync(abs, 'utf8') }); }
    }
    return out;
  }

  protected readRegisterFiles(): DecisionFile[] {
    const dir = this.resolveRegisterDir();
    if (!dir) { return []; }
    return this.readMarkdown(dir, 0)
      .filter(f => ADR_FILE_RE.test(path.basename(f.abs)))
      .map(f => ({ path: this.rel(f.abs), content: f.content }));
  }

  /** Call minutes and diary entries: the documents the inbox reads action items from. */
  protected readInboxDocs(): SourceDoc[] {
    const root = this.workspaceRoot();
    if (!root) { return []; }
    return [path.join(root, 'docs', 'calls'), path.join(root, 'docs', 'diary')]
      .flatMap(dir => this.readMarkdown(dir, 3))
      .map(f => ({ path: this.rel(f.abs), content: f.content }));
  }

  /** Where every action reads and writes. Overridable so tests can use a memory store. */
  protected fileStore(): FileStore {
    return workspaceStore;
  }

  /** Paths, store and date the pure actions in `registerActions` work with. */
  protected actionContext(): ActionContext | undefined {
    const backlogPath = this.resolveFile();
    const registerDir = this.resolveRegisterDir();
    if (!backlogPath || !registerDir) { return undefined; }
    return {
      store: this.fileStore(),
      backlogPath,
      registerDir,
      workspaceRoot: this.workspaceRoot(),
      listDecisionFiles: () => (fs.existsSync(registerDir) ? fs.readdirSync(registerDir) : [])
        .filter(name => ADR_FILE_RE.test(name))
        .map(name => path.join(registerDir, name)),
      today: new Date().toISOString().slice(0, 10),
    };
  }

  // ── Transactions and undo ──────────────────────────────────────────────────

  /** The last multi-file action, undoable as a whole while its files are untouched. */
  protected lastTransaction?: CommittedTransaction;
  /** Where the next render lands (tab, decision, item). Consumed by render(). */
  protected focus?: UiFocus;
  /** The action in flight, so callers (and tests) can wait for it. */
  protected pending: Promise<void> = Promise.resolve();

  /** Document this host is bound to: its unsaved edits are saved with the action, without asking. */
  protected boundDocumentPath(): string | undefined {
    return undefined;
  }

  protected track(action: Promise<void>): void {
    this.pending = action.catch(e => {
      vscode.window.showErrorMessage(`Open Items Tracker: ${e}`);
    });
  }

  /** Commit a prepared transaction, remember it for undo, offer undo, re-render. */
  protected async runTransaction(tx: Transaction | undefined, focus?: UiFocus): Promise<void> {
    if (!tx) { return; }
    if (!(await this.confirmDirty(tx.staged))) { return; }
    const committed = await tx.commit();
    if (committed) {
      this.lastTransaction = committed;
      this.offerUndo(committed);
    }
    if (focus) { this.focus = focus; }
    await this.render();
  }

  /** Files open with unsaved changes would be saved by the action: ask first. */
  protected async confirmDirty(paths: string[]): Promise<boolean> {
    const dirty = dirtyDocuments(paths, this.boundDocumentPath());
    if (dirty.length === 0) { return true; }
    /* c8 ignore start -- modal dialog: needs a dirty editor while the action runs */
    const names = dirty.map(p => path.basename(p)).join(', ');
    const choice = await vscode.window.showWarningMessage(
      `${names} has unsaved changes. The action will save them together with its own edits.`,
      { modal: true }, 'Save and continue'
    );
    return choice === 'Save and continue';
  }
  /* c8 ignore stop */

  /* c8 ignore start -- notification buttons: user interaction */
  protected offerUndo(tx: CommittedTransaction): void {
    vscode.window.showInformationMessage(`Open Items Tracker: ${tx.label}`, 'Undo').then(choice => {
      if (choice === 'Undo') { this.track(this.undoTransaction().then(() => undefined)); }
    });
  }
  /* c8 ignore stop */

  /** Revert the last transaction if nothing touched its files since. */
  protected async undoTransaction(): Promise<boolean> {
    const tx = this.lastTransaction;
    this.lastTransaction = undefined;
    if (!tx) { return false; }
    if (!tx.isCurrent()) {
      vscode.window.showWarningMessage(`Open Items Tracker: cannot undo "${tx.label}" — its files changed since.`);
      return false;
    }
    await tx.revert();
    await this.render();
    return true;
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  private handleRegisterAction(msg: { command: string; [key: string]: unknown }): boolean {
    const str = (key: string): string => (msg[key] === undefined ? '' : String(msg[key]));
    const opt = (key: string): string | undefined => (msg[key] ? String(msg[key]) : undefined);
    const ctx = this.actionContext();
    const kind = msg.kind === 'diary' ? 'diary' as const : 'call' as const;

    switch (msg.command) {
      case 'createDecision': {
        if (!ctx) { return true; }
        const { tx, id } = createDecision(ctx, {
          title: opt('title'), status: opt('status') as DecisionStatus | undefined, date: opt('date'),
          source: opt('source'), supersedes: opt('supersedes'), rawLine: opt('rawLine'),
          context: opt('context'), decision: opt('decision'),
        });
        this.track(this.runTransaction(tx, { tab: 'decisions', decisionId: id }));
        return true;
      }
      case 'supersedeDecision': {
        const result = ctx && supersedeDecision(ctx, {
          oldId: str('oldId'), newId: opt('newId'), newTitle: opt('newTitle'),
          itemRawLines: msg.itemRawLines as string[] | undefined, delta: opt('delta'),
        });
        if (result) { this.track(this.runTransaction(result.tx, { tab: 'decisions', decisionId: result.newId })); }
        return true;
      }
      case 'updateDecisionField': {
        const tx = ctx && updateDecisionField(ctx, str('id'), str('field') as DecisionField, msg.value);
        this.track(this.runTransaction(tx, { tab: 'decisions', decisionId: str('id') }));
        return true;
      }
      case 'updateDecisionSection': {
        const tx = ctx && updateDecisionSection(ctx, str('id'), str('section'), str('text'));
        this.track(this.runTransaction(tx, { tab: 'decisions', decisionId: str('id') }));
        return true;
      }
      case 'importInboxEntry': {
        const tx = ctx && importInboxEntry(ctx, {
          parentRawLine: str('parentRawLine'), text: str('text'), itemId: opt('itemId'),
          sourcePath: opt('sourcePath'), sourceLabel: opt('sourceLabel'), rawLine: opt('rawLine'), kind,
          adrRefs: msg.adrRefs as string[] | undefined,
        });
        this.track(this.runTransaction(tx, { tab: 'inbox' }));
        return true;
      }
      case 'resolveInboxEntry': {
        const tx = ctx && resolveInboxEntry(ctx, { sourcePath: str('sourcePath'), rawLine: str('rawLine'), kind, itemId: opt('itemId') });
        this.track(this.runTransaction(tx, { tab: 'inbox' }));
        return true;
      }
      case 'openDecisionFile':
        if (msg.filePath) { this.track(this.openDecisionFile(str('filePath'), msg.asText === true)); }
        return true;
    }
    return false;
  }

  /** Open an ADR in the decision editor, or as plain text. */
  protected async openDecisionFile(filePath: string, asText: boolean): Promise<void> {
    const root = this.workspaceRoot();
    const abs = root && !path.isAbsolute(filePath) ? path.join(root, filePath) : filePath;
    if (!fs.existsSync(abs)) {
      vscode.window.showWarningMessage(`File not found: ${filePath}`);
      return;
    }
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(abs), asText ? 'default' : DECISION_EDITOR_VIEW_TYPE);
  }

  // ── Source watchers ────────────────────────────────────────────────────────

  private _sourceWatchers: vscode.FileSystemWatcher[] = [];
  private _renderTimer?: ReturnType<typeof setTimeout>;

  /**
   * Re-render when a decision, a call or a diary entry changes — not only the
   * backlog. Debounced: one action touches several files at once.
   */
  protected setupSourceWatchers(): void {
    this.disposeSourceWatchers();
    const patterns: vscode.RelativePattern[] = [];
    const registerDir = this.resolveRegisterDir();
    if (registerDir) { patterns.push(new vscode.RelativePattern(registerDir, '*.md')); }
    const root = this.workspaceRoot();
    if (root) {
      patterns.push(new vscode.RelativePattern(root, 'docs/calls/**/*.md'));
      patterns.push(new vscode.RelativePattern(root, 'docs/diary/**/*.md'));
    }
    for (const pattern of patterns) {
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      /* c8 ignore next 3 -- async callbacks: need an external file change to fire */
      watcher.onDidChange(() => this.scheduleRender());
      watcher.onDidCreate(() => this.scheduleRender());
      watcher.onDidDelete(() => this.scheduleRender());
      this._sourceWatchers.push(watcher);
    }
  }

  protected scheduleRender(): void {
    if (this._renderTimer) { clearTimeout(this._renderTimer); }
    this._renderTimer = setTimeout(() => { this._renderTimer = undefined; this.render(); }, 150);
  }

  private disposeSourceWatchers(): void {
    for (const w of this._sourceWatchers) { w.dispose(); }
    this._sourceWatchers = [];
  }

  // ── Message handling ───────────────────────────────────────────────────────

  protected handleMessage(msg: { command: string; [key: string]: unknown }): void {
    if (this.handleRegisterAction(msg)) { return; }
    switch (msg.command) {
      case 'skillStatus': vscode.commands.executeCommand('openItemsTracker.skillStatus'); break;
      case 'openFile': {
        const file = this.readFileContent();
        if (file) { vscode.workspace.openTextDocument(file.filePath).then(d => vscode.window.showTextDocument(d)); }
        break;
      }
      case 'pickFile':   this.pickFile(); break;
      case 'dropFile':   if (msg.uri) { this.dropFile(msg.uri as string); } break;
      case 'clearFile':  setStoredPath(undefined); break;
      case 'useActiveFile': this.useActiveFile(); break;
      case 'openLink':
        if (msg.target) { this.openLinkTarget(msg.target as string); } break;
      case 'runValidateBacklog':
        this.runValidateBacklog(); break;

      // ── Mutations — delegated to overridable executeMutation ────────────
      case 'toggleItem':
        if (msg.rawLine) { this.tryAction(() => this.executeMutation(toggleItem(msg.rawLine as string))); } break;
      case 'changeStatus':
        if (msg.rawLine && msg.newStatus) { this.tryAction(() => this.executeMutation(changeItemStatus(msg.rawLine as string, msg.newStatus as ItemStatus))); } break;
      case 'setItemDecisions':
        if (msg.rawLine) { this.tryAction(() => this.executeMutation(setItemDecisions(msg.rawLine as string, (msg.adrRefs as string[] | undefined) ?? []))); } break;
      case 'markRework':
        if (msg.rawLine && msg.fromId && msg.toId) { this.tryAction(() => this.executeMutation(markItemRework(msg.rawLine as string, msg.fromId as string, msg.toId as string, msg.delta as string | undefined))); } break;
      case 'changeEvidence':
        if (msg.rawLine) { this.tryAction(() => this.executeMutation(changeItemEvidence(msg.rawLine as string, (msg.evidence as Evidence) || undefined))); } break;
      case 'editItem':
        if (msg.rawLine && msg.newText) { this.tryAction(() => this.executeMutation(editItemText(msg.rawLine as string, msg.newText as string))); } break;
      case 'editHeader':
        if (msg.rawLine && msg.newText) { this.tryAction(() => this.executeMutation(editHeader(msg.rawLine as string, msg.newText as string))); } break;
      case 'editItemNote':
        if (msg.rawLine) { this.tryAction(() => this.executeMutation(editItemNote(msg.rawLine as string, (msg.newNote as string) || ''))); } break;
      case 'editModuleContext':
        if (msg.moduleRawLine && msg.newContext) { this.tryAction(() => this.executeMutation(editModuleContext(msg.moduleRawLine as string, msg.newContext as string))); } break;
      case 'addItem':
        if (msg.parentRawLine && msg.text) { this.tryAction(() => this.executeMutation(addItem(msg.parentRawLine as string, msg.text as string))); } break;
      case 'deleteItem':
        if (msg.rawLine) { this.tryAction(() => this.executeMutation(deleteItem(msg.rawLine as string))); } break;
      case 'addModule':
        if (msg.title) { this.tryAction(() => this.executeMutation(addModule(msg.title as string))); } break;
      case 'deleteModule':
        if (msg.moduleRawLine) { this.tryAction(() => this.executeMutation(deleteModule(msg.moduleRawLine as string))); } break;
      case 'addSubSection':
        if (msg.moduleRawLine && msg.title) { this.tryAction(() => this.executeMutation(addSubSection(msg.moduleRawLine as string, msg.title as string))); } break;
      case 'deleteSubSection':
        if (msg.subRawLine) { this.tryAction(() => this.executeMutation(deleteSubSection(msg.subRawLine as string))); } break;
      case 'reorderItems':
        if (msg.oldOrder && msg.newOrder) { this.tryAction(() => this.executeMutation(reorderItems(msg.oldOrder as string[], msg.newOrder as string[]))); } break;
      case 'reorderModules':
        if (msg.oldOrder && msg.newOrder) { this.tryAction(() => this.executeMutation(reorderModules(msg.oldOrder as string[], msg.newOrder as string[]))); } break;
      case 'reorderSubSections':
        if (msg.moduleRawLine && msg.oldOrder && msg.newOrder) { this.tryAction(() => this.executeMutation(reorderSubSections(msg.moduleRawLine as string, msg.oldOrder as string[], msg.newOrder as string[]))); } break;

      // ── Font size ─────────────────────────────────────────────────────────
      case 'setFontSize': {
        const size = msg.size as number;
        if (size >= 8 && size <= 24) {
          vscode.workspace.getConfiguration('openItemsTracker').update(this.fontSizeKey(), size, vscode.ConfigurationTarget.Global);
        }
        break;
      }

      // ── Undo/Redo — delegated to overridable methods ───────────────────
      case 'undo': this.handleUndo(); break;
      case 'redo': this.handleRedo(); break;
    }
  }

  // ── File resolution ────────────────────────────────────────────────────────

  protected resolveFile(): string | undefined {
    const stored = getStoredPath();
    if (stored && fs.existsSync(stored)) { return stored; }
    /* c8 ignore next 6 -- requires docs/open-items.md in workspace */
    for (const folder of vscode.workspace.workspaceFolders || []) {
      for (const rel of [['docs', 'open-items.md'], ['docs', 'releases', 'open-items.md']]) {
        const p = path.join(folder.uri.fsPath, ...rel);
        if (fs.existsSync(p)) { return p; }
      }
    }
    return undefined;
  }

  /* c8 ignore next 4 -- dialog interaction: showOpenDialog blocks in tests */
  protected async pickFile(): Promise<void> {
    const result = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Markdown: ['md'] }, title: 'Select open-items.md' });
    if (result?.[0]) { setStoredPath(result[0].fsPath); }
  }

  protected dropFile(uri: string): void {
    try { const p = vscode.Uri.parse(uri.split('\n')[0].trim()).fsPath; if (p) { setStoredPath(p); } } catch { /**/ }
  }

  protected useActiveFile(): void {
    // 1. Standard text editor
    const fp = vscode.window.activeTextEditor?.document.fileName;
    if (fp) { setStoredPath(fp); return; }

    // 2. Custom editor (activeTextEditor is undefined for custom editors)
    /* c8 ignore next 10 -- requires activeTextEditor to be undefined with custom editor tab */
    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (activeTab?.input instanceof vscode.TabInputCustom) {
      setStoredPath(activeTab.input.uri.fsPath);
      return;
    }
    if (activeTab?.input instanceof vscode.TabInputText) {
      setStoredPath(activeTab.input.uri.fsPath);
      return;
    }

    vscode.window.showWarningMessage('Open Items Tracker: no file active in editor.');
  }

  // ── Link navigation ────────────────────────────────────────────────────────

  protected async openLinkTarget(target: string): Promise<void> {
    let filePath: string;
    let startLine: number | undefined;
    let endLine: number | undefined;

    // Separate fragment (#L10-L20) from path
    const hashIdx = target.indexOf('#');
    let rawPath = target;
    if (hashIdx > 0) {
      const fragment = target.substring(hashIdx + 1);
      rawPath = target.substring(0, hashIdx);
      const lineMatch = fragment.match(/^L(\d+)(?:-L?(\d+))?$/);
      if (lineMatch) {
        startLine = parseInt(lineMatch[1], 10);
        endLine = lineMatch[2] ? parseInt(lineMatch[2], 10) : startLine;
      }
    }

    // Resolve absolute vs relative path
    if (rawPath.startsWith('file:///')) {
      try {
        filePath = vscode.Uri.parse(rawPath).fsPath;
      } catch /* c8 ignore start */ {
        vscode.window.showWarningMessage(`Open Items Tracker: invalid link URI: ${rawPath}`);
        return;
      } /* c8 ignore stop */
    } else {
      const workspaceRoot = this.workspaceRoot() ?? (this.resolveFile() ? path.dirname(this.resolveFile()!) : undefined);
      if (!workspaceRoot) /* c8 ignore start */ {
        vscode.window.showWarningMessage('Open Items Tracker: no workspace folder open to resolve relative path.');
        return;
      } /* c8 ignore stop */
      /* c8 ignore next 2 -- requires relative-path link click from webview */
      filePath = path.resolve(workspaceRoot, rawPath);
    }

    if (!fs.existsSync(filePath)) {
      vscode.window.showWarningMessage(`File not found: ${rawPath}`);
      return;
    }

    const doc = await vscode.workspace.openTextDocument(filePath);
    const editor = await vscode.window.showTextDocument(doc, { preview: false });

    if (startLine !== undefined) {
      const zeroStart = Math.max(0, startLine - 1);
      const zeroEnd = endLine !== undefined ? Math.max(0, endLine - 1) : zeroStart;
      const range = new vscode.Range(zeroStart, 0, zeroEnd, 0);
      editor.selection = new vscode.Selection(range.start, range.end);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
  }

  /** Validate Schema v2 rules, relative links, and ADR register, posting the report to the webview. */
  protected runValidateBacklog(): void {
    const webview = this.getWebview();
    const fileInfo = this.readFileContent();
    if (!webview || !fileInfo) { return; }
    const wsRoot = this.workspaceRoot() ?? path.dirname(fileInfo.filePath);
    const report = validateBacklogWorkspace({
      workspaceRoot: wsRoot,
      backlogPath: fileInfo.filePath,
      decisionFiles: this.readRegisterFiles(),
    });
    void webview.postMessage({ command: 'validationReport', report });
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  protected async render(): Promise<void> {
    const webview = this.getWebview();
    if (!webview) { return; }
    const settings = readSettings(this.fontSizeKey());
    const fileInfo = this.readFileContent();
    if (!fileInfo) {
      this.setHtml(getNoFileHtml(webview, this._extensionUri));
      this.setTitle('Open Items');
      return;
    }
    try {
      const doc = parseDocument(fileInfo.content, fileInfo.filePath);
      this.setTitle(`Open Items (${doc.stats.completed}/${doc.stats.counted})`);

      let gitState;
      if (settings.gitIntegration) {
        const rawGit = await getGitState(fileInfo.filePath);
        gitState = computeGitDiff(doc, rawGit.headContent, rawGit.isRepo, rawGit.status);
      } else {
        gitState = computeGitDiff(doc, undefined, false, 'clean');
      }

      const historyState = this.getHistoryState();
      const registerDir = this.resolveRegisterDir();
      const register = buildRegister(this.readRegisterFiles(), doc.modules, registerDir ? this.rel(registerDir) : undefined);
      const inbox = buildInbox(this.readInboxDocs(), doc.modules);

      this.setHtml(getHtml(
        webview, this._extensionUri, doc, settings, historyState, gitState,
        this.isFixedFile(), !!process.env.DEMO_OUTPUT_DIR, register, inbox, { focus: this.focus }
      ));
      this.focus = undefined;
    } catch {
      this.setHtml(getErrorHtml(webview, this._extensionUri));
    }
  }

  // ── Shared initialization ──────────────────────────────────────────────────

  protected initShared(): void {
    this._disposables.push(onPathChange(() => { this.setupChangeListener(); this.setupSourceWatchers(); this.render(); }));
    this._disposables.push(
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('openItemsTracker')) { this.render(); }
      })
    );
    this.setupChangeListener();
    this.setupSourceWatchers();
    this.render();
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  protected tryAction(fn: () => void): void {
    try { fn(); } catch (e) { vscode.window.showErrorMessage(`Open Items Tracker: ${e}`); }
  }

  // ── Demo recording support ─────────────────────────────────────────────────

  /* c8 ignore next 5 -- demo recording only */
  /** Send a demo:* message to the webview (used by automated GIF recording). */
  public postDemoMessage(msg: Record<string, unknown>): void {
    this.getWebview()?.postMessage(msg);
  }

  public dispose(): void {
    this._watcher?.dispose();
    this.disposeSourceWatchers();
    if (this._renderTimer) { clearTimeout(this._renderTimer); }
    while (this._disposables.length) { this._disposables.pop()!.dispose(); }
  }
}

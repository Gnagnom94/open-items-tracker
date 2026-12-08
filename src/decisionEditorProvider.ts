// ── Decision (ADR) editor ────────────────────────────────────────────────────
// Default editor for `decisions/ADR-*.md`: the file is shown parsed — fields,
// sections, the backlog items it governs — and edited in place through its
// TextDocument, so undo/redo and saving are VS Code's own. "Reopen Editor
// With… → Text Editor" still shows the markdown.

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { parseDocument } from './parser';
import { buildRegister, withDecisionFields, withDecisionSection, parseDecision, type DecisionFile } from './decisions';
import { decisionFieldUpdate, locateBacklog, type DecisionField } from './registerActions';
import { applyDocTransform } from './documentEditor';
import { getHtml, computeGitDiff } from './webview/index';
import { readSettings } from './settings';
import { getStoredPath } from './store';
import { DECISION_EDITOR_VIEW_TYPE } from './viewTypes';
import { samePathKey } from './workspaceStore';
import type { ParsedDocument } from './shared/types';

const ADR_FILE_RE = /^ADR-\d{4}/;

const EMPTY_DOC: ParsedDocument = {
  modules: [],
  schemaVersion: 2,
  stats: {
    total: 0, done: 0, open: 0, partial: 0, future: 0, rework: 0, archived: 0,
    counted: 0, completed: 0, pct: 0, evidence: { Impl: 0, Proto: 0, Spec: 0, TBD: 0, none: 0 }, issues: 0,
  },
};

/* c8 ignore start -- VS Code editor plumbing, covered through the bundled dist/ build */
export class DecisionEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = DECISION_EDITOR_VIEW_TYPE;

  constructor(private readonly extensionUri: vscode.Uri) {}

  /** Last decision editor opened — used only by the demo:* recording commands. */
  private static lastPanel: vscode.WebviewPanel | undefined;

  public resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    new DecisionEditorHost(this.extensionUri, panel, document);
    DecisionEditorProvider.lastPanel = panel;
    panel.onDidDispose(() => { if (DecisionEditorProvider.lastPanel === panel) { DecisionEditorProvider.lastPanel = undefined; } });
  }

  /** Send a demo:* message to the last decision editor (automated GIF recording). */
  public postDemoMessage(msg: Record<string, unknown>): void {
    DecisionEditorProvider.lastPanel?.webview.postMessage(msg);
  }
}

class DecisionEditorHost {
  private readonly disposables: vscode.Disposable[] = [];
  private renderTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly panel: vscode.WebviewPanel,
    private readonly document: vscode.TextDocument
  ) {
    panel.webview.options = { enableScripts: true, localResourceRoots: [extensionUri] };
    panel.webview.onDidReceiveMessage(msg => this.handle(msg), null, this.disposables);
    panel.onDidDispose(() => this.dispose(), null, this.disposables);

    // This file, its sibling decisions (inverse links) and the backlog (governed items).
    this.disposables.push(vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document === this.document) { this.render(); }
    }));
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.registerDir(), '*.md'));
    watcher.onDidChange(() => this.scheduleRender());
    watcher.onDidCreate(() => this.scheduleRender());
    watcher.onDidDelete(() => this.scheduleRender());
    this.disposables.push(watcher);
    const backlog = this.backlogPath();
    if (backlog) {
      const backlogWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(backlog), path.basename(backlog)));
      backlogWatcher.onDidChange(() => this.scheduleRender());
      this.disposables.push(backlogWatcher);
    }
    this.render();
  }

  private registerDir(): string {
    return path.dirname(this.document.uri.fsPath);
  }

  private workspaceRoot(): string | undefined {
    return vscode.workspace.getWorkspaceFolder(this.document.uri)?.uri.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  private backlogPath(): string | undefined {
    return locateBacklog(this.document.uri.fsPath, this.workspaceRoot(), getStoredPath(), fs.existsSync);
  }

  private rel(abs: string): string {
    const root = this.workspaceRoot();
    return root ? path.relative(root, abs).split(path.sep).join('/') : abs;
  }

  private scheduleRender(): void {
    if (this.renderTimer) { clearTimeout(this.renderTimer); }
    this.renderTimer = setTimeout(() => this.render(), 150);
  }

  private render(): void {
    const dir = this.registerDir();
    const self = this.document.uri.fsPath;
    // The open document wins over the file on disk: unsaved edits are shown.
    const files: DecisionFile[] = fs.readdirSync(dir)
      .filter(name => ADR_FILE_RE.test(name))
      .map(name => path.join(dir, name))
      .map(abs => ({
        path: this.rel(abs),
        content: samePathKey(abs) === samePathKey(self) ? this.document.getText() : fs.readFileSync(abs, 'utf8'),
      }));
    if (!files.some(f => path.basename(f.path) === path.basename(self))) {
      files.push({ path: this.rel(self), content: this.document.getText() });
    }

    const backlog = this.backlogPath();
    const doc = backlog ? parseDocument(fs.readFileSync(backlog, 'utf8'), backlog) : EMPTY_DOC;
    const register = buildRegister(files, doc.modules, this.rel(dir));
    const current = parseDecision({ path: this.rel(self), content: this.document.getText() });

    this.panel.title = `${current.id} — ${current.title}`;
    this.panel.webview.html = getHtml(
      this.panel.webview, this.extensionUri, doc, readSettings('fontSizeEditor'),
      { hasUndo: true, hasRedo: true }, computeGitDiff(doc, undefined, false, 'clean'),
      true, !!process.env.DEMO_OUTPUT_DIR, register, [], { view: 'decision', decisionId: current.id }
    );
  }

  private edit(transform: (content: string) => string): void {
    applyDocTransform(this.document, lines => transform(lines.join('\n')).split('\n'));
  }

  private handle(msg: { command: string; [key: string]: unknown }): void {
    switch (msg.command) {
      case 'updateDecisionField': {
        const updates = decisionFieldUpdate(String(msg.field) as DecisionField, msg.value);
        if (updates) { this.edit(c => withDecisionFields(c, updates)); }
        break;
      }
      case 'updateDecisionSection':
        this.edit(c => withDecisionSection(c, String(msg.section), String(msg.text ?? '')));
        break;
      case 'openDecisionFile': {
        const root = this.workspaceRoot();
        const target = String(msg.filePath ?? '');
        const abs = root && !path.isAbsolute(target) ? path.join(root, target) : target;
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(abs), msg.asText ? 'default' : DECISION_EDITOR_VIEW_TYPE);
        break;
      }
      case 'openLink': {
        const root = this.workspaceRoot();
        const [file, fragment] = String(msg.target ?? '').split('#');
        const abs = root && !path.isAbsolute(file) ? path.join(root, file) : file;
        if (!fs.existsSync(abs)) { vscode.window.showWarningMessage(`File not found: ${file}`); break; }
        const line = fragment?.match(/^L(\d+)/);
        vscode.window.showTextDocument(vscode.Uri.file(abs), line
          ? { selection: new vscode.Range(Number(line[1]) - 1, 0, Number(line[1]) - 1, 0) }
          : {});
        break;
      }
      case 'revealItem':
        vscode.commands.executeCommand('openItemsTracker.revealItem', { file: this.backlogPath(), itemId: msg.itemId });
        break;
      case 'revealMap':
        vscode.commands.executeCommand('openItemsTracker.revealItem', { file: this.backlogPath(), graphNodeId: msg.graphNodeId });
        break;
    }
  }

  private dispose(): void {
    if (this.renderTimer) { clearTimeout(this.renderTimer); }
    while (this.disposables.length) { this.disposables.pop()!.dispose(); }
  }
}
/* c8 ignore stop */

// ── Custom Editor Provider ───────────────────────────────────────────────────
// Registers the extension as a custom editor for .md files, making it appear
// in the "Reopen Editor With..." menu. Uses CustomEditorHost which overrides
// WebviewHost's I/O methods to use TextDocument + WorkspaceEdit.

import * as vscode from 'vscode';
import { WebviewHost } from './webviewHost';
import { applyDocTransform } from './documentEditor';
import type { LinesTransform } from './fileTransforms';
import type { HistoryState } from './shared/types';
import { BACKLOG_EDITOR_VIEW_TYPE } from './viewTypes';

// ── Provider ─────────────────────────────────────────────────────────────────

export class OpenItemsEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = BACKLOG_EDITOR_VIEW_TYPE;

  /**
   * Last active CustomEditorHost — used exclusively by demo:* recording commands.
   * ⚠️ NOT safe for multi-instance use: only tracks the most recently opened editor.
   * If two custom editors are open (split view), this points to whichever was last opened.
   */
  private static _lastHost: CustomEditorHost | null = null;

  /** Open hosts by document URI, so an item can be focused from elsewhere. */
  private readonly _hosts = new Map<string, CustomEditorHost>();

  constructor(private readonly _extensionUri: vscode.Uri) {}

  /* c8 ignore start -- covered via bundled dist/ code, not out/ test build */
  public resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel
  ): void {
    const host = new CustomEditorHost(this._extensionUri, webviewPanel, document);
    OpenItemsEditorProvider._lastHost = host;
    const key = document.uri.toString();
    this._hosts.set(key, host);
    webviewPanel.onDidDispose(() => {
      if (this._hosts.get(key) === host) { this._hosts.delete(key); }
      if (OpenItemsEditorProvider._lastHost === host) {
        OpenItemsEditorProvider._lastHost = null;
      }
    });
  }
  /* c8 ignore stop */

  /* c8 ignore next 4 -- needs an open Open Items editor for that document */
  /** Bring an item into view in the Open Items editor of `uri`, if one is open. */
  public focusItem(uri: vscode.Uri, itemId: string): void {
    this._hosts.get(uri.toString())?.focusItem(itemId);
  }

  /* c8 ignore next 4 -- needs an open Open Items editor for that document */
  /** Open the 2D Provenance Map tab (optionally centered on `graphNodeId`) in the editor of `uri`. */
  public focusGraphNode(uri: vscode.Uri, graphNodeId?: string): void {
    this._hosts.get(uri.toString())?.focusGraphNode(graphNodeId);
  }

  /* c8 ignore next 4 -- demo recording only */
  /** Send a demo:* message to the active custom editor webview. */
  public postDemoMessage(msg: Record<string, unknown>): void {
    OpenItemsEditorProvider._lastHost?.postDemoMessage(msg);
  }
}

// ── Custom Editor Host ───────────────────────────────────────────────────────
// Extends WebviewHost, overriding I/O methods to use TextDocument instead of fs.

class CustomEditorHost extends WebviewHost {
  private _disposed = false;

  constructor(
    extensionUri: vscode.Uri,
    private readonly _panel: vscode.WebviewPanel,
    private readonly _document: vscode.TextDocument
  ) {
    super(extensionUri);

    this._panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [extensionUri],
    };

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
    this._panel.webview.onDidReceiveMessage(
      msg => this.handleMessage(msg), null, this._disposables
    );

    this.initShared();
  }

  // ── WebviewHost abstract implementations ──────────────────────────────────

  protected getWebview(): vscode.Webview { return this._panel.webview; }
  protected setHtml(html: string): void {
    if (this._disposed) { return; }
    this._panel.webview.html = html;
  }
  protected setTitle(title: string): void {
    if (this._disposed) { return; }
    this._panel.title = title;
  }

  // ── Override: ignore file-selection commands ───────────────────────────────
  // The custom editor is bound to a specific TextDocument — file picking,
  // dropping, clearing, and "use active" are not applicable.

  /* c8 ignore start -- covered via bundled dist/ code */
  protected override handleMessage(msg: { command: string; [key: string]: unknown }): void {
    switch (msg.command) {
      case 'pickFile':
      case 'dropFile':
      case 'clearFile':
      case 'useActiveFile':
        return;
      default:
        super.handleMessage(msg);
    }
  }
  /* c8 ignore stop */

  // ── Override: file resolution is fixed to the TextDocument ─────────────────

  /* c8 ignore next 3 -- covered via bundled dist/ code */
  protected override resolveFile(): string {
    return this._document.uri.fsPath;
  }

  protected override isFixedFile(): boolean { return true; }

  protected override fontSizeKey() { return 'fontSizeEditor' as const; }

  // ── Override: read from TextDocument instead of fs ─────────────────────────

  /* c8 ignore start -- covered via bundled dist/ code */
  protected override readFileContent(): { content: string; filePath: string } {
    return {
      content: this._document.getText(),
      filePath: this._document.uri.fsPath,
    };
  }
  /* c8 ignore stop */

  // ── Override: mutations via WorkspaceEdit ──────────────────────────────────

  /* c8 ignore next 3 -- covered via bundled dist/ code, not out/ test build */
  protected override executeMutation(transform: LinesTransform): void {
    applyDocTransform(this._document, transform);
  }

  // ── Override: undo/redo delegated to VS Code native ───────────────────────

  /* c8 ignore start -- covered via bundled dist/ code, not out/ test build */
  protected override handleUndo(): void {
    // A multi-file action (import, supersede…) is undone as a whole while its files are untouched.
    if (this.lastTransaction?.isCurrent()) { this.track(this.undoTransaction().then(() => undefined)); return; }
    vscode.commands.executeCommand('undo');
  }

  /** The bound document is saved together with multi-file actions, without asking. */
  protected override boundDocumentPath(): string {
    return this._document.uri.fsPath;
  }
  /* c8 ignore stop */

  /* c8 ignore next 3 -- covered via bundled dist/ code, not out/ test build */
  protected override handleRedo(): void {
    vscode.commands.executeCommand('redo');
  }

  /* c8 ignore start -- covered via bundled dist/ code */
  protected override getHistoryState(): HistoryState {
    // VS Code manages the undo stack natively — always report as available.
    // The actual availability is controlled by VS Code's internal state.
    return { hasUndo: true, hasRedo: true };
  }
  /* c8 ignore stop */

  // ── Override: listen to TextDocument changes instead of FileSystemWatcher ──

  /* c8 ignore start -- covered via bundled dist/ code */
  protected override setupChangeListener(): void {
    this._disposables.push(
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document.uri.toString() === this._document.uri.toString()) {
          this.render();
        }
      })
    );
  }
  /* c8 ignore stop */

  // ── Override: initShared without store-based path listening ────────────────
  // The custom editor is bound to a specific document — no need to listen to
  // stored path changes or react to configuration-based path resolution.

  protected override initShared(): void {
    this._disposables.push(
      vscode.workspace.onDidChangeConfiguration(e => {
        /* c8 ignore next -- callback: requires config change during test */
        if (e.affectsConfiguration('openItemsTracker')) { this.render(); }
      })
    );
    this.setupChangeListener();
    this.setupSourceWatchers();
    this.render();
  }

  /* c8 ignore start -- covered via bundled dist/ code */
  /** Scroll to and highlight an item: used when navigating from a decision. */
  public focusItem(itemId: string): void {
    this.focus = { tab: 'items', itemId };
    this.render();
  }

  /** Switch to the 2D Map tab and optionally focus a specific graph node. */
  public focusGraphNode(graphNodeId?: string): void {
    this.focus = { tab: 'map', graphNodeId };
    this.render();
  }
  /* c8 ignore stop */

  // ── Dispose ───────────────────────────────────────────────────────────────

  public override dispose(): void {
    if (this._disposed) { return; }
    this._disposed = true;
    this._panel.dispose();
    super.dispose();
  }
}

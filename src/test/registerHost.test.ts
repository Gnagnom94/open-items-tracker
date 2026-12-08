import * as assert from 'assert';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { WebviewHost } from '../webviewHost';
import { setStoredPath, initStore } from '../store';
import { SCHEMA_V2_MARKER } from '../itemLine';
import { undoRedoManager } from '../undoRedoManager';
import { workspaceStore } from '../workspaceStore';
import type { FileStore } from '../transaction';
import { refreshIndexFor } from '../extension';

// ── Host bound to a temporary workspace ──────────────────────────────────────

class RegisterTestHost extends WebviewHost {
  public lastHtml = '';
  public renders = 0;
  public root: string | undefined;
  public failWrites = false;

  protected getWebview(): vscode.Webview | undefined {
    return { asWebviewUri: (u: vscode.Uri) => u, cspSource: 'x' } as unknown as vscode.Webview;
  }
  protected setHtml(html: string): void { this.lastHtml = html; this.renders++; }
  protected override workspaceRoot(): string | undefined { return this.root; }
  protected override fileStore(): FileStore {
    if (!this.failWrites) { return super.fileStore(); }
    return { read: p => workspaceStore.read(p), write: () => { throw new Error('disk full'); }, remove: () => undefined };
  }

  public msg(m: { command: string;[key: string]: unknown }): void { this.handleMessage(m); }
  public settle(): Promise<void> { return this.pending; }
  public testRender(): Promise<void> { return this.render(); }
  public testRegisterDir(): string | undefined { return this.resolveRegisterDir(); }
  public testRegisterFiles() { return this.readRegisterFiles(); }
  public testInboxDocs() { return this.readInboxDocs(); }
  public testRel(p: string): string { return this.rel(p); }
  public testWorkspaceRootDefault(): string | undefined { return super.workspaceRoot(); }
  public testHistory() { return this.getHistoryState(); }
  public testUndoTransaction() { return this.undoTransaction(); }
  public testWatchers(): void { this.setupSourceWatchers(); }
  public testScheduleRender(): void { this.scheduleRender(); }
  public testInitShared(): void { this.initShared(); }
  public testBoundDocument() { return this.boundDocumentPath(); }
  public initData(): Record<string, unknown> {
    const m = this.lastHtml.match(/window\.__INIT_DATA__ = (.*);\n/);
    return m ? JSON.parse(m[1]) : {};
  }
}

const BACKLOG = [
  SCHEMA_V2_MARKER,
  '# Open Items',
  '',
  '## 📋 Modulo 1',
  '- [x] ~~**RF-1.2: Fatto**~~ — `Impl` · ADR-0001 · done (2026-09-17).',
  '- [ ] **RF-1.3: Da rivedere** — `Proto` · ADR-0001 · nota',
  '',
  '## 🗄️ Archivio',
  '- [ ] ~~**RF-1.9: Vecchio**~~ ⛔ — `Proto` · ADR-0001',
].join('\n');

const CALL_ROW = '| Predisporre istanza di collaudo | Matteo | High | 2026-09-30 | Pending |';
const CALL = ['# Call', '## 3. Action Items', '| Task / Action | Owner | Priority | Due Date | Status |', '|---|---|---|---|---|', CALL_ROW].join('\n');
const DIARY = ['# Entry', '## Open Items', '- [ ] Ricevere il glossario ufficiale'].join('\n');

function adr(id: string, title: string, status = 'accepted', supersedes: string[] = []): string {
  return [
    '---', `id: ${id}`, `title: ${title}`, `status: ${status}`, 'date: 2026-09-17',
    'source: docs/calls/reorganized/2026-09-17_call.md', `supersedes: [${supersedes.join(', ')}]`,
    '---', `# ${id} — ${title}`, '', '## Contesto', 'ctx', '',
  ].join('\n');
}

suite('Decision register and inbox — host', () => {

  let ext: vscode.Extension<unknown>;
  let host: RegisterTestHost;
  let root: string;
  let backlogPath: string;
  let decisionsDir: string;
  let callPath: string;
  let diaryPath: string;

  suiteSetup(async () => {
    ext = vscode.extensions.getExtension('Gnagnom94.open-items-tracker')!;
    await ext.activate();
    const state = new Map<string, unknown>();
    initStore({
      workspaceState: {
        get: <T>(k: string): T | undefined => state.get(k) as T | undefined,
        update: (k: string, v: unknown) => { if (v === undefined) { state.delete(k); } else { state.set(k, v); } return Promise.resolve(); },
      },
    } as never);
  });

  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oit-reg-'));
    decisionsDir = path.join(root, 'docs', 'decisions');
    fs.mkdirSync(decisionsDir, { recursive: true });
    fs.mkdirSync(path.join(root, 'docs', 'calls', 'reorganized'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs', 'diary', '2026-09-17', 'me'), { recursive: true });

    backlogPath = path.join(root, 'docs', 'open-items.md');
    callPath = path.join(root, 'docs', 'calls', 'reorganized', '2026-09-17_call.md');
    diaryPath = path.join(root, 'docs', 'diary', '2026-09-17', 'me', '10-00_entry.md');
    fs.writeFileSync(backlogPath, BACKLOG, 'utf8');
    fs.writeFileSync(callPath, CALL, 'utf8');
    fs.writeFileSync(diaryPath, DIARY, 'utf8');
    fs.writeFileSync(path.join(decisionsDir, 'ADR-0001-baseline.md'), adr('ADR-0001', 'Baseline'), 'utf8');
    fs.writeFileSync(path.join(decisionsDir, 'not-an-adr.md'), '# ignored', 'utf8');

    host = new RegisterTestHost(ext.extensionUri);
    host.root = root;
    setStoredPath(backlogPath);
  });

  teardown(() => {
    host.dispose();
    setStoredPath(undefined);
    // Windows can still hold a handle on a just-written file; cleanup must never fail the suite.
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* */ }
  });

  const backlog = (): string => fs.readFileSync(backlogPath, 'utf8');
  const decisionFile = (prefix: string): string => {
    const name = fs.readdirSync(decisionsDir).find(f => f.startsWith(prefix))!;
    return fs.readFileSync(path.join(decisionsDir, name), 'utf8');
  };
  const run = async (m: { command: string;[key: string]: unknown }): Promise<void> => { host.msg(m); await host.settle(); };

  // ── discovery ──────────────────────────────────────────────────────────────

  test('resolveRegisterDir — prefers decisions/ next to the backlog', () => {
    assert.strictEqual(host.testRegisterDir(), path.join(root, 'docs', 'decisions'));
    const nested = path.join(root, 'backlog');
    fs.mkdirSync(path.join(nested, 'decisions'), { recursive: true });
    const moved = path.join(nested, 'open-items.md');
    fs.writeFileSync(moved, BACKLOG, 'utf8');
    setStoredPath(moved);
    assert.strictEqual(host.testRegisterDir(), path.join(nested, 'decisions'));
  });

  test('readRegisterFiles and readInboxDocs — ADR files only; call minutes and diary entries', () => {
    assert.deepStrictEqual(host.testRegisterFiles().map(f => f.path), ['docs/decisions/ADR-0001-baseline.md']);
    assert.deepStrictEqual(host.testInboxDocs().map(d => d.path).sort(), [
      'docs/calls/reorganized/2026-09-17_call.md',
      'docs/diary/2026-09-17/me/10-00_entry.md',
    ]);
  });

  test('without a workspace root: no inbox, absolute paths, default root resolution', () => {
    host.root = undefined;
    assert.deepStrictEqual(host.testInboxDocs(), []);
    assert.strictEqual(host.testRel('/abs/path.md'), '/abs/path.md');
    const expected = typeof vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    assert.strictEqual(typeof host.testWorkspaceRootDefault(), expected);
    setStoredPath(undefined);
    assert.strictEqual(typeof host.testWorkspaceRootDefault(), expected);
    assert.strictEqual(host.testBoundDocument(), undefined);
  });

  test('render — register, inbox and focus reach the webview payload; focus is consumed', async () => {
    await host.testRender();
    assert.ok(host.lastHtml.includes('ADR-0001'));
    assert.ok(host.lastHtml.includes('Predisporre istanza di collaudo'));
    assert.ok(host.lastHtml.includes('Ricevere il glossario ufficiale'));
    assert.strictEqual(host.initData().focus, undefined);
  });

  // ── decisions ──────────────────────────────────────────────────────────────

  test('createDecision — file, index and item link, then the detail opens', async () => {
    await run({
      command: 'createDecision', title: 'Totem con PIN', date: '2026-09-18',
      source: 'docs/calls/reorganized/2026-09-17_call.md',
      rawLine: '- [ ] **RF-1.3: Da rivedere** — `Proto` · ADR-0001 · nota',
    });
    assert.ok(decisionFile('ADR-0002').includes('title: Totem con PIN'));
    const index = fs.readFileSync(path.join(decisionsDir, 'README.md'), 'utf8');
    assert.ok(index.includes('| [ADR-0002](ADR-0002-totem-con-pin.md) | Totem con PIN | accepted | 2026-09-18 |'));
    assert.ok(backlog().includes('- [ ] **RF-1.3: Da rivedere** — `Proto` · ADR-0002 · nota'));
    assert.deepStrictEqual(host.initData().focus, { tab: 'decisions', decisionId: 'ADR-0002' });
  });

  test('createDecision — defaults and superseding in one step', async () => {
    await run({ command: 'createDecision', supersedes: 'ADR-0001', status: 'proposed', context: 'c', decision: 'd' });
    const created = decisionFile('ADR-0002');
    assert.ok(created.includes('title: Nuova decisione'));
    assert.ok(created.includes('status: proposed'));
    assert.ok(created.includes('supersedes: [ADR-0001]'));
    assert.ok(decisionFile('ADR-0001').includes('status: superseded'));
  });

  test('actions without a resolvable backlog or register are no-ops', async () => {
    host.root = undefined;
    setStoredPath(undefined);
    await run({ command: 'createDecision', title: 'X' });
    await run({ command: 'supersedeDecision', oldId: 'ADR-0001', newTitle: 'Y' });
    await run({ command: 'updateDecisionField', id: 'ADR-0001', field: 'title', value: 'Z' });
    await run({ command: 'updateDecisionSection', id: 'ADR-0001', section: 'context', text: 'Z' });
    await run({ command: 'importInboxEntry', parentRawLine: '## 📋 Modulo 1', text: 'X' });
    await run({ command: 'resolveInboxEntry', sourcePath: 'x.md', rawLine: 'x' });
    assert.deepStrictEqual(fs.readdirSync(decisionsDir).sort(), ['ADR-0001-baseline.md', 'not-an-adr.md']);
  });

  test('supersedeDecision — existing replacement; selected items move to rework', async () => {
    fs.writeFileSync(path.join(decisionsDir, 'ADR-0002-nuova.md'), adr('ADR-0002', 'Nuova'), 'utf8');
    await run({
      command: 'supersedeDecision', oldId: 'ADR-0001', newId: 'ADR-0002',
      itemRawLines: ['- [ ] **RF-1.3: Da rivedere** — `Proto` · ADR-0001 · nota'], delta: 'Oggi: vecchio → Target: nuovo',
    });
    assert.ok(decisionFile('ADR-0001').includes('status: superseded'));
    assert.ok(decisionFile('ADR-0002').includes('supersedes: [ADR-0001]'));
    assert.ok(backlog().includes('- [ ] **RF-1.3: Da rivedere** ♻️ — `Proto` · ADR-0001 → ADR-0002 · Oggi: vecchio → Target: nuovo'));
    assert.ok(backlog().includes('- [x] ~~**RF-1.2: Fatto**~~ — `Impl` · ADR-0001'), 'unselected items untouched');
  });

  test('supersedeDecision — with a new decision; invalid requests ignored', async () => {
    await run({ command: 'supersedeDecision', oldId: 'ADR-0001', newTitle: 'Totem' });
    assert.ok(decisionFile('ADR-0002').includes('supersedes: [ADR-0001]'));
    assert.deepStrictEqual(host.initData().focus, { tab: 'decisions', decisionId: 'ADR-0002' });

    const before = fs.readdirSync(decisionsDir).length;
    await run({ command: 'supersedeDecision', oldId: 'ADR-0001' });
    await run({ command: 'supersedeDecision', oldId: 'ADR-0001', newId: 'ADR-0001' });
    assert.strictEqual(fs.readdirSync(decisionsDir).length, before);
  });

  test('updateDecisionField and updateDecisionSection write the ADR and the index', async () => {
    await run({ command: 'updateDecisionField', id: 'ADR-0001', field: 'title', value: 'Baseline rivista' });
    await run({ command: 'updateDecisionField', id: 'ADR-0001', field: 'scopeChange', value: true });
    await run({ command: 'updateDecisionSection', id: 'ADR-0001', section: 'decision', text: 'Si parte dalla proposta' });
    const file = decisionFile('ADR-0001');
    assert.ok(file.includes('title: Baseline rivista'));
    assert.ok(file.includes('# ADR-0001 — Baseline rivista'));
    assert.ok(file.includes('scope_change: true'));
    assert.ok(file.includes('## Decisione\nSi parte dalla proposta'));
    assert.ok(fs.readFileSync(path.join(decisionsDir, 'README.md'), 'utf8').includes('Baseline rivista'));
    await run({ command: 'updateDecisionField', id: 'ADR-0404', field: 'title', value: 'x' });
  });

  // ── inbox ──────────────────────────────────────────────────────────────────

  test('importInboxEntry — item plus back-reference; focus stays on the inbox', async () => {
    await run({
      command: 'importInboxEntry', parentRawLine: '## 📋 Modulo 1', text: 'Predisporre istanza di collaudo',
      itemId: 'RF-1.4', sourcePath: 'docs/calls/reorganized/2026-09-17_call.md', sourceLabel: '2026-09-17_call',
      rawLine: CALL_ROW, kind: 'call',
    });
    assert.ok(backlog().includes('- [ ] **RF-1.4: Predisporre istanza di collaudo** — `Spec` · da [2026-09-17_call](docs/calls/reorganized/2026-09-17_call.md)'));
    assert.ok(fs.readFileSync(callPath, 'utf8').includes('| Pending → RF-1.4 |'));
    assert.deepStrictEqual(host.initData().focus, { tab: 'inbox' });
  });

  test('resolveInboxEntry — link a diary entry to an item, discard a call row', async () => {
    await run({ command: 'resolveInboxEntry', sourcePath: 'docs/diary/2026-09-17/me/10-00_entry.md', rawLine: '- [ ] Ricevere il glossario ufficiale', kind: 'diary', itemId: 'RF-1.3' });
    assert.ok(fs.readFileSync(diaryPath, 'utf8').includes('- [ ] Ricevere il glossario ufficiale → RF-1.3'));
    await run({ command: 'resolveInboxEntry', sourcePath: 'docs/calls/reorganized/2026-09-17_call.md', rawLine: CALL_ROW });
    assert.ok(fs.readFileSync(callPath, 'utf8').includes('| Pending → — |'));
    assert.strictEqual(backlog(), BACKLOG, 'resolving never touches the backlog');
  });

  // ── undo ───────────────────────────────────────────────────────────────────

  test('undo reverts a multi-file action as a whole, then falls back to per-file undo', async () => {
    await run({
      command: 'importInboxEntry', parentRawLine: '## 📋 Modulo 1', text: 'Predisporre istanza di collaudo',
      itemId: 'RF-1.4', sourcePath: 'docs/calls/reorganized/2026-09-17_call.md', rawLine: CALL_ROW, kind: 'call',
    });
    assert.strictEqual(host.testHistory().hasUndo, true);
    await run({ command: 'undo' });
    assert.strictEqual(backlog(), BACKLOG);
    assert.strictEqual(fs.readFileSync(callPath, 'utf8'), CALL);
    assert.strictEqual(await host.testUndoTransaction(), false, 'nothing left to undo');
  });

  test('undo of a created decision deletes the new file and the index it created', async () => {
    await run({ command: 'createDecision', title: 'Temporanea' });
    await run({ command: 'undo' });
    assert.deepStrictEqual(fs.readdirSync(decisionsDir).sort(), ['ADR-0001-baseline.md', 'not-an-adr.md']);
  });

  test('a transaction whose files changed afterwards is not undone blindly', async () => {
    await run({ command: 'createDecision', title: 'Cambiata dopo' });
    const created = path.join(decisionsDir, 'ADR-0002-cambiata-dopo.md');
    fs.writeFileSync(created, 'edited by hand', 'utf8');
    undoRedoManager.clearAll(backlogPath);
    assert.strictEqual(host.testHistory().hasUndo, false);
    await run({ command: 'undo' });
    assert.strictEqual(fs.readFileSync(created, 'utf8'), 'edited by hand', 'per-file undo has nothing to do here');

    await run({ command: 'createDecision', title: 'Ancora' });
    fs.writeFileSync(path.join(decisionsDir, 'ADR-0003-ancora.md'), 'changed', 'utf8');
    assert.strictEqual(await host.testUndoTransaction(), false);
  });

  // ── misc ───────────────────────────────────────────────────────────────────

  test('openDecisionFile — as text, in the decision editor, or missing', async () => {
    await run({ command: 'openDecisionFile', filePath: 'docs/decisions/ADR-0001-baseline.md', asText: true });
    await run({ command: 'openDecisionFile', filePath: path.join(decisionsDir, 'ADR-0001-baseline.md') });
    await run({ command: 'openDecisionFile', filePath: 'docs/decisions/missing.md' });
    await run({ command: 'openDecisionFile' });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('markRework and setItemDecisions stay single-file edits', () => {
    host.msg({ command: 'markRework', rawLine: '- [ ] **RF-1.3: Da rivedere** — `Proto` · ADR-0001 · nota', fromId: 'ADR-0001', toId: 'ADR-0002' });
    assert.ok(backlog().includes('♻️ — `Proto` · ADR-0001 → ADR-0002 · nota'));
    host.msg({ command: 'setItemDecisions', rawLine: '- [x] ~~**RF-1.2: Fatto**~~ — `Impl` · ADR-0001 · done (2026-09-17).', adrRefs: ['ADR-0007'] });
    assert.ok(backlog().includes('- [x] ~~**RF-1.2: Fatto**~~ — `Impl` · ADR-0007 · done (2026-09-17).'));
    host.msg({ command: 'setItemDecisions', rawLine: '- [x] ~~**RF-1.2: Fatto**~~ — `Impl` · ADR-0007 · done (2026-09-17).' });
    assert.ok(backlog().includes('- [x] ~~**RF-1.2: Fatto**~~ — `Impl` · done (2026-09-17).'));
    host.msg({ command: 'markRework', rawLine: 'nope' });
    host.msg({ command: 'setItemDecisions' });
  });

  test('source watchers and debounced render: one render for a burst of changes', async () => {
    host.testWatchers();
    host.testWatchers();
    host.root = undefined;
    host.testWatchers();
    host.root = root;
    const before = host.renders;
    host.testScheduleRender();
    host.testScheduleRender();
    host.testScheduleRender();
    const deadline = Date.now() + 2000;
    while (host.renders === before && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 50));
    }
    // Wait past another debounce window to verify no extra renders fire
    await new Promise(r => setTimeout(r, 250));
    assert.strictEqual(host.renders, before + 1);
  });

  test('dispose clears a pending debounced render', async () => {
    host.testScheduleRender();
    host.dispose();
    const after = host.renders;
    await new Promise(r => setTimeout(r, 250));
    assert.strictEqual(host.renders, after, 'no render after dispose');
  });

  test('initShared wires the source watchers and renders', async () => {
    host.testInitShared();
    await new Promise(r => setTimeout(r, 400));
    assert.ok(host.lastHtml.includes('ADR-0001'));
  });

  test('refreshIndexFor — saving an ADR rewrites a generated index, nothing else', async () => {
    const adrPath = path.join(decisionsDir, 'ADR-0001-baseline.md');
    const indexPath = path.join(decisionsDir, 'README.md');
    assert.strictEqual(await refreshIndexFor(backlogPath), false, 'not an ADR file');
    assert.strictEqual(await refreshIndexFor(adrPath), false, 'no generated index yet');

    await run({ command: 'createDecision', title: 'Genera indice' });
    fs.writeFileSync(adrPath, adr('ADR-0001', 'Titolo cambiato a mano'), 'utf8');
    assert.strictEqual(await refreshIndexFor(adrPath), true);
    assert.ok(fs.readFileSync(indexPath, 'utf8').includes('Titolo cambiato a mano'));
    assert.strictEqual(await refreshIndexFor(adrPath), false, 'already up to date');
  });

  test('revealItem opens the backlog in the Open Items editor; the ADR editor opens ADR files', async () => {
    await vscode.commands.executeCommand('openItemsTracker.revealItem', { file: backlogPath, itemId: 'RF-1.3' });
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(tab && tab.input instanceof vscode.TabInputCustom);
    assert.strictEqual((tab!.input as vscode.TabInputCustom).viewType, 'openItemsTracker.markdownEditor');

    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(decisionsDir, 'ADR-0001-baseline.md')));
    const adrTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(adrTab && adrTab.input instanceof vscode.TabInputCustom, 'ADR files open in the decision editor by default');
    assert.strictEqual((adrTab!.input as vscode.TabInputCustom).viewType, 'openItemsTracker.decisionEditor');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('errors in an action surface as a message instead of an unhandled rejection', async () => {
    host.failWrites = true;
    host.msg({ command: 'createDecision', title: 'Fallisce' });
    await host.settle();
    assert.deepStrictEqual(fs.readdirSync(decisionsDir).sort(), ['ADR-0001-baseline.md', 'not-an-adr.md']);
  });
});

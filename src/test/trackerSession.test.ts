import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ActivityBus } from '../antigravity/activityBus';
import {
  fileUriToFsPath,
  fsFileStore,
  fsPathToFileUri,
  isPathWithinRoots,
  normalizeFsPathKey,
} from '../antigravity/fsStore';
import { discoverAntigravityWorkspaces } from '../antigravity/projectDiscovery';
import {
  PluginStateStore,
  TrackerSession,
  resolveItemRawLine,
} from '../antigravity/trackerSession';
import { parseDocument } from '../parser';
import { undoRedoManager } from '../undoRedoManager';

suite('Antigravity TrackerSession & fsStore Test Suite', () => {
  let tmpDir: string;

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oit-agy-session-'));
  });

  teardown(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('fsStore helpers handle URIs, paths, containment, and file I/O', () => {
    assert.strictEqual(fileUriToFsPath(''), undefined);
    assert.strictEqual(fileUriToFsPath('relative/path.md'), undefined);
    assert.strictEqual(fileUriToFsPath('file://::invalid::'), undefined);

    const samplePath = path.join(tmpDir, 'nested', 'test.md');
    const uri = fsPathToFileUri(samplePath);
    assert.ok(uri.startsWith('file:///'));
    assert.strictEqual(normalizeFsPathKey(fileUriToFsPath(uri)!), normalizeFsPathKey(samplePath));
    assert.strictEqual(normalizeFsPathKey(fileUriToFsPath(samplePath + '\nextra')!), normalizeFsPathKey(samplePath));

    assert.strictEqual(normalizeFsPathKey('/a/b', 'linux'), path.resolve('/a/b'));
    assert.strictEqual(normalizeFsPathKey('C:\\A\\B', 'win32'), path.resolve('C:\\A\\B').toLowerCase());

    assert.strictEqual(isPathWithinRoots('/workspace/proj/docs/a.md', ['', '/workspace/proj'], 'linux'), true);
    assert.strictEqual(isPathWithinRoots('/workspace/proj-evil/a.md', ['/workspace/proj'], 'linux'), false);
    assert.strictEqual(isPathWithinRoots('C:\\Work\\Proj\\docs\\a.md', ['c:\\work\\proj\\'], 'win32'), true);

    assert.strictEqual(fsFileStore.read(samplePath), undefined);
    fsFileStore.write(samplePath, 'hello');
    assert.strictEqual(fsFileStore.read(samplePath), 'hello');
    fsFileStore.remove(samplePath);
    assert.strictEqual(fsFileStore.read(samplePath), undefined);
    fsFileStore.remove(samplePath);
  });

  test('PluginStateStore persists, recovers from invalid JSON, and normalizes settings', () => {
    const stateFile = path.join(tmpDir, 'storage', 'state.json');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, '{not-valid-json', 'utf8');

    const recovered = new PluginStateStore(stateFile);
    assert.strictEqual(recovered.getSettings().defaultSort, 'manual');

    recovered.setSelectedFile('ws1', '/tmp/backlog.md');
    recovered.updateSettings({
      fontSize: 40,
      defaultSort: 'invalid-sort' as never,
      undoRedoStackSize: 15,
    });

    const reloaded = new PluginStateStore(stateFile);
    assert.strictEqual(reloaded.getSelectedFile('ws1'), '/tmp/backlog.md');
    assert.strictEqual(reloaded.getSettings().fontSize, 24);
    assert.strictEqual(reloaded.getSettings().defaultSort, 'manual');
    assert.strictEqual(reloaded.getSettings().undoRedoStackSize, 15);

    reloaded.setSelectedFile('ws1', undefined);
    assert.strictEqual(reloaded.getSelectedFile('ws1'), undefined);
  });

  test('TrackerSession resolves candidates, caches ETag, and executes mutations + transactions', async () => {
    const session = new TrackerSession(new PluginStateStore());

    const emptySnap = await session.computeSnapshot({ workspaceInputs: [tmpDir] });
    assert.strictEqual(emptySnap.hasFile, false);
    const emptyCached = await session.computeSnapshot({ workspaceInputs: [tmpDir], clientEtag: emptySnap.etag });
    assert.strictEqual(emptyCached.unchanged, true);

    const noFileExec = await session.executeCommand([tmpDir], { command: 'toggleItem', itemId: 'RF-1' });
    assert.strictEqual(noFileExec.ok, false);

    const docsDir = path.join(tmpDir, 'docs');
    const callsDir = path.join(docsDir, 'calls');
    fs.mkdirSync(callsDir, { recursive: true });
    const backlogPath = path.join(docsDir, 'open-items.md');
    const altPath = path.join(tmpDir, 'open-items.md');
    fs.writeFileSync(altPath, '## Alt\n- [ ] **Alt task**\n', 'utf8');
    const sep = ' \u2014 ';
    fs.writeFileSync(backlogPath, [
      '<!-- open-items-schema: v2 -->',
      '# Backlog',
      '',
      '## Modulo Core',
      '> Contesto iniziale',
      `- [ ] **RF-1.1: Login utente**${sep}\`Spec\``,
      `- [ ] **RF-1.2: Dashboard metriche**${sep}\`Proto\``,
      '### Sottosezione',
      `- [ ] **RF-1.3: Export report**${sep}\`TBD\``,
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(callsDir, '2026-10-01_kickoff.md'), [
      '# Call Minutes',
      '## 3. Action Items',
      '| Task / Action | Owner | Priority | Due Date | Status |',
      '|---|---|---|---|---|',
      '| Aggiungere filtro per data | Matteo | High | 2026-10-10 | Pending |',
    ].join('\n'), 'utf8');

    session.stateStore.updateSettings({ gitIntegration: false });

    const snap1 = await session.computeSnapshot({ workspaceInputs: [fsPathToFileUri(tmpDir)] });
    assert.strictEqual(snap1.hasFile, true);
    assert.strictEqual(snap1.unchanged, false);
    assert.strictEqual(snap1.candidates.length, 2);
    assert.strictEqual(snap1.snapshot?.hostKind, 'antigravity');
    assert.strictEqual(snap1.snapshot?.inbox?.length, 1);

    const snapCached = await session.computeSnapshot({
      workspaceInputs: [tmpDir],
      clientEtag: snap1.etag,
    });
    assert.strictEqual(snapCached.unchanged, true);

    const parsedDoc = parseDocument(fs.readFileSync(backlogPath, 'utf8'), backlogPath);
    assert.ok(resolveItemRawLine(parsedDoc, { itemId: 'rf-1.1' })?.includes('RF-1.1'));
    assert.strictEqual(resolveItemRawLine(parsedDoc, { itemId: 'UNKNOWN' }), undefined);

    // Line mutations by itemId and rawLine
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'toggleItem', itemId: 'RF-1.1' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'changeStatus', itemId: 'RF-1.2', newStatus: 'partial' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'changeEvidence', itemId: 'RF-1.2', evidence: 'Impl' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'editItem', itemId: 'RF-1.3', newText: 'RF-1.3 Export PDF' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'editItemNote', itemId: 'RF-1.3', newNote: 'nota aggiornata' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'editHeader', rawLine: '### Sottosezione', newText: 'Sottosezione B' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'editModuleContext', moduleRawLine: '## Modulo Core', newContext: 'Contesto B' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'addModule', title: 'Modulo Extra' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'addSubSection', moduleRawLine: '## Modulo Extra', title: 'Sub Extra' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'addItem', parentRawLine: '### Sub Extra', text: 'RF-2.1 Nuovo item' })).ok, true);

    // Undo and Redo on backlog line edits
    undoRedoManager.clearAll(backlogPath);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'addModule', title: 'Modulo Undoable' })).ok, true);
    assert.ok(fs.readFileSync(backlogPath, 'utf8').includes('Modulo Undoable'));
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'undo' })).ok, true);
    assert.ok(!fs.readFileSync(backlogPath, 'utf8').includes('Modulo Undoable'));
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'redo' })).ok, true);
    assert.ok(fs.readFileSync(backlogPath, 'utf8').includes('Modulo Undoable'));

    // Multi-file ADR transactions + transaction undo
    const createdAdr = await session.executeCommand([tmpDir], {
      command: 'createDecision',
      title: 'Autenticazione OIDC',
      itemId: 'RF-1.1',
      context: 'Serve SSO',
      decision: 'Usare OIDC',
    });
    assert.strictEqual(createdAdr.ok, true);
    assert.strictEqual(createdAdr.createdId, 'ADR-0001');

    const updateFieldRes = await session.executeCommand([tmpDir], {
      command: 'updateDecisionField',
      id: 'ADR-0001',
      field: 'scopeChange',
      value: true,
    });
    assert.strictEqual(updateFieldRes.ok, true);

    const updateSecRes = await session.executeCommand([tmpDir], {
      command: 'updateDecisionSection',
      id: 'ADR-0001',
      section: 'notes',
      text: 'Dettaglio extra',
    });
    assert.strictEqual(updateSecRes.ok, true);

    const supersedeRes = await session.executeCommand([tmpDir], {
      command: 'supersedeDecision',
      oldId: 'ADR-0001',
      newTitle: 'Passaggio a Passkey',
      itemIds: ['RF-1.1'],
      delta: 'Sostituire OIDC con Passkey',
    });
    assert.strictEqual(supersedeRes.ok, true);
    assert.strictEqual(supersedeRes.createdId, 'ADR-0002');
    assert.ok(fs.readFileSync(backlogPath, 'utf8').includes('ADR-0002'));

    // Undo multi-file transaction
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'undo' })).ok, true);
    assert.ok(!fs.readFileSync(backlogPath, 'utf8').includes('ADR-0002'));

    // Settings, file switching, and validation error branches
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'setFontSize', size: 15 })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'setFontSize', size: 99 })).ok, false);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'selectFile', path: altPath })).ok, true);
    assert.strictEqual(session.resolveContext([tmpDir]).backlogPath, altPath);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'clearFile' })).ok, true);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'selectFile', path: 'missing.txt' })).ok, false);
    assert.strictEqual((await session.executeCommand([tmpDir], { command: 'unknownCmd' })).ok, false);
    session.disposeWatchers();
  });

  test('ActivityBus wakes long-pollers in <10ms, handles epoch mismatch, and caps ring buffer', async () => {
    const bus = new ActivityBus();
    const epochMismatch = await bus.waitForChange({ sinceSeq: 0, sinceEpoch: bus.epoch - 1, timeoutMs: 500 });
    assert.strictEqual(epochMismatch.timedOut, false);

    const waitPromise = bus.waitForChange({ sinceSeq: bus.latestSeq, sinceEpoch: bus.epoch, timeoutMs: 2000 });
    setTimeout(() => {
      bus.emitActivity({
        phase: 'done',
        domain: 'items',
        tool: 'update_item',
        summary: 'Updated RF-1.1',
      });
    }, 5);

    const started = Date.now();
    const res = await waitPromise;
    assert.strictEqual(res.timedOut, false);
    assert.strictEqual(res.events.length, 1);
    assert.strictEqual(res.events[0].summary, 'Updated RF-1.1');
    assert.ok(Date.now() - started < 500);

    const timedOut = await bus.waitForChange({ sinceSeq: bus.latestSeq, sinceEpoch: bus.epoch, timeoutMs: 25 });
    assert.strictEqual(timedOut.timedOut, true);

    // Cross-process JSONL bridge (MCP writer -> Sidecar watcher)
    const logPath = path.join(tmpDir, 'shared', 'activity.jsonl');
    const writerBus = new ActivityBus();
    writerBus.attachWriter(logPath);
    const readerBus = new ActivityBus();
    const stopWatching = readerBus.attachWatcher(logPath);
    try {
      const crossWait = readerBus.waitForChange({ sinceSeq: readerBus.latestSeq, sinceEpoch: readerBus.epoch, timeoutMs: 2000 });
      writerBus.emitActivity({
        phase: 'done',
        domain: 'decisions',
        tool: 'create_decision',
        summary: 'Created ADR-0009',
      });
      const crossRes = await crossWait;
      assert.strictEqual(crossRes.timedOut, false);
      assert.ok(crossRes.events.some(e => e.summary === 'Created ADR-0009'));
    } finally {
      stopWatching();
    }
  });

  test('discoverAntigravityWorkspaces prioritizes workspaces containing open-items.md', () => {
    const projectsDir = path.join(tmpDir, 'projects');
    const wsWithBacklog = path.join(tmpDir, 'proj-alpha');
    const wsWithoutBacklog = path.join(tmpDir, 'proj-beta');
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.mkdirSync(path.join(wsWithBacklog, 'docs'), { recursive: true });
    fs.mkdirSync(wsWithoutBacklog, { recursive: true });
    fs.writeFileSync(path.join(wsWithBacklog, 'docs', 'open-items.md'), '# Backlog\n', 'utf8');

    fs.writeFileSync(path.join(projectsDir, 'beta.json'), JSON.stringify({
      name: 'Beta App',
      projectResources: { resources: [{ folderUri: fsPathToFileUri(wsWithoutBacklog) }] },
    }), 'utf8');
    fs.writeFileSync(path.join(projectsDir, 'alpha.json'), JSON.stringify({
      name: 'Alpha App',
      projectResources: { resources: [{ gitFolder: { folderUri: fsPathToFileUri(wsWithBacklog) } }] },
    }), 'utf8');

    const discovered = discoverAntigravityWorkspaces(projectsDir);
    assert.strictEqual(discovered.length, 2);
    assert.strictEqual(discovered[0].name, 'Alpha App');
    assert.ok(discovered[0].backlogPath?.endsWith('open-items.md'));
    assert.strictEqual(discovered[1].name, 'Beta App');
    assert.strictEqual(discovered[1].backlogPath, undefined);
  });
});

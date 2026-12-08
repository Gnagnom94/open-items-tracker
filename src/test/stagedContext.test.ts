import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ActivityBus } from '../antigravity/activityBus';
import { formatPieceForModelContext, resolvePieceMarkdown, StagedContextStore } from '../antigravity/stagedContextStore';
import { PluginStateStore, TrackerSession } from '../antigravity/trackerSession';

suite('Staged @ Context, Micro-Sections & PreInvocation Consumption Test Suite', () => {
  let tmpDir: string;
  let stagedFile: string;
  let session: TrackerSession;
  let store: StagedContextStore;

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oit-staged-ctx-'));
    stagedFile = path.join(tmpDir, 'plugin_data', 'staged-context.json');

    const stateStore = new PluginStateStore(path.join(tmpDir, 'plugin_data', 'state.json'));
    stateStore.updateSettings({ gitIntegration: false });
    session = new TrackerSession(stateStore);
    store = session.stagedContextStore;

    const docsDir = path.join(tmpDir, 'docs');
    const decisionsDir = path.join(docsDir, 'decisions');
    const callsDir = path.join(docsDir, 'calls');
    fs.mkdirSync(decisionsDir, { recursive: true });
    fs.mkdirSync(callsDir, { recursive: true });

    const sep = ' \u2014 ';
    fs.writeFileSync(path.join(docsDir, 'open-items.md'), [
      '<!-- open-items-schema: v2 -->',
      '# Open Items',
      '',
      '## Module A: Core API',
      '> Foundation layer for REST endpoints.',
      '### AUTHENTICATION & AUTHORIZATION',
      `- [ ] **FR-API-004: API key support for machine-to-machine calls**${sep}\`Spec\` \u00b7 ADR-0001 \u00b7 Requires \`rest_framework_api_key\`.`,
      '### DATA ENDPOINTS',
      `- [ ] **FR-API-008: Bulk status update**${sep}\`Spec\` \u00b7 ADR-0001 \u00b7 Batch endpoint.`,
      `- [ ] **FR-API-009: OpenAPI 3.0 schema auto-generation**${sep}\`Spec\` \u00b7 ADR-0001`,
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(decisionsDir, 'ADR-0001-api-auth.md'), [
      '---',
      'id: ADR-0001',
      'status: accepted',
      'date: 2026-10-10',
      '---',
      `# ADR-0001${sep}Strategia Autenticazione API`,
      '',
      '## Contesto',
      'Servizi interni ed esterni devono invocare le API REST.',
      '',
      '## Decisione',
      'Usare JWT per utenti interattivi e API Key ruotabili per M2M.',
      '',
      '## Conseguenze',
      'Gestione revoca chiavi.',
      '',
      '## Note',
      'Valutare rate-limit dedicato.',
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(callsDir, '2026-10-12_arch.md'), [
      '# Call',
      '## 3. Action Items',
      '| Task / Action | Owner | Priority | Due Date | Status |',
      '|---|---|---|---|---|',
      '| Definire header X-API-Key | Matteo | High | 2026-10-25 | Pending |',
    ].join('\n'), 'utf8');
  });

  teardown(() => {
    session.disposeWatchers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('resolvePieceMarkdown resolves macro sections, micro-sections (subsection + decision-section), items, inbox, and comments', async () => {
    const snap = await session.computeSnapshot({ workspaceInputs: [tmpDir] });
    assert.strictEqual(snap.hasFile, true);
    const inboxKey = snap.snapshot!.inbox![0].key;

    const itemMd = resolvePieceMarkdown(session, [tmpDir], undefined, {
      key: 'item:FR-API-004',
      kind: 'item',
      shortLabel: 'FR-API-004',
      itemId: 'FR-API-004',
      comment: 'Usare prefisso sk_live_ con scadenza configurabile',
    });
    assert.ok(itemMd.includes('[Item] FR-API-004'));
    assert.ok(itemMd.includes('Module A: Core API > AUTHENTICATION & AUTHORIZATION'));
    assert.ok(itemMd.includes('**User Comment:** "Usare prefisso sk_live_ con scadenza configurabile"'));

    const modMd = resolvePieceMarkdown(session, [tmpDir], undefined, {
      key: 'module:## Module A: Core API',
      kind: 'module',
      shortLabel: 'Mod: Module A: Core API',
      moduleTitle: 'Module A: Core API',
      rawLine: '## Module A: Core API',
    });
    assert.ok(modMd.includes('[Module] Module A: Core API'));
    assert.ok(modMd.includes('Sub-section **DATA ENDPOINTS** (2 items)'));

    const subMd = resolvePieceMarkdown(session, [tmpDir], undefined, {
      key: 'subsection:### DATA ENDPOINTS',
      kind: 'subsection',
      shortLabel: 'Sub: DATA ENDPOINTS',
      moduleTitle: 'Module A: Core API',
      subSectionTitle: 'DATA ENDPOINTS',
      rawLine: '### DATA ENDPOINTS',
      comment: 'Implementare prima OpenAPI 3.0 e poi bulk update',
    });
    assert.ok(subMd.includes('[Sub-section] Module A: Core API > DATA ENDPOINTS'));
    assert.ok(subMd.includes('FR-API-008'));
    assert.ok(subMd.includes('FR-API-009'));
    assert.ok(subMd.includes('**User Comment:** "Implementare prima OpenAPI 3.0 e poi bulk update"'));

    const decMd = resolvePieceMarkdown(session, [tmpDir], undefined, {
      key: 'decision:ADR-0001',
      kind: 'decision',
      shortLabel: 'ADR-0001',
      decisionId: 'ADR-0001',
    });
    assert.ok(decMd.includes('[Decision] ADR-0001: Strategia Autenticazione API'));

    const decSecMd = resolvePieceMarkdown(session, [tmpDir], undefined, {
      key: 'decision-section:ADR-0001:decision',
      kind: 'decision-section',
      shortLabel: 'ADR-0001 > Decisione',
      decisionId: 'ADR-0001',
      sectionKey: 'decision',
      sectionHeading: 'Decisione',
      comment: 'Fare override solo per i webhook pubblici',
    });
    assert.ok(decSecMd.includes('[ADR Section] ADR-0001 (Strategia Autenticazione API) > Decisione'));
    assert.ok(decSecMd.includes('API Key ruotabili per M2M'));
    assert.ok(decSecMd.includes('**User Comment:** "Fare override solo per i webhook pubblici"'));

    const inboxMd = resolvePieceMarkdown(session, [tmpDir], undefined, {
      key: `inbox:${inboxKey}`,
      kind: 'inbox',
      shortLabel: 'Inbox: Definire header X-API-Key',
      entryKey: inboxKey,
      comment: 'Importare sotto AUTHENTICATION & AUTHORIZATION',
    });
    assert.ok(inboxMd.includes('Definire header X-API-Key'));
    assert.ok(inboxMd.includes('**User Comment:** "Importare sotto AUTHENTICATION & AUTHORIZATION"'));

    const valMd = resolvePieceMarkdown(session, [tmpDir], undefined, {
      key: 'validation:report',
      kind: 'validation',
      shortLabel: 'Validation (0 errors)',
      customMarkdown: 'All clean.',
    });
    assert.ok(valMd.includes('Validation (0 errors)'));

    const itemCtx = formatPieceForModelContext(session, [tmpDir], undefined, {
      key: 'item:FR-API-004',
      kind: 'item',
      shortLabel: 'FR-API-004',
      itemId: 'FR-API-004',
      comment: 'Usare prefisso sk_live_',
    });
    const [previewPart, dataPart] = itemCtx.split('\n---\n');
    assert.ok(previewPart.startsWith('[Open Item] FR-API-004:'));
    assert.ok(previewPart.includes('Stato: open · Evidenza: Spec · ADR: ADR-0001'));
    assert.ok(previewPart.includes('Nota utente: "Usare prefisso sk_live_"'));
    assert.ok(!previewPart.includes('`'), 'Hover preview must not contain raw backticks');
    assert.ok(!previewPart.includes('oit://'), 'Hover preview must not contain raw URIs');
    assert.ok(dataPart && dataPart.includes('AGENT CONTEXT DATA'));
    assert.ok(dataPart.includes(`workspaceRoot: ${tmpDir}`));
    assert.ok(dataPart.includes('rest_framework_api_key'));
  });

  test('consumeForPreInvocation supports one-shot consumption, workspace fallback for new chats, and anti-loop guard', () => {
    assert.strictEqual(fs.existsSync(stagedFile), false);
    assert.strictEqual(store.consumeForPreInvocation({ conversationId: 'conv-1', workspacePaths: [tmpDir] }), null);

    store.saveBundleState({
      session,
      conversationId: 'conv-1',
      workspaceInputs: [tmpDir],
      pinned: false,
      entries: [
        {
          key: 'subsection:### DATA ENDPOINTS',
          kind: 'subsection',
          shortLabel: 'Sub: DATA ENDPOINTS',
          moduleTitle: 'Module A: Core API',
          subSectionTitle: 'DATA ENDPOINTS',
          rawLine: '### DATA ENDPOINTS',
          comment: 'Partiamo da questi due endpoint',
        },
      ],
      draftEntries: [
        {
          key: 'decision-section:ADR-0001:decision',
          kind: 'decision-section',
          shortLabel: 'ADR-0001 > Decisione',
          decisionId: 'ADR-0001',
          sectionKey: 'decision',
          sectionHeading: 'Decisione',
        },
      ],
    });

    // Anti-loop guard if prompt already contains <open_items_selected_context
    const skippedLoop = store.consumeForPreInvocation({
      conversationId: 'conv-1',
      workspacePaths: [tmpDir],
      lastUserInput: '<open_items_selected_context workspace="x">',
    });
    assert.strictEqual(skippedLoop, null);

    // User opens a brand-new conversation (conv-2) on the same workspace and sends a prompt:
    // workspace fallback matches and consumes one-shot bundle
    const consumed = store.consumeForPreInvocation({
      conversationId: 'conv-2',
      workspacePaths: [tmpDir],
      lastUserInput: 'Implementa i punti selezionati.',
    });
    assert.ok(consumed);
    assert.strictEqual(consumed.consumed, true);
    assert.deepStrictEqual(consumed.attachedLabels, ['Sub: DATA ENDPOINTS', 'ADR-0001 > Decisione']);
    assert.ok(consumed.systemMessage.includes('<open_items_selected_context'));
    assert.ok(consumed.systemMessage.includes('Partiamo da questi due endpoint'));
    assert.ok(consumed.systemMessage.includes('API Key ruotabili per M2M'));
    assert.ok(consumed.userMarkdown.includes('`Sub: DATA ENDPOINTS`: *"Partiamo da questi due endpoint"*'));

    // Second PreInvocation call in the same or next turn finds empty queue
    const secondCall = store.consumeForPreInvocation({
      conversationId: 'conv-2',
      workspacePaths: [tmpDir],
      lastUserInput: 'Altro messaggio.',
    });
    assert.strictEqual(secondCall, null);
  });

  test('consumeForPreInvocation in pinned mode injects once per user message and persists across turns', () => {
    store.saveBundleState({
      session,
      conversationId: 'conv-pin',
      workspaceInputs: [tmpDir],
      pinned: true,
      entries: [
        {
          key: 'item:FR-API-004',
          kind: 'item',
          shortLabel: 'FR-API-004',
          itemId: 'FR-API-004',
          comment: 'Vincolo fisso per tutta la sessione',
        },
      ],
      draftEntries: [],
    });

    const firstTurn = store.consumeForPreInvocation({
      conversationId: 'conv-pin',
      workspacePaths: [tmpDir],
      lastUserInput: 'Analizza FR-API-004',
    });
    assert.ok(firstTurn);
    assert.strictEqual(firstTurn.consumed, false);

    // Duplicate PreInvocation in the same turn (same lastUserInput) returns null
    const duplicateSameTurn = store.consumeForPreInvocation({
      conversationId: 'conv-pin',
      workspacePaths: [tmpDir],
      lastUserInput: 'Analizza FR-API-004',
    });
    assert.strictEqual(duplicateSameTurn, null);

    // Next user turn (different lastUserInput) injects again because pinned === true
    const secondTurn = store.consumeForPreInvocation({
      conversationId: 'conv-pin',
      workspacePaths: [tmpDir],
      lastUserInput: 'Ora scrivi i test per FR-API-004',
    });
    assert.ok(secondTurn);
    assert.strictEqual(secondTurn.consumed, false);
    assert.ok(secondTurn.systemMessage.includes('Vincolo fisso per tutta la sessione'));
  });

  test('consumeTurnForMcpApp clears non-pinned bundles and preserves pinned ones', () => {
    store.saveBundleState({
      session,
      workspaceInputs: [tmpDir],
      pinned: false,
      entries: [
        {
          key: 'item:FR-API-004',
          kind: 'item',
          shortLabel: 'FR-API-004',
          title: 'FR-API-004: API key support',
          itemId: 'FR-API-004',
        },
      ],
      draftEntries: [],
    });

    const cleared = store.consumeTurnForMcpApp({ workspacePaths: [tmpDir] });
    assert.ok(cleared);
    assert.strictEqual(cleared.consumed, true);
    assert.deepStrictEqual(cleared.attachedLabels, ['FR-API-004']);
    assert.strictEqual(store.consumeTurnForMcpApp({ workspacePaths: [tmpDir] }), null);

    store.saveBundleState({
      session,
      workspaceInputs: [tmpDir],
      pinned: true,
      entries: [
        {
          key: 'decision:ADR-0001',
          kind: 'decision',
          shortLabel: 'ADR-0001',
          decisionId: 'ADR-0001',
        },
      ],
      draftEntries: [],
    });

    const kept = store.consumeTurnForMcpApp({ workspacePaths: [tmpDir] });
    assert.ok(kept);
    assert.strictEqual(kept.consumed, false);
    assert.deepStrictEqual(kept.attachedLabels, ['ADR-0001']);
    assert.ok(store.getBundle(undefined, tmpDir)?.entries.length === 1);
  });

  test('recordAndCheckNewTurn ignores mid-turn tool-loop PreInvocation calls and fires only on new user turns', () => {
    // Turn 1 starts
    assert.strictEqual(
      store.recordAndCheckNewTurn({ conversationId: 'conv-loop', initialNumSteps: 1, invocationNum: 0, lastUserInput: 'First prompt' }),
      true
    );
    // Subsequent LLM invocations inside Turn 1 (while agent is working) must NOT be treated as new turns
    assert.strictEqual(
      store.recordAndCheckNewTurn({ conversationId: 'conv-loop', initialNumSteps: 1, invocationNum: 1, lastUserInput: 'First prompt' }),
      false
    );
    assert.strictEqual(
      store.recordAndCheckNewTurn({ conversationId: 'conv-loop', initialNumSteps: 1, invocationNum: 2, lastUserInput: 'First prompt' }),
      false
    );
    // Turn 2 starts with higher initialNumSteps (even if user typed the same text)
    assert.strictEqual(
      store.recordAndCheckNewTurn({ conversationId: 'conv-loop', initialNumSteps: 9, invocationNum: 3, lastUserInput: 'First prompt' }),
      true
    );
    // Mid-turn bootstrap on a brand-new conversation key with invocationNum > 1 does not clear
    assert.strictEqual(
      store.recordAndCheckNewTurn({ conversationId: 'conv-mid', initialNumSteps: 12, invocationNum: 4, lastUserInput: 'In progress' }),
      false
    );
  });

  test('PluginStateStore reloads external writes and ActivityBus hydrates + watches external appends', async () => {
    const statePath = path.join(tmpDir, 'plugin_data', 'cross-state.json');
    const otherRoot = path.join(tmpDir, 'other-ws');
    fs.mkdirSync(otherRoot, { recursive: true });

    const serverStore = new PluginStateStore(statePath);
    serverStore.recordWorkspaceRoot(tmpDir);
    assert.strictEqual(serverStore.getActiveWorkspaceRoot(), path.resolve(tmpDir));

    // Simulate external hook process writing a new activeWorkspaceRoot
    await new Promise(r => setTimeout(r, 25));
    const hookStore = new PluginStateStore(statePath);
    hookStore.recordWorkspaceRoot(otherRoot);

    assert.strictEqual(serverStore.getActiveWorkspaceRoot(), path.resolve(otherRoot));

    // ActivityBus writer hydrates historical events and detects external appends
    const actPath = path.join(tmpDir, 'plugin_data', 'cross-activity.jsonl');
    const writerA = new ActivityBus();
    writerA.attachWriter(actPath);
    writerA.emitActivity({
      phase: 'done',
      domain: 'validation',
      tool: 'validate_backlog',
      summary: 'Historical validation ok',
      workspaceRoot: tmpDir,
    });

    const writerB = new ActivityBus();
    const dispose = writerB.attachWriter(actPath, { watchExternal: true });
    try {
      const recent = writerB.getRecentEvents(10);
      assert.strictEqual(recent.length, 1);
      assert.strictEqual(recent[0].summary, 'Historical validation ok');

      const waitPromise = writerB.waitForChange({ sinceSeq: writerB.latestSeq, timeoutMs: 2000 });
      const hookWriter = new ActivityBus();
      hookWriter.attachWriter(actPath);
      hookWriter.emitActivity({
        phase: 'done',
        domain: 'panel',
        tool: 'workspace_synced',
        summary: 'Active workspace: other-ws',
        workspaceRoot: otherRoot,
      });

      const res = await waitPromise;
      assert.strictEqual(res.timedOut, false);
      assert.ok(res.events.some(e => e.tool === 'workspace_synced' && e.workspaceRoot === otherRoot));
    } finally {
      dispose();
    }
  });
});

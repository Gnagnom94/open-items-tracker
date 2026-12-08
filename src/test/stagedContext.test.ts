import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolvePieceMarkdown, StagedContextStore } from '../antigravity/stagedContextStore';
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
});

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { McpStdioServer, type McpToolResult } from '../antigravity/stdioServer';
import {
  listTrackerResources,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  readTrackerResource,
  TRACKER_RESOURCE_TEMPLATES,
} from '../antigravity/trackerMcpResources';
import { createTrackerMcpTools } from '../antigravity/trackerMcpTools';
import { PluginStateStore, TrackerSession } from '../antigravity/trackerSession';

suite('Antigravity MCP App Server, Resources & Granular Tools Test Suite', function () {
  this.timeout(10_000);
  let tmpDir: string;
  let session: TrackerSession;
  let server: McpStdioServer;

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oit-mcp-test-'));
    const store = new PluginStateStore();
    store.updateSettings({ gitIntegration: false });
    session = new TrackerSession(store);
    server = new McpStdioServer({
      name: 'open-items-tracker',
      version: '1.0.0',
      tools: createTrackerMcpTools(session),
      listResources: () => listTrackerResources(),
      resourceTemplates: TRACKER_RESOURCE_TEMPLATES,
      readResource: (uri) => readTrackerResource(uri, session, () => '<!DOCTYPE html><html><body>MCP App</body></html>'),
    });

    const docsDir = path.join(tmpDir, 'docs');
    const callsDir = path.join(docsDir, 'calls');
    const srcAuthDir = path.join(tmpDir, 'src', 'auth');
    fs.mkdirSync(callsDir, { recursive: true });
    fs.mkdirSync(srcAuthDir, { recursive: true });
    fs.writeFileSync(path.join(srcAuthDir, 'users.ts'), 'export const users = [];\n', 'utf8');
    fs.writeFileSync(path.join(srcAuthDir, 'login.ts'), 'export const login = true;\n', 'utf8');

    const sep = ' \u2014 ';
    fs.writeFileSync(path.join(docsDir, 'open-items.md'), [
      '<!-- open-items-schema: v2 -->',
      '# Open Items',
      '',
      '## Backend',
      `- [ ] **RF-1.1: API autenticazione**${sep}\`Spec\``,
      '### Database',
      `- [x] ~~**RF-1.2: Schema utenti**~~${sep}\`Impl\` · done (2026-10-01). Implemented in [users.ts](src/auth/users.ts).`,
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(callsDir, '2026-10-05_sync.md'), [
      '# Call Minutes',
      '## 3. Action Items',
      '| Task / Action | Owner | Priority | Due Date | Status |',
      '|---|---|---|---|---|',
      '| Aggiungere rate limiting API | Matteo | High | 2026-10-20 | Pending |',
      '| Aggiornare loghi email | Matteo | Low | 2026-10-22 | Pending |',
      '| Vecchio punto gia escluso | Matteo | Low | 2026-10-22 | Pending |',
    ].join('\n'), 'utf8');
  });

  teardown(() => {
    session.disposeWatchers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function callToolRaw(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    const resp = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }));
    const result = resp?.result as McpToolResult;
    assert.ok(result, `Expected result from tool ${name}`);
    return result;
  }

  async function callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await callToolRaw(name, args);
    assert.ok(!result.isError, `Tool ${name} returned error: ${result.content[0]?.text}`);
    return JSON.parse(result.content[0].text) as T;
  }

  test('McpStdioServer handles framing, initialize, resources (ui:// and oit://), and tool metadata', async () => {
    const parseErr = await server.handleMessage('{bad');
    assert.strictEqual((parseErr?.error as { code: number }).code, -32700);

    const invalidReq = await server.handleMessage(JSON.stringify({ id: 9, method: 123 }));
    assert.strictEqual((invalidReq?.error as { code: number }).code, -32600);

    const notif = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }));
    assert.strictEqual(notif, undefined);

    const initSupported = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25' },
    }));
    const initRes = initSupported?.result as { protocolVersion: string; capabilities: Record<string, unknown> };
    assert.strictEqual(initRes.protocolVersion, '2025-11-25');
    assert.ok('resources' in initRes.capabilities);

    const list = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }));
    const tools = (list?.result as { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }).tools;
    assert.strictEqual(tools.length, 24);

    const appOnlyTools = tools.filter(t => {
      const vis = (t._meta?.ui as { visibility?: string[] } | undefined)?.visibility;
      return Array.isArray(vis) && vis.length === 1 && vis[0] === 'app';
    });
    assert.strictEqual(appOnlyTools.length, 5);

    const launcher = tools.find(t => t.name === 'open_tracker_panel');
    assert.strictEqual((launcher?._meta?.ui as { resourceUri?: string })?.resourceUri, MCP_APP_RESOURCE_URI);

    // Resources list, templates, and ui:// + oit:// reads
    const resList = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'resources/list' }));
    const resources = (resList?.result as { resources: Array<{ uri: string; mimeType: string }> }).resources;
    assert.strictEqual(resources.length, 1);
    assert.strictEqual(resources[0].uri, MCP_APP_RESOURCE_URI);
    assert.strictEqual(resources[0].mimeType, MCP_APP_MIME_TYPE);

    const tplList = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'resources/templates/list' }));
    assert.strictEqual((tplList?.result as { resourceTemplates: unknown[] }).resourceTemplates.length, 6);

    const uiRead = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      id: 12,
      method: 'resources/read',
      params: { uri: MCP_APP_RESOURCE_URI },
    }));
    const uiContents = (uiRead?.result as { contents: Array<{ text: string }> }).contents;
    assert.ok(uiContents[0].text.includes('MCP App'));

    const itemResRead = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      id: 13,
      method: 'resources/read',
      params: { uri: `oit://item?workspace=${encodeURIComponent(tmpDir)}&id=RF-1.1` },
    }));
    const itemPayload = JSON.parse((itemResRead?.result as { contents: Array<{ text: string }> }).contents[0].text);
    assert.strictEqual(itemPayload.item.id, 'RF-1.1');

    const modResRead = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      id: 14,
      method: 'resources/read',
      params: { uri: `oit://module?workspace=${encodeURIComponent(tmpDir)}&title=Backend` },
    }));
    const modPayload = JSON.parse((modResRead?.result as { contents: Array<{ text: string }> }).contents[0].text);
    assert.strictEqual(modPayload.module.title, 'Backend');

    const subResRead = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      id: 140,
      method: 'resources/read',
      params: { uri: `oit://subsection?workspace=${encodeURIComponent(tmpDir)}&module=Backend&title=Database` },
    }));
    const subPayload = JSON.parse((subResRead?.result as { contents: Array<{ text: string }> }).contents[0].text);
    assert.strictEqual(subPayload.subSection.title, 'Database');

    const missingRes = await server.handleMessage(JSON.stringify({
      jsonrpc: '2.0',
      id: 15,
      method: 'resources/read',
      params: { uri: `oit://item?workspace=${encodeURIComponent(tmpDir)}&id=NOPE` },
    }));
    assert.strictEqual((missingRes?.error as { code: number }).code, -32602);

    // Stream transport framing test with chunked input
    const input = new PassThrough();
    const output = new PassThrough();
    const received: string[] = [];
    output.setEncoding('utf8');
    output.on('data', chunk => received.push(String(chunk)));

    server.connect(input, output);
    const reqStr = JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'ping' });
    input.write(reqStr.slice(0, 10));
    input.write(reqStr.slice(10) + '\n');

    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(received.join('').includes('"id":77'));
  });

  test('Granular Items, Decisions, Inbox, Validator & Real-Time ActivityBus tools execute end-to-end with Fail-Fast guardrails', async () => {
    // 1. Panel launcher & status
    const launchRes = await callToolRaw('open_tracker_panel', { workspaceRoot: tmpDir, tab: 'items' });
    assert.strictEqual((launchRes.structuredContent as { workspaceRoot: string }).workspaceRoot, tmpDir);

    const status = await callTool<{ ok: boolean; stats: { total: number; completed: number }; pendingInboxCount: number }>(
      'get_backlog_status',
      { workspaceRoot: tmpDir }
    );
    assert.strictEqual(status.ok, true);
    assert.strictEqual(status.stats.total, 2);
    assert.strictEqual(status.stats.completed, 1);
    assert.strictEqual(status.pendingInboxCount, 3);

    // 2. Decisions domain: create, get, update, global supersede, and item_override (Specific beats baseline)
    const createdAdr1 = await callTool<{ decisionId: string }>('create_decision', {
      workspaceRoot: tmpDir,
      title: 'Token JWT Globale',
      itemId: 'RF-1.1',
      context: 'Autenticazione API stateless.',
      decision: 'Usare JWT RS256 ovunque.',
      consequences: 'Rotazione JWKS.',
      notes: 'Baseline iniziale.',
      scopeChange: true,
    });
    assert.strictEqual(createdAdr1.decisionId, 'ADR-0001');

    // Also attach ADR-0001 to RF-1.2 so ADR-0001 governs two items
    await callTool('update_item', {
      workspaceRoot: tmpDir,
      itemId: 'RF-1.2',
      adrRefs: ['ADR-0001'],
    });

    // Fail-Fast: rewriting Decisione section of accepted ADR-0001 must be rejected!
    const immutableErr = await callToolRaw('update_decision', {
      workspaceRoot: tmpDir,
      decisionId: 'ADR-0001',
      section: 'decision',
      text: 'Illegal in-place rewrite',
    });
    assert.strictEqual(immutableErr.isError, true);
    assert.ok(immutableErr.content[0].text.includes('IMMUTABLE_ACCEPTED_DECISION'));

    // Updating Note section on accepted ADR is allowed
    await callTool('update_decision', {
      workspaceRoot: tmpDir,
      decisionId: 'ADR-0001',
      section: 'notes',
      text: 'Chiarimento su TTL token.',
    });

    // Specific beats baseline (mode: 'item_override'): override ADR-0001 ONLY for RF-1.1 while keeping ADR-0001 accepted for RF-1.2!
    const overrideRes = await callTool<{ newDecisionId: string; mode: string }>('supersede_decision', {
      workspaceRoot: tmpDir,
      mode: 'item_override',
      oldId: 'ADR-0001',
      newTitle: 'Passkey per Login Pubblico',
      decision: 'Usare Passkey solo per login pubblico.',
      itemIds: ['RF-1.1'],
    });
    assert.strictEqual(overrideRes.newDecisionId, 'ADR-0002');
    assert.strictEqual(overrideRes.mode, 'item_override');

    const adr1AfterOverride = await callTool<{ decision: { status: string } }>('get_decision', {
      workspaceRoot: tmpDir,
      decisionId: 'ADR-0001',
    });
    assert.strictEqual(adr1AfterOverride.decision.status, 'accepted');

    // Global supersede on ADR-0001 affecting built item RF-1.2 WITHOUT delta must Fail-Fast!
    const missingDeltaErr = await callToolRaw('supersede_decision', {
      workspaceRoot: tmpDir,
      mode: 'global',
      oldId: 'ADR-0001',
      newTitle: 'Sessioni Server-Side',
      decision: 'Tutto su Redis.',
      itemIds: ['RF-1.2'],
    });
    assert.strictEqual(missingDeltaErr.isError, true);
    assert.ok(missingDeltaErr.content[0].text.includes('REWORK_NO_DELTA'));

    // Global supersede WITH proper Oggi -> Target delta succeeds and marks RF-1.2 rework
    const globalSup = await callTool<{ newDecisionId: string }>('supersede_decision', {
      workspaceRoot: tmpDir,
      mode: 'global',
      oldId: 'ADR-0001',
      newTitle: 'Sessioni Server-Side',
      decision: 'Tutto su Redis.',
      itemIds: ['RF-1.2'],
      delta: 'Oggi: JWT in [users.ts](src/auth/users.ts) -> Target: sessioni Redis',
    });
    assert.strictEqual(globalSup.newDecisionId, 'ADR-0003');

    const reworkList = await callTool<{ totalMatched: number; items: Array<{ id: string }> }>('list_items', {
      workspaceRoot: tmpDir,
      status: 'rework',
      adrId: 'ADR-0003',
    });
    assert.strictEqual(reworkList.totalMatched, 1);
    assert.strictEqual(reworkList.items[0].id, 'RF-1.2');

    // Read oit://decision and oit://decision-section resources
    const decResource = await readTrackerResource(
      `oit://decision?workspace=${encodeURIComponent(tmpDir)}&id=ADR-0003`,
      session,
      () => ''
    );
    assert.ok(decResource?.text.includes('ADR-0003'));

    const decSectionResource = await readTrackerResource(
      `oit://decision-section?workspace=${encodeURIComponent(tmpDir)}&id=ADR-0003&section=decision`,
      session,
      () => ''
    );
    assert.ok(decSectionResource?.text.includes('Tutto su Redis'));

    // 3. Items & Structure domain + real-time ActivityBus long-poll (<10ms wakeup)
    await callTool('manage_structure', {
      workspaceRoot: tmpDir,
      action: 'add_module',
      moduleTitle: 'Frontend',
    });
    await callTool('manage_structure', {
      workspaceRoot: tmpDir,
      action: 'add_subsection',
      moduleTitle: 'Frontend',
      subSectionTitle: 'Auth UI',
    });

    const seqBefore = session.activityBus.latestSeq;
    const waitPromise = callToolRaw('app_wait_events', {
      workspaceRoot: tmpDir,
      sinceSeq: seqBefore,
      sinceEpoch: session.activityBus.epoch,
      timeoutMs: 5000,
    });

    // Trigger create_item while app_wait_events is awaiting
    const createdItem = await callTool<{ itemId: string }>('create_item', {
      workspaceRoot: tmpDir,
      moduleTitle: 'Frontend',
      subSectionTitle: 'Auth UI',
      itemId: 'RF-2.1',
      title: 'Pagina login',
      evidence: 'Impl',
      adrRefs: ['ADR-0002'],
      note: 'Implemented in [login.ts](src/auth/login.ts)',
    });
    assert.strictEqual(createdItem.itemId, 'RF-2.1');

    const waitResolved = await waitPromise;
    const waitPayload = waitResolved.structuredContent as { timedOut: boolean; events: Array<{ tool: string }> };
    assert.strictEqual(waitPayload.timedOut, false);
    assert.ok(waitPayload.events.some(e => e.tool === 'create_item'));

    // Mark RF-2.1 done (succeeds because Impl + resolving src/auth/login.ts link)
    await callTool('update_item', {
      workspaceRoot: tmpDir,
      itemId: 'RF-2.1',
      status: 'done',
    });

    const gotItem = await callTool<{ item: { status: string }; links: Array<{ exists: boolean }> }>('get_item', {
      workspaceRoot: tmpDir,
      itemId: 'RF-2.1',
    });
    assert.strictEqual(gotItem.item.status, 'done');
    assert.strictEqual(gotItem.links[0].exists, true);

    // Deleting tracked v2 item must Fail-Fast; archive_item succeeds!
    const deleteBlocked = await callToolRaw('manage_structure', {
      workspaceRoot: tmpDir,
      action: 'delete_untracked_item',
      itemId: 'RF-1.1',
    });
    assert.strictEqual(deleteBlocked.isError, true);
    assert.ok(deleteBlocked.content[0].text.includes('ARCHIVE_INSTEAD_OF_DELETE'));

    await callTool('archive_item', {
      workspaceRoot: tmpDir,
      itemId: 'RF-1.1',
      absorbedBy: 'RF-2.1',
    });
    assert.ok(fs.readFileSync(path.join(tmpDir, 'docs', 'open-items.md'), 'utf8').includes('## \uD83D\uDDC4\uFE0F Archivio'));

    // 4. Inbox domain: list, oit://inbox resource, import, link, discard
    const inboxList = await callTool<{ count: number; entries: Array<{ key: string }> }>('list_inbox', {
      workspaceRoot: tmpDir,
    });
    assert.strictEqual(inboxList.count, 3);

    const inboxRes = await readTrackerResource(
      `oit://inbox?workspace=${encodeURIComponent(tmpDir)}&key=${encodeURIComponent(inboxList.entries[0].key)}`,
      session,
      () => ''
    );
    assert.ok(inboxRes?.text.includes('rate limiting'));

    const imported = await callTool<{ importedItemId: string }>('import_inbox_item', {
      workspaceRoot: tmpDir,
      entryKey: inboxList.entries[0].key,
      moduleTitle: 'Backend',
      adrRefs: ['ADR-0003'],
    });
    assert.strictEqual(imported.importedItemId, 'RF-1.3');

    await callTool('link_inbox_item', {
      workspaceRoot: tmpDir,
      entryKey: inboxList.entries[1].key,
      itemId: 'RF-2.1',
    });

    await callTool('discard_inbox_item', {
      workspaceRoot: tmpDir,
      entryKey: inboxList.entries[2].key,
      reason: 'Already handled outside scope',
    });

    const inboxAfter = await callTool<{ count: number }>('list_inbox', {
      workspaceRoot: tmpDir,
    });
    assert.strictEqual(inboxAfter.count, 0);

    // 5. Full workspace validator + App-only UI RPCs
    const valReport = await callTool<{ ok: boolean; errorCount: number }>('validate_backlog', {
      workspaceRoot: tmpDir,
    });
    assert.strictEqual(valReport.ok, true);
    assert.strictEqual(valReport.errorCount, 0);

    const snapRpc = await callToolRaw('app_get_snapshot', { workspaceRoot: tmpDir });
    assert.strictEqual((snapRpc.structuredContent as { hasFile: boolean }).hasFile, true);

    const dispatchRpc = await callToolRaw('app_dispatch_action', {
      workspaceRoot: tmpDir,
      msg: { command: 'setFontSize', size: 14 },
    });
    assert.strictEqual((dispatchRpc.structuredContent as { ok: boolean }).ok, true);

    const safeLink = await callToolRaw('app_resolve_link', {
      workspaceRoot: tmpDir,
      target: 'src/auth/login.ts#L1',
    });
    assert.strictEqual((safeLink.structuredContent as { ok: boolean }).ok, true);

    const traversalBlocked = await callToolRaw('app_resolve_link', {
      workspaceRoot: tmpDir,
      target: '../../../etc/passwd',
    });
    assert.strictEqual((traversalBlocked.structuredContent as { ok: boolean }).ok, false);

    // 6. Stage @ context via app_stage_context and inspect via get_selected_context
    const stageRpc = await callToolRaw('app_stage_context', {
      workspaceRoot: tmpDir,
      pinned: false,
      entries: [
        {
          key: 'subsection:### Database',
          kind: 'subsection',
          shortLabel: 'Sub: Database',
          moduleTitle: 'Backend',
          subSectionTitle: 'Database',
          rawLine: '### Database',
          comment: 'Verificare indici su users.ts',
        },
      ],
      draftEntries: [],
    });
    assert.strictEqual((stageRpc.structuredContent as { ok: boolean }).ok, true);

    const selectedCtx = await callTool<{ hasSelection: boolean; entries: Array<{ comment?: string; resolvedMarkdown: string }> }>(
      'get_selected_context',
      { workspaceRoot: tmpDir }
    );
    assert.strictEqual(selectedCtx.hasSelection, true);
    assert.strictEqual(selectedCtx.entries.length, 1);
    assert.strictEqual(selectedCtx.entries[0].comment, 'Verificare indici su users.ts');
    assert.ok(selectedCtx.entries[0].resolvedMarkdown.includes('Backend > Database'));

    // 7. open_tracker_panel supports 4th tab 'map' and graphNodeId focus
    const mapFocusRpc = await callToolRaw('open_tracker_panel', {
      workspaceRoot: tmpDir,
      tab: 'map',
      graphNodeId: 'item:RF-1.3',
    });
    const mapFocusContent = mapFocusRpc.structuredContent as { focus?: { tab?: string; graphNodeId?: string } };
    assert.strictEqual(mapFocusContent.focus?.tab, 'map');
    assert.strictEqual(mapFocusContent.focus?.graphNodeId, 'item:RF-1.3');
  });
});

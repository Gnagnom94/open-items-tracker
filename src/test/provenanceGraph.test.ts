import * as assert from 'assert';
import { parseDocument } from '../parser';
import { buildRegister } from '../decisions';
import { buildInbox } from '../inbox';
import {
  buildProvenanceGraph,
  decisionNodeId,
  extractLineage,
  extractSubgraph,
  extractSubgraphWithCounts,
  inboxNodeId,
  itemNodeId,
  layoutLayeredGraph,
  normalizeSourcePath,
  sourceNodeId,
} from '../shared/provenanceGraph';
import {
  createDefaultGraphState,
  LARGE_GRAPH_THRESHOLD,
  nodeContextKey,
  resolveEffectiveScope,
} from '../webview/graphView';

suite('Provenance Graph, Lineage & Layered DAG Layout', () => {
  const sampleBacklog = [
    '<!-- open-items-schema: v2 -->',
    '# Open Items Sample',
    '',
    '## Modulo 1 - Anagrafica',
    '- [x] ~~**RF-1.1: Stato risorsa**~~ — `Impl` · ADR-0001 · done (2026-09-01). Gestito in [WorkerProfile.vue](frontend/src/WorkerProfile.vue).',
    '- [ ] **RF-1.2: Gerarchia 4 livelli** ♻️ — `Proto` · ADR-0002 → ADR-0013 · Oggi: 3 livelli in [Tree.js](demo/Tree.js) → Target: 4 livelli (RF-1.3).',
    '- [ ] **RF-1.3: Nuovo modello Commessa-CdC** — `Spec` · ADR-0013 · Sostituisce RF-1.2. Vedi [call](docs/calls/2026-09-10_kickoff.md).',
    '',
    '## Modulo 2 - Export',
    '- [ ] **RF-2.1: Export tracciato** — `Spec` · ADR-0099 · Riferimento mancante.',
  ].join('\n');

  const sampleDecisionFiles = [
    {
      path: 'docs/decisions/ADR-0001-baseline.md',
      content: [
        '---',
        'id: ADR-0001',
        'title: Baseline proposta',
        'status: accepted',
        'date: 2026-05-01',
        'source: docs/requirements/proposta.md',
        'supersedes: []',
        '---',
        '# ADR-0001 — Baseline proposta',
      ].join('\n'),
    },
    {
      path: 'docs/decisions/ADR-0002-gerarchia-3.md',
      content: [
        '---',
        'id: ADR-0002',
        'title: Gerarchia 3 livelli',
        'status: superseded',
        'date: 2026-05-20',
        'source: docs\\calls\\2026-09-17_revisione.md',
        'supersedes: []',
        '---',
        '# ADR-0002 — Gerarchia 3 livelli',
      ].join('\n'),
    },
    {
      path: 'docs/decisions/ADR-0013-gerarchia-4.md',
      content: [
        '---',
        'id: ADR-0013',
        'title: Gerarchia 4 livelli',
        'status: accepted',
        'date: 2026-09-17',
        'source: ./docs/calls/2026-09-17_revisione.md',
        'supersedes: [ADR-0002]',
        '---',
        '# ADR-0013 — Gerarchia 4 livelli',
      ].join('\n'),
    },
  ];

  const sampleInboxDocs = [
    {
      path: 'docs/calls/2026-09-17_revisione.md',
      content: [
        '# Call Minutes',
        '## 3. Action Items',
        '| Task | Owner | Priority | Due | Status |',
        '|---|---|---|---|---|',
        '| Nuovo modello Commessa-CdC a 4 livelli | Matteo | High | 2026-09-25 | Done → RF-1.3 |',
        '| Export tracciato paghe settimanale | Luca | Medium | 2026-10-01 | Pending |',
        '| Task lato cliente da scartare | Cliente | Low | 2026-10-02 | Pending → — |',
      ].join('\n'),
    },
  ];

  function buildSample() {
    const doc = parseDocument(sampleBacklog, 'docs/releases/open-items.md');
    const register = buildRegister(sampleDecisionFiles, doc.modules, 'docs/decisions');
    const inbox = buildInbox(sampleInboxDocs, doc.modules, { threshold: 0.3 });
    const graph = buildProvenanceGraph(doc, register, inbox);
    return { doc, register, inbox, graph };
  }

  test('buildProvenanceGraph normalizes source paths and builds all edge kinds', () => {
    const { doc, inbox, graph } = buildSample();

    assert.strictEqual(normalizeSourcePath('.\\docs\\calls\\2026-09-17_revisione.md#L10'), 'docs/calls/2026-09-17_revisione.md');

    // ADR-0002 (backslashes), ADR-0013 (./ prefix) and inbox entry must share 1 single source node
    const sharedSourceId = sourceNodeId('docs/calls/2026-09-17_revisione.md');
    const sourceNodes = graph.nodes.filter(n => n.kind === 'source');
    assert.strictEqual(sourceNodes.filter(n => n.id === sharedSourceId).length, 1);

    // Discarded inbox entry is excluded; linked + pending remain
    const inboxNodes = graph.nodes.filter(n => n.kind === 'inbox');
    assert.strictEqual(inboxNodes.length, 2);

    // Missing ADR-0099 creates a placeholder decision node with status 'missing'
    const missingNode = graph.nodesById.get(decisionNodeId('ADR-0099'));
    assert.ok(missingNode);
    assert.strictEqual(missingNode.status, 'missing');
    assert.strictEqual(missingNode.hasIssues, true);

    // Supersedes edge flows chronologically: ADR-0002 -> ADR-0013
    assert.ok(graph.edges.some(e =>
      e.kind === 'supersedes' && e.from === decisionNodeId('ADR-0002') && e.to === decisionNodeId('ADR-0013')
    ));

    // RF-1.2 has moved-away from ADR-0002, governs from ADR-0013, and item-ref to RF-1.3
    const rf12 = itemNodeId(doc.modules[0].items[1]);
    const rf13 = itemNodeId(doc.modules[0].items[2]);
    assert.ok(graph.edges.some(e => e.kind === 'moved-away' && e.from === decisionNodeId('ADR-0002') && e.to === rf12));
    assert.ok(graph.edges.some(e => e.kind === 'governs' && e.from === decisionNodeId('ADR-0013') && e.to === rf12));
    assert.ok(graph.edges.some(e => e.kind === 'item-ref' && e.from === rf12 && e.to === rf13));

    // Linked inbox entry connects solidly to RF-1.3
    const linkedEntry = inbox.find(e => e.linkedItemId === 'RF-1.3')!;
    assert.ok(graph.edges.some(e =>
      e.kind === 'inbox-item' && e.from === inboxNodeId(linkedEntry.key) && e.to === rf13 && !e.tentative
    ));

    // Code links vs direct source fallback links are separated cleanly
    const rf11Node = graph.nodesById.get(itemNodeId(doc.modules[0].items[0]))!;
    assert.deepStrictEqual(rf11Node.codeLinks, [{ label: 'WorkerProfile.vue', target: 'frontend/src/WorkerProfile.vue' }]);

    // RF-1.3 links docs/calls/2026-09-10_kickoff.md in note -> direct source-item edge
    assert.ok(graph.edges.some(e =>
      e.kind === 'source-item' && e.from === sourceNodeId('docs/calls/2026-09-10_kickoff.md') && e.to === rf13
    ));
  });

  test('extractLineage traces upstream, downstream, related items, and handles cycles safely', () => {
    const { doc, graph } = buildSample();
    const rf12Id = itemNodeId(doc.modules[0].items[1]);
    const lineage = extractLineage(graph, rf12Id);

    assert.strictEqual(lineage.sources.length, 1);
    assert.strictEqual(lineage.sources[0].id, sourceNodeId('docs/calls/2026-09-17_revisione.md'));
    assert.strictEqual(lineage.decisions.length, 2);
    const roles = new Map(lineage.decisions.map(d => [d.node.label, d.role]));
    assert.strictEqual(roles.get('ADR-0002'), 'moved-away');
    assert.strictEqual(roles.get('ADR-0013'), 'governs');
    assert.deepStrictEqual(lineage.relatedItems.map(i => i.label), ['RF-1.3']);
    assert.deepStrictEqual(lineage.codeLinks, [{ label: 'Tree.js', target: 'demo/Tree.js' }]);

    // Cycle safety: circular supersedes ADR-0100 <-> ADR-0101 must terminate cleanly
    const cyclicReg = buildRegister([
      { path: 'docs/decisions/ADR-0100.md', content: '---\nid: ADR-0100\ntitle: A\nstatus: superseded\ndate: 2026-01-01\nsupersedes: [ADR-0101]\n---' },
      { path: 'docs/decisions/ADR-0101.md', content: '---\nid: ADR-0101\ntitle: B\nstatus: superseded\ndate: 2026-01-02\nsupersedes: [ADR-0100]\n---' },
    ], []);
    const cyclicGraph = buildProvenanceGraph(doc, cyclicReg, []);
    const cyclicLineage = extractLineage(cyclicGraph, decisionNodeId('ADR-0100'));
    assert.strictEqual(cyclicLineage.decisions.length, 2);

    // Unknown node returns empty lineage safely
    const emptyLineage = extractLineage(graph, 'item:DOES-NOT-EXIST');
    assert.strictEqual(emptyLineage.rootNode, undefined);
    assert.strictEqual(emptyLineage.nodeIds.size, 0);
  });

  test('extractSubgraph supports Focus mode, module scope, rework-issues, search, and layer masks', () => {
    const { doc, graph } = buildSample();
    const rf13Id = itemNodeId(doc.modules[0].items[2]);
    const allVisible = { source: true, decision: true, inbox: true, item: true };

    // Focus mode centered on RF-1.3 pulls its sources, ADR-0013, superseded ancestor ADR-0002, inbox entry, and related RF-1.2
    const focusSub = extractSubgraph(graph, {
      focusNodeId: rf13Id,
      includeSiblings: false,
      scope: 'all',
      visibleKinds: allVisible,
    });
    assert.ok(focusSub.nodesById.has(rf13Id));
    assert.ok(focusSub.nodesById.has(decisionNodeId('ADR-0013')));
    assert.ok(focusSub.nodesById.has(decisionNodeId('ADR-0002')));
    assert.ok(!focusSub.nodesById.has(decisionNodeId('ADR-0001')));

    // Module scope 1 isolates Modulo 2 (RF-2.1 + missing ADR-0099 + tentative inbox)
    const mod2Sub = extractSubgraph(graph, {
      scope: 'module:1',
      visibleKinds: allVisible,
    });
    assert.ok(mod2Sub.nodesById.has(itemNodeId(doc.modules[1].items[0])));
    assert.ok(mod2Sub.nodesById.has(decisionNodeId('ADR-0099')));
    assert.ok(!mod2Sub.nodesById.has(itemNodeId(doc.modules[0].items[0])));

    // Rework & issues scope includes RF-1.2 (rework) and ADR-0099 (missing) but omits clean RF-1.1
    const reworkSub = extractSubgraph(graph, {
      scope: 'rework-issues',
      visibleKinds: allVisible,
    });
    assert.ok(reworkSub.nodesById.has(itemNodeId(doc.modules[0].items[1])));
    assert.ok(reworkSub.nodesById.has(decisionNodeId('ADR-0099')));
    assert.ok(!reworkSub.nodesById.has(itemNodeId(doc.modules[0].items[0])));

    // Layer mask hides sources unless focused
    const noSources = extractSubgraph(graph, {
      scope: 'decisions-only',
      visibleKinds: { source: false, decision: true, inbox: true, item: true },
    });
    assert.strictEqual(noSources.nodes.filter(n => n.kind === 'source').length, 0);
    assert.ok(noSources.nodes.filter(n => n.kind === 'decision').length >= 3);
  });

  test('layoutLayeredGraph assigns sub-columns for supersedes, avoids overlap, and emits SVG paths', () => {
    const { graph } = buildSample();
    const pos = layoutLayeredGraph(graph);

    // ADR-0002 must sit in an earlier X column than ADR-0013 because ADR-0013 supersedes ADR-0002
    const p002 = pos.nodes.find(p => p.node.id === decisionNodeId('ADR-0002'))!;
    const p013 = pos.nodes.find(p => p.node.id === decisionNodeId('ADR-0013'))!;
    const pSrc = pos.nodes.find(p => p.node.id === sourceNodeId('docs/calls/2026-09-17_revisione.md'))!;
    const pItem = pos.nodes.find(p => p.node.kind === 'item')!;
    assert.ok(pSrc.x < p002.x, 'Source column precedes initial decision column');
    assert.ok(p002.x < p013.x, 'Superseded decision sits left of superseding decision');
    assert.ok(p013.x < pItem.x, 'Decision columns sit left of items column');

    // No two nodes in the same column overlap vertically
    const byCol = new Map<string, typeof pos.nodes>();
    for (const pn of pos.nodes) {
      const list = byCol.get(pn.columnKey) ?? [];
      list.push(pn);
      byCol.set(pn.columnKey, list);
    }
    for (const colNodes of byCol.values()) {
      colNodes.sort((a, b) => a.y - b.y);
      for (let i = 1; i < colNodes.length; i++) {
        assert.ok(colNodes[i].y >= colNodes[i - 1].y + colNodes[i - 1].height, 'Nodes do not overlap vertically');
      }
    }

    // Every edge produces a valid cubic Bezier path
    assert.ok(pos.edges.length > 0);
    for (const pe of pos.edges) {
      assert.ok(/^M\s+[\d.-]+\s+[\d.-]+\s+C\s+/.test(pe.path), `Valid SVG Bezier path: ${pe.path}`);
    }
    assert.ok(pos.bounds.width >= 480 && pos.bounds.height >= 240);

    // Empty graph layout degrades gracefully
    const emptySub = extractSubgraph(graph, {
      scope: 'all',
      q: 'zzz_no_match_zzz',
      visibleKinds: { source: true, decision: true, inbox: true, item: true },
    });
    const emptyPos = layoutLayeredGraph(emptySub);
    assert.strictEqual(emptyPos.nodes.length, 0);
    assert.strictEqual(emptyPos.edges.length, 0);
  });

  test('extractSubgraphWithCounts covers includeSiblings cap, positive search q, and unmasked layerCounts', () => {
    // Build a backlog with 25 sibling items governed by ADR-0001 to verify the 20-sibling cap
    const manyItems = [
      '<!-- open-items-schema: v2 -->',
      '# Siblings Cap Test',
      '',
      '## Modulo 1 - Core',
      ...Array.from({ length: 25 }, (_, i) => `- [ ] **RF-1.${i + 1}: Sibling item ${i + 1}** — \`Spec\` · ADR-0001`),
      '- [ ] **FR-API-003-OLD: Un-IDd legacy suffix item** — `Spec` · ADR-0001',
    ].join('\n');
    const doc = parseDocument(manyItems, 'docs/releases/open-items.md');
    const reg = buildRegister([sampleDecisionFiles[0]], doc.modules, 'docs/decisions');
    const graph = buildProvenanceGraph(doc, reg, []);
    const allVisible = { source: true, decision: true, inbox: true, item: true };

    const focusId = itemNodeId(doc.modules[0].items[0]);
    const withSiblings = extractSubgraphWithCounts(graph, {
      focusNodeId: focusId,
      includeSiblings: true,
      scope: 'all',
      visibleKinds: allVisible,
    });
    // Root item + at most 20 siblings = 21 items total
    const itemNodes = withSiblings.subgraph.nodes.filter(n => n.kind === 'item');
    assert.strictEqual(itemNodes.length, 21);

    // Layer counts remain unmasked when sources are hidden, while subgraph filters out sources
    const masked = extractSubgraphWithCounts(graph, {
      focusNodeId: focusId,
      includeSiblings: false,
      scope: 'all',
      visibleKinds: { source: false, decision: true, inbox: true, item: true },
    });
    assert.strictEqual(masked.layerCounts.source, 1);
    assert.strictEqual(masked.subgraph.nodes.filter(n => n.kind === 'source').length, 0);

    // Positive search query q keeps matching node AND its immediate 1-hop neighbors
    const searched = extractSubgraphWithCounts(graph, {
      scope: 'all',
      q: 'RF-1.5',
      visibleKinds: allVisible,
    });
    assert.ok(searched.subgraph.nodesById.has('item:RF-1.5'));
    assert.ok(searched.subgraph.nodesById.has(decisionNodeId('ADR-0001')), '1-hop governing ADR kept');
    assert.ok(!searched.subgraph.nodesById.has('item:RF-1.20'), 'Unrelated sibling excluded by search');

    // Un-IDd item (parser leaves item.id undefined for FR-API-003-OLD): nodeContextKey matches node.id
    const legacyItem = doc.modules[0].items[25];
    assert.strictEqual(legacyItem.id, undefined);
    const legacyNode = graph.nodesById.get(itemNodeId(legacyItem))!;
    assert.ok(legacyNode);
    assert.strictEqual(nodeContextKey(legacyNode), legacyNode.id);
    assert.strictEqual(nodeContextKey(legacyNode), 'item:' + legacyItem.rawLine);
  });

  test('resolveEffectiveScope switches to first active module above threshold and handles stale module index', () => {
    const { doc, graph } = buildSample();
    const state = createDefaultGraphState();
    assert.ok(graph.nodes.length <= LARGE_GRAPH_THRESHOLD);
    assert.strictEqual(resolveEffectiveScope(graph, doc.modules, state), 'all');

    // Invalid stale module index falls back cleanly
    state.scope = 'module:99';
    assert.strictEqual(resolveEffectiveScope(graph, doc.modules, state), 'all');

    // Valid module index is preserved
    state.scope = 'module:1';
    assert.strictEqual(resolveEffectiveScope(graph, doc.modules, state), 'module:1');

    // Above LARGE_GRAPH_THRESHOLD with an Archive module first, selects first non-archive module
    const bigLines = [
      '<!-- open-items-schema: v2 -->',
      '# Large Backlog',
      '',
      '## 🗄️ Archive',
      '- [x] **OLD-1: Archived item** — `Impl`',
      '',
      '## Modulo 1 - Active',
      ...Array.from({ length: LARGE_GRAPH_THRESHOLD + 5 }, (_, i) => `- [ ] **RF-1.${i + 1}: Item ${i + 1}** — \`Spec\``),
    ].join('\n');
    const bigDoc = parseDocument(bigLines, 'docs/releases/open-items.md');
    const bigGraph = buildProvenanceGraph(bigDoc, undefined, []);
    assert.ok(bigGraph.nodes.length > LARGE_GRAPH_THRESHOLD);
    assert.strictEqual(resolveEffectiveScope(bigGraph, bigDoc.modules, createDefaultGraphState()), 'module:1');
  });
});

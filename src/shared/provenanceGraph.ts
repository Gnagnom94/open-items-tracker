// ── Provenance Graph & Layered DAG Layout Engine ────────────────────────────
// Pure TypeScript: no DOM, no Node fs, no VS Code imports.
// Shared between the browser webview (lineage drawer + 2D Map tab) and Node tests.

import type {
  DecisionRegister,
  Evidence,
  InboxEntry,
  OpenItem,
  ParsedDocument,
} from './types';

export type GraphNodeKind = 'source' | 'decision' | 'inbox' | 'item';

export type GraphEdgeKind =
  | 'source-decision'
  | 'source-inbox'
  | 'source-item'
  | 'supersedes'
  | 'governs'
  | 'moved-away'
  | 'inbox-item'
  | 'item-ref';

export interface MarkdownLinkRef {
  label: string;
  target: string;
}

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  title: string;
  status?: string;
  evidence?: Evidence;
  moduleIndex?: number;
  moduleTitle?: string;
  date?: string;
  sourcePath?: string;
  sourceLine?: number;
  hasIssues: boolean;
  issueCount: number;
  scopeChange?: boolean;
  /** Entity identifier used by navigation / @ context: ADR id, item id/text, inbox key, or source path. */
  rawRef: string;
  /** Exact rawLine for backlog items. */
  rawLine?: string;
  /** Code/prototype links extracted from an item's note. */
  codeLinks?: MarkdownLinkRef[];
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: GraphEdgeKind;
  tentative?: boolean;
}

export interface ProvenanceGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  nodesById: ReadonlyMap<string, GraphNode>;
  outgoing: ReadonlyMap<string, GraphEdge[]>;
  incoming: ReadonlyMap<string, GraphEdge[]>;
}

export type LineageDecisionRole =
  | 'governs'
  | 'moved-away'
  | 'superseded-ancestor'
  | 'superseding-descendant'
  | 'self'
  | 'linked';

export interface LineageDecisionEntry {
  node: GraphNode;
  role: LineageDecisionRole;
  supersedes: string[];
  supersededBy: string[];
}

export interface LineageInboxEntry {
  node: GraphNode;
  tentative: boolean;
}

export interface LineageChain {
  rootNodeId: string;
  rootNode?: GraphNode;
  sources: GraphNode[];
  decisions: LineageDecisionEntry[];
  inbox: LineageInboxEntry[];
  items: GraphNode[];
  relatedItems: GraphNode[];
  codeLinks: MarkdownLinkRef[];
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  upstreamNodeIds: Set<string>;
  downstreamNodeIds: Set<string>;
}

export interface GraphFilterOptions {
  focusNodeId?: string;
  includeSiblings?: boolean;
  scope: string; // 'all' | 'rework-issues' | 'decisions-only' | 'module:<idx>'
  q?: string;
  visibleKinds: Record<GraphNodeKind, boolean>;
}

export interface PositionedNode {
  node: GraphNode;
  columnKey: string;
  columnIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedEdge {
  edge: GraphEdge;
  path: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

export interface PositionedColumn {
  key: string;
  kind: GraphNodeKind;
  label: string;
  x: number;
  width: number;
  count: number;
}

export interface PositionedGraph {
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  columns: PositionedColumn[];
  bounds: { width: number; height: number };
}

// ── Pure normalization & ID helpers ──────────────────────────────────────────

const ADR_ID_RE = /\bADR-\d{4}\b/g;
const ADR_ARROW_RE = /(ADR-\d{4})\s*(?:→|->)\s*(ADR-\d{4})/g;
const ITEM_ID_REF_RE = /\b([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+(?:\.\d+)*)\b/g;
const DATE_RE = /(\d{4}-\d{2}-\d{2})/;
const MD_LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g;

export function normalizeSourcePath(rawPath: string): string {
  const withoutAnchor = rawPath.trim().split('#')[0].trim();
  return withoutAnchor
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/');
}

export function sourceKindOf(normPath: string): 'call' | 'diary' | 'spec' {
  if (/(?:^|\/)calls?\//i.test(normPath)) { return 'call'; }
  if (/(?:^|\/)diary\//i.test(normPath)) { return 'diary'; }
  return 'spec';
}

export function sourceLabelOf(normPath: string): string {
  const clean = normalizeSourcePath(normPath);
  const parts = clean.split('/');
  const base = parts[parts.length - 1] || clean;
  return base.replace(/\.md$/i, '');
}

export function sourceDateOf(normPath: string): string | undefined {
  const m = normPath.match(DATE_RE);
  return m ? m[1] : undefined;
}

export function sourceNodeId(rawPath: string): string {
  return 'source:' + normalizeSourcePath(rawPath);
}

export function decisionNodeId(decisionId: string): string {
  return 'decision:' + decisionId.trim();
}

export function inboxNodeId(entryKey: string): string {
  return 'inbox:' + entryKey;
}

export function itemNodeId(item: Pick<OpenItem, 'id' | 'rawLine' | 'text'>): string {
  return 'item:' + (item.id || item.rawLine || item.text);
}

export function extractMarkdownLinks(text: string): MarkdownLinkRef[] {
  if (!text) { return []; }
  const links: MarkdownLinkRef[] = [];
  const seen = new Set<string>();
  MD_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MD_LINK_RE.exec(text)) !== null) {
    const label = match[1].trim();
    const target = match[2].trim();
    if (!target || /^(?:https?:|mailto:|#)/i.test(target)) { continue; }
    if (seen.has(target)) { continue; }
    seen.add(target);
    links.push({ label, target });
  }
  return links;
}

function isDocumentSourceLink(normPath: string, knownSourcePaths: ReadonlySet<string>): boolean {
  if (knownSourcePaths.has(normPath)) { return true; }
  return /(?:^|\/)(?:calls?|diary|requirements|specs|proposals)\//i.test(normPath) && /\.md$/i.test(normPath);
}

export function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) { return clean; }
  return clean.slice(0, maxLen - 1).trimEnd() + '…';
}

function stripIdPrefix(text: string, id?: string): string {
  if (!id) { return text; }
  const re = new RegExp('^' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[:\\-–—]?\\s*', 'i');
  const stripped = text.replace(re, '').trim();
  return stripped || text;
}

function createGraph(nodes: GraphNode[], edges: GraphEdge[]): ProvenanceGraph {
  const nodesById = new Map<string, GraphNode>();
  const outgoing = new Map<string, GraphEdge[]>();
  const incoming = new Map<string, GraphEdge[]>();
  for (const n of nodes) {
    nodesById.set(n.id, n);
    outgoing.set(n.id, []);
    incoming.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodesById.has(e.from) || !nodesById.has(e.to)) { continue; }
    outgoing.get(e.from)!.push(e);
    incoming.get(e.to)!.push(e);
  }
  return { nodes, edges, nodesById, outgoing, incoming };
}

// ── Build full provenance graph ──────────────────────────────────────────────

export function buildProvenanceGraph(
  doc: ParsedDocument,
  register?: DecisionRegister,
  inbox: InboxEntry[] = []
): ProvenanceGraph {
  const nodes: GraphNode[] = [];
  const nodesById = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const edgeKeys = new Set<string>();

  const addNode = (node: GraphNode): GraphNode => {
    const existing = nodesById.get(node.id);
    if (existing) { return existing; }
    nodesById.set(node.id, node);
    nodes.push(node);
    return node;
  };

  const addEdge = (from: string, to: string, kind: GraphEdgeKind, tentative = false): void => {
    if (from === to || !nodesById.has(from) || !nodesById.has(to)) { return; }
    const key = `${from}|${to}|${kind}`;
    if (edgeKeys.has(key)) { return; }
    edgeKeys.add(key);
    edges.push({ id: `e:${edges.length}`, from, to, kind, tentative: tentative || undefined });
  };

  const ensureSourceNode = (rawPath: string): GraphNode | undefined => {
    const norm = normalizeSourcePath(rawPath);
    if (!norm) { return undefined; }
    const id = sourceNodeId(norm);
    return addNode({
      id,
      kind: 'source',
      label: truncateText(sourceLabelOf(norm), 30),
      title: norm,
      status: sourceKindOf(norm),
      date: sourceDateOf(norm),
      sourcePath: norm,
      hasIssues: false,
      issueCount: 0,
      rawRef: norm,
    });
  };

  // 1. Decision nodes + their Source nodes
  const decisions = (register && register.decisions) || [];
  for (const d of decisions) {
    const dNode = addNode({
      id: decisionNodeId(d.id),
      kind: 'decision',
      label: d.id,
      title: d.title || d.id,
      status: d.status,
      date: d.date,
      sourcePath: d.source ? normalizeSourcePath(d.source) : undefined,
      hasIssues: d.issues.length > 0,
      issueCount: d.issues.length,
      scopeChange: d.scopeChange,
      rawRef: d.id,
    });
    if (d.source) {
      const sNode = ensureSourceNode(d.source);
      if (sNode) { addEdge(sNode.id, dNode.id, 'source-decision'); }
    }
  }

  // Placeholder nodes for missing ADR references so broken links show up clearly
  const unknownRefs = (register && register.unknownRefs) || {};
  for (const missingId of Object.keys(unknownRefs)) {
    addNode({
      id: decisionNodeId(missingId),
      kind: 'decision',
      label: missingId,
      title: `${missingId} (missing from register)`,
      status: 'missing',
      hasIssues: true,
      issueCount: 1,
      rawRef: missingId,
    });
  }

  // Decision supersession edges (chronological: old -> new)
  for (const d of decisions) {
    const newerId = decisionNodeId(d.id);
    for (const oldRef of d.supersedes) {
      const olderNode = nodesById.get(decisionNodeId(oldRef)) ?? addNode({
        id: decisionNodeId(oldRef),
        kind: 'decision',
        label: oldRef,
        title: `${oldRef} (missing from register)`,
        status: 'missing',
        hasIssues: true,
        issueCount: 1,
        rawRef: oldRef,
      });
      addEdge(olderNode.id, newerId, 'supersedes');
    }
  }

  // 2. Item nodes
  interface IndexedItem {
    item: OpenItem;
    node: GraphNode;
  }
  const indexedItems: IndexedItem[] = [];
  const itemNodeByItemId = new Map<string, GraphNode>();
  const itemNodeByText = new Map<string, GraphNode>();

  doc.modules.forEach((mod, modIdx) => {
    const allModItems = mod.items.concat(
      mod.subSections.reduce((acc: OpenItem[], sub) => acc.concat(sub.items), [])
    );
    for (const item of allModItems) {
      const nId = itemNodeId(item);
      const cleanTitle = stripIdPrefix(item.text, item.id);
      const label = item.id ? item.id : truncateText(item.text, 24);
      const node = addNode({
        id: nId,
        kind: 'item',
        label,
        title: cleanTitle,
        status: item.status,
        evidence: item.evidence,
        moduleIndex: modIdx,
        moduleTitle: mod.title,
        date: item.date,
        hasIssues: Boolean(item.issues && item.issues.length > 0),
        issueCount: item.issues ? item.issues.length : 0,
        rawRef: item.id || item.text,
        rawLine: item.rawLine,
        codeLinks: [],
      });
      indexedItems.push({ item, node });
      if (item.id) { itemNodeByItemId.set(item.id, node); }
      itemNodeByText.set(item.text, node);
    }
  });

  // 3. Decision -> Item edges (governs & moved-away)
  for (const { item, node } of indexedItems) {
    if (!item.adrRefs || item.adrRefs.length === 0) { continue; }
    const joined = item.adrRefs.join(' ');
    const movedFrom = new Set<string>();
    ADR_ARROW_RE.lastIndex = 0;
    let arrowMatch: RegExpExecArray | null;
    while ((arrowMatch = ADR_ARROW_RE.exec(joined)) !== null) {
      movedFrom.add(arrowMatch[1]);
    }

    const seenAdrs = new Set<string>();
    ADR_ID_RE.lastIndex = 0;
    let adrMatch: RegExpExecArray | null;
    while ((adrMatch = ADR_ID_RE.exec(joined)) !== null) {
      const ref = adrMatch[0];
      if (seenAdrs.has(ref)) { continue; }
      seenAdrs.add(ref);
      const dNode = nodesById.get(decisionNodeId(ref)) ?? addNode({
        id: decisionNodeId(ref),
        kind: 'decision',
        label: ref,
        title: `${ref} (missing from register)`,
        status: 'missing',
        hasIssues: true,
        issueCount: 1,
        rawRef: ref,
      });
      addEdge(dNode.id, node.id, movedFrom.has(ref) ? 'moved-away' : 'governs');
    }
  }

  // 4. Inbox nodes + Source -> Inbox + Inbox -> Item edges
  const sourceIdsLinkedToItemViaInbox = new Map<string, Set<string>>();
  for (const entry of inbox) {
    if (entry.discarded) { continue; }
    const targetItem =
      (entry.linkedItemId && (itemNodeByItemId.get(entry.linkedItemId) || itemNodeByText.get(entry.linkedItemId))) ||
      (!entry.linkedItemId && entry.similarItemId
        ? (itemNodeByItemId.get(entry.similarItemId) || itemNodeByText.get(entry.similarItemId))
        : undefined);

    const status = entry.linkedItemId ? 'linked' : 'pending';
    const inNode = addNode({
      id: inboxNodeId(entry.key),
      kind: 'inbox',
      label: truncateText(entry.text, 28),
      title: entry.text,
      status: `${entry.kind}:${status}`,
      date: entry.sourceDate,
      sourcePath: normalizeSourcePath(entry.sourcePath),
      sourceLine: entry.line,
      hasIssues: false,
      issueCount: 0,
      rawRef: entry.key,
    });

    const sNode = ensureSourceNode(entry.sourcePath);
    if (sNode) {
      addEdge(sNode.id, inNode.id, 'source-inbox');
    }
    if (targetItem) {
      const isTentative = !entry.linkedItemId;
      addEdge(inNode.id, targetItem.id, 'inbox-item', isTentative);
      if (sNode && !isTentative) {
        let sSet = sourceIdsLinkedToItemViaInbox.get(targetItem.id);
        if (!sSet) { sSet = new Set(); sourceIdsLinkedToItemViaInbox.set(targetItem.id, sSet); }
        sSet.add(sNode.id);
      }
    }
  }

  // Collect all known source paths for classifying markdown links inside item notes
  const knownSourcePaths = new Set<string>();
  for (const n of nodes) {
    if (n.kind === 'source' && n.sourcePath) { knownSourcePaths.add(n.sourcePath); }
  }

  // 5. Item -> Item note references + Code links + direct Source -> Item fallback links
  const knownItemIds = new Set<string>(itemNodeByItemId.keys());
  for (const { item, node } of indexedItems) {
    const noteText = item.note || '';
    if (!noteText) { continue; }

    // Cross-item ID mentions in notes (e.g. "sostituisce RF-1.1", "Target: RF-1.28")
    ITEM_ID_REF_RE.lastIndex = 0;
    let idMatch: RegExpExecArray | null;
    while ((idMatch = ITEM_ID_REF_RE.exec(noteText)) !== null) {
      const refId = idMatch[1];
      if (refId === item.id || /^ADR-\d{4}$/.test(refId)) { continue; }
      if (!knownItemIds.has(refId)) { continue; }
      const targetNode = itemNodeByItemId.get(refId);
      if (targetNode) {
        addEdge(node.id, targetNode.id, 'item-ref');
      }
    }

    // Markdown links: separate source documents from code/prototype evidence links
    const links = extractMarkdownLinks(noteText);
    const codeLinks: MarkdownLinkRef[] = [];
    const alreadyFromInbox = sourceIdsLinkedToItemViaInbox.get(node.id);
    for (const link of links) {
      const norm = normalizeSourcePath(link.target);
      if (isDocumentSourceLink(norm, knownSourcePaths)) {
        const sNode = ensureSourceNode(norm);
        if (sNode && !(alreadyFromInbox && alreadyFromInbox.has(sNode.id))) {
          addEdge(sNode.id, node.id, 'source-item');
        }
      } else {
        codeLinks.push(link);
      }
    }
    node.codeLinks = codeLinks;
  }

  return createGraph(nodes, edges);
}

// ── Lineage extraction (cycle-safe upstream + downstream traversal) ──────────

const TRANSITIVE_LINEAGE_EDGES = new Set<GraphEdgeKind>([
  'source-decision',
  'source-inbox',
  'source-item',
  'supersedes',
  'governs',
  'moved-away',
  'inbox-item',
]);

export function extractLineage(graph: ProvenanceGraph, rootNodeId: string): LineageChain {
  const rootNode = graph.nodesById.get(rootNodeId);
  const upstreamNodeIds = new Set<string>();
  const downstreamNodeIds = new Set<string>();
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();

  if (!rootNode) {
    return {
      rootNodeId,
      rootNode: undefined,
      sources: [],
      decisions: [],
      inbox: [],
      items: [],
      relatedItems: [],
      codeLinks: [],
      nodeIds,
      edgeIds,
      upstreamNodeIds,
      downstreamNodeIds,
    };
  }

  nodeIds.add(rootNodeId);

  // Track direct relationships to the root node for richer role labels
  const directGovernsDecisions = new Set<string>();
  const directMovedAwayDecisions = new Set<string>();
  const inboxTentativeByNode = new Map<string, boolean>();

  for (const e of graph.incoming.get(rootNodeId) || []) {
    if (e.kind === 'governs') { directGovernsDecisions.add(e.from); }
    if (e.kind === 'moved-away') { directMovedAwayDecisions.add(e.from); }
    if (e.kind === 'inbox-item') { inboxTentativeByNode.set(e.from, Boolean(e.tentative)); }
  }

  // Upstream BFS (cycle-safe)
  const upQueue: string[] = [rootNodeId];
  const upVisited = new Set<string>([rootNodeId]);
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    const inc = graph.incoming.get(cur) || [];
    for (const e of inc) {
      if (!TRANSITIVE_LINEAGE_EDGES.has(e.kind)) { continue; }
      // Avoid walking into unrelated tentative inbox matches unless directly attached to root
      if (e.tentative && cur !== rootNodeId) { continue; }
      edgeIds.add(e.id);
      if (!upVisited.has(e.from)) {
        upVisited.add(e.from);
        upstreamNodeIds.add(e.from);
        nodeIds.add(e.from);
        upQueue.push(e.from);
      }
    }
  }

  // Downstream BFS (cycle-safe)
  const downQueue: string[] = [rootNodeId];
  const downVisited = new Set<string>([rootNodeId]);
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!;
    const out = graph.outgoing.get(cur) || [];
    for (const e of out) {
      if (!TRANSITIVE_LINEAGE_EDGES.has(e.kind)) { continue; }
      if (e.tentative && cur !== rootNodeId) { continue; }
      edgeIds.add(e.id);
      if (!downVisited.has(e.to)) {
        downVisited.add(e.to);
        downstreamNodeIds.add(e.to);
        nodeIds.add(e.to);
        downQueue.push(e.to);
      }
    }
  }

  // 1-hop lateral item-ref relationships for the root item
  const relatedItemIds = new Set<string>();
  if (rootNode.kind === 'item') {
    for (const e of graph.outgoing.get(rootNodeId) || []) {
      if (e.kind === 'item-ref') {
        relatedItemIds.add(e.to);
        nodeIds.add(e.to);
        edgeIds.add(e.id);
      }
    }
    for (const e of graph.incoming.get(rootNodeId) || []) {
      if (e.kind === 'item-ref') {
        relatedItemIds.add(e.from);
        nodeIds.add(e.from);
        edgeIds.add(e.id);
      }
    }
  }

  // Also include any internal edges between already-discovered lineage nodes (e.g. supersedes between two governing ADRs)
  for (const e of graph.edges) {
    if (nodeIds.has(e.from) && nodeIds.has(e.to) && TRANSITIVE_LINEAGE_EDGES.has(e.kind)) {
      edgeIds.add(e.id);
    }
  }

  const sources: GraphNode[] = [];
  const decisionNodes: GraphNode[] = [];
  const inboxList: LineageInboxEntry[] = [];
  const items: GraphNode[] = [];
  const relatedItems: GraphNode[] = [];

  for (const id of nodeIds) {
    const n = graph.nodesById.get(id);
    if (!n) { continue; }
    if (n.kind === 'source') {
      sources.push(n);
    } else if (n.kind === 'decision') {
      decisionNodes.push(n);
    } else if (n.kind === 'inbox') {
      const tentative = inboxTentativeByNode.has(n.id) ? Boolean(inboxTentativeByNode.get(n.id)) : false;
      inboxList.push({ node: n, tentative });
    } else if (n.kind === 'item') {
      if (id === rootNodeId) { continue; }
      if (relatedItemIds.has(id)) { relatedItems.push(n); }
      else { items.push(n); }
    }
  }

  sources.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.label.localeCompare(b.label));
  decisionNodes.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.label.localeCompare(b.label));
  inboxList.sort((a, b) => Number(a.tentative) - Number(b.tentative) || (b.node.date || '').localeCompare(a.node.date || ''));
  items.sort((a, b) => (a.moduleIndex ?? 0) - (b.moduleIndex ?? 0) || a.label.localeCompare(b.label));
  relatedItems.sort((a, b) => a.label.localeCompare(b.label));

  const decisionSet = new Set(decisionNodes.map(d => d.id));
  const decisions: LineageDecisionEntry[] = decisionNodes.map((d) => {
    let role: LineageDecisionRole = 'linked';
    if (d.id === rootNodeId) {
      role = 'self';
    } else if (directGovernsDecisions.has(d.id)) {
      role = 'governs';
    } else if (directMovedAwayDecisions.has(d.id)) {
      role = 'moved-away';
    } else if (upstreamNodeIds.has(d.id)) {
      role = 'superseded-ancestor';
    } else if (downstreamNodeIds.has(d.id)) {
      role = 'superseding-descendant';
    }
    const supersedes = (graph.incoming.get(d.id) || [])
      .filter(e => e.kind === 'supersedes' && decisionSet.has(e.from))
      .map(e => graph.nodesById.get(e.from)!.label);
    const supersededBy = (graph.outgoing.get(d.id) || [])
      .filter(e => e.kind === 'supersedes' && decisionSet.has(e.to))
      .map(e => graph.nodesById.get(e.to)!.label);
    return { node: d, role, supersedes, supersededBy };
  });

  return {
    rootNodeId,
    rootNode,
    sources,
    decisions,
    inbox: inboxList,
    items,
    relatedItems,
    codeLinks: rootNode.codeLinks ? rootNode.codeLinks.slice() : [],
    nodeIds,
    edgeIds,
    upstreamNodeIds,
    downstreamNodeIds,
  };
}

// ── Subgraph filtering (Focus / Ego-graph + Overview scopes) ─────────────────

const MAX_FOCUS_SIBLINGS = 20;

export interface SubgraphWithCounts {
  subgraph: ProvenanceGraph;
  layerCounts: Record<GraphNodeKind, number>;
}

/** Single multi-source O(V + E) BFS collecting upstream (and optionally downstream) provenance nodes. */
function collectMultiSourceReachable(
  graph: ProvenanceGraph,
  seeds: readonly string[],
  includeDownstream: boolean,
  includeLateralItemRefs: boolean
): Set<string> {
  const seedSet = new Set<string>(seeds);
  const kept = new Set<string>(seeds);
  const upQueue: string[] = seeds.slice();
  const upVisited = new Set<string>(seeds);

  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    const isSeed = seedSet.has(cur);
    for (const e of graph.incoming.get(cur) || []) {
      if (!TRANSITIVE_LINEAGE_EDGES.has(e.kind)) { continue; }
      if (e.tentative && !isSeed) { continue; }
      if (!upVisited.has(e.from)) {
        upVisited.add(e.from);
        kept.add(e.from);
        upQueue.push(e.from);
      }
    }
  }

  if (includeDownstream) {
    const downQueue: string[] = seeds.slice();
    const downVisited = new Set<string>(seeds);
    while (downQueue.length > 0) {
      const cur = downQueue.shift()!;
      const isSeed = seedSet.has(cur);
      for (const e of graph.outgoing.get(cur) || []) {
        if (!TRANSITIVE_LINEAGE_EDGES.has(e.kind)) { continue; }
        if (e.tentative && !isSeed) { continue; }
        if (!downVisited.has(e.to)) {
          downVisited.add(e.to);
          kept.add(e.to);
          downQueue.push(e.to);
        }
      }
    }
  }

  if (includeLateralItemRefs) {
    for (const seed of seeds) {
      if (graph.nodesById.get(seed)?.kind !== 'item') { continue; }
      for (const e of graph.outgoing.get(seed) || []) {
        if (e.kind === 'item-ref') { kept.add(e.to); }
      }
      for (const e of graph.incoming.get(seed) || []) {
        if (e.kind === 'item-ref') { kept.add(e.from); }
      }
    }
  }

  return kept;
}

export function extractSubgraphWithCounts(graph: ProvenanceGraph, options: GraphFilterOptions): SubgraphWithCounts {
  let keptIds = new Set<string>();

  if (options.focusNodeId && graph.nodesById.has(options.focusNodeId)) {
    const lineage = extractLineage(graph, options.focusNodeId);
    keptIds = new Set(lineage.nodeIds);

    if (options.includeSiblings) {
      const focusNode = graph.nodesById.get(options.focusNodeId)!;
      if (focusNode.kind === 'item') {
        let added = 0;
        for (const dec of lineage.decisions) {
          for (const e of graph.outgoing.get(dec.node.id) || []) {
            if ((e.kind === 'governs' || e.kind === 'moved-away') && !keptIds.has(e.to)) {
              keptIds.add(e.to);
              added++;
              if (added >= MAX_FOCUS_SIBLINGS) { break; }
            }
          }
          if (added >= MAX_FOCUS_SIBLINGS) { break; }
        }
      }
    }
  } else {
    // Overview mode by scope (O(V + E) single-pass multi-source BFS)
    const scope = options.scope || 'all';
    if (scope === 'all') {
      for (const n of graph.nodes) { keptIds.add(n.id); }
    } else if (scope === 'decisions-only') {
      for (const n of graph.nodes) {
        if (n.kind === 'decision') {
          keptIds.add(n.id);
          for (const e of graph.incoming.get(n.id) || []) {
            if (e.kind === 'source-decision') { keptIds.add(e.from); }
          }
        }
      }
    } else if (scope === 'rework-issues') {
      const seeds: string[] = [];
      for (const n of graph.nodes) {
        if (n.hasIssues || n.status === 'rework' || n.status === 'missing') {
          seeds.push(n.id);
        }
      }
      keptIds = collectMultiSourceReachable(graph, seeds, true, true);
    } else if (scope.startsWith('module:')) {
      const modIdx = parseInt(scope.slice('module:'.length), 10);
      const seeds = graph.nodes.filter(n => n.kind === 'item' && n.moduleIndex === modIdx).map(n => n.id);
      keptIds = collectMultiSourceReachable(graph, seeds, false, true);
    } else {
      for (const n of graph.nodes) { keptIds.add(n.id); }
    }
  }

  // Optional search query filter (keeps matching nodes + immediate neighbors)
  const q = (options.q || '').trim().toLowerCase();
  if (q) {
    const matched = new Set<string>();
    for (const id of keptIds) {
      const n = graph.nodesById.get(id);
      if (!n) { continue; }
      const hay = `${n.label} ${n.title} ${n.status || ''} ${n.moduleTitle || ''} ${n.sourcePath || ''}`.toLowerCase();
      if (hay.indexOf(q) !== -1) { matched.add(id); }
    }
    const expanded = new Set<string>(matched);
    for (const id of matched) {
      for (const e of graph.incoming.get(id) || []) {
        if (keptIds.has(e.from)) { expanded.add(e.from); }
      }
      for (const e of graph.outgoing.get(id) || []) {
        if (keptIds.has(e.to)) { expanded.add(e.to); }
      }
    }
    keptIds = expanded;
  }

  // Count per layer before applying visibleKinds mask, then build filtered subgraph in one pass
  const layerCounts: Record<GraphNodeKind, number> = { source: 0, decision: 0, inbox: 0, item: 0 };
  const finalNodes: GraphNode[] = [];
  const finalIds = new Set<string>();
  for (const n of graph.nodes) {
    if (!keptIds.has(n.id)) { continue; }
    layerCounts[n.kind]++;
    if (!options.visibleKinds[n.kind] && n.id !== options.focusNodeId) { continue; }
    finalNodes.push(n);
    finalIds.add(n.id);
  }

  const finalEdges = graph.edges.filter(e => finalIds.has(e.from) && finalIds.has(e.to));
  return { subgraph: createGraph(finalNodes, finalEdges), layerCounts };
}

export function extractSubgraph(graph: ProvenanceGraph, options: GraphFilterOptions): ProvenanceGraph {
  return extractSubgraphWithCounts(graph, options).subgraph;
}

// ── Deterministic Layered DAG Layout (left-to-right columns + Bezier edges) ──

const NODE_DIMS: Record<GraphNodeKind, { width: number; height: number }> = {
  source: { width: 176, height: 50 },
  decision: { width: 184, height: 54 },
  inbox: { width: 186, height: 54 },
  item: { width: 214, height: 56 },
};

const COL_GAP = 68;
const ROW_GAP = 14;
const PAD_X = 24;
const PAD_TOP = 42;
const PAD_BOTTOM = 24;
const MAX_DECISION_DEPTH = 4;

/** Cycle-safe longest-path depth within the decision `supersedes` subgraph. */
function computeDecisionDepths(subgraph: ProvenanceGraph): Map<string, number> {
  const decisionIds = subgraph.nodes.filter(n => n.kind === 'decision').map(n => n.id);
  const depth = new Map<string, number>();
  const visiting = new Set<string>();

  const getDepth = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) { return cached; }
    if (visiting.has(id)) { return 0; }
    visiting.add(id);
    let maxParent = -1;
    for (const e of subgraph.incoming.get(id) || []) {
      if (e.kind === 'supersedes' && subgraph.nodesById.get(e.from)?.kind === 'decision') {
        const pd = getDepth(e.from);
        if (pd > maxParent) { maxParent = pd; }
      }
    }
    visiting.delete(id);
    const d = Math.min(MAX_DECISION_DEPTH, maxParent + 1);
    depth.set(id, d);
    return d;
  };

  for (const id of decisionIds) { getDepth(id); }
  return depth;
}

export function layoutLayeredGraph(subgraph: ProvenanceGraph): PositionedGraph {
  if (subgraph.nodes.length === 0) {
    return { nodes: [], edges: [], columns: [], bounds: { width: 480, height: 240 } };
  }

  const decisionDepths = computeDecisionDepths(subgraph);
  const buckets = new Map<string, { kind: GraphNodeKind; label: string; nodes: GraphNode[] }>();

  const pushBucket = (key: string, kind: GraphNodeKind, label: string, node: GraphNode): void => {
    let b = buckets.get(key);
    if (!b) {
      b = { kind, label, nodes: [] };
      buckets.set(key, b);
    }
    b.nodes.push(node);
  };

  for (const n of subgraph.nodes) {
    if (n.kind === 'source') {
      pushBucket('0:source', 'source', 'Sources', n);
    } else if (n.kind === 'decision') {
      const d = decisionDepths.get(n.id) ?? 0;
      pushBucket(`1:${d}:decision`, 'decision', d === 0 ? 'Decisions' : `Decisions (v${d + 1})`, n);
    } else if (n.kind === 'inbox') {
      pushBucket('2:inbox', 'inbox', 'Inbox', n);
    } else {
      pushBucket('3:item', 'item', 'Items', n);
    }
  }

  const orderedKeys = Array.from(buckets.keys()).sort();
  const maxNodesInCol = orderedKeys.reduce((m, k) => Math.max(m, buckets.get(k)!.nodes.length), 1);

  // Assign vertical order inside each column using a 1-pass barycenter heuristic
  const yRank = new Map<string, number>();
  orderedKeys.forEach((key, colIdx) => {
    const bucket = buckets.get(key)!;
    if (colIdx === 0) {
      bucket.nodes.sort((a, b) =>
        (b.date || '').localeCompare(a.date || '') ||
        (a.moduleIndex ?? 0) - (b.moduleIndex ?? 0) ||
        a.label.localeCompare(b.label)
      );
    } else {
      const barycenter = (n: GraphNode): number => {
        const inc = subgraph.incoming.get(n.id) || [];
        let sum = 0;
        let cnt = 0;
        for (const e of inc) {
          const r = yRank.get(e.from);
          if (r !== undefined) { sum += r; cnt++; }
        }
        return cnt > 0 ? sum / cnt : Number.POSITIVE_INFINITY;
      };
      bucket.nodes.sort((a, b) => {
        const ba = barycenter(a);
        const bb = barycenter(b);
        if (ba !== bb) { return ba - bb; }
        if ((a.moduleIndex ?? 0) !== (b.moduleIndex ?? 0)) {
          return (a.moduleIndex ?? 0) - (b.moduleIndex ?? 0);
        }
        return (b.date || '').localeCompare(a.date || '') || a.label.localeCompare(b.label);
      });
    }
    bucket.nodes.forEach((n, idx) => yRank.set(n.id, idx));
  });

  // Compute total height from the tallest column so shorter columns center cleanly
  const colHeights = orderedKeys.map((key) => {
    const b = buckets.get(key)!;
    const h = NODE_DIMS[b.kind].height;
    return b.nodes.length * h + Math.max(0, b.nodes.length - 1) * ROW_GAP;
  });
  const maxColHeight = Math.max(120, ...colHeights);

  const positionedNodes: PositionedNode[] = [];
  const posById = new Map<string, PositionedNode>();
  const columns: PositionedColumn[] = [];

  let cursorX = PAD_X;
  orderedKeys.forEach((key, colIdx) => {
    const bucket = buckets.get(key)!;
    const dims = NODE_DIMS[bucket.kind];
    const colHeight = colHeights[colIdx];
    const startY = PAD_TOP + (maxNodesInCol <= 14 ? Math.round((maxColHeight - colHeight) / 2) : 0);

    columns.push({
      key,
      kind: bucket.kind,
      label: bucket.label,
      x: cursorX,
      width: dims.width,
      count: bucket.nodes.length,
    });

    bucket.nodes.forEach((node, rowIdx) => {
      const p: PositionedNode = {
        node,
        columnKey: key,
        columnIndex: colIdx,
        x: cursorX,
        y: startY + rowIdx * (dims.height + ROW_GAP),
        width: dims.width,
        height: dims.height,
      };
      positionedNodes.push(p);
      posById.set(node.id, p);
    });

    cursorX += dims.width + COL_GAP;
  });

  const totalWidth = Math.max(480, cursorX - COL_GAP + PAD_X + 28);
  const totalHeight = Math.max(240, PAD_TOP + maxColHeight + PAD_BOTTOM);

  const positionedEdges: PositionedEdge[] = [];
  for (const edge of subgraph.edges) {
    const a = posById.get(edge.from);
    const b = posById.get(edge.to);
    if (!a || !b) { continue; }

    let fromX: number;
    let fromY: number;
    let toX: number;
    let toY: number;
    let path: string;

    if (a.columnIndex < b.columnIndex) {
      fromX = a.x + a.width;
      fromY = a.y + a.height / 2;
      toX = b.x;
      toY = b.y + b.height / 2;
      const dx = Math.max(28, (toX - fromX) * 0.48);
      const skipsCol = b.columnIndex - a.columnIndex > 1;
      const bow = skipsCol && Math.abs(toY - fromY) < 44 ? -44 : 0;
      path = `M ${fromX} ${fromY} C ${fromX + dx} ${fromY + bow}, ${toX - dx} ${toY + bow}, ${toX} ${toY}`;
    } else if (a.columnIndex === b.columnIndex) {
      // Same-column link (e.g. item-ref between two items): neat arc along the right edge
      fromX = a.x + a.width;
      fromY = a.y + a.height / 2;
      toX = b.x + b.width;
      toY = b.y + b.height / 2;
      const arc = Math.min(54, Math.max(22, Math.abs(toY - fromY) * 0.25));
      path = `M ${fromX} ${fromY} C ${fromX + arc} ${fromY}, ${toX + arc} ${toY}, ${toX} ${toY}`;
    } else {
      // Rare backward cycle edge: route gently along bottom-to-top arc
      fromX = a.x;
      fromY = a.y + a.height / 2;
      toX = b.x + b.width;
      toY = b.y + b.height / 2;
      const dx = Math.max(32, (fromX - toX) * 0.45);
      path = `M ${fromX} ${fromY} C ${fromX - dx} ${fromY}, ${toX + dx} ${toY}, ${toX} ${toY}`;
    }

    positionedEdges.push({ edge, path, fromX, fromY, toX, toY });
  }

  return {
    nodes: positionedNodes,
    edges: positionedEdges,
    columns,
    bounds: { width: totalWidth, height: totalHeight },
  };
}

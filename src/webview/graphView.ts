// ── 2D Interactive Provenance Map View ───────────────────────────────────────
// Renders the 4th tab (`Map`): layered DAG in pure SVG with mouse + mobile
// multi-touch gestures (1-finger pan with deadzone, 2-finger pinch-to-zoom,
// smooth 2->1 rebase, double-tap focus/fit, brief touch inertia), Focus/Ego-graph
// + filterable Overview modes, non-sticky path highlighting, keyboard a11y,
// ResizeObserver auto-fit, and a docked Node Inspector card.

import type { Module } from '../shared/types';
import {
  decisionNodeId,
  extractLineage,
  extractSubgraphWithCounts,
  inboxNodeId,
  layoutLayeredGraph,
  truncateText,
  type GraphEdge,
  type GraphNode,
  type GraphNodeKind,
  type PositionedGraph,
  type ProvenanceGraph,
} from '../shared/provenanceGraph';
import {
  MIN_SCALE,
  ViewportGestureController,
  zoomAtPoint,
  type ViewportTransform,
} from '../shared/viewportGestures';
import { esc, post } from './dom';

export interface GraphViewState {
  focusNodeId?: string;
  selectedNodeId?: string;
  includeSiblings: boolean;
  /** '' = auto (first non-archive module when total > LARGE_GRAPH_THRESHOLD, else 'all'). */
  scope: string;
  q: string;
  visibleKinds: Record<GraphNodeKind, boolean>;
}

export function createDefaultGraphState(): GraphViewState {
  return {
    focusNodeId: undefined,
    selectedNodeId: undefined,
    includeSiblings: false,
    scope: '',
    q: '',
    visibleKinds: { source: true, decision: true, inbox: true, item: true },
  };
}

export interface GraphViewEnv {
  graph: ProvenanceGraph;
  modules: Module[];
  allowContextSelect?: boolean;
  selectedContextKeys?: ReadonlySet<string>;
  onFocusItem(label: string): void;
  onOpenDecision(id: string): void;
  onFocusInbox(key: string): void;
  onMentionNode?(node: GraphNode): void;
  onStateChange(state: GraphViewState): void;
}

export const LARGE_GRAPH_THRESHOLD = 30;

export function resolveEffectiveScope(graph: ProvenanceGraph, modules: Module[], state: GraphViewState): string {
  if (state.scope) {
    if (state.scope.startsWith('module:')) {
      const idx = parseInt(state.scope.slice('module:'.length), 10);
      if (Number.isFinite(idx) && idx >= 0 && idx < modules.length) {
        return state.scope;
      }
    } else {
      return state.scope;
    }
  }
  if (graph.nodes.length > LARGE_GRAPH_THRESHOLD && modules.length > 0) {
    const firstActive = modules.findIndex(function (m) { return !m.isArchive; });
    return 'module:' + (firstActive >= 0 ? firstActive : 0);
  }
  return 'all';
}

export function nodeContextKey(n: GraphNode): string | undefined {
  // For items, `n.id` is always `'item:' + (item.id || item.rawLine)`, matching webviewMain & contextTrayController.
  if (n.kind === 'item') { return n.id; }
  if (n.kind === 'decision' && n.status !== 'missing') { return decisionNodeId(n.rawRef); }
  if (n.kind === 'inbox') { return inboxNodeId(n.rawRef); }
  return undefined;
}

function nodeStatusBadge(n: GraphNode): string {
  if (n.kind === 'item') {
    return n.evidence || n.status || 'open';
  }
  if (n.kind === 'inbox') {
    return (n.status || 'call').split(':')[0];
  }
  return n.status || n.kind;
}

function nodeStatusClass(n: GraphNode): string {
  if (n.kind === 'inbox') {
    const parts = (n.status || 'call:pending').split(':');
    return 'status-' + parts[0];
  }
  return 'status-' + (n.status || 'default').replace(/[^a-z0-9_-]/gi, '');
}

function edgeMarkerId(edge: GraphEdge): string {
  if (edge.kind === 'governs') { return 'oitArrowGoverns'; }
  if (edge.kind === 'supersedes') { return 'oitArrowSupersedes'; }
  if (edge.kind === 'moved-away') { return 'oitArrowRework'; }
  if (edge.kind === 'inbox-item') { return 'oitArrowInbox'; }
  return 'oitArrowNeutral';
}

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ── Fragment renderers (support partial updates without recreating search input)

function renderHeadInner(scopeTitle: string, subgraph: ProvenanceGraph, focusNode?: GraphNode): string {
  let html = '<div class="panel-head-text"><strong>' + esc(scopeTitle) + '</strong> · ' +
    subgraph.nodes.length + (subgraph.nodes.length === 1 ? ' node' : ' nodes') + ' · ' +
    subgraph.edges.length + (subgraph.edges.length === 1 ? ' link' : ' links') + '</div>';
  if (focusNode) {
    html += '<button type="button" class="btn-secondary" data-graph-act="clear-focus">← Overview</button>';
  }
  return html;
}

function renderLayersInner(counts: Record<GraphNodeKind, number>, state: GraphViewState): string {
  const layerBtn = function (kind: GraphNodeKind, label: string, statCls: string, countCls: string): string {
    const on = state.visibleKinds[kind];
    return '<button type="button" class="stat ' + statCls + (on ? ' active' : ' is-off') + '" data-graph-act="toggle-kind" data-kind="' + kind + '" aria-pressed="' + String(on) + '" aria-label="Toggle ' + label + ' layer (' + counts[kind] + ')" title="Toggle ' + label + ' layer">' +
      '<span class="stat-count' + (countCls ? ' ' + countCls : '') + '">' + counts[kind] + '</span>' +
      '<span class="stat-label">' + label + '</span>' +
      '</button>';
  };
  return layerBtn('source', 'Sources', 'stat-open', '') +
    layerBtn('decision', 'Decisions', 'stat-done', 'done-color') +
    layerBtn('inbox', 'Inbox', 'stat-future', 'future-color') +
    layerBtn('item', 'Items', 'stat-info', 'info-color');
}

function renderScopeControl(env: GraphViewEnv, effectiveScope: string, state: GraphViewState, focusNode?: GraphNode): string {
  if (focusNode) {
    if (focusNode.kind === 'item') {
      return '<label class="inbox-toggle"><input type="checkbox" data-graph-act="toggle-siblings"' + (state.includeSiblings ? ' checked' : '') + '> + siblings</label>';
    }
    return '';
  }
  let html = '<select class="sort-select graph-scope-select" data-graph-act="scope" aria-label="Map scope">';
  env.modules.forEach(function (mod, idx) {
    const val = 'module:' + idx;
    const label = truncateText(mod.title, 34);
    html += '<option value="' + val + '"' + (effectiveScope === val ? ' selected' : '') + '>' + esc(label) + '</option>';
  });
  html += '<option value="rework-issues"' + (effectiveScope === 'rework-issues' ? ' selected' : '') + '>Rework &amp; Issues</option>';
  html += '<option value="decisions-only"' + (effectiveScope === 'decisions-only' ? ' selected' : '') + '>Decisions chain</option>';
  html += '<option value="all"' + (effectiveScope === 'all' ? ' selected' : '') + '>All modules (' + env.graph.nodes.length + ' nodes)</option>';
  html += '</select>';
  return html;
}

function renderSvgCanvas(positioned: PositionedGraph, state: GraphViewState): string {
  if (positioned.nodes.length === 0) {
    return '<div class="graph-empty">No nodes match the current filter. Clear search or switch scope to view the map.</div>';
  }

  const w = positioned.bounds.width;
  const h = positioned.bounds.height;
  let svg = '<svg class="graph-svg" data-bounds-w="' + w + '" data-bounds-h="' + h + '" role="img" aria-label="Provenance relationship map">';
  svg += '<defs>' +
    '<marker id="oitArrowNeutral" viewBox="0 0 10 8" refX="9" refY="4" markerWidth="7" markerHeight="6" orient="auto"><path d="M0,1 L9,4 L0,7 z" class="graph-marker-neutral"/></marker>' +
    '<marker id="oitArrowGoverns" viewBox="0 0 10 8" refX="9" refY="4" markerWidth="7" markerHeight="6" orient="auto"><path d="M0,1 L9,4 L0,7 z" class="graph-marker-governs"/></marker>' +
    '<marker id="oitArrowSupersedes" viewBox="0 0 10 8" refX="9" refY="4" markerWidth="7" markerHeight="6" orient="auto"><path d="M0,1 L9,4 L0,7 z" class="graph-marker-supersedes"/></marker>' +
    '<marker id="oitArrowRework" viewBox="0 0 10 8" refX="9" refY="4" markerWidth="7" markerHeight="6" orient="auto"><path d="M0,1 L9,4 L0,7 z" class="graph-marker-rework"/></marker>' +
    '<marker id="oitArrowInbox" viewBox="0 0 10 8" refX="9" refY="4" markerWidth="7" markerHeight="6" orient="auto"><path d="M0,1 L9,4 L0,7 z" class="graph-marker-inbox"/></marker>' +
    '</defs>';

  svg += '<g class="graph-viewport">';

  // Column labels
  svg += '<g class="graph-col-headers">';
  positioned.columns.forEach(function (col) {
    svg += '<text class="graph-col-label" x="' + col.x + '" y="22">' +
      esc(col.label.toUpperCase() + ' (' + col.count + ')') + '</text>';
  });
  svg += '</g>';

  // Edges layer
  svg += '<g class="graph-edges">';
  positioned.edges.forEach(function (pe) {
    const e = pe.edge;
    const cls = 'graph-edge edge-' + e.kind + (e.tentative ? ' edge-tentative' : '');
    svg += '<path class="' + cls + '" data-edge-id="' + esc(e.id) + '" data-from="' + esc(e.from) + '" data-to="' + esc(e.to) + '" d="' + pe.path + '" marker-end="url(#' + edgeMarkerId(e) + ')"/>';
  });
  svg += '</g>';

  // Nodes layer
  svg += '<g class="graph-nodes">';
  positioned.nodes.forEach(function (pn) {
    const n = pn.node;
    const isFocus = state.focusNodeId === n.id;
    const isSelected = state.selectedNodeId === n.id;
    const cls = 'graph-node kind-' + n.kind + ' ' + nodeStatusClass(n) +
      (n.hasIssues ? ' has-issues' : '') +
      (isFocus ? ' is-focus' : '') +
      (isSelected ? ' is-selected' : '');
    const badge = nodeStatusBadge(n);
    const maxLabelChars = n.kind === 'item' ? 18 : 16;
    const maxTitleChars = n.kind === 'item' ? 28 : 24;
    const primaryText = truncateText(n.label, maxLabelChars);
    const secondaryText = truncateText(n.title === n.label ? (n.date || n.sourcePath || '') : n.title, maxTitleChars);
    const ariaLabel = n.kind + ' ' + n.label + (n.title !== n.label ? ': ' + n.title : '') + (n.status ? ' (' + n.status + ')' : '');

    svg += '<g class="' + cls + '" data-node-id="' + esc(n.id) + '" transform="translate(' + pn.x + ',' + pn.y + ')" tabindex="0" role="button" aria-label="' + esc(ariaLabel) + '">';
    svg += '<title>' + esc(ariaLabel) + '</title>';
    svg += '<rect class="graph-node-bg" width="' + pn.width + '" height="' + pn.height + '" rx="7" ry="7"/>';
    svg += '<line class="graph-node-topline" x1="6" y1="1.5" x2="' + (pn.width - 6) + '" y2="1.5"/>';
    svg += '<text class="graph-node-label" x="10" y="20">' + esc(primaryText) + '</text>';
    svg += '<text class="graph-node-badge" x="' + (pn.width - 10) + '" y="19" text-anchor="end">' +
      esc((n.hasIssues ? '⚠ ' : '') + badge) + '</text>';
    if (secondaryText) {
      svg += '<text class="graph-node-sub" x="10" y="38">' + esc(secondaryText) + '</text>';
    }
    svg += '</g>';
  });
  svg += '</g>';

  svg += '</g></svg>';
  return svg;
}

function renderInspector(env: GraphViewEnv, state: GraphViewState, subgraph: ProvenanceGraph): string {
  // Only inspect nodes actually present in the currently rendered subgraph
  const activeId =
    (state.selectedNodeId && subgraph.nodesById.has(state.selectedNodeId) ? state.selectedNodeId : undefined) ||
    (state.focusNodeId && subgraph.nodesById.has(state.focusNodeId) ? state.focusNodeId : undefined);
  const node = activeId ? env.graph.nodesById.get(activeId) : undefined;
  if (!node) {
    const hint = isCoarsePointer()
      ? 'Tap a node to inspect and highlight its chain · Double-tap to focus · Drag to pan · Pinch to zoom'
      : 'Click a node to inspect its details · Double-click to focus its provenance chain · Drag to pan · Scroll to zoom';
    return '<div class="graph-inspector graph-inspector-empty">' + hint + '</div>';
  }

  const lineage = extractLineage(env.graph, node.id);
  const upCount = lineage.upstreamNodeIds.size;
  const downCount = lineage.downstreamNodeIds.size;
  const ctxKey = nodeContextKey(node);
  const isMentioned = ctxKey && env.selectedContextKeys && env.selectedContextKeys.has(ctxKey);

  let openLabel = 'Open';
  if (node.kind === 'item') { openLabel = 'Open in Items ↗'; }
  else if (node.kind === 'decision') { openLabel = 'Open in Decisions ↗'; }
  else if (node.kind === 'inbox') { openLabel = 'Open in Inbox ↗'; }
  else if (node.kind === 'source') { openLabel = 'Open file ↗'; }

  let html = '<div class="graph-inspector" data-inspector-node="' + esc(node.id) + '">';
  html += '<div class="graph-inspector-head">';
  html += '<div class="graph-inspector-meta">';
  html += '<span class="graph-kind-tag kind-' + esc(node.kind) + '">' + esc(node.kind) + '</span>';
  html += '<strong class="graph-inspector-label">' + esc(node.label) + '</strong>';
  if (node.status) {
    html += '<span class="graph-inspector-pill">' + esc(nodeStatusBadge(node)) + '</span>';
  }
  if (node.date) {
    html += '<span class="graph-inspector-date">' + esc(node.date) + '</span>';
  }
  html += '<span class="graph-inspector-counts">' + upCount + ' upstream · ' + downCount + ' downstream</span>';
  html += '</div>';

  html += '<div class="graph-inspector-actions">';
  if (state.focusNodeId !== node.id) {
    html += '<button type="button" class="btn-secondary" data-graph-act="focus-node" data-node-id="' + esc(node.id) + '">Focus chain</button>';
  }
  if (node.status !== 'missing') {
    html += '<button type="button" class="btn-secondary" data-graph-act="open-node" data-node-id="' + esc(node.id) + '">' + openLabel + '</button>';
  }
  if (env.allowContextSelect && ctxKey && env.onMentionNode) {
    html += '<button type="button" class="btn-secondary btn-mention-pill' + (isMentioned ? ' is-selected' : '') + '" data-graph-act="mention-node" data-ctx-key="' + esc(ctxKey) + '" data-node-id="' + esc(node.id) + '" title="Toggle @ context pill in chat">@ Chat</button>';
  }
  html += '</div></div>';

  if (node.title && node.title !== node.label) {
    html += '<div class="graph-inspector-title">' + esc(node.title) + '</div>';
  }
  if (node.moduleTitle) {
    html += '<div class="graph-inspector-sub">' + esc(node.moduleTitle) + '</div>';
  } else if (node.sourcePath && node.kind !== 'source') {
    html += '<div class="graph-inspector-sub">Source: <code>' + esc(node.sourcePath) + '</code></div>';
  }
  html += '</div>';
  return html;
}

function renderStageAndInspector(env: GraphViewEnv, state: GraphViewState, subgraph: ProvenanceGraph, positioned: PositionedGraph): string {
  let html = '<div class="graph-stage">';
  html += renderSvgCanvas(positioned, state);
  if (positioned.nodes.length > 0) {
    html += '<div class="graph-legend" aria-hidden="true">' +
      '<span class="graph-legend-item"><i class="leg-line leg-governs"></i>governs</span>' +
      '<span class="graph-legend-item"><i class="leg-line leg-supersedes"></i>supersedes</span>' +
      '<span class="graph-legend-item"><i class="leg-line leg-rework"></i>rework</span>' +
      '<span class="graph-legend-item"><i class="leg-line leg-inbox"></i>inbox</span>' +
      '</div>';
    html += '<div class="graph-zoom-controls" role="group" aria-label="Map zoom controls">' +
      '<button type="button" class="btn-icon" data-graph-act="zoom-out" aria-label="Zoom out" title="Zoom out">−</button>' +
      '<span class="graph-zoom-pct" data-role="zoom-pct">100%</span>' +
      '<button type="button" class="btn-icon" data-graph-act="zoom-in" aria-label="Zoom in" title="Zoom in">+</button>' +
      '<button type="button" class="btn-secondary" data-graph-act="fit" aria-label="Fit map to view" title="Fit map to view">Fit</button>' +
      '</div>';
  }
  html += '</div>';
  html += '<div data-role="graph-inspector">' + renderInspector(env, state, subgraph) + '</div>';
  return html;
}

interface ComputedGraphView {
  effectiveScope: string;
  scopeTitle: string;
  focusNode?: GraphNode;
  layerCounts: Record<GraphNodeKind, number>;
  subgraph: ProvenanceGraph;
  positioned: PositionedGraph;
}

function computeGraphView(env: GraphViewEnv, state: GraphViewState): ComputedGraphView {
  const effectiveScope = resolveEffectiveScope(env.graph, env.modules, state);
  const focusNode = state.focusNodeId ? env.graph.nodesById.get(state.focusNodeId) : undefined;
  const activeFocusId = focusNode ? focusNode.id : undefined;

  const { subgraph, layerCounts } = extractSubgraphWithCounts(env.graph, {
    focusNodeId: activeFocusId,
    includeSiblings: state.includeSiblings,
    scope: effectiveScope,
    q: state.q,
    visibleKinds: state.visibleKinds,
  });
  const positioned = layoutLayeredGraph(subgraph);

  let scopeTitle = 'All modules';
  if (focusNode) {
    scopeTitle = 'Focus: ' + focusNode.label;
  } else if (effectiveScope === 'rework-issues') {
    scopeTitle = 'Rework & Issues';
  } else if (effectiveScope === 'decisions-only') {
    scopeTitle = 'Decisions chain';
  } else if (effectiveScope.startsWith('module:')) {
    const idx = parseInt(effectiveScope.slice('module:'.length), 10);
    if (env.modules[idx]) { scopeTitle = env.modules[idx].title; }
  }

  return { effectiveScope, scopeTitle, focusNode, layerCounts, subgraph, positioned };
}

export function renderGraphView(env: GraphViewEnv, state: GraphViewState): { html: string; computed: ComputedGraphView } {
  const computed = computeGraphView(env, state);
  let html = '<div class="tab-overview">';
  html += '<div class="panel-head" data-role="graph-head">' +
    renderHeadInner(computed.scopeTitle, computed.subgraph, computed.focusNode) + '</div>';
  html += '<div class="stats stats-compact graph-layers" data-role="graph-layers" role="group" aria-label="Toggle map layers">' +
    renderLayersInner(computed.layerCounts, state) + '</div>';
  html += '<div class="decision-filters graph-controls">';
  html += '<input type="text" class="search-input graph-search-input" data-graph-act="search" aria-label="Find node in map" placeholder="Find node in map…" value="' + esc(state.q) + '">';
  html += '<div class="graph-scope-slot" data-role="graph-scope">' +
    renderScopeControl(env, computed.effectiveScope, state, computed.focusNode) + '</div>';
  html += '</div>';
  html += '</div>';
  html += '<div data-role="graph-body">' +
    renderStageAndInspector(env, state, computed.subgraph, computed.positioned) + '</div>';
  return { html, computed };
}

// ── Interactive Controller (multi-touch pan/pinch, inertia, a11y, ResizeObserver)

interface PanZoomHandle {
  fit(): void;
  fitInitial(): void;
  zoomBy(factor: number): void;
  selectNode(nodeId: string, highlightChain?: boolean): void;
  clearSelection(): void;
  updateDynamicOnly(): void;
  wasRecentlyPointerHandled(): boolean;
  cleanup(): void;
  getEnv(): GraphViewEnv;
  getState(): GraphViewState;
  getRerender(): () => void;
}

const handles = new WeakMap<HTMLElement, PanZoomHandle>();

export function fitGraphView(root: HTMLElement): void {
  const handle = handles.get(root);
  if (handle) { handle.fitInitial(); }
}

export function unmountGraphView(root: HTMLElement): void {
  const handle = handles.get(root);
  if (handle) {
    handle.cleanup();
    handles.delete(root);
  }
}

/** Keyboard handler for the active 2D Map tab (invoked from window keydown so shortcuts work even after re-renders). */
export function handleGraphKeydown(root: HTMLElement, e: KeyboardEvent): boolean {
  const activeHandle = handles.get(root);
  if (!activeHandle) { return false; }
  const target = e.target as HTMLElement | null;
  const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  if (isInput) { return false; }

  const nodeEl = target ? target.closest('.graph-node') : null;
  if (nodeEl) {
    const nid = nodeEl.getAttribute('data-node-id') || '';
    if ((e.key === 'Enter' && e.shiftKey) && nid) {
      e.preventDefault();
      const curState = activeHandle.getState();
      curState.focusNodeId = nid;
      curState.selectedNodeId = nid;
      activeHandle.getEnv().onStateChange(curState);
      activeHandle.getRerender()();
      return true;
    }
    if ((e.key === 'Enter' || e.key === ' ') && nid) {
      e.preventDefault();
      activeHandle.selectNode(nid, true);
      return true;
    }
  }

  if (e.key === 'Escape') {
    activeHandle.clearSelection();
    return true;
  }
  if (e.key === '+' || e.key === '=') {
    e.preventDefault();
    activeHandle.zoomBy(1.22);
    return true;
  }
  if (e.key === '-') {
    e.preventDefault();
    activeHandle.zoomBy(1 / 1.22);
    return true;
  }
  if (e.key === '0') {
    e.preventDefault();
    activeHandle.fit();
    return true;
  }
  return false;
}

export function mountGraphView(
  root: HTMLElement,
  env: GraphViewEnv,
  state: GraphViewState,
  rerender: () => void
): void {
  const prevHandle = handles.get(root);
  if (prevHandle) { prevHandle.cleanup(); }

  const { html, computed } = renderGraphView(env, state);
  root.innerHTML = html;

  let currentSubgraph = computed.subgraph;
  let currentPositioned = computed.positioned;
  const gestures = new ViewportGestureController({ tx: 0, ty: 0, scale: 1 });
  let lastFitScale = 1;
  let hasUserViewport = false;
  let lastPointerUpTs = 0;
  let inertiaRaf: number | null = null;
  let stageObserver: ResizeObserver | null = null;

  const getStage = (): HTMLElement | null => root.querySelector('.graph-stage');
  const getSvg = (): SVGSVGElement | null => root.querySelector('.graph-svg');
  const getViewport = (): SVGGElement | null => root.querySelector('.graph-viewport');

  const stopInertia = (): void => {
    if (inertiaRaf !== null) {
      cancelAnimationFrame(inertiaRaf);
      inertiaRaf = null;
    }
  };

  const disconnectObserver = (): void => {
    if (stageObserver) {
      stageObserver.disconnect();
      stageObserver = null;
    }
  };

  const cleanup = (): void => {
    stopInertia();
    disconnectObserver();
    gestures.reset();
  };

  const applyTransform = (tr?: ViewportTransform): void => {
    const t = tr || gestures.getTransform();
    const vp = getViewport();
    if (vp) {
      vp.setAttribute('transform', 'translate(' + t.tx.toFixed(1) + ',' + t.ty.toFixed(1) + ') scale(' + t.scale.toFixed(3) + ')');
    }
    const pctEl = root.querySelector('[data-role="zoom-pct"]');
    if (pctEl) { pctEl.textContent = Math.round(t.scale * 100) + '%'; }
  };

  const fit = (): void => {
    stopInertia();
    const stage = getStage();
    const svg = getSvg();
    if (!stage || !svg) { return; }
    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    if (stageW < 40 || stageH < 40) { return; }
    const boundsW = parseFloat(svg.getAttribute('data-bounds-w') || '480') || 480;
    const boundsH = parseFloat(svg.getAttribute('data-bounds-h') || '240') || 240;
    const pad = stageW <= 480 ? 10 : 18;
    const scaleX = (stageW - pad * 2) / boundsW;
    const scaleY = (stageH - pad * 2) / boundsH;
    const isVeryTall = boundsH > stageH * 2.1;
    let next: ViewportTransform;
    if (isVeryTall) {
      const s = Math.min(1.02, Math.max(0.55, scaleX));
      next = {
        scale: s,
        tx: Math.max(pad, (stageW - boundsW * s) / 2),
        ty: pad / 2,
      };
    } else {
      const s = Math.min(1.12, Math.max(MIN_SCALE, Math.min(scaleX, scaleY)));
      next = {
        scale: s,
        tx: (stageW - boundsW * s) / 2,
        ty: Math.max(pad / 2, (stageH - boundsH * s) / 2),
      };
    }
    lastFitScale = next.scale;
    hasUserViewport = false;
    gestures.setTransform(next);
    applyTransform(next);
  };

  // On narrow mobile screens, initial Focus mode frames the focused node at readable scale
  // while keeping Fit / double-tap available to zoom out to the full unclipped chain.
  const fitInitial = (): void => {
    fit();
    const stage = getStage();
    const svg = getSvg();
    if (!stage || !svg || !state.focusNodeId) { return; }
    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    if (stageW > 480 || stageW < 40 || stageH < 40 || lastFitScale >= 0.5) { return; }
    const focused = currentPositioned.nodes.find(function (pn) { return pn.node.id === state.focusNodeId; });
    if (!focused) { return; }
    const boundsW = parseFloat(svg.getAttribute('data-bounds-w') || '480') || 480;
    const pad = 12;
    const targetScale = 0.64;
    const rawTx = stageW / 2 - (focused.x + focused.width / 2) * targetScale;
    const minTx = stageW - pad - boundsW * targetScale;
    const tx = boundsW * targetScale > stageW ? Math.min(pad, Math.max(minTx, rawTx)) : (stageW - boundsW * targetScale) / 2;
    const ty = Math.max(pad, stageH / 2 - (focused.y + focused.height / 2) * targetScale);
    const next: ViewportTransform = { tx, ty, scale: targetScale };
    gestures.setTransform(next);
    applyTransform(next);
  };

  const zoomAt = (factor: number, clientX?: number, clientY?: number): void => {
    stopInertia();
    const stage = getStage();
    if (!stage) { return; }
    const rect = stage.getBoundingClientRect();
    const cx = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const cy = clientY !== undefined ? clientY - rect.top : rect.height / 2;
    const next = zoomAtPoint(gestures.getTransform(), factor, cx, cy);
    hasUserViewport = true;
    gestures.setTransform(next);
    applyTransform(next);
  };

  const clearChainHighlight = (cls: 'has-hover' | 'has-selection-highlight'): void => {
    const svg = getSvg();
    if (!svg) { return; }
    svg.classList.remove(cls);
    if (!svg.classList.contains('has-hover') && !svg.classList.contains('has-selection-highlight')) {
      svg.querySelectorAll('.is-highlighted').forEach(function (el) { el.classList.remove('is-highlighted'); });
    }
  };

  const applyChainHighlight = (nodeId: string, cls: 'has-hover' | 'has-selection-highlight'): void => {
    const svg = getSvg();
    if (!svg) { return; }
    const lineage = extractLineage(currentSubgraph, nodeId);
    svg.classList.add(cls);
    svg.querySelectorAll<Element>('.graph-node').forEach(function (el) {
      el.classList.toggle('is-highlighted', lineage.nodeIds.has(el.getAttribute('data-node-id') || ''));
    });
    svg.querySelectorAll<Element>('.graph-edge').forEach(function (el) {
      el.classList.toggle('is-highlighted', lineage.edgeIds.has(el.getAttribute('data-edge-id') || ''));
    });
  };

  const selectNode = (nodeId: string, highlightChain = false): void => {
    state.selectedNodeId = nodeId;
    env.onStateChange(state);
    root.querySelectorAll<Element>('.graph-node').forEach(function (el) {
      el.classList.toggle('is-selected', el.getAttribute('data-node-id') === nodeId);
    });
    if (highlightChain) {
      applyChainHighlight(nodeId, 'has-selection-highlight');
    } else {
      clearChainHighlight('has-selection-highlight');
    }
    const inspectorSlot = root.querySelector('[data-role="graph-inspector"]');
    if (inspectorSlot) { inspectorSlot.innerHTML = renderInspector(env, state, currentSubgraph); }
  };

  const clearSelection = (): void => {
    if (!state.selectedNodeId) {
      clearChainHighlight('has-selection-highlight');
      return;
    }
    state.selectedNodeId = undefined;
    env.onStateChange(state);
    root.querySelectorAll<Element>('.graph-node.is-selected').forEach(function (el) {
      el.classList.remove('is-selected');
    });
    clearChainHighlight('has-selection-highlight');
    const inspectorSlot = root.querySelector('[data-role="graph-inspector"]');
    if (inspectorSlot) { inspectorSlot.innerHTML = renderInspector(env, state, currentSubgraph); }
  };

  const startTouchInertia = (vx: number, vy: number): void => {
    stopInertia();
    if (prefersReducedMotion()) { return; }
    let curVx = vx;
    let curVy = vy;
    let prevTs = performance.now();
    const step = (now: number): void => {
      const dt = Math.min(32, Math.max(4, now - prevTs));
      prevTs = now;
      const t = gestures.getTransform();
      const next: ViewportTransform = {
        tx: t.tx + curVx * dt,
        ty: t.ty + curVy * dt,
        scale: t.scale,
      };
      gestures.setTransform(next);
      applyTransform(next);
      const decay = Math.pow(0.88, dt / 16);
      curVx *= decay;
      curVy *= decay;
      if (Math.hypot(curVx, curVy) > 0.04) {
        inertiaRaf = requestAnimationFrame(step);
      } else {
        inertiaRaf = null;
      }
    };
    inertiaRaf = requestAnimationFrame(step);
  };

  const bindStage = (): void => {
    stopInertia();
    disconnectObserver();
    gestures.reset();

    const stage = getStage();
    if (!stage) { return; }

    // Wheel & desktop trackpad pinch zoom
    stage.addEventListener('wheel', function (e) {
      if (!getSvg()) { return; }
      e.preventDefault();
      const factor = e.ctrlKey
        ? Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.01)
        : (e.deltaY < 0 ? 1.12 : 1 / 1.12);
      zoomAt(factor, e.clientX, e.clientY);
    }, { passive: false });

    // Unified mouse + multi-touch gestures (1-finger pan with deadzone, 2-finger pinch, double-tap)
    stage.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) { return; }
      const target = e.target as Element;
      if (target.closest('.graph-zoom-controls') || target.closest('.graph-legend')) {
        return;
      }
      stopInertia();
      const rect = stage.getBoundingClientRect();
      const nodeEl = target.closest('.graph-node');
      const nodeId = nodeEl ? (nodeEl.getAttribute('data-node-id') || undefined) : undefined;
      gestures.onPointerDown({
        id: e.pointerId,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        pointerType: e.pointerType || 'mouse',
        nodeId,
        timeStamp: e.timeStamp || Date.now(),
      });
      if (gestures.getActivePointerCount() >= 2) {
        clearChainHighlight('has-hover');
        stage.classList.add('is-panning');
      }
      try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });

    stage.addEventListener('pointermove', function (e) {
      if (gestures.getActivePointerCount() === 0) { return; }
      const rect = stage.getBoundingClientRect();
      const res = gestures.onPointerMove({
        id: e.pointerId,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        pointerType: e.pointerType || 'mouse',
        timeStamp: e.timeStamp || Date.now(),
      });
      if (res.action === 'transform') {
        hasUserViewport = true;
        stage.classList.add('is-panning');
        clearChainHighlight('has-hover');
        applyTransform(res.transform);
      }
    });

    stage.addEventListener('pointerup', function (e) {
      lastPointerUpTs = Date.now();
      const rect = stage.getBoundingClientRect();
      const res = gestures.onPointerUp({
        id: e.pointerId,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        timeStamp: e.timeStamp || Date.now(),
      });
      try { stage.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (gestures.getActivePointerCount() === 0) {
        stage.classList.remove('is-panning');
      }

      if (res.action === 'tap-node' && res.nodeId) {
        selectNode(res.nodeId, res.pointerType === 'touch');
      } else if (res.action === 'double-tap-node' && res.nodeId) {
        state.focusNodeId = res.nodeId;
        state.selectedNodeId = res.nodeId;
        env.onStateChange(state);
        rerender();
      } else if (res.action === 'tap-bg') {
        clearSelection();
      } else if (res.action === 'double-tap-bg') {
        const cur = gestures.getTransform();
        if (Math.abs(cur.scale - lastFitScale) < 0.08 && lastFitScale < 0.85 && res.x !== undefined && res.y !== undefined) {
          const factor = 1.0 / cur.scale;
          const next = zoomAtPoint(cur, factor, res.x, res.y);
          hasUserViewport = true;
          gestures.setTransform(next);
          applyTransform(next);
        } else {
          fit();
        }
      } else if (res.action === 'pan-end' && res.pointerType === 'touch') {
        const speed = Math.hypot(res.vx || 0, res.vy || 0);
        if (speed > 0.35) {
          startTouchInertia(res.vx || 0, res.vy || 0);
        }
      }
    });

    stage.addEventListener('pointercancel', function (e) {
      lastPointerUpTs = Date.now();
      gestures.onPointerCancel(e.pointerId, e.timeStamp || Date.now());
      try { stage.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (gestures.getActivePointerCount() === 0) {
        stage.classList.remove('is-panning');
      }
    });

    // Non-sticky hover highlight: mouse / pen only, never touch
    stage.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch' || gestures.getMode() !== 'idle') { return; }
      const nodeEl = (e.target as Element).closest('.graph-node');
      if (nodeEl) {
        const nid = nodeEl.getAttribute('data-node-id') || '';
        if (nid) { applyChainHighlight(nid, 'has-hover'); }
      }
    });
    stage.addEventListener('pointerout', function (e) {
      if (e.pointerType === 'touch') { return; }
      const fromNode = (e.target as Element).closest('.graph-node');
      if (!fromNode) { return; }
      const rel = e.relatedTarget as Element | null;
      if (!rel || !rel.closest('.graph-node')) {
        clearChainHighlight('has-hover');
      }
    });

    // Auto-refit on pane drag resize or mobile orientation change until user manually pans/zooms
    if (typeof ResizeObserver !== 'undefined') {
      let lastW = stage.clientWidth;
      let lastH = stage.clientHeight;
      stageObserver = new ResizeObserver(function () {
        const w = stage.clientWidth;
        const h = stage.clientHeight;
        if (w < 40 || h < 40 || (w === lastW && h === lastH)) { return; }
        lastW = w;
        lastH = h;
        if (!hasUserViewport) { fitInitial(); }
      });
      stageObserver.observe(stage);
    }

    requestAnimationFrame(fitInitial);
  };

  // Partial update used by search input so `.graph-search-input` is never destroyed (keeps mobile keyboard / IME alive)
  const updateDynamicOnly = (): void => {
    const next = computeGraphView(env, state);
    currentSubgraph = next.subgraph;
    currentPositioned = next.positioned;
    const headSlot = root.querySelector('[data-role="graph-head"]');
    if (headSlot) { headSlot.innerHTML = renderHeadInner(next.scopeTitle, next.subgraph, next.focusNode); }
    const layersSlot = root.querySelector('[data-role="graph-layers"]');
    if (layersSlot) { layersSlot.innerHTML = renderLayersInner(next.layerCounts, state); }
    const bodySlot = root.querySelector('[data-role="graph-body"]');
    if (bodySlot) {
      bodySlot.innerHTML = renderStageAndInspector(env, state, next.subgraph, next.positioned);
      bindStage();
    }
  };

  const handle: PanZoomHandle = {
    fit,
    fitInitial,
    zoomBy: (factor) => zoomAt(factor),
    selectNode,
    clearSelection,
    updateDynamicOnly,
    wasRecentlyPointerHandled: () => (Date.now() - lastPointerUpTs) < 400,
    cleanup,
    getEnv: () => env,
    getState: () => state,
    getRerender: () => rerender,
  };
  handles.set(root, handle);

  bindStage();

  // Bind delegated root listeners only once per root element
  if (root.dataset.graphBound) { return; }
  root.dataset.graphBound = '1';

  root.addEventListener('click', function (e) {
    const activeHandle = handles.get(root);
    if (!activeHandle) { return; }
    const curEnv = activeHandle.getEnv();
    const curState = activeHandle.getState();
    const curRerender = activeHandle.getRerender();

    const target = e.target as Element;
    const actEl = target.closest('[data-graph-act]') as HTMLElement | null;
    if (!actEl) {
      // Fallback for assistive tech / synthetic click events that do not emit pointerdown/pointerup
      if (!activeHandle.wasRecentlyPointerHandled()) {
        const nodeEl = target.closest('.graph-node');
        const nid = nodeEl ? (nodeEl.getAttribute('data-node-id') || '') : '';
        if (nid) { activeHandle.selectNode(nid, false); }
      }
      return;
    }
    const act = actEl.getAttribute('data-graph-act');
    switch (act) {
      case 'clear-focus':
        curState.focusNodeId = undefined;
        curEnv.onStateChange(curState);
        curRerender();
        break;
      case 'toggle-kind': {
        const kind = actEl.getAttribute('data-kind') as GraphNodeKind | null;
        if (kind && kind in curState.visibleKinds) {
          curState.visibleKinds[kind] = !curState.visibleKinds[kind];
          curEnv.onStateChange(curState);
          curRerender();
        }
        break;
      }
      case 'zoom-in':
        activeHandle.zoomBy(1.22);
        break;
      case 'zoom-out':
        activeHandle.zoomBy(1 / 1.22);
        break;
      case 'fit':
        activeHandle.fit();
        break;
      case 'focus-node': {
        const nid = actEl.getAttribute('data-node-id') || '';
        if (nid) {
          curState.focusNodeId = nid;
          curState.selectedNodeId = nid;
          curEnv.onStateChange(curState);
          curRerender();
        }
        break;
      }
      case 'open-node': {
        const nid = actEl.getAttribute('data-node-id') || '';
        const node = curEnv.graph.nodesById.get(nid);
        if (!node) { return; }
        if (node.kind === 'item') { curEnv.onFocusItem(node.rawRef); }
        else if (node.kind === 'decision') { curEnv.onOpenDecision(node.rawRef); }
        else if (node.kind === 'inbox') { curEnv.onFocusInbox(node.rawRef); }
        else if (node.kind === 'source' && node.sourcePath) { post('openLink', { target: node.sourcePath }); }
        break;
      }
      case 'mention-node': {
        const nid = actEl.getAttribute('data-node-id') || '';
        const node = curEnv.graph.nodesById.get(nid);
        if (node && curEnv.onMentionNode) {
          curEnv.onMentionNode(node);
        }
        break;
      }
    }
  });

  root.addEventListener('change', function (e) {
    const activeHandle = handles.get(root);
    if (!activeHandle) { return; }
    const curEnv = activeHandle.getEnv();
    const curState = activeHandle.getState();
    const curRerender = activeHandle.getRerender();
    const target = e.target as HTMLInputElement & HTMLSelectElement;
    const act = target.getAttribute('data-graph-act');
    if (act === 'scope') {
      curState.scope = target.value;
      curState.focusNodeId = undefined;
      curEnv.onStateChange(curState);
      curRerender();
    } else if (act === 'toggle-siblings') {
      curState.includeSiblings = target.checked;
      curEnv.onStateChange(curState);
      curRerender();
    }
  });

  // Search updates only dynamic head/layers/canvas/inspector, leaving `.graph-search-input` intact (mobile IME-safe)
  root.addEventListener('input', function (e) {
    const activeHandle = handles.get(root);
    if (!activeHandle) { return; }
    const curEnv = activeHandle.getEnv();
    const curState = activeHandle.getState();
    const target = e.target as HTMLInputElement;
    if (target.getAttribute('data-graph-act') !== 'search') { return; }
    curState.q = target.value;
    curEnv.onStateChange(curState);
    activeHandle.updateDynamicOnly();
  });
}

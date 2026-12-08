// ── Contextual Provenance Lineage Drawer ─────────────────────────────────────
// Renders a compact, navigable provenance chain inline inside an OpenItem card:
//   Sources (Call / Diary / Spec) -> Decisions (ADR chain) + Inbox -> Related & Code
// Plus a 1-click jump into the focused 2D Map view.

import {
  extractLineage,
  truncateText,
  type GraphNode,
  type LineageDecisionEntry,
  type ProvenanceGraph,
} from '../shared/provenanceGraph';
import { esc } from './dom';

export interface LineageRenderOptions {
  allowContextSelect?: boolean;
  selectedContextKeys?: ReadonlySet<string>;
  schemaV2?: boolean;
}

/** Crisp 13x13 SVG branching-nodes icon shared by Items, Decisions, and Inbox triggers. */
export const LINEAGE_ICON_SVG =
  '<svg class="lineage-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<circle cx="3" cy="4" r="2" stroke="currentColor" stroke-width="1.5"/>' +
  '<circle cx="3" cy="12" r="2" stroke="currentColor" stroke-width="1.5"/>' +
  '<circle cx="13" cy="8" r="2" stroke="currentColor" stroke-width="1.5"/>' +
  '<path d="M5 4.6C8 5.2 8.2 7.5 11 7.8M5 11.4C8 10.8 8.2 8.5 11 8.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' +
  '</svg>';

/** True when the given item has at least one upstream/downstream provenance relation. */
export function hasItemProvenance(graph: ProvenanceGraph, nodeId: string): boolean {
  const inc = graph.incoming.get(nodeId);
  const out = graph.outgoing.get(nodeId);
  const node = graph.nodesById.get(nodeId);
  return Boolean(
    (inc && inc.length > 0) ||
    (out && out.length > 0) ||
    (node && node.codeLinks && node.codeLinks.length > 0)
  );
}

function decisionRoleTag(entry: LineageDecisionEntry): string {
  if (entry.role === 'moved-away') {
    return '<span class="lineage-role lineage-role-rework">superseded for item</span>';
  }
  if (entry.role === 'superseded-ancestor') {
    const target = entry.supersededBy.length ? ' → ' + esc(entry.supersededBy.join(', ')) : '';
    return '<span class="lineage-role lineage-role-old">replaced' + target + '</span>';
  }
  if (entry.role === 'superseding-descendant') {
    return '<span class="lineage-role lineage-role-new">replaces older</span>';
  }
  if (entry.node.status === 'missing') {
    return '<span class="lineage-role lineage-role-rework">missing</span>';
  }
  return '';
}

function renderSourceChip(src: GraphNode): string {
  const kind = src.status || 'spec';
  const target = src.sourcePath || src.rawRef;
  return '<span class="lineage-chip lineage-chip-source">' +
    '<span class="lineage-kind-dot kind-' + esc(kind) + '">' + esc(kind) + '</span>' +
    '<a href="#" class="item-link lineage-chip-label" data-link-target="' + esc(target) + '" title="Open ' + esc(target) + '">' +
    esc(src.label) + '</a>' +
    (src.date ? '<span class="lineage-chip-meta">' + esc(src.date) + '</span>' : '') +
    '<button type="button" class="lineage-mini-map" data-lineage-act="open-map" data-node-id="' + esc(src.id) + '" aria-label="Focus source in 2D Map" title="Focus source in 2D Map">↗</button>' +
    '</span>';
}

function renderDecisionRow(entry: LineageDecisionEntry, opts: LineageRenderOptions): string {
  const d = entry.node;
  const status = d.status || 'proposed';
  const ctxKey = 'decision:' + d.rawRef;
  const mentionSel = opts.selectedContextKeys && opts.selectedContextKeys.has(ctxKey) ? ' is-selected' : '';
  const mentionBtn = opts.allowContextSelect && status !== 'missing'
    ? '<button type="button" class="btn-mention' + mentionSel + '" data-lineage-act="mention-decision" data-ctx-key="' + esc(ctxKey) + '" data-id="' + esc(d.rawRef) + '" aria-label="Toggle @ mention for ' + esc(d.rawRef) + '" title="Toggle @ mention in chat">@</button>'
    : '';
  const idEl = status === 'missing'
    ? '<span class="adr-chip adr-missing">' + esc(d.label) + '</span>'
    : '<a href="#" class="adr-chip adr-' + esc(status) + '" data-adr="' + esc(d.rawRef) + '" title="Open ' + esc(d.rawRef) + ' in Decisions">' + esc(d.label) + '</a>';

  return '<div class="lineage-row lineage-row-decision' + (entry.role === 'moved-away' || status === 'superseded' ? ' is-muted' : '') + '">' +
    idEl +
    '<span class="decision-status status-' + esc(status) + '">' + esc(status) + '</span>' +
    '<span class="lineage-row-title" title="' + esc(d.title) + '">' + esc(d.title) + '</span>' +
    decisionRoleTag(entry) +
    (d.date ? '<span class="lineage-chip-meta">' + esc(d.date) + '</span>' : '') +
    mentionBtn +
    '</div>';
}

export function renderItemLineagePanel(
  graph: ProvenanceGraph,
  rootNodeId: string,
  opts: LineageRenderOptions = {}
): string {
  const lineage = extractLineage(graph, rootNodeId);
  const parts: string[] = [];
  if (lineage.sources.length) { parts.push(lineage.sources.length + (lineage.sources.length === 1 ? ' source' : ' sources')); }
  if (lineage.decisions.length) { parts.push(lineage.decisions.length + (lineage.decisions.length === 1 ? ' decision' : ' decisions')); }
  if (lineage.inbox.length) { parts.push(lineage.inbox.length + ' inbox'); }
  if (lineage.relatedItems.length) { parts.push(lineage.relatedItems.length + ' related'); }
  if (lineage.codeLinks.length) { parts.push(lineage.codeLinks.length + (lineage.codeLinks.length === 1 ? ' file' : ' files')); }

  let html = '<div class="item-lineage-panel" data-lineage-root="' + esc(rootNodeId) + '">';
  html += '<div class="lineage-header">';
  html += '<div class="lineage-header-left">';
  html += '<span class="lineage-heading">' + LINEAGE_ICON_SVG + ' Provenance</span>';
  if (parts.length) {
    html += '<span class="lineage-summary-counts">' + esc(parts.join(' · ')) + '</span>';
  }
  html += '</div>';
  html += '<div class="lineage-header-actions">';
  html += '<button type="button" class="btn-secondary btn-lineage-open-map" data-lineage-act="open-map" data-node-id="' + esc(rootNodeId) + '" title="Inspect this provenance chain in the 2D Map tab">2D Map ↗</button>';
  html += '<button type="button" class="btn-link" data-lineage-act="close" title="Close provenance drawer">Close</button>';
  html += '</div>';
  html += '</div>';

  if (parts.length === 0) {
    html += '<div class="lineage-empty">No decisions, sources, or inbox entries linked to this item yet.';
    if (opts.schemaV2) {
      html += ' <button type="button" class="btn-link" data-lineage-act="open-menu">Link a decision…</button>';
    }
    html += '</div></div>';
    return html;
  }

  html += '<div class="lineage-stages">';

  if (lineage.sources.length > 0) {
    html += '<div class="lineage-stage"><div class="lineage-stage-label">Sources</div><div class="lineage-chips">';
    html += lineage.sources.map(renderSourceChip).join('');
    html += '</div></div>';
  }

  if (lineage.decisions.length > 0) {
    html += '<div class="lineage-stage"><div class="lineage-stage-label">Decisions</div><div class="lineage-list">';
    html += lineage.decisions.map(function (d) { return renderDecisionRow(d, opts); }).join('');
    html += '</div></div>';
  }

  if (lineage.inbox.length > 0) {
    html += '<div class="lineage-stage"><div class="lineage-stage-label">Inbox</div><div class="lineage-list">';
    html += lineage.inbox.map(function (entry) {
      const n = entry.node;
      const inboxKind = (n.status || 'call:linked').split(':')[0];
      return '<div class="lineage-row lineage-row-inbox' + (entry.tentative ? ' is-tentative' : '') + '">' +
        '<span class="inbox-kind inbox-kind-' + esc(inboxKind) + '">' + esc(inboxKind) + '</span>' +
        (entry.tentative ? '<span class="lineage-role lineage-role-old">similar hint</span>' : '') +
        '<a href="#" class="lineage-row-link" data-lineage-act="focus-inbox" data-inbox-key="' + esc(n.rawRef) + '" title="Jump to Inbox entry">' +
        esc(n.title) + '</a>' +
        (n.date ? '<span class="lineage-chip-meta">' + esc(n.date) + '</span>' : '') +
        '</div>';
    }).join('');
    html += '</div></div>';
  }

  if (lineage.relatedItems.length > 0 || lineage.codeLinks.length > 0) {
    html += '<div class="lineage-stage"><div class="lineage-stage-label">Related &amp; Code</div><div class="lineage-chips">';
    html += lineage.relatedItems.map(function (rel) {
      const labelPrefix = rel.label.replace(/…$/, '');
      const repeatsLabel = rel.title === rel.label || rel.title.startsWith(labelPrefix);
      return '<a href="#" class="lineage-chip lineage-chip-item status-' + esc(rel.status || 'open') + '" data-lineage-act="focus-item" data-label="' + esc(rel.rawRef) + '" title="' + esc(rel.title) + '">' +
        '<span class="lineage-item-id">' + esc(repeatsLabel ? truncateText(rel.title, 38) : rel.label) + '</span>' +
        (repeatsLabel ? '' : '<span class="lineage-chip-label">' + esc(truncateText(rel.title, 36)) + '</span>') +
        '</a>';
    }).join('');
    html += lineage.codeLinks.map(function (link) {
      return '<a href="#" class="lineage-chip lineage-chip-code item-link" data-link-target="' + esc(link.target) + '" title="' + esc(link.target) + '">' +
        '<code>' + esc(link.label) + '</code></a>';
    }).join('');
    html += '</div></div>';
  }

  html += '</div></div>';
  return html;
}

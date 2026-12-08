// ── Decisions view ───────────────────────────────────────────────────────────
// The Decisions tab of the panel (list + detail) and the standalone page shown by
// the ADR editor. Every edit is sent to the host as a message; the host writes
// the file and re-renders.

import type { Decision, DecisionRegister, OpenItem } from '../shared/types';
import { decisionNodeId } from '../shared/provenanceGraph';
import { esc, renderMarkdownBlock, startInlineEdit, showAddInput, post, handleLinkClick } from './dom';
import { LINEAGE_ICON_SVG } from './lineageView';

export interface DecisionViewState {
  openId?: string;
  status: string;
  q: string;
  issuesOnly: boolean;
}

export const DEFAULT_DECISION_STATE: DecisionViewState = { status: 'all', q: '', issuesOnly: false };

export interface DecisionViewEnv {
  register: DecisionRegister;
  /** Backlog items: labels of governed items are resolved to their lines through these. */
  items: OpenItem[];
  schemaV2: boolean;
  /** ADR editor: one decision, no list, no navigation back. */
  standalone: boolean;
  allowContextSelect?: boolean;
  selectedContextKeys?: ReadonlySet<string>;
  onFocusItem(label: string): void;
  onOpenMap?(nodeId: string): void;
  onStateChange(state: DecisionViewState): void;
}

const STATUSES = ['proposed', 'accepted', 'superseded', 'rejected'];
const SECTIONS: { key: string; label: string; hint: string }[] = [
  { key: 'context', label: 'Contesto', hint: 'Il problema e i vincoli, in due o tre frasi.' },
  { key: 'decision', label: 'Decisione', hint: 'Cosa si fa, in forma verificabile.' },
  { key: 'consequences', label: 'Conseguenze', hint: 'Cosa cambia nel codice e nel backlog.' },
  { key: 'notes', label: 'Note', hint: 'Relazioni parziali con altre decisioni, risposte alla matrice dei conflitti.' },
];

function byId(register: DecisionRegister, id: string): Decision | undefined {
  return register.decisions.filter(function (d) { return d.id === id; })[0];
}

function itemLabel(item: OpenItem): string {
  return item.id || item.text;
}

function chip(id: string, register: DecisionRegister, removable?: boolean): string {
  const d = byId(register, id);
  const cls = 'adr-chip' + (d ? ' adr-' + d.status : ' adr-missing');
  const title = d ? d.title + ' — ' + d.status : 'Not in the register';
  return '<span class="chip-wrap"><a href="#" class="' + cls + '" data-adr="' + esc(id) + '" title="' + esc(title) + '">' + esc(id) + '</a>' +
    (removable ? '<button class="chip-remove" data-act="remove-supersedes" data-id="' + esc(id) + '" title="Remove">×</button>' : '') +
    '</span>';
}

function itemChip(label: string, cls = ''): string {
  return '<a href="#" class="decision-item-chip ' + cls + '" data-act="focus-item" data-label="' + esc(label) + '" title="Show in the backlog">' + esc(label) + '</a>';
}

// ── list ─────────────────────────────────────────────────────────────────────

function matchesFilters(d: Decision, state: DecisionViewState): boolean {
  if (state.status !== 'all' && d.status !== state.status) { return false; }
  if (state.issuesOnly && d.issues.length === 0) { return false; }
  if (state.q) {
    const hay = (d.id + ' ' + d.title + ' ' + d.body).toLowerCase();
    if (hay.indexOf(state.q.toLowerCase()) === -1) { return false; }
  }
  return true;
}

function renderListRows(env: DecisionViewEnv, state: DecisionViewState): string {
  const rows = env.register.decisions.filter(function (d) { return matchesFilters(d, state); });
  if (!rows.length) { return '<div class="panel-empty">No decision matches the filters.</div>'; }
  return rows.map(function (d) {
    const ctxKey = 'decision:' + d.id;
    const mentionSelected = env.selectedContextKeys && env.selectedContextKeys.has(ctxKey) ? ' is-selected' : '';
    const mentionBtn = env.allowContextSelect
      ? '<button class="btn-mention' + mentionSelected + '" data-act="mention-decision" data-ctx-key="' + esc(ctxKey) + '" data-id="' + esc(d.id) + '" title="Toggle @ mention in Antigravity chat">@</button>'
      : '';
    const mapBtn = !env.standalone && env.onOpenMap
      ? '<button type="button" class="btn-lineage has-lineage" data-act="open-map" data-node-id="' + esc(decisionNodeId(d.id)) + '" aria-label="Inspect ' + esc(d.id) + ' chain in 2D Map" title="Inspect decision chain in 2D Map">' + LINEAGE_ICON_SVG + '</button>'
      : '';
    return '<div class="decision-row decision-' + d.status + '" data-act="open" data-id="' + esc(d.id) + '" tabindex="0">' +
      '<span class="decision-id">' + esc(d.id) + '</span>' +
      '<span class="decision-status status-' + d.status + '">' + esc(d.status) + '</span>' +
      '<span class="decision-title">' + esc(d.title) + '</span>' +
      '<span class="decision-row-meta">' +
      (d.date ? '<span class="decision-date">' + esc(d.date) + '</span>' : '') +
      '<span class="decision-count" title="Backlog items governed">' + d.governs.length + ' item' + (d.governs.length === 1 ? '' : 's') + '</span>' +
      (d.issues.length ? '<span class="decision-issue-badge" title="' + esc(d.issues.join('\n')) + '">⚠ ' + d.issues.length + '</span>' : '') +
      mapBtn +
      mentionBtn +
      '</span></div>';
  }).join('');
}

function renderList(env: DecisionViewEnv, state: DecisionViewState): string {
  const reg = env.register;
  const unknown = Object.keys(reg.unknownRefs);
  const counts = { accepted: 0, proposed: 0, superseded: 0, rejected: 0, issues: 0 };
  reg.decisions.forEach(function (d) {
    if (d.status === 'accepted' || d.status === 'proposed' || d.status === 'superseded' || d.status === 'rejected') {
      counts[d.status]++;
    }
    if (d.issues.length > 0) { counts.issues++; }
  });

  let html = '<div class="tab-overview">';
  html += '<div class="panel-head">';
  html += '<div class="panel-head-text">' + reg.decisions.length + ' decisions' +
    (reg.dirPath ? ' · <code>' + esc(reg.dirPath) + '</code>' : '') + '</div>';
  html += '<button type="button" class="btn-secondary" data-act="new">+ New decision</button>';
  html += '</div>';

  if (reg.decisions.length > 0) {
    const kpiBtn = function (act: string, extraAttr: string, count: number, label: string, cls: string, countCls: string, active: boolean, title: string): string {
      return '<button type="button" class="stat ' + cls + (active ? ' active' : '') + '" data-act="' + act + '"' + extraAttr +
        ' aria-pressed="' + String(active) + '" title="' + esc(title) + '">' +
        '<span class="stat-count' + (countCls ? ' ' + countCls : '') + '">' + count + '</span>' +
        '<span class="stat-label">' + label + '</span>' +
        '</button>';
    };
    html += '<div class="stats stats-compact" role="group" aria-label="Filter decisions by status">';
    html += kpiBtn('quick-status', ' data-status="all"', reg.decisions.length, 'All', 'stat-total', '',
      state.status === 'all' && !state.issuesOnly, 'Show all decisions');
    html += kpiBtn('quick-status', ' data-status="accepted"', counts.accepted, 'Accepted', 'stat-done', 'done-color',
      state.status === 'accepted', 'Filter accepted decisions');
    html += kpiBtn('quick-status', ' data-status="proposed"', counts.proposed, 'Proposed', 'stat-info', 'info-color',
      state.status === 'proposed', 'Filter proposed decisions');
    html += kpiBtn('quick-status', ' data-status="superseded"', counts.superseded, 'Superseded', 'stat-archived', 'archived-color',
      state.status === 'superseded', 'Filter superseded decisions');
    if (counts.rejected > 0) {
      html += kpiBtn('quick-status', ' data-status="rejected"', counts.rejected, 'Rejected', 'stat-rework', 'rework-color',
        state.status === 'rejected', 'Filter rejected decisions');
    }
    if (counts.issues > 0) {
      html += kpiBtn('quick-issues', '', counts.issues, 'Issues', 'stat-partial', 'partial-color',
        state.issuesOnly, 'Toggle decisions with register issues');
    }
    html += '</div>';
  }

  html += '<div class="decision-filters">';
  html += '<input type="text" class="search-input decision-filter-q" data-act="filter-q" placeholder="Search decisions…" value="' + esc(state.q) + '">';
  html += '<select class="sort-select decision-filter-status" data-act="filter-status" aria-label="Filter decisions by status">' +
    ['all'].concat(STATUSES).map(function (s) {
      return '<option value="' + s + '"' + (state.status === s ? ' selected' : '') + '>' + (s === 'all' ? 'All statuses' : s) + '</option>';
    }).join('') + '</select>';
  html += '</div>';
  html += '</div>';

  if (unknown.length) {
    html += '<div class="panel-warning">⚠ Referenced but missing from the register: ' +
      unknown.map(function (id) { return '<strong>' + esc(id) + '</strong> (' + esc(reg.unknownRefs[id].join(', ')) + ')'; }).join(' · ') +
      '</div>';
  }

  if (!reg.decisions.length) {
    html += '<div class="panel-empty">No decision recorded yet. Create one here, or from the ⋯ menu of an item.' +
      (env.schemaV2 ? '' : ' This backlog is still schema v1: items cannot reference decisions yet.') + '</div>';
    return html;
  }
  html += '<div class="decisions-list" data-role="rows">' + renderListRows(env, state) + '</div>';
  return html;
}

// ── detail ───────────────────────────────────────────────────────────────────

function renderSupersede(d: Decision, env: DecisionViewEnv): string {
  const targets = env.register.decisions.filter(function (o) { return o.id !== d.id && (o.status === 'accepted' || o.status === 'proposed'); });
  const governed = d.governs.length
    ? '<div class="supersede-items"><div class="supersede-hint">Items that follow the new decision (♻️ rework). Unticked items are not touched:</div>' +
      d.governs.map(function (label) {
        return '<label class="supersede-item"><input type="checkbox" class="supersede-item-check" value="' + esc(label) + '" checked> ' + esc(label) + '</label>';
      }).join('') +
      '<input type="text" class="supersede-delta" placeholder="Delta for the reworked items: Oggi: … → Target: …">' +
      '</div>'
    : '<div class="supersede-hint">No backlog item references this decision.</div>';
  return '<details class="decision-supersede"><summary>Supersede…</summary>' +
    '<div class="supersede-body">' +
    '<label>Replaced by <select class="supersede-target">' +
    '<option value="" selected disabled>Choose…</option>' +
    targets.map(function (t) { return '<option value="' + esc(t.id) + '">' + esc(t.id + ' — ' + t.title) + '</option>'; }).join('') +
    '<option value="__new__">+ a new decision…</option>' +
    '</select></label>' +
    '<input type="text" class="supersede-new-title" placeholder="Title of the new decision" hidden>' +
    governed +
    '<div class="supersede-summary" hidden></div>' +
    '<button class="btn-secondary" data-act="supersede">Apply…</button>' +
    '</div></details>';
}

function renderSection(d: Decision, key: string, label: string, hint: string, env: DecisionViewEnv): string {
  const section = d.sections.filter(function (s) { return s.key === key; })[0];
  const text = section ? section.text : '';
  const headingLabel = section ? section.heading : label;
  const ctxKey = 'decision-section:' + d.id + ':' + key;
  const mentionBtn = env.allowContextSelect
    ? '<button class="btn-mention' + (env.selectedContextKeys && env.selectedContextKeys.has(ctxKey) ? ' is-selected' : '') + '" data-act="mention-decision-section" data-ctx-key="' + esc(ctxKey) + '" data-id="' + esc(d.id) + '" data-section-key="' + esc(key) + '" data-section-heading="' + esc(headingLabel) + '" title="Toggle section @ context / comment">@</button>'
    : '';
  return '<section class="decision-section" data-section="' + key + '">' +
    '<h3' + (env.allowContextSelect ? ' class="decision-section-head"' : '') + '>' +
    (env.allowContextSelect ? '<span>' + esc(headingLabel) + '</span>' + mentionBtn : esc(headingLabel)) +
    '</h3>' +
    '<div class="decision-section-body' + (text ? '' : ' is-empty') + '" data-act="edit-section" data-section="' + key + '" data-raw="' + esc(text) + '" title="Click to edit (Ctrl+Enter to save)">' +
    (text ? renderMarkdownBlock(text) : '<span class="placeholder">' + esc(hint) + '</span>') +
    '</div></section>';
}

export function renderDetail(d: Decision, env: DecisionViewEnv): string {
  const reg = env.register;
  const others = reg.decisions.filter(function (o) { return o.id !== d.id && d.supersedes.indexOf(o.id) === -1; });

  let html = '<div class="decision-detail decision-' + d.status + '" data-id="' + esc(d.id) + '">';
  html += '<div class="decision-detail-bar">';
  if (!env.standalone) { html += '<button class="btn-secondary" data-act="back">← All decisions</button>'; }
  html += '<span class="decision-id">' + esc(d.id) + '</span>';
  html += '<select class="decision-status-select status-' + d.status + '" data-act="field-status">' +
    STATUSES.map(function (s) { return '<option value="' + s + '"' + (s === d.status ? ' selected' : '') + '>' + s + '</option>'; }).join('') +
    '</select>';
  html += '<span class="spacer"></span>';
  if (env.allowContextSelect) {
    const ctxKey = 'decision:' + d.id;
    const mentionSelected = env.selectedContextKeys && env.selectedContextKeys.has(ctxKey) ? ' is-selected' : '';
    html += '<button class="btn-secondary btn-mention-pill' + mentionSelected + '" data-act="mention-decision" data-ctx-key="' + esc(ctxKey) + '" data-id="' + esc(d.id) + '" title="Toggle @ mention in Antigravity chat">@ Chat</button>';
  }
  if (env.onOpenMap) {
    html += '<button type="button" class="btn-secondary" data-act="open-map" data-node-id="' + esc(decisionNodeId(d.id)) + '" title="Inspect provenance in 2D Map">Map ↗</button>';
  }
  if (!env.standalone) { html += '<button class="btn-secondary" data-act="open-editor" title="Open in its own editor tab">Open ↗</button>'; }
  html += '<button class="btn-secondary" data-act="open-text" title="Open the markdown source">Source ↗</button>';
  html += '</div>';

  html += '<h2 class="decision-detail-title" data-act="edit-title" title="Click to edit">' + esc(d.title) + '</h2>';

  html += '<div class="decision-fields">';
  html += '<label>Date</label><input type="date" data-act="field-date" value="' + esc(d.date || '') + '">';
  html += '<label>Source</label><div class="decision-source">' +
    (d.source ? '<a href="#" class="item-link" data-link-target="' + esc(d.source) + '">' + esc(d.source) + '</a>' : '<span class="placeholder">none</span>') +
    ' <button class="btn-link" data-act="edit-source">edit</button></div>';
  html += '<label>Replaces</label><div class="decision-chips">' +
    d.supersedes.map(function (id) { return chip(id, reg, true); }).join('') +
    (others.length
      ? '<select class="add-supersedes" data-act="add-supersedes"><option value="">+ add…</option>' +
        others.map(function (o) { return '<option value="' + esc(o.id) + '">' + esc(o.id + ' — ' + o.title) + '</option>'; }).join('') + '</select>'
      : '') +
    '</div>';
  html += '<label>Replaced by</label><div class="decision-chips">' +
    (d.supersededBy.length ? d.supersededBy.map(function (id) { return chip(id, reg); }).join('') : '<span class="placeholder">—</span>') + '</div>';
  html += '<label>Scope</label><label class="inbox-toggle"><input type="checkbox" data-act="field-scope"' + (d.scopeChange ? ' checked' : '') +
    '> contradicts a signed document (change request)</label>';
  html += '</div>';

  if (d.issues.length) {
    html += '<ul class="decision-issues">' + d.issues.map(function (i) { return '<li>⚠ ' + esc(i) + '</li>'; }).join('') + '</ul>';
  }

  html += '<div class="decision-items">' +
    '<span class="decision-items-label">Governs:</span> ' +
    (d.governs.length ? d.governs.map(function (l) { return itemChip(l); }).join(' ') : '<span class="placeholder">no backlog item</span>') +
    '</div>';
  if (d.movedAway.length) {
    html += '<div class="decision-items"><span class="decision-items-label">Left behind by:</span> ' +
      d.movedAway.map(function (l) { return itemChip(l, 'moved'); }).join(' ') + '</div>';
  }

  html += SECTIONS.map(function (s) { return renderSection(d, s.key, s.label, s.hint, env); }).join('');
  d.sections.filter(function (s) { return !s.key; }).forEach(function (s) {
    const ctxKey = 'decision-section:' + d.id + ':' + s.heading;
    const mentionBtn = env.allowContextSelect
      ? '<button class="btn-mention' + (env.selectedContextKeys && env.selectedContextKeys.has(ctxKey) ? ' is-selected' : '') + '" data-act="mention-decision-section" data-ctx-key="' + esc(ctxKey) + '" data-id="' + esc(d.id) + '" data-section-heading="' + esc(s.heading) + '" title="Toggle section @ context / comment">@</button>'
      : '';
    html += '<section class="decision-section">' +
      '<h3' + (env.allowContextSelect ? ' class="decision-section-head"' : '') + '>' +
      (env.allowContextSelect ? '<span>' + esc(s.heading) + '</span>' + mentionBtn : esc(s.heading)) +
      '</h3>' +
      '<div class="decision-section-body" data-act="edit-section" data-section="' + esc(s.heading) + '" data-raw="' + esc(s.text) + '">' +
      renderMarkdownBlock(s.text) + '</div></section>';
  });

  if (!env.standalone && d.status !== 'superseded' && d.status !== 'rejected') { html += renderSupersede(d, env); }
  html += '</div>';
  return html;
}

// ── entry points ─────────────────────────────────────────────────────────────

export function renderDecisionsView(env: DecisionViewEnv, state: DecisionViewState): string {
  const open = state.openId ? byId(env.register, state.openId) : undefined;
  return open ? renderDetail(open, env) : renderList(env, state);
}

/**
 * Wire the view rendered into `root`. `rerender` redraws the whole view (after a
 * local state change); host messages trigger a full page render on their own.
 */
export function bindDecisionsView(root: HTMLElement, env: DecisionViewEnv, state: DecisionViewState, rerender: () => void): void {
  // Bound once per element: local re-renders only replace innerHTML.
  if (root.dataset.bound) { return; }
  root.dataset.bound = '1';

  let id = '';
  let decision: Decision | undefined;
  const refreshCurrent = function (): void {
    const detail = root.querySelector('.decision-detail') as HTMLElement | null;
    id = detail ? detail.getAttribute('data-id') || '' : '';
    decision = id ? byId(env.register, id) : undefined;
  };
  const field = function (name: string, value: unknown): void { post('updateDecisionField', { id: id, field: name, value: value }); };
  const setState = function (next: Partial<DecisionViewState>): void {
    Object.assign(state, next);
    env.onStateChange(state);
  };

  root.addEventListener('click', function (e) {
    const target = e.target as HTMLElement;
    if (target.closest('.inline-edit-input')) { return; }
    if (handleLinkClick(e)) { return; }
    refreshCurrent();

    const adr = target.closest('a[data-adr]') as HTMLElement | null;
    if (adr) {
      e.preventDefault(); e.stopPropagation();
      const other = byId(env.register, adr.getAttribute('data-adr') || '');
      if (!other) { return; }
      if (env.standalone) { post('openDecisionFile', { filePath: other.filePath }); }
      else { setState({ openId: other.id }); rerender(); }
      return;
    }

    const act = target.closest('[data-act]') as HTMLElement | null;
    if (!act) { return; }
    switch (act.getAttribute('data-act')) {
      case 'mention-decision': {
        e.stopPropagation();
        const targetId = act.getAttribute('data-id') || id;
        const dec = byId(env.register, targetId);
        if (dec) {
          post('toggleContextSelection', {
            kind: 'decision',
            key: 'decision:' + dec.id,
            id: dec.id,
            title: dec.title,
            status: dec.status,
          });
        }
        break;
      }
      case 'mention-decision-section': {
        e.stopPropagation();
        const targetId2 = act.getAttribute('data-id') || id;
        const secKey = act.getAttribute('data-section-key') || '';
        const secHeading = act.getAttribute('data-section-heading') || secKey;
        const dec2 = byId(env.register, targetId2);
        if (dec2) {
          post('toggleContextSelection', {
            kind: 'decision-section',
            key: 'decision-section:' + dec2.id + ':' + (secKey || secHeading),
            id: dec2.id,
            title: dec2.title,
            status: dec2.status,
            sectionKey: secKey || undefined,
            sectionHeading: secHeading,
          });
        }
        break;
      }
      case 'quick-status': {
        const nextStatus = act.getAttribute('data-status') || 'all';
        if (nextStatus === 'all') {
          setState({ status: 'all', issuesOnly: false });
        } else {
          setState({ status: state.status === nextStatus ? 'all' : nextStatus });
        }
        syncFilterUi();
        refreshRows();
        break;
      }
      case 'quick-issues':
        setState({ issuesOnly: !state.issuesOnly });
        syncFilterUi();
        refreshRows();
        break;
      case 'open':
        setState({ openId: act.getAttribute('data-id') || undefined }); rerender(); break;
      case 'back':
        setState({ openId: undefined }); rerender(); break;
      case 'new':
        showAddInput(act.parentElement!, 'Decision title…', function (title) { post('createDecision', { title: title }); });
        break;
      case 'open-map':
        e.stopPropagation();
        if (env.onOpenMap) {
          env.onOpenMap(act.getAttribute('data-node-id') || decisionNodeId(id));
        }
        break;
      case 'focus-item':
        e.preventDefault(); env.onFocusItem(act.getAttribute('data-label') || ''); break;
      case 'open-editor':
        if (decision) { post('openDecisionFile', { filePath: decision.filePath }); } break;
      case 'open-text':
        if (decision) { post('openDecisionFile', { filePath: decision.filePath, asText: true }); } break;
      case 'edit-title':
        if (decision) {
          startInlineEdit(act, decision.title, function (t) { field('title', t); });
        }
        break;
      case 'edit-source':
        if (decision) {
          const box = act.parentElement as HTMLElement;
          startInlineEdit(box, decision.source || '', function (t) { field('source', t); }, { placeholder: 'docs/calls/…md' });
        }
        break;
      case 'remove-supersedes':
        if (decision) {
          const remove = act.getAttribute('data-id');
          field('supersedes', decision.supersedes.filter(function (s) { return s !== remove; }));
        }
        break;
      case 'edit-section': {
        const section = act.getAttribute('data-section') || '';
        startInlineEdit(act, act.getAttribute('data-raw') || '', function (t) {
          post('updateDecisionSection', { id: id, section: section, text: t });
        }, { multiline: true, render: function (t) { return renderMarkdownBlock(t); } });
        break;
      }
      case 'supersede': {
        const body = act.closest('.supersede-body') as HTMLElement;
        const targetSel = body.querySelector('.supersede-target') as HTMLSelectElement;
        const newTitle = (body.querySelector('.supersede-new-title') as HTMLInputElement).value.trim();
        const labels = Array.from(body.querySelectorAll<HTMLInputElement>('.supersede-item-check:checked')).map(function (c) { return c.value; });
        const delta = body.querySelector('.supersede-delta') as HTMLInputElement | null;
        const rawLines = env.items
          .filter(function (item) { return labels.indexOf(itemLabel(item)) !== -1; })
          .map(function (item) { return item.rawLine; });
        const isNew = targetSel.value === '__new__';
        if (!targetSel.value) { targetSel.focus(); return; }
        if (isNew && !newTitle) { (body.querySelector('.supersede-new-title') as HTMLInputElement).focus(); return; }

        // Two-step apply: the first click only states what will happen. Superseding
        // rewrites several files, and an older decision replacing a newer one is
        // almost always a slip — say so before anything is written.
        if (act.getAttribute('data-armed') !== '1') {
          const replacement = isNew ? undefined : byId(env.register, targetSel.value);
          const summary = act.closest('.supersede-body')!.querySelector('.supersede-summary') as HTMLElement;
          const olderWarning = replacement && decision && replacement.date && decision.date && replacement.date < decision.date
            ? '<div class="supersede-warning">⚠ ' + esc(replacement.id) + ' (' + esc(replacement.date) + ') is older than ' + esc(id) +
              ' (' + esc(decision.date) + '): a later decision normally replaces an earlier one.</div>'
            : '';
          summary.innerHTML = olderWarning + esc(id) + ' becomes <strong>superseded</strong> by ' +
            esc(isNew ? '“' + newTitle + '” (new)' : targetSel.value) + '; ' +
            (rawLines.length ? rawLines.length + ' item' + (rawLines.length === 1 ? ' moves' : 's move') + ' to ♻️ rework.' : 'no item changes.');
          summary.hidden = false;
          act.setAttribute('data-armed', '1');
          act.textContent = 'Confirm';
          return;
        }
        post('supersedeDecision', {
          oldId: id,
          newId: isNew ? undefined : targetSel.value,
          newTitle: isNew ? newTitle : undefined,
          itemRawLines: rawLines,
          delta: delta && delta.value.trim() ? delta.value.trim() : undefined,
        });
        break;
      }
    }
  });

  root.addEventListener('change', function (e) {
    const target = e.target as HTMLInputElement & HTMLSelectElement;
    refreshCurrent();
    switch (target.getAttribute('data-act')) {
      case 'field-status': field('status', target.value); break;
      case 'field-date': if (target.value) { field('date', target.value); } break;
      case 'field-scope': field('scopeChange', target.checked); break;
      case 'add-supersedes':
        if (decision && target.value) { field('supersedes', decision.supersedes.concat([target.value])); }
        break;
      case 'filter-status': setState({ status: target.value }); syncFilterUi(); refreshRows(); break;
      case 'filter-issues': setState({ issuesOnly: target.checked }); syncFilterUi(); refreshRows(); break;
    }
    const armed = target.closest('.supersede-body') ? root.querySelector('[data-act="supersede"][data-armed="1"]') as HTMLElement | null : null;
    if (armed) {
      armed.removeAttribute('data-armed');
      armed.textContent = 'Apply…';
      (root.querySelector('.supersede-summary') as HTMLElement).hidden = true;
    }
    if (target.classList.contains('supersede-target')) {
      const title = root.querySelector('.supersede-new-title') as HTMLInputElement;
      title.hidden = target.value !== '__new__';
      if (!title.hidden) { title.focus(); }
    }
  });

  // Typing in the search box only redraws the rows, so the input keeps focus.
  root.addEventListener('input', function (e) {
    const target = e.target as HTMLInputElement;
    if (target.getAttribute('data-act') === 'filter-q') { setState({ q: target.value }); refreshRows(); }
  });

  function syncFilterUi(): void {
    const statusSel = root.querySelector('.decision-filter-status') as HTMLSelectElement | null;
    if (statusSel) { statusSel.value = state.status; }
    root.querySelectorAll<HTMLElement>('[data-act="quick-status"]').forEach(function (btn) {
      const s = btn.getAttribute('data-status') || 'all';
      const active = s === 'all' ? (state.status === 'all' && !state.issuesOnly) : state.status === s;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const issuesBtn = root.querySelector<HTMLElement>('[data-act="quick-issues"]');
    if (issuesBtn) {
      issuesBtn.classList.toggle('active', state.issuesOnly);
      issuesBtn.setAttribute('aria-pressed', String(state.issuesOnly));
    }
  }

  function refreshRows(): void {
    const rows = root.querySelector('[data-role="rows"]');
    if (rows) { rows.innerHTML = renderListRows(env, state); }
  }
}

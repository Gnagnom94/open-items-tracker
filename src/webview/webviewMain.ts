// ── Webview entrypoint ───────────────────────────────────────────────────────
// Bundled by esbuild with platform: 'browser' → dist/webview.js
// Runs inside the VS Code webview iframe — no Node.js, no vscode API (except postMessage).

import { installDemoMode } from './demo';
import type {
  ParsedDocument, Module, OpenItem,
  ExtensionSettings, RenderGitState, HistoryState,
  Decision, DecisionRegister, InboxEntry, SnapshotInitData,
} from '../shared/types';
import { vscode, esc, renderMarkdownLinks, showAddInput, startInlineEdit, post } from './dom';
import {
  renderDecisionsView, bindDecisionsView, renderDetail, DEFAULT_DECISION_STATE,
  type DecisionViewState, type DecisionViewEnv,
} from './decisionView';
import { renderInboxView, bindInboxView, DEFAULT_INBOX_STATE, type InboxViewState } from './inboxView';
import {
  buildProvenanceGraph,
  itemNodeId,
  type GraphNode,
  type ProvenanceGraph,
} from '../shared/provenanceGraph';
import { LINEAGE_ICON_SVG, hasItemProvenance, renderItemLineagePanel } from './lineageView';
import {
  createDefaultGraphState,
  fitGraphView,
  handleGraphKeydown,
  mountGraphView,
  unmountGraphView,
  type GraphViewEnv,
  type GraphViewState,
} from './graphView';

// ── Init data (injected by the extension host in a <script> tag) ─────────────

type InitData = SnapshotInitData;

let initData: InitData = (window as unknown as { __INIT_DATA__: InitData }).__INIT_DATA__;

// ── State ────────────────────────────────────────────────────────────────────

let activeFilter = 'all';
let activeEvidence = 'all';
let searchQuery = '';
let currentSort = 'manual';
let currentSettings: ExtensionSettings | null = null;
let currentHistoryState: HistoryState | null = null;
let currentGitState: RenderGitState | null = null;
let isItemDrag = false;
let isModuleDrag = false;
let isSubDrag = false;

let activeTab = 'items';
let decisionState: DecisionViewState = Object.assign({}, DEFAULT_DECISION_STATE);
let inboxState: InboxViewState = Object.assign({}, DEFAULT_INBOX_STATE);
let graphState: GraphViewState = createDefaultGraphState();
let graphBacklogKey = '';
let currentGraph: ProvenanceGraph | null = null;

function saveState(): void {
  vscode.setState({ currentSort, activeFilter, activeEvidence, activeTab, decisionState, inboxState, graphState, graphBacklogKey });
}

/** True when the rendered document declares schema v2 (provenance metadata). */
function isV2(): boolean {
  return !!initData && initData.data.schemaVersion === 2;
}

function register(): DecisionRegister {
  return (initData && initData.register) || { decisions: [], unknownRefs: {} };
}

function inboxEntries(): InboxEntry[] {
  return (initData && initData.inbox) || [];
}

function selectedContextSet(): ReadonlySet<string> {
  return new Set((initData && initData.selectedContextKeys) || []);
}

function decisionById(id: string): Decision | undefined {
  return register().decisions.filter(function (d) { return d.id === id; })[0];
}

function allItems(data: ParsedDocument): OpenItem[] {
  return data.modules.reduce(function (acc: OpenItem[], m: Module) {
    return acc.concat(m.items, m.subSections.reduce(function (a: OpenItem[], s) { return a.concat(s.items); }, []));
  }, []);
}

// ── Sort ─────────────────────────────────────────────────────────────────────

const STATUS_ORDER: Record<string, number> = { open: 0, rework: 1, partial: 2, future: 3, done: 4, archived: 5 };

function sortedItems(items: OpenItem[], strategy: string): OpenItem[] {
  if (strategy === 'manual') { return items.slice(); }
  return items.slice().sort(function (a, b) {
    switch (strategy) {
      case 'status':     return (STATUS_ORDER[a.status] || 0) - (STATUS_ORDER[b.status] || 0);
      case 'alpha':      return a.text.localeCompare(b.text);
      case 'done-last':  return (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0);
      case 'done-first': return (b.status === 'done' ? 1 : 0) - (a.status === 'done' ? 1 : 0);
    }
    return 0;
  });
}

function applyDomSort(strategy: string): void {
  document.querySelectorAll('.items-list').forEach(function (list) {
    const items = Array.from(list.querySelectorAll<HTMLElement>(':scope > .item:not(.git-deleted)'));
    if (items.length <= 1) { return; }
    let sorted: HTMLElement[];
    if (strategy === 'manual') {
      sorted = items.slice().sort(function (a, b) { return (parseInt(a.getAttribute('data-orig-idx') || '0') || 0) - (parseInt(b.getAttribute('data-orig-idx') || '0') || 0); });
    } else {
      sorted = items.slice().sort(function (a, b) {
        const sa = a.getAttribute('data-status') || 'open', sb = b.getAttribute('data-status') || 'open';
        const ta = a.getAttribute('data-text') || '', tb = b.getAttribute('data-text') || '';
        switch (strategy) {
          case 'status':     return (STATUS_ORDER[sa] || 0) - (STATUS_ORDER[sb] || 0);
          case 'alpha':      return ta.localeCompare(tb);
          case 'done-last':  return (sa === 'done' ? 1 : 0) - (sb === 'done' ? 1 : 0);
          case 'done-first': return (sb === 'done' ? 1 : 0) - (sa === 'done' ? 1 : 0);
        }
        return 0;
      });
    }
    // Reinsert in sorted order, keeping git-deleted items at the end
    const deletedItems = Array.from(list.querySelectorAll<HTMLElement>(':scope > .item.git-deleted'));
    sorted.forEach(function (item) { list.appendChild(item); });
    deletedItems.forEach(function (item) { list.appendChild(item); });
  });
  document.querySelectorAll<HTMLElement>('.item:not(.git-deleted)').forEach(function (item) {
    item.removeAttribute('draggable');
  });
}

// ── Filter ───────────────────────────────────────────────────────────────────

function applyFilter(): void {
  const filter = activeFilter, query = searchQuery.toLowerCase();
  document.querySelectorAll<HTMLElement>('.item').forEach(function (item) {
    const status = item.getAttribute('data-status') || '';
    if (item.classList.contains('git-deleted')) {
      item.style.display = (filter === 'all' || filter === 'open') && (!query || (item.textContent || '').toLowerCase().indexOf(query) >= 0) ? '' : 'none';
      return;
    }
    if (status === 'done' && currentSettings && !currentSettings.showDoneItems) { item.style.display = 'none'; return; }
    if (status === 'future' && currentSettings && !currentSettings.showFutureItems) { item.style.display = 'none'; return; }
    const text = (item.textContent || '').toLowerCase();
    const evidence = item.getAttribute('data-evidence') || 'none';
    const evidenceOk = activeEvidence === 'all' || evidence === activeEvidence;
    item.style.display = (filter === 'all' || status === filter) && evidenceOk && (!query || text.indexOf(query) >= 0) ? '' : 'none';
  });
  document.querySelectorAll<HTMLElement>('.module-card').forEach(function (card) {
    const items = Array.from(card.querySelectorAll<HTMLElement>('.item'));
    const visible = items.length === 0 || items.some(function (i) { return i.style.display !== 'none'; });
    card.style.display = visible ? '' : 'none';
  });
}

// ── Render item ──────────────────────────────────────────────────────────────

function isChatContextEnabled(): boolean {
  return Boolean(initData && initData.hostKind === 'antigravity' && initData.chatContextEnabled !== false);
}

function renderItem(item: OpenItem, origIdx: number): string {
  const gitStatus = (currentGitState && currentGitState.itemStatus[item.rawLine]) || 'clean';
  const gitClass = gitStatus !== 'clean' && currentSettings && currentSettings.gitHighlight ? ' git-' + gitStatus : '';

  const checked = item.status === 'done' ? ' checked' : '';
  const textClass = item.status === 'done' || item.status === 'archived' ? 'item-text done' : 'item-text';
  const rawKey = encodeURIComponent(item.rawLine || '');

  const opt = function (value: string, label: string, current: string): string {
    return '<option value="' + value + '"' + (current === value ? ' selected' : '') + '>' + label + '</option>';
  };
  const v2Item = isV2() || !!item.evidence || !!item.adrRefs || item.status === 'rework' || item.status === 'archived';

  const statusSelect =
    '<select class="item-status-select status-' + item.status + '" data-raw="' + rawKey + '">' +
    opt('open', 'Open', item.status) +
    opt('partial', '🔄 Partial', item.status) +
    (v2Item ? opt('rework', '♻️ Rework', item.status) : '') +
    opt('future', '🔮 Future', item.status) +
    opt('done', '✅ Done', item.status) +
    (v2Item ? opt('archived', '⛔ Archived', item.status) : '') +
    '</select>';

  const evidenceSelect = v2Item
    ? '<select class="item-evidence-select evidence-' + (item.evidence || 'none') + '" data-raw="' + rawKey + '" title="Evidence: where the proof of this item\'s state lives">' +
      opt('', '— evidence', item.evidence || '') +
      opt('Impl', 'Impl', item.evidence || '') +
      opt('Proto', 'Proto', item.evidence || '') +
      opt('Spec', 'Spec', item.evidence || '') +
      opt('TBD', 'TBD', item.evidence || '') +
      '</select>'
    : '';

  const adrHtml = item.adrRefs && item.adrRefs.length
    ? '<span class="item-adrs">' + item.adrRefs.map(function (ref) {
        const parts = ref.split(/\s*(?:→|->)\s*/);
        const chips = parts.map(function (part, i) {
          const id = (part.match(/ADR-\d{4}/) || [part])[0];
          const decision = decisionById(id);
          const stale = i < parts.length - 1;
          const label = stale ? '<s>' + esc(part) + '</s>' : esc(part);
          const title = decision
            ? decision.title + ' — ' + decision.status + (decision.date ? ' · ' + decision.date : '')
            : 'Decision not found in the register';
          const cls = 'adr-chip' + (stale ? ' adr-stale' : '') +
            (decision ? ' adr-' + decision.status : ' adr-missing');
          return '<a href="#" class="' + cls + '" data-adr="' + esc(id) + '" title="' + esc(title) + '">' + label + '</a>';
        });
        return '<span class="adr-ref">' + chips.join('<span class="adr-arrow"> → </span>') + '</span>';
      }).join('') + '</span>'
    : '';

  const issuesHtml = item.issues && item.issues.length
    ? '<span class="item-issues" title="' + esc(item.issues.join('\n')) + '">⚠ ' + item.issues.length + '</span>'
    : '';

  const dateHtml = item.date ? '<span class="item-date">' + esc(item.date) + '</span>' : '';
  const noteDiff = (currentSettings && currentSettings.gitHighlight && currentSettings.gitShowInlineDiff && currentGitState && currentGitState.itemNoteDiffHtml[item.rawLine]);
  let noteHtml = '';
  if (noteDiff) {
    noteHtml = '<div class="item-note" data-raw="' + rawKey + '" title="Click to edit">' + noteDiff + '</div>';
  } else if (item.note) {
    noteHtml = '<div class="item-note" data-raw="' + rawKey + '" data-raw-note="' + esc(item.note) + '" title="Click to edit">' + renderMarkdownLinks(esc(item.note)) + '</div>';
  }

  const textHtml = (currentSettings && currentSettings.gitHighlight && currentSettings.gitShowInlineDiff && currentGitState && currentGitState.itemDiffHtml[item.rawLine]) || renderMarkdownLinks(esc(item.text));
  const canMention = isChatContextEnabled();
  const itemCtxKey = 'item:' + (item.id || item.rawLine || '');
  const mentionBtn = canMention
    ? '<button class="btn-mention' + (selectedContextSet().has(itemCtxKey) ? ' is-selected' : '') + '" data-ctx-kind="item" data-ctx-key="' + esc(itemCtxKey) + '" data-raw="' + rawKey + '" title="Attach or remove @ context pill in chat">@</button>'
    : '';
  const iNodeId = itemNodeId(item);
  const itemHasLineage = Boolean(currentGraph && hasItemProvenance(currentGraph, iNodeId));
  const lineageBtn = (isV2() || itemHasLineage)
    ? '<button type="button" class="btn-lineage' + (itemHasLineage ? ' has-lineage' : '') + '" data-node-id="' + esc(iNodeId) + '" aria-label="Show provenance chain" aria-expanded="false" title="Show provenance chain (sources, decisions, inbox)">' + LINEAGE_ICON_SVG + '</button>'
    : '';

  return (
    '<li class="item' + gitClass + '" data-id="' + esc(item.id || '') + '" data-status="' + item.status + '" data-evidence="' + (item.evidence || 'none') + '" data-raw="' + rawKey + '" data-text="' + esc(item.text) + '" data-orig-idx="' + origIdx + '">' +
    '<span class="drag-handle" title="Drag to reorder">&#8942;</span>' +
    '<input type="checkbox" class="item-checkbox"' + checked + '>' +
    statusSelect +
    evidenceSelect +
    '<div class="item-body">' +
    '<div class="' + textClass + '">' +
    '<span class="item-text-content" title="Click to edit">' + textHtml + '</span>' +
    adrHtml +
    issuesHtml +
    dateHtml +
    '</div>' +
    noteHtml +
    '</div>' +
    lineageBtn +
    mentionBtn +
    ((isV2() || canMention)
      ? '<button class="btn-item-menu" title="Actions for this item">&#8943;</button>'
      : '') +
    '<button class="btn-delete" data-raw="' + rawKey + '" title="Delete item">&#10005;</button>' +
    '</li>'
  );
}

function renderItems(items: OpenItem[], parentRaw: string): string {
  const sorted = sortedItems(items, currentSort);
  let html = '<ul class="items-list">';
  if (sorted.length > 0) {
    html += sorted.map(function (item, i) { return renderItem(item, i); }).join('');
  }

  // Render deleted items (Git diff)
  if (currentSettings && currentSettings.gitHighlight && currentGitState && currentGitState.deletedItems && currentGitState.deletedItems[parentRaw]) {
    const deletedList = currentGitState.deletedItems[parentRaw];
    html += deletedList.map(function (delItem) {
      return (
        '<li class="item git-deleted" data-status="deleted">' +
        '<span class="git-deleted-indicator" title="Deleted in Git">&#10005;</span>' +
        '<div class="item-body">' +
        '<div class="item-text done">' +
        '<del class="git-diff-del">' + esc(delItem.text) + '</del>' +
        (delItem.note ? '<div class="item-note"><del class="git-diff-del">' + esc(delItem.note) + '</del></div>' : '') +
        '</div>' +
        '</div>' +
        '</li>'
      );
    }).join('');
  }

  html += '</ul>';
  html += '<button class="btn-add btn-add-item" data-parent-raw="' + encodeURIComponent(parentRaw) + '">+ Add item</button>';
  return html;
}

// ── Render module card ───────────────────────────────────────────────────────

/** Same rules as the parser's document stats: v2 counts only `Impl` done items, excluding future and archived. */
function getModuleStats(mod: Module): { total: number; done: number } {
  const all = mod.items.concat(mod.subSections.reduce(function (a: OpenItem[], s) { return a.concat(s.items); }, []));
  if (!isV2()) {
    return { total: all.length, done: all.filter(function (i) { return i.status === 'done'; }).length };
  }
  const counted = all.filter(function (i) { return i.status !== 'future' && i.status !== 'archived'; });
  return { total: counted.length, done: counted.filter(function (i) { return i.status === 'done' && i.evidence === 'Impl'; }).length };
}

function renderModuleCard(mod: Module, idx: number, settings: ExtensionSettings): string {
  const ms = getModuleStats(mod);
  const pct = ms.total > 0 ? Math.round(ms.done / ms.total * 100) : 0;
  const collapsed = settings.collapseByDefault || mod.isArchive ? ' collapsed' : '';
  const modRawKey = encodeURIComponent(mod.rawLine || '');

  const canMention = isChatContextEnabled();

  const subHtml = mod.subSections.map(function (sub) {
    const subRawKey = encodeURIComponent(sub.rawLine || '');
    const subCtxKey = 'subsection:' + (sub.rawLine || '');
    const subMentionBtn = canMention
      ? '<button class="btn-mention' + (selectedContextSet().has(subCtxKey) ? ' is-selected' : '') + '" data-ctx-kind="subsection" data-ctx-key="' + esc(subCtxKey) + '" data-mod-raw="' + modRawKey + '" data-sub-raw="' + subRawKey + '" title="Attach or remove sub-section @ context pill">@</button>'
      : '';
    return (
      '<div class="subsection" data-sub-raw="' + subRawKey + '">' +
      '<div class="subsection-header">' +
      '<span class="sub-drag-handle" title="Drag to reorder">&#8942;</span>' +
      '<div class="subsection-title" data-raw="' + subRawKey + '" title="Click to edit">' + esc(sub.title) + '</div>' +
      subMentionBtn +
      '<button class="btn-delete" data-sub-raw="' + subRawKey + '" title="Delete sub-section">&#10005;</button>' +
      '</div>' +
      renderItems(sub.items, sub.rawLine || '') +
      '</div>'
    );
  }).join('');

  const modCtxKey = 'module:' + (mod.rawLine || '');
  const modMentionBtn = canMention
    ? '<button class="btn-mention' + (selectedContextSet().has(modCtxKey) ? ' is-selected' : '') + '" data-ctx-kind="module" data-ctx-key="' + esc(modCtxKey) + '" data-mod-raw="' + modRawKey + '" title="Attach or remove module @ context pill">@</button>'
    : '';

  return (
    '<div class="module-card' + collapsed + (mod.isArchive ? ' module-archive' : '') + '" data-mod-idx="' + idx + '">' +
    '<div class="module-header">' +
    '<span class="module-drag-handle" title="Drag to reorder">&#8942;&#8942;</span>' +
    '<div class="module-collapse">' +
    '<div class="module-title" data-raw="' + modRawKey + '" title="Click to edit">' + esc(mod.title) + '</div>' +
    '<div class="module-meta">' +
    (mod.isArchive
      ? '<span class="module-count">' + (mod.items.length + mod.subSections.reduce(function (n, s) { return n + s.items.length; }, 0)) + ' archived</span>'
      : '<div class="mini-progress"><div class="mini-progress-fill" data-pct="' + pct + '"></div></div>' +
        '<span class="module-count">' + ms.done + '/' + ms.total + '</span>') +
    '<span class="chevron">&#9660;</span>' +
    '</div>' +
    '</div>' +
    modMentionBtn +
    '<button class="btn-delete" data-mod-raw="' + modRawKey + '" title="Delete module">&#10005;</button>' +
    '</div>' +
    '<div class="module-body">' +
    (mod.context
      ? '<div class="module-context" data-mod-raw="' + modRawKey + '" title="Click to edit">' + esc(mod.context) + '</div>'
      : '') +
    renderItems(mod.items, mod.rawLine || '') +
    subHtml +
    '<button class="btn-add btn-add-subsection" data-mod-raw="' + modRawKey + '">+ Add sub-section</button>' +
    '</div>' +
    '</div>'
  );
}

// ── Inline edit (items, headers, notes) ──────────────────────────────────────

function initInlineEdit(root: HTMLElement): void {
  root.addEventListener('click', function (e) {
    const target = e.target as HTMLElement;
    if (target.closest('.inline-edit-input')) { return; }
    const link = target.closest('.item-link') as HTMLElement | null;
    if (link) {
      e.preventDefault();
      e.stopPropagation();
      vscode.postMessage({ command: 'openLink', target: link.getAttribute('data-link-target') });
      return;
    }
    e.stopPropagation();
    const tc = target.closest('.item-text-content') as HTMLElement | null;
    if (tc) {
      const item = tc.closest('.item') as HTMLElement;
      if (item.classList.contains('git-deleted')) { return; }
      const rawLine = decodeURIComponent(item.getAttribute('data-raw') || '');
      const origText = item.getAttribute('data-text') || tc.textContent!.trim();
      startInlineEdit(tc, origText, function (t) { item.setAttribute('data-text', t); vscode.postMessage({ command: 'editItem', rawLine: rawLine, newText: t }); }, function (t) { return renderMarkdownLinks(esc(t)); });
      return;
    }
    const mt = target.closest('.module-title') as HTMLElement | null;
    if (mt) {
      const raw = decodeURIComponent(mt.getAttribute('data-raw') || '');
      startInlineEdit(mt, mt.textContent!.trim(), function (t) { vscode.postMessage({ command: 'editHeader', rawLine: raw, newText: t }); });
      return;
    }
    const st = target.closest('.subsection-title') as HTMLElement | null;
    if (st) {
      const raw2 = decodeURIComponent(st.getAttribute('data-raw') || '');
      startInlineEdit(st, st.textContent!.trim(), function (t) { vscode.postMessage({ command: 'editHeader', rawLine: raw2, newText: t }); });
      return;
    }
    const ne = target.closest('.item-note') as HTMLElement | null;
    if (ne) {
      const item2 = ne.closest('.item') as HTMLElement | null;
      if (item2 && item2.classList.contains('git-deleted')) { return; }
      const raw3 = decodeURIComponent(ne.getAttribute('data-raw') || '');
      const rawNote = ne.getAttribute('data-raw-note') || ne.textContent!.trim();
      startInlineEdit(ne, rawNote, function (t) { ne.setAttribute('data-raw-note', t); vscode.postMessage({ command: 'editItemNote', rawLine: raw3, newNote: t }); }, function (t) { return renderMarkdownLinks(esc(t)); });
      return;
    }
    const ctx = target.closest('.module-context') as HTMLElement | null;
    if (ctx) {
      const mraw = decodeURIComponent(ctx.getAttribute('data-mod-raw') || '');
      startInlineEdit(ctx, ctx.textContent!.trim(), function (t) { vscode.postMessage({ command: 'editModuleContext', moduleRawLine: mraw, newContext: t }); });
      return;
    }
  });
}

// ── Item drag-to-reorder ─────────────────────────────────────────────────────

function initItemReorder(root: HTMLElement): void {
  let dragging: HTMLElement | null = null, dragOverEl: HTMLElement | null = null, insertBefore = true;
  root.addEventListener('mousedown', function (e) {
    const target = e.target as HTMLElement;
    if (target.closest('.module-drag-handle') || target.closest('.sub-drag-handle')) { return; }
    if (currentSort !== 'manual') { return; }
    const handle = target.closest('.drag-handle');
    if (handle) {
      const item = handle.closest('.item') as HTMLElement | null;
      if (item && !item.classList.contains('git-deleted')) {
        item.setAttribute('draggable', 'true');
      }
    }
  });
  root.addEventListener('dragstart', function (e) {
    const item = (e.target as HTMLElement).closest('.item[draggable="true"]') as HTMLElement | null;
    if (!item || item.classList.contains('git-deleted')) { return; }
    if (isModuleDrag || isSubDrag) { return; }
    isItemDrag = true; dragging = item; e.dataTransfer!.effectAllowed = 'move';
    e.dataTransfer!.setData('text/plain', '');
    setTimeout(function () { item.classList.add('dragging'); }, 0);
  });
  root.addEventListener('dragover', function (e) {
    if (!isItemDrag) { return; }
    const item = (e.target as HTMLElement).closest('.item') as HTMLElement | null;
    if (!item || item === dragging || item.classList.contains('git-deleted')) { return; }
    e.preventDefault(); e.stopPropagation();
    root.querySelectorAll('.item').forEach(function (i) { i.classList.remove('drag-over-top', 'drag-over-bottom'); });
    const rect = item.getBoundingClientRect(); insertBefore = e.clientY < rect.top + rect.height / 2;
    item.classList.add(insertBefore ? 'drag-over-top' : 'drag-over-bottom'); dragOverEl = item;
  });
  root.addEventListener('dragleave', function (e) {
    if (!root.contains(e.relatedTarget as Node)) { root.querySelectorAll('.item').forEach(function (i) { i.classList.remove('drag-over-top', 'drag-over-bottom'); }); dragOverEl = null; }
  });
  root.addEventListener('drop', function (e) {
    if (!isItemDrag) { return; }
    e.preventDefault(); e.stopPropagation();
    isItemDrag = false;
    if (!dragging || !dragOverEl) {
      root.querySelectorAll('.item').forEach(function (i) {
        i.classList.remove('dragging', 'drag-over-top', 'drag-over-bottom');
        (i as HTMLElement).removeAttribute('draggable');
      });
      dragging = null; dragOverEl = null; return;
    }
    const list = dragging.closest('.items-list'), tlist = dragOverEl.closest('.items-list');
    if (!list || list !== tlist) {
      root.querySelectorAll('.item').forEach(function (i) {
        i.classList.remove('dragging', 'drag-over-top', 'drag-over-bottom');
        (i as HTMLElement).removeAttribute('draggable');
      });
      dragging = null; dragOverEl = null; return;
    }
    const oldOrder = Array.from(list.querySelectorAll<HTMLElement>(':scope > .item:not(.git-deleted)')).map(function (i) { return decodeURIComponent(i.getAttribute('data-raw') || ''); });
    if (insertBefore) { list.insertBefore(dragging, dragOverEl); } else { list.insertBefore(dragging, dragOverEl.nextSibling); }
    const newOrder = Array.from(list.querySelectorAll<HTMLElement>(':scope > .item:not(.git-deleted)')).map(function (i) { return decodeURIComponent(i.getAttribute('data-raw') || ''); });
    vscode.postMessage({ command: 'reorderItems', oldOrder: oldOrder, newOrder: newOrder });
    root.querySelectorAll('.item').forEach(function (i) {
      i.classList.remove('dragging', 'drag-over-top', 'drag-over-bottom');
      (i as HTMLElement).removeAttribute('draggable');
    });
    dragging = null; dragOverEl = null;
  });
  root.addEventListener('dragend', function () {
    isItemDrag = false;
    if (dragging) {
      dragging.classList.remove('dragging');
      dragging.removeAttribute('draggable');
    }
    root.querySelectorAll('.item').forEach(function (i) {
      i.classList.remove('drag-over-top', 'drag-over-bottom');
      (i as HTMLElement).removeAttribute('draggable');
    });
    dragging = null; dragOverEl = null;
  });
}

// ── Module drag-to-reorder ───────────────────────────────────────────────────

function initModuleReorder(grid: HTMLElement): void {
  let dragging: HTMLElement | null = null, dragOver: HTMLElement | null = null, insertBefore = true;
  grid.addEventListener('mousedown', function (e) {
    const handle = (e.target as HTMLElement).closest('.module-drag-handle');
    if (handle) { const card = handle.closest('.module-card') as HTMLElement | null; if (card) { card.setAttribute('draggable', 'true'); } }
  });
  grid.addEventListener('dragstart', function (e) {
    const card = (e.target as HTMLElement).closest('.module-card[draggable="true"]') as HTMLElement | null;
    if (!card) { return; }
    isModuleDrag = true; isItemDrag = false; dragging = card; e.dataTransfer!.effectAllowed = 'move';
    setTimeout(function () { card.classList.add('mod-dragging'); }, 0);
  });
  grid.addEventListener('dragover', function (e) {
    if (!isModuleDrag) { return; }
    const card = (e.target as HTMLElement).closest('.module-card') as HTMLElement | null;
    if (!card || card === dragging) { return; }
    e.preventDefault(); e.stopPropagation();
    grid.querySelectorAll('.module-card').forEach(function (c) { c.classList.remove('mod-drag-over-top', 'mod-drag-over-bottom'); });
    const rect = card.getBoundingClientRect(); insertBefore = e.clientY < rect.top + rect.height / 2;
    card.classList.add(insertBefore ? 'mod-drag-over-top' : 'mod-drag-over-bottom'); dragOver = card;
  });
  grid.addEventListener('dragleave', function (e) {
    if (!grid.contains(e.relatedTarget as Node)) {
      grid.querySelectorAll('.module-card').forEach(function (c) { c.classList.remove('mod-drag-over-top', 'mod-drag-over-bottom'); });
      dragOver = null;
    }
  });
  grid.addEventListener('drop', function (e) {
    if (!isModuleDrag) { return; }
    e.stopPropagation();
    grid.querySelectorAll('.module-card').forEach(function (c) { c.classList.remove('mod-dragging', 'mod-drag-over-top', 'mod-drag-over-bottom'); (c as HTMLElement).removeAttribute('draggable'); });
    isModuleDrag = false;
    if (!dragging || !dragOver) { dragging = null; dragOver = null; return; }
    const oldOrder = Array.from(grid.querySelectorAll<HTMLElement>(':scope > .module-card')).map(function (c) { return decodeURIComponent((c.querySelector('.module-title') as HTMLElement | null)?.getAttribute('data-raw') || ''); });
    if (insertBefore) { grid.insertBefore(dragging, dragOver); } else { grid.insertBefore(dragging, dragOver.nextSibling); }
    const newOrder = Array.from(grid.querySelectorAll<HTMLElement>(':scope > .module-card')).map(function (c) { return decodeURIComponent((c.querySelector('.module-title') as HTMLElement | null)?.getAttribute('data-raw') || ''); });
    vscode.postMessage({ command: 'reorderModules', oldOrder: oldOrder, newOrder: newOrder });
    dragging = null; dragOver = null;
  });
  grid.addEventListener('dragend', function () {
    isModuleDrag = false;
    grid.querySelectorAll('.module-card').forEach(function (c) { c.classList.remove('mod-dragging', 'mod-drag-over-top', 'mod-drag-over-bottom'); (c as HTMLElement).removeAttribute('draggable'); });
    dragging = null; dragOver = null;
  });
}

// ── Subsection drag-to-reorder ───────────────────────────────────────────────

function initSubSectionReorder(body: HTMLElement, moduleRaw: string): void {
  let dragging: HTMLElement | null = null, dragOver: HTMLElement | null = null, insertBefore = true;
  body.addEventListener('mousedown', function (e) {
    const handle = (e.target as HTMLElement).closest('.sub-drag-handle');
    if (handle) { const sub = handle.closest('.subsection') as HTMLElement | null; if (sub) { sub.setAttribute('draggable', 'true'); } }
  });
  body.addEventListener('dragstart', function (e) {
    const sub = (e.target as HTMLElement).closest('.subsection[draggable="true"]') as HTMLElement | null;
    if (!sub) { return; }
    isSubDrag = true; isItemDrag = false; isModuleDrag = false; dragging = sub; e.dataTransfer!.effectAllowed = 'move';
    setTimeout(function () { sub.classList.add('sub-dragging'); }, 0);
  });
  body.addEventListener('dragover', function (e) {
    if (!isSubDrag) { return; }
    const sub = (e.target as HTMLElement).closest('.subsection') as HTMLElement | null;
    if (!sub || sub === dragging) { return; }
    e.preventDefault(); e.stopPropagation();
    body.querySelectorAll('.subsection').forEach(function (s) { s.classList.remove('sub-drag-over-top', 'sub-drag-over-bottom'); });
    const rect = sub.getBoundingClientRect(); insertBefore = e.clientY < rect.top + rect.height / 2;
    sub.classList.add(insertBefore ? 'sub-drag-over-top' : 'sub-drag-over-bottom'); dragOver = sub;
  });
  body.addEventListener('dragleave', function (e) {
    if (!body.contains(e.relatedTarget as Node)) {
      body.querySelectorAll('.subsection').forEach(function (s) { s.classList.remove('sub-drag-over-top', 'sub-drag-over-bottom'); });
      dragOver = null;
    }
  });
  body.addEventListener('drop', function (e) {
    if (!isSubDrag) { return; }
    e.stopPropagation();
    body.querySelectorAll('.subsection').forEach(function (s) { s.classList.remove('sub-dragging', 'sub-drag-over-top', 'sub-drag-over-bottom'); (s as HTMLElement).removeAttribute('draggable'); });
    isSubDrag = false;
    if (!dragging || !dragOver) { dragging = null; dragOver = null; return; }
    const oldOrder = Array.from(body.querySelectorAll<HTMLElement>('.subsection')).map(function (s) { return decodeURIComponent(s.getAttribute('data-sub-raw') || ''); });
    if (insertBefore) { body.insertBefore(dragging, dragOver); } else { body.insertBefore(dragging, dragOver.nextSibling); }
    const newOrder = Array.from(body.querySelectorAll<HTMLElement>('.subsection')).map(function (s) { return decodeURIComponent(s.getAttribute('data-sub-raw') || ''); });
    vscode.postMessage({ command: 'reorderSubSections', moduleRawLine: moduleRaw, oldOrder: oldOrder, newOrder: newOrder });
    dragging = null; dragOver = null;
  });
  body.addEventListener('dragend', function () {
    isSubDrag = false;
    body.querySelectorAll('.subsection').forEach(function (s) { s.classList.remove('sub-dragging', 'sub-drag-over-top', 'sub-drag-over-bottom'); (s as HTMLElement).removeAttribute('draggable'); });
    dragging = null; dragOver = null;
  });
}

// ── Full-body file-drop overlay ──────────────────────────────────────────────

function initDragDrop(): void {
  const overlay = document.getElementById('dropOverlay');
  if (!overlay) { return; }
  let timer: ReturnType<typeof setTimeout> | null = null;
  document.addEventListener('dragover', function (e) {
    if (isItemDrag || isModuleDrag || isSubDrag) { return; }
    e.preventDefault(); overlay.classList.remove('hidden');
    if (timer) { clearTimeout(timer); }
    timer = setTimeout(function () { overlay.classList.add('hidden'); }, 200);
  });
  document.addEventListener('drop', function (e) {
    if (isItemDrag || isModuleDrag || isSubDrag) { return; }
    e.preventDefault(); if (timer) { clearTimeout(timer); } overlay.classList.add('hidden');
    const uri = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
    if (uri) { handleDropUri(uri); }
  });
}

function handleDropUri(uri: string): void {
  if (!uri) { return; }
  uri = uri.split('\n')[0].trim();
  vscode.postMessage({ command: 'dropFile', uri: uri });
}

function initDropZone(zone: HTMLElement): void {
  zone.addEventListener('dragover', function (e) { e.preventDefault(); e.stopPropagation(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', function (e) { if (!zone.contains(e.relatedTarget as Node)) { zone.classList.remove('dragover'); } });
  zone.addEventListener('drop', function (e) {
    e.preventDefault(); e.stopPropagation(); zone.classList.remove('dragover');
    const uri = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
    if (uri) { handleDropUri(uri); }
  });
}

// ── Main render ──────────────────────────────────────────────────────────────

function renderApp(data: ParsedDocument, settings: ExtensionSettings, historyState: HistoryState, gitState: RenderGitState): void {
  currentSettings = settings;
  currentHistoryState = historyState;
  currentGitState = gitState;

  const state = vscode.getState() || {};
  currentSort = (state.currentSort as string) || settings.defaultSort;
  activeFilter = (state.activeFilter as string) || 'all';
  activeEvidence = data.schemaVersion === 2 ? (state.activeEvidence as string) || 'all' : 'all';
  activeTab = (state.activeTab as string) || 'items';
  decisionState = Object.assign({}, DEFAULT_DECISION_STATE, state.decisionState as DecisionViewState | undefined);
  inboxState = Object.assign({}, DEFAULT_INBOX_STATE, state.inboxState as InboxViewState | undefined);
  const nextBacklogKey = (initData.activeWorkspaceRoot || '') + '|' + (data.filePath || initData.activeBacklogPath || '');
  const savedBacklogKey = (state.graphBacklogKey as string) || '';
  const sameBacklog = !savedBacklogKey || savedBacklogKey === nextBacklogKey;
  const savedGraph = sameBacklog ? (state.graphState as Partial<GraphViewState> | undefined) : undefined;
  graphBacklogKey = nextBacklogKey;
  graphState = Object.assign(createDefaultGraphState(), savedGraph || {}, {
    visibleKinds: Object.assign(
      { source: true, decision: true, inbox: true, item: true },
      savedGraph && savedGraph.visibleKinds ? savedGraph.visibleKinds : {}
    ),
  });
  currentGraph = buildProvenanceGraph(data, register(), inboxEntries());
  if (graphState.focusNodeId && !currentGraph.nodesById.has(graphState.focusNodeId)) {
    graphState.focusNodeId = undefined;
  }
  if (graphState.selectedNodeId && !currentGraph.nodesById.has(graphState.selectedNodeId)) {
    graphState.selectedNodeId = undefined;
  }

  const app = document.getElementById('app');
  if (!app) { return; }
  const prevMapPanel = document.getElementById('tabMap');
  if (prevMapPanel) { unmountGraphView(prevMapPanel); }

  // Apply font size from settings
  document.body.style.fontSize = settings.fontSize + 'px';

  const s = data.stats;
  const pct = s.pct;
  const v2 = data.schemaVersion === 2;
  let html = '';

  // Sticky topbar wrapper
  html += '<div class="topbar">';

  // header
  const isAntigravity = Boolean(initData && initData.hostKind === 'antigravity');
  html += '<div class="header"><div class="header-row"><h1>Open Items</h1><div class="header-actions">';
  if (isAntigravity && initData.workspaces && initData.workspaces.length > 0) {
    html += '<select id="workspaceSelect" class="sort-select workspace-select" title="Switch active workspace">';
    initData.workspaces.forEach(function (w) {
      const selected = initData.activeWorkspaceRoot === w.root ? ' selected' : '';
      const badge = w.backlogPath ? '' : ' (no backlog)';
      html += '<option value="' + esc(w.root) + '"' + selected + '>' + esc(w.name + badge) + '</option>';
    });
    html += '</select>';
  }
  if (isAntigravity && initData.backlogCandidates && initData.backlogCandidates.length > 1) {
    html += '<select id="backlogCandidateSelect" class="sort-select" title="Switch backlog file">';
    initData.backlogCandidates.forEach(function (c) {
      const selected = initData.activeBacklogPath === c.path ? ' selected' : '';
      html += '<option value="' + esc(c.path) + '"' + selected + '>' + esc(c.label) + '</option>';
    });
    html += '</select>';
  }
  if (!isAntigravity) {
    html += '<button class="btn-icon" id="skillStatusBtn" title="AI Skill Status &amp; Install">&#x1F9E9;</button>';
  }
  if (!initData.isFixedFile) {
    if (!isAntigravity) {
      html += '<button class="btn-icon" id="useActiveBtn" title="Use active editor file">&#8601;</button>';
    }
    html += '<button class="btn-icon" id="changeFileBtn" title="Choose file">&hellip;</button>';
    html += '<button class="btn-icon btn-icon-danger" id="clearFileBtn" title="Clear">&#128465;</button>';
  }

  // Undo/Redo buttons
  const undoDisabled = !currentHistoryState || !currentHistoryState.hasUndo ? ' disabled' : '';
  const redoDisabled = !currentHistoryState || !currentHistoryState.hasRedo ? ' disabled' : '';
  html += '<button class="btn-icon" id="undoBtn" title="Undo (Ctrl+Z)"' + undoDisabled + '>&#8630;</button>';
  html += '<button class="btn-icon" id="redoBtn" title="Redo (Ctrl+Shift+Z)"' + redoDisabled + '>&#8631;</button>';

  // Font size controls
  html += '<span class="font-size-controls">';
  html += '<button class="btn-icon btn-font" id="fontDecBtn" title="Decrease font size">A&#8722;</button>';
  html += '<button class="btn-icon btn-font" id="fontResetBtn" title="Reset font size">A</button>';
  html += '<button class="btn-icon btn-font" id="fontIncBtn" title="Increase font size">A+</button>';
  html += '</span>';

  const canMentionHeader = isChatContextEnabled();
  const isGlobalSurface = Boolean(initData && initData.surfaceKind === 'global');
  if (data.filePath) {
    html += '<button class="btn-secondary" id="validateBacklogBtn" title="Validate Schema v2 rules, links, and ADR register">Check</button>';
  }
  if (isAntigravity && data.filePath && canMentionHeader) {
    html += '<button class="btn-secondary" id="sendSummaryChatBtn" title="Attach backlog summary pill to chat">Chat &#8599;</button>';
  }
  if (data.filePath && !isGlobalSurface) { html += '<button class="btn-secondary" id="openFileBtn">Raw &#8599;</button>'; }
  html += '</div></div>';

  // Compact global metadata row: Last updated + inline Git status pill
  let gitPillHtml = '';
  if (settings.gitIntegration && currentGitState && currentGitState.isRepo && currentGitState.status !== 'error') {
    const gitClass = currentGitState.status === 'clean' ? 'git-clean' : 'git-dirty';
    const gitText = currentGitState.status === 'clean' ? 'Git: Clean' : 'Git: Modified';
    let gitStats = '';
    if (currentGitState.stats.added > 0 || currentGitState.stats.modified > 0 || currentGitState.stats.deleted > 0) {
      gitStats += '<span class="git-stats-badges">';
      if (currentGitState.stats.added > 0) {
        gitStats += '<span class="git-badge git-badge-add">+' + currentGitState.stats.added + '</span>';
      }
      if (currentGitState.stats.modified > 0) {
        gitStats += '<span class="git-badge git-badge-mod">~' + currentGitState.stats.modified + '</span>';
      }
      if (currentGitState.stats.deleted > 0) {
        gitStats += '<span class="git-badge git-badge-del">-' + currentGitState.stats.deleted + '</span>';
      }
      gitStats += '</span>';
    }
    gitPillHtml =
      '<div class="git-inline-pill ' + gitClass + '" title="Git working tree status for this backlog">' +
      '<span class="git-dot" aria-hidden="true"></span>' +
      '<span class="git-status-text">' + gitText + '</span>' +
      gitStats +
      '</div>';
  }
  if (data.lastUpdated || gitPillHtml) {
    html += '<div class="meta-row">';
    if (data.lastUpdated) {
      html += '<div class="last-updated">Last updated: ' + esc(data.lastUpdated) + '</div>';
    }
    html += gitPillHtml;
    html += '</div>';
  }
  html += '</div>';

  // Global navigation tabs (fixed height across all 3 views)
  const reg = register();
  const pendingInbox = inboxEntries().filter(function (e) { return !e.linkedItemId && !e.discarded; }).length;
  const showTabs = v2 || reg.decisions.length > 0 || inboxEntries().length > 0;
  if (showTabs) {
    const decisionIssues = reg.decisions.filter(function (d) { return d.issues.length > 0; }).length +
      Object.keys(reg.unknownRefs).length;
    html += '<div class="tabs" role="tablist">';
    html += '<button type="button" class="tab-btn" role="tab" data-tab="items">Items <span class="tab-count">' + s.counted + '</span></button>';
    html += '<button type="button" class="tab-btn" role="tab" data-tab="decisions">Decisions <span class="tab-count">' + reg.decisions.length + '</span>' +
      (decisionIssues ? '<span class="tab-warn" title="' + decisionIssues + ' register issues">⚠</span>' : '') + '</button>';
    html += '<button type="button" class="tab-btn" role="tab" data-tab="inbox">Inbox <span class="tab-count">' + pendingInbox + '</span></button>';
    html += '<button type="button" class="tab-btn" role="tab" data-tab="map">Map</button>';
    html += '</div>';
  } else {
    activeTab = 'items';
  }

  // End sticky global topbar
  html += '</div>';

  // Items tab panel (overview + filters + modules grid)
  html += '<div class="tab-panel" id="tabItems">';
  html += '<div class="tab-overview">';

  // Compact coverage & progress strip
  const covTitle = v2
    ? 'Product coverage: checked items backed by `Impl` evidence over tracked items (excludes future and archived)'
    : 'Completion progress across all items';
  const covLabel = v2 ? 'Coverage' : 'Complete';
  const covRatio = v2 ? (s.completed + '/' + s.counted + ' tracked') : (s.done + '/' + s.total);
  html += '<div class="coverage-strip" title="' + esc(covTitle) + '">';
  html += '<span class="coverage-label">' + covLabel + '</span>';
  html += '<strong class="coverage-pct pct-color">' + pct + '%</strong>';
  html += '<span class="coverage-ratio">' + covRatio + '</span>';
  html += '<div class="progress-wrap"><div class="progress-bar" data-pct="' + pct + '"></div></div>';
  if (v2 && s.issues > 0) {
    html += '<span class="issues-summary" title="Items with line-level issues (hover ⚠ on an item). Run the skill\'s check_open_items.py for full validation.">⚠ ' + s.issues + (s.issues === 1 ? ' issue' : ' issues') + '</span>';
  }
  html += '</div>';

  // Interactive KPI strip (unifies stats + status filter buttons)
  const statBtn = function (filterKey: string, count: number, label: string, cls: string, countCls: string, title: string): string {
    return '<button type="button" class="stat filter-btn ' + cls + '" data-filter="' + filterKey + '" title="' + esc(title) + '">' +
      '<span class="stat-count' + (countCls ? ' ' + countCls : '') + '">' + count + '</span>' +
      '<span class="stat-label">' + label + '</span>' +
      '</button>';
  };
  html += '<div class="stats" role="group" aria-label="Filter items by status">';
  html += statBtn('all', s.total, 'All', 'stat-total', '',
    v2 ? ('Show all ' + s.total + ' items (' + s.counted + ' tracked for coverage)') : ('Show all ' + s.total + ' items'));
  if (settings.showDoneItems) {
    const doneTitle = v2
      ? ('Filter done items (' + s.completed + ' backed by `Impl` evidence)')
      : 'Filter done items';
    html += statBtn('done', s.done, 'Done', 'stat-done', 'done-color', doneTitle);
  }
  html += statBtn('open', s.open, 'Open', 'stat-open', '', 'Filter open items');
  html += statBtn('partial', s.partial, 'Partial', 'stat-partial', 'partial-color', 'Filter partial items');
  if (v2 && s.rework > 0) {
    html += statBtn('rework', s.rework, 'Rework', 'stat-rework', 'rework-color', 'Built under a superseded decision');
  }
  if (settings.showFutureItems && s.future > 0) {
    html += statBtn('future', s.future, 'Future', 'stat-future', 'future-color', 'Future items (excluded from coverage)');
  }
  if (v2 && s.archived > 0) {
    html += statBtn('archived', s.archived, 'Archived', 'stat-archived', 'archived-color', 'Archived items (excluded from coverage)');
  }
  html += '</div>';

  // Search + sort
  html += '<div class="controls"><div class="controls-top">';
  html += '<input type="text" id="searchInput" class="search-input" placeholder="Filter items..." autocomplete="off" />';
  html += '<select id="sortSelect" class="sort-select">';
  html += '<option value="manual">As in file</option><option value="status">By status</option>';
  html += '<option value="alpha">Alphabetical</option><option value="done-last">Done last</option><option value="done-first">Done first</option>';
  html += '</select></div></div>';

  // Evidence filter bar (schema v2)
  if (v2) {
    // Counts cover every item so they match what the filter shows;
    // the coverage-oriented breakdown (active items only) stays in data.stats.evidence.
    const byEvidence: Record<string, number> = { Impl: 0, Proto: 0, Spec: 0, TBD: 0, none: 0 };
    data.modules.forEach(function (m) {
      m.items.concat(m.subSections.reduce(function (a: OpenItem[], sub) { return a.concat(sub.items); }, []))
        .forEach(function (i) { byEvidence[i.evidence || 'none']++; });
    });
    const evBtn = function (key: string, label: string, n: number, cls: string): string {
      return '<button type="button" class="evidence-btn ' + cls + '" data-evidence="' + key + '">' + label + ' <span class="evidence-count">' + n + '</span></button>';
    };
    html += '<div class="evidence-bar" title="Filter by evidence: Impl = product, Proto = prototype only, Spec = specified, TBD = decision pending">';
    html += evBtn('all', 'All evidence', s.total, 'evidence-all');
    html += evBtn('Impl', 'Impl', byEvidence.Impl, 'evidence-Impl');
    html += evBtn('Proto', 'Proto', byEvidence.Proto, 'evidence-Proto');
    html += evBtn('Spec', 'Spec', byEvidence.Spec, 'evidence-Spec');
    html += evBtn('TBD', 'TBD', byEvidence.TBD, 'evidence-TBD');
    if (byEvidence.none > 0) { html += evBtn('none', 'No tag', byEvidence.none, 'evidence-none'); }
    html += '</div>';
  }

  html += '</div>'; // end .tab-overview
  html += '<div class="modules" id="modulesGrid">';
  data.modules.forEach(function (mod, idx) { html += renderModuleCard(mod, idx, settings); });
  html += '</div>';
  html += '<div class="btn-add-module-wrap"><button class="btn-add btn-add-module">+ Add module</button></div>';
  html += '</div>';

  if (showTabs) {
    html += '<div class="tab-panel" id="tabDecisions"></div>';
    html += '<div class="tab-panel" id="tabInbox"></div>';
    html += '<div class="tab-panel" id="tabMap"></div>';
  }

  app.innerHTML = html;
  app.querySelectorAll<HTMLElement>('[data-pct]').forEach(function (el) {
    el.style.width = (el.getAttribute('data-pct') || '0') + '%';
  });

  // restore sort + filter (fallback to 'all' if stored filter has no visible button)
  const sortSelect = document.getElementById('sortSelect') as HTMLSelectElement | null;
  if (sortSelect) { sortSelect.value = currentSort; }
  const filterBtns = Array.from(document.querySelectorAll('.filter-btn'));
  if (!filterBtns.some(function (b) { return b.getAttribute('data-filter') === activeFilter; })) {
    activeFilter = 'all';
  }
  filterBtns.forEach(function (btn) {
    const isAct = btn.getAttribute('data-filter') === activeFilter;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-pressed', String(isAct));
  });
  document.querySelectorAll('.evidence-btn').forEach(function (btn) {
    btn.classList.toggle('active', btn.getAttribute('data-evidence') === activeEvidence);
  });
  if (currentSort !== 'manual') { applyDomSort(currentSort); }
  applyFilter();

  const grid = document.getElementById('modulesGrid')!;

  // accordion (click on module-collapse only, not title, mention, or delete)
  grid.addEventListener('click', function (e) {
    const target = e.target as HTMLElement;
    if (target.closest('.inline-edit-input')) { return; }
    if (target.closest('.btn-delete') || target.closest('.btn-add') || target.closest('.btn-mention')) { return; }
    const collapse = target.closest('.module-collapse');
    if (collapse && !target.closest('.module-title')) {
      const card = collapse.closest('.module-card');
      if (card) { card.classList.toggle('collapsed'); }
    }
  });

  // @ context selection buttons (Antigravity MCP App)
  grid.addEventListener('click', function (e) {
    const btn = (e.target as HTMLElement).closest('.btn-mention') as HTMLElement | null;
    if (!btn || !btn.getAttribute('data-ctx-kind')) { return; }
    e.preventDefault();
    e.stopPropagation();
    const kind = btn.getAttribute('data-ctx-kind');
    if (kind === 'item') {
      const rawLine = decodeURIComponent(btn.getAttribute('data-raw') || '');
      const item = allItems(data).filter(function (i) { return i.rawLine === rawLine; })[0];
      post('toggleContextSelection', {
        kind: 'item',
        key: 'item:' + ((item && item.id) || rawLine),
        itemId: item ? item.id : undefined,
        rawLine: rawLine,
        text: item ? item.text : rawLine,
        status: item ? item.status : undefined,
        evidence: item ? item.evidence : undefined,
        note: item ? item.note : undefined,
        adrRefs: item ? item.adrRefs : undefined,
      });
      return;
    }
    if (kind === 'module') {
      const modRaw = decodeURIComponent(btn.getAttribute('data-mod-raw') || '');
      const mod = data.modules.filter(function (m) { return m.rawLine === modRaw; })[0];
      post('toggleContextSelection', {
        kind: 'module',
        key: 'module:' + modRaw,
        title: mod ? mod.title : modRaw,
        rawLine: modRaw,
      });
      return;
    }
    if (kind === 'subsection') {
      const modRaw2 = decodeURIComponent(btn.getAttribute('data-mod-raw') || '');
      const subRaw = decodeURIComponent(btn.getAttribute('data-sub-raw') || '');
      const parentMod = data.modules.filter(function (m) { return m.rawLine === modRaw2; })[0];
      const sub = parentMod
        ? parentMod.subSections.filter(function (s) { return s.rawLine === subRaw; })[0]
        : undefined;
      post('toggleContextSelection', {
        kind: 'subsection',
        key: 'subsection:' + subRaw,
        moduleTitle: parentMod ? parentMod.title : undefined,
        subSectionTitle: sub ? sub.title : subRaw,
        rawLine: subRaw,
      });
    }
  });

  // checkbox
  grid.addEventListener('change', function (e) {
    const target = e.target as HTMLInputElement;
    if (target.type !== 'checkbox' || !target.classList.contains('item-checkbox')) { return; }
    const item = target.closest('.item') as HTMLElement | null; if (!item) { return; }
    const textEl = item.querySelector('.item-text');
    if (textEl) { if (target.checked) { textEl.classList.add('done'); } else { textEl.classList.remove('done'); } }
    item.setAttribute('data-status', target.checked ? 'done' : 'open');
    if (activeFilter !== 'all') { applyFilter(); }
    vscode.postMessage({ command: 'toggleItem', rawLine: decodeURIComponent(item.getAttribute('data-raw') || '') });
  });

  // status select
  grid.addEventListener('change', function (e) {
    const target = e.target as HTMLSelectElement;
    if (target.tagName === 'SELECT' && target.classList.contains('item-status-select')) {
      const item = target.closest('.item') as HTMLElement | null; if (!item) { return; }
      const rawLine = decodeURIComponent(target.getAttribute('data-raw') || '');
      const newStatus = target.value;
      vscode.postMessage({ command: 'changeStatus', rawLine: rawLine, newStatus: newStatus });
    }
    if (target.tagName === 'SELECT' && target.classList.contains('item-evidence-select')) {
      const rawLine2 = decodeURIComponent(target.getAttribute('data-raw') || '');
      vscode.postMessage({ command: 'changeEvidence', rawLine: rawLine2, evidence: target.value });
    }
  });

  // delete buttons (delegation on grid)
  function handleDelete(e: Event): void {
    const btn = (e.target as HTMLElement).closest('.btn-delete') as HTMLElement | null;
    if (!btn) { return; }
    e.stopPropagation();
    const raw = btn.getAttribute('data-raw');
    const modRaw = btn.getAttribute('data-mod-raw');
    const subRaw = btn.getAttribute('data-sub-raw');
    if (raw) { vscode.postMessage({ command: 'deleteItem', rawLine: decodeURIComponent(raw) }); }
    else if (modRaw) { vscode.postMessage({ command: 'deleteModule', moduleRawLine: decodeURIComponent(modRaw) }); }
    else if (subRaw) { vscode.postMessage({ command: 'deleteSubSection', subRawLine: decodeURIComponent(subRaw) }); }
  }
  grid.addEventListener('click', handleDelete);

  // add buttons
  grid.addEventListener('click', function (e) {
    const target = e.target as HTMLElement;
    if (target.closest('.inline-edit-input')) { return; }
    const btn = target.closest('.btn-add') as HTMLElement | null;
    if (!btn) { return; }
    e.stopPropagation();

    if (btn.classList.contains('btn-add-item')) {
      const parentRaw = decodeURIComponent(btn.getAttribute('data-parent-raw') || '');
      showAddInput(btn.parentElement!, 'New item text…', function (text) {
        vscode.postMessage({ command: 'addItem', parentRawLine: parentRaw, text: text });
      });
      return;
    }
    if (btn.classList.contains('btn-add-subsection')) {
      const modRaw2 = decodeURIComponent(btn.getAttribute('data-mod-raw') || '');
      showAddInput(btn.parentElement!, 'New sub-section title…', function (text) {
        vscode.postMessage({ command: 'addSubSection', moduleRawLine: modRaw2, title: text });
      });
      return;
    }
  });

  // add module button
  const addModBtn = document.querySelector('.btn-add-module') as HTMLElement | null;
  if (addModBtn) {
    addModBtn.addEventListener('click', function () {
      showAddInput(addModBtn.parentElement!, 'New module name…', function (text) {
        vscode.postMessage({ command: 'addModule', title: text });
      });
    });
  }

  // inline edit
  initInlineEdit(grid);

  // drag handlers
  initItemReorder(grid);
  initModuleReorder(grid);
  document.querySelectorAll<HTMLElement>('.module-body').forEach(function (body) {
    const card = body.closest('.module-card');
    const titleEl = card ? card.querySelector('.module-title') as HTMLElement | null : null;
    const modRaw3 = titleEl ? decodeURIComponent(titleEl.getAttribute('data-raw') || '') : '';
    initSubSectionReorder(body, modRaw3);
  });

  // header buttons
  const skillStatusBtn = document.getElementById('skillStatusBtn');
  if (skillStatusBtn) { skillStatusBtn.addEventListener('click', function () { vscode.postMessage({ command: 'skillStatus' }); }); }
  const useActiveBtn = document.getElementById('useActiveBtn');
  if (useActiveBtn) { useActiveBtn.addEventListener('click', function () { vscode.postMessage({ command: 'useActiveFile' }); }); }
  const changeBtn = document.getElementById('changeFileBtn');
  if (changeBtn) { changeBtn.addEventListener('click', function () { vscode.postMessage({ command: 'pickFile' }); }); }
  const clearBtn = document.getElementById('clearFileBtn');
  if (clearBtn) { clearBtn.addEventListener('click', function () { vscode.postMessage({ command: 'clearFile' }); }); }
  const openBtn = document.getElementById('openFileBtn');
  if (openBtn) { openBtn.addEventListener('click', function () { vscode.postMessage({ command: 'openFile' }); }); }
  const workspaceSelect = document.getElementById('workspaceSelect') as HTMLSelectElement | null;
  if (workspaceSelect) {
    workspaceSelect.addEventListener('change', function () {
      vscode.postMessage({ command: 'selectWorkspace', workspaceRoot: workspaceSelect.value });
    });
  }
  const candidateSelect = document.getElementById('backlogCandidateSelect') as HTMLSelectElement | null;
  if (candidateSelect) {
    candidateSelect.addEventListener('change', function () {
      vscode.postMessage({ command: 'selectFile', path: candidateSelect.value });
    });
  }
  const validateBacklogBtn = document.getElementById('validateBacklogBtn');
  if (validateBacklogBtn) {
    validateBacklogBtn.addEventListener('click', function () {
      vscode.postMessage({ command: 'runValidateBacklog' });
    });
  }
  const sendSummaryChatBtn = document.getElementById('sendSummaryChatBtn');
  if (sendSummaryChatBtn) {
    sendSummaryChatBtn.addEventListener('click', function () {
      vscode.postMessage({ command: 'sendToChat', mode: 'attach', scope: 'summary', filePath: data.filePath, stats: data.stats });
    });
  }

  // Undo/Redo buttons
  const undoBtn = document.getElementById('undoBtn');
  if (undoBtn) { undoBtn.addEventListener('click', function () { vscode.postMessage({ command: 'undo' }); }); }
  const redoBtn = document.getElementById('redoBtn');
  if (redoBtn) { redoBtn.addEventListener('click', function () { vscode.postMessage({ command: 'redo' }); }); }

  // Font size buttons
  const fontDecBtn = document.getElementById('fontDecBtn');
  const fontResetBtn = document.getElementById('fontResetBtn');
  const fontIncBtn = document.getElementById('fontIncBtn');
  if (fontDecBtn) {
    fontDecBtn.addEventListener('click', function () {
      const newSize = Math.max(8, (currentSettings?.fontSize || 13) - 1);
      document.body.style.fontSize = newSize + 'px';
      vscode.postMessage({ command: 'setFontSize', size: newSize });
    });
  }
  if (fontResetBtn) {
    fontResetBtn.addEventListener('click', function () {
      const defaultSize = initData.isFixedFile ? 13 : 12;
      document.body.style.fontSize = defaultSize + 'px';
      vscode.postMessage({ command: 'setFontSize', size: defaultSize });
    });
  }
  if (fontIncBtn) {
    fontIncBtn.addEventListener('click', function () {
      const newSize = Math.min(24, (currentSettings?.fontSize || 13) + 1);
      document.body.style.fontSize = newSize + 'px';
      vscode.postMessage({ command: 'setFontSize', size: newSize });
    });
  }

  // search
  const searchInput = document.getElementById('searchInput') as HTMLInputElement | null;
  if (searchInput) {
    searchInput.value = searchQuery;
    searchInput.addEventListener('input', function (e) { searchQuery = (e.target as HTMLInputElement).value; saveState(); applyFilter(); });
  }

  // filter buttons (interactive KPI strip)
  document.querySelectorAll('.filter-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const targetFilter = btn.getAttribute('data-filter') || 'all';
      activeFilter = activeFilter === targetFilter && targetFilter !== 'all' ? 'all' : targetFilter;
      document.querySelectorAll('.filter-btn').forEach(function (b) {
        const isAct = b.getAttribute('data-filter') === activeFilter;
        b.classList.toggle('active', isAct);
        b.setAttribute('aria-pressed', String(isAct));
      });
      saveState();
      applyFilter();
    });
  });

  // evidence filter (schema v2)
  document.querySelectorAll('.evidence-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.evidence-btn').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active'); activeEvidence = btn.getAttribute('data-evidence') || 'all'; saveState(); applyFilter();
    });
  });

  // sort
  if (sortSelect) {
    sortSelect.addEventListener('change', function () { currentSort = sortSelect.value; saveState(); applyDomSort(currentSort); applyFilter(); });
  }

  // tabs
  function showTab(tab: string): void {
    activeTab = tab;
    const panels: Record<string, string> = { items: 'tabItems', decisions: 'tabDecisions', inbox: 'tabInbox', map: 'tabMap' };
    Object.keys(panels).forEach(function (key) {
      const el = document.getElementById(panels[key]);
      if (el) { el.style.display = key === tab ? '' : 'none'; }
    });
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      const isAct = b.getAttribute('data-tab') === tab;
      b.classList.toggle('active', isAct);
      b.setAttribute('aria-selected', String(isAct));
    });
    if (tab === 'map') {
      const mapEl = document.getElementById('tabMap');
      if (mapEl) { requestAnimationFrame(function () { fitGraphView(mapEl); }); }
    }
    saveState();
  }
  showTab(document.getElementById('tabDecisions') ? activeTab : 'items');
  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { showTab(btn.getAttribute('data-tab') || 'items'); });
  });

  // decision chips in the Items tab open the decision in the Decisions tab
  const itemsPanel = document.getElementById('tabItems');
  if (itemsPanel) {
    itemsPanel.addEventListener('click', function (e) {
      const chip = (e.target as HTMLElement).closest('a[data-adr]') as HTMLElement | null;
      if (!chip) { return; }
      e.preventDefault();
      e.stopPropagation();
      openDecision(chip.getAttribute('data-adr') || '');
    }, true);
  }

  function openDecision(id: string): void {
    if (!document.getElementById('tabDecisions')) { return; }
    decisionState.openId = decisionById(id) ? id : undefined;
    renderDecisionsTab();
    showTab('decisions');
  }

  function openInMap(nodeId: string): void {
    if (!document.getElementById('tabMap')) { return; }
    graphState.focusNodeId = nodeId;
    graphState.selectedNodeId = nodeId;
    saveState();
    renderMapTab();
    showTab('map');
  }

  function mentionGraphNode(node: GraphNode): void {
    if (node.kind === 'item') {
      const item = allItems(data).filter(function (i) { return (node.rawLine && i.rawLine === node.rawLine) || i.id === node.rawRef; })[0];
      if (!item) { return; }
      post('toggleContextSelection', {
        kind: 'item',
        key: 'item:' + (item.id || item.rawLine),
        itemId: item.id,
        rawLine: item.rawLine,
        text: item.text,
        status: item.status,
        evidence: item.evidence,
        note: item.note,
        adrRefs: item.adrRefs,
      });
    } else if (node.kind === 'decision') {
      const dec = decisionById(node.rawRef);
      if (!dec) { return; }
      post('toggleContextSelection', {
        kind: 'decision',
        key: 'decision:' + dec.id,
        id: dec.id,
        title: dec.title,
        status: dec.status,
      });
    } else if (node.kind === 'inbox') {
      const entry = inboxEntries().filter(function (e) { return e.key === node.rawRef; })[0];
      if (!entry) { return; }
      post('toggleContextSelection', {
        kind: 'inbox',
        key: 'inbox:' + entry.key,
        entryKey: entry.key,
        text: entry.text,
        sourceLabel: entry.sourceLabel,
        sourcePath: entry.sourcePath,
        line: entry.line,
        inboxKind: entry.kind,
      });
    }
  }

  // Decisions tab
  const decisionEnv: DecisionViewEnv = {
    register: register(),
    items: allItems(data),
    schemaV2: data.schemaVersion === 2,
    standalone: false,
    allowContextSelect: isChatContextEnabled(),
    selectedContextKeys: selectedContextSet(),
    onFocusItem: focusItem,
    onOpenMap: openInMap,
    onStateChange: function (next) { decisionState = next; saveState(); },
  };
  function renderDecisionsTab(): void {
    decisionEnv.selectedContextKeys = selectedContextSet();
    const panel = document.getElementById('tabDecisions');
    if (!panel) { return; }
    panel.innerHTML = renderDecisionsView(decisionEnv, decisionState);
    bindDecisionsView(panel, decisionEnv, decisionState, renderDecisionsTab);
  }
  renderDecisionsTab();

  // Inbox tab
  const inboxEnv = {
    entries: inboxEntries(),
    modules: data.modules,
    allowContextSelect: isChatContextEnabled(),
    selectedContextKeys: selectedContextSet(),
    onFocusItem: focusItem,
    onOpenMap: openInMap,
    onStateChange: saveState,
  };
  const inboxPanel = document.getElementById('tabInbox');
  if (inboxPanel) {
    inboxPanel.innerHTML = renderInboxView(inboxEnv, inboxState);
    bindInboxView(inboxPanel, inboxEnv, inboxState);
  }

  // 2D Map tab
  const graphEnv: GraphViewEnv = {
    graph: currentGraph,
    modules: data.modules,
    allowContextSelect: isChatContextEnabled(),
    selectedContextKeys: selectedContextSet(),
    onFocusItem: focusItem,
    onOpenDecision: openDecision,
    onFocusInbox: function (key) { focusInboxEntry(key); },
    onMentionNode: mentionGraphNode,
    onStateChange: function (next) { graphState = next; saveState(); },
  };
  function renderMapTab(): void {
    graphEnv.selectedContextKeys = selectedContextSet();
    const panel = document.getElementById('tabMap');
    if (!panel) { return; }
    mountGraphView(panel, graphEnv, graphState, renderMapTab);
  }
  renderMapTab();

  // Item contextual provenance drawer (Lineage)
  grid.addEventListener('click', function (e) {
    const btn = (e.target as HTMLElement).closest('.btn-lineage') as HTMLElement | null;
    if (!btn) { return; }
    e.stopPropagation();
    const li = btn.closest('.item') as HTMLElement | null;
    if (!li || !currentGraph) { return; }
    const existing = li.querySelector('.item-lineage-panel');
    document.querySelectorAll('.item-lineage-panel, .item-menu-panel').forEach(function (p) { p.remove(); });
    document.querySelectorAll('.btn-lineage.is-open').forEach(function (b) {
      b.classList.remove('is-open');
      b.setAttribute('aria-expanded', 'false');
    });
    if (existing) { return; }
    const nodeId = btn.getAttribute('data-node-id') || '';
    btn.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
    li.insertAdjacentHTML('beforeend', renderItemLineagePanel(currentGraph, nodeId, {
      allowContextSelect: isChatContextEnabled(),
      selectedContextKeys: selectedContextSet(),
      schemaV2: isV2(),
    }));
  });

  grid.addEventListener('click', function (e) {
    const actEl = (e.target as HTMLElement).closest('.item-lineage-panel [data-lineage-act]') as HTMLElement | null;
    if (!actEl) { return; }
    e.preventDefault();
    e.stopPropagation();
    const panel = actEl.closest('.item-lineage-panel') as HTMLElement;
    const li = panel.closest('.item') as HTMLElement | null;
    switch (actEl.getAttribute('data-lineage-act')) {
      case 'close':
        panel.remove();
        if (li) {
          const btnL = li.querySelector('.btn-lineage');
          btnL?.classList.remove('is-open');
          btnL?.setAttribute('aria-expanded', 'false');
        }
        break;
      case 'open-map': {
        const nid = actEl.getAttribute('data-node-id') || panel.getAttribute('data-lineage-root') || '';
        if (nid) { openInMap(nid); }
        break;
      }
      case 'focus-inbox': {
        const key = actEl.getAttribute('data-inbox-key') || '';
        if (key) { focusInboxEntry(key); }
        break;
      }
      case 'focus-item': {
        const label = actEl.getAttribute('data-label') || '';
        if (label) { focusItem(label); }
        break;
      }
      case 'mention-decision': {
        const did = actEl.getAttribute('data-id') || '';
        const dec = decisionById(did);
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
      case 'open-menu': {
        panel.remove();
        if (li) {
          const btnL = li.querySelector('.btn-lineage');
          btnL?.classList.remove('is-open');
          btnL?.setAttribute('aria-expanded', 'false');
          li.insertAdjacentHTML('beforeend', renderItemMenu(decodeURIComponent(li.getAttribute('data-raw') || '')));
        }
        break;
      }
    }
  });

  // Item ⋯ menu: decisions from the item side
  grid.addEventListener('click', function (e) {
    const btn = (e.target as HTMLElement).closest('.btn-item-menu') as HTMLElement | null;
    if (!btn) { return; }
    e.stopPropagation();
    const li = btn.closest('.item') as HTMLElement;
    const open = li.querySelector('.item-menu-panel');
    document.querySelectorAll('.item-menu-panel, .item-lineage-panel').forEach(function (p) { p.remove(); });
    document.querySelectorAll('.btn-lineage.is-open').forEach(function (b) {
      b.classList.remove('is-open');
      b.setAttribute('aria-expanded', 'false');
    });
    if (open) { return; }
    li.insertAdjacentHTML('beforeend', renderItemMenu(decodeURIComponent(li.getAttribute('data-raw') || '')));
  });
  grid.addEventListener('click', function (e) {
    const act = (e.target as HTMLElement).closest('.item-menu-panel [data-menu]') as HTMLElement | null;
    if (!act) { return; }
    e.stopPropagation();
    const panel = act.closest('.item-menu-panel') as HTMLElement;
    const rawLine = decodeURIComponent(panel.getAttribute('data-raw') || '');
    const item = allItems(data).filter(function (i) { return i.rawLine === rawLine; })[0];
    const current: string[] = (item && item.adrRefs ? item.adrRefs.join(' ').match(/ADR-\d{4}/g) : null) || [];
    const value = function (cls: string): string { return ((panel.querySelector(cls) as HTMLInputElement | HTMLSelectElement).value || '').trim(); };
    switch (act.getAttribute('data-menu')) {
      case 'attach': {
        const id = value('.menu-attach');
        if (id) { post('setItemDecisions', { rawLine: rawLine, adrRefs: current.filter(function (c) { return c !== id; }).concat([id]) }); }
        break;
      }
      case 'create': {
        const title = value('.menu-new-title');
        if (title) { post('createDecision', { title: title, rawLine: rawLine }); }
        else { (panel.querySelector('.menu-new-title') as HTMLInputElement).focus(); }
        break;
      }
      case 'rework': {
        const from = value('.menu-rework-from');
        const to = value('.menu-rework-to');
        if (from && to && from !== to) { post('markRework', { rawLine: rawLine, fromId: from, toId: to, delta: value('.menu-rework-delta') || undefined }); }
        break;
      }
      case 'chat-attach': {
        post('sendToChat', {
          mode: 'attach',
          scope: 'item',
          filePath: data.filePath,
          itemId: item ? item.id : undefined,
          rawLine: rawLine,
          text: item ? item.text : rawLine,
          status: item ? item.status : undefined,
          evidence: item ? item.evidence : undefined,
          note: item ? item.note : undefined,
        });
        panel.remove();
        break;
      }
      case 'chat-comment': {
        post('sendToChat', {
          mode: 'comment',
          scope: 'item',
          filePath: data.filePath,
          itemId: item ? item.id : undefined,
          rawLine: rawLine,
          text: item ? item.text : rawLine,
          status: item ? item.status : undefined,
          evidence: item ? item.evidence : undefined,
          note: item ? item.note : undefined,
        });
        panel.remove();
        break;
      }
      case 'close':
        panel.remove();
        break;
    }
  });

  // Where to land after this render (set by the host or live agent activity)
  function focusInboxEntry(inboxKey: string, highlightLabel?: string): void {
    if (!inboxPanel) { return; }
    const entry = inboxEntries().filter(function (e) { return e.key === inboxKey; })[0];
    if (entry && (entry.linkedItemId || entry.discarded) && !inboxState.showHandled) {
      inboxState.showHandled = true;
      inboxEnv.selectedContextKeys = selectedContextSet();
      inboxPanel.innerHTML = renderInboxView(inboxEnv, inboxState);
      saveState();
    }
    showTab('inbox');
    const row = Array.from(inboxPanel.querySelectorAll<HTMLElement>('.inbox-entry')).filter(function (el) {
      return el.getAttribute('data-key') === inboxKey;
    })[0];
    if (!row) { return; }
    scrollElementIntoBodyView(row);
    applyLivePulse(row, highlightLabel);
  }

  function highlightDecisionTarget(decisionId: string, highlightLabel?: string): void {
    const panel = document.getElementById('tabDecisions');
    if (!panel) { return; }
    const detail = panel.querySelector<HTMLElement>('.decision-detail[data-id="' + CSS.escape(decisionId) + '"]') ||
      panel.querySelector<HTMLElement>('.decision-row[data-id="' + CSS.escape(decisionId) + '"]');
    if (!detail) { return; }
    scrollElementIntoBodyView(detail);
    applyLivePulse(detail, highlightLabel);
  }

  const focus = initData.focus;
  if (focus) {
    if (focus.graphNodeId) {
      openInMap(focus.graphNodeId);
    } else if (focus.decisionId) {
      openDecision(focus.decisionId);
      if (focus.highlightLabel) { highlightDecisionTarget(focus.decisionId, focus.highlightLabel); }
    } else if (focus.inboxKey) {
      focusInboxEntry(focus.inboxKey, focus.highlightLabel);
    } else if (focus.tab) {
      showTab(focus.tab);
    }
    if (focus.itemId) { focusItem(focus.itemId, focus.highlightLabel); }
  }
}

// ── Item menu ────────────────────────────────────────────────────────────────

function renderItemMenu(rawLine: string): string {
  const decisions = register().decisions;
  const active = decisions.filter(function (d) { return d.status === 'accepted' || d.status === 'proposed'; });
  const item = initData ? allItems(initData.data).filter(function (i) { return i.rawLine === rawLine; })[0] : undefined;
  const current: string[] = (item && item.adrRefs ? item.adrRefs.join(' ').match(/ADR-\d{4}/g) : null) || [];
  const options = function (list: Decision[]): string {
    return list.map(function (d) { return '<option value="' + esc(d.id) + '">' + esc(d.id + ' - ' + d.title) + '</option>'; }).join('');
  };
  let rows = '';
  if (isV2()) {
    rows +=
      '<div class="item-menu-row"><span class="item-menu-label">Link a decision</span>' +
      '<select class="menu-attach">' + options(active) + '</select>' +
      '<button class="btn-secondary" data-menu="attach"' + (active.length ? '' : ' disabled') + '>Link</button></div>' +
      '<div class="item-menu-row"><span class="item-menu-label">New decision for this item</span>' +
      '<input type="text" class="menu-new-title" placeholder="Decision title…">' +
      '<button class="btn-secondary" data-menu="create">Create</button></div>' +
      '<div class="item-menu-row"><span class="item-menu-label">Mark rework</span>' +
      '<select class="menu-rework-from">' + current.map(function (id) { return '<option value="' + esc(id) + '">' + esc(id) + '</option>'; }).join('') + '</select>' +
      '<span class="adr-arrow">→</span>' +
      '<select class="menu-rework-to">' + options(active.filter(function (d) { return current.indexOf(d.id) === -1; })) + '</select>' +
      '<input type="text" class="menu-rework-delta" placeholder="Oggi: … → Target: …">' +
      '<button class="btn-secondary" data-menu="rework"' + (current.length ? '' : ' disabled title="The item references no decision yet"') + '>Apply</button></div>';
  }
  if (isChatContextEnabled()) {
    rows +=
      '<div class="item-menu-row"><span class="item-menu-label">Antigravity Chat</span>' +
      '<button class="btn-secondary" data-menu="chat-attach" title="Attach this item as a context pill for your next chat message">+ Add to context</button>' +
      '<button class="btn-secondary" data-menu="chat-comment" title="Attach this item and write a specific note for your next message">Add @ note</button></div>';
  }
  return '<div class="item-menu-panel" data-raw="' + encodeURIComponent(rawLine) + '">' +
    rows +
    '<div class="item-menu-row item-menu-footer"><button class="btn-link" data-menu="close">Close</button></div>' +
    '</div>';
}

// ── Focus an item (from a decision, the inbox, or the host) ──────────────────

function scrollElementIntoBodyView(target: HTMLElement): void {
  requestAnimationFrame(function () {
    const topbar = document.querySelector('.topbar') as HTMLElement | null;
    const covered = topbar ? Math.max(0, topbar.getBoundingClientRect().bottom) : 0;
    const box = target.getBoundingClientRect();
    const room = window.innerHeight - covered;
    window.scrollBy({ top: box.top - covered - Math.max(0, (room - box.height) / 2) });
  });
}

function applyLivePulse(target: HTMLElement, highlightLabel?: string): void {
  if (!highlightLabel) { return; }
  target.classList.add('agent-live-highlight');
  target.setAttribute('data-agent-badge', highlightLabel);
  setTimeout(function () {
    target.classList.remove('agent-live-highlight');
    target.removeAttribute('data-agent-badge');
  }, 3800);
}

function focusItem(label: string, highlightLabel?: string): void {
  if (!label) { return; }
  const items = Array.from(document.querySelectorAll<HTMLElement>('#tabItems .item:not(.git-deleted)'));
  const lower = label.toLowerCase();
  const target = items.filter(function (el) {
    const id = el.getAttribute('data-id') || '';
    const text = el.getAttribute('data-text') || '';
    return id === label || text === label || (id && id.toLowerCase() === lower);
  })[0];
  if (!target) { return; }

  // Nothing may hide it: reset filters, open its module.
  activeFilter = 'all'; activeEvidence = 'all'; searchQuery = '';
  const search = document.getElementById('searchInput') as HTMLInputElement | null;
  if (search) { search.value = ''; }
  document.querySelectorAll('.filter-btn').forEach(function (b) {
    const isAct = b.getAttribute('data-filter') === 'all';
    b.classList.toggle('active', isAct);
    b.setAttribute('aria-pressed', String(isAct));
  });
  document.querySelectorAll('.evidence-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-evidence') === 'all'); });
  applyFilter();
  const card = target.closest('.module-card');
  if (card) { card.classList.remove('collapsed'); }

  const tabBtn = document.querySelector('.tab-btn[data-tab="items"]') as HTMLElement | null;
  if (tabBtn) { tabBtn.click(); }
  scrollElementIntoBodyView(target);
  target.classList.add('item-highlight');
  setTimeout(function () { target.classList.remove('item-highlight'); }, 2200);
  applyLivePulse(target, highlightLabel);
  saveState();
}

// ── Standalone decision page (ADR editor) ────────────────────────────────────

function renderDecisionPage(): void {
  const app = document.getElementById('app');
  if (!app) { return; }
  document.body.style.fontSize = initData.settings.fontSize + 'px';
  const decision = decisionById(initData.decisionId || '');
  if (!decision) {
    app.innerHTML = '<div class="empty-state"><h2>Not a decision file</h2><p>The file has no readable ADR frontmatter (<code>id</code>, <code>title</code>, <code>status</code>…).</p></div>';
    return;
  }
  const env: DecisionViewEnv = {
    register: register(),
    items: allItems(initData.data),
    schemaV2: initData.data.schemaVersion === 2,
    standalone: true,
    onFocusItem: function (label) { post('revealItem', { itemId: label }); },
    onOpenMap: function (nodeId) { post('revealMap', { graphNodeId: nodeId }); },
    onStateChange: function () { /* single decision: no list state */ },
  };
  app.innerHTML = '<div class="decision-page">' + renderDetail(decision, env) + '</div>';
  bindDecisionsView(app, env, Object.assign({}, DEFAULT_DECISION_STATE), renderDecisionPage);
}


// ── Host message listener (Validation Report in VS Code / IDE extension) ─────

interface HostValidationFinding {
  level: 'error' | 'warning';
  code: string;
  message: string;
  line?: number;
  suggestion?: string;
}

interface HostValidationReport {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  findings: HostValidationFinding[];
}

function renderHostValidationBanner(report: HostValidationReport): void {
  const app = document.getElementById('app');
  if (!app) { return; }
  let banner = document.getElementById('oitValidationBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'oitValidationBanner';
    const topbar = app.querySelector('.topbar');
    if (topbar && topbar.nextSibling) {
      app.insertBefore(banner, topbar.nextSibling);
    } else {
      app.prepend(banner);
    }
  }
  banner.hidden = false;

  const summary = report.ok && report.warningCount === 0
    ? 'Validation passed: 0 errors, 0 warnings.'
    : 'Validation: ' + report.errorCount + ' error(s), ' + report.warningCount + ' warning(s).';

  const backlogPath = initData && initData.data && initData.data.filePath;
  const listHtml = report.findings && report.findings.length > 0
    ? '<ul class="oit-val-list">' + report.findings.slice(0, 30).map(function (f) {
        const cls = f.level === 'error' ? 'oit-val-err' : 'oit-val-warn';
        const linePart = f.line
          ? (backlogPath
              ? '<a href="#" class="item-link oit-val-line-link" data-link-target="' + esc('file:///' + backlogPath.replace(/\\/g, '/').replace(/^\/+/, '') + '#L' + f.line) + '">L' + f.line + '</a>: '
              : 'L' + f.line + ': ')
          : '';
        const hint = f.suggestion ? ' (' + esc(f.suggestion) + ')' : '';
        return '<li class="' + cls + '"><strong>[' + esc(f.code) + ']</strong> ' + linePart + esc(f.message) + hint + '</li>';
      }).join('') + '</ul>'
    : '';

  banner.innerHTML =
    '<div class="oit-val-head">' +
    '<span>' + esc(summary) + '</span>' +
    '<button type="button" class="btn-secondary oit-val-dismiss" id="oitValDismissBtn">Dismiss</button>' +
    '</div>' +
    listHtml;

  const dismiss = document.getElementById('oitValDismissBtn');
  if (dismiss) {
    dismiss.addEventListener('click', function () { banner!.hidden = true; });
  }
  banner.querySelectorAll<HTMLElement>('.oit-val-line-link').forEach(function (link) {
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      const target = link.getAttribute('data-link-target');
      if (target) { vscode.postMessage({ command: 'openLink', target: target }); }
    });
  });
}

window.addEventListener('message', function (event) {
  const msg = event.data as { command?: string; report?: HostValidationReport } | undefined;
  if (msg && msg.command === 'validationReport' && msg.report) {
    renderHostValidationBanner(msg.report);
  }
});

// ── Window keydown listener (Undo/Redo + Escape close drawer) ────────────────

window.addEventListener('keydown', function (e) {
  const target = e.target as HTMLElement;
  const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  if (isInput) { return; }

  if (activeTab === 'map') {
    const mapEl = document.getElementById('tabMap');
    if (mapEl && handleGraphKeydown(mapEl, e)) {
      return;
    }
  }

  if (e.key === 'Escape' && activeTab === 'items') {
    const openPanels = document.querySelectorAll('.item-lineage-panel, .item-menu-panel');
    if (openPanels.length > 0) {
      e.preventDefault();
      openPanels.forEach(function (p) { p.remove(); });
      document.querySelectorAll('.btn-lineage.is-open').forEach(function (b) {
        b.classList.remove('is-open');
        b.setAttribute('aria-expanded', 'false');
      });
      return;
    }
  }

  const isUndo = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey;
  const isRedo = (e.ctrlKey || e.metaKey) && (
    (e.key.toLowerCase() === 'z' && e.shiftKey) ||
    e.key.toLowerCase() === 'y'
  );

  if (isUndo) {
    e.preventDefault();
    vscode.postMessage({ command: 'undo' });
  } else if (isRedo) {
    e.preventDefault();
    vscode.postMessage({ command: 'redo' });
  }
});

// ── Window mouseup listener to clean up draggable attributes ─────────────────

window.addEventListener('mouseup', function () {
  document.querySelectorAll('.item, .module-card, .subsection').forEach(function (el) {
    (el as HTMLElement).removeAttribute('draggable');
  });
});

// ── Window scroll listener to toggle sticky shadow/border ────────────────────

window.addEventListener('scroll', function () {
  const topbar = document.querySelector('.topbar');
  if (topbar) {
    if (window.scrollY > 0) {
      topbar.classList.add('is-sticky');
    } else {
      topbar.classList.remove('is-sticky');
    }
  }
});

// ── Demo mode (messages from extension host for automated GIF recording) ─────
// Handlers are only registered when demoMode is set in __INIT_DATA__ (which is
// only injected when DEMO_OUTPUT_DIR is set in the extension host process).
// This means zero demo code is active in production — no listener, no overhead.

/* c8 ignore next -- demo recording only */
if (initData?.demoMode) { installDemoMode(); }

// ── Bootstrap & Live Host Re-render ──────────────────────────────────────────

let dragDropInitialized = false;

function mountSnapshot(nextData: InitData | null | undefined): void {
  const previousScrollY = window.scrollY;
  initData = nextData as InitData;
  if (initData && initData.view === 'decision') {
    renderDecisionPage();
    return;
  }
  if (initData) {
    renderApp(initData.data, initData.settings, initData.historyState, initData.gitState);
    if (!initData.isFixedFile && !dragDropInitialized) {
      dragDropInitialized = true;
      initDragDrop();
    }
    if (!initData.focus) {
      window.scrollTo(0, previousScrollY);
    }
    return;
  }

  const dropZone = document.getElementById('dropZone');
  if (dropZone) {
    initDropZone(dropZone);
  }
  const useActiveBtn = document.getElementById('useActiveBtn');
  if (useActiveBtn) { useActiveBtn.addEventListener('click', function () { vscode.postMessage({ command: 'useActiveFile' }); }); }
  const pickFileBtn = document.getElementById('pickFileBtn');
  if (pickFileBtn) { pickFileBtn.addEventListener('click', function () { vscode.postMessage({ command: 'pickFile' }); }); }
  const skillStatusBtn = document.getElementById('skillStatusBtn');
  if (skillStatusBtn) { skillStatusBtn.addEventListener('click', function () { vscode.postMessage({ command: 'skillStatus' }); }); }
}

(window as unknown as { __OIT_RENDER__?: (next: InitData | null | undefined) => void }).__OIT_RENDER__ = mountSnapshot;

mountSnapshot(initData);

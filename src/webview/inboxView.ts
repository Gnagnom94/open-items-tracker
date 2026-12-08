// ── Inbox view ───────────────────────────────────────────────────────────────
// Action items from call minutes and diary entries that are not handled yet.
// Each one can be imported as a new item, linked to an existing item, or
// discarded (`→ —` in the source). All three write a back-reference into the
// source line, so an entry never comes back.

import type { InboxEntry, Module, OpenItem } from '../shared/types';
import { inboxNodeId } from '../shared/provenanceGraph';
import { esc, post, handleLinkClick } from './dom';
import { LINEAGE_ICON_SVG } from './lineageView';

export interface InboxViewState {
  kind: string;
  q: string;
  showHandled: boolean;
}

export const DEFAULT_INBOX_STATE: InboxViewState = { kind: 'all', q: '', showHandled: false };

export interface InboxViewEnv {
  entries: InboxEntry[];
  modules: Module[];
  allowContextSelect?: boolean;
  selectedContextKeys?: ReadonlySet<string>;
  onFocusItem(label: string): void;
  onOpenMap?(nodeId: string): void;
  onStateChange(state: InboxViewState): void;
}

function moduleItems(mod: Module): OpenItem[] {
  return mod.items.concat(mod.subSections.reduce(function (a: OpenItem[], s) { return a.concat(s.items); }, []));
}

/** Next free item id inside a module: RF-1.4 → RF-1.5, RF-7 → RF-8. Empty when the module has no ids. */
export function nextItemId(mod: Module): string {
  const ids = moduleItems(mod).map(function (i) { return i.id || ''; }).filter(Boolean);
  let prefix = '', max = 0;
  ids.forEach(function (id) {
    const dotted = id.match(/^(.*)\.(\d+)$/);
    const plain = id.match(/^(.*?)(\d+)$/);
    const m = dotted || plain;
    if (!m) { return; }
    const value = parseInt(m[2], 10);
    if (!prefix) { prefix = dotted ? m[1] + '.' : m[1]; }
    if ((dotted ? m[1] + '.' : m[1]) === prefix && value > max) { max = value; }
  });
  return prefix ? prefix + (max + 1) : '';
}

function isHandled(e: InboxEntry): boolean {
  return !!e.linkedItemId || e.discarded;
}

function matches(e: InboxEntry, state: InboxViewState): boolean {
  if (!state.showHandled && isHandled(e)) { return false; }
  if (state.kind !== 'all' && e.kind !== state.kind) { return false; }
  if (state.q) {
    const hay = (e.text + ' ' + (e.owner || '') + ' ' + e.sourceLabel).toLowerCase();
    if (hay.indexOf(state.q.toLowerCase()) === -1) { return false; }
  }
  return true;
}

function destinationSelect(modules: Module[]): string {
  return '<select class="inbox-destination">' + modules.filter(function (m) { return !m.isArchive; }).map(function (m) {
    const next = esc(nextItemId(m));
    const top = '<option value="' + encodeURIComponent(m.rawLine) + '" data-next-id="' + next + '">' + esc(m.title) + '</option>';
    if (!m.subSections.length) { return top; }
    return '<optgroup label="' + esc(m.title) + '">' +
      top.replace('>' + esc(m.title) + '<', '>' + esc(m.title) + ' (module)<') +
      m.subSections.map(function (s) {
        return '<option value="' + encodeURIComponent(s.rawLine) + '" data-next-id="' + next + '">↳ ' + esc(s.title) + '</option>';
      }).join('') +
      '</optgroup>';
  }).join('') + '</select>';
}

function linkSelect(modules: Module[]): string {
  const items = modules.reduce(function (a: OpenItem[], m) { return a.concat(moduleItems(m)); }, [])
    .filter(function (i) { return !!i.id && i.status !== 'archived'; });
  return '<select class="inbox-link-target"><option value="">Link to an existing item…</option>' +
    items.map(function (i) {
      const text = i.text.length > 70 ? i.text.slice(0, 67) + '…' : i.text;
      return '<option value="' + esc(i.id!) + '">' + esc(text) + '</option>';
    }).join('') + '</select>';
}

function renderEntry(e: InboxEntry, modules: Module[], env?: InboxViewEnv): string {
  const badges: string[] = [];
  badges.push('<span class="inbox-kind inbox-kind-' + e.kind + '">' + e.kind + '</span>');
  if (e.sourceDate) { badges.push('<span class="inbox-date">' + esc(e.sourceDate) + '</span>'); }
  if (e.owner) { badges.push('<span class="inbox-owner">' + esc(e.owner) + '</span>'); }
  if (e.priority) { badges.push('<span class="inbox-priority">' + esc(e.priority) + '</span>'); }
  if (e.due) { badges.push('<span class="inbox-due">due ' + esc(e.due) + '</span>'); }
  if (e.status) { badges.push('<span class="inbox-status">' + esc(e.status) + '</span>'); }
  if (e.linkedItemId) {
    badges.push('<a href="#" class="inbox-linked" data-act="focus-item" data-label="' + esc(e.linkedItemId) + '">→ ' + esc(e.linkedItemId) + '</a>');
  }
  if (e.discarded) { badges.push('<span class="inbox-discarded">discarded</span>'); }
  if (!isHandled(e) && e.similarItemId) {
    badges.push('<a href="#" class="inbox-similar" data-act="focus-item" data-label="' + esc(e.similarItemId) + '" title="Similar text: check before importing">≈ ' +
      esc(e.similarItemId) + ' (' + Math.round((e.similarity || 0) * 100) + '%)</a>');
  }
  const rightBtns: string[] = [];
  if (env && env.onOpenMap && !e.discarded) {
    rightBtns.push(
      '<button type="button" class="btn-lineage has-lineage" data-act="open-map" data-node-id="' + esc(inboxNodeId(e.key)) + '" aria-label="Inspect inbox provenance in 2D Map" title="Inspect provenance in 2D Map">' + LINEAGE_ICON_SVG + '</button>'
    );
  }
  if (env && env.allowContextSelect) {
    const ctxKey = 'inbox:' + e.key;
    const selCls = env.selectedContextKeys && env.selectedContextKeys.has(ctxKey) ? ' is-selected' : '';
    rightBtns.push(
      '<button type="button" class="btn-mention' + selCls + '" data-act="mention-inbox" data-ctx-key="' + esc(ctxKey) + '" title="Toggle @ mention in Antigravity chat">@</button>'
    );
  }
  if (rightBtns.length > 0) {
    badges.push('<span class="inbox-badge-actions">' + rightBtns.join('') + '</span>');
  }

  const actions = isHandled(e) ? '' :
    '<div class="inbox-actions">' +
    '<div class="inbox-action-row">' + destinationSelect(modules) +
    '<input type="text" class="inbox-id" placeholder="id" size="8">' +
    '<button class="btn-secondary" data-act="import">Import</button></div>' +
    '<div class="inbox-action-row">' +
    (e.similarItemId && /^[A-Z]/.test(e.similarItemId)
      ? '<button class="btn-secondary" data-act="link" data-target="' + esc(e.similarItemId) + '">Link to ' + esc(e.similarItemId) + '</button>'
      : '') +
    linkSelect(modules) +
    '<button class="btn-secondary" data-act="link-selected">Link</button>' +
    '<button class="btn-secondary btn-discard" data-act="discard" title="Not backlog work: writes → — in the source">Discard</button>' +
    '</div></div>';

  return '<div class="inbox-entry' + (isHandled(e) ? ' inbox-done' : '') + '" data-key="' + esc(e.key) + '">' +
    '<div class="inbox-badges">' + badges.join('') + '</div>' +
    '<div class="inbox-text">' + esc(e.text) + '</div>' +
    '<div class="inbox-source"><a href="#" class="item-link" data-link-target="' + esc(e.sourcePath + '#L' + e.line) + '">' +
    esc(e.sourceLabel) + ' · line ' + e.line + '</a></div>' +
    actions + '</div>';
}

function renderRows(env: InboxViewEnv, state: InboxViewState): string {
  const rows = env.entries.filter(function (e) { return matches(e, state); });
  if (!rows.length) {
    return '<div class="panel-empty">' + (env.entries.length ? 'Nothing left to handle with these filters.' :
      'No action items found in <code>docs/calls/</code> or <code>docs/diary/</code>.') + '</div>';
  }
  return rows.map(function (e) { return renderEntry(e, env.modules, env); }).join('');
}

export function renderInboxView(env: InboxViewEnv, state: InboxViewState): string {
  const pendingEntries = env.entries.filter(function (e) { return !isHandled(e); });
  const pending = pendingEntries.length;
  const handled = env.entries.length - pending;
  const scoped = state.showHandled ? env.entries : pendingEntries;
  const callsCount = scoped.filter(function (e) { return e.kind === 'call'; }).length;
  const diaryCount = scoped.filter(function (e) { return e.kind === 'diary'; }).length;

  let html = '<div class="tab-overview">';
  html += '<div class="panel-head"><div class="panel-head-text">' + pending + ' to handle · ' +
    handled + ' imported, linked or discarded</div></div>';

  if (env.entries.length > 0) {
    const kpiBtn = function (act: string, extraAttr: string, count: number, label: string, cls: string, countCls: string, active: boolean, title: string): string {
      return '<button type="button" class="stat ' + cls + (active ? ' active' : '') + '" data-act="' + act + '"' + extraAttr +
        ' aria-pressed="' + String(active) + '" title="' + esc(title) + '">' +
        '<span class="stat-count' + (countCls ? ' ' + countCls : '') + '">' + count + '</span>' +
        '<span class="stat-label">' + label + '</span>' +
        '</button>';
    };
    html += '<div class="stats stats-compact" role="group" aria-label="Filter inbox entries">';
    html += kpiBtn('quick-inbox-pending', '', pending, 'Pending', 'stat-total', '',
      state.kind === 'all' && !state.showHandled, 'Show pending action items');
    html += kpiBtn('quick-inbox-kind', ' data-kind="call" data-count-kind="call"', callsCount, 'Calls', 'stat-info', 'info-color',
      state.kind === 'call', 'Filter action items from calls');
    html += kpiBtn('quick-inbox-kind', ' data-kind="diary" data-count-kind="diary"', diaryCount, 'Diary', 'stat-future', 'future-color',
      state.kind === 'diary', 'Filter action items from diary');
    html += kpiBtn('quick-inbox-handled', '', handled, 'Handled', 'stat-done', 'done-color',
      state.showHandled, 'Toggle imported, linked and discarded entries');
    html += '</div>';
  }

  html += '<div class="decision-filters">';
  html += '<input type="text" class="search-input" data-act="filter-q" placeholder="Search action items…" value="' + esc(state.q) + '">';
  html += '<label class="inbox-toggle"><input type="checkbox" data-act="filter-handled"' + (state.showHandled ? ' checked' : '') + '> show handled</label>';
  html += '</div>';
  html += '</div>';
  html += '<div class="inbox-list" data-role="rows">' + renderRows(env, state) + '</div>';
  return html;
}

export function bindInboxView(root: HTMLElement, env: InboxViewEnv, state: InboxViewState): void {
  if (root.dataset.bound) { return; }
  root.dataset.bound = '1';

  const entryOf = function (el: HTMLElement): InboxEntry | undefined {
    const row = el.closest('.inbox-entry') as HTMLElement | null;
    const key = row ? row.getAttribute('data-key') : '';
    return env.entries.filter(function (e) { return e.key === key; })[0];
  };
  const syncFilterUi = function (): void {
    const scoped = state.showHandled ? env.entries : env.entries.filter(function (e) { return !isHandled(e); });
    const callCount = scoped.filter(function (e) { return e.kind === 'call'; }).length;
    const diaryCount = scoped.filter(function (e) { return e.kind === 'diary'; }).length;
    const callCountEl = root.querySelector('[data-count-kind="call"] .stat-count');
    if (callCountEl) { callCountEl.textContent = String(callCount); }
    const diaryCountEl = root.querySelector('[data-count-kind="diary"] .stat-count');
    if (diaryCountEl) { diaryCountEl.textContent = String(diaryCount); }

    const pendingBtn = root.querySelector<HTMLElement>('[data-act="quick-inbox-pending"]');
    if (pendingBtn) {
      const active = state.kind === 'all' && !state.showHandled;
      pendingBtn.classList.toggle('active', active);
      pendingBtn.setAttribute('aria-pressed', String(active));
    }
    root.querySelectorAll<HTMLElement>('[data-act="quick-inbox-kind"]').forEach(function (btn) {
      const active = btn.getAttribute('data-kind') === state.kind;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const handledBtn = root.querySelector<HTMLElement>('[data-act="quick-inbox-handled"]');
    if (handledBtn) {
      handledBtn.classList.toggle('active', state.showHandled);
      handledBtn.setAttribute('aria-pressed', String(state.showHandled));
    }
    const handledCheck = root.querySelector<HTMLInputElement>('[data-act="filter-handled"]');
    if (handledCheck) { handledCheck.checked = state.showHandled; }
  };
  const refreshRows = function (): void {
    const rows = root.querySelector('[data-role="rows"]');
    if (rows) { rows.innerHTML = renderRows(env, state); prefillIds(); }
    env.onStateChange(state);
  };
  const resolve = function (entry: InboxEntry, itemId?: string): void {
    post('resolveInboxEntry', { sourcePath: entry.sourcePath, rawLine: entry.rawLine, kind: entry.kind, itemId: itemId });
  };
  // The id field follows the destination until the user types in it.
  const prefillIds = function (): void {
    root.querySelectorAll<HTMLSelectElement>('.inbox-destination').forEach(function (select) {
      const idInput = select.closest('.inbox-entry')!.querySelector('.inbox-id') as HTMLInputElement;
      if (!idInput.dataset.touched) { idInput.value = select.options[select.selectedIndex].getAttribute('data-next-id') || ''; }
    });
  };
  prefillIds();

  root.addEventListener('click', function (e) {
    if (handleLinkClick(e)) { return; }
    const act = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!act) { return; }
    const entry = entryOf(act);
    switch (act.getAttribute('data-act')) {
      case 'quick-inbox-pending':
        state.kind = 'all';
        state.showHandled = false;
        syncFilterUi();
        refreshRows();
        break;
      case 'quick-inbox-kind': {
        const nextKind = act.getAttribute('data-kind') || 'all';
        state.kind = state.kind === nextKind ? 'all' : nextKind;
        syncFilterUi();
        refreshRows();
        break;
      }
      case 'quick-inbox-handled':
        state.showHandled = !state.showHandled;
        syncFilterUi();
        refreshRows();
        break;
      case 'open-map':
        e.stopPropagation();
        if (env.onOpenMap && entry) {
          env.onOpenMap(inboxNodeId(entry.key));
        }
        break;
      case 'mention-inbox':
        e.stopPropagation();
        if (entry) {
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
        break;
      case 'focus-item':
        e.preventDefault(); env.onFocusItem(act.getAttribute('data-label') || ''); break;
      case 'import': {
        if (!entry) { return; }
        const row = act.closest('.inbox-entry') as HTMLElement;
        const dest = row.querySelector('.inbox-destination') as HTMLSelectElement;
        const idInput = row.querySelector('.inbox-id') as HTMLInputElement;
        post('importInboxEntry', {
          parentRawLine: decodeURIComponent(dest.value),
          text: entry.text,
          itemId: idInput.value.trim(),
          sourcePath: entry.sourcePath,
          sourceLabel: entry.sourceLabel,
          rawLine: entry.rawLine,
          kind: entry.kind,
        });
        break;
      }
      case 'link':
        if (entry) { resolve(entry, act.getAttribute('data-target') || undefined); } break;
      case 'link-selected': {
        const select = (act.closest('.inbox-entry') as HTMLElement).querySelector('.inbox-link-target') as HTMLSelectElement;
        if (entry && select.value) { resolve(entry, select.value); } else { select.focus(); }
        break;
      }
      case 'discard':
        if (entry) { resolve(entry); } break;
    }
  });

  root.addEventListener('change', function (e) {
    const target = e.target as HTMLInputElement & HTMLSelectElement;
    if (target.classList.contains('inbox-destination')) { prefillIds(); return; }
    switch (target.getAttribute('data-act')) {
      case 'filter-kind': state.kind = target.value; syncFilterUi(); refreshRows(); break;
      case 'filter-handled': state.showHandled = target.checked; syncFilterUi(); refreshRows(); break;
    }
  });

  root.addEventListener('input', function (e) {
    const target = e.target as HTMLInputElement;
    if (target.classList.contains('inbox-id')) { target.dataset.touched = '1'; return; }
    if (target.getAttribute('data-act') === 'filter-q') { state.q = target.value; refreshRows(); }
  });
}

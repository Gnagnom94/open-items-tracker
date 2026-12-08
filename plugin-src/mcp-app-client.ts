// Unified MCP App client entrypoint for Open Items Tracker in Antigravity App.
// Pairs ContextTrayController (+ Aggiungi al contesto + comments) with app_stage_context
// and native app.updateModelContext(), never triggering premature agent turns.

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { ValidationReport } from '../src/antigravity/skillRulesValidator';
import type { StagedBundle, StagedPieceInput } from '../src/antigravity/stagedContextStore';
import type {
  AgentActivityEvent,
  SnapshotInitData,
  UiFocus,
  WorkspaceChoice,
} from '../src/shared/types';
import { ContextTrayController } from './contextTrayController';

declare const __PLUGIN_VERSION__: string;

interface ServerSnapshotPayload {
  ok?: boolean;
  error?: string;
  timedOut?: boolean;
  events?: AgentActivityEvent[];
  recentEvents?: AgentActivityEvent[];
  latestSeq?: number;
  epoch?: number;
  hasFile?: boolean;
  unchanged?: boolean;
  etag?: string;
  owningRoot?: string;
  backlogPath?: string;
  candidates?: Array<{ path: string; label: string }>;
  availableWorkspaces?: WorkspaceChoice[];
  snapshot?: SnapshotInitData;
  stagedBundle?: StagedBundle;
}

const toggleAuxPaneResultSchema = z.object({
  isError: z.boolean().optional(),
}).passthrough();

let activeWorkspaceRoot: string | undefined;
let activeBacklogPath: string | undefined;
let currentEtag: string | undefined;
let latestSeq = 0;
let latestEpoch: number | undefined;
let currentSnapshot: SnapshotInitData | null = null;
let availableWorkspaces: WorkspaceChoice[] = [];
let candidates: Array<{ path: string; label: string }> = [];
let webviewViewState: Record<string, unknown> = {};

let followAgent = true;
let historyEvents: AgentActivityEvent[] = [];
let historyOpen = false;
let latestBannerEvent: AgentActivityEvent | null = null;

let connected = false;
let initialLoaded = false;
let pendingLaunchFocus: UiFocus | undefined;
let deferredPayload: ServerSnapshotPayload | null = null;

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(text: string, isError = false): void {
  let toast = document.getElementById('oitToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'oitToast';
    document.body.appendChild(toast);
  }
  toast.style.background = isError ? 'var(--oit-danger, #d93025)' : 'var(--oit-primary, #1a73e8)';
  toast.style.color = isError ? '#ffffff' : 'var(--oit-primary-fg, #ffffff)';
  toast.textContent = text;
  toast.style.opacity = '1';
  setTimeout(() => {
    if (toast) {
      toast.style.opacity = '0';
    }
  }, 2600);
}

function isUserEditingInline(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active) {
    return false;
  }
  return (
    active.classList.contains('inline-edit-input') ||
    active.classList.contains('add-inline-input')
  );
}

function buildResourceUriForPiece(p: StagedPieceInput): string | undefined {
  const ws = encodeURIComponent(activeWorkspaceRoot || '');
  switch (p.kind) {
    case 'item':
      return `oit://item?workspace=${ws}&id=${encodeURIComponent(p.itemId || '')}&raw=${encodeURIComponent(p.rawLine || '')}`;
    case 'module':
      return `oit://module?workspace=${ws}&title=${encodeURIComponent(p.moduleTitle || '')}&raw=${encodeURIComponent(p.rawLine || '')}`;
    case 'subsection':
      return `oit://subsection?workspace=${ws}&module=${encodeURIComponent(p.moduleTitle || '')}&title=${encodeURIComponent(p.subSectionTitle || '')}&raw=${encodeURIComponent(p.rawLine || '')}`;
    case 'decision':
      return `oit://decision?workspace=${ws}&id=${encodeURIComponent(p.decisionId || '')}`;
    case 'decision-section':
      return `oit://decision-section?workspace=${ws}&id=${encodeURIComponent(p.decisionId || '')}&section=${encodeURIComponent(p.sectionKey || p.sectionHeading || '')}`;
    case 'inbox':
      return `oit://inbox?workspace=${ws}&key=${encodeURIComponent(p.entryKey || '')}`;
    default:
      return undefined;
  }
}

const app = new App(
  {
    name: 'Open Items Tracker',
    version: typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.7.0',
  },
  {}
);

async function syncNativeModelContext(pieces: StagedPieceInput[]): Promise<void> {
  if (!connected || !app.getHostCapabilities()?.updateModelContext) {
    return;
  }
  if (pieces.length === 0) {
    try {
      await app.updateModelContext({ content: [] });
    } catch {
      // Ignore clear errors
    }
    return;
  }
  const lines = [
    `Open Items context (workspace: \`${activeWorkspaceRoot || ''}\`, backlog: \`${activeBacklogPath || ''}\`):`,
    ...pieces.map(p => `- **${p.shortLabel}** (${p.kind})${p.comment ? ` - Comment: "${p.comment}"` : ''}`),
  ];
  const summaryBlock = { type: 'text' as const, text: lines.join('\n') };
  const linkBlocks = pieces
    .map(p => {
      const uri = buildResourceUriForPiece(p);
      return uri
        ? {
            type: 'resource_link' as const,
            uri,
            name: p.shortLabel,
            description: p.comment || `${p.kind} context`,
            mimeType: 'application/json',
          }
        : null;
    })
    .filter((b): b is NonNullable<typeof b> => b !== null);

  try {
    await app.updateModelContext({ content: [summaryBlock, ...linkBlocks] });
  } catch {
    try {
      await app.updateModelContext({ content: [summaryBlock] });
    } catch {
      // Ignore
    }
  }
}

const trayController = new ContextTrayController({
  getWorkspaceInfo: () => ({
    workspaceRoot: activeWorkspaceRoot,
    backlogPath: activeBacklogPath,
  }),
  onSelectionKeysChanged: (allKeys) => {
    if (currentSnapshot) {
      currentSnapshot.selectedContextKeys = allKeys;
    }
  },
  onPersist: (state) => {
    if (!connected) {
      return;
    }
    void app.callServerTool({
      name: 'app_stage_context',
      arguments: {
        workspaceRoot: activeWorkspaceRoot,
        backlogPath: activeBacklogPath,
        pinned: state.pinned,
        entries: state.entries,
        draftEntries: state.draftEntries,
      },
    }).catch(() => {
      // Ignore
    });
    void syncNativeModelContext(trayController.getAllEffectivePieces());
  },
  showToast,
});

function ensureChromeElements(): {
  activityBar: HTMLElement;
  validationBanner: HTMLElement;
} {
  const appRoot = document.getElementById('app')!;

  let activityBar = document.getElementById('oitAgentActivityBar');
  if (!activityBar) {
    activityBar = document.createElement('div');
    activityBar.id = 'oitAgentActivityBar';
    activityBar.hidden = true;
    appRoot.parentElement!.insertBefore(activityBar, appRoot);
  }

  let validationBanner = document.getElementById('oitValidationBanner');
  if (!validationBanner) {
    validationBanner = document.createElement('div');
    validationBanner.id = 'oitValidationBanner';
    validationBanner.hidden = true;
    appRoot.parentElement!.insertBefore(validationBanner, appRoot);
  }

  trayController.ensureMounted();
  return { activityBar, validationBanner };
}

function applyHostThemeFromContext(): void {
  const ctx = app.getHostContext();
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
};

app.ontoolinput = ({ arguments: args }) => {
  if (!args || typeof args !== 'object') {
    return;
  }
  const a = args as Record<string, unknown>;
  if (typeof a.workspaceRoot === 'string' && a.workspaceRoot.trim()) {
    activeWorkspaceRoot = a.workspaceRoot.trim();
  }
  if (typeof a.backlogPath === 'string' && a.backlogPath.trim()) {
    activeBacklogPath = a.backlogPath.trim();
  }
};

app.ontoolresult = (result) => {
  const sc = (result.structuredContent ?? {}) as Record<string, unknown>;
  if (typeof sc.workspaceRoot === 'string' && sc.workspaceRoot.trim()) {
    activeWorkspaceRoot = sc.workspaceRoot.trim();
  }
  if (typeof sc.backlogPath === 'string' && sc.backlogPath.trim()) {
    activeBacklogPath = sc.backlogPath.trim();
  }
  const focus = sc.focus as UiFocus | undefined;
  if (!initialLoaded) {
    if (focus) {
      pendingLaunchFocus = focus;
    }
    return;
  }
  void refreshSnapshot(focus);
};

// ── Live Agent Activity Bar ──────────────────────────────────────────────────

function formatTimeShort(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) {
    return ts.slice(11, 19);
  }
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function renderActivityBar(): void {
  const { activityBar } = ensureChromeElements();
  if (!latestBannerEvent && historyEvents.length === 0) {
    activityBar.hidden = true;
    return;
  }
  activityBar.hidden = false;
  const ev = latestBannerEvent || historyEvents[historyEvents.length - 1];
  const dotCls = `oit-activity-dot phase-${ev.phase}`;
  const sumCls = `oit-activity-summary${ev.phase === 'rejected' ? ' is-rejected' : ''}`;

  const rowsHtml = historyEvents
    .slice()
    .reverse()
    .slice(0, 12)
    .map((h) =>
      `<div class="oit-activity-row phase-${escHtml(h.phase)}">` +
      `<span class="oit-activity-time">${escHtml(formatTimeShort(h.timestamp))}</span>` +
      `<span class="oit-activity-domain">${escHtml(h.domain)}</span>` +
      `<span class="oit-activity-row-msg">${escHtml(h.summary)}</span>` +
      `</div>`
    )
    .join('');

  activityBar.innerHTML =
    '<div class="oit-activity-main">' +
    `<span class="${dotCls}"></span>` +
    `<span class="oit-activity-domain">${escHtml(ev.domain)}</span>` +
    `<span class="${sumCls}" title="${escHtml(ev.summary)}">${escHtml(ev.summary)}</span>` +
    `<button class="oit-pill-btn${followAgent ? ' is-active' : ''}" data-act-bar="follow" title="Auto-switch tab and scroll to items touched by the agent">Follow</button>` +
    `<button class="oit-pill-btn${historyOpen ? ' is-active' : ''}" data-act-bar="history">Log (${historyEvents.length})</button>` +
    '</div>' +
    `<div class="oit-activity-drawer"${historyOpen ? '' : ' hidden'}>${rowsHtml}</div>`;

  if (!activityBar.dataset.bound) {
    activityBar.dataset.bound = '1';
    activityBar.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('[data-act-bar]') as HTMLElement | null;
      if (!btn) {
        return;
      }
      const kind = btn.getAttribute('data-act-bar');
      if (kind === 'follow') {
        followAgent = !followAgent;
        renderActivityBar();
      } else if (kind === 'history') {
        historyOpen = !historyOpen;
        renderActivityBar();
      }
    });
  }
}

function recordIncomingEvents(events: AgentActivityEvent[] | undefined): boolean {
  if (!events || events.length === 0) {
    return false;
  }
  let sawContextAttached = false;
  const seenSeqs = new Set(historyEvents.map((e) => e.seq));
  for (const ev of events) {
    if (!seenSeqs.has(ev.seq)) {
      historyEvents.push(ev);
      seenSeqs.add(ev.seq);
    }
    if (ev.tool === 'context_attached') {
      sawContextAttached = true;
    }
    latestBannerEvent = ev;
  }
  if (historyEvents.length > 30) {
    historyEvents = historyEvents.slice(historyEvents.length - 30);
  }
  renderActivityBar();
  return sawContextAttached;
}

// ── Snapshot Rendering ───────────────────────────────────────────────────────

function getRenderer(): ((next: SnapshotInitData | null | undefined) => void) | undefined {
  return (window as unknown as { __OIT_RENDER__?: (next: SnapshotInitData | null | undefined) => void }).__OIT_RENDER__;
}

function renderEmptyWorkspaceState(): void {
  const appEl = document.getElementById('app');
  if (!appEl) {
    return;
  }

  const wsOptions = availableWorkspaces.length > 0
    ? '<div style="margin-bottom:12px;">' +
      '<select id="emptyWorkspaceSelect" class="sort-select" style="max-width:100%;">' +
      availableWorkspaces.map((w) => {
        const sel = activeWorkspaceRoot === w.root ? ' selected' : '';
        return `<option value="${escHtml(w.root)}"${sel}>${escHtml(w.name)}${w.backlogPath ? ' (has open-items.md)' : ''}</option>`;
      }).join('') +
      '</select></div>'
    : '';

  const candidateButtons = candidates.length > 0
    ? '<div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:8px;">' +
      candidates.map((c) =>
        `<button class="btn btn-secondary empty-cand-btn" data-path="${escHtml(c.path)}">${escHtml(c.label)}</button>`
      ).join('') +
      '</div>'
    : '';

  appEl.innerHTML =
    '<div class="empty-state">' +
    '<h2>No open-items.md selected</h2>' +
    wsOptions +
    '<p>Select a workspace above, enter a path to an existing <code>open-items.md</code>, or run <code>/open-items-tracker scan</code> in chat.</p>' +
    '<div class="antigravity-file-Modal">' +
    '<input id="emptyCustomPathInput" class="search-input" type="text" placeholder="docs/open-items.md or absolute path...">' +
    '<button class="btn btn-secondary" id="emptyOpenPathBtn">Open</button>' +
    '</div>' +
    candidateButtons +
    '</div>';

  const wsSel = document.getElementById('emptyWorkspaceSelect') as HTMLSelectElement | null;
  if (wsSel) {
    wsSel.addEventListener('change', () => {
      void dispatchUiAction({ command: 'selectWorkspace', workspaceRoot: wsSel.value });
    });
  }

  const openPathBtn = document.getElementById('emptyOpenPathBtn');
  const pathInput = document.getElementById('emptyCustomPathInput') as HTMLInputElement | null;
  if (openPathBtn && pathInput) {
    const submit = (): void => {
      if (pathInput.value.trim()) {
        void dispatchUiAction({ command: 'selectFile', path: pathInput.value.trim() });
      }
    };
    openPathBtn.addEventListener('click', submit);
    pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        submit();
      }
    });
  }

  appEl.querySelectorAll<HTMLElement>('.empty-cand-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.getAttribute('data-path');
      if (p) {
        void dispatchUiAction({ command: 'selectFile', path: p });
      }
    });
  });
}

function applyServerPayload(payload: ServerSnapshotPayload, allowFocus = true): void {
  if (typeof payload.latestSeq === 'number') {
    latestSeq = Math.max(latestSeq, payload.latestSeq);
  }
  if (typeof payload.epoch === 'number') {
    latestEpoch = payload.epoch;
  }
  if (payload.owningRoot) {
    activeWorkspaceRoot = payload.owningRoot;
  }
  if (payload.backlogPath) {
    activeBacklogPath = payload.backlogPath;
  }
  if (payload.availableWorkspaces) {
    availableWorkspaces = payload.availableWorkspaces;
  }
  if (payload.candidates) {
    candidates = payload.candidates;
  }
  if (payload.recentEvents && historyEvents.length === 0) {
    recordIncomingEvents(payload.recentEvents);
  }
  const sawContextAttached = recordIncomingEvents(payload.events);
  trayController.syncFromServerBundle(payload.stagedBundle, sawContextAttached);
  if (sawContextAttached) {
    void syncNativeModelContext(trayController.getAllEffectivePieces());
  }

  if (payload.unchanged && currentSnapshot) {
    return;
  }

  if (isUserEditingInline()) {
    deferredPayload = payload;
    return;
  }

  currentEtag = payload.etag;

  if (!payload.hasFile || !payload.snapshot) {
    currentSnapshot = null;
    renderEmptyWorkspaceState();
    return;
  }

  const nextSnap: SnapshotInitData = {
    ...payload.snapshot,
    hostKind: 'antigravity',
    workspaces: availableWorkspaces,
    activeWorkspaceRoot,
    selectedContextKeys: trayController.getAllSelectedKeys(),
    focus: allowFocus ? payload.snapshot.focus : undefined,
  };
  currentSnapshot = nextSnap;

  const render = getRenderer();
  if (render) {
    render(nextSnap);
  }
  trayController.render();
}

document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (deferredPayload && !isUserEditingInline()) {
      const pending = deferredPayload;
      deferredPayload = null;
      applyServerPayload(pending, followAgent);
    }
  }, 60);
});

// ── RPC Helpers ──────────────────────────────────────────────────────────────

async function refreshSnapshot(focus?: UiFocus): Promise<void> {
  if (!connected) {
    return;
  }
  try {
    const res = await app.callServerTool({
      name: 'app_get_snapshot',
      arguments: {
        workspaceRoot: activeWorkspaceRoot,
        backlogPath: activeBacklogPath,
      },
    });
    const payload = (res.structuredContent ?? {}) as ServerSnapshotPayload;
    if (focus && payload.snapshot) {
      payload.snapshot.focus = focus;
    }
    applyServerPayload(payload, true);
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Failed to load backlog snapshot', true);
  }
}

async function dispatchUiAction(msg: Record<string, unknown>): Promise<void> {
  if (!connected) {
    return;
  }
  try {
    const res = await app.callServerTool({
      name: 'app_dispatch_action',
      arguments: {
        workspaceRoot: activeWorkspaceRoot,
        backlogPath: activeBacklogPath,
        msg,
      },
    });
    const payload = (res.structuredContent ?? {}) as ServerSnapshotPayload;
    if (payload.ok === false) {
      showToast(payload.error || 'Action rejected', true);
      return;
    }
    if (msg.command === 'selectWorkspace') {
      trayController.clearAll(true);
    }
    applyServerPayload(payload, true);
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Failed to execute action', true);
  }
}

async function openTargetInHost(rawTarget: string): Promise<void> {
  if (!rawTarget || !connected) {
    return;
  }
  if (/^https?:\/\//i.test(rawTarget)) {
    if (app.getHostCapabilities()?.openLinks) {
      await app.openLink({ url: rawTarget });
    }
    return;
  }

  try {
    const res = await app.callServerTool({
      name: 'app_resolve_link',
      arguments: {
        workspaceRoot: activeWorkspaceRoot,
        backlogPath: activeBacklogPath,
        target: rawTarget,
      },
    });
    const resolved = (res.structuredContent ?? {}) as { ok?: boolean; uri?: string; error?: string };
    if (!resolved.ok || !resolved.uri) {
      showToast(resolved.error || 'Cannot resolve file path', true);
      return;
    }
    const paneRes = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri: resolved.uri },
      },
      toggleAuxPaneResultSchema
    );
    if (paneRes.isError) {
      showToast('Side pane file viewer is unavailable in this view', true);
    }
  } catch {
    showToast('Unable to open file in host pane', true);
  }
}

async function runValidationCheck(): Promise<void> {
  if (!connected || !activeWorkspaceRoot) {
    return;
  }
  const { validationBanner } = ensureChromeElements();
  validationBanner.hidden = false;
  validationBanner.innerHTML = '<div class="oit-val-head"><span>Running Schema v2 &amp; ADR validation...</span></div>';

  try {
    const res = await app.callServerTool({
      name: 'validate_backlog',
      arguments: {
        workspaceRoot: activeWorkspaceRoot,
        backlogPath: activeBacklogPath,
      },
    });
    const firstText = res.content && res.content[0] && 'text' in res.content[0] ? String(res.content[0].text) : '{}';
    const report = JSON.parse(firstText) as ValidationReport;
    if (!report || typeof report.errorCount !== 'number') {
      throw new Error('Unexpected validation response.');
    }

    const stageReportBtn = (report.errorCount > 0 || report.warningCount > 0)
      ? '<button class="oit-pill-btn is-active" id="oitValStageBtn">+ Aggiungi report al contesto</button>'
      : '';

    const findingsHtml = report.findings && report.findings.length > 0
      ? '<ul class="oit-val-list">' +
        report.findings.slice(0, 20).map((f) => {
          const cls = f.level === 'error' ? 'oit-val-err' : 'oit-val-warn';
          const loc = f.line ? `line ${f.line}: ` : '';
          const hint = f.suggestion ? ` (${f.suggestion})` : '';
          return `<li class="${cls}"><strong>[${escHtml(f.code)}]</strong> ${escHtml(loc + f.message + hint)}</li>`;
        }).join('') +
        '</ul>'
      : '';

    const summaryText = report.ok && report.warningCount === 0
      ? 'Validation passed: 0 errors, 0 warnings.'
      : `Validation: ${report.errorCount} error(s), ${report.warningCount} warning(s).`;

    validationBanner.innerHTML =
      '<div class="oit-val-head">' +
      `<span>${escHtml(summaryText)}</span>` +
      '<span style="display:flex;gap:6px;">' +
      stageReportBtn +
      '<button class="oit-pill-btn" id="oitValCloseBtn">Dismiss</button>' +
      '</span></div>' +
      findingsHtml;

    document.getElementById('oitValCloseBtn')?.addEventListener('click', () => {
      validationBanner.hidden = true;
    });

    document.getElementById('oitValStageBtn')?.addEventListener('click', () => {
      const mdLines = report.findings.slice(0, 25).map(
        f => `[${f.level.toUpperCase()} ${f.code}]${f.line ? ` L${f.line}` : ''}: ${f.message}${f.suggestion ? ` (${f.suggestion})` : ''}`
      );
      trayController.queueDirectPiece({
        key: 'validation:report',
        kind: 'validation',
        shortLabel: `Check (${report.errorCount}E/${report.warningCount}W)`,
        customMarkdown: `${summaryText}\n    ${mdLines.join('\n    ')}`,
      });
      validationBanner.hidden = true;
    });
  } catch (err) {
    validationBanner.innerHTML =
      '<div class="oit-val-head">' +
      `<span class="oit-val-err">Validation failed: ${escHtml(err instanceof Error ? err.message : String(err))}</span>` +
      '<button class="oit-pill-btn" id="oitValCloseErrBtn">Dismiss</button>' +
      '</div>';
    document.getElementById('oitValCloseErrBtn')?.addEventListener('click', () => {
      validationBanner.hidden = true;
    });
  }
}

function promptPathModal(): void {
  const existing = document.getElementById('oitPathPickerBar');
  if (existing) {
    existing.remove();
    return;
  }
  const topbar = document.querySelector('.topbar') || document.getElementById('app');
  if (!topbar) {
    return;
  }
  const bar = document.createElement('div');
  bar.id = 'oitPathPickerBar';
  bar.className = 'antigravity-file-Modal';
  bar.style.padding = '8px 0';
  bar.innerHTML =
    '<input type="text" class="search-input" placeholder="Relative or absolute path to open-items.md...">' +
    '<button class="btn btn-secondary">Load</button>';
  topbar.appendChild(bar);
  const input = bar.querySelector('input')!;
  const btn = bar.querySelector('button')!;
  input.focus();
  const submit = (): void => {
    const val = input.value.trim();
    bar.remove();
    if (val) {
      void dispatchUiAction({ command: 'selectFile', path: val });
    }
  };
  btn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      submit();
    } else if (e.key === 'Escape') {
      bar.remove();
    }
  });
}

async function startLiveEventLoop(): Promise<void> {
  while (connected) {
    try {
      const res = await app.callServerTool({
        name: 'app_wait_events',
        arguments: {
          workspaceRoot: activeWorkspaceRoot,
          backlogPath: activeBacklogPath,
          etag: currentEtag,
          sinceSeq: latestSeq,
          sinceEpoch: latestEpoch,
          timeoutMs: 8000,
        },
      });
      if (res.isError) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      const payload = (res.structuredContent ?? {}) as ServerSnapshotPayload;
      applyServerPayload(payload, followAgent);
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

(globalThis as unknown as {
  __OIT_BRIDGE__: {
    postMessage(raw: unknown): void;
    getState(): Record<string, unknown> | undefined;
    setState(next: Record<string, unknown>): void;
  };
}).__OIT_BRIDGE__ = {
  postMessage(raw: unknown): void {
    const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const cmd = String(msg.command || '');

    if (cmd === 'toggleContextSelection') {
      trayController.togglePieceFromUi(msg);
      return;
    }

    if (cmd === 'sendToChat') {
      if (msg.scope === 'item') {
        const rawLine = String(msg.rawLine || msg.text || '');
        const itemId = msg.itemId ? String(msg.itemId) : undefined;
        trayController.togglePieceFromUi(
          {
            kind: 'item',
            key: 'item:' + (itemId || rawLine),
            itemId,
            rawLine,
            text: String(msg.text || rawLine),
          },
          msg.mode === 'comment' ? { focusComment: true } : { immediateQueue: true }
        );
        return;
      }
      if (msg.scope === 'summary') {
        const stats = (msg.stats || {}) as Record<string, unknown>;
        const summaryText = `${stats.completed ?? stats.done ?? 0}/${stats.counted ?? stats.total ?? 0} implemented (${stats.pct ?? 0}%), ${stats.open ?? 0} open, ${stats.rework ?? 0} rework.`;
        trayController.queueDirectPiece({
          key: 'summary:backlog',
          kind: 'summary',
          shortLabel: 'Backlog Summary',
          customMarkdown: summaryText,
        });
        return;
      }
    }

    if (cmd === 'runValidateBacklog') {
      void runValidationCheck();
      return;
    }

    if (cmd === 'openFile') {
      if (activeBacklogPath) {
        void openTargetInHost(activeBacklogPath);
      }
      return;
    }

    if (cmd === 'openLink') {
      void openTargetInHost(String(msg.target || ''));
      return;
    }

    if (cmd === 'openDecisionFile') {
      void openTargetInHost(String(msg.filePath || ''));
      return;
    }

    if (cmd === 'pickFile') {
      promptPathModal();
      return;
    }

    void dispatchUiAction(msg);
  },

  getState(): Record<string, unknown> | undefined {
    return webviewViewState;
  },

  setState(next: Record<string, unknown>): void {
    webviewViewState = { ...webviewViewState, ...next };
  },
};

async function bootstrapMcpApp(): Promise<void> {
  ensureChromeElements();
  try {
    await app.connect();
    connected = true;
    applyHostThemeFromContext();
    await refreshSnapshot(pendingLaunchFocus);
    initialLoaded = true;
    void startLiveEventLoop();
  } catch (err) {
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.innerHTML =
        '<div class="empty-state"><h2>Open Items Tracker</h2>' +
        `<p>Unable to connect to Antigravity MCP host: ${escHtml(err instanceof Error ? err.message : String(err))}</p></div>`;
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    void bootstrapMcpApp();
  });
} else {
  void bootstrapMcpApp();
}

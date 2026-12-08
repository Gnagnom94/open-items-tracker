// Unified MCP App client entrypoint for Open Items Tracker in Google Antigravity.
// Serves both the right Side Pane (aux_pane, with 1-click native @ context pills and auto workspace sync)
// and the left Sidebar full-page dashboard (global, clean multi-project view without chat-only controls).

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { ValidationReport } from '../src/antigravity/skillRulesValidator';
import type { StagedBundle, StagedEntry, StagedPieceInput } from '../src/antigravity/stagedContextStore';
import type {
  AgentActivityEvent,
  SnapshotInitData,
  UiFocus,
  WorkspaceChoice,
} from '../src/shared/types';
import { ContextTrayController, kindBadgeLabel } from './contextTrayController';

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

const INTERNAL_HOOK_TOOLS = new Set(['workspace_synced', 'turn_started', 'context_attached']);
const BANNER_AUTO_HIDE_DONE_MS = 15_000;
const BANNER_AUTO_HIDE_REJECTED_MS = 60_000;

let activeWorkspaceRoot: string | undefined;
let activeBacklogPath: string | undefined;
let currentEtag: string | undefined;
let latestSeq = 0;
let latestEpoch: number | undefined;
let currentSnapshot: SnapshotInitData | null = null;
let availableWorkspaces: WorkspaceChoice[] = [];
let candidates: Array<{ path: string; label: string }> = [];
let webviewViewState: Record<string, unknown> = {};

let canAttachChatContext = false;
let surfaceKind: 'aux' | 'global' = 'global';
let followAgent = true;
let historyEvents: AgentActivityEvent[] = [];
let historyOpen = false;
let bannerAutoHideTimer: ReturnType<typeof setTimeout> | null = null;

let connected = false;
let initialLoaded = false;
let pendingLaunchFocus: UiFocus | undefined;
let deferredPayload: ServerSnapshotPayload | null = null;
let persistSeq = 0;

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normWsKey(root: string | undefined): string {
  return (root || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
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

function formatPillHeader(p: StagedPieceInput): string {
  const badge = kindBadgeLabel(p.kind);
  const label = (p.title || p.shortLabel || '').trim();
  const noteSuffix = p.comment && p.comment.trim()
    ? ` · "${p.comment.trim()}"`
    : '';
  const full = `[${badge}] ${label}${noteSuffix}`;
  return full.length > 96 ? full.slice(0, 95).trimEnd() + '…' : full;
}

const app = new App(
  {
    name: 'Open Items Tracker',
    version: typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.7.0',
  },
  {}
);

async function syncNativeModelContext(
  pieces: StagedPieceInput[],
  resolvedEntries?: readonly StagedEntry[]
): Promise<void> {
  if (!connected || !canAttachChatContext) {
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

  const resolvedMap = new Map<string, StagedEntry>();
  if (resolvedEntries) {
    for (const entry of resolvedEntries) {
      resolvedMap.set(entry.key, entry);
    }
  }

  // Send exactly one text block per selected entity so Antigravity renders 1 clean pill per @ click.
  // The top lines form a clean plain-text hover preview card; full machine data sits below the divider.
  const contentBlocks = pieces.map((p) => {
    const resolved = resolvedMap.get(p.key);
    if (resolved?.modelContextText) {
      return { type: 'text' as const, text: resolved.modelContextText };
    }
    const header = formatPillHeader(p);
    const projectName = activeWorkspaceRoot ? activeWorkspaceRoot.split(/[\\/]/).filter(Boolean).pop() || '' : '';
    const body = resolved?.resolvedMarkdown
      || `- [${kindBadgeLabel(p.kind)}] ${p.title || p.shortLabel}${p.comment ? ` ("${p.comment}")` : ''}`;
    const lines = [
      header,
      ...(p.detail ? [p.detail] : []),
      ...(projectName ? [`Progetto: ${projectName}`] : []),
      ...(p.comment ? [`Nota utente: "${p.comment}"`] : []),
      '',
      '',
      '---',
      'AGENT CONTEXT DATA (Open Items Tracker):',
      `workspaceRoot: ${activeWorkspaceRoot || ''}`,
      `backlogPath: ${activeBacklogPath || ''}`,
      `kind: ${p.kind}`,
      '',
      body,
    ];
    return { type: 'text' as const, text: lines.join('\n') };
  });

  try {
    await app.updateModelContext({ content: contentBlocks });
  } catch (err) {
    showToast(
      `Impossibile aggiornare la pill in chat: ${err instanceof Error ? err.message : String(err)}`,
      true
    );
  }
}

async function persistAndSyncContext(state: {
  pinned: boolean;
  entries: StagedPieceInput[];
  draftEntries: StagedPieceInput[];
}): Promise<void> {
  if (!connected || !canAttachChatContext) {
    return;
  }
  const token = ++persistSeq;
  let resolvedEntries: StagedEntry[] | undefined;

  try {
    const res = await app.callServerTool({
      name: 'app_stage_context',
      arguments: {
        workspaceRoot: activeWorkspaceRoot,
        backlogPath: activeBacklogPath,
        pinned: state.pinned,
        entries: state.entries,
        draftEntries: [],
      },
    });
    const sc = (res.structuredContent ?? {}) as { stagedBundle?: StagedBundle };
    resolvedEntries = sc.stagedBundle?.entries;
  } catch {
    // Fallback to client-side formatting if staging RPC fails transiently
  }

  if (token !== persistSeq) {
    return;
  }
  await syncNativeModelContext(state.entries, resolvedEntries);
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
    void persistAndSyncContext(state);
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

// ── Workspace-Scoped Live Agent Activity Bar ─────────────────────────────────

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

function getWorkspaceActivityEvents(): AgentActivityEvent[] {
  const activeKey = normWsKey(activeWorkspaceRoot);
  return historyEvents.filter((ev) => {
    if (INTERNAL_HOOK_TOOLS.has(ev.tool)) {
      return false;
    }
    if (!activeKey || !ev.workspaceRoot) {
      return true;
    }
    return normWsKey(ev.workspaceRoot) === activeKey;
  });
}

function isEventFresh(ev: AgentActivityEvent): boolean {
  if (ev.phase === 'start') {
    return true;
  }
  const tsMs = Date.parse(ev.timestamp);
  if (Number.isNaN(tsMs)) {
    return false;
  }
  const ageMs = Date.now() - tsMs;
  const maxAge = ev.phase === 'rejected' ? BANNER_AUTO_HIDE_REJECTED_MS : BANNER_AUTO_HIDE_DONE_MS;
  return ageMs >= -5_000 && ageMs < maxAge;
}

function scheduleBannerAutoHide(ev: AgentActivityEvent | undefined): void {
  if (bannerAutoHideTimer) {
    clearTimeout(bannerAutoHideTimer);
    bannerAutoHideTimer = null;
  }
  if (!ev || ev.phase === 'start' || historyOpen) {
    return;
  }
  const tsMs = Date.parse(ev.timestamp);
  if (Number.isNaN(tsMs)) {
    return;
  }
  const maxAge = ev.phase === 'rejected' ? BANNER_AUTO_HIDE_REJECTED_MS : BANNER_AUTO_HIDE_DONE_MS;
  const remaining = maxAge - (Date.now() - tsMs);
  if (remaining > 0) {
    bannerAutoHideTimer = setTimeout(() => {
      bannerAutoHideTimer = null;
      renderActivityBar();
    }, remaining + 50);
  }
}

function syncHeaderLogButton(workspaceEventsCount: number): void {
  const actions = document.querySelector('.header-actions');
  if (!actions) {
    return;
  }
  let btn = document.getElementById('oitHeaderLogBtn');
  if (workspaceEventsCount === 0) {
    btn?.remove();
    return;
  }
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'oitHeaderLogBtn';
    btn.className = 'btn-secondary oit-header-log-btn';
    btn.title = 'Mostra o nascondi il log attività agente di questo workspace';
    btn.addEventListener('click', () => {
      historyOpen = !historyOpen;
      renderActivityBar();
    });
    actions.appendChild(btn);
  }
  btn.textContent = `Log (${workspaceEventsCount})`;
  btn.classList.toggle('is-active', historyOpen);
}

function renderActivityBar(): void {
  const { activityBar } = ensureChromeElements();
  const wsEvents = getWorkspaceActivityEvents();
  syncHeaderLogButton(wsEvents.length);

  if (wsEvents.length === 0) {
    activityBar.hidden = true;
    return;
  }

  const latest = wsEvents[wsEvents.length - 1];
  const shouldShow = historyOpen || isEventFresh(latest);
  if (!shouldShow) {
    activityBar.hidden = true;
    return;
  }

  scheduleBannerAutoHide(latest);
  activityBar.hidden = false;
  const dotCls = `oit-activity-dot phase-${latest.phase}`;
  const sumCls = `oit-activity-summary${latest.phase === 'rejected' ? ' is-rejected' : ''}`;

  const rowsHtml = wsEvents
    .slice()
    .reverse()
    .slice(0, 15)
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
    `<span class="oit-activity-domain">${escHtml(latest.domain)}</span>` +
    `<span class="${sumCls}" title="${escHtml(latest.summary)}">${escHtml(latest.summary)}</span>` +
    `<button class="oit-pill-btn${followAgent ? ' is-active' : ''}" data-act-bar="follow" title="Auto-switch tab and scroll to items touched by the agent">Follow</button>` +
    `<button class="oit-pill-btn${historyOpen ? ' is-active' : ''}" data-act-bar="history">Log (${wsEvents.length})</button>` +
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

function recordIncomingEvents(events: AgentActivityEvent[] | undefined): {
  turnStarted: boolean;
  syncedWorkspaceRoot?: string;
} {
  let turnStarted = false;
  let syncedWorkspaceRoot: string | undefined;
  if (!events || events.length === 0) {
    return { turnStarted, syncedWorkspaceRoot };
  }

  const seenKeys = new Set(historyEvents.map((e) => `${e.seq}:${e.timestamp}`));
  for (const ev of events) {
    if (ev.tool === 'turn_started' || ev.tool === 'context_attached') {
      turnStarted = true;
      continue;
    }
    if (ev.tool === 'workspace_synced') {
      if (ev.workspaceRoot) {
        syncedWorkspaceRoot = ev.workspaceRoot;
      }
      continue;
    }
    const key = `${ev.seq}:${ev.timestamp}`;
    if (!seenKeys.has(key)) {
      historyEvents.push(ev);
      seenKeys.add(key);
    }
  }
  if (historyEvents.length > 60) {
    historyEvents = historyEvents.slice(historyEvents.length - 60);
  }
  renderActivityBar();
  return { turnStarted, syncedWorkspaceRoot };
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

function handlePostTurnCleanup(): void {
  if (!canAttachChatContext || trayController.isPinned()) {
    return;
  }
  if (trayController.getAllSelectedKeys().length === 0) {
    return;
  }
  trayController.clearAll(false);
  // Delay clearing the native host context briefly so the just-submitted turn keeps its pill intact
  setTimeout(() => {
    if (!trayController.isPinned() && trayController.getAllSelectedKeys().length === 0) {
      void syncNativeModelContext([]);
    }
  }, 180);
}

function applyServerPayload(payload: ServerSnapshotPayload, allowFocus = true): void {
  if (typeof payload.latestSeq === 'number') {
    latestSeq = Math.max(latestSeq, payload.latestSeq);
  }
  if (typeof payload.epoch === 'number') {
    latestEpoch = payload.epoch;
  }

  const prevWsKey = normWsKey(activeWorkspaceRoot);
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
  const incoming = recordIncomingEvents(payload.events);

  if (incoming.turnStarted) {
    handlePostTurnCleanup();
  }

  // Auto-follow active chat workspace in the right Side Pane (aux), never yanking the global full-page view
  if (
    surfaceKind === 'aux' &&
    incoming.syncedWorkspaceRoot &&
    normWsKey(incoming.syncedWorkspaceRoot) !== normWsKey(activeWorkspaceRoot)
  ) {
    activeWorkspaceRoot = incoming.syncedWorkspaceRoot;
    activeBacklogPath = undefined;
    currentEtag = undefined;
    if (!trayController.isPinned()) {
      trayController.clearAll(true);
    }
    void refreshSnapshot();
    return;
  }

  if (prevWsKey !== normWsKey(activeWorkspaceRoot)) {
    renderActivityBar();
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
    renderActivityBar();
    return;
  }

  const nextSnap: SnapshotInitData = {
    ...payload.snapshot,
    hostKind: 'antigravity',
    surfaceKind,
    chatContextEnabled: canAttachChatContext,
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
  renderActivityBar();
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
      activeBacklogPath = undefined;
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
      showToast('Apertura file laterale non disponibile nella vista globale', true);
    }
  } catch {
    showToast('Impossibile aprire il file nel pannello host', true);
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

    const stageReportBtn = canAttachChatContext && (report.errorCount > 0 || report.warningCount > 0)
      ? '<button class="oit-pill-btn is-active" id="oitValStageBtn">+ Allega report in chat</button>'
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
        title: `Validation Report (${report.errorCount}E/${report.warningCount}W)`,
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
      if (!canAttachChatContext) {
        return;
      }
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
          title: 'Backlog Summary',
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
    const caps = app.getHostCapabilities();
    canAttachChatContext = Boolean(caps?.updateModelContext);
    surfaceKind = canAttachChatContext ? 'aux' : 'global';
    document.body.dataset.surface = surfaceKind;
    trayController.setEnabled(canAttachChatContext);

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

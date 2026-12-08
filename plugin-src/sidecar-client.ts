// Antigravity Sidecar frontend bridge for Open Items Tracker (+ -> Extensions -> Open Items).
// Stages @ selections + Implementation-Plan-style comments passively via /api/context
// (injected on the user's next chat message by the PreInvocation hook, never triggering premature agent turns).

import type { ValidationReport } from '../src/antigravity/skillRulesValidator';
import type { StagedBundle } from '../src/antigravity/stagedContextStore';
import type {
  AgentActivityEvent,
  SnapshotInitData,
  WorkspaceChoice,
} from '../src/shared/types';
import { ContextTrayController } from './contextTrayController';

interface SidecarSnapshotPayload {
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
  backlogFileUri?: string;
  candidates?: Array<{ path: string; label: string }>;
  availableWorkspaces?: WorkspaceChoice[];
  snapshot?: SnapshotInitData;
  stagedBundle?: StagedBundle;
}

let hostWorkspaceUris: string[] = [];
let manualWorkspaceOverride: string | undefined;
let activeWorkspaceRoot: string | undefined;
let activeBacklogPath: string | undefined;
let activeBacklogFileUri: string | undefined;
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
let deferredPayload: SidecarSnapshotPayload | null = null;

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sidecarFetch(url: string, options: RequestInit = {}): Promise<globalThis.Response> {
  if (window.sidecar?.fetch) {
    return window.sidecar.fetch(url, options);
  }
  return fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
}

function effectiveWorkspaces(): string[] {
  if (manualWorkspaceOverride) {
    return [manualWorkspaceOverride];
  }
  if (hostWorkspaceUris.length > 0) {
    return hostWorkspaceUris;
  }
  return activeWorkspaceRoot ? [activeWorkspaceRoot] : [];
}

function syncHostTheme(): void {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
  document.documentElement.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const nums = (computed.match(/[\d.]+/g) || []).map(Number);
  if (nums.length < 3) {
    return;
  }
  const scale = computed.startsWith('color(') ? 1 : 255;
  const [r, g, b] = nums.slice(0, 3).map(v => v / scale);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const theme = lum < 0.5 ? 'dark' : 'light';
  if (document.documentElement.dataset.theme !== theme) {
    document.documentElement.dataset.theme = theme;
  }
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
    void sidecarFetch('/api/context', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: window.sidecar?.conversationId || undefined,
        workspaces: effectiveWorkspaces(),
        backlogPath: activeBacklogPath,
        pinned: state.pinned,
        entries: state.entries,
        draftEntries: state.draftEntries,
      }),
    }).catch(() => {
      // Ignore transient network errors
    });
  },
  onPromotedToContext: (promoted, _allQueued, isEdit) => {
    if (isEdit || !window.sidecar?.ui?.addArtifactComment) {
      return;
    }
    for (const p of promoted) {
      window.sidecar.ui.addArtifactComment({
        uri: activeBacklogFileUri || activeBacklogPath || 'open-items.md',
        selection: p.shortLabel,
        comment: p.comment || `Selected ${p.shortLabel} as Open Items context`,
        pageTitle: 'Open Items',
      });
    }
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
  const seenKeys = new Set(historyEvents.map(e => `${e.seq}:${e.timestamp}`));
  for (const ev of events) {
    const k = `${ev.seq}:${ev.timestamp}`;
    if (!seenKeys.has(k)) {
      historyEvents.push(ev);
      seenKeys.add(k);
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
      manualWorkspaceOverride = wsSel.value;
      activeBacklogPath = undefined;
      void dispatchSidecarAction({ command: 'selectWorkspace', workspaceRoot: wsSel.value });
    });
  }

  const openPathBtn = document.getElementById('emptyOpenPathBtn');
  const pathInput = document.getElementById('emptyCustomPathInput') as HTMLInputElement | null;
  if (openPathBtn && pathInput) {
    const submit = (): void => {
      if (pathInput.value.trim()) {
        void dispatchSidecarAction({ command: 'selectFile', path: pathInput.value.trim() });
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
        void dispatchSidecarAction({ command: 'selectFile', path: p });
      }
    });
  });
}

function applyPayload(payload: SidecarSnapshotPayload, allowFocus = true): void {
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
  if (payload.backlogFileUri) {
    activeBacklogFileUri = payload.backlogFileUri;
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
      applyPayload(pending, followAgent);
    }
  }, 60);
});

// ── Sidecar HTTP API Calls ───────────────────────────────────────────────────

async function fetchInitialSnapshot(): Promise<void> {
  try {
    const res = await sidecarFetch('/api/snapshot', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: window.sidecar?.conversationId || undefined,
        workspaces: effectiveWorkspaces(),
        backlogPath: activeBacklogPath,
      }),
    });
    const payload = (await res.json()) as SidecarSnapshotPayload;
    applyPayload(payload, true);
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Failed to load backlog', true);
  }
}

async function dispatchSidecarAction(msg: Record<string, unknown>): Promise<void> {
  try {
    if (msg.command === 'selectWorkspace' && typeof msg.workspaceRoot === 'string') {
      manualWorkspaceOverride = msg.workspaceRoot;
      activeBacklogPath = undefined;
      trayController.clearAll(true);
    }
    const res = await sidecarFetch('/api/action', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: window.sidecar?.conversationId || undefined,
        workspaces: effectiveWorkspaces(),
        backlogPath: activeBacklogPath,
        msg,
      }),
    });
    const payload = (await res.json()) as SidecarSnapshotPayload;
    if (payload.ok === false) {
      showToast(payload.error || 'Action failed', true);
      return;
    }
    applyPayload(payload, true);
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Failed to execute action', true);
  }
}

async function openTargetInAuxPane(rawTarget: string): Promise<void> {
  if (!rawTarget) {
    return;
  }
  if (/^https?:\/\//i.test(rawTarget)) {
    window.open(rawTarget, '_blank', 'noopener,noreferrer');
    return;
  }
  try {
    const res = await sidecarFetch('/api/resolve-link', {
      method: 'POST',
      body: JSON.stringify({
        workspaces: effectiveWorkspaces(),
        backlogPath: activeBacklogPath,
        target: rawTarget,
      }),
    });
    const resolved = (await res.json()) as { ok?: boolean; uri?: string; error?: string };
    if (!resolved.ok || !resolved.uri) {
      showToast(resolved.error || 'Cannot resolve file path', true);
      return;
    }
    if (window.sidecar?.ui?.toggleAuxPane) {
      window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: resolved.uri });
    }
  } catch {
    showToast('Unable to open file in Side Pane', true);
  }
}

async function runValidationCheck(): Promise<void> {
  const { validationBanner } = ensureChromeElements();
  validationBanner.hidden = false;
  validationBanner.innerHTML = '<div class="oit-val-head"><span>Running Schema v2 &amp; ADR validation...</span></div>';

  try {
    const res = await sidecarFetch('/api/validate', {
      method: 'POST',
      body: JSON.stringify({
        workspaces: effectiveWorkspaces(),
        backlogPath: activeBacklogPath,
      }),
    });
    const report = (await res.json()) as ValidationReport & { error?: string };
    if (typeof report.errorCount !== 'number') {
      throw new Error(report.error || 'Unexpected validation response.');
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
      void dispatchSidecarAction({ command: 'selectFile', path: val });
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

async function startSidecarEventLoop(): Promise<void> {
  for (;;) {
    try {
      const res = await sidecarFetch('/api/wait-events', {
        method: 'POST',
        body: JSON.stringify({
          conversationId: window.sidecar?.conversationId || undefined,
          workspaces: effectiveWorkspaces(),
          backlogPath: activeBacklogPath,
          etag: currentEtag,
          sinceSeq: latestSeq,
          sinceEpoch: latestEpoch,
          timeoutMs: 8000,
        }),
      });
      if (!res.ok) {
        await new Promise(r => setTimeout(r, 1500));
        continue;
      }
      const payload = (await res.json()) as SidecarSnapshotPayload;
      applyPayload(payload, followAgent);
    } catch {
      await new Promise(r => setTimeout(r, 1500));
    }
  }
}

// ── Install Global Bridge for webviewMain.ts ─────────────────────────────────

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
        void openTargetInAuxPane(activeBacklogPath);
      }
      return;
    }

    if (cmd === 'openLink') {
      void openTargetInAuxPane(String(msg.target || ''));
      return;
    }

    if (cmd === 'openDecisionFile') {
      void openTargetInAuxPane(String(msg.filePath || ''));
      return;
    }

    if (cmd === 'pickFile') {
      promptPathModal();
      return;
    }

    void dispatchSidecarAction(msg);
  },

  getState(): Record<string, unknown> | undefined {
    return webviewViewState;
  },

  setState(next: Record<string, unknown>): void {
    webviewViewState = { ...webviewViewState, ...next };
  },
};

async function bootstrapSidecarUi(): Promise<void> {
  syncHostTheme();
  new MutationObserver(() => syncHostTheme()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });
  ensureChromeElements();

  if (window.sidecar?.getWorkspaceUris) {
    try {
      hostWorkspaceUris = await window.sidecar.getWorkspaceUris();
    } catch {
      hostWorkspaceUris = [];
    }
    window.sidecar.onWorkspaceChange((nextUris) => {
      hostWorkspaceUris = nextUris;
      manualWorkspaceOverride = undefined;
      activeBacklogPath = undefined;
      void fetchInitialSnapshot();
    });
  }

  await fetchInitialSnapshot();
  void startSidecarEventLoop();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    void bootstrapSidecarUi();
  });
} else {
  void bootstrapSidecarUi();
}

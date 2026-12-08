// Shared Implementation-Plan-style @ Context & Comment Tray controller.
// Used by both sidecar-client.ts (+ -> Extensions -> Open Items) and mcp-app-client.ts.
// Never dispatches an autonomous agent turn: stages pieces + comments passively for the user's next chat message.

import type { StagedBundle, StagedContextKind, StagedPieceInput } from '../src/antigravity/stagedContextStore';

export interface ContextTrayCallbacks {
  getWorkspaceInfo(): { workspaceRoot?: string; backlogPath?: string };
  onPersist(state: {
    pinned: boolean;
    entries: StagedPieceInput[];
    draftEntries: StagedPieceInput[];
  }): void;
  onPromotedToContext?(promoted: StagedPieceInput[], allQueued: StagedPieceInput[], isEdit: boolean): void;
  onSelectionKeysChanged(allKeys: string[]): void;
  showToast(message: string, isError?: boolean): void;
}

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildStagedPieceFromUiMessage(msg: Record<string, unknown>): StagedPieceInput | null {
  const kind = String(msg.kind || '') as StagedContextKind;
  const key = String(msg.key || '');
  if (!key) {
    return null;
  }

  if (kind === 'item') {
    const itemId = msg.itemId ? String(msg.itemId) : undefined;
    const rawLine = msg.rawLine ? String(msg.rawLine) : undefined;
    const text = msg.text ? String(msg.text) : (rawLine || key);
    const shortLabel = itemId || (text.length > 26 ? text.slice(0, 24) + '..' : text);
    return { key, kind: 'item', shortLabel, itemId, rawLine };
  }

  if (kind === 'module') {
    const title = msg.title ? String(msg.title) : 'Module';
    const rawLine = msg.rawLine ? String(msg.rawLine) : undefined;
    const shortTitle = title.length > 26 ? title.slice(0, 24) + '..' : title;
    return {
      key,
      kind: 'module',
      shortLabel: `Mod: ${shortTitle}`,
      moduleTitle: title,
      rawLine,
    };
  }

  if (kind === 'subsection') {
    const moduleTitle = msg.moduleTitle ? String(msg.moduleTitle) : undefined;
    const subSectionTitle = msg.subSectionTitle ? String(msg.subSectionTitle) : 'Sub-section';
    const rawLine = msg.rawLine ? String(msg.rawLine) : undefined;
    const shortSub = subSectionTitle.length > 26 ? subSectionTitle.slice(0, 24) + '..' : subSectionTitle;
    return {
      key,
      kind: 'subsection',
      shortLabel: `Sub: ${shortSub}`,
      moduleTitle,
      subSectionTitle,
      rawLine,
    };
  }

  if (kind === 'decision') {
    const decisionId = String(msg.id || '');
    return {
      key,
      kind: 'decision',
      shortLabel: decisionId,
      decisionId,
    };
  }

  if (kind === 'decision-section') {
    const decisionId = String(msg.id || '');
    const sectionKey = msg.sectionKey ? String(msg.sectionKey) : undefined;
    const sectionHeading = msg.sectionHeading ? String(msg.sectionHeading) : (sectionKey || 'Section');
    return {
      key,
      kind: 'decision-section',
      shortLabel: `${decisionId} > ${sectionHeading}`,
      decisionId,
      sectionKey,
      sectionHeading,
    };
  }

  if (kind === 'inbox') {
    const entryKey = String(msg.entryKey || '');
    const text = msg.text ? String(msg.text) : '';
    const shortText = text.length > 22 ? text.slice(0, 20) + '..' : text;
    return {
      key,
      kind: 'inbox',
      shortLabel: `Inbox: ${shortText}`,
      entryKey,
    };
  }

  if (kind === 'summary' || kind === 'validation') {
    return {
      key,
      kind,
      shortLabel: String(msg.shortLabel || kind),
      customMarkdown: msg.customMarkdown ? String(msg.customMarkdown) : undefined,
    };
  }

  return null;
}

export class ContextTrayController {
  private readonly queuedEntries = new Map<string, StagedPieceInput>();
  private readonly draftEntries = new Map<string, StagedPieceInput>();
  private editingQueuedKey: string | null = null;
  private pinned = false;
  private trayEl: HTMLElement | null = null;

  constructor(private readonly callbacks: ContextTrayCallbacks) {}

  public ensureMounted(): HTMLElement {
    if (this.trayEl) {
      return this.trayEl;
    }
    let tray = document.getElementById('oitSelectionTray');
    if (!tray) {
      tray = document.createElement('div');
      tray.id = 'oitSelectionTray';
      tray.hidden = true;
      tray.innerHTML =
        '<div class="oit-tray-queued" id="oitTrayQueuedSection" hidden>' +
        '<div class="oit-tray-top">' +
        '<span class="oit-tray-status" id="oitTrayQueuedStatus"></span>' +
        '<div class="oit-tray-chips" id="oitTrayQueuedChips"></div>' +
        '<button class="oit-pill-btn" data-tray-act="pin" id="oitTrayPinBtn" title="Keep context attached across multiple chat messages">Pin</button>' +
        '<button class="oit-pill-btn" data-tray-act="copy" title="Copy context &amp; comments as Markdown">Copy</button>' +
        '<button class="oit-pill-btn" data-tray-act="clear-all" title="Clear all staged context">Clear</button>' +
        '</div>' +
        '</div>' +
        '<div class="oit-tray-draft" id="oitTrayDraftSection" hidden>' +
        '<div class="oit-tray-top">' +
        '<span class="oit-tray-status" id="oitTrayDraftLabel">Selezione @:</span>' +
        '<div class="oit-tray-chips" id="oitTrayDraftChips"></div>' +
        '<button class="oit-pill-btn" data-tray-act="cancel-draft" id="oitTrayCancelDraftBtn" title="Cancel current draft selection">Annulla</button>' +
        '</div>' +
        '<div class="oit-tray-bottom">' +
        '<input type="text" class="oit-tray-input" id="oitTrayCommentInput" placeholder="Aggiungi un commento opzionale (stile Implementation Plan)..." autocomplete="off">' +
        '<button class="oit-btn-add-context" data-tray-act="commit-context" id="oitTrayCommitBtn">+ Aggiungi al contesto</button>' +
        '</div>' +
        '</div>';
      document.body.appendChild(tray);
      this.bindEvents(tray);
    }
    this.trayEl = tray;
    return tray;
  }

  public getAllSelectedKeys(): string[] {
    const keys = new Set<string>();
    for (const k of this.queuedEntries.keys()) {
      keys.add(k);
    }
    for (const k of this.draftEntries.keys()) {
      keys.add(k);
    }
    return Array.from(keys);
  }

  public getAllEffectivePieces(): StagedPieceInput[] {
    const combined = new Map<string, StagedPieceInput>();
    for (const [k, v] of this.queuedEntries.entries()) {
      combined.set(k, v);
    }
    for (const [k, v] of this.draftEntries.entries()) {
      if (!combined.has(k)) {
        combined.set(k, v);
      }
    }
    return Array.from(combined.values());
  }

  public togglePieceFromUi(msg: Record<string, unknown>, options?: { immediateQueue?: boolean; focusComment?: boolean }): void {
    const piece = buildStagedPieceFromUiMessage(msg);
    if (!piece) {
      return;
    }

    if (options?.immediateQueue) {
      this.draftEntries.delete(piece.key);
      this.queuedEntries.set(piece.key, piece);
      this.syncDomAndPersist();
      this.callbacks.onPromotedToContext?.([piece], Array.from(this.queuedEntries.values()), false);
      this.callbacks.showToast(`Aggiunto al contesto: ${piece.shortLabel}`);
      return;
    }

    if (options?.focusComment) {
      if (this.queuedEntries.has(piece.key)) {
        this.startEditingQueued(piece.key);
      } else {
        this.draftEntries.set(piece.key, piece);
        this.editingQueuedKey = null;
        this.syncDomAndPersist();
        this.focusCommentInput();
      }
      return;
    }

    if (this.draftEntries.has(piece.key)) {
      this.draftEntries.delete(piece.key);
    } else if (this.queuedEntries.has(piece.key)) {
      this.queuedEntries.delete(piece.key);
      if (this.editingQueuedKey === piece.key) {
        this.editingQueuedKey = null;
      }
    } else {
      this.draftEntries.set(piece.key, piece);
      this.editingQueuedKey = null;
    }

    this.syncDomAndPersist();
  }

  public queueDirectPiece(piece: StagedPieceInput): void {
    this.draftEntries.delete(piece.key);
    this.queuedEntries.set(piece.key, piece);
    this.syncDomAndPersist();
    this.callbacks.onPromotedToContext?.([piece], Array.from(this.queuedEntries.values()), false);
    this.callbacks.showToast(`Aggiunto al contesto: ${piece.shortLabel}`);
  }

  public clearAll(notifyPersist = true): void {
    this.queuedEntries.clear();
    this.draftEntries.clear();
    this.editingQueuedKey = null;
    const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
    if (inputEl) {
      inputEl.value = '';
    }
    this.updateDomSelectionClasses();
    this.render();
    if (notifyPersist) {
      this.persist();
    }
  }

  public syncFromServerBundle(bundle: StagedBundle | undefined, contextAttachedEventSeen: boolean): void {
    if (contextAttachedEventSeen && (!bundle || (bundle.entries.length === 0 && bundle.draftEntries.length === 0))) {
      this.clearAll(false);
      return;
    }
    // Initial hydration when opening the panel if staged context already exists on disk
    if (this.queuedEntries.size === 0 && this.draftEntries.size === 0 && bundle && (bundle.entries.length > 0 || bundle.draftEntries.length > 0)) {
      this.pinned = Boolean(bundle.pinned);
      for (const e of bundle.entries) {
        this.queuedEntries.set(e.key, e);
      }
      for (const d of bundle.draftEntries) {
        this.draftEntries.set(d.key, d);
      }
      this.updateDomSelectionClasses();
      this.render();
    }
  }

  public render(): void {
    const tray = this.ensureMounted();
    const hasQueued = this.queuedEntries.size > 0;
    const hasDraft = this.draftEntries.size > 0 || this.editingQueuedKey !== null;
    const visible = hasQueued || hasDraft;

    tray.hidden = !visible;
    document.body.classList.toggle('has-selection-tray', visible);
    if (!visible) {
      return;
    }

    const queuedSec = document.getElementById('oitTrayQueuedSection')!;
    const draftSec = document.getElementById('oitTrayDraftSection')!;
    queuedSec.hidden = !hasQueued;
    draftSec.hidden = !hasDraft;

    if (hasQueued) {
      const qStatus = document.getElementById('oitTrayQueuedStatus')!;
      qStatus.textContent = this.pinned
        ? `Contesto fissato (${this.queuedEntries.size}):`
        : `Pronti per la chat (${this.queuedEntries.size}):`;

      const pinBtn = document.getElementById('oitTrayPinBtn')!;
      pinBtn.classList.toggle('is-active', this.pinned);

      const qChips = document.getElementById('oitTrayQueuedChips')!;
      qChips.innerHTML = Array.from(this.queuedEntries.values()).map((entry) => {
        const cmt = entry.comment
          ? `<span class="oit-tray-chip-comment" title="${escHtml(entry.comment)}">"${escHtml(entry.comment)}"</span>`
          : '';
        return (
          `<span class="oit-tray-chip is-editable" data-edit-queued="${escHtml(entry.key)}" title="Click to add or edit comment">` +
          `<span>${escHtml(entry.shortLabel)}</span>` +
          cmt +
          `<button class="oit-tray-chip-rm" data-rm-queued="${escHtml(entry.key)}" title="Remove">×</button>` +
          `</span>`
        );
      }).join('');
    }

    if (hasDraft) {
      const draftLabel = document.getElementById('oitTrayDraftLabel')!;
      const draftChips = document.getElementById('oitTrayDraftChips')!;
      const commitBtn = document.getElementById('oitTrayCommitBtn')!;

      if (this.editingQueuedKey && this.queuedEntries.has(this.editingQueuedKey)) {
        const target = this.queuedEntries.get(this.editingQueuedKey)!;
        draftLabel.textContent = 'Modifica commento:';
        draftChips.innerHTML =
          `<span class="oit-tray-chip"><span>${escHtml(target.shortLabel)}</span></span>`;
        commitBtn.textContent = 'Salva commento';
      } else {
        draftLabel.textContent = `Selezione (${this.draftEntries.size}):`;
        draftChips.innerHTML = Array.from(this.draftEntries.values()).map((d) =>
          `<span class="oit-tray-chip">` +
          `<span>${escHtml(d.shortLabel)}</span>` +
          `<button class="oit-tray-chip-rm" data-rm-draft="${escHtml(d.key)}" title="Remove">×</button>` +
          `</span>`
        ).join('');
        commitBtn.textContent = '+ Aggiungi al contesto';
      }
    }
  }

  public buildMarkdownForCopy(): string {
    const info = this.callbacks.getWorkspaceInfo();
    const lines = [
      `Open Items context (workspace: \`${info.workspaceRoot || ''}\`, backlog: \`${info.backlogPath || ''}\`):`,
    ];
    for (const p of this.getAllEffectivePieces()) {
      lines.push(`- **${p.shortLabel}** (${p.kind})${p.comment ? `: "${p.comment}"` : ''}`);
    }
    return lines.join('\n');
  }

  private startEditingQueued(key: string): void {
    const entry = this.queuedEntries.get(key);
    if (!entry) {
      return;
    }
    this.editingQueuedKey = key;
    this.render();
    const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
    if (inputEl) {
      inputEl.value = entry.comment || '';
      inputEl.focus();
      inputEl.select();
    }
  }

  private focusCommentInput(): void {
    requestAnimationFrame(() => {
      const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
      inputEl?.focus();
    });
  }

  private commitDraftToQueued(): void {
    const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
    const comment = inputEl ? inputEl.value.trim() : '';

    if (this.editingQueuedKey && this.queuedEntries.has(this.editingQueuedKey)) {
      const existing = this.queuedEntries.get(this.editingQueuedKey)!;
      const updated: StagedPieceInput = { ...existing, comment: comment || undefined };
      this.queuedEntries.set(existing.key, updated);
      this.editingQueuedKey = null;
      if (inputEl) {
        inputEl.value = '';
      }
      this.syncDomAndPersist();
      this.callbacks.onPromotedToContext?.([updated], Array.from(this.queuedEntries.values()), true);
      this.callbacks.showToast(`Commento aggiornato su ${updated.shortLabel}`);
      return;
    }

    if (this.draftEntries.size === 0) {
      return;
    }

    const promoted: StagedPieceInput[] = [];
    for (const [k, d] of this.draftEntries.entries()) {
      const entry: StagedPieceInput = {
        ...d,
        comment: comment || d.comment || undefined,
      };
      this.queuedEntries.set(k, entry);
      promoted.push(entry);
    }
    this.draftEntries.clear();
    if (inputEl) {
      inputEl.value = '';
    }

    this.syncDomAndPersist();
    this.callbacks.onPromotedToContext?.(promoted, Array.from(this.queuedEntries.values()), false);
    this.callbacks.showToast(
      `Aggiunto al contesto (${this.queuedEntries.size} pronti per il prossimo messaggio)`
    );
  }

  private syncDomAndPersist(): void {
    this.updateDomSelectionClasses();
    this.render();
    this.persist();
  }

  private updateDomSelectionClasses(): void {
    const allKeys = this.getAllSelectedKeys();
    const set = new Set(allKeys);
    this.callbacks.onSelectionKeysChanged(allKeys);
    document.querySelectorAll<HTMLElement>('[data-ctx-key]').forEach((el) => {
      const k = el.getAttribute('data-ctx-key') || '';
      el.classList.toggle('is-selected', set.has(k));
    });
  }

  private persist(): void {
    this.callbacks.onPersist({
      pinned: this.pinned,
      entries: Array.from(this.queuedEntries.values()),
      draftEntries: Array.from(this.draftEntries.values()),
    });
  }

  private bindEvents(tray: HTMLElement): void {
    tray.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;

      const rmQueued = target.closest('[data-rm-queued]') as HTMLElement | null;
      if (rmQueued) {
        e.stopPropagation();
        const k = rmQueued.getAttribute('data-rm-queued') || '';
        this.queuedEntries.delete(k);
        if (this.editingQueuedKey === k) {
          this.editingQueuedKey = null;
        }
        this.syncDomAndPersist();
        return;
      }

      const rmDraft = target.closest('[data-rm-draft]') as HTMLElement | null;
      if (rmDraft) {
        e.stopPropagation();
        const k = rmDraft.getAttribute('data-rm-draft') || '';
        this.draftEntries.delete(k);
        this.syncDomAndPersist();
        return;
      }

      const editQueued = target.closest('[data-edit-queued]') as HTMLElement | null;
      if (editQueued) {
        const k = editQueued.getAttribute('data-edit-queued') || '';
        this.startEditingQueued(k);
        return;
      }

      const actBtn = target.closest('[data-tray-act]') as HTMLElement | null;
      if (!actBtn) {
        return;
      }
      const act = actBtn.getAttribute('data-tray-act');
      if (act === 'commit-context') {
        this.commitDraftToQueued();
      } else if (act === 'cancel-draft') {
        this.draftEntries.clear();
        this.editingQueuedKey = null;
        const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
        if (inputEl) {
          inputEl.value = '';
        }
        this.syncDomAndPersist();
      } else if (act === 'pin') {
        this.pinned = !this.pinned;
        this.syncDomAndPersist();
        this.callbacks.showToast(
          this.pinned ? 'Contesto fissato per piu messaggi' : 'Contesto in modalita singolo messaggio'
        );
      } else if (act === 'copy') {
        void navigator.clipboard.writeText(this.buildMarkdownForCopy()).then(
          () => this.callbacks.showToast('Contesto e commenti copiati negli appunti'),
          () => this.callbacks.showToast('Appunti non disponibili', true)
        );
      } else if (act === 'clear-all') {
        this.clearAll(true);
      }
    });

    tray.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement;
      if (target.id === 'oitTrayCommentInput') {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.commitDraftToQueued();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.draftEntries.clear();
          this.editingQueuedKey = null;
          (target as HTMLInputElement).value = '';
          this.syncDomAndPersist();
        }
      }
    });
  }
}

// Linear 1-click @ Context & Optional Note Tray controller for Open Items MCP App.
// Clicking @ on any item, module, sub-section, decision, ADR section, or inbox entry
// immediately updates the active native Antigravity chat pill via updateModelContext().
// Clicking a chip lets the user attach or edit an optional review note.

import type { StagedBundle, StagedContextKind, StagedPieceInput } from '../src/antigravity/stagedContextStore';

export interface ContextTrayCallbacks {
  getWorkspaceInfo(): { workspaceRoot?: string; backlogPath?: string };
  onPersist(state: {
    pinned: boolean;
    entries: StagedPieceInput[];
    draftEntries: StagedPieceInput[];
  }): void;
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

function truncateText(value: string, maxLen: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

export function kindBadgeLabel(kind: StagedContextKind): string {
  switch (kind) {
    case 'item':
      return 'Open Item';
    case 'module':
      return 'Modulo';
    case 'subsection':
      return 'Sezione';
    case 'decision':
      return 'Decisione';
    case 'decision-section':
      return 'Sezione ADR';
    case 'inbox':
      return 'Inbox';
    case 'summary':
      return 'Summary';
    case 'validation':
      return 'Validation';
  }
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
    const rawText = msg.text ? String(msg.text) : (rawLine || key);
    const title = truncateText(rawText, 72);
    const shortLabel = itemId || truncateText(rawText, 28);
    const detailParts: string[] = [];
    if (msg.status) { detailParts.push(String(msg.status)); }
    if (msg.evidence) { detailParts.push(String(msg.evidence)); }
    if (Array.isArray(msg.adrRefs) && msg.adrRefs.length > 0) {
      detailParts.push(msg.adrRefs.map(String).join(', '));
    }
    return {
      key,
      kind: 'item',
      shortLabel,
      title,
      detail: detailParts.length > 0 ? detailParts.join(' · ') : undefined,
      itemId,
      rawLine,
    };
  }

  if (kind === 'module') {
    const modTitle = msg.title ? String(msg.title) : 'Module';
    const rawLine = msg.rawLine ? String(msg.rawLine) : undefined;
    return {
      key,
      kind: 'module',
      shortLabel: truncateText(modTitle, 28),
      title: truncateText(modTitle, 72),
      detail: 'Backlog module',
      moduleTitle: modTitle,
      rawLine,
    };
  }

  if (kind === 'subsection') {
    const moduleTitle = msg.moduleTitle ? String(msg.moduleTitle) : undefined;
    const subSectionTitle = msg.subSectionTitle ? String(msg.subSectionTitle) : 'Sub-section';
    const rawLine = msg.rawLine ? String(msg.rawLine) : undefined;
    return {
      key,
      kind: 'subsection',
      shortLabel: truncateText(subSectionTitle, 28),
      title: moduleTitle ? `${moduleTitle} > ${subSectionTitle}` : subSectionTitle,
      detail: moduleTitle ? `Modulo: ${moduleTitle}` : 'Backlog sub-section',
      moduleTitle,
      subSectionTitle,
      rawLine,
    };
  }

  if (kind === 'decision') {
    const decisionId = String(msg.id || '');
    const decTitle = msg.title ? String(msg.title) : undefined;
    const decStatus = msg.status ? String(msg.status) : undefined;
    return {
      key,
      kind: 'decision',
      shortLabel: decisionId,
      title: decTitle ? `${decisionId}: ${truncateText(decTitle, 64)}` : decisionId,
      detail: decStatus ? `ADR ${decStatus}` : 'Architecture Decision Record',
      decisionId,
    };
  }

  if (kind === 'decision-section') {
    const decisionId = String(msg.id || '');
    const sectionKey = msg.sectionKey ? String(msg.sectionKey) : undefined;
    const sectionHeading = msg.sectionHeading ? String(msg.sectionHeading) : (sectionKey || 'Section');
    const decTitle = msg.title ? String(msg.title) : undefined;
    return {
      key,
      kind: 'decision-section',
      shortLabel: `${decisionId} §${sectionHeading}`,
      title: decTitle ? `${decisionId} (${truncateText(decTitle, 44)}) §${sectionHeading}` : `${decisionId} §${sectionHeading}`,
      detail: msg.status ? `ADR ${String(msg.status)}` : 'Sezione ADR',
      decisionId,
      sectionKey,
      sectionHeading,
    };
  }

  if (kind === 'inbox') {
    const entryKey = String(msg.entryKey || '');
    const text = msg.text ? String(msg.text) : '';
    const sourceLabel = msg.sourceLabel ? String(msg.sourceLabel) : undefined;
    const inboxKind = msg.inboxKind ? String(msg.inboxKind) : undefined;
    const detailParts: string[] = [];
    if (inboxKind) { detailParts.push(inboxKind); }
    if (sourceLabel) { detailParts.push(sourceLabel); }
    return {
      key,
      kind: 'inbox',
      shortLabel: truncateText(text || entryKey, 26),
      title: truncateText(text || entryKey, 72),
      detail: detailParts.length > 0 ? detailParts.join(' · ') : 'Inbox action item',
      entryKey,
    };
  }

  if (kind === 'summary' || kind === 'validation') {
    const shortLabel = String(msg.shortLabel || kind);
    return {
      key,
      kind,
      shortLabel,
      title: shortLabel,
      customMarkdown: msg.customMarkdown ? String(msg.customMarkdown) : undefined,
    };
  }

  return null;
}

export class ContextTrayController {
  private readonly queuedEntries = new Map<string, StagedPieceInput>();
  private editingKey: string | null = null;
  private pinned = false;
  private trayEl: HTMLElement | null = null;
  private enabled = true;

  constructor(private readonly callbacks: ContextTrayCallbacks) {}

  public setEnabled(next: boolean): void {
    this.enabled = next;
    if (!next) {
      this.clearAll(false);
    }
    this.render();
  }

  public isPinned(): boolean {
    return this.pinned;
  }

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
        '<span class="oit-tray-live-dot" title="Pill di contesto sincronizzata con la chat"></span>' +
        '<span class="oit-tray-status" id="oitTrayQueuedStatus"></span>' +
        '<div class="oit-tray-chips" id="oitTrayQueuedChips"></div>' +
        '<button class="oit-pill-btn" data-tray-act="pin" id="oitTrayPinBtn" title="Mantieni il contesto allegato per piu messaggi">Pin</button>' +
        '<button class="oit-pill-btn" data-tray-act="copy" title="Copia contesto e note come Markdown">Copy</button>' +
        '<button class="oit-pill-btn" data-tray-act="clear-all" title="Rimuovi tutto dal contesto chat">Clear</button>' +
        '</div>' +
        '</div>' +
        '<div class="oit-tray-draft" id="oitTrayNoteEditor" hidden>' +
        '<div class="oit-tray-bottom">' +
        '<input type="text" class="oit-tray-input" id="oitTrayCommentInput" placeholder="Nota opzionale per questo elemento (Invio per salvare)..." autocomplete="off">' +
        '<button class="oit-btn-add-context" data-tray-act="save-note" id="oitTraySaveNoteBtn">Salva nota</button>' +
        '<button class="oit-pill-btn" data-tray-act="close-note" title="Chiudi editor nota">Chiudi</button>' +
        '</div>' +
        '</div>';
      document.body.appendChild(tray);
      this.bindEvents(tray);
    }
    this.trayEl = tray;
    return tray;
  }

  public getAllSelectedKeys(): string[] {
    return Array.from(this.queuedEntries.keys());
  }

  public getAllEffectivePieces(): StagedPieceInput[] {
    return Array.from(this.queuedEntries.values());
  }

  public togglePieceFromUi(msg: Record<string, unknown>, options?: { immediateQueue?: boolean; focusComment?: boolean }): void {
    if (!this.enabled) {
      return;
    }
    const piece = buildStagedPieceFromUiMessage(msg);
    if (!piece) {
      return;
    }

    if (options?.focusComment) {
      if (!this.queuedEntries.has(piece.key)) {
        this.queuedEntries.set(piece.key, piece);
        this.syncDomAndPersist();
      }
      this.startEditingNote(piece.key);
      return;
    }

    if (options?.immediateQueue) {
      const existing = this.queuedEntries.get(piece.key);
      this.queuedEntries.set(piece.key, existing ? { ...piece, comment: existing.comment } : piece);
      this.syncDomAndPersist();
      this.callbacks.showToast(`Allegato in chat: [${kindBadgeLabel(piece.kind)}] ${piece.shortLabel}`);
      return;
    }

    // Linear 1-click toggle: immediately attaches or detaches from native chat pill
    if (this.queuedEntries.has(piece.key)) {
      this.queuedEntries.delete(piece.key);
      if (this.editingKey === piece.key) {
        this.editingKey = null;
      }
      this.syncDomAndPersist();
    } else {
      this.queuedEntries.set(piece.key, piece);
      this.syncDomAndPersist();
      this.callbacks.showToast(`In chat: [${kindBadgeLabel(piece.kind)}] ${piece.shortLabel}`);
    }
  }

  public queueDirectPiece(piece: StagedPieceInput): void {
    if (!this.enabled) {
      return;
    }
    this.queuedEntries.set(piece.key, piece);
    this.syncDomAndPersist();
    this.callbacks.showToast(`Allegato in chat: ${piece.shortLabel}`);
  }

  public clearAll(notifyPersist = true): void {
    this.queuedEntries.clear();
    this.editingKey = null;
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

  public syncFromServerBundle(bundle: StagedBundle | undefined, clearRequested: boolean): void {
    if (!this.enabled) {
      return;
    }
    if (clearRequested) {
      if (!this.pinned && this.queuedEntries.size > 0) {
        this.clearAll(false);
      }
      return;
    }
    if (this.queuedEntries.size === 0 && bundle && (bundle.entries.length > 0 || bundle.draftEntries.length > 0)) {
      this.pinned = Boolean(bundle.pinned);
      for (const e of bundle.entries) {
        this.queuedEntries.set(e.key, e);
      }
      for (const d of bundle.draftEntries) {
        if (!this.queuedEntries.has(d.key)) {
          this.queuedEntries.set(d.key, d);
        }
      }
      this.updateDomSelectionClasses();
      this.render();
    }
  }

  public render(): void {
    const tray = this.ensureMounted();
    const hasQueued = this.enabled && this.queuedEntries.size > 0;
    tray.hidden = !hasQueued;
    document.body.classList.toggle('has-selection-tray', hasQueued);
    if (!hasQueued) {
      return;
    }

    const queuedSec = document.getElementById('oitTrayQueuedSection')!;
    const noteEditor = document.getElementById('oitTrayNoteEditor')!;
    queuedSec.hidden = false;

    const qStatus = document.getElementById('oitTrayQueuedStatus')!;
    qStatus.textContent = this.pinned
      ? `Fissato (${this.queuedEntries.size}):`
      : `In chat (${this.queuedEntries.size}):`;

    const pinBtn = document.getElementById('oitTrayPinBtn')!;
    pinBtn.classList.toggle('is-active', this.pinned);

    const qChips = document.getElementById('oitTrayQueuedChips')!;
    qChips.innerHTML = Array.from(this.queuedEntries.values()).map((entry) => {
      const badge = kindBadgeLabel(entry.kind);
      const isEditing = this.editingKey === entry.key;
      const cmt = entry.comment
        ? `<span class="oit-tray-chip-comment" title="${escHtml(entry.comment)}">"${escHtml(entry.comment)}"</span>`
        : '';
      const tip = `${badge}: ${entry.title || entry.shortLabel} (clicca per aggiungere/modificare una nota)`;
      return (
        `<span class="oit-tray-chip is-editable${isEditing ? ' is-editing' : ''}" data-edit-queued="${escHtml(entry.key)}" title="${escHtml(tip)}">` +
        `<span class="oit-tray-chip-kind">${escHtml(badge)}</span>` +
        `<span>${escHtml(entry.shortLabel)}</span>` +
        cmt +
        `<button class="oit-tray-chip-rm" data-rm-queued="${escHtml(entry.key)}" title="Rimuovi dal contesto">×</button>` +
        `</span>`
      );
    }).join('');

    const editingEntry = this.editingKey ? this.queuedEntries.get(this.editingKey) : undefined;
    noteEditor.hidden = !editingEntry;
    if (editingEntry) {
      const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
      if (inputEl) {
        inputEl.placeholder = `Nota opzionale per ${kindBadgeLabel(editingEntry.kind)} ${editingEntry.shortLabel} (Invio per salvare)...`;
      }
    }
  }

  public buildMarkdownForCopy(): string {
    const info = this.callbacks.getWorkspaceInfo();
    const lines = [
      `Open Items context (workspace: \`${info.workspaceRoot || ''}\`, backlog: \`${info.backlogPath || ''}\`):`,
    ];
    for (const p of this.getAllEffectivePieces()) {
      lines.push(`- **[${kindBadgeLabel(p.kind)}] ${p.title || p.shortLabel}**${p.comment ? `: "${p.comment}"` : ''}`);
    }
    return lines.join('\n');
  }

  private startEditingNote(key: string): void {
    const entry = this.queuedEntries.get(key);
    if (!entry) {
      return;
    }
    this.editingKey = key;
    this.render();
    requestAnimationFrame(() => {
      const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
      if (inputEl) {
        inputEl.value = entry.comment || '';
        inputEl.focus();
        inputEl.select();
      }
    });
  }

  private saveActiveNote(): void {
    if (!this.editingKey || !this.queuedEntries.has(this.editingKey)) {
      return;
    }
    const inputEl = document.getElementById('oitTrayCommentInput') as HTMLInputElement | null;
    const comment = inputEl ? inputEl.value.trim() : '';
    const existing = this.queuedEntries.get(this.editingKey)!;
    const updated: StagedPieceInput = { ...existing, comment: comment || undefined };
    this.queuedEntries.set(existing.key, updated);
    this.editingKey = null;
    if (inputEl) {
      inputEl.value = '';
    }
    this.syncDomAndPersist();
    this.callbacks.showToast(
      comment ? `Nota salvata su ${updated.shortLabel}` : `Nota rimossa da ${updated.shortLabel}`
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
      draftEntries: [],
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
        if (this.editingKey === k) {
          this.editingKey = null;
        }
        this.syncDomAndPersist();
        return;
      }

      const editQueued = target.closest('[data-edit-queued]') as HTMLElement | null;
      if (editQueued) {
        const k = editQueued.getAttribute('data-edit-queued') || '';
        if (this.editingKey === k) {
          this.editingKey = null;
          this.render();
        } else {
          this.startEditingNote(k);
        }
        return;
      }

      const actBtn = target.closest('[data-tray-act]') as HTMLElement | null;
      if (!actBtn) {
        return;
      }
      const act = actBtn.getAttribute('data-tray-act');
      if (act === 'save-note') {
        this.saveActiveNote();
      } else if (act === 'close-note') {
        this.editingKey = null;
        this.render();
      } else if (act === 'pin') {
        this.pinned = !this.pinned;
        this.syncDomAndPersist();
        this.callbacks.showToast(
          this.pinned ? 'Contesto fissato per piu messaggi' : 'Contesto in modalita singolo messaggio'
        );
      } else if (act === 'copy') {
        void navigator.clipboard.writeText(this.buildMarkdownForCopy()).then(
          () => this.callbacks.showToast('Contesto copiato negli appunti'),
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
          this.saveActiveNote();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.editingKey = null;
          (target as HTMLInputElement).value = '';
          this.render();
        }
      }
    });
  }
}

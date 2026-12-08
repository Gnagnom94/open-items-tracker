// Persistent cross-process store for staged @ context selections and optional review notes.
// Shared across mcp/server.mjs and hooks/workspace-hook.mjs.

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { buildRegister } from '../decisions';
import { buildInbox } from '../inbox';
import { parseDocument } from '../parser';
import { fileUriToFsPath, normalizeFsPathKey } from './fsStore';
import { flattenDocumentItems, type TrackerSession } from './trackerSession';

export type StagedContextKind =
  | 'item'
  | 'module'
  | 'subsection'
  | 'decision'
  | 'decision-section'
  | 'inbox'
  | 'summary'
  | 'validation';

export interface StagedPieceInput {
  key: string;
  kind: StagedContextKind;
  shortLabel: string;
  title?: string;
  detail?: string;
  comment?: string;
  itemId?: string;
  rawLine?: string;
  moduleTitle?: string;
  subSectionTitle?: string;
  decisionId?: string;
  sectionKey?: string;
  sectionHeading?: string;
  entryKey?: string;
  customMarkdown?: string;
}

export interface StagedEntry extends StagedPieceInput {
  resolvedMarkdown: string;
  modelContextText?: string;
  stagedAt: string;
}

export interface StagedBundle {
  bundleKey: string;
  conversationId?: string;
  workspaceRoot?: string;
  backlogPath?: string;
  pinned: boolean;
  entries: StagedEntry[];
  draftEntries: StagedEntry[];
  lastInjectedSig?: string;
  updatedAt: string;
}

interface PersistedStagedContextFile {
  bundles: Record<string, StagedBundle>;
  lastTurns?: Record<string, string>;
}

export interface PreInvocationConsumeResult {
  systemMessage: string;
  userMarkdown: string;
  attachedLabels: string[];
  workspaceRoot?: string;
  consumed: boolean;
}

function stripMarkdownForPreview(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function clipPreview(text: string, maxLen: number): string {
  const clean = stripMarkdownForPreview(text);
  if (clean.length <= maxLen) {
    return clean;
  }
  return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

export function formatPieceForModelContext(
  session: TrackerSession,
  workspaceInputs: readonly string[],
  explicitBacklogPath: string | undefined,
  piece: StagedPieceInput,
  resolvedMarkdown?: string
): string {
  const snap = resolveSnapshotSyncSafe(session, workspaceInputs, explicitBacklogPath);
  const fullMarkdown = resolvedMarkdown ?? resolvePieceMarkdown(session, workspaceInputs, explicitBacklogPath, piece);
  const owningRoot = snap?.ctx.owningRoot ?? workspaceInputs[0] ?? '';
  const backlogPath = snap?.ctx.backlogPath ?? explicitBacklogPath ?? '';
  const projectName = owningRoot ? path.basename(owningRoot) : '';
  const userComment = piece.comment?.trim();

  const cardLines: string[] = [];
  const metaLines: string[] = [
    `workspaceRoot: ${owningRoot}`,
    `backlogPath: ${backlogPath}`,
    `kind: ${piece.kind}`,
  ];

  if (piece.kind === 'item') {
    const match = snap
      ? flattenDocumentItems(snap.doc).find(e =>
          (piece.itemId && (e.item.id ?? '').toLowerCase() === piece.itemId.toLowerCase()) ||
          (piece.rawLine && e.item.rawLine === piece.rawLine)
        )
      : undefined;
    if (match) {
      const it = match.item;
      const loc = match.subSectionTitle
        ? `${match.moduleTitle} > ${match.subSectionTitle}`
        : match.moduleTitle;
      const statusBits = [`Stato: ${it.status}`];
      if (it.evidence) { statusBits.push(`Evidenza: ${it.evidence}`); }
      if (it.adrRefs && it.adrRefs.length) { statusBits.push(`ADR: ${it.adrRefs.join(', ')}`); }
      cardLines.push(`[Open Item] ${clipPreview(it.text, 84)}`);
      cardLines.push(statusBits.join(' · '));
      cardLines.push(`Sezione: ${stripMarkdownForPreview(loc)}`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      if (it.note) { cardLines.push(`Dettagli: ${clipPreview(it.note, 200)}`); }
      if (it.id) { metaLines.push(`itemId: ${it.id}`); }
      metaLines.push(`section: ${loc}`);
    } else {
      cardLines.push(`[Open Item] ${clipPreview(piece.title || piece.shortLabel, 84)}`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      if (piece.itemId) { metaLines.push(`itemId: ${piece.itemId}`); }
    }
  } else if (piece.kind === 'module') {
    const mod = snap?.doc.modules.find(m =>
      (piece.rawLine && m.rawLine === piece.rawLine) ||
      (piece.moduleTitle && m.title.toLowerCase() === piece.moduleTitle.toLowerCase())
    );
    if (mod) {
      const allModItems = [...mod.items, ...mod.subSections.flatMap(s => s.items)];
      const doneCount = allModItems.filter(i => i.status === 'done').length;
      const openCount = allModItems.filter(i => i.status === 'open').length;
      const reworkCount = allModItems.filter(i => i.status === 'rework').length;
      const statsBits = [`${allModItems.length} item (${doneCount} done, ${openCount} open${reworkCount ? `, ${reworkCount} rework` : ''})`];
      if (mod.subSections.length > 0) {
        statsBits.push(`${mod.subSections.length} sottosezioni`);
      }
      cardLines.push(`[Modulo] ${clipPreview(mod.title, 84)}`);
      cardLines.push(`Riepilogo: ${statsBits.join(' · ')}`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      if (mod.context) { cardLines.push(`Contesto: ${clipPreview(mod.context, 180)}`); }
      metaLines.push(`moduleTitle: ${mod.title}`);
    } else {
      cardLines.push(`[Modulo] ${clipPreview(piece.title || piece.shortLabel, 84)}`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
    }
  } else if (piece.kind === 'subsection') {
    let parentTitle = piece.moduleTitle ?? '';
    let foundSub = undefined as { title: string; rawLine: string; items: NonNullable<typeof snap>['doc']['modules'][0]['items'] } | undefined;
    if (snap) {
      for (const mod of snap.doc.modules) {
        const s = mod.subSections.find(sub =>
          (piece.rawLine && sub.rawLine === piece.rawLine) ||
          (piece.subSectionTitle && sub.title.toLowerCase() === piece.subSectionTitle.toLowerCase() &&
            (!piece.moduleTitle || mod.title.toLowerCase() === piece.moduleTitle.toLowerCase()))
        );
        if (s) {
          parentTitle = mod.title;
          foundSub = s;
          break;
        }
      }
    }
    if (foundSub) {
      const doneCount = foundSub.items.filter(i => i.status === 'done').length;
      const openCount = foundSub.items.filter(i => i.status === 'open').length;
      cardLines.push(`[Sezione] ${clipPreview(foundSub.title, 84)}`);
      cardLines.push(`Modulo: ${stripMarkdownForPreview(parentTitle)}`);
      cardLines.push(`Riepilogo: ${foundSub.items.length} item (${doneCount} done, ${openCount} open)`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      metaLines.push(`moduleTitle: ${parentTitle}`);
      metaLines.push(`subSectionTitle: ${foundSub.title}`);
    } else {
      cardLines.push(`[Sezione] ${clipPreview(piece.title || piece.shortLabel, 84)}`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
    }
  } else if (piece.kind === 'decision') {
    const dec = snap?.register.decisions.find(d => d.id.toUpperCase() === (piece.decisionId ?? '').toUpperCase());
    if (dec) {
      const statusBits = [`Stato: ${dec.status}`];
      if (dec.date) { statusBits.push(`Data: ${dec.date}`); }
      if (dec.governs.length) { statusBits.push(`Governa: ${dec.governs.slice(0, 6).join(', ')}${dec.governs.length > 6 ? '…' : ''}`); }
      const decSec = dec.sections.find(s => s.key === 'decision' && s.text.trim())
        ?? dec.sections.find(s => s.text.trim());
      cardLines.push(`[Decisione] ${dec.id}: ${clipPreview(dec.title, 72)}`);
      cardLines.push(statusBits.join(' · '));
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      if (decSec) { cardLines.push(`${decSec.heading}: ${clipPreview(decSec.text, 200)}`); }
      metaLines.push(`decisionId: ${dec.id}`);
      if (dec.filePath) { metaLines.push(`decisionFile: ${dec.filePath}`); }
    } else {
      cardLines.push(`[Decisione] ${clipPreview(piece.title || piece.shortLabel, 84)}`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      if (piece.decisionId) { metaLines.push(`decisionId: ${piece.decisionId}`); }
    }
  } else if (piece.kind === 'decision-section') {
    const dec = snap?.register.decisions.find(d => d.id.toUpperCase() === (piece.decisionId ?? '').toUpperCase());
    const sec = dec?.sections.find(s =>
      (piece.sectionKey && s.key === piece.sectionKey) ||
      (piece.sectionHeading && s.heading.toLowerCase() === piece.sectionHeading.toLowerCase())
    );
    const heading = sec?.heading ?? piece.sectionHeading ?? piece.sectionKey ?? 'Sezione';
    cardLines.push(`[Sezione ADR] ${piece.decisionId ?? ''} · ${heading}`.trim());
    if (dec) {
      cardLines.push(`ADR: ${clipPreview(dec.title, 64)} (${dec.status})`);
      metaLines.push(`decisionId: ${dec.id}`);
      if (dec.filePath) { metaLines.push(`decisionFile: ${dec.filePath}`); }
    }
    if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
    if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
    if (sec?.text?.trim()) { cardLines.push(`Contenuto: ${clipPreview(sec.text, 200)}`); }
    metaLines.push(`section: ${piece.sectionKey ?? heading}`);
  } else if (piece.kind === 'inbox') {
    const entry = snap?.inbox.find(e => e.key === piece.entryKey);
    if (entry) {
      const srcBits = [`Tipo: ${entry.kind}`, `${entry.sourcePath}#L${entry.line}`];
      if (entry.owner) { srcBits.push(`Owner: ${entry.owner}`); }
      cardLines.push(`[Inbox] ${clipPreview(entry.text, 84)}`);
      cardLines.push(srcBits.join(' · '));
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      metaLines.push(`entryKey: ${entry.key}`);
      metaLines.push(`sourcePath: ${entry.sourcePath}#L${entry.line}`);
    } else {
      cardLines.push(`[Inbox] ${clipPreview(piece.title || piece.shortLabel, 84)}`);
      if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
      if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
      if (piece.entryKey) { metaLines.push(`entryKey: ${piece.entryKey}`); }
    }
  } else {
    const label = piece.kind === 'validation' ? 'Validation' : 'Backlog Summary';
    cardLines.push(`[${label}] ${clipPreview(piece.title || piece.shortLabel, 84)}`);
    if (projectName) { cardLines.push(`Progetto: ${projectName}`); }
    if (userComment) { cardLines.push(`Nota utente: "${userComment}"`); }
    if (piece.customMarkdown) { cardLines.push(clipPreview(piece.customMarkdown, 240)); }
  }

  return [
    ...cardLines,
    '',
    '',
    '---',
    'AGENT CONTEXT DATA (Open Items Tracker):',
    ...metaLines,
    '',
    fullMarkdown,
    '',
    'Use Open Items Tracker MCP tools (get_item, update_item, create_item, archive_item, create_decision, update_decision, supersede_decision, import_inbox_item, validate_backlog) when inspecting or mutating this entry.',
  ].join('\n');
}

export function resolvePieceMarkdown(
  session: TrackerSession,
  workspaceInputs: readonly string[],
  explicitBacklogPath: string | undefined,
  piece: StagedPieceInput
): string {
  const commentBlock = piece.comment && piece.comment.trim()
    ? `\n  - **User Comment:** "${piece.comment.trim()}"`
    : '';

  if (piece.kind === 'summary' || piece.kind === 'validation') {
    return `- **${piece.shortLabel}**: ${piece.customMarkdown ?? ''}${commentBlock}`;
  }

  const snap = resolveSnapshotSyncSafe(session, workspaceInputs, explicitBacklogPath);
  if (!snap) {
    return `- **${piece.shortLabel}** (${piece.kind})${commentBlock}`;
  }

  const { doc, register, inbox } = snap;

  if (piece.kind === 'item') {
    const flat = flattenDocumentItems(doc);
    const match = flat.find(e =>
      (piece.itemId && (e.item.id ?? '').toLowerCase() === piece.itemId.toLowerCase()) ||
      (piece.rawLine && e.item.rawLine === piece.rawLine)
    );
    if (!match) {
      return `- **Item ${piece.shortLabel}**${commentBlock}`;
    }
    const it = match.item;
    const loc = match.subSectionTitle
      ? `${match.moduleTitle} > ${match.subSectionTitle}`
      : match.moduleTitle;
    const adrs = it.adrRefs && it.adrRefs.length ? ` | ADRs: ${it.adrRefs.join(', ')}` : '';
    const note = it.note ? `\n  - Note: ${it.note}` : '';
    return (
      `- **[Item] ${it.id ?? it.text}** (status: \`${it.status}\`, evidence: \`${it.evidence ?? 'none'}\`, section: *${loc}*${adrs})\n` +
      `  - Title: ${it.text}${note}${commentBlock}`
    );
  }

  if (piece.kind === 'module') {
    const mod = doc.modules.find(m =>
      (piece.rawLine && m.rawLine === piece.rawLine) ||
      (piece.moduleTitle && m.title.toLowerCase() === piece.moduleTitle.toLowerCase())
    );
    if (!mod) {
      return `- **[Module] ${piece.shortLabel}**${commentBlock}`;
    }
    const directItems = mod.items.map(i => `    - [${i.status}/${i.evidence ?? 'none'}] ${i.text}${i.note ? ` (${i.note})` : ''}`);
    const subBlocks = mod.subSections.map(s => {
      const subItems = s.items.map(i => `      - [${i.status}/${i.evidence ?? 'none'}] ${i.text}${i.note ? ` (${i.note})` : ''}`);
      return [`    - Sub-section **${s.title}** (${s.items.length} items):`, ...subItems].join('\n');
    });
    return [
      `- **[Module] ${mod.title}**${mod.context ? ` (context: ${mod.context})` : ''}${commentBlock}`,
      ...directItems,
      ...subBlocks,
    ].join('\n');
  }

  if (piece.kind === 'subsection') {
    let parentModTitle = piece.moduleTitle ?? '';
    let foundSub = undefined as { title: string; rawLine: string; items: typeof doc.modules[0]['items'] } | undefined;
    for (const mod of doc.modules) {
      const s = mod.subSections.find(sub =>
        (piece.rawLine && sub.rawLine === piece.rawLine) ||
        (piece.subSectionTitle && sub.title.toLowerCase() === piece.subSectionTitle.toLowerCase() &&
          (!piece.moduleTitle || mod.title.toLowerCase() === piece.moduleTitle.toLowerCase()))
      );
      if (s) {
        parentModTitle = mod.title;
        foundSub = s;
        break;
      }
    }
    if (!foundSub) {
      return `- **[Sub-section] ${piece.shortLabel}**${commentBlock}`;
    }
    const itemsLines = foundSub.items.map(
      i => `    - [${i.status}/${i.evidence ?? 'none'}] ${i.text}${i.adrRefs?.length ? ` (${i.adrRefs.join(', ')})` : ''}${i.note ? `: ${i.note}` : ''}`
    );
    return [
      `- **[Sub-section] ${parentModTitle} > ${foundSub.title}** (${foundSub.items.length} items)${commentBlock}`,
      ...itemsLines,
    ].join('\n');
  }

  if (piece.kind === 'decision') {
    const dec = register.decisions.find(d => d.id.toUpperCase() === (piece.decisionId ?? '').toUpperCase());
    if (!dec) {
      return `- **[Decision] ${piece.shortLabel}**${commentBlock}`;
    }
    const secText = dec.sections
      .filter(s => s.text.trim())
      .map(s => `    - **${s.heading}**: ${s.text.trim().replace(/\r?\n/g, ' ')}`)
      .join('\n');
    return (
      `- **[Decision] ${dec.id}: ${dec.title}** (status: \`${dec.status}\`, date: ${dec.date ?? 'n/a'}, governs: ${dec.governs.join(', ') || 'none'})${commentBlock}` +
      (secText ? `\n${secText}` : '')
    );
  }

  if (piece.kind === 'decision-section') {
    const dec = register.decisions.find(d => d.id.toUpperCase() === (piece.decisionId ?? '').toUpperCase());
    if (!dec) {
      return `- **[ADR Section] ${piece.shortLabel}**${commentBlock}`;
    }
    const sec = dec.sections.find(s =>
      (piece.sectionKey && s.key === piece.sectionKey) ||
      (piece.sectionHeading && s.heading.toLowerCase() === piece.sectionHeading.toLowerCase())
    );
    const heading = sec?.heading ?? piece.sectionHeading ?? piece.sectionKey ?? 'Section';
    const body = sec?.text?.trim() || '(empty)';
    return (
      `- **[ADR Section] ${dec.id} (${dec.title}) > ${heading}** [ADR status: \`${dec.status}\`]${commentBlock}\n` +
      `  - Section content: ${body}`
    );
  }

  if (piece.kind === 'inbox') {
    const entry = inbox.find(e => e.key === piece.entryKey);
    if (!entry) {
      return `- **[Inbox] ${piece.shortLabel}**${commentBlock}`;
    }
    return (
      `- **[Inbox ${entry.kind}]** \`${entry.sourcePath}#L${entry.line}\` (key: \`${entry.key}\`${entry.owner ? `, owner: ${entry.owner}` : ''}): ${entry.text}${commentBlock}`
    );
  }

  return `- **${piece.shortLabel}**${commentBlock}`;
}

function resolveSnapshotSyncSafe(
  session: TrackerSession,
  workspaceInputs: readonly string[],
  explicitBacklogPath?: string
) {
  const ctx = session.resolveContext(workspaceInputs, explicitBacklogPath);
  if (!ctx.backlogPath || !fs.existsSync(ctx.backlogPath)) {
    return null;
  }
  const raw = fs.readFileSync(ctx.backlogPath, 'utf8');
  const doc = parseDocument(raw, ctx.backlogPath);
  const regFiles = session.readRawRegisterFiles(ctx.backlogPath, ctx.owningRoot);
  const register = buildRegister(regFiles, doc.modules);
  const inboxDocs: Array<{ path: string; content: string }> = [];
  if (ctx.owningRoot) {
    for (const sub of ['calls', 'diary']) {
      const dir = path.join(ctx.owningRoot, 'docs', sub);
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.endsWith('.md')) {
            const abs = path.join(dir, entry.name);
            inboxDocs.push({
              path: path.relative(ctx.owningRoot, abs).split(path.sep).join('/'),
              content: fs.readFileSync(abs, 'utf8'),
            });
          }
        }
      }
    }
  }
  const inbox = buildInbox(inboxDocs, doc.modules);
  return { ctx, doc, register, inbox };
}

export class StagedContextStore {
  constructor(private readonly filePath: string) {}

  public static computeBundleKey(conversationId?: string | null, workspaceRoot?: string): string {
    if (conversationId && conversationId.trim()) {
      return `conv:${conversationId.trim()}`;
    }
    if (workspaceRoot && workspaceRoot.trim()) {
      return `ws:${normalizeFsPathKey(workspaceRoot.trim())}`;
    }
    return 'global';
  }

  public getBundle(conversationId?: string | null, workspaceRoot?: string): StagedBundle | undefined {
    const data = this.readFile();
    if (conversationId && conversationId.trim()) {
      const byConv = data.bundles[`conv:${conversationId.trim()}`];
      if (byConv) {
        return byConv;
      }
    }
    if (workspaceRoot && workspaceRoot.trim()) {
      const normWs = normalizeFsPathKey(workspaceRoot.trim());
      const byWsKey = data.bundles[`ws:${normWs}`];
      if (byWsKey) {
        return byWsKey;
      }
      // Fallback: most recently updated bundle targeting the same workspaceRoot
      const matching = Object.values(data.bundles)
        .filter(b => b.workspaceRoot && normalizeFsPathKey(b.workspaceRoot) === normWs)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return matching[0];
    }
    return data.bundles.global;
  }

  public saveBundleState(options: {
    session: TrackerSession;
    conversationId?: string | null;
    workspaceInputs: readonly string[];
    backlogPath?: string;
    pinned: boolean;
    entries: readonly StagedPieceInput[];
    draftEntries: readonly StagedPieceInput[];
  }): StagedBundle {
    const ctx = options.session.resolveContext(options.workspaceInputs, options.backlogPath);
    const owningRoot = ctx.owningRoot ?? options.workspaceInputs[0];
    const backlogPath = ctx.backlogPath ?? options.backlogPath;
    const bundleKey = StagedContextStore.computeBundleKey(options.conversationId, owningRoot);
    const now = new Date().toISOString();

    const toResolved = (p: StagedPieceInput): StagedEntry => {
      const normalizedPiece: StagedPieceInput = {
        ...p,
        comment: p.comment?.trim() || undefined,
      };
      const resolvedMarkdown = resolvePieceMarkdown(
        options.session,
        options.workspaceInputs,
        backlogPath,
        normalizedPiece
      );
      const modelContextText = formatPieceForModelContext(
        options.session,
        options.workspaceInputs,
        backlogPath,
        normalizedPiece,
        resolvedMarkdown
      );
      return {
        ...normalizedPiece,
        resolvedMarkdown,
        modelContextText,
        stagedAt: now,
      };
    };

    const data = this.readFile();
    const existing = data.bundles[bundleKey];

    if (options.entries.length === 0 && options.draftEntries.length === 0) {
      delete data.bundles[bundleKey];
      this.writeFile(data);
      return {
        bundleKey,
        conversationId: options.conversationId ?? undefined,
        workspaceRoot: owningRoot,
        backlogPath,
        pinned: options.pinned,
        entries: [],
        draftEntries: [],
        updatedAt: now,
      };
    }

    const updated: StagedBundle = {
      bundleKey,
      conversationId: options.conversationId ? options.conversationId.trim() : undefined,
      workspaceRoot: owningRoot,
      backlogPath,
      pinned: Boolean(options.pinned),
      entries: options.entries.map(toResolved),
      draftEntries: options.draftEntries.map(toResolved),
      // Reset lastInjectedSig whenever the user modifies staged entries so a re-stage injects on next prompt
      lastInjectedSig: existing &&
        JSON.stringify(existing.entries.map(e => [e.key, e.comment])) ===
          JSON.stringify(options.entries.map(e => [e.key, e.comment?.trim() || undefined]))
        ? existing.lastInjectedSig
        : undefined,
      updatedAt: now,
    };

    data.bundles[bundleKey] = updated;
    this.writeFile(data);
    return updated;
  }

  public clearBundle(conversationId?: string | null, workspaceRoot?: string): void {
    const data = this.readFile();
    if (conversationId && conversationId.trim()) {
      delete data.bundles[`conv:${conversationId.trim()}`];
    }
    if (workspaceRoot && workspaceRoot.trim()) {
      const normWs = normalizeFsPathKey(workspaceRoot.trim());
      delete data.bundles[`ws:${normWs}`];
      for (const [k, b] of Object.entries(data.bundles)) {
        if (b.workspaceRoot && normalizeFsPathKey(b.workspaceRoot) === normWs && (!conversationId || b.conversationId === conversationId)) {
          delete data.bundles[k];
        }
      }
    }
    this.writeFile(data);
  }

  public consumeForPreInvocation(input: {
    conversationId?: string;
    workspacePaths?: readonly string[];
    lastUserInput?: string;
  }): PreInvocationConsumeResult | null {
    if (!fs.existsSync(this.filePath)) {
      return null;
    }
    if (input.lastUserInput && input.lastUserInput.includes('<open_items_selected_context')) {
      return null;
    }

    const data = this.readFile();
    const bundleKeys = Object.keys(data.bundles);
    if (bundleKeys.length === 0) {
      return null;
    }

    let matchedKey: string | undefined;
    if (input.conversationId && data.bundles[`conv:${input.conversationId}`]) {
      matchedKey = `conv:${input.conversationId}`;
    } else if (input.workspacePaths && input.workspacePaths.length > 0) {
      const normInputs = input.workspacePaths
        .map(p => fileUriToFsPath(p) ?? p)
        .filter(Boolean)
        .map(p => normalizeFsPathKey(p));
      const candidates = Object.entries(data.bundles)
        .filter(([, b]) => b.workspaceRoot && normInputs.includes(normalizeFsPathKey(b.workspaceRoot)))
        .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt));
      if (candidates.length > 0) {
        matchedKey = candidates[0][0];
      }
    }

    if (!matchedKey) {
      return null;
    }

    const bundle = data.bundles[matchedKey];
    const combinedMap = new Map<string, StagedEntry>();
    for (const e of bundle.entries) {
      combinedMap.set(e.key, e);
    }
    for (const d of bundle.draftEntries) {
      if (!combinedMap.has(d.key)) {
        combinedMap.set(d.key, d);
      }
    }
    const effective = Array.from(combinedMap.values());
    if (effective.length === 0) {
      delete data.bundles[matchedKey];
      this.writeFile(data);
      return null;
    }

    const sig = crypto
      .createHash('sha1')
      .update(`${input.conversationId ?? ''}|${input.lastUserInput ?? ''}`)
      .digest('hex')
      .slice(0, 16);

    if (bundle.pinned && bundle.lastInjectedSig === sig) {
      return null;
    }

    let consumed = false;
    if (bundle.pinned) {
      bundle.lastInjectedSig = sig;
      bundle.draftEntries = [];
      data.bundles[matchedKey] = bundle;
      this.writeFile(data);
    } else {
      consumed = true;
      delete data.bundles[matchedKey];
      this.writeFile(data);
    }

    const attachedLabels = effective.map(e => e.shortLabel);
    const userBullets = effective.map(e =>
      e.comment
        ? `- \`${e.shortLabel}\`: *"${e.comment}"*`
        : `- \`${e.shortLabel}\``
    );
    const userMarkdown =
      `**Contesto Open Items allegato (${effective.length}):**\n` +
      userBullets.join('\n');

    const systemMessage = [
      `<open_items_selected_context workspace="${bundle.workspaceRoot ?? ''}" backlog="${bundle.backlogPath ?? ''}">`,
      'The user selected the following Open Items pieces (and optional review comments) in the Side Pane to accompany this message:',
      '',
      ...effective.map(e => e.resolvedMarkdown),
      '',
      'When inspecting or mutating any item, ADR, or Inbox entry, use the Open Items Tracker granular MCP tools (`get_item`, `update_item`, `create_item`, `archive_item`, `create_decision`, `update_decision`, `supersede_decision`, `import_inbox_item`, `validate_backlog`) so Schema v2 rules and live Side Pane feedback stay synchronized.',
      '</open_items_selected_context>',
    ].join('\n');

    return {
      systemMessage,
      userMarkdown,
      attachedLabels,
      workspaceRoot: bundle.workspaceRoot,
      consumed,
    };
  }

  /**
   * Called by workspace-hook.mjs on PreInvocation when using native MCP App updateModelContext().
   * Clears non-pinned staged bundles after the user's message has been submitted without
   * generating a duplicate systemMessage injection.
   */
  public consumeTurnForMcpApp(input: {
    conversationId?: string;
    workspacePaths?: readonly string[];
  }): { attachedLabels: string[]; workspaceRoot?: string; consumed: boolean } | null {
    if (!fs.existsSync(this.filePath)) {
      return null;
    }
    const data = this.readFile();
    const entriesList = Object.entries(data.bundles);
    if (entriesList.length === 0) {
      return null;
    }

    let matchedKey: string | undefined;
    if (input.conversationId && data.bundles[`conv:${input.conversationId}`]) {
      matchedKey = `conv:${input.conversationId}`;
    } else if (input.workspacePaths && input.workspacePaths.length > 0) {
      const normInputs = input.workspacePaths
        .map(p => fileUriToFsPath(p) ?? p)
        .filter(Boolean)
        .map(p => normalizeFsPathKey(p));
      const candidates = entriesList
        .filter(([, b]) => b.workspaceRoot && normInputs.includes(normalizeFsPathKey(b.workspaceRoot)))
        .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt));
      if (candidates.length > 0) {
        matchedKey = candidates[0][0];
      }
    }

    // Fallback when user staged an item from another project via the workspace dropdown
    if (!matchedKey) {
      const recent = entriesList
        .filter(([, b]) => b.entries.length > 0 || b.draftEntries.length > 0)
        .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt));
      if (recent.length > 0) {
        matchedKey = recent[0][0];
      }
    }

    if (!matchedKey) {
      return null;
    }

    const bundle = data.bundles[matchedKey];
    const effective = [...bundle.entries, ...bundle.draftEntries.filter(d => !bundle.entries.some(e => e.key === d.key))];
    if (effective.length === 0) {
      delete data.bundles[matchedKey];
      this.writeFile(data);
      return null;
    }

    const attachedLabels = effective.map(e => e.shortLabel);
    const workspaceRoot = bundle.workspaceRoot;
    if (bundle.pinned) {
      return { attachedLabels, workspaceRoot, consumed: false };
    }

    delete data.bundles[matchedKey];
    this.writeFile(data);
    return { attachedLabels, workspaceRoot, consumed: true };
  }

  /**
   * Tracks the active user turn per conversation so PreInvocation hooks only act once per
   * new user message and NEVER clear @ pills or yank the workspace during mid-turn tool loops.
   */
  public recordAndCheckNewTurn(input: {
    conversationId?: string;
    initialNumSteps?: number;
    invocationNum?: number;
    lastUserInput?: string;
  }): boolean {
    const convKey = input.conversationId?.trim() || '__default__';
    const turnSig = `${input.initialNumSteps ?? ''}|${input.lastUserInput ?? ''}`;
    const data = this.readFile();
    const lastTurns: Record<string, string> = { ...(data.lastTurns ?? {}) };
    const prevSig = lastTurns[convKey];

    if (prevSig === turnSig) {
      return false;
    }

    lastTurns[convKey] = turnSig;
    const keys = Object.keys(lastTurns);
    if (keys.length > 50) {
      for (const oldKey of keys.slice(0, keys.length - 50)) {
        delete lastTurns[oldKey];
      }
    }
    data.lastTurns = lastTurns;
    this.writeFile(data);

    // If bootstrapping mid-turn on an already-running conversation, record without clearing
    if (prevSig === undefined && typeof input.invocationNum === 'number' && input.invocationNum > 1) {
      return false;
    }
    return true;
  }

  private readFile(): PersistedStagedContextFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { bundles: {}, lastTurns: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<PersistedStagedContextFile>;
      return {
        bundles: parsed.bundles && typeof parsed.bundles === 'object' ? { ...parsed.bundles } : {},
        lastTurns: parsed.lastTurns && typeof parsed.lastTurns === 'object' ? { ...parsed.lastTurns } : {},
      };
    } catch {
      return { bundles: {}, lastTurns: {} };
    }
  }

  private writeFile(data: PersistedStagedContextFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }
}

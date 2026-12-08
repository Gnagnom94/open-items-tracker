// Persistent cross-process store for staged @ context selections and Implementation-Plan-style comments.
// Shared across sidecars/panel/main.mjs, mcp/server.mjs, and hooks/inject-context.mjs (PreInvocation).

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
}

export interface PreInvocationConsumeResult {
  systemMessage: string;
  userMarkdown: string;
  attachedLabels: string[];
  workspaceRoot?: string;
  consumed: boolean;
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

    const toResolved = (p: StagedPieceInput): StagedEntry => ({
      ...p,
      comment: p.comment?.trim() || undefined,
      resolvedMarkdown: resolvePieceMarkdown(options.session, options.workspaceInputs, backlogPath, p),
      stagedAt: now,
    });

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

  private readFile(): PersistedStagedContextFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { bundles: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<PersistedStagedContextFile>;
      return {
        bundles: parsed.bundles && typeof parsed.bundles === 'object' ? { ...parsed.bundles } : {},
      };
    } catch {
      return { bundles: {} };
    }
  }

  private writeFile(data: PersistedStagedContextFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }
}

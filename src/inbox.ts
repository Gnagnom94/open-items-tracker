// ── Inbox: action items that are not in the backlog yet ──────────────────────
// Reads the action-item tables of call minutes and the `## Open Items` lists of
// diary entries, and matches them against the backlog so the same task does not
// live in three places.
//
// An entry is handled when its source line carries a back-reference: `→ RF-1.2`
// (imported into, or linked to, that item) or `→ —` (discarded: not backlog
// work, e.g. a task owned by the client). Text similarity only produces a hint —
// it never hides an entry on its own.
//
// Pure functions — no VS Code, no fs.

import type { InboxEntry, InboxSourceKind, Module, OpenItem } from './shared/types';

export interface SourceDoc {
  /** Path relative to the workspace root. */
  path: string;
  content: string;
}

const BACKREF_RE = /(?:→|->)\s*(—|[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+(?:\.\d+)*)/;

/** Back-reference target that marks an entry as discarded. */
export const DISCARDED = '—';
const DATE_IN_NAME_RE = /(\d{4}-\d{2}-\d{2})/;
const ACTION_HEADING_RE = /^#{1,4}\s.*action items/i;
const OPEN_ITEMS_HEADING_RE = /^#{1,4}\s.*open items/i;
const HEADING_RE = /^#{1,4}\s/;
const SEPARATOR_ROW_RE = /^\|[\s:|-]+\|$/;

/** Rows of every `Action Items` table in a call minutes document. */
export function parseCallActions(doc: SourceDoc): InboxEntry[] {
  const entries: InboxEntry[] = [];
  const lines = doc.content.split('\n');
  let inSection = false;
  let headerSeen = false;

  lines.forEach((raw, index) => {
    const line = raw.trimEnd();
    if (HEADING_RE.test(line)) {
      inSection = ACTION_HEADING_RE.test(line);
      headerSeen = false;
      return;
    }
    if (!inSection || !line.trim().startsWith('|')) { return; }
    if (SEPARATOR_ROW_RE.test(line.trim())) { return; }

    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    if (!headerSeen) { headerSeen = true; return; }   // first row of the table is its header
    if (!cells[0]) { return; }

    entries.push(makeEntry('call', doc, index, raw, cells[0], {
      owner: cells[1], priority: cells[2], due: cells[3], status: cells[4],
    }));
  });
  return entries;
}

/** Unchecked `- [ ]` lines under an `Open Items` heading of a diary entry. */
export function parseDiaryOpenItems(doc: SourceDoc): InboxEntry[] {
  const entries: InboxEntry[] = [];
  let inSection = false;

  doc.content.split('\n').forEach((raw, index) => {
    const line = raw.trimEnd();
    if (HEADING_RE.test(line)) { inSection = OPEN_ITEMS_HEADING_RE.test(line); return; }
    if (!inSection || !line.startsWith('- [ ] ')) { return; }
    entries.push(makeEntry('diary', doc, index, raw, line.slice(6).trim(), {}));
  });
  return entries;
}

function makeEntry(
  kind: InboxSourceKind, doc: SourceDoc, index: number, rawLine: string, text: string,
  extra: { owner?: string; priority?: string; due?: string; status?: string }
): InboxEntry {
  const segments = doc.path.split('/');
  const fileName = segments[segments.length - 1];
  const backref = text.match(BACKREF_RE) ?? extra.status?.match(BACKREF_RE);
  return {
    key: `${doc.path}#${index}`,
    line: index + 1,
    kind,
    text: text.replace(BACKREF_RE, '').replace(/\s*·\s*$/, '').trim(),
    owner: extra.owner || undefined,
    priority: extra.priority || undefined,
    due: extra.due || undefined,
    status: extra.status?.replace(BACKREF_RE, '').replace(/\s*·\s*$/, '').trim() || undefined,
    sourcePath: doc.path,
    sourceLabel: fileName.replace(/\.md$/, ''),
    sourceDate: fileName.match(DATE_IN_NAME_RE)?.[1] ?? doc.path.match(DATE_IN_NAME_RE)?.[1],
    rawLine,
    linkedItemId: backref && backref[1] !== DISCARDED ? backref[1] : undefined,
    discarded: backref?.[1] === DISCARDED,
  };
}

// ── Matching against the backlog ─────────────────────────────────────────────

const STOPWORDS = new Set([
  'il', 'lo', 'la', 'i', 'gli', 'le', 'di', 'del', 'della', 'dei', 'delle', 'da', 'in', 'con', 'per', 'su', 'e', 'ed',
  'un', 'una', 'al', 'alla', 'ai', 'agli', 'the', 'a', 'an', 'of', 'to', 'for', 'and', 'with', 'from', 'on',
]);

function words(text: string): Set<string> {
  return new Set(
    text.toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9]+/)
      .filter(w => w.length > 2 && !STOPWORDS.has(w))
  );
}

/** Jaccard overlap of meaningful words, 0…1. */
export function textSimilarity(a: string, b: string): number {
  const wa = words(a), wb = words(b);
  if (wa.size === 0 || wb.size === 0) { return 0; }
  let shared = 0;
  for (const w of wa) { if (wb.has(w)) { shared++; } }
  return shared / (wa.size + wb.size - shared);
}

function flatItems(modules: Module[]): OpenItem[] {
  return modules.flatMap(m => [...m.items, ...m.subSections.flatMap(s => s.items)]);
}

export interface BuildInboxOptions {
  /**
   * Minimum similarity for the "probably already tracked" hint. Default 0.35:
   * real pairs score lower than one expects, because the two texts are written
   * months apart ("Predisporre istanza di test" vs "Predisposizione istanza di
   * test e change management" scores 0.38). It only ever adds a hint.
   */
  threshold?: number;
}

/**
 * Entries from every source, annotated with the backlog item they were imported
 * into (exact back-reference) or a similar existing item (hint only).
 */
export function buildInbox(docs: SourceDoc[], modules: Module[], options: BuildInboxOptions = {}): InboxEntry[] {
  const threshold = options.threshold ?? 0.35;
  const items = flatItems(modules);

  const entries = docs.flatMap(doc => (
    /[\\/]diary[\\/]/.test(doc.path) ? parseDiaryOpenItems(doc) : parseCallActions(doc)
  ));

  for (const entry of entries) {
    if (entry.linkedItemId || entry.discarded) { continue; }
    let best: { id?: string; score: number } = { score: 0 };
    for (const item of items) {
      const score = textSimilarity(entry.text, item.text);
      if (score > best.score) { best = { id: item.id || item.text, score }; }
    }
    if (best.score >= threshold) {
      entry.similarItemId = best.id;
      entry.similarity = Math.round(best.score * 100) / 100;
    }
  }

  entries.sort((a, b) => (b.sourceDate || '').localeCompare(a.sourceDate || '') || a.key.localeCompare(b.key));
  return entries;
}

// ── Write-back ───────────────────────────────────────────────────────────────

/**
 * Append the back-reference to the source line — the only change the extension
 * ever makes to minutes and diary entries. The target is an item id, or
 * `DISCARDED` to mark the entry as not backlog work.
 */
export function withBackReference(rawLine: string, kind: InboxSourceKind, itemId: string): string {
  if (BACKREF_RE.test(rawLine)) { return rawLine; }
  const cr = rawLine.endsWith('\r') ? '\r' : '';
  const line = cr ? rawLine.slice(0, -1) : rawLine;

  if (kind === 'diary') { return `${line.trimEnd()} → ${itemId}${cr}`; }

  const trimmed = line.trimEnd();
  if (!trimmed.endsWith('|')) { return `${trimmed} → ${itemId}${cr}`; }
  const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|');
  cells[cells.length - 1] = ` ${cells[cells.length - 1].trim()} → ${itemId} `.replace(/^ +→/, ' →');
  return `|${cells.join('|')}|${cr}`;
}

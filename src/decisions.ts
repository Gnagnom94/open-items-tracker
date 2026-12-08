// ── Decision register ────────────────────────────────────────────────────────
// Parses and writes the ADR files that govern schema v2 backlog items.
//
// One file per decision, minimal frontmatter. Only `supersedes` is stored:
// the inverse link and the list of governed items are derived here, so there is
// a single place to update when a decision changes.
//
// Pure functions — no VS Code, no fs. The host reads the files and calls in.

import type {
  Decision, DecisionRegister, DecisionSection, DecisionSectionKey, DecisionStatus, Module, OpenItem,
} from './shared/types';
import { parseItemLine, adrChangesOf } from './itemLine';

export const DECISION_STATUSES: readonly DecisionStatus[] = ['proposed', 'accepted', 'superseded', 'rejected'];

const ADR_ID_RE = /\bADR-\d{4}\b/g;
const ID_IN_NAME_RE = /(ADR-\d{4})/;

export interface DecisionFile {
  /** Path relative to the workspace (or the register dir), used for display and links. */
  path: string;
  content: string;
}

// ── Frontmatter ──────────────────────────────────────────────────────────────

/** Minimal flat frontmatter reader: scalars, and inline lists written as `[a, b]`. */
export function parseFrontmatter(text: string): { fields: Record<string, string | string[]>; body: string } {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---')) { return { fields: {}, body: normalized.trim() }; }
  const end = normalized.indexOf('\n---', 3);
  if (end === -1) { return { fields: {}, body: normalized.trim() }; }
  const fields: Record<string, string | string[]> = {};
  for (const line of normalized.slice(3, end).split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1 || line.trimStart().startsWith('#')) { continue; }
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (value.startsWith('[') && value.endsWith(']')) {
      fields[key] = value.slice(1, -1).split(',').map(v => v.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    } else {
      fields[key] = value;
    }
  }
  const body = normalized.slice(end + 4).replace(/^\n+/, '').trimEnd();
  return { fields, body };
}

function asList(value: string | string[] | undefined): string[] {
  if (!value) { return []; }
  return Array.isArray(value) ? value : [value];
}

// ── Parse one file ───────────────────────────────────────────────────────────

export function parseDecision(file: DecisionFile): Decision {
  const { fields, body } = parseFrontmatter(file.content);
  const idFromName = fileNameOf(file.path).match(ID_IN_NAME_RE)?.[1];
  const id = String(fields.id || idFromName || '').trim();
  const rawStatus = String(fields.status || '').trim().toLowerCase();
  const status = (DECISION_STATUSES as readonly string[]).includes(rawStatus)
    ? rawStatus as DecisionStatus
    : 'proposed';

  const issues: string[] = [];
  if (!id) { issues.push('Missing id: add `id: ADR-NNNN` or name the file ADR-NNNN-<slug>.md'); }
  if (!fields.status) { issues.push('Missing status: assuming `proposed`'); }
  else if (!(DECISION_STATUSES as readonly string[]).includes(rawStatus)) { issues.push(`Unknown status "${fields.status}": assuming \`proposed\``); }
  if (!fields.date) { issues.push('Missing date'); }

  return {
    id: id || file.path,
    title: String(fields.title || body.match(/^#+\s+(.*)$/m)?.[1] || id || file.path).replace(/^ADR-\d{4}\s*[—–-]\s*/, '').trim(),
    status,
    date: fields.date ? String(fields.date) : undefined,
    source: fields.source ? String(fields.source) : undefined,
    supersedes: asList(fields.supersedes),
    supersededBy: [],
    governs: [],
    movedAway: [],
    scopeChange: String(fields.scope_change || '').toLowerCase() === 'true',
    body,
    sections: parseSections(body),
    filePath: file.path,
    issues,
  };
}

// ── Build the register ───────────────────────────────────────────────────────

function flatItems(modules: Module[]): OpenItem[] {
  return modules.flatMap(m => [...m.items, ...m.subSections.flatMap(s => s.items)]);
}

/**
 * Parse every ADR file, derive the inverse links from `supersedes`, and connect
 * the register to the backlog: which items each decision governs, and which
 * items moved away from it (`ADR-this → ADR-other`).
 */
export function buildRegister(files: DecisionFile[], modules: Module[], dirPath?: string): DecisionRegister {
  const decisions = files.map(parseDecision);
  const byId = new Map(decisions.map(d => [d.id, d]));

  for (const d of decisions) {
    for (const old of d.supersedes) {
      const target = byId.get(old);
      if (target) { target.supersededBy.push(d.id); }
      else { d.issues.push(`Supersedes unknown decision ${old}`); }
    }
  }

  const unknownRefs: Record<string, string[]> = {};
  for (const item of flatItems(modules)) {
    // Archived items are history: they no longer count as governed by a decision.
    if (!item.adrRefs || !item.adrRefs.length || item.status === 'archived') { continue; }
    const label = item.id || item.text;
    const moved = new Set(adrChangesOf(parseItemLine(item.rawLine)!).map(([from]) => from));
    const seen = new Set<string>();
    for (const match of item.adrRefs.join(' ').matchAll(ADR_ID_RE)) {
      const ref = match[0];
      if (seen.has(ref)) { continue; }
      seen.add(ref);
      const d = byId.get(ref);
      if (!d) { (unknownRefs[ref] ??= []).push(label); continue; }
      if (moved.has(ref)) { d.movedAway.push(label); } else { d.governs.push(label); }
    }
  }

  for (const d of decisions) {
    if (d.status === 'superseded' && d.supersededBy.length === 0) {
      d.issues.push('Marked superseded but no other decision supersedes it');
    }
    if (d.status === 'accepted' && d.supersededBy.length > 0) {
      d.issues.push(`Still accepted although ${d.supersededBy.join(', ')} supersedes it`);
    }
    if (d.status === 'superseded' && d.governs.length > 0) {
      d.issues.push(`Superseded but still governs ${d.governs.length} item(s): ${d.governs.slice(0, 5).join(', ')}`);
    }
  }

  const seenIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const d of decisions) {
    if (seenIds.has(d.id)) { duplicateIds.add(d.id); }
    seenIds.add(d.id);
  }
  for (const d of decisions) {
    if (duplicateIds.has(d.id)) { d.issues.push(`Duplicate id ${d.id}`); }
  }

  decisions.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id.localeCompare(a.id));
  return { dirPath, decisions, unknownRefs };
}

// ── Write ────────────────────────────────────────────────────────────────────

export interface NewDecisionInput {
  id: string;
  title: string;
  status?: DecisionStatus;
  date: string;
  source?: string;
  supersedes?: string[];
  context?: string;
  decision?: string;
  consequences?: string;
}

/** Canonical ADR file content. Kept deliberately short: the rationale lives in the source minutes. */
export function formatDecisionFile(input: NewDecisionInput): string {
  const lines = [
    '---',
    `id: ${input.id}`,
    `title: ${input.title}`,
    `status: ${input.status ?? 'accepted'}`,
    `date: ${input.date}`,
    `source: ${input.source ?? ''}`,
    `supersedes: [${(input.supersedes ?? []).join(', ')}]`,
    '---',
    `# ${input.id} — ${input.title}`,
    '',
    '## Contesto',
    input.context ?? '',
    '',
    '## Decisione',
    input.decision ?? '',
    '',
    '## Conseguenze',
    input.consequences ?? '',
    '',
  ];
  return lines.join('\n');
}

/** File name for a new decision: `ADR-0014-gerarchia-a-4-livelli.md`. */
export function decisionFileName(id: string, title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-').slice(0, 6).join('-');
  return `${id}-${slug || 'decisione'}.md`;
}

/** Next free id, four digits, never reusing one already in the register. */
export function nextDecisionId(decisions: Decision[]): string {
  const max = decisions.reduce((n, d) => {
    const parsed = parseInt(d.id.replace('ADR-', ''), 10);
    return Number.isFinite(parsed) && parsed > n ? parsed : n;
  }, 0);
  return `ADR-${String(max + 1).padStart(4, '0')}`;
}

export interface DecisionFieldUpdates {
  status?: DecisionStatus;
  title?: string;
  date?: string;
  source?: string;
  scopeChange?: boolean;
  /** Replace the whole list. */
  supersedes?: string[];
  /** Append one id if missing. */
  addSupersedes?: string;
}

/**
 * Update frontmatter fields without touching the body. Changing the title also
 * rewrites the `# ADR-NNNN — Title` heading, so the file stays self-consistent.
 */
export function withDecisionFields(content: string, updates: DecisionFieldUpdates): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---') || normalized.indexOf('\n---', 3) === -1) { return content; }
  const lines = normalized.split('\n');
  const frontmatterEnd = (): number => lines.indexOf('---', 1);
  const fieldIndex = (key: string): number => {
    const end = frontmatterEnd();
    return lines.findIndex((l, i) => i > 0 && i < end && l.startsWith(`${key}:`));
  };

  const setField = (key: string, value: string): void => {
    const idx = fieldIndex(key);
    if (idx === -1) { lines.splice(frontmatterEnd(), 0, `${key}: ${value}`); }
    else { lines[idx] = `${key}: ${value}`; }
  };
  const removeField = (key: string): void => {
    const idx = fieldIndex(key);
    if (idx !== -1) { lines.splice(idx, 1); }
  };

  if (updates.status) { setField('status', updates.status); }
  if (updates.title !== undefined) {
    const title = updates.title.trim();
    setField('title', title);
    const id = parseFrontmatter(normalized).fields.id;
    const h1 = lines.findIndex((l, i) => i > frontmatterEnd() && /^#\s/.test(l));
    if (h1 !== -1) { lines[h1] = id ? `# ${String(id)} — ${title}` : `# ${title}`; }
  }
  if (updates.date !== undefined) { setField('date', updates.date.trim()); }
  if (updates.source !== undefined) { setField('source', updates.source.trim()); }
  if (updates.scopeChange === true) { setField('scope_change', 'true'); }
  if (updates.scopeChange === false) { removeField('scope_change'); }

  let supersedes = updates.supersedes;
  if (updates.addSupersedes) {
    const current = supersedes ?? asList(parseFrontmatter(normalized).fields.supersedes);
    supersedes = current.includes(updates.addSupersedes) ? current : [...current, updates.addSupersedes];
  }
  if (supersedes) {
    setField('supersedes', `[${[...new Set(supersedes.map(s => s.trim()).filter(Boolean))].join(', ')}]`);
  }
  return lines.join(eol);
}

// ── Body sections ────────────────────────────────────────────────────────────

/** Canonical sections, in file order, with the headings recognised for each. */
const CANONICAL_SECTIONS: { key: DecisionSectionKey; heading: string; aliases: string[] }[] = [
  { key: 'context', heading: 'Contesto', aliases: ['contesto', 'context'] },
  { key: 'decision', heading: 'Decisione', aliases: ['decisione', 'decision'] },
  { key: 'consequences', heading: 'Conseguenze', aliases: ['conseguenze', 'consequences'] },
  { key: 'notes', heading: 'Note', aliases: ['note', 'notes'] },
];

function sectionKeyOf(heading: string): DecisionSectionKey | undefined {
  const normalised = heading.trim().toLowerCase();
  return CANONICAL_SECTIONS.find(s => s.aliases.includes(normalised))?.key;
}

/** `## ` sections of an ADR body, in order. Unknown sections are kept as they are. */
export function parseSections(body: string): DecisionSection[] {
  const sections: DecisionSection[] = [];
  let current: DecisionSection | undefined;
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const heading = line.match(/^##\s+(.*)$/);
    if (heading) {
      current = { heading: heading[1].trim(), key: sectionKeyOf(heading[1]), text: '' };
      sections.push(current);
    } else if (current) {
      current.text += (current.text ? '\n' : '') + line;
    }
  }
  for (const s of sections) { s.text = s.text.trim(); }
  return sections;
}

/**
 * Replace the text of one section, identified by canonical key or exact heading.
 * A missing canonical section is inserted in canonical order; everything else in
 * the file is left untouched.
 */
export function withDecisionSection(content: string, section: DecisionSectionKey | string, text: string): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.replace(/\s+$/, '').split('\n');
  const bodyStart = normalized.startsWith('---') ? lines.indexOf('---', 1) + 1 : 0;
  const canonical = CANONICAL_SECTIONS.find(s => s.key === section);
  const matches = (heading: string): boolean =>
    canonical ? sectionKeyOf(heading) === canonical.key : heading.trim() === section;

  const headingIdx = lines.findIndex((l, i) => i >= bodyStart && /^##\s/.test(l) && matches(l.replace(/^##\s+/, '')));
  const cleanText = text.replace(/\r\n/g, '\n').trim();
  const block = cleanText ? [cleanText, ''] : [''];

  if (headingIdx !== -1) {
    let end = lines.findIndex((l, i) => i > headingIdx && /^##\s/.test(l));
    if (end === -1) { end = lines.length; }
    lines.splice(headingIdx + 1, end - headingIdx - 1, ...block);
    return lines.join('\n').replace(/\n*$/, '\n').replace(/\n/g, eol);
  }

  const heading = canonical ? canonical.heading : section;
  const order = canonical ? CANONICAL_SECTIONS.indexOf(canonical) : CANONICAL_SECTIONS.length;
  const insertBefore = lines.findIndex((l, i) => {
    if (i < bodyStart || !/^##\s/.test(l)) { return false; }
    const key = sectionKeyOf(l.replace(/^##\s+/, ''));
    return key !== undefined && CANONICAL_SECTIONS.findIndex(s => s.key === key) > order;
  });
  const insertion = [`## ${heading}`, ...block];
  if (insertBefore === -1) { lines.push('', ...insertion); }
  else { lines.splice(insertBefore, 0, ...insertion); }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n*$/, '\n').replace(/\n/g, eol);
}

/**
 * Regenerated index. It depends only on the ADR files — not on the backlog — so
 * item edits never make it stale.
 */
export function renderIndex(register: DecisionRegister): string {
  const rows = register.decisions.map(d => {
    const link = `[${d.id}](${encodeURI(fileNameOf(d.filePath))})`;
    const source = d.source ? `\`${escapeCell(d.source)}\`` : '—';
    return `| ${link} | ${escapeCell(d.title)} | ${d.status}${d.scopeChange ? ' · scope' : ''} | ${d.date ?? '—'} | ${source} | ${d.supersedes.join(', ') || '—'} | ${d.supersededBy.join(', ') || '—'} |`;
  });
  return [
    '<!-- generated by the Open Items Tracker extension — do not edit by hand -->',
    '# Decision register',
    '',
    'One file per decision. Only `supersedes` is stored; the inverse link is derived. The items each decision governs are shown in the Open Items panel.',
    '',
    '| ID | Title | Status | Date | Source | Supersedes | Superseded by |',
    '|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

function fileNameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1];
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, '\\|');
}

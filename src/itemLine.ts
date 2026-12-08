// ── Schema v2 item line model ────────────────────────────────────────────────
// Pure parse/format for backlog lines that carry provenance metadata:
//
//   - [x] ~~**RF-1.1: Title**~~ — `Impl` · ADR-0014 · done (2026-09-17). Note with [links](path).
//   - [ ] **RF-1.2: Title** ♻️ — `Proto` · ADR-0002 → ADR-0014 · Oggi: … → Target: …
//
// Zero I/O and no VS Code imports: shared by the parser, the line transforms and tests.
// v1 lines (no metadata) keep going through the legacy code paths, so their
// formatting is untouched unless the document declares schema v2.

import type { Evidence, ItemStatus, Marker } from './shared/types';

export const SCHEMA_V2_MARKER = '<!-- open-items-schema: v2 -->';

/** Canonical marker order when a line is re-serialized. */
export const MARKERS: readonly Marker[] = ['🔄', '♻️', '🔮', '⛔'];

export interface ItemLineModel {
  checked: boolean;
  text: string;
  markers: Marker[];
  evidence?: Evidence;
  /** ADR segments as written, e.g. `ADR-0001` or `ADR-0002 → ADR-0014`. */
  adrRefs: string[];
  date?: string;
  note?: string;
}

const EVIDENCE_SEG_RE = /^`(Impl|Proto|Spec|TBD)`$/;
const ADR_SEG_RE = /^ADR-\d{4}(?:\s*(?:→|->|,)\s*ADR-\d{4})*$/;
const DONE_SEG_RE = /^done\s*\((\d{4}-\d{2}-\d{2})\)\.?(?:\s+([\s\S]*))?$/i;
const ARROW_RE = /(ADR-\d{4})\s*(?:→|->)\s*(ADR-\d{4})/g;
const ITEM_ID_RE = /^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+(?:\.\d+)*)\s*:/;

/** True when a document declares the v2 schema. */
export function isSchemaV2(content: string | string[]): boolean {
  return typeof content === 'string'
    ? content.includes(SCHEMA_V2_MARKER)
    : content.some(l => l.includes(SCHEMA_V2_MARKER));
}

/** True when a single line carries v2-only metadata, whatever the document schema. */
export function hasV2Metadata(line: string): boolean {
  return /`(Impl|Proto|Spec|TBD)`/.test(line) || /\bADR-\d{4}\b/.test(line) || line.includes('♻') || line.includes('⛔');
}

function findMarkers(s: string): Marker[] {
  const found = new Set<Marker>();
  if (s.includes('🔄')) { found.add('🔄'); }
  if (s.includes('♻')) { found.add('♻️'); }
  if (s.includes('🔮')) { found.add('🔮'); }
  if (s.includes('⛔')) { found.add('⛔'); }
  return MARKERS.filter(m => found.has(m));
}

function stripMarkers(s: string): string {
  return s.replace(/🔄|♻️|♻|🔮|⛔/g, '');
}

/** Parse any checkbox line into the v2 model. Returns null for non-item lines. */
export function parseItemLine(line: string): ItemLineModel | null {
  const box = line.match(/^\s*- \[([ xX])\] ?/);
  if (!box) { return null; }
  const checked = box[1].toLowerCase() === 'x';
  const content = line.slice(box[0].length).trim();

  const dashIdx = content.indexOf(' — ');
  const head = dashIdx >= 0 ? content.slice(0, dashIdx) : content;
  const tail = dashIdx >= 0 ? content.slice(dashIdx + 3).trim() : '';

  const bold = head.match(/\*\*(.+?)\*\*/);
  const text = stripMarkers(bold ? bold[1] : head).replace(/~~|\*\*/g, '').trim();
  const markers = findMarkers(head);

  let evidence: Evidence | undefined;
  const adrRefs: string[] = [];
  let date: string | undefined;
  const noteParts: string[] = [];

  const segments = tail ? tail.split(' · ') : [];
  let i = 0;
  for (; i < segments.length; i++) {
    const seg = segments[i].trim();
    const ev = seg.match(EVIDENCE_SEG_RE);
    if (ev && !evidence) { evidence = ev[1] as Evidence; continue; }
    if (ADR_SEG_RE.test(seg)) { adrRefs.push(seg); continue; }
    const done = seg.match(DONE_SEG_RE);
    if (done) {
      date = done[1];
      if (done[2]) { noteParts.push(done[2].trim()); }
      i++;
    }
    break;
  }
  noteParts.push(...segments.slice(i).map(s => s.trim()));
  const note = noteParts.filter(Boolean).join(' · ') || undefined;

  return { checked, text, markers, evidence, adrRefs, date, note };
}

/** Serialize the model back to a canonical v2 line. */
export function formatItemLine(m: ItemLineModel): string {
  const struck = m.checked || m.markers.includes('⛔');
  const title = struck ? `~~**${m.text}**~~` : `**${m.text}**`;
  const markers = MARKERS.filter(x => m.markers.includes(x));
  let line = `- [${m.checked ? 'x' : ' '}] ${title}${markers.length ? ' ' + markers.join(' ') : ''}`;

  const segs: string[] = [];
  if (m.evidence) { segs.push('`' + m.evidence + '`'); }
  segs.push(...m.adrRefs);
  if (m.checked && m.date) {
    segs.push(`done (${m.date}).` + (m.note ? ' ' + m.note : ''));
  } else if (m.note) {
    segs.push(m.note);
  }
  if (segs.length) { line += ' — ' + segs.join(' · '); }
  return line;
}

/** Lifecycle status derived from the model. `inArchive` = item sits in a 🗄️ module. */
export function statusOf(m: ItemLineModel, inArchive = false): ItemStatus {
  if (inArchive || m.markers.includes('⛔')) { return 'archived'; }
  if (m.markers.includes('♻️')) { return 'rework'; }
  if (m.checked) { return 'done'; }
  if (m.markers.includes('🔮')) { return 'future'; }
  if (m.markers.includes('🔄')) { return 'partial'; }
  return 'open';
}

export function itemIdOf(text: string): string | undefined {
  return text.match(ITEM_ID_RE)?.[1];
}

/** `[from, to]` pairs for every `ADR-x → ADR-y` in the ADR segments. */
export function adrChangesOf(m: ItemLineModel): Array<[string, string]> {
  return m.adrRefs.flatMap(r => [...r.matchAll(ARROW_RE)].map(a => [a[1], a[2]] as [string, string]));
}

/**
 * Consistency problems detectable from the line alone (no filesystem, no ADR register).
 * The full validation — links, ADR status — belongs to the skill's check_open_items.py.
 */
export function issuesOf(m: ItemLineModel, status: ItemStatus, schemaV2: boolean): string[] {
  const issues: string[] = [];
  if (status === 'archived') { return issues; }
  if (schemaV2 && !m.evidence) { issues.push('Missing evidence tag (`Impl` / `Proto` / `Spec` / `TBD`)'); }
  if (m.checked && m.evidence && m.evidence !== 'Impl') { issues.push(`Checked but evidence is \`${m.evidence}\`: [x] requires \`Impl\``); }
  if (m.checked && (m.markers.includes('🔄') || m.markers.includes('♻️'))) { issues.push('Checked items cannot be partial or rework'); }
  if (status === 'rework' && adrChangesOf(m).length === 0) { issues.push('Rework requires an `ADR-old → ADR-new` change'); }
  return issues;
}

// ── Mutations on the model ───────────────────────────────────────────────────

/**
 * Apply a lifecycle status. All markers are lifecycle markers, so the new status replaces them.
 * `done` forces `Impl` evidence in v2 documents: checking the box asserts product implementation.
 */
export function withStatus(m: ItemLineModel, status: ItemStatus, today: string, schemaV2: boolean): ItemLineModel {
  switch (status) {
    case 'done':
      return {
        ...m, checked: true, markers: [], date: m.checked && m.date ? m.date : today,
        evidence: schemaV2 || m.evidence ? 'Impl' : undefined,
      };
    case 'open':     return { ...m, checked: false, markers: [], date: undefined };
    case 'partial':  return { ...m, checked: false, markers: ['🔄'], date: undefined };
    case 'future':   return { ...m, checked: false, markers: ['🔮'], date: undefined };
    case 'rework':   return { ...m, checked: false, markers: ['♻️'], date: undefined };
    case 'archived': return { ...m, checked: false, markers: ['⛔'], date: undefined };
  }
}

/** Setting non-`Impl` evidence on a checked item unchecks it: [x] means implemented in the product. */
export function withEvidence(m: ItemLineModel, evidence: Evidence | undefined): ItemLineModel {
  const next = { ...m, evidence };
  if (next.checked && evidence !== 'Impl') { next.checked = false; next.date = undefined; }
  return next;
}

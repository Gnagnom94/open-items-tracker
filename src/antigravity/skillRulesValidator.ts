// Pure TypeScript port of check_open_items.py + Fail-Fast pre-mutation guardrails
// enforcing all internal rules of the open-items-tracker, call-analyzer, and decision-diary skills.

import * as fs from 'fs';
import * as path from 'path';
import { parseDocument } from '../parser';
import { buildRegister, parseFrontmatter, type DecisionFile } from '../decisions';
import type {
  Decision,
  DecisionRegister,
  Evidence,
  InboxEntry,
  ItemStatus,
  OpenItem,
  ParsedDocument,
} from '../shared/types';

export interface ValidationFinding {
  level: 'error' | 'warning';
  code: string;
  message: string;
  line?: number;
  suggestion?: string;
}

export interface ValidationReport {
  ok: boolean;
  schemaVersion: 1 | 2;
  protoDirs: string[];
  errorCount: number;
  warningCount: number;
  findings: ValidationFinding[];
  stats: ParsedDocument['stats'];
}

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'dist-plugin', 'out', 'build',
  '__pycache__', '.venv', 'venv', 'env', '.next', '.nuxt',
  'coverage', '.pytest_cache', '.mypy_cache', '.vscode-test',
]);

const DEFAULT_PROTO_DIR_NAMES = ['demo', 'mockup', 'mockups', 'prototype', 'poc'];
const MARKDOWN_LINK_RE = /\[[^\]]*\]\((<[^>]+>|[^)\s]+)\)/g;
const ADR_ARROW_RE = /\b(ADR-\d{4})\s*(?:→|->)\s*(ADR-\d{4})\b/g;

export function detectPrototypeDirs(workspaceRoot: string): string[] {
  return DEFAULT_PROTO_DIR_NAMES.filter(name => {
    const full = path.join(workspaceRoot, name);
    try {
      return fs.existsSync(full) && fs.statSync(full).isDirectory();
    } catch {
      return false;
    }
  });
}

export function extractMarkdownLinkTargets(text: string): string[] {
  const targets: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(MARKDOWN_LINK_RE.source, 'g');
  while ((match = re.exec(text)) !== null) {
    const cleaned = match[1].replace(/^<|>$/g, '').trim();
    if (cleaned) {
      targets.push(cleaned);
    }
  }
  return targets;
}

export function normalizeLocalLinkPath(target: string): { relPath?: string; isAbsoluteOrFileUri: boolean } {
  if (/^file:\/\//i.test(target) || /^[A-Za-z]:[\\/]/.test(target) || target.startsWith('/')) {
    return { isAbsoluteOrFileUri: true };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) {
    return { isAbsoluteOrFileUri: false };
  }
  let rel = decodeURIComponent(target.split('#')[0]);
  while (rel.startsWith('./')) {
    rel = rel.slice(2);
  }
  return { relPath: rel || undefined, isAbsoluteOrFileUri: false };
}

function buildWorkspaceFileIndex(workspaceRoot: string): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || !fs.existsSync(dir)) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          walk(path.join(dir, entry.name), depth + 1);
        }
      } else if (entry.isFile()) {
        const rel = path.relative(workspaceRoot, path.join(dir, entry.name)).split(path.sep).join('/');
        const list = index.get(entry.name) ?? [];
        list.push(rel);
        index.set(entry.name, list);
      }
    }
  };
  walk(workspaceRoot, 0);
  return index;
}

function suggestRelocatedFile(relPath: string, fileIndex: Map<string, string[]>): string | undefined {
  const parts = relPath.split('/');
  const baseName = parts[parts.length - 1];
  const candidates = fileIndex.get(baseName);
  if (!candidates || candidates.length === 0) {
    return undefined;
  }
  let best: string[] = [];
  let bestScore = 0;
  for (const cand of candidates) {
    const cParts = cand.split('/');
    let score = 0;
    while (
      score < Math.min(parts.length, cParts.length) &&
      parts[parts.length - 1 - score] === cParts[cParts.length - 1 - score]
    ) {
      score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = [cand];
    } else if (score === bestScore) {
      best.push(cand);
    }
  }
  if (best.length === 1) {
    return `moved to ${best[0]}?`;
  }
  return `candidates: ${best.slice(0, 3).join(', ')}`;
}

function extractGoverningAdrs(adrRefs: readonly string[] | undefined): {
  allAdrs: string[];
  arrows: Array<[string, string]>;
  governing: string[];
} {
  const joined = (adrRefs ?? []).join(' · ');
  const allAdrs = [...new Set(joined.match(/\bADR-\d{4}\b/g) ?? [])];
  const arrows: Array<[string, string]> = [];
  const leftSet = new Set<string>();
  const re = new RegExp(ADR_ARROW_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(joined)) !== null) {
    arrows.push([m[1], m[2]]);
    leftSet.add(m[1]);
  }
  const governing = allAdrs.filter(id => !leftSet.has(id));
  return { allAdrs, arrows, governing };
}

export function validateBacklogWorkspace(options: {
  workspaceRoot: string;
  backlogPath: string;
  decisionFiles: DecisionFile[];
  protoDirs?: string[];
}): ValidationReport {
  const rawText = fs.readFileSync(options.backlogPath, 'utf8');
  const doc = parseDocument(rawText, options.backlogPath);
  const isV2 = doc.schemaVersion === 2;
  const strictLevel: 'error' | 'warning' = isV2 ? 'error' : 'warning';
  const protoDirs = options.protoDirs ?? detectPrototypeDirs(options.workspaceRoot);
  const protoPrefixes = protoDirs.map(d => d.replace(/\/+$/, '') + '/');
  const register = buildRegister(options.decisionFiles, doc.modules);
  const decisionById = new Map<string, Decision>(register.decisions.map(d => [d.id, d]));
  const fileIndex = buildWorkspaceFileIndex(options.workspaceRoot);
  const lines = rawText.split(/\r?\n/);

  const findings: ValidationFinding[] = [];
  const add = (level: 'error' | 'warning', code: string, message: string, line?: number, suggestion?: string): void => {
    findings.push({ level, code, message, line, suggestion });
  };

  if (!isV2) {
    add(
      'warning',
      'SCHEMA',
      `${path.basename(options.backlogPath)} has no '<!-- open-items-schema: v2 -->' marker: v1 backlog.`
    );
  }

  const lineIndexOf = (rawLine: string): number | undefined => {
    const idx = lines.findIndex(l => l === rawLine);
    return idx >= 0 ? idx + 1 : undefined;
  };

  const allEntries: Array<{ item: OpenItem; inArchive: boolean; line?: number }> = [];
  for (const mod of doc.modules) {
    const inArchive = Boolean(mod.isArchive);
    for (const item of mod.items) {
      allEntries.push({ item, inArchive, line: lineIndexOf(item.rawLine) });
    }
    for (const sub of mod.subSections) {
      for (const item of sub.items) {
        allEntries.push({ item, inArchive, line: lineIndexOf(item.rawLine) });
      }
    }
  }

  // Duplicate IDs
  const idCounts = new Map<string, number[]>();
  for (const entry of allEntries) {
    if (entry.item.id) {
      const arr = idCounts.get(entry.item.id) ?? [];
      arr.push(entry.line ?? 0);
      idCounts.set(entry.item.id, arr);
    }
  }
  for (const [id, occurrences] of idCounts.entries()) {
    if (occurrences.length > 1) {
      add('error', 'DUP_ID', `${id} appears ${occurrences.length} times (lines ${occurrences.join(', ')}).`, occurrences[0]);
    }
  }

  const brokenPrefixCounts = new Map<string, number>();

  for (const { item, inArchive, line } of allEntries) {
    const label = item.id ?? item.text.slice(0, 50);
    const isArchived = item.status === 'archived' || inArchive;
    const isRework = item.status === 'rework';
    const isChecked = /^\s*-\s\[[xX]\]/.test(item.rawLine);

    const targets = extractMarkdownLinkTargets(`${item.text} ${item.note ?? ''}`);
    const linkStates: Array<{ rel: string; exists: boolean; isProto: boolean }> = [];

    for (const target of targets) {
      const norm = normalizeLocalLinkPath(target);
      if (norm.isAbsoluteOrFileUri) {
        add('error', 'NON_RELATIVE_LINK', `${label}: link must be project-root-relative, found '${target}'.`, line);
        continue;
      }
      if (!norm.relPath) {
        continue;
      }
      const absTarget = path.join(options.workspaceRoot, norm.relPath);
      const exists = fs.existsSync(absTarget);
      const isProto = protoPrefixes.some(p => norm.relPath!.startsWith(p));
      linkStates.push({ rel: norm.relPath, exists, isProto });
      if (!exists) {
        const hint = suggestRelocatedFile(norm.relPath, fileIndex);
        add('error', 'BROKEN_LINK', `${label}: link target does not exist: ${norm.relPath}`, line, hint);
        const prefix = norm.relPath.split('/').slice(0, 2).join('/');
        brokenPrefixCounts.set(prefix, (brokenPrefixCounts.get(prefix) ?? 0) + 1);
      }
    }

    if (!item.evidence) {
      add(strictLevel, 'NO_EVIDENCE', `${label}: missing evidence tag (\`Impl\` / \`Proto\` / \`Spec\` / \`TBD\`).`, line);
    }
    if (isChecked && !isArchived) {
      if (item.evidence !== 'Impl') {
        add(strictLevel, 'CHECKED_NOT_IMPL', `${label}: [x] requires \`Impl\` evidence (found ${item.evidence ?? 'none'}).`, line);
      }
      if (isRework || item.status === 'partial' || item.rawLine.includes('🔄') || item.rawLine.includes('♻')) {
        add('error', 'CHECKED_INCOMPLETE', `${label}: [x] cannot carry partial or rework markers.`, line);
      }
    }
    if (item.evidence === 'Impl' && !isArchived) {
      const existingLinks = linkStates.filter(s => s.exists);
      if (existingLinks.length === 0) {
        add(strictLevel, 'IMPL_NO_EVIDENCE', `${label}: \`Impl\` without any resolving project link.`, line);
      } else if (protoPrefixes.length > 0 && existingLinks.every(s => s.isProto)) {
        add(strictLevel, 'IMPL_IN_PROTO', `${label}: \`Impl\` links point only inside prototype dir (${protoDirs.join(', ')}). Use \`Proto\`.`, line);
      }
    }

    const { allAdrs, arrows, governing } = extractGoverningAdrs(item.adrRefs);
    if (decisionById.size > 0) {
      for (const adrId of allAdrs) {
        if (!decisionById.has(adrId)) {
          add('error', 'UNKNOWN_ADR', `${label}: references ${adrId}, not found in the decision register.`, line);
        }
      }
      if (allAdrs.length === 0 && !isArchived) {
        add(strictLevel, 'NO_ADR', `${label}: no governing ADR referenced.`, line);
      }
      const knownGoverning = governing.filter(a => decisionById.has(a));
      if (knownGoverning.length > 0 && !isArchived && !isRework) {
        if (!knownGoverning.some(a => decisionById.get(a)!.status === 'accepted')) {
          const states = knownGoverning.map(a => `${a}=${decisionById.get(a)!.status}`).join(', ');
          add('error', 'SUPERSEDED_GOVERNANCE', `${label}: governed only by non-accepted decisions (${states}). Transition to rework or archive.`, line);
        }
      }
    }

    if (isRework && !isArchived) {
      if (arrows.length === 0) {
        add('error', 'REWORK_NO_ARROW', `${label}: rework item requires 'ADR-old -> ADR-new'.`, line);
      } else if (decisionById.size > 0) {
        for (const [, newId] of arrows) {
          const targetAdr = decisionById.get(newId);
          if (targetAdr && targetAdr.status !== 'accepted') {
            add('error', 'REWORK_TARGET_NOT_ACCEPTED', `${label}: rework target ${newId} has status '${targetAdr.status}', expected 'accepted'.`, line);
          }
        }
      }
      const totalArrows = (item.rawLine.match(/→|->/g) ?? []).length;
      if (totalArrows - arrows.length < 1) {
        add('warning', 'REWORK_NO_DELTA', `${label}: rework item lacks an 'Oggi: ... -> Target: ...' delta in the note.`, line);
      }
    }

    if (item.status === 'archived' && !inArchive) {
      add('warning', 'ARCHIVED_OUTSIDE_ARCHIVE', `${label}: archived item is outside the Archivio module.`, line);
    }
  }

  // Register consistency checks
  for (const rawFile of options.decisionFiles) {
    const { fields } = parseFrontmatter(rawFile.content);
    const idMatch = rawFile.path.match(/ADR-\d{4}/);
    const adrId = String(fields.id ?? (idMatch ? idMatch[0] : rawFile.path));
    for (const legacyField of ['superseded_by', 'affects']) {
      if (fields[legacyField] !== undefined && String(fields[legacyField]).trim() !== '') {
        add('warning', 'ADR_LEGACY_FIELD', `${adrId}: '${legacyField}' is derived and must not be written in frontmatter.`);
      }
    }
  }

  for (const adr of register.decisions) {
    if (!['proposed', 'accepted', 'superseded', 'rejected'].includes(adr.status)) {
      add('error', 'ADR_BAD_STATUS', `${adr.id}: invalid status '${adr.status}'.`);
    }
    if (adr.status === 'superseded' && adr.supersededBy.length === 0) {
      add('error', 'ADR_SUPERSEDED_ORPHAN', `${adr.id}: status is 'superseded' but no decision lists it in supersedes.`);
    }
    if (adr.status === 'accepted' && adr.supersededBy.length > 0) {
      add('error', 'ADR_STALE_STATUS', `${adr.id}: status is still 'accepted' although ${adr.supersededBy.join(', ')} supersedes it.`);
    }
    for (const oldId of adr.supersedes) {
      if (!decisionById.has(oldId)) {
        add('error', 'ADR_UNKNOWN_REF', `${adr.id}: supersedes unknown decision ${oldId}.`);
      }
    }
    if (adr.source && !/^[a-z]+:/i.test(adr.source)) {
      const srcPath = path.join(options.workspaceRoot, decodeURIComponent(adr.source));
      if (!fs.existsSync(srcPath)) {
        add('warning', 'ADR_SOURCE_MISSING', `${adr.id}: source file not found: ${adr.source}`);
      }
    }
    if (adr.status === 'accepted' && adr.governs.length === 0) {
      add('warning', 'ADR_GOVERNS_NOTHING', `${adr.id}: accepted decision governs no active backlog item.`);
    }
  }

  if (register.decisions.length === 0 && isV2) {
    add('warning', 'NO_REGISTER', 'No ADR files found in the decision register.');
  }

  for (const [prefix, count] of brokenPrefixCounts.entries()) {
    if (count >= 5) {
      add('warning', 'BROKEN_PREFIX', `${count} broken links share prefix '${prefix}/' (directory may have moved).`);
    }
  }

  const errorCount = findings.filter(f => f.level === 'error').length;
  const warningCount = findings.filter(f => f.level === 'warning').length;

  return {
    ok: errorCount === 0,
    schemaVersion: doc.schemaVersion,
    protoDirs,
    errorCount,
    warningCount,
    findings,
    stats: doc.stats,
  };
}

// ── Fail-Fast Guardrails for Agent Mutations ─────────────────────────────────

export function assertRelativeLinksValid(workspaceRoot: string, textOrNote: string): void {
  for (const target of extractMarkdownLinkTargets(textOrNote)) {
    const norm = normalizeLocalLinkPath(target);
    if (norm.isAbsoluteOrFileUri) {
      throw new Error(
        `Rule violation (NON_RELATIVE_LINK): Link '${target}' uses an absolute path or file:// URI. ` +
        `Use a project-root-relative path instead (e.g. [file.ts](src/file.ts#L10)).`
      );
    }
    if (norm.relPath && !fs.existsSync(path.join(workspaceRoot, norm.relPath))) {
      throw new Error(
        `Rule violation (BROKEN_LINK): Linked path '${norm.relPath}' does not exist in workspace '${workspaceRoot}'. ` +
        `Verify the file path before linking it.`
      );
    }
  }
}

export function assertValidItemUpdate(options: {
  workspaceRoot: string;
  schemaVersion: 1 | 2;
  currentItem: OpenItem;
  register: DecisionRegister;
  nextStatus?: ItemStatus;
  nextEvidence?: Evidence | '';
  nextText?: string;
  nextNote?: string;
  nextAdrRefs?: string[];
}): void {
  const { workspaceRoot, schemaVersion, currentItem, register } = options;
  const finalStatus = options.nextStatus ?? currentItem.status;
  const finalEvidence = options.nextEvidence !== undefined
    ? (options.nextEvidence || undefined)
    : currentItem.evidence;
  const finalText = options.nextText ?? currentItem.text;
  const finalNote = options.nextNote !== undefined ? options.nextNote : (currentItem.note ?? '');
  const finalAdrRefs = options.nextAdrRefs ?? currentItem.adrRefs ?? [];

  if (options.nextText !== undefined) {
    assertRelativeLinksValid(workspaceRoot, options.nextText);
  }
  if (options.nextNote !== undefined && options.nextNote !== '') {
    assertRelativeLinksValid(workspaceRoot, options.nextNote);
  }

  if (schemaVersion !== 2) {
    return;
  }

  const decisionMap = new Map(register.decisions.map(d => [d.id, d]));
  const { allAdrs, governing } = extractGoverningAdrs(finalAdrRefs);

  for (const adrId of allAdrs) {
    if (decisionMap.size > 0 && !decisionMap.has(adrId)) {
      throw new Error(
        `Rule violation (UNKNOWN_ADR): '${adrId}' does not exist in the decision register. ` +
        `Create the ADR first with create_decision before referencing it on an item.`
      );
    }
  }

  // Rule 1: [x] (done) is product truth ONLY -> requires Impl evidence and resolving non-proto link.
  if (finalStatus === 'done') {
    if (finalEvidence !== 'Impl') {
      throw new Error(
        `Rule violation (CHECKED_NOT_IMPL): Marking an item 'done' ([x]) requires evidence='Impl' ` +
        `(current/target evidence is '${finalEvidence ?? 'none'}'). Prototype work stays unchecked with evidence='Proto'.`
      );
    }
  }

  // Rule 2: Never reopen a built item governed by a superseded ADR as plain 'open'.
  const wasBuilt = currentItem.status === 'done' || currentItem.evidence === 'Impl' || currentItem.evidence === 'Proto';
  if (wasBuilt && options.nextStatus === 'open' && decisionMap.size > 0 && governing.length > 0) {
    const allSuperseded = governing.every(id => decisionMap.get(id)?.status === 'superseded');
    if (allSuperseded) {
      throw new Error(
        `Rule violation (NEVER_REOPEN_SUPERSEDED): Item '${currentItem.id ?? currentItem.text}' was built under ` +
        `a superseded decision (${governing.join(', ')}). Never reopen it as plain 'open': transition it to ` +
        `'rework' with 'ADR-old -> ADR-new' and an 'Oggi: ... -> Target: ...' delta so existing code to undo stays visible.`
      );
    }
  }

  // Downgrade rule: status going down (done -> open/partial, or Impl -> Spec/TBD) requires a note reason.
  const statusDowngraded = currentItem.status === 'done' && (finalStatus === 'open' || finalStatus === 'partial');
  const evidenceDowngraded = currentItem.evidence === 'Impl' && (finalEvidence === 'Spec' || finalEvidence === 'TBD');
  if ((statusDowngraded || evidenceDowngraded) && !finalNote.trim()) {
    throw new Error(
      `Rule violation (DOWNGRADE_NEEDS_REASON): Downgrading an item's status or Impl evidence requires ` +
      `providing a brief dated explanation in 'note'.`
    );
  }

  // Rule 1b: Impl evidence requires at least one resolving link outside prototype dirs.
  if (finalEvidence === 'Impl' && finalStatus !== 'archived') {
    const protoDirs = detectPrototypeDirs(workspaceRoot);
    const protoPrefixes = protoDirs.map(d => d.replace(/\/+$/, '') + '/');
    const links = extractMarkdownLinkTargets(`${finalText} ${finalNote}`);
    const validLinks = links
      .map(t => normalizeLocalLinkPath(t).relPath)
      .filter((rel): rel is string => Boolean(rel && fs.existsSync(path.join(workspaceRoot, rel))));

    if (validLinks.length === 0) {
      throw new Error(
        `Rule violation (IMPL_NO_EVIDENCE): Setting evidence='Impl' requires at least one resolving ` +
        `project-root-relative markdown link (e.g. [service.ts](src/service.ts)) in the item title or note.`
      );
    }
    if (protoPrefixes.length > 0 && validLinks.every(rel => protoPrefixes.some(p => rel.startsWith(p)))) {
      throw new Error(
        `Rule violation (IMPL_IN_PROTO): All resolving links point inside prototype directories (${protoDirs.join(', ')}). ` +
        `Use evidence='Proto' instead of 'Impl'.`
      );
    }
  }
}

export function assertCanDeleteItem(schemaVersion: 1 | 2, item: OpenItem, forceDelete = false): void {
  if (schemaVersion === 2 && !forceDelete && (item.id || item.evidence === 'Impl' || item.evidence === 'Proto' || (item.adrRefs && item.adrRefs.length > 0))) {
    throw new Error(
      `Rule violation (ARCHIVE_INSTEAD_OF_DELETE): In Schema v2, tracked requirements ('${item.id ?? item.text}') ` +
      `must not be deleted when obsolete or absorbed. Call 'archive_item' instead to move it to the Archivio section with provenance.`
    );
  }
}

export function assertValidDecisionMutation(options: {
  workspaceRoot: string;
  register: DecisionRegister;
  action: 'create' | 'update_field' | 'update_section' | 'supersede';
  targetDecision?: Decision;
  field?: string;
  value?: unknown;
  section?: string;
  source?: string;
  supersedes?: string[];
}): void {
  const { workspaceRoot, register, action, targetDecision } = options;
  const decisionMap = new Map(register.decisions.map(d => [d.id, d]));

  if (options.source && !/^[a-z]+:/i.test(options.source)) {
    const absSource = path.join(workspaceRoot, decodeURIComponent(options.source));
    if (!fs.existsSync(absSource)) {
      throw new Error(
        `Rule violation (ADR_SOURCE_MISSING): Source document '${options.source}' does not exist in workspace.`
      );
    }
  }

  for (const supId of options.supersedes ?? []) {
    if (!decisionMap.has(supId)) {
      throw new Error(`Rule violation (ADR_UNKNOWN_REF): Referenced superseded ADR '${supId}' does not exist.`);
    }
  }

  if (action === 'update_field' && targetDecision) {
    if (options.field === 'superseded_by' || options.field === 'affects') {
      throw new Error(
        `Rule violation (ADR_DERIVED_FIELD): '${options.field}' is derived automatically and must never be written.`
      );
    }
    if (options.field === 'status' && options.value === 'superseded' && targetDecision.supersededBy.length === 0) {
      throw new Error(
        `Rule violation (ADR_SUPERSEDED_ORPHAN): Do not set status='superseded' manually without a superseding ADR. ` +
        `Call 'supersede_decision' so the replacement ADR and governed items are updated atomically.`
      );
    }
  }

  if (action === 'update_section' && targetDecision) {
    const secNorm = (options.section ?? '').trim().toLowerCase();
    const isDecisionSection = secNorm === 'decision' || secNorm === 'decisione';
    if (isDecisionSection && (targetDecision.status === 'accepted' || targetDecision.status === 'superseded')) {
      throw new Error(
        `Rule violation (IMMUTABLE_ACCEPTED_DECISION): '${targetDecision.id}' has status '${targetDecision.status}'. ` +
        `Never rewrite the 'Decisione' section of an accepted or superseded ADR: record partial clarifications in 'notes' ` +
        `or create a new ADR via 'supersede_decision'.`
      );
    }
  }
}

export function assertValidInboxOperation(
  entry: InboxEntry,
  action: 'import' | 'link' | 'discard',
  allowSimilar = false
): void {
  if (entry.linkedItemId) {
    throw new Error(
      `Rule violation (INBOX_ALREADY_HANDLED): Inbox entry '${entry.key}' is already linked to '${entry.linkedItemId}'.`
    );
  }
  if (entry.discarded) {
    throw new Error(
      `Rule violation (INBOX_ALREADY_DISCARDED): Inbox entry '${entry.key}' was already discarded in '${entry.sourcePath}'.`
    );
  }
  if (action === 'import' && !allowSimilar && entry.similarItemId && (entry.similarity ?? 0) >= 0.7) {
    const pct = Math.round((entry.similarity ?? 0) * 100);
    throw new Error(
      `Rule violation (POSSIBLE_DUPLICATE_IMPORT): Inbox entry is ${pct}% similar to existing item '${entry.similarItemId}'. ` +
      `Use 'link_inbox_item' to link to '${entry.similarItemId}', or pass allowSimilar=true after confirming it is distinct work.`
    );
  }
}

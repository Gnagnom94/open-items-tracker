import type { ItemStatus, OpenItem, SubSection, Module, ParsedDocument, Evidence } from './shared/types';
import {
  isSchemaV2, hasV2Metadata, parseItemLine, statusOf, itemIdOf, issuesOf,
} from './itemLine';

// Re-export for backward compatibility
export type { ItemStatus, OpenItem, SubSection, Module, ParsedDocument };

function parseItem(line: string): OpenItem | null {
  if (!line.startsWith('- [x]') && !line.startsWith('- [ ]')) { return null; }

  const isDone = line.startsWith('- [x]');
  const content = line.slice(5).trim();

  if (isDone) {
    const textMatch = content.match(/~~\*\*(.+?)\*\*~~/);
    const dateMatch = content.match(/\((\d{4}-\d{2}-\d{2})\)/);
    const noteMatch = content.match(/~~\*\*.+?\*\*~~\s*[—–]\s*done\s*\([^)]*\)\.\s*(.*)/i);
    const note = noteMatch && noteMatch[1].trim() ? noteMatch[1].trim() : undefined;
    return {
      rawLine: line,
      text: textMatch ? textMatch[1] : content.replace(/~~|\*\*/g, '').replace(/[—–].*$/, '').trim(),
      status: 'done',
      date: dateMatch?.[1],
      note,
    };
  }

  const isPartial = content.includes('🔄');
  const isFuture = content.includes('🔮') || /future\s*phase/i.test(content);
  const boldMatch = content.match(/\*\*(.+?)\*\*/);
  const dashIdx = content.indexOf(' — ');
  let note = dashIdx >= 0 ? content.slice(dashIdx + 3).trim() : undefined;
  if (note) { note = note.replace(/🔄|🔮/g, '').trim() || undefined; }
  let text = boldMatch ? boldMatch[1] : dashIdx >= 0 ? content.slice(0, dashIdx) : content;
  text = text.replace(/🔄|🔮/g, '').replace(/\*\*/g, '').trim();

  return { rawLine: line, text, status: isFuture ? 'future' : isPartial ? 'partial' : 'open', note };
}

/** Schema v2 item: provenance metadata is split out of the note. */
function parseItemV2(line: string, inArchive: boolean, schemaV2: boolean): OpenItem | null {
  if (!line.startsWith('- [x]') && !line.startsWith('- [ ]')) { return null; }
  const m = parseItemLine(line)!;
  const status = statusOf(m, inArchive);
  const item: OpenItem = { rawLine: line, text: m.text, status };
  if (m.note) { item.note = m.note; }
  if (m.date) { item.date = m.date; }
  const id = itemIdOf(m.text);
  if (id) { item.id = id; }
  if (m.evidence) { item.evidence = m.evidence; }
  if (m.adrRefs.length) { item.adrRefs = m.adrRefs; }
  const issues = issuesOf(m, status, schemaV2);
  if (issues.length) { item.issues = issues; }
  return item;
}

function flatItems(mod: Module): OpenItem[] {
  return [...mod.items, ...mod.subSections.flatMap(s => s.items)];
}

export function parseDocument(content: string, filePath?: string): ParsedDocument {
  const lines = content.split('\n');
  const schemaV2 = isSchemaV2(content);
  const modules: Module[] = [];
  let currentModule: Module | null = null;
  let currentSubSection: SubSection | null = null;
  let lastUpdated: string | undefined;

  for (const line of lines) {
    const luMatch = line.match(/(?:Last updated|Ultimo aggiornamento)\s*(?::\*\*|\*\*:|:)\s*(\d{4}-\d{2}-\d{2})/i);
    if (luMatch) { lastUpdated = luMatch[1]; continue; }

    if (line.startsWith('## ')) {
      currentSubSection = null;
      const title = line.slice(3).trim();
      currentModule = { rawLine: line, title, context: '', subSections: [], items: [] };
      if (title.includes('🗄')) { currentModule.isArchive = true; }
      modules.push(currentModule);
      continue;
    }

    if (line.startsWith('### ')) {
      currentSubSection = { rawLine: line, title: line.slice(4).trim(), items: [] };
      currentModule?.subSections.push(currentSubSection);
      continue;
    }

    if (line.startsWith('- [')) {
      const inArchive = !!currentModule?.isArchive;
      const item = schemaV2 || inArchive || hasV2Metadata(line)
        ? parseItemV2(line, inArchive, schemaV2)
        : parseItem(line);
      if (item) {
        if (currentSubSection) { currentSubSection.items.push(item); }
        else if (currentModule) { currentModule.items.push(item); }
      }
      continue;
    }

    if (
      currentModule && !currentSubSection &&
      line.trim() && !line.startsWith('#') && !line.startsWith('-') && line.trim() !== '---'
    ) {
      currentModule.context += (currentModule.context ? ' ' : '') + line.trim();
    }
  }

  return {
    lastUpdated, filePath, modules,
    schemaVersion: schemaV2 ? 2 : 1,
    stats: computeStats(modules.flatMap(flatItems), schemaV2),
  };
}

/**
 * Coverage rules.
 * v1: done / all items (unchanged from earlier releases).
 * v2: done with `Impl` evidence / items that are neither future nor archived —
 *     a checked box backed by prototype evidence never counts as implemented.
 */
function computeStats(allItems: OpenItem[], schemaV2: boolean): ParsedDocument['stats'] {
  const count = (s: ItemStatus) => allItems.filter(i => i.status === s).length;
  const done = count('done');
  const future = count('future');
  const archived = count('archived');

  const counted = schemaV2 ? allItems.length - future - archived : allItems.length;
  const completed = schemaV2
    ? allItems.filter(i => i.status === 'done' && i.evidence === 'Impl').length
    : done;

  const evidence: Record<Evidence | 'none', number> = { Impl: 0, Proto: 0, Spec: 0, TBD: 0, none: 0 };
  for (const i of allItems) {
    if (i.status === 'future' || i.status === 'archived' || i.status === 'rework') { continue; }
    evidence[i.evidence ?? 'none']++;
  }

  return {
    total: allItems.length,
    done,
    open: count('open'),
    partial: count('partial'),
    future,
    rework: count('rework'),
    archived,
    counted,
    completed,
    pct: counted > 0 ? Math.round(completed / counted * 100) : 0,
    evidence,
    issues: allItems.filter(i => i.issues).length,
  };
}

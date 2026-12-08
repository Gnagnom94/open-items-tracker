// Granular, domain-independent MCP tools for Open Items Tracker:
// - Domain 1: Items (list_items, get_item, create_item, update_item, archive_item, manage_structure)
// - Domain 2: Decisions / ADRs (list_decisions, get_decision, create_decision, update_decision, supersede_decision)
// - Domain 3: Inbox (list_inbox, import_inbox_item, link_inbox_item, discard_inbox_item)
// - Cross-domain: open_tracker_panel, get_backlog_status, validate_backlog
// - App-only UI RPCs: app_get_snapshot, app_wait_events, app_dispatch_action, app_resolve_link

import * as fs from 'fs';
import * as path from 'path';
import { parseDocument } from '../parser';
import { nextItemId } from '../webview/inboxView';
import type {
  ActivityDomain,
  Evidence,
  ItemStatus,
  Module,
  PanelTab,
  ParsedDocument,
  UiFocus,
} from '../shared/types';
import { fileUriToFsPath, fsPathToFileUri, isPathWithinRoots } from './fsStore';
import {
  assertCanDeleteItem,
  assertRelativeLinksValid,
  assertValidDecisionMutation,
  assertValidInboxOperation,
  assertValidItemUpdate,
  extractMarkdownLinkTargets,
  normalizeLocalLinkPath,
  validateBacklogWorkspace,
} from './skillRulesValidator';
import type { McpToolDefinition, McpToolResult } from './stdioServer';
import type { StagedPieceInput } from './stagedContextStore';
import { MCP_APP_RESOURCE_URI } from './trackerMcpResources';
import { flattenDocumentItems, resolveItemRawLine, type TrackerSession } from './trackerSession';

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

const PANEL_LAUNCHER_META = {
  ui: {
    resourceUri: MCP_APP_RESOURCE_URI,
    visibility: ['model', 'app'],
  },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'Open Items' },
      { type: 'global', title: 'Open Items' },
    ],
  },
};

function resolveParentHeaderRawLine(
  doc: ParsedDocument,
  options: { parentRawLine?: string; moduleTitle?: string; subSectionTitle?: string }
): string | undefined {
  if (options.parentRawLine) {
    return options.parentRawLine;
  }
  const modQuery = (options.moduleTitle ?? '').trim().toLowerCase();
  if (!modQuery) {
    return undefined;
  }
  const mod: Module | undefined = doc.modules.find(m => m.title.toLowerCase() === modQuery)
    ?? doc.modules.find(m => m.title.toLowerCase().includes(modQuery));
  if (!mod) {
    return undefined;
  }
  const subQuery = (options.subSectionTitle ?? '').trim().toLowerCase();
  if (!subQuery) {
    return mod.rawLine;
  }
  const sub = mod.subSections.find(s => s.title.toLowerCase() === subQuery)
    ?? mod.subSections.find(s => s.title.toLowerCase().includes(subQuery));
  return sub ? sub.rawLine : undefined;
}

export function resolveSafeFileUriForApp(
  session: TrackerSession,
  workspaceInputs: readonly string[],
  backlogPath: string | undefined,
  target: string
): { ok: boolean; error?: string; uri?: string; startLine?: number; endLine?: number } {
  if (!target.trim()) {
    return { ok: false, error: 'Missing link target.' };
  }
  const ctx = session.resolveContext(workspaceInputs, backlogPath);
  const allowedRoots: string[] = [...ctx.workspaceRoots];
  if (ctx.backlogPath) {
    allowedRoots.push(path.dirname(ctx.backlogPath));
  }
  if (allowedRoots.length === 0) {
    return { ok: false, error: 'No active workspace available.' };
  }

  let rawPath = target.trim();
  let startLine: number | undefined;
  let endLine: number | undefined;
  const hashIdx = rawPath.indexOf('#');
  if (hashIdx > 0) {
    const fragment = rawPath.slice(hashIdx + 1);
    rawPath = rawPath.slice(0, hashIdx);
    const lineMatch = fragment.match(/^L(\d+)(?:-L?(\d+))?$/);
    if (lineMatch) {
      startLine = parseInt(lineMatch[1], 10);
      endLine = lineMatch[2] ? parseInt(lineMatch[2], 10) : startLine;
    }
  }

  let candidateFsPath: string | undefined;
  if (rawPath.startsWith('file://')) {
    candidateFsPath = fileUriToFsPath(rawPath);
  } else if (path.isAbsolute(rawPath)) {
    candidateFsPath = path.resolve(rawPath);
  } else {
    const baseRoot = ctx.owningRoot ?? ctx.workspaceRoots[0] ?? (ctx.backlogPath ? path.dirname(ctx.backlogPath) : undefined);
    if (baseRoot) {
      candidateFsPath = path.resolve(baseRoot, rawPath);
    }
  }

  if (!candidateFsPath || !isPathWithinRoots(candidateFsPath, allowedRoots)) {
    return { ok: false, error: 'Refused to open path outside the active workspace.' };
  }
  if (!fs.existsSync(candidateFsPath) || !fs.statSync(candidateFsPath).isFile()) {
    return { ok: false, error: `File not found: ${rawPath}` };
  }
  const realAllowed = allowedRoots.filter(r => fs.existsSync(r)).map(r => fs.realpathSync(r));
  const realTarget = fs.realpathSync(candidateFsPath);
  if (!isPathWithinRoots(realTarget, realAllowed)) {
    return { ok: false, error: 'Refused to open symlink pointing outside the active workspace.' };
  }
  return { ok: true, uri: fsPathToFileUri(realTarget), startLine, endLine };
}

export function createTrackerMcpTools(session: TrackerSession): McpToolDefinition[] {
  const runWithActivity = async <T>(
    meta: {
      domain: ActivityDomain;
      tool: string;
      workspaceRoot?: string;
      targetLabel?: string;
      startSummary: string;
      doneSummary: (res: T) => { summary: string; focus?: UiFocus; targetLabel?: string };
    },
    fn: () => Promise<T>
  ): Promise<T> => {
    session.activityBus.emitActivity({
      phase: 'start',
      domain: meta.domain,
      tool: meta.tool,
      summary: meta.startSummary,
      workspaceRoot: meta.workspaceRoot,
      targetLabel: meta.targetLabel,
    });
    try {
      const out = await fn();
      const info = meta.doneSummary(out);
      session.activityBus.emitActivity({
        phase: 'done',
        domain: meta.domain,
        tool: meta.tool,
        summary: info.summary,
        workspaceRoot: meta.workspaceRoot,
        targetLabel: info.targetLabel ?? meta.targetLabel,
        focus: info.focus,
      });
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.activityBus.emitActivity({
        phase: 'rejected',
        domain: meta.domain,
        tool: meta.tool,
        summary: `Blocked: ${msg}`,
        workspaceRoot: meta.workspaceRoot,
        targetLabel: meta.targetLabel,
        error: msg,
      });
      throw err;
    }
  };

  return [
    // ── Panel Launcher & Overview ────────────────────────────────────────────
    {
      name: 'open_tracker_panel',
      title: 'Open Items',
      description: 'Open or update the interactive Open Items Tracker panel (Items, Decisions, Inbox, 2D Map) and optionally focus a specific tab, item, ADR, or 2D provenance graph node.',
      _meta: PANEL_LAUNCHER_META,
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Optional workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          tab: { type: 'string', enum: ['items', 'decisions', 'inbox', 'map'], description: 'Tab to focus.' },
          itemId: { type: 'string', description: 'Optional item ID to scroll to and highlight.' },
          decisionId: { type: 'string', description: 'Optional ADR ID to open in Decisions.' },
          graphNodeId: { type: 'string', description: 'Optional provenance graph node ID to focus in the 2D Map tab (e.g. item:RF-1.2, decision:ADR-0003, source:docs/calls/..., inbox:...).' },
        },
      },
      handler: async (args): Promise<McpToolResult> => {
        const wsInputs = args.workspaceRoot ? [String(args.workspaceRoot)] : [];
        const focus: UiFocus | undefined = (args.tab || args.itemId || args.decisionId || args.graphNodeId)
          ? {
              tab: (args.tab as PanelTab | undefined) ?? (args.graphNodeId ? 'map' : undefined),
              itemId: args.itemId ? String(args.itemId) : undefined,
              decisionId: args.decisionId ? String(args.decisionId) : undefined,
              graphNodeId: args.graphNodeId ? String(args.graphNodeId) : undefined,
            }
          : undefined;
        const snap = await session.computeSnapshot({
          workspaceInputs: wsInputs,
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
          focus,
        });
        if (focus) {
          session.activityBus.emitActivity({
            phase: 'done',
            domain: 'panel',
            tool: 'open_tracker_panel',
            summary: `Focused ${focus.graphNodeId ?? focus.decisionId ?? focus.itemId ?? focus.tab}`,
            workspaceRoot: snap.owningRoot,
            focus,
          });
        }
        const summary = snap.hasFile && snap.snapshot
          ? `Open Items (${snap.backlogPath}): ${snap.snapshot.data.stats.completed}/${snap.snapshot.data.stats.counted} implemented (${snap.snapshot.data.stats.pct}%), ${snap.snapshot.register?.decisions.length ?? 0} ADRs.`
          : 'Open Items panel opened (select or generate an open-items.md backlog).';
        return {
          content: [{ type: 'text', text: summary }],
          structuredContent: {
            workspaceRoot: snap.owningRoot,
            backlogPath: snap.backlogPath,
            focus,
            latestSeq: session.activityBus.latestSeq,
          },
        };
      },
    },

    {
      name: 'get_backlog_status',
      description: 'Return parsed summary statistics, schema version, validation issue counts, unknown ADR references, pending inbox count, and Git diff summary for open-items.md.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Absolute path or file:// URI of the workspace root.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const snap = await session.computeSnapshot({
          workspaceInputs: [String(args.workspaceRoot ?? '')],
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
        });
        if (!snap.hasFile || !snap.snapshot) {
          return {
            ok: false,
            hasFile: false,
            candidates: snap.candidates,
            error: 'No open-items.md found in workspace.',
          };
        }
        const s = snap.snapshot;
        const decisions = s.register?.decisions ?? [];
        const inbox = s.inbox ?? [];
        return {
          ok: true,
          backlogPath: snap.backlogPath,
          schemaVersion: s.data.schemaVersion,
          lastUpdated: s.data.lastUpdated,
          stats: s.data.stats,
          modulesCount: s.data.modules.length,
          decisionsCount: decisions.length,
          decisionIssuesCount: decisions.filter(d => d.issues.length > 0).length,
          unknownAdrRefs: s.register?.unknownRefs ?? {},
          pendingInboxCount: inbox.filter(e => !e.linkedItemId && !e.discarded).length,
          git: {
            isRepo: s.gitState.isRepo,
            status: s.gitState.status,
            stats: s.gitState.stats,
          },
        };
      },
    },

    {
      name: 'validate_backlog',
      description: 'Run full Schema v2 and Decision Register validation (broken links with relocation hints, checkbox/Impl consistency, superseded governance, rework arrows/deltas, duplicate IDs, ADR orphan/stale checks).',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Absolute path or file:// URI of the workspace root.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          protoDirs: { type: 'array', items: { type: 'string' }, description: 'Optional prototype directory names.' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const wsRootRaw = String(args.workspaceRoot ?? '');
        const ctx = session.resolveContext([wsRootRaw], args.backlogPath ? String(args.backlogPath) : undefined);
        if (!ctx.backlogPath || !ctx.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        return runWithActivity(
          {
            domain: 'validation',
            tool: 'validate_backlog',
            workspaceRoot: ctx.owningRoot,
            startSummary: 'Validating backlog, links, and ADR register...',
            doneSummary: (rep) => ({
              summary: `Validation complete: ${rep.errorCount} error(s), ${rep.warningCount} warning(s)`,
            }),
          },
          async () => {
            const decisionFiles = session.readRawRegisterFiles(ctx.backlogPath!, ctx.owningRoot);
            return validateBacklogWorkspace({
              workspaceRoot: ctx.owningRoot!,
              backlogPath: ctx.backlogPath!,
              decisionFiles,
              protoDirs: Array.isArray(args.protoDirs) ? args.protoDirs.map(String) : undefined,
            });
          }
        );
      },
    },

    {
      name: 'get_selected_context',
      description: 'Read the @ pieces and Implementation-Plan-style user comments currently staged in the Open Items Side Pane for this workspace or conversation.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          conversationId: { type: 'string', description: 'Optional conversation ID.' },
        },
      },
      handler: async (args) => {
        const bundle = session.stagedContextStore.getBundle(
          args.conversationId ? String(args.conversationId) : undefined,
          args.workspaceRoot ? String(args.workspaceRoot) : undefined
        );
        if (!bundle || (bundle.entries.length === 0 && bundle.draftEntries.length === 0)) {
          return { ok: true, hasSelection: false, pinned: false, entries: [], draftEntries: [] };
        }
        return {
          ok: true,
          hasSelection: true,
          pinned: bundle.pinned,
          workspaceRoot: bundle.workspaceRoot,
          backlogPath: bundle.backlogPath,
          entries: bundle.entries,
          draftEntries: bundle.draftEntries,
        };
      },
    },

    // ── Domain 1: Items (Granular & Independent) ─────────────────────────────
    {
      name: 'list_items',
      description: 'Filter and search backlog items independently by status, evidence, module, governing ADR, text query, or consistency issues.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          status: { type: 'string', enum: ['open', 'partial', 'rework', 'future', 'done', 'archived'] },
          evidence: { type: 'string', enum: ['Impl', 'Proto', 'Spec', 'TBD', 'none'] },
          module: { type: 'string', description: 'Substring match on module or sub-section title.' },
          adrId: { type: 'string', description: 'Filter items referencing an ADR id (e.g. ADR-0003).' },
          query: { type: 'string', description: 'Case-insensitive search across id, title, and note.' },
          onlyWithIssues: { type: 'boolean', description: 'Return only items with line-level issues.' },
          limit: { type: 'number', description: 'Max items to return (default 200).' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const ctx = session.resolveContext(
          [String(args.workspaceRoot ?? '')],
          args.backlogPath ? String(args.backlogPath) : undefined
        );
        if (!ctx.backlogPath || !fs.existsSync(ctx.backlogPath)) {
          throw new Error('No open-items.md found in workspace.');
        }
        const doc = parseDocument(fs.readFileSync(ctx.backlogPath, 'utf8'), ctx.backlogPath);
        const statusFilter = args.status ? String(args.status) : undefined;
        const evidenceFilter = args.evidence ? String(args.evidence) : undefined;
        const modFilter = args.module ? String(args.module).toLowerCase() : undefined;
        const adrFilter = args.adrId ? String(args.adrId).toUpperCase() : undefined;
        const textFilter = args.query ? String(args.query).toLowerCase() : undefined;
        const onlyIssues = args.onlyWithIssues === true;
        const limit = Math.max(1, Math.min(1000, Number(args.limit) || 200));

        const matched = flattenDocumentItems(doc).filter(({ item, moduleTitle, subSectionTitle }) => {
          if (statusFilter && item.status !== statusFilter) {
            return false;
          }
          if (evidenceFilter && (item.evidence ?? 'none') !== evidenceFilter) {
            return false;
          }
          if (modFilter && !`${moduleTitle} ${subSectionTitle ?? ''}`.toLowerCase().includes(modFilter)) {
            return false;
          }
          if (adrFilter && !(item.adrRefs ?? []).join(' ').toUpperCase().includes(adrFilter)) {
            return false;
          }
          if (textFilter && !`${item.id ?? ''} ${item.text} ${item.note ?? ''}`.toLowerCase().includes(textFilter)) {
            return false;
          }
          if (onlyIssues && (!item.issues || item.issues.length === 0)) {
            return false;
          }
          return true;
        });

        return {
          totalMatched: matched.length,
          items: matched.slice(0, limit).map(({ item, moduleTitle, subSectionTitle }) => ({
            id: item.id,
            text: item.text,
            status: item.status,
            evidence: item.evidence,
            adrRefs: item.adrRefs,
            note: item.note,
            date: item.date,
            issues: item.issues,
            module: moduleTitle,
            subSection: subSectionTitle,
            rawLine: item.rawLine,
          })),
        };
      },
    },

    {
      name: 'get_item',
      description: 'Inspect a single backlog item in full detail, including resolved vs broken file links and the status of each referenced ADR.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          itemId: { type: 'string', description: 'Item ID (e.g. RF-1.2).' },
          rawLine: { type: 'string', description: 'Exact markdown line when itemId is absent.' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const snap = await session.computeSnapshot({
          workspaceInputs: [String(args.workspaceRoot ?? '')],
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
        });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const targetRaw = resolveItemRawLine(snap.snapshot.data, {
          itemId: args.itemId ? String(args.itemId) : undefined,
          rawLine: args.rawLine ? String(args.rawLine) : undefined,
        });
        const entry = flattenDocumentItems(snap.snapshot.data).find(e => e.item.rawLine === targetRaw);
        if (!entry) {
          throw new Error(`Item not found: ${String(args.itemId ?? args.rawLine ?? '')}`);
        }
        const links = extractMarkdownLinkTargets(`${entry.item.text} ${entry.item.note ?? ''}`).map(target => {
          const norm = normalizeLocalLinkPath(target);
          const exists = norm.relPath ? fs.existsSync(path.join(snap.owningRoot!, norm.relPath)) : false;
          return { target, relativePath: norm.relPath, exists };
        });
        const decisions = (snap.snapshot.register?.decisions ?? []).filter(d =>
          (entry.item.adrRefs ?? []).some(r => r.includes(d.id))
        );
        return {
          ok: true,
          module: entry.moduleTitle,
          subSection: entry.subSectionTitle,
          item: entry.item,
          links,
          referencedDecisions: decisions.map(d => ({ id: d.id, title: d.title, status: d.status, date: d.date })),
        };
      },
    },

    {
      name: 'create_item',
      description: 'Create a single item in a module or sub-section (auto-assigning the next sequential ID if omitted) with Fail-Fast Schema v2 validation.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          moduleTitle: { type: 'string', description: 'Target module title.' },
          subSectionTitle: { type: 'string', description: 'Optional target sub-section title.' },
          parentRawLine: { type: 'string', description: 'Optional exact ## or ### header line.' },
          itemId: { type: 'string', description: 'Optional explicit requirement ID (auto-computed if omitted).' },
          title: { type: 'string', description: 'Item title (without ID prefix).' },
          evidence: { type: 'string', enum: ['Impl', 'Proto', 'Spec', 'TBD'], description: 'Evidence tag (default Spec in v2).' },
          adrRefs: { type: 'array', items: { type: 'string' }, description: 'Governing ADR IDs (e.g. ["ADR-0001"]).' },
          note: { type: 'string', description: 'Optional descriptive note with project-root-relative markdown links.' },
        },
        required: ['workspaceRoot', 'title'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot || !snap.backlogPath) {
          throw new Error('No open-items.md found in workspace.');
        }

        const doc = snap.snapshot.data;
        const parentRawLine = resolveParentHeaderRawLine(doc, {
          parentRawLine: args.parentRawLine ? String(args.parentRawLine) : undefined,
          moduleTitle: args.moduleTitle ? String(args.moduleTitle) : undefined,
          subSectionTitle: args.subSectionTitle ? String(args.subSectionTitle) : undefined,
        });
        if (!parentRawLine) {
          throw new Error('Target module or sub-section not found for create_item.');
        }
        const owningModule = doc.modules.find(
          m => m.rawLine === parentRawLine || m.subSections.some(s => s.rawLine === parentRawLine)
        );
        const assignedId = args.itemId
          ? String(args.itemId).trim()
          : (owningModule ? nextItemId(owningModule) || undefined : undefined);

        const title = String(args.title).trim();
        const evidence = (args.evidence ? String(args.evidence) : (doc.schemaVersion === 2 ? 'Spec' : undefined)) as Evidence | undefined;
        const adrRefs = Array.isArray(args.adrRefs) ? args.adrRefs.map(String) : [];
        const note = args.note ? String(args.note) : undefined;
        const label = assignedId ?? title;

        return runWithActivity(
          {
            domain: 'items',
            tool: 'create_item',
            workspaceRoot: snap.owningRoot,
            targetLabel: label,
            startSummary: `Creating item ${label}...`,
            doneSummary: () => ({
              summary: `Created item ${label}`,
              targetLabel: label,
              focus: { tab: 'items', itemId: label, highlightLabel: `Created ${label}` },
            }),
          },
          async () => {
            if (assignedId && flattenDocumentItems(doc).some(e => e.item.id === assignedId)) {
              throw new Error(`Rule violation (DUP_ID): Item ID '${assignedId}' already exists in backlog.`);
            }
            assertValidItemUpdate({
              workspaceRoot: snap.owningRoot!,
              schemaVersion: doc.schemaVersion,
              currentItem: { text: title, status: 'open', rawLine: '' },
              register: snap.snapshot!.register ?? { decisions: [], unknownRefs: {} },
              nextStatus: 'open',
              nextEvidence: evidence ?? '',
              nextText: title,
              nextNote: note,
              nextAdrRefs: adrRefs,
            });
            const res = await session.executeCommand(wsInputs, {
              command: 'createDetailedItem',
              parentRawLine,
              itemId: assignedId,
              title,
              evidence,
              adrRefs,
              note,
            }, explicitBacklogPath);
            if (!res.ok) {
              throw new Error(res.error ?? 'Failed to create item.');
            }
            return { ok: true, itemId: assignedId, title };
          }
        );
      },
    },

    {
      name: 'update_item',
      description: 'Update status, evidence, title, note, ADR references, or rework transition on a single backlog item with strict Fail-Fast validation of all skill rules.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          itemId: { type: 'string', description: 'Target item ID (e.g. RF-1.2).' },
          rawLine: { type: 'string', description: 'Exact markdown line when itemId is absent.' },
          status: { type: 'string', enum: ['open', 'partial', 'rework', 'future', 'done'], description: 'New item status (use archive_item for archived).' },
          evidence: { type: 'string', enum: ['Impl', 'Proto', 'Spec', 'TBD', ''] },
          title: { type: 'string', description: 'Updated bold title (include ID: prefix if item has an ID).' },
          note: { type: 'string', description: 'Updated descriptive note (empty string clears it).' },
          adrRefs: { type: 'array', items: { type: 'string' }, description: 'Updated ADR reference segments.' },
          reworkFromAdr: { type: 'string', description: 'Old ADR ID when transitioning to rework.' },
          reworkToAdr: { type: 'string', description: 'New accepted ADR ID when transitioning to rework.' },
          reworkDelta: { type: 'string', description: 'Oggi: ... -> Target: ... delta when transitioning to rework.' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot || !snap.backlogPath) {
          throw new Error('No open-items.md found in workspace.');
        }
        const backlogFilePath = snap.backlogPath;
        const doc = snap.snapshot.data;
        const initialRawLine = resolveItemRawLine(doc, {
          itemId: args.itemId ? String(args.itemId) : undefined,
          rawLine: args.rawLine ? String(args.rawLine) : undefined,
        });
        const found = flattenDocumentItems(doc).find(e => e.item.rawLine === initialRawLine);
        if (!found) {
          throw new Error(`Target item not found: ${String(args.itemId ?? args.rawLine ?? '')}`);
        }

        const currentItem = found.item;
        const label = currentItem.id ?? currentItem.text.slice(0, 40);
        const selector = currentItem.id ? { itemId: currentItem.id } : { rawLine: currentItem.rawLine };

        return runWithActivity(
          {
            domain: 'items',
            tool: 'update_item',
            workspaceRoot: snap.owningRoot,
            targetLabel: label,
            startSummary: `Updating item ${label}...`,
            doneSummary: () => ({
              summary: `Updated item ${label}`,
              targetLabel: label,
              focus: { tab: 'items', itemId: label, highlightLabel: `Updated ${label}` },
            }),
          },
          async () => {
            const register = snap.snapshot!.register ?? { decisions: [], unknownRefs: {} };
            const nextStatus = args.status ? (String(args.status) as ItemStatus) : undefined;
            const nextEvidence = args.evidence !== undefined ? (String(args.evidence) as Evidence | '') : undefined;
            const nextText = args.title !== undefined ? String(args.title) : undefined;
            const nextNote = args.note !== undefined ? String(args.note) : undefined;
            const nextAdrRefs = Array.isArray(args.adrRefs) ? args.adrRefs.map(String) : undefined;

            if (nextStatus === 'rework' || (args.reworkFromAdr && args.reworkToAdr)) {
              const fromId = String(args.reworkFromAdr ?? '');
              const toId = String(args.reworkToAdr ?? '');
              const delta = args.reworkDelta ? String(args.reworkDelta) : nextNote;
              if (!fromId || !toId) {
                throw new Error(
                  `Rule violation (REWORK_NO_ARROW): Transitioning '${label}' to rework requires reworkFromAdr and reworkToAdr.`
                );
              }
              if (!delta || (!delta.includes('->') && !delta.includes('\u2192'))) {
                throw new Error(
                  `Rule violation (REWORK_NO_DELTA): Transitioning '${label}' to rework requires reworkDelta with 'Oggi: ... -> Target: ...'.`
                );
              }
              const targetAdr = register.decisions.find(d => d.id === toId);
              if (register.decisions.length > 0 && (!targetAdr || targetAdr.status !== 'accepted')) {
                throw new Error(
                  `Rule violation (REWORK_TARGET_NOT_ACCEPTED): Target ADR '${toId}' must exist and have status 'accepted'.`
                );
              }
              const res = await session.executeCommand(wsInputs, {
                command: 'markRework',
                ...selector,
                fromId,
                toId,
                delta,
              }, explicitBacklogPath);
              if (!res.ok) {
                throw new Error(res.error ?? 'Failed to mark item as rework.');
              }
              return { ok: true, itemId: currentItem.id, status: 'rework' };
            }

            assertValidItemUpdate({
              workspaceRoot: snap.owningRoot!,
              schemaVersion: doc.schemaVersion,
              currentItem,
              register,
              nextStatus,
              nextEvidence,
              nextText,
              nextNote,
              nextAdrRefs,
            });

            // Apply requested field mutations in deterministic order so note/links exist before status/Impl flips
            let latestRaw = currentItem.rawLine;
            const refreshRaw = (): string => {
              const freshDoc = parseDocument(fs.readFileSync(backlogFilePath, 'utf8'), backlogFilePath);
              latestRaw = resolveItemRawLine(freshDoc, currentItem.id ? { itemId: currentItem.id } : { rawLine: latestRaw }) ?? latestRaw;
              return latestRaw;
            };

            if (nextText !== undefined) {
              let formattedTitle = nextText.trim();
              if (currentItem.id && !formattedTitle.startsWith(currentItem.id)) {
                formattedTitle = `${currentItem.id}: ${formattedTitle}`;
              }
              const r = await session.executeCommand(wsInputs, { command: 'editItem', rawLine: refreshRaw(), newText: formattedTitle }, explicitBacklogPath);
              if (!r.ok) { throw new Error(r.error); }
            }
            if (nextNote !== undefined) {
              const r = await session.executeCommand(wsInputs, { command: 'editItemNote', rawLine: refreshRaw(), newNote: nextNote }, explicitBacklogPath);
              if (!r.ok) { throw new Error(r.error); }
            }
            if (nextAdrRefs !== undefined) {
              const r = await session.executeCommand(wsInputs, { command: 'setItemDecisions', rawLine: refreshRaw(), adrRefs: nextAdrRefs }, explicitBacklogPath);
              if (!r.ok) { throw new Error(r.error); }
            }
            if (nextEvidence !== undefined) {
              const r = await session.executeCommand(wsInputs, { command: 'changeEvidence', rawLine: refreshRaw(), evidence: nextEvidence }, explicitBacklogPath);
              if (!r.ok) { throw new Error(r.error); }
            }
            if (nextStatus !== undefined) {
              const r = await session.executeCommand(wsInputs, { command: 'changeStatus', rawLine: refreshRaw(), newStatus: nextStatus }, explicitBacklogPath);
              if (!r.ok) { throw new Error(r.error); }
            }

            const afterDoc = parseDocument(fs.readFileSync(backlogFilePath, 'utf8'), backlogFilePath);
            const updated = flattenDocumentItems(afterDoc).find(e =>
              currentItem.id ? e.item.id === currentItem.id : e.item.rawLine === refreshRaw()
            );
            return { ok: true, item: updated?.item };
          }
        );
      },
    },

    {
      name: 'archive_item',
      description: 'Move an obsolete or absorbed item into the Archivio section with provenance (assorbito da <ID> or reason), preserving history as required by the skill.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          itemId: { type: 'string', description: 'Item ID to archive (e.g. RF-1.12).' },
          rawLine: { type: 'string', description: 'Exact markdown line when itemId is absent.' },
          absorbedBy: { type: 'string', description: 'ID of the replacement item that absorbed this one (e.g. RF-1.31).' },
          reason: { type: 'string', description: 'Reason when obsolete without a replacement item.' },
          fromAdrId: { type: 'string', description: 'Optional superseded ADR ID.' },
          toAdrId: { type: 'string', description: 'Optional new ADR ID.' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        if (!args.absorbedBy && !args.reason) {
          throw new Error('Rule violation (ARCHIVE_NEEDS_PROVENANCE): Provide absorbedBy (replacement item ID) or reason when archiving an item.');
        }
        const rawLine = resolveItemRawLine(snap.snapshot.data, {
          itemId: args.itemId ? String(args.itemId) : undefined,
          rawLine: args.rawLine ? String(args.rawLine) : undefined,
        });
        const found = flattenDocumentItems(snap.snapshot.data).find(e => e.item.rawLine === rawLine);
        if (!found) {
          throw new Error(`Item not found: ${String(args.itemId ?? args.rawLine ?? '')}`);
        }
        const label = found.item.id ?? found.item.text.slice(0, 40);

        return runWithActivity(
          {
            domain: 'items',
            tool: 'archive_item',
            workspaceRoot: snap.owningRoot,
            targetLabel: label,
            startSummary: `Archiving ${label} -> Archivio...`,
            doneSummary: () => ({
              summary: `Archived ${label} (${args.absorbedBy ? `absorbed by ${String(args.absorbedBy)}` : String(args.reason)})`,
              targetLabel: label,
              focus: { tab: 'items', itemId: label, highlightLabel: `Archived ${label}` },
            }),
          },
          async () => {
            const res = await session.executeCommand(wsInputs, {
              command: 'archiveItem',
              rawLine: found.item.rawLine,
              absorbedBy: args.absorbedBy,
              reason: args.reason,
              fromId: args.fromAdrId,
              toId: args.toAdrId,
            }, explicitBacklogPath);
            if (!res.ok) {
              throw new Error(res.error ?? 'Failed to archive item.');
            }
            return { ok: true, archivedItem: label };
          }
        );
      },
    },

    {
      name: 'manage_structure',
      description: 'Add, rename, edit context, or delete empty modules, sub-sections, or unverified v1 items.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          action: {
            type: 'string',
            enum: ['add_module', 'add_subsection', 'rename_header', 'edit_module_context', 'delete_empty_module', 'delete_empty_subsection', 'delete_untracked_item'],
          },
          moduleTitle: { type: 'string' },
          subSectionTitle: { type: 'string' },
          newTitle: { type: 'string' },
          newContext: { type: 'string' },
          itemId: { type: 'string' },
          rawLine: { type: 'string' },
          forceDelete: { type: 'boolean', description: 'Set true only when removing an erroneously created duplicate.' },
        },
        required: ['workspaceRoot', 'action'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const doc = snap.snapshot.data;
        const action = String(args.action);

        return runWithActivity(
          {
            domain: 'items',
            tool: 'manage_structure',
            workspaceRoot: snap.owningRoot,
            startSummary: `Updating backlog structure (${action})...`,
            doneSummary: () => ({
              summary: `Completed structure update: ${action}`,
              focus: { tab: 'items' },
            }),
          },
          async () => {
            let cmd: { command: string; [key: string]: unknown };
            switch (action) {
              case 'add_module':
                cmd = { command: 'addModule', title: args.moduleTitle ?? args.newTitle };
                break;
              case 'add_subsection': {
                const modRaw = resolveParentHeaderRawLine(doc, {
                  parentRawLine: args.rawLine ? String(args.rawLine) : undefined,
                  moduleTitle: args.moduleTitle ? String(args.moduleTitle) : undefined,
                });
                if (!modRaw) { throw new Error('Target module not found.'); }
                cmd = { command: 'addSubSection', moduleRawLine: modRaw, title: args.subSectionTitle ?? args.newTitle };
                break;
              }
              case 'rename_header': {
                const headerRaw = resolveParentHeaderRawLine(doc, {
                  parentRawLine: args.rawLine ? String(args.rawLine) : undefined,
                  moduleTitle: args.moduleTitle ? String(args.moduleTitle) : undefined,
                  subSectionTitle: args.subSectionTitle ? String(args.subSectionTitle) : undefined,
                });
                if (!headerRaw || !args.newTitle) { throw new Error('Target header and newTitle are required.'); }
                cmd = { command: 'editHeader', rawLine: headerRaw, newText: args.newTitle };
                break;
              }
              case 'edit_module_context': {
                const modRaw = resolveParentHeaderRawLine(doc, {
                  parentRawLine: args.rawLine ? String(args.rawLine) : undefined,
                  moduleTitle: args.moduleTitle ? String(args.moduleTitle) : undefined,
                });
                if (!modRaw) { throw new Error('Target module not found.'); }
                if (args.newContext) {
                  assertRelativeLinksValid(snap.owningRoot!, String(args.newContext));
                }
                cmd = { command: 'editModuleContext', moduleRawLine: modRaw, newContext: args.newContext ?? '' };
                break;
              }
              case 'delete_empty_module': {
                const mod = doc.modules.find(m =>
                  (args.rawLine && m.rawLine === String(args.rawLine)) ||
                  (args.moduleTitle && m.title.toLowerCase().includes(String(args.moduleTitle).toLowerCase()))
                );
                if (!mod) { throw new Error('Target module not found.'); }
                const itemCount = mod.items.length + mod.subSections.reduce((n, s) => n + s.items.length, 0);
                if (itemCount > 0 && args.forceDelete !== true) {
                  throw new Error(`Rule violation: Module '${mod.title}' still contains ${itemCount} item(s). Archive or move its items first.`);
                }
                cmd = { command: 'deleteModule', moduleRawLine: mod.rawLine };
                break;
              }
              case 'delete_empty_subsection': {
                const mod = doc.modules.find(m =>
                  args.moduleTitle ? m.title.toLowerCase().includes(String(args.moduleTitle).toLowerCase()) : true
                );
                const sub = mod?.subSections.find(s =>
                  (args.rawLine && s.rawLine === String(args.rawLine)) ||
                  (args.subSectionTitle && s.title.toLowerCase().includes(String(args.subSectionTitle).toLowerCase()))
                );
                if (!sub) { throw new Error('Target sub-section not found.'); }
                if (sub.items.length > 0 && args.forceDelete !== true) {
                  throw new Error(`Rule violation: Sub-section '${sub.title}' still contains ${sub.items.length} item(s).`);
                }
                cmd = { command: 'deleteSubSection', subRawLine: sub.rawLine };
                break;
              }
              case 'delete_untracked_item': {
                const rawLine = resolveItemRawLine(doc, {
                  itemId: args.itemId ? String(args.itemId) : undefined,
                  rawLine: args.rawLine ? String(args.rawLine) : undefined,
                });
                const entry = flattenDocumentItems(doc).find(e => e.item.rawLine === rawLine);
                if (!entry) { throw new Error('Target item not found.'); }
                assertCanDeleteItem(doc.schemaVersion, entry.item, args.forceDelete === true);
                cmd = { command: 'deleteItem', rawLine: entry.item.rawLine };
                break;
              }
              default:
                throw new Error(`Unsupported structure action: ${action}`);
            }
            const res = await session.executeCommand(wsInputs, cmd, explicitBacklogPath);
            if (!res.ok) { throw new Error(res.error ?? 'Structure update failed.'); }
            return { ok: true, action };
          }
        );
      },
    },

    // ── Domain 2: Decisions / ADR Register (Granular & Independent) ──────────
    {
      name: 'list_decisions',
      description: 'List and filter ADRs in the Decision Register independently by status, search query, or register inconsistencies.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          status: { type: 'string', enum: ['proposed', 'accepted', 'superseded', 'rejected'] },
          query: { type: 'string', description: 'Substring search across id, title, and body.' },
          onlyWithIssues: { type: 'boolean' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const snap = await session.computeSnapshot({
          workspaceInputs: [String(args.workspaceRoot ?? '')],
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
        });
        if (!snap.hasFile || !snap.snapshot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const reg = snap.snapshot.register ?? { decisions: [], unknownRefs: {} };
        const statusFilter = args.status ? String(args.status) : undefined;
        const query = args.query ? String(args.query).toLowerCase() : undefined;
        const onlyIssues = args.onlyWithIssues === true;

        const filtered = reg.decisions.filter(d => {
          if (statusFilter && d.status !== statusFilter) { return false; }
          if (onlyIssues && d.issues.length === 0) { return false; }
          if (query && !`${d.id} ${d.title} ${d.body}`.toLowerCase().includes(query)) { return false; }
          return true;
        });

        return {
          ok: true,
          dirPath: reg.dirPath,
          unknownRefs: reg.unknownRefs,
          decisions: filtered.map(d => ({
            id: d.id,
            title: d.title,
            status: d.status,
            date: d.date,
            source: d.source,
            supersedes: d.supersedes,
            supersededBy: d.supersededBy,
            governs: d.governs,
            movedAway: d.movedAway,
            scopeChange: d.scopeChange,
            filePath: d.filePath,
            issues: d.issues,
          })),
        };
      },
    },

    {
      name: 'get_decision',
      description: 'Inspect a single ADR in full detail, including all parsed sections (Contesto, Decisione, Conseguenze, Note), governed items, and supersession chain.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          decisionId: { type: 'string', description: 'ADR ID (e.g. ADR-0001).' },
        },
        required: ['workspaceRoot', 'decisionId'],
      },
      handler: async (args) => {
        const snap = await session.computeSnapshot({
          workspaceInputs: [String(args.workspaceRoot ?? '')],
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
        });
        if (!snap.hasFile || !snap.snapshot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const targetId = String(args.decisionId).toUpperCase();
        const found = (snap.snapshot.register?.decisions ?? []).find(d => d.id.toUpperCase() === targetId);
        if (!found) {
          throw new Error(`Decision not found: ${targetId}`);
        }
        return { ok: true, decision: found };
      },
    },

    {
      name: 'create_decision',
      description: 'Create a new sequential ADR file (ADR-NNNN-slug.md), validate source and supersedes links, optionally attach to an item, and regenerate decisions/README.md.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          title: { type: 'string', description: 'Short normative title of the decision.' },
          status: { type: 'string', enum: ['proposed', 'accepted', 'rejected'], description: 'Default accepted.' },
          date: { type: 'string', description: 'Date decision was taken (YYYY-MM-DD).' },
          source: { type: 'string', description: 'Root-relative path to call minutes, diary entry, or spec.' },
          scopeChange: { type: 'boolean', description: 'True if decision contradicts a signed/contractual document.' },
          itemId: { type: 'string', description: 'Optional backlog item ID to attach this ADR to.' },
          context: { type: 'string', description: 'Contesto section (2-3 sentences).' },
          decision: { type: 'string', description: 'Decisione section (verifiable choice).' },
          consequences: { type: 'string', description: 'Optional Conseguenze section.' },
          notes: { type: 'string', description: 'Optional Note section (e.g. coexists / narrows).' },
        },
        required: ['workspaceRoot', 'title', 'decision'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const title = String(args.title).trim();

        return runWithActivity(
          {
            domain: 'decisions',
            tool: 'create_decision',
            workspaceRoot: snap.owningRoot,
            targetLabel: title,
            startSummary: `Creating ADR "${title}"...`,
            doneSummary: (out) => ({
              summary: `Created ${out.decisionId}: ${title}`,
              targetLabel: out.decisionId,
              focus: { tab: 'decisions', decisionId: out.decisionId, highlightLabel: `Created ${out.decisionId}` },
            }),
          },
          async () => {
            assertValidDecisionMutation({
              workspaceRoot: snap.owningRoot!,
              register: snap.snapshot!.register ?? { decisions: [], unknownRefs: {} },
              action: 'create',
              source: args.source ? String(args.source) : undefined,
            });

            const res = await session.executeCommand(wsInputs, {
              command: 'createDecision',
              title,
              status: args.status ?? 'accepted',
              date: args.date,
              source: args.source,
              itemId: args.itemId,
              context: args.context,
              decision: args.decision,
            }, explicitBacklogPath);
            if (!res.ok || !res.createdId) {
              throw new Error(res.error ?? 'Failed to create decision.');
            }
            const id = res.createdId;
            if (args.scopeChange === true) {
              await session.executeCommand(wsInputs, {
                command: 'updateDecisionField',
                id,
                field: 'scopeChange',
                value: true,
              }, explicitBacklogPath);
            }
            if (args.consequences) {
              await session.executeCommand(wsInputs, {
                command: 'updateDecisionSection',
                id,
                section: 'consequences',
                text: String(args.consequences),
              }, explicitBacklogPath);
            }
            if (args.notes) {
              await session.executeCommand(wsInputs, {
                command: 'updateDecisionSection',
                id,
                section: 'notes',
                text: String(args.notes),
              }, explicitBacklogPath);
            }
            return { ok: true, decisionId: id };
          }
        );
      },
    },

    {
      name: 'update_decision',
      description: 'Update metadata fields or body sections of an ADR, enforcing Fail-Fast immutability on the Decisione section of accepted/superseded ADRs.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          decisionId: { type: 'string', description: 'Target ADR ID (e.g. ADR-0002).' },
          field: { type: 'string', enum: ['status', 'title', 'date', 'source', 'scopeChange', 'supersedes'] },
          value: { description: 'New value when updating a frontmatter field.' },
          section: { type: 'string', description: 'Section key (context, decision, consequences, notes) when updating a section.' },
          text: { type: 'string', description: 'Markdown text for the target section.' },
        },
        required: ['workspaceRoot', 'decisionId'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const id = String(args.decisionId).toUpperCase();
        const register = snap.snapshot.register ?? { decisions: [], unknownRefs: {} };
        const targetDecision = register.decisions.find(d => d.id.toUpperCase() === id);
        if (!targetDecision) {
          throw new Error(`Decision not found: ${id}`);
        }

        return runWithActivity(
          {
            domain: 'decisions',
            tool: 'update_decision',
            workspaceRoot: snap.owningRoot,
            targetLabel: id,
            startSummary: `Updating ${id}...`,
            doneSummary: () => ({
              summary: `Updated ${id} (${String(args.field ?? args.section ?? 'metadata')})`,
              targetLabel: id,
              focus: { tab: 'decisions', decisionId: id, highlightLabel: `Updated ${id}` },
            }),
          },
          async () => {
            if (args.field !== undefined) {
              assertValidDecisionMutation({
                workspaceRoot: snap.owningRoot!,
                register,
                action: 'update_field',
                targetDecision,
                field: String(args.field),
                value: args.value,
                source: args.field === 'source' && args.value ? String(args.value) : undefined,
                supersedes: args.field === 'supersedes' && Array.isArray(args.value) ? args.value.map(String) : undefined,
              });
              const r = await session.executeCommand(wsInputs, {
                command: 'updateDecisionField',
                id: targetDecision.id,
                field: String(args.field),
                value: args.value,
              }, explicitBacklogPath);
              if (!r.ok) { throw new Error(r.error); }
            }
            if (args.section !== undefined) {
              assertValidDecisionMutation({
                workspaceRoot: snap.owningRoot!,
                register,
                action: 'update_section',
                targetDecision,
                section: String(args.section),
              });
              const r = await session.executeCommand(wsInputs, {
                command: 'updateDecisionSection',
                id: targetDecision.id,
                section: String(args.section),
                text: String(args.text ?? ''),
              }, explicitBacklogPath);
              if (!r.ok) { throw new Error(r.error); }
            }
            return { ok: true, decisionId: targetDecision.id };
          }
        );
      },
    },

    {
      name: 'supersede_decision',
      description: 'Supersede an ADR globally (full contradiction) or override a baseline ADR on specific items only (Specific beats baseline), atomically updating open-items.md and decisions/README.md.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          mode: {
            type: 'string',
            enum: ['global', 'item_override'],
            description: 'global marks oldId superseded; item_override keeps baseline oldId accepted and transitions only itemIds.',
          },
          oldId: { type: 'string', description: 'ADR ID being superseded or overridden.' },
          newId: { type: 'string', description: 'Optional existing accepted ADR ID replacing oldId.' },
          newTitle: { type: 'string', description: 'Title for creating a new replacement ADR when newId is omitted.' },
          date: { type: 'string', description: 'Date for new ADR (YYYY-MM-DD).' },
          source: { type: 'string', description: 'Source path for new ADR.' },
          context: { type: 'string', description: 'Context section for new ADR.' },
          decision: { type: 'string', description: 'Decision section for new ADR.' },
          itemIds: { type: 'array', items: { type: 'string' }, description: 'Affected backlog item IDs.' },
          delta: { type: 'string', description: 'Oggi: ... -> Target: ... delta required when built items move to rework.' },
        },
        required: ['workspaceRoot', 'oldId'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const mode = args.mode === 'item_override' ? 'item_override' : 'global';
        const oldId = String(args.oldId).toUpperCase();
        const itemIds = Array.isArray(args.itemIds) ? args.itemIds.map(String) : [];

        return runWithActivity(
          {
            domain: 'decisions',
            tool: 'supersede_decision',
            workspaceRoot: snap.owningRoot,
            targetLabel: oldId,
            startSummary: `${mode === 'global' ? 'Superseding' : 'Overriding'} ${oldId}...`,
            doneSummary: (out) => ({
              summary: `${oldId} -> ${out.newDecisionId} (${mode})`,
              targetLabel: out.newDecisionId,
              focus: { tab: 'decisions', decisionId: out.newDecisionId, highlightLabel: `${oldId} -> ${out.newDecisionId}` },
            }),
          },
          async () => {
            const register = snap.snapshot!.register ?? { decisions: [], unknownRefs: {} };
            assertValidDecisionMutation({
              workspaceRoot: snap.owningRoot!,
              register,
              action: 'supersede',
              source: args.source ? String(args.source) : undefined,
              supersedes: [oldId],
            });

            // Fail-Fast: if any targeted item was already built (Impl/Proto/done), delta is required!
            const flat = flattenDocumentItems(snap.snapshot!.data);
            const builtTargets = itemIds
              .map(id => flat.find(e => e.item.id === id)?.item)
              .filter((it): it is NonNullable<typeof it> => Boolean(it && (it.status === 'done' || it.evidence === 'Impl' || it.evidence === 'Proto')));
            if (builtTargets.length > 0) {
              const delta = String(args.delta ?? '').trim();
              if (!delta || (!delta.includes('->') && !delta.includes('\u2192'))) {
                throw new Error(
                  `Rule violation (REWORK_NO_DELTA): Items [${builtTargets.map(i => i.id).join(', ')}] were already built. ` +
                  `Provide delta='Oggi: ... -> Target: ...' when superseding their governing ADR.`
                );
              }
            }

            if (mode === 'item_override') {
              const res = await session.executeCommand(wsInputs, {
                command: 'overrideDecisionForItems',
                oldId,
                newId: args.newId,
                newTitle: args.newTitle,
                date: args.date,
                source: args.source,
                context: args.context,
                decision: args.decision,
                itemIds,
                delta: args.delta,
              }, explicitBacklogPath);
              if (!res.ok || !res.createdId) {
                throw new Error(res.error ?? 'Failed to override baseline decision.');
              }
              return { ok: true, mode, oldDecisionId: oldId, newDecisionId: res.createdId };
            }

            const res = await session.executeCommand(wsInputs, {
              command: 'supersedeDecision',
              oldId,
              newId: args.newId,
              newTitle: args.newTitle,
              itemIds,
              delta: args.delta,
            }, explicitBacklogPath);
            if (!res.ok || !res.createdId) {
              throw new Error(res.error ?? 'Failed to supersede decision.');
            }
            if (args.context) {
              await session.executeCommand(wsInputs, {
                command: 'updateDecisionSection',
                id: res.createdId,
                section: 'context',
                text: String(args.context),
              }, explicitBacklogPath);
            }
            if (args.decision) {
              const createdDec = (await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath }))
                .snapshot?.register?.decisions.find(d => d.id === res.createdId);
              if (createdDec && !args.newId) {
                // Newly created ADR: populate its initial Decisione text and source/date if provided
                await session.executeCommand(wsInputs, {
                  command: 'updateDecisionSection',
                  id: res.createdId,
                  section: 'decision',
                  text: String(args.decision),
                }, explicitBacklogPath);
              }
            }
            if (args.source && !args.newId) {
              await session.executeCommand(wsInputs, {
                command: 'updateDecisionField',
                id: res.createdId,
                field: 'source',
                value: String(args.source),
              }, explicitBacklogPath);
            }
            if (args.date && !args.newId) {
              await session.executeCommand(wsInputs, {
                command: 'updateDecisionField',
                id: res.createdId,
                field: 'date',
                value: String(args.date),
              }, explicitBacklogPath);
            }
            return { ok: true, mode, oldDecisionId: oldId, newDecisionId: res.createdId };
          }
        );
      },
    },

    // ── Domain 3: Inbox (Granular & Independent) ─────────────────────────────
    {
      name: 'list_inbox',
      description: 'List action items extracted from docs/calls/ and docs/diary/ independently, including similarity scores against existing backlog items.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          kind: { type: 'string', enum: ['all', 'call', 'diary'] },
          query: { type: 'string', description: 'Filter by text, owner, or source label.' },
          includeHandled: { type: 'boolean', description: 'Include already linked or discarded entries.' },
        },
        required: ['workspaceRoot'],
      },
      handler: async (args) => {
        const snap = await session.computeSnapshot({
          workspaceInputs: [String(args.workspaceRoot ?? '')],
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
        });
        if (!snap.hasFile || !snap.snapshot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const kindFilter = args.kind && args.kind !== 'all' ? String(args.kind) : undefined;
        const q = args.query ? String(args.query).toLowerCase() : undefined;
        const includeHandled = args.includeHandled === true;

        const entries = (snap.snapshot.inbox ?? []).filter(e => {
          if (!includeHandled && (e.linkedItemId || e.discarded)) { return false; }
          if (kindFilter && e.kind !== kindFilter) { return false; }
          if (q && !`${e.text} ${e.owner ?? ''} ${e.sourceLabel}`.toLowerCase().includes(q)) { return false; }
          return true;
        });

        return { ok: true, count: entries.length, entries };
      },
    },

    {
      name: 'import_inbox_item',
      description: 'Import a single pending Inbox entry into a backlog module (auto-assigning the next ID), enforcing Fail-Fast duplicate detection and writing the back-reference into the call/diary source.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          entryKey: { type: 'string', description: 'Inbox entry key from list_inbox.' },
          moduleTitle: { type: 'string', description: 'Target module title.' },
          subSectionTitle: { type: 'string', description: 'Optional target sub-section title.' },
          parentRawLine: { type: 'string', description: 'Optional exact ## or ### header line.' },
          itemId: { type: 'string', description: 'Optional explicit item ID (auto-assigned if omitted).' },
          title: { type: 'string', description: 'Optional refined item title.' },
          adrRefs: { type: 'array', items: { type: 'string' }, description: 'Optional governing ADR IDs.' },
          allowSimilar: { type: 'boolean', description: 'Set true only after confirming a >=70% similar item is distinct.' },
        },
        required: ['workspaceRoot', 'entryKey'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const entry = (snap.snapshot.inbox ?? []).find(e => e.key === String(args.entryKey));
        if (!entry) {
          throw new Error(`Inbox entry not found: ${String(args.entryKey)}`);
        }

        return runWithActivity(
          {
            domain: 'inbox',
            tool: 'import_inbox_item',
            workspaceRoot: snap.owningRoot,
            targetLabel: entry.key,
            startSummary: `Importing inbox item "${entry.text.slice(0, 42)}"...`,
            doneSummary: (out) => ({
              summary: `Imported inbox item -> ${out.importedItemId ?? entry.text.slice(0, 32)}`,
              targetLabel: out.importedItemId,
              focus: { tab: 'items', itemId: out.importedItemId ?? entry.text, highlightLabel: `Imported ${out.importedItemId ?? ''}` },
            }),
          },
          async () => {
            assertValidInboxOperation(entry, 'import', args.allowSimilar === true);
            const doc = snap.snapshot!.data;
            const parentRawLine = resolveParentHeaderRawLine(doc, {
              parentRawLine: args.parentRawLine ? String(args.parentRawLine) : undefined,
              moduleTitle: args.moduleTitle ? String(args.moduleTitle) : undefined,
              subSectionTitle: args.subSectionTitle ? String(args.subSectionTitle) : undefined,
            });
            if (!parentRawLine) {
              throw new Error('Target module or sub-section not found for import_inbox_item.');
            }
            const owningModule = doc.modules.find(
              m => m.rawLine === parentRawLine || m.subSections.some(s => s.rawLine === parentRawLine)
            );
            const assignedId = args.itemId
              ? String(args.itemId).trim()
              : (owningModule ? nextItemId(owningModule) || undefined : undefined);

            const res = await session.executeCommand(wsInputs, {
              command: 'importInboxEntry',
              parentRawLine,
              text: args.title ? String(args.title) : entry.text,
              itemId: assignedId,
              sourcePath: entry.sourcePath,
              sourceLabel: entry.sourceLabel,
              rawLine: entry.rawLine,
              kind: entry.kind,
              adrRefs: args.adrRefs,
            }, explicitBacklogPath);
            if (!res.ok) {
              throw new Error(res.error ?? 'Inbox import failed.');
            }
            return { ok: true, importedItemId: assignedId, sourcePath: entry.sourcePath };
          }
        );
      },
    },

    {
      name: 'link_inbox_item',
      description: 'Link a pending Inbox entry to an existing backlog item that already covers it, writing -> <itemId> into the call/diary source.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          entryKey: { type: 'string', description: 'Inbox entry key from list_inbox.' },
          itemId: { type: 'string', description: 'Existing backlog item ID (e.g. RF-4.12).' },
        },
        required: ['workspaceRoot', 'entryKey', 'itemId'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const entry = (snap.snapshot.inbox ?? []).find(e => e.key === String(args.entryKey));
        if (!entry) {
          throw new Error(`Inbox entry not found: ${String(args.entryKey)}`);
        }
        const targetId = String(args.itemId).trim();
        const targetExists = flattenDocumentItems(snap.snapshot.data).some(e => e.item.id === targetId);
        if (!targetExists) {
          throw new Error(`Rule violation (UNKNOWN_ITEM): Backlog item '${targetId}' does not exist.`);
        }

        return runWithActivity(
          {
            domain: 'inbox',
            tool: 'link_inbox_item',
            workspaceRoot: snap.owningRoot,
            targetLabel: entry.key,
            startSummary: `Linking inbox entry -> ${targetId}...`,
            doneSummary: () => ({
              summary: `Linked inbox entry -> ${targetId}`,
              targetLabel: entry.key,
              focus: { tab: 'inbox', inboxKey: entry.key, highlightLabel: `Linked -> ${targetId}` },
            }),
          },
          async () => {
            assertValidInboxOperation(entry, 'link');
            const res = await session.executeCommand(wsInputs, {
              command: 'resolveInboxEntry',
              sourcePath: entry.sourcePath,
              rawLine: entry.rawLine,
              kind: entry.kind,
              itemId: targetId,
            }, explicitBacklogPath);
            if (!res.ok) { throw new Error(res.error ?? 'Inbox link failed.'); }
            return { ok: true, linkedItemId: targetId, sourcePath: entry.sourcePath };
          }
        );
      },
    },

    {
      name: 'discard_inbox_item',
      description: 'Discard a non-backlog Inbox entry (e.g. client-owned task or one-off reminder) by writing the discard marker into the call/diary source.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace root path or file:// URI.' },
          backlogPath: { type: 'string', description: 'Optional explicit open-items.md path.' },
          entryKey: { type: 'string', description: 'Inbox entry key from list_inbox.' },
          reason: { type: 'string', description: 'Short explanation shown in the live activity log.' },
        },
        required: ['workspaceRoot', 'entryKey'],
      },
      handler: async (args) => {
        const wsInputs = [String(args.workspaceRoot ?? '')];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const snap = await session.computeSnapshot({ workspaceInputs: wsInputs, explicitBacklogPath });
        if (!snap.hasFile || !snap.snapshot || !snap.owningRoot) {
          throw new Error('No open-items.md found in workspace.');
        }
        const entry = (snap.snapshot.inbox ?? []).find(e => e.key === String(args.entryKey));
        if (!entry) {
          throw new Error(`Inbox entry not found: ${String(args.entryKey)}`);
        }

        return runWithActivity(
          {
            domain: 'inbox',
            tool: 'discard_inbox_item',
            workspaceRoot: snap.owningRoot,
            targetLabel: entry.key,
            startSummary: `Discarding inbox entry "${entry.text.slice(0, 36)}"...`,
            doneSummary: () => ({
              summary: `Discarded inbox entry${args.reason ? ` (${String(args.reason)})` : ''}`,
              targetLabel: entry.key,
              focus: { tab: 'inbox', inboxKey: entry.key, highlightLabel: 'Discarded' },
            }),
          },
          async () => {
            assertValidInboxOperation(entry, 'discard');
            const res = await session.executeCommand(wsInputs, {
              command: 'resolveInboxEntry',
              sourcePath: entry.sourcePath,
              rawLine: entry.rawLine,
              kind: entry.kind,
            }, explicitBacklogPath);
            if (!res.ok) { throw new Error(res.error ?? 'Inbox discard failed.'); }
            return { ok: true, discarded: true, sourcePath: entry.sourcePath };
          }
        );
      },
    },

    // ── App-Only UI RPC Tools (Hidden from LLM) ──────────────────────────────
    {
      name: 'app_get_snapshot',
      description: 'Internal UI snapshot fetch.',
      _meta: APP_ONLY_META,
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          backlogPath: { type: 'string' },
          etag: { type: 'string' },
        },
      },
      handler: async (args): Promise<McpToolResult> => {
        const wsInputs = args.workspaceRoot ? [String(args.workspaceRoot)] : [];
        const snap = await session.computeSnapshot({
          workspaceInputs: wsInputs,
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
          clientEtag: args.etag ? String(args.etag) : undefined,
        });
        const stagedBundle = session.stagedContextStore.getBundle(
          args.conversationId ? String(args.conversationId) : undefined,
          snap.owningRoot
        );
        const payload = {
          hasFile: snap.hasFile,
          unchanged: snap.unchanged,
          etag: snap.etag,
          owningRoot: snap.owningRoot,
          backlogPath: snap.backlogPath,
          candidates: snap.candidates,
          availableWorkspaces: snap.availableWorkspaces,
          snapshot: snap.snapshot,
          stagedBundle,
          latestSeq: session.activityBus.latestSeq,
          epoch: session.activityBus.epoch,
          recentEvents: session.activityBus.getRecentEvents(40),
        };
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: payload,
        };
      },
    },

    {
      name: 'app_wait_events',
      description: 'Internal real-time long-polling channel for agent activity and filesystem changes.',
      _meta: APP_ONLY_META,
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          backlogPath: { type: 'string' },
          etag: { type: 'string' },
          sinceSeq: { type: 'number' },
          sinceEpoch: { type: 'number' },
          timeoutMs: { type: 'number' },
        },
      },
      handler: async (args): Promise<McpToolResult> => {
        const sinceSeq = Number(args.sinceSeq) || 0;
        const sinceEpoch = args.sinceEpoch !== undefined ? Number(args.sinceEpoch) : undefined;
        const waitRes = await session.activityBus.waitForChange({
          sinceSeq,
          sinceEpoch,
          timeoutMs: Number(args.timeoutMs) || 8000,
        });

        const latestDoneWithFocus = [...waitRes.events].reverse().find(e => e.phase === 'done' && e.focus);
        const wsInputs = args.workspaceRoot ? [String(args.workspaceRoot)] : [];
        const snap = await session.computeSnapshot({
          workspaceInputs: wsInputs,
          explicitBacklogPath: args.backlogPath ? String(args.backlogPath) : undefined,
          clientEtag: latestDoneWithFocus ? undefined : (args.etag ? String(args.etag) : undefined),
          focus: latestDoneWithFocus?.focus,
        });

        const stagedBundle = session.stagedContextStore.getBundle(
          args.conversationId ? String(args.conversationId) : undefined,
          snap.owningRoot
        );

        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            timedOut: waitRes.timedOut,
            events: waitRes.events,
            latestSeq: waitRes.latestSeq,
            epoch: waitRes.epoch,
            hasFile: snap.hasFile,
            unchanged: snap.unchanged,
            etag: snap.etag,
            owningRoot: snap.owningRoot,
            backlogPath: snap.backlogPath,
            candidates: snap.candidates,
            availableWorkspaces: snap.availableWorkspaces,
            snapshot: snap.snapshot,
            stagedBundle,
          },
        };
      },
    },

    {
      name: 'app_dispatch_action',
      description: 'Internal UI mutation dispatcher.',
      _meta: APP_ONLY_META,
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          backlogPath: { type: 'string' },
          msg: { type: 'object', properties: {} },
        },
        required: ['msg'],
      },
      handler: async (args): Promise<McpToolResult> => {
        const wsInputs = args.workspaceRoot ? [String(args.workspaceRoot)] : [];
        const explicitBacklogPath = args.backlogPath ? String(args.backlogPath) : undefined;
        const msg = (args.msg ?? {}) as { command?: string; [key: string]: unknown };
        if (!msg.command) {
          return {
            content: [{ type: 'text', text: 'Missing command' }],
            structuredContent: { ok: false, error: 'Missing command.' },
          };
        }
        const execRes = await session.executeCommand(
          wsInputs,
          msg as { command: string; [key: string]: unknown },
          explicitBacklogPath
        );
        if (!execRes.ok) {
          return {
            content: [{ type: 'text', text: execRes.error ?? 'Failed' }],
            structuredContent: { ok: false, error: execRes.error },
          };
        }
        const nextWsInputs = msg.command === 'selectWorkspace' && msg.workspaceRoot
          ? [String(msg.workspaceRoot)]
          : wsInputs;
        const snap = await session.computeSnapshot({
          workspaceInputs: nextWsInputs,
          explicitBacklogPath: msg.command === 'selectWorkspace' ? undefined : explicitBacklogPath,
          focus: execRes.focus,
        });
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            ok: true,
            createdId: execRes.createdId,
            hasFile: snap.hasFile,
            unchanged: false,
            etag: snap.etag,
            owningRoot: snap.owningRoot,
            backlogPath: snap.backlogPath,
            candidates: snap.candidates,
            availableWorkspaces: snap.availableWorkspaces,
            snapshot: snap.snapshot,
            latestSeq: session.activityBus.latestSeq,
            epoch: session.activityBus.epoch,
          },
        };
      },
    },

    {
      name: 'app_resolve_link',
      description: 'Internal safe file:// URI resolver for toggle-aux-pane.',
      _meta: APP_ONLY_META,
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          backlogPath: { type: 'string' },
          target: { type: 'string' },
        },
        required: ['target'],
      },
      handler: async (args): Promise<McpToolResult> => {
        const wsInputs = args.workspaceRoot ? [String(args.workspaceRoot)] : [];
        const resolved = resolveSafeFileUriForApp(
          session,
          wsInputs,
          args.backlogPath ? String(args.backlogPath) : undefined,
          String(args.target ?? '')
        );
        return {
          content: [{ type: 'text', text: resolved.ok ? 'ok' : (resolved.error ?? 'error') }],
          structuredContent: resolved,
        };
      },
    },

    {
      name: 'app_stage_context',
      description: 'Internal UI passive @ context and comment staging.',
      _meta: APP_ONLY_META,
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
          workspaceRoot: { type: 'string' },
          backlogPath: { type: 'string' },
          pinned: { type: 'boolean' },
          entries: { type: 'array', items: { type: 'object', properties: {} } },
          draftEntries: { type: 'array', items: { type: 'object', properties: {} } },
        },
      },
      handler: async (args): Promise<McpToolResult> => {
        const wsInputs = args.workspaceRoot ? [String(args.workspaceRoot)] : [];
        const entries = Array.isArray(args.entries) ? (args.entries as StagedPieceInput[]) : [];
        const draftEntries = Array.isArray(args.draftEntries) ? (args.draftEntries as StagedPieceInput[]) : [];
        const saved = session.stagedContextStore.saveBundleState({
          session,
          conversationId: args.conversationId ? String(args.conversationId) : undefined,
          workspaceInputs: wsInputs,
          backlogPath: args.backlogPath ? String(args.backlogPath) : undefined,
          pinned: Boolean(args.pinned),
          entries,
          draftEntries,
        });
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { ok: true, stagedBundle: saved },
        };
      },
    },
  ];
}

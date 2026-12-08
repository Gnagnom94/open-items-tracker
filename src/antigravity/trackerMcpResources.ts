// MCP Resources handler for Open Items Tracker:
// 1. Serves the SEP-1865 MCP App single-file HTML at ui://open-items-tracker/app.html
// 2. Serves granular context entities (oit://item, oit://module, oit://decision, oit://inbox)
//    attached to the user's chat prompt via app.updateModelContext().

import type {
  McpResourceContent,
  McpResourceItem,
  McpResourceTemplate,
} from './stdioServer';
import { flattenDocumentItems, type TrackerSession } from './trackerSession';

export const MCP_APP_RESOURCE_URI = 'ui://open-items-tracker/app.html';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

export const TRACKER_RESOURCE_TEMPLATES: readonly McpResourceTemplate[] = [
  {
    uriTemplate: 'oit://item?workspace={workspace}&id={id}',
    name: 'Open Item',
    description: 'Single backlog requirement item with status, evidence, governing ADRs, and notes.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'oit://module?workspace={workspace}&title={title}',
    name: 'Backlog Module',
    description: 'Backlog module with all its items and sub-sections.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'oit://subsection?workspace={workspace}&module={module}&title={title}',
    name: 'Backlog Sub-section',
    description: 'Specific ### sub-section within a backlog module and its items.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'oit://decision?workspace={workspace}&id={id}',
    name: 'Architecture Decision Record (ADR)',
    description: 'Single ADR with frontmatter, derived links, governed items, and markdown sections.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'oit://decision-section?workspace={workspace}&id={id}&section={section}',
    name: 'ADR Section',
    description: 'Specific internal section (Contesto, Decisione, Conseguenze, Note) of an ADR.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'oit://inbox?workspace={workspace}&key={key}',
    name: 'Inbox Action Item',
    description: 'Action item extracted from call minutes or decision diary.',
    mimeType: 'application/json',
  },
];

export function listTrackerResources(): McpResourceItem[] {
  return [
    {
      uri: MCP_APP_RESOURCE_URI,
      name: 'Open Items Tracker UI',
      description: 'Interactive Open Items backlog, Decisions register, and Inbox panel.',
      mimeType: MCP_APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
  ];
}

export async function readTrackerResource(
  uri: string,
  session: TrackerSession,
  getAppHtml: () => string
): Promise<McpResourceContent | undefined> {
  if (uri === MCP_APP_RESOURCE_URI) {
    return {
      uri: MCP_APP_RESOURCE_URI,
      mimeType: MCP_APP_MIME_TYPE,
      text: getAppHtml(),
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    };
  }

  if (!uri.startsWith('oit://')) {
    return undefined;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(uri);
  } catch {
    return undefined;
  }

  const entityKind = parsedUrl.hostname;
  const workspaceParam = parsedUrl.searchParams.get('workspace') ?? '';
  const workspaceInputs = workspaceParam ? [workspaceParam] : [];
  const snap = await session.computeSnapshot({ workspaceInputs });
  if (!snap.hasFile || !snap.snapshot) {
    return undefined;
  }

  const data = snap.snapshot.data;
  const register = snap.snapshot.register ?? { decisions: [], unknownRefs: {} };
  const inbox = snap.snapshot.inbox ?? [];

  if (entityKind === 'item') {
    const id = parsedUrl.searchParams.get('id') ?? '';
    const raw = parsedUrl.searchParams.get('raw') ?? '';
    const flat = flattenDocumentItems(data);
    const match = flat.find(e =>
      (id && (e.item.id ?? '').toLowerCase() === id.toLowerCase()) ||
      (raw && e.item.rawLine === raw)
    );
    if (!match) {
      return undefined;
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify({
        kind: 'item',
        workspaceRoot: snap.owningRoot,
        backlogPath: snap.backlogPath,
        module: match.moduleTitle,
        subSection: match.subSectionTitle,
        item: match.item,
      }, null, 2),
    };
  }

  if (entityKind === 'module') {
    const title = (parsedUrl.searchParams.get('title') ?? '').toLowerCase();
    const raw = parsedUrl.searchParams.get('raw') ?? '';
    const mod = data.modules.find(m =>
      (raw && m.rawLine === raw) ||
      (title && m.title.toLowerCase() === title)
    );
    if (!mod) {
      return undefined;
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify({
        kind: 'module',
        workspaceRoot: snap.owningRoot,
        backlogPath: snap.backlogPath,
        module: mod,
      }, null, 2),
    };
  }

  if (entityKind === 'subsection') {
    const modTitle = (parsedUrl.searchParams.get('module') ?? '').toLowerCase();
    const subTitle = (parsedUrl.searchParams.get('title') ?? '').toLowerCase();
    const raw = parsedUrl.searchParams.get('raw') ?? '';
    for (const mod of data.modules) {
      if (modTitle && !raw && mod.title.toLowerCase() !== modTitle) {
        continue;
      }
      const sub = mod.subSections.find(s =>
        (raw && s.rawLine === raw) ||
        (subTitle && s.title.toLowerCase() === subTitle)
      );
      if (sub) {
        return {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({
            kind: 'subsection',
            workspaceRoot: snap.owningRoot,
            backlogPath: snap.backlogPath,
            moduleTitle: mod.title,
            subSection: sub,
          }, null, 2),
        };
      }
    }
    return undefined;
  }

  if (entityKind === 'decision') {
    const id = (parsedUrl.searchParams.get('id') ?? '').toUpperCase();
    const dec = register.decisions.find(d => d.id.toUpperCase() === id);
    if (!dec) {
      return undefined;
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify({
        kind: 'decision',
        workspaceRoot: snap.owningRoot,
        backlogPath: snap.backlogPath,
        decision: dec,
      }, null, 2),
    };
  }

  if (entityKind === 'decision-section') {
    const id = (parsedUrl.searchParams.get('id') ?? '').toUpperCase();
    const secParam = (parsedUrl.searchParams.get('section') ?? '').toLowerCase();
    const dec = register.decisions.find(d => d.id.toUpperCase() === id);
    if (!dec) {
      return undefined;
    }
    const section = dec.sections.find(
      s => (s.key && s.key.toLowerCase() === secParam) || s.heading.toLowerCase() === secParam
    );
    if (!section) {
      return undefined;
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify({
        kind: 'decision-section',
        workspaceRoot: snap.owningRoot,
        backlogPath: snap.backlogPath,
        decisionId: dec.id,
        decisionTitle: dec.title,
        decisionStatus: dec.status,
        section,
      }, null, 2),
    };
  }

  if (entityKind === 'inbox') {
    const key = parsedUrl.searchParams.get('key') ?? '';
    const entry = inbox.find(e => e.key === key);
    if (!entry) {
      return undefined;
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify({
        kind: 'inbox',
        workspaceRoot: snap.owningRoot,
        backlogPath: snap.backlogPath,
        entry,
      }, null, 2),
    };
  }

  return undefined;
}

// Discovers user projects registered in Antigravity (~/.gemini/config/projects/*.json)
// so the Open Items MCP App automatically knows available workspaces even on {} entrypoint launch.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { WorkspaceChoice } from '../shared/types';
import { fileUriToFsPath, normalizeFsPathKey } from './fsStore';

interface AntigravityProjectJson {
  id?: string;
  name?: string;
  projectResources?: {
    resources?: Array<{
      gitFolder?: {
        folderUri?: string;
      };
      folderUri?: string;
    }>;
  };
}

const DEFAULT_CANDIDATE_RELS = [
  ['docs', 'open-items.md'],
  ['docs', 'releases', 'open-items.md'],
  ['open-items.md'],
];

export function findFirstBacklogInRoot(root: string): { backlogPath?: string; mtimeMs: number } {
  for (const rel of DEFAULT_CANDIDATE_RELS) {
    const candidate = path.join(root, ...rel);
    if (fs.existsSync(candidate)) {
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) {
          return { backlogPath: candidate, mtimeMs: st.mtimeMs };
        }
      } catch {
        // Ignore inaccessible files.
      }
    }
  }
  return { mtimeMs: 0 };
}

export function discoverAntigravityWorkspaces(
  projectsDir: string = path.join(os.homedir(), '.gemini', 'config', 'projects'),
  extraRoots: readonly string[] = []
): WorkspaceChoice[] {
  const discovered: Array<WorkspaceChoice & { hasBacklog: boolean; mtimeMs: number }> = [];
  const seen = new Set<string>();

  const registerRoot = (rawRoot: string, customName?: string): void => {
    const fsPath = fileUriToFsPath(rawRoot);
    if (!fsPath || !fs.existsSync(fsPath)) {
      return;
    }
    try {
      if (!fs.statSync(fsPath).isDirectory()) {
        return;
      }
    } catch {
      return;
    }
    const key = normalizeFsPathKey(fsPath);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    const { backlogPath, mtimeMs } = findFirstBacklogInRoot(fsPath);
    discovered.push({
      name: (customName ?? '').trim() || path.basename(fsPath),
      root: fsPath,
      backlogPath,
      hasBacklog: Boolean(backlogPath),
      mtimeMs,
    });
  };

  for (const root of extraRoots) {
    registerRoot(root);
  }

  if (fs.existsSync(projectsDir)) {
    try {
      for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) {
          continue;
        }
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(projectsDir, entry.name), 'utf8')) as AntigravityProjectJson;
          const resources = parsed.projectResources?.resources ?? [];
          for (const res of resources) {
            const uri = res.gitFolder?.folderUri ?? res.folderUri;
            if (uri) {
              registerRoot(uri, parsed.name);
            }
          }
        } catch {
          // Skip malformed project file.
        }
      }
    } catch {
      // Ignore unreadable projects directory.
    }
  }

  discovered.sort((a, b) => {
    if (a.hasBacklog !== b.hasBacklog) {
      return a.hasBacklog ? -1 : 1;
    }
    if (b.mtimeMs !== a.mtimeMs) {
      return b.mtimeMs - a.mtimeMs;
    }
    return a.name.localeCompare(b.name);
  });

  return discovered.map(({ name, root, backlogPath }) => ({ name, root, backlogPath }));
}

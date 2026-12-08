// Filesystem-backed FileStore and cross-platform URI helpers for Antigravity hosts.
// Pure Node.js: zero VS Code imports.

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { FileStore } from '../transaction';

export function normalizeFsPathKey(filePath: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(filePath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function fileUriToFsPath(uriOrPath: string): string | undefined {
  const firstLine = String(uriOrPath ?? '').split(/\r?\n/)[0].trim();
  if (!firstLine) {
    return undefined;
  }
  if (firstLine.startsWith('file://')) {
    try {
      return path.resolve(fileURLToPath(firstLine));
    } catch {
      return undefined;
    }
  }
  if (path.isAbsolute(firstLine)) {
    return path.resolve(firstLine);
  }
  return undefined;
}

export function fsPathToFileUri(fsPath: string): string {
  return pathToFileURL(path.resolve(fsPath)).toString();
}

export function isPathWithinRoots(
  candidatePath: string,
  allowedRoots: readonly string[],
  platform: NodeJS.Platform = process.platform
): boolean {
  const sep = platform === 'win32' ? '\\' : '/';
  const normalize = (p: string): string => {
    const resolved = platform === 'win32' ? path.win32.resolve(p).toLowerCase() : path.posix.resolve(p);
    return resolved.endsWith(sep) && resolved.length > 1 ? resolved.slice(0, -1) : resolved;
  };
  const target = normalize(candidatePath);
  for (const root of allowedRoots) {
    if (!root) {
      continue;
    }
    const base = normalize(root);
    if (target === base || target.startsWith(base + sep)) {
      return true;
    }
  }
  return false;
}

export const fsFileStore: FileStore = {
  read(filePath: string): string | undefined {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : undefined;
  },

  write(filePath: string, content: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
  },

  remove(filePath: string): void {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  },
};

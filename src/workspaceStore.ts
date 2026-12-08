// ── FileStore on top of the workspace ────────────────────────────────────────
// Files open in an editor are read from, and written through, their TextDocument
// (WorkspaceEdit + save): unsaved edits in the buffer are never overwritten by a
// write on disk. Files nobody has open are read and written with fs.

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import type { FileStore } from './transaction';

/**
 * Comparable form of a path. On Windows VS Code reports the drive letter in lower
 * case (`c:\…`) while Node reports it in upper case, and the file system is
 * case-insensitive anyway.
 */
export function samePathKey(filePath: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(filePath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function openDocument(filePath: string): vscode.TextDocument | undefined {
  const target = samePathKey(filePath);
  return vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && samePathKey(d.uri.fsPath) === target);
}

export const workspaceStore: FileStore = {
  read(filePath: string): string | undefined {
    const doc = openDocument(filePath);
    if (doc) { return doc.getText(); }
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : undefined;
  },

  async write(filePath: string, content: string): Promise<void> {
    const doc = openDocument(filePath);
    if (!doc) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, 'utf8');
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    const last = doc.lineAt(doc.lineCount - 1);
    edit.replace(doc.uri, new vscode.Range(0, 0, last.lineNumber, last.text.length), content);
    await vscode.workspace.applyEdit(edit);
    await doc.save();
  },

  remove(filePath: string): void {
    if (fs.existsSync(filePath)) { fs.unlinkSync(filePath); }
  },
};

/**
 * Open documents with unsaved changes among `paths`, other than `except`.
 * A transaction saves the files it touches, so these would be saved too.
 */
export function dirtyDocuments(paths: string[], except?: string): string[] {
  const exceptPath = except ? samePathKey(except) : undefined;
  return paths
    .map(p => openDocument(p))
    .filter((d): d is vscode.TextDocument => !!d && d.isDirty && samePathKey(d.uri.fsPath) !== exceptPath)
    .map(d => d.uri.fsPath);
}

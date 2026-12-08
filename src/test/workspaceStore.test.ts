import * as assert from 'assert';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { workspaceStore, dirtyDocuments, samePathKey } from '../workspaceStore';
import { sameText } from '../transaction';

suite('workspaceStore', () => {

  test('samePathKey — case-insensitive on Windows only', () => {
    assert.strictEqual(samePathKey('C:/Repo/A.md', 'win32'), samePathKey('c:/repo/a.md', 'win32'));
    assert.notStrictEqual(samePathKey('/repo/A.md', 'linux'), samePathKey('/repo/a.md', 'linux'));
    assert.strictEqual(samePathKey('/repo/a.md'), samePathKey('/repo/./a.md'));
  });

  let dir: string;
  let file: string;

  setup(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oit-ws-'));
    file = path.join(dir, 'note.md');
    fs.writeFileSync(file, 'on disk', 'utf8');
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* */ }
  });

  test('closed files: fs read, write into new folders, remove', async () => {
    assert.strictEqual(workspaceStore.read(file), 'on disk');
    assert.strictEqual(workspaceStore.read(path.join(dir, 'missing.md')), undefined);

    const nested = path.join(dir, 'a', 'b', 'new.md');
    await workspaceStore.write(nested, 'created');
    assert.strictEqual(fs.readFileSync(nested, 'utf8'), 'created');

    await workspaceStore.remove(nested);
    assert.strictEqual(fs.existsSync(nested), false);
    await workspaceStore.remove(nested);
  });

  test('open files: read from the buffer, written through the document and saved', async () => {
    const doc = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(doc);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, new vscode.Position(0, 0), 'unsaved + ');
    await vscode.workspace.applyEdit(edit);

    assert.strictEqual(workspaceStore.read(file), 'unsaved + on disk', 'the buffer wins over the disk');
    assert.deepStrictEqual(dirtyDocuments([file, path.join(dir, 'other.md')]), [doc.uri.fsPath]);
    assert.deepStrictEqual(dirtyDocuments([file], file), [], 'the bound document is excluded');

    await workspaceStore.write(file, 'written by an action\nsecond line');
    assert.ok(sameText(doc.getText(), 'written by an action\nsecond line'), 'the editor may use its own line endings');
    assert.strictEqual(doc.isDirty, false);
    assert.ok(sameText(fs.readFileSync(file, 'utf8'), 'written by an action\nsecond line'));
    assert.deepStrictEqual(dirtyDocuments([file]), []);
  });
});

import * as assert from 'assert';
import { Transaction, sameText, type FileStore } from '../transaction';

class MemoryStore implements FileStore {
  public files = new Map<string, string>();
  public log: string[] = [];
  constructor(initial: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initial)) { this.files.set(k, v); }
  }
  read(path: string): string | undefined { return this.files.get(path); }
  write(path: string, content: string): void { this.log.push(`write ${path}`); this.files.set(path, content); }
  async remove(path: string): Promise<void> { this.log.push(`remove ${path}`); this.files.delete(path); }
}

suite('Transaction', () => {

  test('stages writes, commits them together, reads its own staged content', async () => {
    const store = new MemoryStore({ 'backlog.md': 'old backlog', 'minutes.md': 'old minutes' });
    const tx = new Transaction(store, 'Import RF-1.30');

    tx.write('backlog.md', 'new backlog');
    tx.update('minutes.md', c => c + ' → RF-1.30');
    tx.write('decisions/ADR-0002.md', 'new decision');
    assert.strictEqual(tx.read('backlog.md'), 'new backlog');
    assert.strictEqual(store.read('backlog.md'), 'old backlog', 'nothing written before commit');
    assert.deepStrictEqual(tx.staged, ['backlog.md', 'minutes.md', 'decisions/ADR-0002.md']);

    const committed = (await tx.commit())!;
    assert.strictEqual(committed.label, 'Import RF-1.30');
    assert.deepStrictEqual(committed.files, ['backlog.md', 'minutes.md', 'decisions/ADR-0002.md']);
    assert.strictEqual(store.read('minutes.md'), 'old minutes → RF-1.30');
    assert.strictEqual(committed.isCurrent(), true);
  });

  test('revert restores originals and deletes created files, in reverse order', async () => {
    const store = new MemoryStore({ 'a.md': 'A' });
    const tx = new Transaction(store, 'x');
    tx.write('a.md', 'A2');
    tx.write('a.md', 'A3');
    tx.write('new.md', 'N');
    const committed = (await tx.commit())!;
    store.log = [];

    await committed.revert();
    assert.strictEqual(store.read('a.md'), 'A', 'the original, not an intermediate staged value');
    assert.strictEqual(store.read('new.md'), undefined);
    assert.deepStrictEqual(store.log, ['remove new.md', 'write a.md']);
  });

  test('isCurrent turns false as soon as a touched file changes afterwards', async () => {
    const store = new MemoryStore({ 'a.md': 'A' });
    const tx = new Transaction(store, 'x');
    tx.write('a.md', 'B');
    const committed = (await tx.commit())!;
    store.files.set('a.md', 'edited by hand');
    assert.strictEqual(committed.isCurrent(), false);
  });

  test('no-op writes are dropped; an empty transaction commits nothing', async () => {
    const store = new MemoryStore({ 'a.md': 'A', 'b.md': 'B' });
    const tx = new Transaction(store, 'x');
    tx.write('a.md', 'A');
    tx.write('b.md', 'B2');
    const committed = (await tx.commit())!;
    assert.deepStrictEqual(committed.files, ['b.md']);
    assert.deepStrictEqual(store.log, ['write b.md']);

    const empty = new Transaction(store, 'nothing');
    empty.write('a.md', 'A');
    assert.strictEqual(await empty.commit(), undefined);
  });

  test('sameText — line endings do not count; missing files only match missing files', async () => {
    assert.strictEqual(sameText('a\r\nb', 'a\nb'), true);
    assert.strictEqual(sameText('a\nb', 'a\nc'), false);
    assert.strictEqual(sameText(undefined, undefined), true);
    assert.strictEqual(sameText(undefined, ''), false);

    const store = new MemoryStore({ 'a.md': 'x' });
    const tx = new Transaction(store, 'x');
    tx.write('a.md', 'line 1\nline 2');
    const committed = (await tx.commit())!;
    store.files.set('a.md', 'line 1\r\nline 2');
    assert.strictEqual(committed.isCurrent(), true, 'an editor switching to CRLF is not an edit');
  });

  test('update on a missing file is skipped', async () => {
    const store = new MemoryStore();
    const tx = new Transaction(store, 'x');
    tx.update('missing.md', c => c + '!');
    assert.deepStrictEqual(tx.staged, []);
  });
});

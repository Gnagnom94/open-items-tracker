import * as assert from 'assert';
import * as path from 'path';
import type { FileStore } from '../transaction';
import {
  createDecision, supersedeDecision, updateDecisionField, updateDecisionSection,
  importInboxEntry, resolveInboxEntry, decisionFieldUpdate, locateBacklog, refreshIndex, INDEX_MARKER,
  type ActionContext,
} from '../registerActions';
import { formatDecisionFile, parseDecision } from '../decisions';
import { SCHEMA_V2_MARKER } from '../itemLine';

const ROOT = path.join(path.sep, 'ws');
const REG = path.join(ROOT, 'docs', 'decisions');
const BACKLOG = path.join(ROOT, 'docs', 'open-items.md');
const CALL = path.join(ROOT, 'docs', 'calls', '2026-09-17_call.md');

class MemoryStore implements FileStore {
  files = new Map<string, string>();
  read(p: string): string | undefined { return this.files.get(p); }
  write(p: string, c: string): void { this.files.set(p, c); }
  remove(p: string): void { this.files.delete(p); }
}

function adrPath(id: string, slug = 'x'): string { return path.join(REG, `${id}-${slug}.md`); }

function setup(): { store: MemoryStore; ctx: ActionContext } {
  const store = new MemoryStore();
  store.files.set(BACKLOG, [
    SCHEMA_V2_MARKER,
    '## M',
    '- [ ] **RF-1.1: Uno** — `Proto` · ADR-0001 · nota',
    '- [ ] **RF-1.2: Due** — `Spec` · ADR-0001',
  ].join('\n'));
  store.files.set(adrPath('ADR-0001'), formatDecisionFile({ id: 'ADR-0001', title: 'Baseline', date: '2026-05-08' }));
  store.files.set(adrPath('ADR-0002'), formatDecisionFile({ id: 'ADR-0002', title: 'Seconda', date: '2026-06-01' }));
  store.files.set(CALL, '| Task | Owner | P | Due | Status |\n|---|---|---|---|---|\n| Fare X | Matteo | High | | Pending |');
  const ctx: ActionContext = {
    store,
    backlogPath: BACKLOG,
    registerDir: REG,
    workspaceRoot: ROOT,
    listDecisionFiles: () => [...store.files.keys()].filter(p => path.dirname(p) === REG && /ADR-\d{4}/.test(path.basename(p))),
    today: '2026-09-18',
  };
  return { store, ctx };
}

const decisionIn = (store: MemoryStore, id: string) => {
  const p = [...store.files.keys()].find(k => path.basename(k).startsWith(id))!;
  return parseDecision({ path: p, content: store.files.get(p)! });
};

suite('Register actions', () => {

  test('createDecision — file, index and item link in one transaction', async () => {
    const { store, ctx } = setup();
    const { tx, id } = createDecision(ctx, { title: 'Totem con PIN', source: 'docs/calls/2026-09-17_call.md', rawLine: '- [ ] **RF-1.2: Due** — `Spec` · ADR-0001' });
    assert.strictEqual(id, 'ADR-0003');
    assert.strictEqual(tx.label, 'Created ADR-0003');
    const committed = (await tx.commit())!;
    assert.deepStrictEqual(committed.files.map(f => path.basename(f)).sort(), ['ADR-0003-totem-con-pin.md', 'README.md', 'open-items.md']);
    assert.strictEqual(decisionIn(store, 'ADR-0003').date, '2026-09-18');
    assert.ok(store.files.get(BACKLOG)!.includes('- [ ] **RF-1.2: Due** — `Spec` · ADR-0003'));
    assert.ok(store.files.get(path.join(REG, 'README.md'))!.includes('[ADR-0003](ADR-0003-totem-con-pin.md)'));
  });

  test('createDecision — defaults, and superseding in the same step', async () => {
    const { store, ctx } = setup();
    const { tx } = createDecision(ctx, { supersedes: 'ADR-0002', status: 'proposed', date: '2026-01-01', context: 'c', decision: 'd' });
    await tx.commit();
    const created = decisionIn(store, 'ADR-0003');
    assert.deepStrictEqual([created.title, created.status, created.date, created.supersedes], ['Nuova decisione', 'proposed', '2026-01-01', ['ADR-0002']]);
    assert.strictEqual(decisionIn(store, 'ADR-0002').status, 'superseded');
  });

  test('createDecision — superseding an unknown decision only records the reference', async () => {
    const { store, ctx } = setup();
    await createDecision(ctx, { title: 'X', supersedes: 'ADR-0099' }).tx.commit();
    assert.deepStrictEqual(decisionIn(store, 'ADR-0003').supersedes, ['ADR-0099']);
  });

  test('supersedeDecision — existing replacement, selected items move to rework', async () => {
    const { store, ctx } = setup();
    const result = supersedeDecision(ctx, {
      oldId: 'ADR-0001', newId: 'ADR-0002',
      itemRawLines: ['- [ ] **RF-1.1: Uno** — `Proto` · ADR-0001 · nota'], delta: 'Oggi: a → Target: b',
    })!;
    assert.strictEqual(result.tx.label, 'ADR-0001 superseded by ADR-0002');
    await result.tx.commit();
    assert.strictEqual(decisionIn(store, 'ADR-0001').status, 'superseded');
    assert.deepStrictEqual(decisionIn(store, 'ADR-0002').supersedes, ['ADR-0001']);
    const backlog = store.files.get(BACKLOG)!;
    assert.ok(backlog.includes('- [ ] **RF-1.1: Uno** ♻️ — `Proto` · ADR-0001 → ADR-0002 · Oggi: a → Target: b'));
    assert.ok(backlog.includes('- [ ] **RF-1.2: Due** — `Spec` · ADR-0001'), 'unselected items untouched');
  });

  test('supersedeDecision — a new decision created for the replacement', async () => {
    const { store, ctx } = setup();
    const result = supersedeDecision(ctx, { oldId: 'ADR-0002', newTitle: 'Terza via' })!;
    assert.strictEqual(result.newId, 'ADR-0003');
    await result.tx.commit();
    assert.deepStrictEqual(decisionIn(store, 'ADR-0003').supersedes, ['ADR-0002']);
    assert.strictEqual(decisionIn(store, 'ADR-0002').status, 'superseded');
  });

  test('supersedeDecision — invalid requests return undefined', () => {
    const { ctx } = setup();
    assert.strictEqual(supersedeDecision(ctx, { oldId: '' }), undefined);
    assert.strictEqual(supersedeDecision(ctx, { oldId: 'ADR-0001' }), undefined);
    assert.strictEqual(supersedeDecision(ctx, { oldId: 'ADR-0001', newTitle: '  ' }), undefined);
    assert.strictEqual(supersedeDecision(ctx, { oldId: 'ADR-0001', newId: 'ADR-0001' }), undefined);
    assert.strictEqual(supersedeDecision(ctx, { oldId: 'ADR-0001', newId: 'ADR-0099' }), undefined);
  });

  test('updateDecisionField — each field; unknown decision or bad status are rejected', async () => {
    const { store, ctx } = setup();
    for (const [field, value] of [
      ['status', 'rejected'], ['title', 'Nuovo titolo'], ['date', '2026-02-02'], ['source', 'docs/calls/x.md'],
      ['scopeChange', true], ['supersedes', ['ADR-0002']],
    ] as const) {
      await updateDecisionField(ctx, 'ADR-0001', field, value)!.commit();
    }
    const d = decisionIn(store, 'ADR-0001');
    assert.deepStrictEqual(
      [d.status, d.title, d.date, d.source, d.scopeChange, d.supersedes],
      ['rejected', 'Nuovo titolo', '2026-02-02', 'docs/calls/x.md', true, ['ADR-0002']]
    );
    assert.ok(store.files.get(path.join(REG, 'README.md'))!.includes('Nuovo titolo'));

    await updateDecisionField(ctx, 'ADR-0001', 'scopeChange', false)!.commit();
    await updateDecisionField(ctx, 'ADR-0001', 'supersedes', 'not a list')!.commit();
    await updateDecisionField(ctx, 'ADR-0001', 'source', undefined)!.commit();
    const cleared = decisionIn(store, 'ADR-0001');
    assert.deepStrictEqual([cleared.scopeChange, cleared.supersedes, cleared.source], [false, [], undefined]);

    assert.strictEqual(updateDecisionField(ctx, 'ADR-0099', 'title', 'x'), undefined);
    assert.strictEqual(updateDecisionField(ctx, 'ADR-0001', 'status', 'bogus'), undefined);
  });

  test('updateDecisionSection — writes one section; unknown decision rejected', async () => {
    const { store, ctx } = setup();
    await updateDecisionSection(ctx, 'ADR-0002', 'decision', 'Si fa così')!.commit();
    assert.strictEqual(decisionIn(store, 'ADR-0002').sections.find(s => s.key === 'decision')!.text, 'Si fa così');
    assert.strictEqual(updateDecisionSection(ctx, 'ADR-0099', 'context', 'x'), undefined);
  });

  test('importInboxEntry — item plus back-reference; without id the source is untouched', async () => {
    const { store, ctx } = setup();
    const tx = importInboxEntry(ctx, {
      parentRawLine: '## M', text: ' Fare X ', itemId: 'RF-1.3',
      sourcePath: 'docs/calls/2026-09-17_call.md', sourceLabel: 'call', rawLine: '| Fare X | Matteo | High | | Pending |', kind: 'call',
    })!;
    assert.strictEqual(tx.label, 'Imported RF-1.3');
    await tx.commit();
    assert.ok(store.files.get(BACKLOG)!.includes('- [ ] **RF-1.3: Fare X** — `Spec` · da [call](docs/calls/2026-09-17_call.md)'));
    assert.ok(store.files.get(CALL)!.includes('| Pending → RF-1.3 |'));

    const { store: s2, ctx: c2 } = setup();
    const noId = importInboxEntry(c2, { parentRawLine: '## M', text: 'Senza id', sourcePath: 'docs/calls/2026-09-17_call.md', rawLine: '| Fare X | Matteo | High | | Pending |' })!;
    assert.strictEqual(noId.label, 'Imported Senza id');
    await noId.commit();
    assert.ok(!s2.files.get(CALL)!.includes('→'));
    assert.ok(s2.files.get(BACKLOG)!.includes('**Senza id** — `Spec` · da [docs/calls/2026-09-17_call.md]'));

    const { store: s3, ctx: c3 } = setup();
    await importInboxEntry(c3, { parentRawLine: '## M', text: 'Nessuna fonte', adrRefs: ['ADR-0002'] })!.commit();
    assert.ok(s3.files.get(BACKLOG)!.includes('- [ ] **Nessuna fonte** — `Spec` · ADR-0002'));

    assert.strictEqual(importInboxEntry(ctx, { parentRawLine: '', text: 'x' }), undefined);
    assert.strictEqual(importInboxEntry(ctx, { parentRawLine: '## M', text: '  ' }), undefined);
  });

  test('importInboxEntry — absolute source paths and a missing workspace root', async () => {
    const { store, ctx } = setup();
    const noRoot = { ...ctx, workspaceRoot: undefined };
    await importInboxEntry(noRoot, {
      parentRawLine: '## M', text: 'Fare X', itemId: 'RF-1.4', sourcePath: CALL,
      rawLine: '| Fare X | Matteo | High | | Pending |',
    })!.commit();
    assert.ok(store.files.get(CALL)!.includes('→ RF-1.4'));
    assert.ok(store.files.get(CALL)!.includes('| Pending → RF-1.4 |'), 'kind defaults to a call row');
  });

  test('resolveInboxEntry — link to an existing item, or discard with `→ —`', async () => {
    const { store, ctx } = setup();
    const link = resolveInboxEntry(ctx, { sourcePath: 'docs/calls/2026-09-17_call.md', rawLine: '| Fare X | Matteo | High | | Pending |', kind: 'call', itemId: 'RF-1.1' })!;
    assert.strictEqual(link.label, 'Linked to RF-1.1');
    await link.commit();
    assert.ok(store.files.get(CALL)!.includes('| Pending → RF-1.1 |'));
    assert.ok(!store.files.get(BACKLOG)!.includes('Fare X'), 'no backlog item is created');

    const { store: s2, ctx: c2 } = setup();
    const discard = resolveInboxEntry(c2, { sourcePath: 'docs/calls/2026-09-17_call.md', rawLine: '| Fare X | Matteo | High | | Pending |', kind: 'call' })!;
    assert.strictEqual(discard.label, 'Discarded action item');
    await discard.commit();
    assert.ok(s2.files.get(CALL)!.includes('| Pending → — |'));

    assert.strictEqual(resolveInboxEntry(ctx, { sourcePath: '', rawLine: 'x', kind: 'call' }), undefined);
    assert.strictEqual(resolveInboxEntry(ctx, { sourcePath: 'a.md', rawLine: '', kind: 'call' }), undefined);
  });
});

suite('Register actions — ADR editor helpers', () => {

  test('decisionFieldUpdate — maps each UI field; rejects unknown statuses', () => {
    assert.deepStrictEqual(decisionFieldUpdate('status', 'accepted'), { status: 'accepted' });
    assert.strictEqual(decisionFieldUpdate('status', 'bogus'), undefined);
    assert.deepStrictEqual(decisionFieldUpdate('scopeChange', true), { scopeChange: true });
    assert.deepStrictEqual(decisionFieldUpdate('scopeChange', 'yes'), { scopeChange: false });
    assert.deepStrictEqual(decisionFieldUpdate('supersedes', ['ADR-0001', 2]), { supersedes: ['ADR-0001', '2'] });
    assert.deepStrictEqual(decisionFieldUpdate('title', 'T'), { title: 'T' });
    assert.deepStrictEqual(decisionFieldUpdate('date', undefined), { date: '' });
  });

  test('locateBacklog — next to decisions/, then workspace defaults, then the stored path', () => {
    const adrFile = path.join(ROOT, 'docs', 'decisions', 'ADR-0001-x.md');
    const sibling = path.join(ROOT, 'docs', 'open-items.md');
    const releases = path.join(ROOT, 'docs', 'releases', 'open-items.md');
    const stored = path.join(ROOT, 'elsewhere.md');
    const only = (...present: string[]) => (p: string) => present.includes(p);

    assert.strictEqual(locateBacklog(adrFile, ROOT, stored, only(sibling, releases, stored)), sibling);
    assert.strictEqual(locateBacklog(adrFile, ROOT, stored, only(releases, stored)), releases);
    assert.strictEqual(locateBacklog(adrFile, ROOT, stored, only(stored)), stored);
    assert.strictEqual(locateBacklog(adrFile, undefined, undefined, only()), undefined);
  });

  test('refreshIndex — rewrites a generated index only', async () => {
    const { store, ctx } = setup();
    const index = path.join(REG, 'README.md');
    const files = ctx.listDecisionFiles();

    assert.strictEqual(refreshIndex(store, REG, files), undefined, 'no index: nothing to do');
    store.files.set(index, '# Hand-written index');
    assert.strictEqual(refreshIndex(store, REG, files), undefined, 'a hand-written README is never touched');

    store.files.set(index, INDEX_MARKER + ' -->\nstale');
    const tx = refreshIndex(store, REG, [...files, path.join(REG, 'ADR-0009-gone.md')])!;
    assert.strictEqual(tx.label, 'Regenerated decision index');
    await tx.commit();
    assert.ok(store.files.get(index)!.includes('[ADR-0002](ADR-0002-x.md) | Seconda'));
    assert.ok(!store.files.get(index)!.includes('stale'));
  });
});

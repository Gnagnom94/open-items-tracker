import * as assert from 'assert';
import {
  SCHEMA_V2_MARKER, isSchemaV2, hasV2Metadata, parseItemLine, formatItemLine,
  statusOf, itemIdOf, adrChangesOf, issuesOf, withStatus, withEvidence,
  type ItemLineModel,
} from '../itemLine';
import { parseDocument } from '../parser';
import {
  toggleItem, changeItemStatus, changeItemEvidence, editItemText, editItemNote, addItem,
  addDetailedItem, setItemDecisions, markItemRework,
} from '../fileTransforms';
import { computeGitDiff } from '../webview/gitDiff';

const TODAY = new Date().toISOString().slice(0, 10);

function model(overrides: Partial<ItemLineModel> = {}): ItemLineModel {
  return { checked: false, text: 'RF-1.1: Task', markers: [], adrRefs: [], ...overrides };
}

suite('Schema v2 — itemLine', () => {

  // ── detection ──────────────────────────────────────────────────────────────

  test('isSchemaV2 — string and line array', () => {
    assert.strictEqual(isSchemaV2(`${SCHEMA_V2_MARKER}\n# T`), true);
    assert.strictEqual(isSchemaV2('# T'), false);
    assert.strictEqual(isSchemaV2(['# T', SCHEMA_V2_MARKER]), true);
    assert.strictEqual(isSchemaV2(['# T']), false);
  });

  test('hasV2Metadata — each trigger and none', () => {
    assert.strictEqual(hasV2Metadata('- [ ] **A** — `Spec`'), true);
    assert.strictEqual(hasV2Metadata('- [ ] **A** — ADR-0001'), true);
    assert.strictEqual(hasV2Metadata('- [ ] **A** ♻️'), true);
    assert.strictEqual(hasV2Metadata('- [ ] ~~**A**~~ ⛔'), true);
    assert.strictEqual(hasV2Metadata('- [ ] **A** 🔄 — note'), false);
  });

  // ── parse ──────────────────────────────────────────────────────────────────

  test('parseItemLine — non-item line returns null', () => {
    assert.strictEqual(parseItemLine('## Module'), null);
  });

  test('parseItemLine — done v2 item with evidence, ADR, date and note with links', () => {
    const m = parseItemLine('- [x] ~~**RF-7.1: NL query**~~ — `Impl` · ADR-0021 · done (2026-09-17). See [a.py](backend/a.py).')!;
    assert.deepStrictEqual(m, {
      checked: true, text: 'RF-7.1: NL query', markers: [], evidence: 'Impl',
      adrRefs: ['ADR-0021'], date: '2026-09-17', note: 'See [a.py](backend/a.py).',
    });
  });

  test('parseItemLine — rework item keeps ADR change and delta note', () => {
    const m = parseItemLine('- [ ] **RF-1.1: Soci** ♻️ — `Proto` · ADR-0002 → ADR-0014 · Oggi: manuale → Target: calcolato')!;
    assert.deepStrictEqual(m.markers, ['♻️']);
    assert.strictEqual(m.evidence, 'Proto');
    assert.deepStrictEqual(m.adrRefs, ['ADR-0002 → ADR-0014']);
    assert.strictEqual(m.note, 'Oggi: manuale → Target: calcolato');
  });

  test('parseItemLine — uppercase X, no bold, no dash, all markers', () => {
    const m = parseItemLine('- [X] plain 🔮 🔄 ⛔ ♻')!;
    assert.strictEqual(m.checked, true);
    assert.strictEqual(m.text, 'plain');
    assert.deepStrictEqual(m.markers, ['🔄', '♻️', '🔮', '⛔']);
    assert.strictEqual(m.note, undefined);
  });

  test('parseItemLine — metadata stops at first free-text segment; later evidence stays in note', () => {
    const m = parseItemLine('- [ ] **A** — `Spec` · ADR-0001, ADR-0002 · free text · `Impl` · more')!;
    assert.strictEqual(m.evidence, 'Spec');
    assert.deepStrictEqual(m.adrRefs, ['ADR-0001, ADR-0002']);
    assert.strictEqual(m.note, 'free text · `Impl` · more');
  });

  test('parseItemLine — duplicate evidence segment becomes note', () => {
    const m = parseItemLine('- [ ] **A** — `Spec` · `Proto`')!;
    assert.strictEqual(m.evidence, 'Spec');
    assert.strictEqual(m.note, '`Proto`');
  });

  test('parseItemLine — done segment without note, and empty tail', () => {
    assert.strictEqual(parseItemLine('- [x] ~~**A**~~ — done (2026-01-01).')!.note, undefined);
    assert.strictEqual(parseItemLine('- [x] ~~**A**~~ — done (2026-01-01).')!.date, '2026-01-01');
    assert.strictEqual(parseItemLine('- [ ] **A** — ')!.note, undefined);
  });

  // ── format ─────────────────────────────────────────────────────────────────

  test('formatItemLine — round-trips canonical lines', () => {
    const lines = [
      '- [x] ~~**RF-7.1: NL query**~~ — `Impl` · ADR-0021 · done (2026-09-17). See [a.py](backend/a.py).',
      '- [ ] **RF-1.1: Soci** ♻️ — `Proto` · ADR-0002 → ADR-0014 · Oggi: manuale → Target: calcolato',
      '- [ ] ~~**RF-1.12: Old**~~ ⛔ — `Proto` · ADR-0002 → ADR-0013 · assorbito da RF-1.31',
      '- [ ] **RF-2.2: Worker** 🔄 — `Impl` · ADR-0005',
      '- [ ] **Bare**',
    ];
    for (const l of lines) { assert.strictEqual(formatItemLine(parseItemLine(l)!), l); }
  });

  test('formatItemLine — checked without date puts note as plain segment', () => {
    assert.strictEqual(
      formatItemLine(model({ checked: true, evidence: 'Impl', note: 'n' })),
      '- [x] ~~**RF-1.1: Task**~~ — `Impl` · n'
    );
  });

  // ── derived values ─────────────────────────────────────────────────────────

  test('statusOf — precedence archived > rework > done > future > partial > open', () => {
    assert.strictEqual(statusOf(model(), true), 'archived');
    assert.strictEqual(statusOf(model({ markers: ['⛔'] })), 'archived');
    assert.strictEqual(statusOf(model({ markers: ['♻️'], checked: true })), 'rework');
    assert.strictEqual(statusOf(model({ checked: true, markers: ['🔄'] })), 'done');
    assert.strictEqual(statusOf(model({ markers: ['🔮', '🔄'] })), 'future');
    assert.strictEqual(statusOf(model({ markers: ['🔄'] })), 'partial');
    assert.strictEqual(statusOf(model()), 'open');
  });

  test('itemIdOf — dotted, multi-part and missing ids', () => {
    assert.strictEqual(itemIdOf('RF-1.10: Title'), 'RF-1.10');
    assert.strictEqual(itemIdOf('RNF-SEC-05: Title'), 'RNF-SEC-05');
    assert.strictEqual(itemIdOf('No id here'), undefined);
  });

  test('adrChangesOf — arrows only', () => {
    assert.deepStrictEqual(adrChangesOf(model({ adrRefs: ['ADR-0001', 'ADR-0002 -> ADR-0003'] })), [['ADR-0002', 'ADR-0003']]);
  });

  test('issuesOf — each rule, and archived items have none', () => {
    assert.deepStrictEqual(issuesOf(model(), 'archived', true), []);
    assert.strictEqual(issuesOf(model(), 'open', true).length, 1);
    assert.strictEqual(issuesOf(model(), 'open', false).length, 0);
    assert.ok(issuesOf(model({ checked: true, evidence: 'Proto' }), 'done', true)[0].includes('requires `Impl`'));
    assert.deepStrictEqual(issuesOf(model({ checked: true, evidence: 'Impl' }), 'done', true), []);
    assert.ok(issuesOf(model({ checked: true, evidence: 'Impl', markers: ['🔄'] }), 'done', true)[0].includes('cannot be partial'));
    assert.strictEqual(issuesOf(model({ checked: true, evidence: 'Impl', markers: ['♻️'], adrRefs: ['ADR-1 → ADR-2'] }), 'rework', true).length, 2);
    assert.ok(issuesOf(model({ evidence: 'Proto', markers: ['♻️'] }), 'rework', true)[0].includes('ADR-old → ADR-new'));
    assert.deepStrictEqual(issuesOf(model({ evidence: 'Proto', markers: ['♻️'], adrRefs: ['ADR-0001 → ADR-0002'] }), 'rework', true), []);
  });

  // ── mutations ──────────────────────────────────────────────────────────────

  test('withStatus — done sets Impl in v2 docs, keeps an existing date, clears markers', () => {
    const done = withStatus(model({ markers: ['♻️'], evidence: 'Proto' }), 'done', TODAY, false);
    assert.strictEqual(done.checked, true);
    assert.strictEqual(done.evidence, 'Impl');
    assert.strictEqual(done.date, TODAY);
    assert.deepStrictEqual(done.markers, []);
    assert.strictEqual(withStatus(model(), 'done', TODAY, true).evidence, 'Impl');
    assert.strictEqual(withStatus(model(), 'done', TODAY, false).evidence, undefined);
    assert.strictEqual(withStatus(model({ checked: true, date: '2026-01-01' }), 'done', TODAY, true).date, '2026-01-01');
    assert.strictEqual(withStatus(model({ checked: true }), 'done', TODAY, true).date, TODAY);
  });

  test('withStatus — every non-done status unchecks and sets its marker', () => {
    const base = model({ checked: true, date: '2026-01-01', evidence: 'Impl' });
    const expected: Array<[Parameters<typeof withStatus>[1], string[]]> = [
      ['open', []], ['partial', ['🔄']], ['future', ['🔮']], ['rework', ['♻️']], ['archived', ['⛔']],
    ];
    for (const [status, markers] of expected) {
      const r = withStatus(base, status, TODAY, true);
      assert.strictEqual(r.checked, false);
      assert.strictEqual(r.date, undefined);
      assert.deepStrictEqual(r.markers, markers);
      assert.strictEqual(r.evidence, 'Impl');
    }
  });

  test('withEvidence — non-Impl unchecks, Impl keeps checked, unchecked unaffected', () => {
    const checked = model({ checked: true, date: '2026-01-01', evidence: 'Impl' });
    assert.deepStrictEqual(
      [withEvidence(checked, 'Proto').checked, withEvidence(checked, 'Proto').date],
      [false, undefined]
    );
    assert.strictEqual(withEvidence(checked, 'Impl').checked, true);
    assert.strictEqual(withEvidence(checked, undefined).checked, false);
    assert.strictEqual(withEvidence(model(), 'Spec').evidence, 'Spec');
  });
});

suite('Schema v2 — parser', () => {

  const V2_DOC = [
    SCHEMA_V2_MARKER,
    '# Open Items',
    '**Ultimo aggiornamento:** 2026-09-17 · **Registro decisioni:** [docs/decisions/](docs/decisions/README.md)',
    '',
    '## 📋 Modulo 1',
    'Context.',
    '- [x] ~~**RF-1.2: Impl done**~~ — `Impl` · ADR-0001 · done (2026-09-17). [m](backend/m.py)',
    '- [x] ~~**RF-1.3: Done in demo**~~ — `Proto` · ADR-0001 · done (2026-06-08).',
    '- [ ] **RF-1.1: Rework** ♻️ — `Proto` · ADR-0001 → ADR-0014 · Oggi: a → Target: b',
    '- [ ] **RF-1.4: Partial** 🔄 — `Impl` · ADR-0005',
    '- [ ] **RF-1.5: Spec** — `Spec` · ADR-0014',
    '- [ ] **RF-1.6: TBD** — `TBD` · ADR-0006',
    '- [ ] **RF-1.7: Untagged**',
    '- [?] not an item',
    '### Future',
    '- [ ] **RF-2.1: Later** 🔮 — `Spec` · ADR-0001',
    '',
    '## 🗄️ Archivio',
    '- [ ] ~~**RF-1.12: Old**~~ ⛔ — `Proto` · ADR-0002 → ADR-0013',
    '- [ ] **RF-1.13: In archive without marker** — `Proto`',
  ].join('\n');

  test('parseDocument — v2 schema, stats and coverage exclude future/archived and non-Impl done', () => {
    const doc = parseDocument(V2_DOC);
    assert.strictEqual(doc.schemaVersion, 2);
    assert.strictEqual(doc.lastUpdated, '2026-09-17');
    const s = doc.stats;
    assert.strictEqual(s.total, 10);
    assert.strictEqual(s.done, 2);
    assert.strictEqual(s.rework, 1);
    assert.strictEqual(s.partial, 1);
    assert.strictEqual(s.open, 3);
    assert.strictEqual(s.future, 1);
    assert.strictEqual(s.archived, 2);
    assert.strictEqual(s.counted, 7);
    assert.strictEqual(s.completed, 1);
    assert.strictEqual(s.pct, 14);
    assert.deepStrictEqual(s.evidence, { Impl: 2, Proto: 1, Spec: 1, TBD: 1, none: 1 });
    assert.strictEqual(s.issues, 2); // RF-1.3 (checked Proto) + RF-1.7 (no tag)
  });

  test('parseDocument — v2 item fields and archive module', () => {
    const doc = parseDocument(V2_DOC);
    const [done, demo, rework] = doc.modules[0].items;
    assert.deepStrictEqual(
      { id: done.id, evidence: done.evidence, adrRefs: done.adrRefs, date: done.date, note: done.note, issues: done.issues },
      { id: 'RF-1.2', evidence: 'Impl', adrRefs: ['ADR-0001'], date: '2026-09-17', note: '[m](backend/m.py)', issues: undefined }
    );
    assert.ok(demo.issues![0].includes('requires `Impl`'));
    assert.strictEqual(rework.status, 'rework');
    assert.strictEqual(doc.modules[0].items.length, 7);
    assert.strictEqual(doc.modules[1].isArchive, true);
    assert.deepStrictEqual(doc.modules[1].items.map(i => i.status), ['archived', 'archived']);
    assert.strictEqual(doc.modules[0].isArchive, undefined);
  });

  test('parseDocument — v1 doc keeps v1 stats; v2 lines inside it are still parsed with metadata', () => {
    const doc = parseDocument([
      'Last updated: 2026-01-01',
      '## M',
      '- [x] ~~**A**~~ — done (2026-01-01).',
      '- [ ] **B** 🔮',
      '- [ ] **C** — `Spec` · ADR-0001',
      '## 🗄️ Archive',
      '- [ ] **D**',
    ].join('\n'));
    assert.strictEqual(doc.schemaVersion, 1);
    assert.strictEqual(doc.stats.counted, 4);
    assert.strictEqual(doc.stats.completed, 1);
    assert.strictEqual(doc.stats.pct, 25);
    const c = doc.modules[0].items[2];
    assert.strictEqual(c.evidence, 'Spec');
    assert.strictEqual(c.issues, undefined);
    assert.strictEqual(doc.modules[1].items[0].status, 'archived');
  });

  test('parseDocument — lastUpdated bold variants', () => {
    assert.strictEqual(parseDocument('**Last updated:** 2026-02-02\n## M').lastUpdated, '2026-02-02');
    assert.strictEqual(parseDocument('**Last updated**: 2026-03-03\n## M').lastUpdated, '2026-03-03');
  });
});

suite('Schema v2 — fileTransforms', () => {

  const DOC = [SCHEMA_V2_MARKER, '## M'];

  test('toggleItem — v2 line: check forces Impl and keeps ADR + note', () => {
    const line = '- [ ] **RF-1.5: Spec** — `Spec` · ADR-0014 · note';
    const r = toggleItem(line)([...DOC, line]);
    assert.strictEqual(r[2], `- [x] ~~**RF-1.5: Spec**~~ — \`Impl\` · ADR-0014 · done (${TODAY}). note`);
  });

  test('toggleItem — v2 line: uncheck keeps evidence and drops date', () => {
    const line = '- [x] ~~**A**~~ — `Impl` · ADR-0001 · done (2026-01-01). note';
    const r = toggleItem(line)(['## M', line]);
    assert.strictEqual(r[1], '- [ ] **A** — `Impl` · ADR-0001 · note');
  });

  test('toggleItem — preserves CRLF line ending', () => {
    const line = '- [ ] **A** — `Spec`\r';
    const r = toggleItem(line)([...DOC, line]);
    assert.ok(r[2].endsWith(`done (${TODAY}).\r`));
  });

  test('changeItemStatus — v2 statuses and rework/archived on a v1 line', () => {
    const line = '- [ ] **A** — `Proto` · ADR-0002 → ADR-0014';
    assert.strictEqual(changeItemStatus(line, 'rework')([...DOC, line])[2], '- [ ] **A** ♻️ — `Proto` · ADR-0002 → ADR-0014');
    const v1 = '- [ ] **Legacy** — note';
    assert.strictEqual(changeItemStatus(v1, 'archived')(['## M', v1])[1], '- [ ] ~~**Legacy**~~ ⛔ — note');
    assert.strictEqual(changeItemStatus(v1, 'partial')(['## M', v1])[1], '- [ ] **Legacy** 🔄 — note');
    assert.strictEqual(changeItemStatus(v1, 'rework')(['## M', v1])[1], '- [ ] **Legacy** ♻️ — note');
  });

  test('changeItemEvidence — sets, unchecks on non-Impl, clears; not found unchanged', () => {
    const line = '- [x] ~~**A**~~ — `Impl` · ADR-0001 · done (2026-01-01).';
    assert.strictEqual(changeItemEvidence(line, 'Proto')(['## M', line])[1], '- [ ] **A** — `Proto` · ADR-0001');
    const open = '- [ ] **B**';
    assert.strictEqual(changeItemEvidence(open, 'Spec')(['## M', open])[1], '- [ ] **B** — `Spec`');
    const tagged = '- [ ] **C** — `Spec` · n';
    assert.strictEqual(changeItemEvidence(tagged, undefined)(['## M', tagged])[1], '- [ ] **C** — n');
    const lines = ['## M', open];
    assert.deepStrictEqual(changeItemEvidence('- [ ] **Z**', 'Impl')(lines), lines);
  });

  test('editItemText / editItemNote — v2 lines keep metadata', () => {
    const line = '- [ ] **Old** 🔄 — `Impl` · ADR-0005 · old note';
    assert.strictEqual(editItemText(line, 'New')(['## M', line])[1], '- [ ] **New** 🔄 — `Impl` · ADR-0005 · old note');
    assert.strictEqual(editItemNote(line, 'new note')(['## M', line])[1], '- [ ] **Old** 🔄 — `Impl` · ADR-0005 · new note');
    assert.strictEqual(editItemNote(line, '  ')(['## M', line])[1], '- [ ] **Old** 🔄 — `Impl` · ADR-0005');
  });

  test('addItem — v2 document adds `Spec` evidence, v1 unchanged', () => {
    assert.strictEqual(addItem('## M', 'New')([...DOC])[2], '- [ ] **New** — `Spec`');
    assert.strictEqual(addItem('## M', 'New')(['## M'])[1], '- [ ] **New**');
  });
});

suite('Schema v2 — gitDiff', () => {

  test('computeGitDiff — dotted ids do not cross-match (RF-1.1 vs RF-1.10)', () => {
    const head = '## M\n- [ ] **RF-1.1: One**\n- [ ] **RF-1.10: Ten**';
    const cur = parseDocument('## M\n- [ ] **RF-1.10: Ten**\n- [ ] **RF-1.1: One**');
    const git = computeGitDiff(cur, head, true, 'modified');
    assert.strictEqual(git.stats.added, 0);
    assert.strictEqual(git.stats.deleted, 0);
  });

  test('computeGitDiff — evidence or ADR change marks item modified', () => {
    const head = `${SCHEMA_V2_MARKER}\n## M\n- [ ] **RF-1.1: A** — \`Spec\` · ADR-0001\n- [ ] **RF-1.2: B** — \`Spec\` · ADR-0001`;
    const cur = parseDocument(`${SCHEMA_V2_MARKER}\n## M\n- [ ] **RF-1.1: A** — \`Proto\` · ADR-0001\n- [ ] **RF-1.2: B** — \`Spec\` · ADR-0001 → ADR-0002`);
    const git = computeGitDiff(cur, head, true, 'modified');
    assert.strictEqual(git.stats.modified, 2);
  });
});

suite('Schema v2 — item creation and decision transforms', () => {

  test('addDetailedItem — id, evidence, decisions and note; sub-section parent; unknown parent', () => {
    const flat = ['## M', '- [ ] **A**'];
    assert.strictEqual(
      addDetailedItem('## M', { id: 'RF-1.2', title: 'Titolo', evidence: 'Proto', adrRefs: ['ADR-0001'], note: 'da [call](docs/calls/c.md)' })(flat)[2],
      '- [ ] **RF-1.2: Titolo** — `Proto` · ADR-0001 · da [call](docs/calls/c.md)'
    );

    // Sub-section parent: the item lands at the end of that sub-section, not of the module.
    const nested = ['## M', '### Sub', '- [ ] **B**', '### Other sub', '- [ ] **C**', '## Other'];
    assert.strictEqual(addDetailedItem('### Sub', { title: 'Senza id' })(nested)[3], '- [ ] **Senza id**');
    assert.deepStrictEqual(addDetailedItem('## Missing', { title: 'X' })(nested), nested);
  });

  test('addDetailedItem — v2 documents default to `Spec`', () => {
    const doc = [SCHEMA_V2_MARKER, '## M'];
    assert.strictEqual(addDetailedItem('## M', { title: 'Nuovo' })(doc)[2], '- [ ] **Nuovo** — `Spec`');
  });

  test('setItemDecisions — replaces refs; unknown line unchanged', () => {
    const line = '- [ ] **A** — `Spec` · ADR-0001 · nota';
    assert.strictEqual(setItemDecisions(line, ['ADR-0002', 'ADR-0003'])(['## M', line])[1], '- [ ] **A** — `Spec` · ADR-0002 · ADR-0003 · nota');
    const lines = ['## M', line];
    assert.deepStrictEqual(setItemDecisions('- [ ] **Z**', ['ADR-0001'])(lines), lines);
  });

  test('markItemRework — keeps unrelated decisions, replaces the pair, keeps the note when no delta', () => {
    const line = '- [x] ~~**A**~~ — `Impl` · ADR-0009 · ADR-0001 · done (2026-01-01). vecchia nota';
    assert.strictEqual(
      markItemRework(line, 'ADR-0001', 'ADR-0002')(['## M', line])[1],
      '- [ ] **A** ♻️ — `Impl` · ADR-0009 · ADR-0001 → ADR-0002 · vecchia nota'
    );
    assert.strictEqual(
      markItemRework(line, 'ADR-0001', 'ADR-0002', 'Oggi: x → Target: y')(['## M', line])[1],
      '- [ ] **A** ♻️ — `Impl` · ADR-0009 · ADR-0001 → ADR-0002 · Oggi: x → Target: y'
    );
    const lines = ['## M', line];
    assert.deepStrictEqual(markItemRework('- [ ] **Z**', 'ADR-0001', 'ADR-0002')(lines), lines);
  });
});

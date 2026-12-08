import * as assert from 'assert';
import {
  parseCallActions, parseDiaryOpenItems, buildInbox, textSimilarity, withBackReference, DISCARDED,
  type SourceDoc,
} from '../inbox';
import { parseDocument } from '../parser';
import { SCHEMA_V2_MARKER } from '../itemLine';

const CALL: SourceDoc = {
  path: 'docs/calls/reorganized/2026-09-17_revisione.md',
  content: [
    '# Call Minutes',
    '## 2. Key Decisions Made',
    '| Not | An | Action |',
    '## 3. Action Items',
    '| Task / Action | Owner | Priority | Due Date | Status |',
    '|---|---|---|---|---|',
    '| Predisporre istanza di test SGIT per il collaudo | Matteo Atzeni | High | 2026-09-30 | Pending |',
    '| Rivedere la maschera ruoli eliminando le colonne socio | Matteo Atzeni | Medium | 2026-09-23 | Pending → RF-1.29 |',
    '| Inviare le specifiche DBF per Equilibra | Donato Laus | High |  |  |',
    '|  | Nessuno | Low | | Pending |',
    '## 4. Notes',
    '| Ignored | row | outside | the | section |',
  ].join('\n'),
};

const DIARY: SourceDoc = {
  path: 'docs/diary/2026-09-17/m.atzeni/14-15_reconciliation.md',
  content: [
    '# Entry',
    '## Decisions',
    '- [ ] not an open item (wrong section)',
    '## Open Items',
    '- [ ] Receive official "Apertura Commessa" document',
    '- [ ] Already imported one → RF-5.25',
    '- [x] Done, not pending',
    'plain line',
    '## Files Modified',
    '- [ ] after the section',
  ].join('\n'),
};

suite('Inbox — action items from calls and diary', () => {

  test('parseCallActions — table rows of the action section only', () => {
    const entries = parseCallActions(CALL);
    assert.deepStrictEqual(entries.map(e => e.text), [
      'Predisporre istanza di test SGIT per il collaudo',
      'Rivedere la maschera ruoli eliminando le colonne socio',
      'Inviare le specifiche DBF per Equilibra',
    ]);
    assert.deepStrictEqual(
      { ...entries[0], key: entries[0].key.split('#')[1] },
      {
        key: '6', line: 7, kind: 'call', text: 'Predisporre istanza di test SGIT per il collaudo',
        owner: 'Matteo Atzeni', priority: 'High', due: '2026-09-30', status: 'Pending',
        sourcePath: CALL.path, sourceLabel: '2026-09-17_revisione', sourceDate: '2026-09-17',
        rawLine: '| Predisporre istanza di test SGIT per il collaudo | Matteo Atzeni | High | 2026-09-30 | Pending |',
        linkedItemId: undefined,
        discarded: false,
      }
    );
  });

  test('discarded entries — `→ —` in the source, never linked or matched', () => {
    const doc: SourceDoc = {
      path: 'docs/calls/2026-09-18_c.md',
      content: '## Action Items\n| T | O | P | D | S |\n|---|---|---|---|---|\n| Compito del cliente | Donato | High | | Pending → — |',
    };
    const [entry] = buildInbox([doc], parseDocument('## M\n- [ ] **RF-1.1: Compito del cliente**').modules);
    assert.deepStrictEqual([entry.discarded, entry.linkedItemId, entry.similarItemId, entry.status], [true, undefined, undefined, 'Pending']);
    assert.strictEqual(
      withBackReference('| Compito | Donato | High | | Pending → — |', 'call', 'RF-9.9'),
      '| Compito | Donato | High | | Pending → — |',
      'a discarded row is never re-referenced'
    );
    assert.strictEqual(withBackReference('- [ ] Solo per il cliente', 'diary', DISCARDED), '- [ ] Solo per il cliente → —');
  });

  test('parseCallActions — back-reference in the status cell marks the row as imported', () => {
    const entry = parseCallActions(CALL)[1];
    assert.strictEqual(entry.linkedItemId, 'RF-1.29');
    assert.strictEqual(entry.status, 'Pending');
  });

  test('parseCallActions — empty cells become undefined', () => {
    const entry = parseCallActions(CALL)[2];
    assert.strictEqual(entry.due, undefined);
    assert.strictEqual(entry.status, undefined);
    assert.strictEqual(entry.owner, 'Donato Laus');
  });

  test('parseDiaryOpenItems — unchecked lines of the Open Items section', () => {
    const entries = parseDiaryOpenItems(DIARY);
    assert.deepStrictEqual(entries.map(e => e.text), [
      'Receive official "Apertura Commessa" document',
      'Already imported one',
    ]);
    assert.strictEqual(entries[1].linkedItemId, 'RF-5.25');
    assert.strictEqual(entries[0].kind, 'diary');
    assert.strictEqual(entries[0].sourceDate, '2026-09-17');
    assert.strictEqual(entries[0].sourceLabel, '14-15_reconciliation');
  });

  test('textSimilarity — meaningful words only, empty texts score 0', () => {
    assert.strictEqual(textSimilarity('', 'qualcosa'), 0);
    assert.strictEqual(textSimilarity('di il la', 'per con'), 0);
    assert.ok(textSimilarity('Scatto foto giustificativi con doppia conferma', 'Scatto foto giustificativi con anteprima e doppia conferma') > 0.6);
    assert.ok(textSimilarity('Totem tablet con PIN', 'Esportazione tracciato Rilpre') < 0.1);
  });

  test('buildInbox — annotates similar items, skips linked ones, sorts newest first', () => {
    const backlog = parseDocument([
      SCHEMA_V2_MARKER,
      '## M',
      '- [ ] **RF-4.12: Scatto foto giustificativi con anteprima e doppia conferma** — `Spec` · ADR-0001',
      '- [ ] **RF-6.8: Predisposizione istanza di test SGIT e change management** — `Spec` · ADR-0001',
    ].join('\n'));

    const entries = buildInbox([DIARY, CALL], backlog.modules);
    assert.strictEqual(entries.length, 5);
    assert.strictEqual(entries[0].sourceDate, '2026-09-17');

    const test = entries.find(e => e.text.startsWith('Predisporre istanza'))!;
    assert.strictEqual(test.similarItemId, 'RF-6.8');
    assert.ok(test.similarity! >= 0.35);

    const linked = entries.find(e => e.linkedItemId === 'RF-1.29')!;
    assert.strictEqual(linked.similarItemId, undefined, 'already imported entries are not matched again');

    const unrelated = entries.find(e => e.text.startsWith('Inviare le specifiche'))!;
    assert.strictEqual(unrelated.similarItemId, undefined);
  });

  test('buildInbox — threshold is configurable', () => {
    const backlog = parseDocument('## M\n- [ ] **RF-1.1: Istanza di test SGIT**');
    assert.strictEqual(buildInbox([CALL], backlog.modules, { threshold: 0.99 }).filter(e => e.similarItemId).length, 0);
    assert.ok(buildInbox([CALL], backlog.modules, { threshold: 0.1 }).filter(e => e.similarItemId).length > 0);
  });

  test('withBackReference — table row, diary line, plain line, CRLF, already linked', () => {
    assert.strictEqual(
      withBackReference('| Task | Me | High | 2026-09-30 | Pending |', 'call', 'RF-6.8'),
      '| Task | Me | High | 2026-09-30 | Pending → RF-6.8 |'
    );
    assert.strictEqual(withBackReference('- [ ] Do the thing', 'diary', 'RF-5.25'), '- [ ] Do the thing → RF-5.25');
    assert.strictEqual(withBackReference('- Task without a table', 'call', 'RF-1.1'), '- Task without a table → RF-1.1');
    assert.strictEqual(withBackReference('- [ ] Do the thing\r', 'diary', 'RF-5.25'), '- [ ] Do the thing → RF-5.25\r');
    assert.strictEqual(withBackReference('| Task | Me | | | Pending |\r', 'call', 'RF-1.1'), '| Task | Me | | | Pending → RF-1.1 |\r');
    const linked = '| Task | Me | High | | Pending → RF-1.29 |';
    assert.strictEqual(withBackReference(linked, 'call', 'RF-9.9'), linked, 'never overwrites an existing reference');
  });
});
